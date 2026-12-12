// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
const [op, file, arg] = process.argv.slice(2);
const check = (v) => createHash('sha256').update(v).digest('hex');
async function main() {
  if (!process.env.BCFOJ_TOKEN || !process.env.SMS_MCP_URL) throw Error('请设置 BCFOJ_TOKEN 和 SMS_MCP_URL');
  const url = new URL(process.env.SMS_MCP_URL);
  if (
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) ||
    url.pathname !== '/sms/mcp' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  )
    throw Error('MCP 地址无效');
  async function call(action, extra, retries = 2) {
    const r = await fetch(url.href + '/files', {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + process.env.BCFOJ_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...extra }),
    });
    if (r.status === 429 && retries > 0) {
      console.error('达到请求频率限制，将在一分钟后继续');
      await r.body?.cancel();
      await new Promise((done) => setTimeout(done, 61000));
      return call(action, extra, retries - 1);
    }
    if (r.status === 413) throw Error('网关拒绝分片，请检查网关和 Hydro 的请求大小限制');
    const result = await r.json();
    if (!r.ok) throw Error(result.error?.message || '请求失败 ' + r.status);
    return result;
  }
  if (op === 'upload' && file) {
    const bytes = await readFile(file),
      sha256 = check(bytes);
    const fileId = arg || (await call('start', { name: basename(file), size: bytes.length, sha256 })).fileId;
    console.error('续传编号', fileId);
    const { parts, block, sha256: expected } = await call('status', { fileId });
    if (expected !== sha256) throw Error('续传文件不一致');
    for (let index = 0; index * block < bytes.length; index++)
      if (!parts.includes(index))
        await call('put', {
          fileId,
          index,
          data: bytes.subarray(index * block, (index + 1) * block).toString('base64'),
        });
    console.log(JSON.stringify(await call('finish', { fileId })));
    return;
  }
  if (op === 'download' && file && arg) {
    const { size, block, sha256, output } = await call('status', { fileId: file });
    if (!output || !Number.isInteger(size) || size > 256 * 1024 * 1024 || !(block > 0)) throw Error('无效的下载文件');
    const bytes = Buffer.alloc(size);
    for (let index = 0; index * block < size; index++)
      Buffer.from((await call('read', { fileId: file, index })).data, 'base64').copy(bytes, index * block);
    if (check(bytes) !== sha256) throw Error('下载校验失败');
    await writeFile(arg, bytes, { flag: 'wx', mode: 0o600 });
    console.log('已校验并保存', arg);
    return;
  }
  throw Error('upload <本地文件> [续传编号] 或 download <文件编号> <保存路径>');
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
