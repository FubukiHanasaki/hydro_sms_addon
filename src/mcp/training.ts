// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { ProblemModel, PERM, StorageModel, TrainingModel as T } from 'hydrooj';
import { Access, ensure } from './access';
import { nativeAccess } from './native';
import { operations, oid } from './operations';
import { arr, num, obj, str, type Args } from './registry';
import { resources } from './resources';

export function trainingTools(a: Access) {
  const { read, change } = operations(a, 'training'),
    native = nativeAccess(a);
  const trainingId = str('训练 ID', 24),
    page = num('页码'),
    title = str('标题', 100),
    node = num('节点 ID', 1, 10000);
  const view = 'homework.read',
    edit = 'homework.update';
  const load = async (u: number, b: Args, manage = false) => {
    const has = await native(u, b.domainId, PERM.PERM_VIEW_TRAINING);
    const t = await T.get(b.domainId, oid(b.trainingId));
    ensure(
      t && (!manage || has(PERM.PERM_EDIT_TRAINING) || (t.owner === u && has(PERM.PERM_EDIT_TRAINING_SELF))),
      '训练不存在或不可管理',
      403,
    );
    return t;
  };
  const info = (t: any) => ({
    trainingId: String(t.docId),
    title: t.title,
    description: t.description,
    owner: t.owner,
    attend: t.attend,
  });
  return {
    ...resources(a, 'training', edit, 'trainingId', '训练', async (u, b) => {
      const doc = await load(u, b, true);
      return { doc, save: (v) => T.edit(b.domainId, doc.docId, v) };
    }),
    training_list: read(view, '列出训练计划', { page }, [], async (u, b) => {
      await native(u, b.domainId, PERM.PERM_VIEW_TRAINING);
      return (
        await T.getMulti(b.domainId)
          .sort({ pin: -1, _id: -1 })
          .skip(((b.page || 1) - 1) * 30)
          .limit(30)
          .toArray()
      ).map(info);
    }),
    training_detail: read(view, '查看训练节点与先修关系', { trainingId }, ['trainingId'], async (u, b) => {
      const t = await load(u, b);
      return { ...info(t), content: t.content, dag: t.dag, files: t.files };
    }),
    training_progress: read(
      'homework.results',
      '查看训练报名和完成情况',
      { trainingId, page },
      ['trainingId'],
      async (u, b) => {
        const t = await load(u, b, true);
        return T.getMultiStatus(b.domainId, { docId: t.docId, enroll: 1 })
          .project({ _id: 0, uid: 1, doneNids: 1, donePids: 1, done: 1, progPids: 1 })
          .sort({ uid: 1 })
          .skip(((b.page || 1) - 1) * 100)
          .limit(100)
          .toArray();
      },
    ),
    training_save: change(
      edit,
      '创建或更新训练计划',
      {
        trainingId,
        title,
        description: str('简介', 1000),
        content: str('Markdown 内容', 50000),
        dag: arr(
          obj({ _id: node, title, requireNids: arr(node, 100, 0), pids: arr(num('数字题号'), 100) }, [
            '_id',
            'title',
            'requireNids',
            'pids',
          ]),
          100,
        ),
      },
      ['title', 'content', 'dag'],
      async (u, b) => {
        const d = b.domainId,
          t = b.trainingId ? await load(u, b, true) : null;
        const has = await native(u, d, PERM.PERM_VIEW_PROBLEM);
        if (!t) {
          await native(u, d, PERM.PERM_CREATE_TRAINING);
          await a.students.authorization.require(u, 'homework.create', [d]);
        }
        const done = new Set(),
          ids = new Set<number>();
        for (const n of b.dag) {
          ensure(
            !done.has(n._id) && n.requireNids.every((i: number) => done.has(i)),
            '节点编号重复或先修节点未排在前面',
          );
          done.add(n._id);
          for (const id of n.pids) ids.add(id);
        }
        ensure(ids.size <= 500, '单次最多 500 道题');
        for (const id of ids) {
          const p = await ProblemModel.get(d, id);
          ensure(p && (!p.hidden || p.owner === u || has(PERM.PERM_VIEW_PROBLEM_HIDDEN)), '题目不可用 ' + id);
        }
        const { title, content, dag } = b,
          description = b.description ?? t?.description ?? '';
        return {
          view: b,
          stamp: t,
          execute: async () => {
            if (t) await T.edit(d, t.docId, { title, content, dag, description });
            return { trainingId: String(t?.docId || (await T.add(d, title, content, u, dag, description))) };
          },
        };
      },
    ),
    training_enroll: change(view, '本人报名训练', { trainingId }, ['trainingId'], async (u, b) => {
      const t = await load(u, b);
      ensure(!(await T.getStatus(b.domainId, t.docId, u))?.enroll, '已经报名');
      return {
        view: info(t),
        execute: async () => {
          await T.enroll(b.domainId, t.docId, u);
          return { saved: true };
        },
      };
    }),
    training_delete: change(
      'homework.delete',
      '删除训练及其附件和进度',
      { trainingId },
      ['trainingId'],
      async (u, b) => {
        const t = await load(u, b, true);
        return {
          view: info(t),
          stamp: t,
          execute: async () => {
            await T.del(b.domainId, t.docId);
            if (t.files?.length)
              await StorageModel.del(
                t.files.map((f: any) => ['training', b.domainId, t.docId, f.name].join('/')),
                u,
              );
            return { deleted: true };
          },
        };
      },
    ),
  };
}
