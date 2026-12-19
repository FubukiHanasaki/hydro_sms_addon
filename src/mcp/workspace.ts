// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { UserModel as U, DomainModel as D } from 'hydrooj';
import { Access, ensure, inScope } from './access';
import { operations } from './operations';
import { choice, str, arr, flag } from './registry';
import { invoke, safeFilename, upload } from './site';
import { download } from './files';
import { stored } from './data';

export function workspace(a: Access) {
  const { read, change } = operations(a, 'workspace', true),
    perm = 'classes.read',
    name = str('文件名', 128),
    fileId = str('已上传文件 ID');
  const basic = {
    school: str('学校', 160),
    studentId: str('学号', 64),
    bio: str('自我介绍', 10000),
    qq: str('QQ', 32),
    gender: choice('male', 'female', 'other'),
  };
  const account = async (u: number) => (await U.getById('system', u)).private();
  const profile = async (u: number) => {
    const v = await account(u);
    return Object.fromEntries(['uname', 'avatar', ...Object.keys(basic)].map((k) => [k, v[k]]));
  };
  const list = async (u: number) =>
    (await invoke(a, u, 'system', 'home_files')).files.map((f: any) => ({
      name: f.name,
      size: f.size,
      lastModified: f.lastModified,
      etag: f.etag,
    }));
  const pins = async (u: number) => (await account(u)).pinnedDomains || [];
  return {
    profile_get: read(perm, '读取本人 Hydro 个人资料', {}, [], profile),
    profile_update: change(
      perm,
      '修改本人个人资料',
      { ...basic, clear: arr(choice(...Object.keys(basic)), 5) },
      [],
      async (u, b) => {
        const { clear = [], ...body } = b;
        for (const k of clear) body[k] = k === 'gender' ? 'other' : '';
        if (body.gender) body.gender = String(['male', 'female', 'other'].indexOf(body.gender));
        ensure(Object.keys(body).length, '请指定要更新的资料');
        return {
          view: body,
          stamp: await profile(u),
          execute: async () => {
            await invoke(a, u, 'system', 'home_settings', { params: { category: 'account' }, body });
            return { saved: true };
          },
        };
      },
    ),
    profile_avatar: change(perm, '上传本人 JPG 或 PNG 头像', { fileId }, ['fileId'], async (u, b, g) => {
      const file = await upload(a, g, b.fileId, 8 * 1024 * 1024);
      ensure(
        /\.jpe?g$/i.test(file.name)
          ? file.data.subarray(0, 3).toString('hex') === 'ffd8ff'
          : /\.png$/i.test(file.name) && file.data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
        '请上传 JPG 或 PNG 图片',
      );
      return {
        view: { name: file.name, size: file.data.length },
        stamp: await profile(u),
        execute: async () => {
          await invoke(a, u, 'system', 'home_avatar', { body: {}, file });
          return { saved: true };
        },
      };
    }),
    drive_list: read(perm, '列出本人网盘文件', {}, [], list),
    drive_upload: change(
      perm,
      '上传到本人网盘，文件可能通过链接公开访问',
      { fileId, name },
      ['fileId'],
      async (u, b, g) => {
        const file = await upload(a, g, b.fileId),
          filename = safeFilename(b.name || file.name);
        ensure(!filename.startsWith('.'), '不能写入保留文件');
        return {
          view: { filename, size: file.data.length },
          execute: async () => {
            await invoke(a, u, 'system', 'home_files', {
              body: { operation: 'upload_file', filename },
              file,
            });
            return { saved: true };
          },
        };
      },
    ),
    drive_delete: change(perm, '删除本人网盘文件', { names: arr(name, 100) }, ['names'], async (u, b) => {
      const files = await list(u),
        selected = b.names.map((n: string) => files.find((f: any) => f.name === safeFilename(n)));
      ensure(selected.every(Boolean), '文件不存在');
      return {
        view: { files: selected },
        execute: async () => {
          await invoke(a, u, 'system', 'home_files', { body: { operation: 'delete_files', files: b.names } });
          return { deleted: true };
        },
      };
    }),
    drive_download: change(perm, '导出本人网盘文件到本次授权', { name }, ['name'], async (u, b, g) => {
      const file = (await list(u)).find((f: any) => f.name === safeFilename(b.name));
      ensure(file, '文件不存在');
      return {
        view: file,
        execute: async () => download(a, g, b.name, await stored('user/' + u + '/' + b.name)),
      };
    }),
    class_pins: operations(a, 'classes').read(
      perm,
      '查看授权内本人置顶顺序和收藏，按最新置顶优先',
      {},
      [],
      async (u, b, g) => {
        const allowed = await a.org.allowedDomains(u);
        const visible = (id: string) => inScope(g, id) && (!allowed || allowed.includes(id));
        return {
          pins: (await a.org.pinnedDomains(u)).filter(visible).reverse(),
          favorites: (await pins(u)).filter(visible),
        };
      },
    ),
    domain_favorite: operations(a, 'personal').change(
      perm,
      '收藏或取消收藏子域',
      { star: flag('收藏') },
      ['star'],
      async (u, b) => {
        await a.org.domain(b.domainId);
        const before: string[] = await pins(u),
          rest = before.filter((v) => v !== b.domainId);
        return {
          view: b,
          stamp: before,
          execute: async () => {
            await (U as any).setById(u, { pinnedDomains: b.star ? [...rest, b.domainId] : rest });
            return { saved: true };
          },
        };
      },
    ),
    domain_leave: operations(a, 'domainAdmin').change(
      perm,
      '本人退出子域，任课教师及所有者须先交接',
      {},
      [],
      async (u, b) => {
        const d = b.domainId,
          doc = await a.org.domain(d),
          meta = await a.org.metadata(d),
          member = await a.db.collection('domain.user').findOne({ uid: u, domainId: d, join: true });
        ensure(
          d !== 'system' &&
            member &&
            doc.owner !== u &&
            !meta?.teacherUids.includes(u) &&
            (!member.role || member.role === 'default'),
          '不可退出主域，或需先交接身份',
        );
        return {
          view: { domainId: d, name: doc.name },
          stamp: [member.role, meta?.version],
          execute: async () => {
            await D.setJoin(d, u, false);
            return { saved: true };
          },
        };
      },
    ),
  };
}
