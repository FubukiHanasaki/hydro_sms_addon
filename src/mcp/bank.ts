// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';
import { DomainModel, PERM, ProblemModel as P } from 'hydrooj';
import { unpackData } from '../offline-judge/archive';
import { Access, ensure, inScope } from './access';
import { checkQuota, flatZip, stored, utf8, validateData, yaml } from './data';
import { download, filename, sha, take } from './files';
import { nativeAccess } from './native';
import { operations } from './operations';
import { arr, choice, flag, num, obj, str, type Args } from './registry';

const pid = num('数字题号'),
  name = str('文件名', 200),
  fileId = str('上传文件编号'),
  kind = choice('testdata', 'additional_file');
const pids = arr(pid, 50),
  label = str('展示题号，如 P1001', 40),
  tags = arr(str('标签', 50), 30, 0);
const meta = (p: any) => ({
  pid: p.docId,
  label: p.pid,
  title: p.title,
  tags: p.tag,
  difficulty: p.difficulty,
  hidden: p.hidden,
  reference: p.reference,
});
const config = (s: string) => /^config\.ya?ml$/i.test(s);
export async function editable(a: Access, u: number, d: string, id: number, data = true) {
  const has = await nativeAccess(a)(u, d, PERM.PERM_VIEW_PROBLEM);
  const p = await P.get(d, id, undefined, true);
  const own = p?.owner === u || p?.maintainer?.includes(u);
  ensure(
    p &&
      (!p.hidden || own || has(PERM.PERM_VIEW_PROBLEM_HIDDEN)) &&
      (has(PERM.PERM_EDIT_PROBLEM) || (own && has(PERM.PERM_EDIT_PROBLEM_SELF))),
    '题目不存在或不可编辑',
    403,
  );
  if (data)
    ensure(
      !p.reference && (own || has(PERM.PERM_READ_PROBLEM_DATA)),
      '引用题请到源域管理数据，其他题请核对数据权限',
      403,
    );
  return p;
}
async function unused(d: string, n: string, id?: number) {
  ensure(/^[A-Za-z][A-Za-z0-9_.:-]{0,39}$/.test(n), '展示题号须以字母开头');
  const hit = await P.get(d, n);
  ensure(!hit || hit.docId === id, '题号已被使用 ' + n);
}
async function putFiles(u: number, d: string, id: number, files: Map<string, Buffer>, test: boolean) {
  for (const [key, bytes] of [...files].sort(([x], [y]) => +config(x) - +config(y))) {
    if (test) await P.addTestdata(d, id, key, bytes, u);
    else await P.addAdditionalFile(d, id, key, bytes, u);
  }
}
export function bankTools(a: Access) {
  const { read, change } = operations(a, 'bank'),
    update = 'problems.update',
    create = 'problems.create',
    native = nativeAccess(a);
  return {
    problem_search: read(
      update,
      '按题号、标题、标签、难度与可见性选题',
      {
        q: str('题号或标题'),
        tag: str('标签'),
        difficulty: num('难度', 0, 10),
        hidden: flag('是否隐藏'),
        random: num('随机抽取数量', 1, 50),
        page: num('页'),
      },
      [],
      async (u, b) => {
        const has = await native(u, b.domainId, PERM.PERM_VIEW_PROBLEM);
        const filter: Args = { domainId: b.domainId, docType: 10 };
        if (!has(PERM.PERM_VIEW_PROBLEM_HIDDEN))
          filter.$or = [{ hidden: { $ne: true } }, { owner: u }, { maintainer: u }];
        for (const k of ['tag', 'difficulty', 'hidden']) if (k in b) filter[k] = b[k];
        if (b.q)
          filter.$and = [
            {
              $or: [
                { docId: Number(b.q) || -1 },
                { pid: b.q },
                { title: { $regex: b.q.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&'), $options: 'i' } },
              ],
            },
          ];
        if (b.random)
          return (
            await a.db
              .collection('document')
              .aggregate([
                { $match: filter },
                { $sample: { size: b.random } },
                { $project: { docId: 1, pid: 1, title: 1, hidden: 1, tag: 1, difficulty: 1, reference: 1 } },
              ])
              .toArray()
          ).map(meta);
        return (
          await a.db
            .collection('document')
            .find(filter, {
              projection: { docId: 1, pid: 1, title: 1, hidden: 1, tag: 1, difficulty: 1, reference: 1 },
            })
            .sort({ docId: -1 })
            .skip(((b.page || 1) - 1) * 50)
            .limit(50)
            .toArray()
        ).map(meta);
      },
    ),
    problem_data: read(update, '查看题面、配置、数据清单和解析结果', { pid }, ['pid'], async (u, b) => {
      const p = await editable(a, u, b.domainId, b.pid);
      return {
        ...meta(p),
        content: p.content,
        config: p.config,
        testdata: p.data || [],
        additional_file: p.additional_file || [],
        parsed: (await P.get(b.domainId, b.pid)).config,
      };
    }),
    problem_download: read(
      update,
      '下载题目数据或附件',
      { pid, kind, name },
      ['pid', 'kind', 'name'],
      async (u, b, g) => {
        const p = await editable(a, u, b.domainId, b.pid);
        ensure(
          p[b.kind === 'testdata' ? 'data' : b.kind]?.some((v: any) => v.name === b.name),
          '文件不存在',
        );
        return download(
          a,
          g,
          b.name,
          await stored(['problem', b.domainId, b.pid, b.kind, filename(b.name)].join('/')),
        );
      },
    ),
    problem_archive_download: change(
      update,
      '批量导出题目数据和附件 ZIP',
      { pids, kind },
      ['pids'],
      async (u, b, g) => {
        const d = b.domainId;
        ensure(new Set(b.pids).size === b.pids.length, '题号重复');
        const files: { path: string; size: number; etag?: string }[] = [];
        for (const id of b.pids) {
          const p = await editable(a, u, d, id);
          for (const folder of ['testdata', 'additional_file']) {
            if (b.kind && folder !== b.kind) continue;
            for (const item of p[folder === 'testdata' ? 'data' : folder] || []) {
              files.push({
                path: id + '/' + folder + '/' + filename(item.name),
                size: item.size,
                etag: item.etag,
              });
            }
          }
        }
        ensure(
          files.length && files.length <= 5000 && files.reduce((n, v) => n + v.size, 0) <= 240 * 1024 * 1024,
          '无文件或超过单包 5000 个文件、240 MiB 限制',
        );
        return {
          view: { ...b, count: files.length },
          stamp: files,
          execute: async () => {
            const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
            for (const item of files)
              await zip.add(item.path, new Uint8ArrayReader(await stored('problem/' + d + '/' + item.path)));
            return download(a, g, 'problem-files.zip', Buffer.from(await zip.close()));
          },
        };
      },
    ),
    problem_files: change(
      update,
      '管理数据、配置或题面附件',
      {
        pid,
        kind,
        fileId,
        unzip: flag('展开 ZIP，按文件名合并'),
        name,
        replace: flag('允许替换同名文件'),
        configYaml: str('完整 config.yaml，支持 cases、subtasks、checker、interactor、filename', 120000),
        rename: arr(obj({ from: name, to: name }, ['from', 'to'])),
        remove: arr(name),
      },
      ['pid', 'kind'],
      async (u, b, g) => {
        const d = b.domainId,
          p = await editable(a, u, d, b.pid),
          test = b.kind === 'testdata';
        const items: any[] = (test ? p.data : p.additional_file) || [],
          other: any[] = (test ? p.additional_file : p.data) || [];
        const sizes = new Map<string, number>(items.map((v) => [v.name, v.size]));
        const renames = b.rename || [],
          remove: string[] = b.remove || [];
        for (const key of remove) ensure(sizes.delete(filename(key)), '不存在文件 ' + key);
        for (const { from, to } of renames) {
          ensure(
            sizes.has(filename(from)) &&
              !sizes.has(filename(to)) &&
              (!test || (!config(to) && !config(from))),
            '请检查重命名，配置文件请直接上传或删除',
          );
          sizes.set(to, sizes.get(from)!);
          sizes.delete(from);
        }
        const input = b.fileId ? await take(a, g, b.fileId) : undefined;
        const files = input
          ? b.unzip
            ? await flatZip(input.data)
            : new Map([[filename(b.name || input.name), input.data]])
          : new Map<string, Buffer>();
        if (b.configYaml) {
          ensure(test && !files.has('config.yaml'), '请只指定一份测试配置');
          files.set('config.yaml', Buffer.from(b.configYaml));
        }
        ensure(files.size + remove.length + renames.length, '没有文件变更');
        if (
          test &&
          p.config &&
          typeof p.config === 'object' &&
          !items.some((f) => config(f.name)) &&
          !files.has('config.yaml')
        ) {
          ensure(!remove.length && !renames.length, '请先保存完整 config.yaml 再调整文件');
        }
        const replaced: string[] = [];
        for (const [key, v] of files) {
          if (sizes.has(key)) {
            ensure(b.replace, '需要 replace=true 才能覆盖 ' + key);
            replaced.push(key);
          }
          sizes.set(key, v.length);
        }
        checkQuota([...sizes.values(), ...other.map((f) => f.size)]);
        const stats = test
          ? validateData(new Map([...sizes.keys()].map((k) => [k, files.get(k)!])), p.config)
          : undefined;
        return {
          view: {
            ...meta(p),
            kind: b.kind,
            stats,
            remove,
            renames,
            replaced,
            sha256: input?.hash,
            added: files.size,
            files: [...files.keys()].slice(0, 50),
            config: b.configYaml,
          },
          stamp: [items, other, p.config],
          execute: async () => {
            if (remove.length) {
              if (test) await P.delTestdata(d, b.pid, remove, u);
              else await P.delAdditionalFile(d, b.pid, remove, u);
              if (test && remove.some(config)) await P.edit(d, b.pid, { config: '' });
            }
            for (const { from, to } of renames)
              await (test ? P.renameTestdata : P.renameAdditionalFile)(d, b.pid, from, to, u);
            await putFiles(u, d, b.pid, files, test);
            return { pid: b.pid, saved: true };
          },
        };
      },
    ),
    problem_metadata: change(
      update,
      '批量调整题号、标签、难度或公开状态',
      { pids, label, tags, difficulty: num('难度', 0, 10), hidden: flag('隐藏') },
      ['pids'],
      async (u, { domainId: d, pids: ids, ...v }) => {
        ensure(Object.keys(v).length && (!v.label || ids.length === 1), '请选择变更项，修改题号仅支持单题');
        const docs = await Promise.all(ids.map((id: number) => editable(a, u, d, id, false)));
        if (v.label) await unused(d, v.label, ids[0]);
        const changes: Args = {};
        for (const k of Object.keys(v)) changes[k === 'label' ? 'pid' : k === 'tags' ? 'tag' : k] = v[k];
        return {
          view: { problems: docs.map(meta), changes },
          stamp: docs.map((p: any) => sha(JSON.stringify([p.content, p.data, p.additional_file]))),
          execute: async () => {
            for (const id of ids) await P.edit(d, id, { ...changes });
            return { saved: ids.length };
          },
        };
      },
    ),
    problem_copy: change(
      create,
      '从已授权共享域复制引用题',
      { source: str('源域'), pids },
      ['source', 'pids'],
      async (u, { domainId: d, source, pids: ids }, g) => {
        ensure(source !== d && inScope(g, source), '请检查来源域授权', 403);
        await native(u, d, PERM.PERM_CREATE_PROBLEM);
        const has = await native(u, source, PERM.PERM_VIEW_PROBLEM),
          share = (await DomainModel.get(source))?.share;
        ensure(share === '*' || share?.split(',').includes(d), '源域未向目标域共享', 403);
        const docs = await Promise.all(ids.map((id: number) => P.get(source, id)));
        ensure(
          docs.every((p) => p && !p.reference && (!p.hidden || has(PERM.PERM_VIEW_PROBLEM_HIDDEN))),
          '源题不可用或为引用题',
        );
        return {
          view: { source, problems: docs.map(meta), hidden: true },
          stamp: docs.map((p) => p.content),
          execute: async () => {
            const added = [];
            for (const id of ids) added.push(await P.copy(source, id, d, undefined, true));
            return { pids: added };
          },
        };
      },
    ),
    problem_import: change(
      create,
      '批量导入 Hydro ZIP，默认隐藏，管理员可保留作者和历史统计',
      { fileId, hidden: flag('默认隐藏'), keepOwner: flag('保留作者 UID'), keepStats: flag('保留历史统计') },
      ['fileId'],
      async (u, { domainId: d, fileId, hidden = true, keepOwner = false, keepStats = false }, g) => {
        if (keepOwner || keepStats) {
          await a.students.requireAdmin(u);
          await native(u, d, PERM.PERM_EDIT_PROBLEM);
        }
        await native(u, d, PERM.PERM_CREATE_PROBLEM);
        await a.students.authorization.require(u, update, [d]);
        const input = await take(a, g, fileId),
          zip = await unpackData(input.data);
        const keys = [...zip.keys()].filter((k) => /(^|\/)problem\.ya?ml$/.test(k));
        ensure(keys.length && keys.length <= 500, '题包须含 1–500 个含 problem.yaml 的题目目录');
        const plans: {
            pid: string;
            title: string;
            tag: string[];
            content: string;
            data: Map<string, Buffer>;
            attachments: Map<string, Buffer>;
            stats: ReturnType<typeof validateData>;
            difficulty: number;
            owner: number;
            counts: Args;
          }[] = [],
          labels = new Set<string>();
        for (const key of keys) {
          const root = key.slice(0, key.lastIndexOf('/') + 1),
            info = yaml(utf8(zip.get(key)!));
          const translations: Record<string, string> = Object.create(null);
          for (const [path, bytes] of zip) {
            if (!path.startsWith(root)) continue;
            const lang = /^problem_([a-z]{2}(?:[-_][A-Za-z]{2,8})?)\.md$/i.exec(path.slice(root.length));
            if (lang) {
              ensure(bytes.length <= 1024 * 1024, '翻译题面过长');
              translations[lang[1]] = utf8(bytes);
            }
          }
          const doc = Object.keys(translations).length
            ? Buffer.from(JSON.stringify(translations))
            : zip.get(root + 'problem.md');
          ensure(
            typeof info.title === 'string' &&
              info.title.trim() &&
              info.title.length <= 200 &&
              doc?.length &&
              doc.length <= 1024 * 1024,
            '缺少标题或有效 Markdown 题面 ' + root,
          );
          const tag = info.tag || [];
          ensure(
            Array.isArray(tag) &&
              tag.length <= 50 &&
              tag.every((n) => typeof n === 'string' && n.length <= 60),
            '标签无效',
          );
          const pid = typeof info.pid === 'string' && !/^\d+$/.test(info.pid) ? info.pid : '';
          if (pid) {
            await unused(d, pid);
            ensure(!labels.has(pid), '题包内部题号重复');
            labels.add(pid);
          }
          const data = new Map<string, Buffer>(),
            attachments = new Map<string, Buffer>();
          for (const [path, value] of zip) {
            for (const [prefix, target] of [
              ['testdata/', data],
              ['additional_file/', attachments],
            ] as const) {
              if (path.startsWith(root + prefix))
                target.set(filename(path.slice(root.length + prefix.length)), value);
            }
          }
          checkQuota([...data.values(), ...attachments.values()].map((x) => x.length));
          const owner = keepOwner && info.owner !== undefined ? info.owner : u;
          if (owner !== u)
            ensure(
              Number.isSafeInteger(owner) && owner > 0 && (await a.org.joined(d, owner)),
              '原作者必须是本域成员',
            );
          const counts: Args = keepStats ? { nSubmit: info.nSubmit ?? 0, nAccept: info.nAccept ?? 0 } : {};
          if (keepStats)
            ensure(
              [counts.nSubmit, counts.nAccept].every(
                (n) => Number.isSafeInteger(n) && n >= 0 && n <= 2147483647,
              ) && counts.nAccept <= counts.nSubmit,
              '历史统计无效',
            );
          plans.push({
            owner,
            counts,
            pid,
            title: info.title,
            tag,
            content: utf8(doc),
            data,
            attachments,
            stats: validateData(data),
            difficulty: info.difficulty,
          });
        }
        return {
          view: {
            file: input.name,
            sha256: input.hash,
            hidden,
            keepOwner,
            keepStats,
            problems: plans.map((p) => ({
              owner: p.owner,
              ...p.counts,
              label: p.pid,
              title: p.title,
              stats: p.stats,
              attachments: p.attachments.size,
            })),
          },
          execute: async () => {
            const added: number[] = [];
            try {
              for (const p of plans) {
                const id = await P.add(d, p.pid, p.title, p.content, p.owner, p.tag, { hidden: true });
                added.push(id);
                if (keepStats) await P.edit(d, id, p.counts);
                if (Number.isInteger(p.difficulty) && p.difficulty >= 0 && p.difficulty <= 10)
                  await P.edit(d, id, { difficulty: p.difficulty });
                await putFiles(u, d, id, p.data, true);
                await putFiles(u, d, id, p.attachments, false);
              }
              if (!hidden) for (const id of added) await P.edit(d, id, { hidden: false });
            } catch (e) {
              for (const id of added.reverse()) await P.del(d, id);
              throw e;
            }
            return { pids: added };
          },
        };
      },
    ),
    problem_delete: change(
      update,
      '删除没有引用和提交的隐藏草稿',
      { pids },
      ['pids'],
      async (u, { domainId: d, pids: ids }) => {
        const docs = await Promise.all(ids.map((id: number) => editable(a, u, d, id, false)));
        ensure(
          new Set(ids).size === ids.length && docs.every((p) => p.hidden),
          '仅允许删除隐藏题目且题号不能重复',
        );
        ensure(
          !(await a.db.collection('record').findOne({ domainId: d, pid: { $in: ids } })) &&
            !(await a.db.collection('document').findOne({
              $or: [
                { 'reference.domainId': d, 'reference.pid': { $in: ids } },
                { domainId: d, $or: [{ pids: { $in: ids } }, { 'dag.pids': { $in: ids } }] },
              ],
            })),
          '有提交或关联，不能删除',
        );
        return {
          view: { delete: docs.map(meta) },
          stamp: docs,
          execute: async () => {
            for (const id of ids) await P.del(d, id);
            return { deleted: ids.length };
          },
        };
      },
    ),
  };
}
