// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { StorageModel, SystemModel } from 'hydrooj';
import { Access, Area, ensure, Grant } from './access';
import { stored } from './data';
import { download, filename, take, temporary } from './files';
import { operations } from './operations';
import { choice, flag, str, type Args } from './registry';

interface Resource {
  doc: any;
  save: (fields: Args) => Promise<unknown>;
}
export function resources(
  a: Access,
  area: Area,
  permission: string,
  id: string,
  title: string,
  load: (u: number, b: Args, g: Grant) => Promise<Resource>,
) {
  const training = area === 'training',
    kind = training ? 'training' : 'contest';
  const { read, change } = operations(a, area);
  const fields: Args = { [id]: str(title + ' ID', 24), name: str('文件名', 200) };
  if (area === 'paper') fields.visibility = choice('public', 'private');
  async function resolve(u: number, b: Args, g: Grant) {
    const { doc, save } = await load(u, b, g);
    const field = b.visibility === 'private' ? 'privateFiles' : 'files';
    const files: any[] = doc[field] || [];
    const prefix =
      [kind, b.domainId, String(doc.docId), ...(training ? [] : [b.visibility || 'public'])].join('/') + '/';
    return { files, field, save, prefix, doc };
  }
  return {
    [area + '_attachments']: read(permission, '查看或下载' + title + '附件', fields, [id], async (u, b, g) => {
      const { prefix, files } = await resolve(u, b, g);
      if (!b.name) return { files };
      ensure(
        files.some((f) => f.name === b.name),
        '附件不存在',
      );
      return download(a, g, b.name, await stored(prefix + filename(b.name)));
    }),
    [area + '_attachment_save']: change(
      permission,
      '管理' + title + '附件',
      { ...fields, fileId: str('上传编号'), remove: flag('删除指定附件'), replace: flag('允许替换') },
      [id],
      async (u, b, g) => {
        const { prefix, field, files, save, doc } = await resolve(u, b, g);
        ensure(!!b.fileId !== !!b.remove, '请提供上传编号或选择删除');
        const input = b.fileId ? await take(a, g, b.fileId) : null;
        const name = filename(b.name || input?.name),
          path = prefix + name;
        const keep = files.filter((f) => f.name !== name);
        ensure(
          b.remove ? keep.length < files.length : b.replace || keep.length === files.length,
          '文件不存在或覆盖需要 replace=true',
        );
        const all = keep.concat(doc[field === 'files' ? 'privateFiles' : 'files'] || []);
        if (input)
          ensure(
            all.length < (SystemModel.get('limit.contest_files') || 100) &&
              all.reduce((n, f) => n + f.size, input.size) <=
                (SystemModel.get('limit.contest_files_size') || 104857600),
            '超过站点附件配额',
          );
        return {
          view: { ...b, title: doc.title, name, sha256: input?.hash },
          stamp: files,
          execute: async () => {
            if (input) {
              await temporary(input, (local) => StorageModel.put(path, local, u));
              const m: any = await StorageModel.getMeta(path);
              keep.push({ _id: name, name, size: m.size, etag: m.etag, lastModified: m.lastModified });
            } else await StorageModel.del([path], u);
            await save({ [field]: keep });
            return { saved: true };
          },
        };
      },
    ),
  };
}
