// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { DomainModel, UserModel, PERM, PRIV, type Context } from 'hydrooj';
import { Access, ensure, origin, type Grant } from './access';
import { nativeAccess } from './native';
import { take } from './files';
import type { Args } from './registry';

// Only internal, fixed operations use named Hydro routes. Never forward a client
// URL, cookie, authorization header, arbitrary fields, or a caller-chosen uid.
type Route =
  | 'vector_bank_api'
  | 'vector_bank_import'
  | 'vector_bank_detail'
  | 'vector_bank_asset'
  | 'problem_submit'
  | 'problem_hack'
  | 'problem_detail'
  | 'problem_solution'
  | 'contest_detail'
  | 'contest_print'
  | 'contest_code'
  | 'homework_code'
  | 'contest_problemlist'
  | 'discussion_node'
  | 'discussion_detail'
  | 'discussion_edit'
  | 'discussion_create'
  | 'discussion_main'
  | 'home_avatar'
  | 'home_files'
  | 'home_settings'
  | 'home_messages'
  | 'sms_api_domain_bulletin_preview';
type Input = { params?: Args; query?: Args; body?: Args; file?: { name: string; data: Buffer } };
export const requestInfo = new AsyncLocalStorage<{ ip: string; sudo?: number }>();
const hosts = new WeakMap<Access, Context>();
export function bindSite(a: Access, ctx: Context) {
  hosts.set(a, ctx);
}
export function routes(a: Access) {
  return (hosts.get(a)?.server as any)?.router;
}
export function safeFilename(name: string) {
  ensure(name && name !== '.' && name !== '..' && !/[/\\#\0-\x1f]/.test(name), '文件名无效');
  return name;
}
export async function upload(a: Access, g: Grant, id: string, max?: number) {
  ensure(g.modules.includes('files'), '需要文件传输授权', 403);
  const f = await take(a, g, id, max);
  return { name: safeFilename(f.name), data: f.data };
}
export async function invoke(a: Access, uid: number, d: string, route: Route, input: Input = {}) {
  const router = routes(a),
    layer = router?.route(route);
  ensure(layer?.stack?.length === 1, '当前 Hydro 未启用对应功能', 503);
  await nativeAccess(a)(uid, d, PERM.PERM_VIEW);
  const domain = await DomainModel.get(d),
    account = await UserModel.getById(d, uid);
  ensure(
    domain?._id === d && account?._id === uid && account.hasPriv(PRIV.PRIV_USER_PROFILE),
    '账号或域不可用',
    403,
  );
  const user = await account.private();
  const { params = {}, query = {}, body = {}, file } = input,
    method = input.body ? 'POST' : 'GET';
  const path = router.url(route, params);
  ensure(typeof path === 'string', '网页接口参数不兼容', 503);
  const site = new URL(origin()),
    headers: Args = {
      'x-vector-bank': '1',
      'x-sms-request': '1',
      origin: site.origin,
      accept: 'application/json',
      host: site.host,
      'content-type': file ? 'multipart/form-data' : 'application/json',
    };
  const ip = requestInfo.getStore()?.ip || '127.0.0.1';
  const args = { ...query, ...body, ...params, domainId: d };
  const response: any = { body: {}, status: 200, addHeader() {}, headers: {} };
  const request: any = {
    method: method.toLowerCase(),
    params,
    query,
    body,
    files: {},
    ip,
    headers,
    json: true,
    host: site.host,
    path,
    originalPath: path,
  };
  const c: any = {
    params,
    query,
    path,
    method,
    originalPath: path,
    ip,
    headers,
    host: site.host,
    holdFiles: [],
    request: { ...request, method, protocol: site.protocol.slice(0, -1) },
    session: { uid, scope: String(user.scope ?? -1) },
    get: (k: string) => headers[k.toLowerCase()] || '',
    is: (k: string) => k === headers['content-type'],
    cookies: { get: () => undefined },
    HydroContext: { args, request, response, domain, user, UiContext: {} },
  };
  let dir;
  try {
    if (file) {
      dir = await mkdtemp(join(tmpdir(), 'sms-action-'));
      const filepath = join(dir, 'upload' + extname(safeFilename(file.name)));
      await writeFile(filepath, file.data, { mode: 0o600 });
      request.files.file = { filepath, size: file.data.length, originalFilename: file.name };
    }
    // The named layer runs Hydro's registered permission checker, handler hooks,
    // decorators, rate limits and domain-specific business rules.
    await layer.stack[0](c);
    ensure(
      response.status < 400 && !response.body?.error && response.redirect !== '/user/sudo',
      response.status === 429
        ? '操作过于频繁，请稍后重试'
        : route.startsWith('vector_bank') &&
            [409, 422].includes(response.status) &&
            typeof response.body?.message === 'string'
          ? response.body.message.slice(0, 220)
          : '操作未完成，请核对账号权限、资源状态及参数（' + route + '）',
      response.status >= 400 ? response.status : 403,
    );
    return response.body;
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
export async function bytes(body: any, max = 256 * 1024 * 1024): Promise<Buffer> {
  if (body instanceof Blob) {
    ensure(body.size <= max, '导出文件过大');
    return Buffer.from(await body.arrayBuffer());
  }
  if (Buffer.isBuffer(body) || typeof body === 'string') {
    ensure(Buffer.byteLength(body) <= max, '导出文件过大');
    return Buffer.from(body);
  }
  ensure(body?.[Symbol.asyncIterator], '没有可下载的文件');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    ensure(size <= max, '导出文件过大');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
