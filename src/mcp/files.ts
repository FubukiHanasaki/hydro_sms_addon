// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Access, after, ensure, Grant } from './access';
import { SmsError } from '../types';

const block = 720 * 1024,
  limit = 256 * 1024 * 1024;
export const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
export function filename(v: unknown): string {
  ensure(
    typeof v === 'string' &&
      v.length > 0 &&
      Buffer.byteLength(v) <= 200 &&
      !/[\\/:*?"<>|\x00-\x1f\x7f]/.test(v) &&
      v.trim() === v &&
      !v.startsWith('.') &&
      !v.endsWith('.') &&
      v === v.normalize('NFC'),
    '文件名无效',
  );
  return v;
}
interface FileInfo {
  _id: string;
  actor: number;
  grant: string;
  revision: number;
  name: string;
  size: number;
  hash: string;
  ready: boolean;
  expiresAt: Date;
  output: boolean;
}
interface Part {
  _id: string;
  hash: string;
  expiresAt: Date;
  data: Buffer;
}
const files = (a: Access) => a.db.collection<FileInfo>('sms_mcp_files');
const chunks = (a: Access) => a.db.collection<Part>('sms_mcp_chunks');
async function start(a: Access, g: Grant, name: string, size: number, hash: string, output = false) {
  ensure(g.modules.includes('files') && (output || g.write), '请授权文件传输及相应操作权限', 403);
  ensure(
    Number.isSafeInteger(size) && size >= 0 && size <= limit && typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash),
    '需提供正确的文件大小和 SHA-256，单文件最多 256 MiB',
  );
  return a.org.locked('mcp:files:' + g.actor, async () => {
    const entries = await files(a)
      .find({ actor: g.actor, expiresAt: { $gt: new Date() } })
      .project({ size: 1 })
      .toArray();
    ensure(
      entries.length < 300 && entries.reduce((n, f) => n + f.size, size) <= limit * 3,
      '临时文件配额不足，请稍后重试',
    );
    const f = {
      _id: randomUUID(),
      actor: g.actor,
      grant: g._id,
      revision: g.revision ?? 0,
      name: filename(name),
      size,
      hash,
      ready: false,
      output,
      expiresAt: new Date(Math.min(+after(3600), +g.expiresAt)),
    };
    await files(a).insertOne(f);
    return f;
  });
}
async function get(a: Access, g: Grant, id: string) {
  ensure(typeof id === 'string' && g.modules.includes('files'), '需要文件传输授权', 403);
  const f = await files(a).findOne({
    _id: id,
    grant: g._id,
    revision: g.revision ?? 0,
    actor: g.actor,
    expiresAt: { $gt: new Date() },
  });
  ensure(f, '文件不存在、已失效或不属于本授权', 404);
  return f;
}
async function put(a: Access, f: FileInfo, index: number, data: Buffer) {
  const _id = f._id + ':' + index,
    hash = sha(data);
  ensure(data.length === Math.min(block, f.size - block * index), '分片长度不符');
  const row = await chunks(a).findOneAndUpdate(
    { _id },
    { $setOnInsert: { hash, data, expiresAt: f.expiresAt } },
    { upsert: true, returnDocument: 'after', projection: { hash: 1 } },
  );
  ensure(row?.hash === hash, '已上传的分片内容不同，请新建上传', 409);
}
async function part(a: Access, f: FileInfo, index: number) {
  const row = await chunks(a).findOne({ _id: f._id + ':' + index }, { promoteBuffers: true });
  ensure(row && sha(row.data) === row.hash, '分片缺失或校验失败：' + index);
  return row.data;
}
async function assemble(a: Access, f: FileInfo) {
  const data = Buffer.alloc(f.size);
  for (let i = 0; i * block < f.size; i++) (await part(a, f, i)).copy(data, i * block);
  ensure(sha(data) === f.hash, '文件 SHA-256 校验失败');
  return data;
}
export async function take(a: Access, g: Grant, id: string, max = limit) {
  const f = await get(a, g, id);
  ensure(f.ready && !f.output && f.size <= max, '文件未就绪或超出本操作的文件限制');
  return { ...f, data: await assemble(a, f) };
}
export async function download(a: Access, g: Grant, name: string, data: Buffer) {
  const f = await start(a, g, name, data.length, sha(data), true);
  for (let i = 0; i * block < data.length; i++) await put(a, f, i, data.subarray(i * block, (i + 1) * block));
  await files(a).updateOne({ _id: f._id }, { $set: { ready: true } });
  return { fileId: f._id, name: f.name, size: f.size, sha256: f.hash, expiresAt: f.expiresAt };
}
export async function temporary<T>(f: { data: Buffer; name: string }, work: (path: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), 'hydro-file-'));
  try {
    const path = join(dir, filename(f.name));
    await writeFile(path, f.data, { mode: 0o600 });
    return await work(path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
export async function transfer(a: Access, g: Grant, b: any) {
  ensure(b && typeof b.action === 'string', '缺少操作');
  if (b.action === 'start') {
    const f = await start(a, g, b.name, b.size, b.sha256);
    await a.log(g, '上传文件', '已创建', f._id);
    return { fileId: f._id, block, expiresAt: f.expiresAt };
  }
  const f = await get(a, g, b.fileId);
  if (b.action === 'status')
    return {
      block,
      size: f.size,
      name: f.name,
      sha256: f.hash,
      ready: f.ready,
      output: f.output,
      parts: (
        await chunks(a)
          .find({ _id: { $regex: '^' + f._id + ':' } }, { projection: { _id: 1 } })
          .toArray()
      ).map((r) => Number(r._id.split(':')[1])),
    };
  if (b.action === 'finish' && !f.output && g.write) {
    if (!f.ready) {
      await assemble(a, f);
      await files(a).updateOne({ _id: f._id }, { $set: { ready: true } });
    }
    return { fileId: f._id, size: f.size, sha256: f.hash, name: f.name };
  }
  ensure(Number.isInteger(b.index) && b.index >= 0 && b.index * block < f.size, '分片编号无效');
  if (b.action === 'read' && f.output && f.ready) return { data: (await part(a, f, b.index)).toString('base64') };
  if (b.action === 'put' && !f.output && g.write && !f.ready) {
    ensure(typeof b.data === 'string' && b.data.length <= (block * 4) / 3, '分片过大');
    const data = Buffer.from(b.data, 'base64');
    ensure(data.toString('base64') === b.data, 'Base64 无效');
    await put(a, f, b.index, data);
    return { index: b.index };
  }
  throw new SmsError(400, '文件操作无效');
}
