// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import {
  DiscussionModel as D,
  MessageModel as M,
  PERM,
  PRIV,
  ProblemModel as P,
  SolutionModel as S,
  UserModel,
} from 'hydrooj';
import { Access, ensure } from './access';
import { nativeAccess } from './native';
import { operations, oid } from './operations';
import { flag, num, str } from './registry';

export function communityTools(a: Access) {
  const { read, change } = operations(a, 'community'),
    global = operations(a, 'community', true),
    native = nativeAccess(a);
  const permission = 'classes.read',
    pid = num('数字题号'),
    page = num('页码'),
    content = str('正文', 20000),
    uid = num('接收者 UID'),
    id = str('主题 ID', 24);
  async function problem(u: number, d: string, n: number) {
    const has = await native(u, d, PERM.PERM_VIEW_PROBLEM);
    const p = await P.get(d, n);
    ensure(
      p && !p.reference && (!p.hidden || p.owner === u || has(PERM.PERM_VIEW_PROBLEM_HIDDEN)),
      '请在可见原题下操作',
      403,
    );
    return p;
  }
  const post = (r: any) => ({
    id: r.docId,
    title: r.title,
    uid: r.owner,
    content: r.content,
    vote: r.vote,
    replies: r.reply?.map((v: any) => ({ id:v._id, uid: v.owner, content: v.content })),
  });
  return {
    problem_stats: read(permission, '查看题目提交统计与本人收藏状态', { pid }, ['pid'], async (u, b) => {
      const p = await problem(u, b.domainId, b.pid);
      return {
        pid: b.pid,
        title: p.title,
        submissions: p.nSubmit,
        accepted: p.nAccept,
        star: !!(await P.getStatus(b.domainId, b.pid, u))?.star,
      };
    }),
    problem_favorite: change(
      permission,
      '设置本人题目收藏',
      { pid, star: flag('收藏') },
      ['pid', 'star'],
      async (u, b) => ({
        view: { ...b, title: (await problem(u, b.domainId, b.pid)).title },
        execute: async () => {
          await P.setStar(b.domainId, b.pid, u, b.star);
          return { saved: true };
        },
      }),
    ),
    solution_list: read(permission, '浏览题解和评论', { pid, page }, ['pid'], async (u, b) => {
      await problem(u, b.domainId, b.pid);
      await native(u, b.domainId, PERM.PERM_VIEW_PROBLEM_SOLUTION);
      return (
        await S.getMulti(b.domainId, b.pid)
          .skip(((b.page || 1) - 1) * 10)
          .limit(10)
          .toArray()
      ).map(post);
    }),
    solution_publish: change(
      permission,
      '发表题解，指定 id 时回复题解',
      { pid, content, id },
      ['pid', 'content'],
      async (u, b) => {
        const p = await problem(u, b.domainId, b.pid),
          d = b.domainId;
        await native(u, d, PERM.PERM_VIEW_PROBLEM_SOLUTION);
        await native(u, d, b.id ? PERM.PERM_REPLY_PROBLEM_SOLUTION : PERM.PERM_CREATE_PROBLEM_SOLUTION);
        const r = b.id ? await S.get(d, oid(b.id)) : null;
        ensure(!b.id || r?.parentId === b.pid, '题解与题号不匹配');
        return {
          view: { title: p.title, ...b },
          stamp: r?.content,
          execute: async () => {
            if (r) await S.reply(d, r.docId, u, b.content);
            else return { id: String(await S.add(d, b.pid, u, b.content)) };
            return { saved: true };
          },
        };
      },
    ),
    discussion_list: read(permission, '查看题目讨论与回复', { pid, id, page }, ['pid'], async (u, b) => {
      const d = b.domainId;
      await problem(u, d, b.pid);
      await native(u, d, PERM.PERM_VIEW_DISCUSSION);
      if (!b.id)
        return (
          await D.getMulti(d, { parentType: 10, parentId: b.pid, hidden: { $ne: true } })
            .sort({ _id: -1 })
            .skip(((b.page || 1) - 1) * 20)
            .limit(20)
            .toArray()
        ).map(post);
      const doc = await D.get(d, oid(b.id));
      ensure(doc && !doc.hidden && doc.parentType === 10 && doc.parentId === b.pid, '主题不可见');
      return {
        ...post(doc),
        replies: (
          await D.getMultiReply(d, doc.docId)
            .skip(((b.page || 1) - 1) * 30)
            .limit(30)
            .toArray()
        ).map(post),
      };
    }),
    discussion_publish: change(
      permission,
      '发起或回复题目讨论',
      { pid, id, title: str('新主题标题', 100), content },
      ['pid', 'content'],
      async (u, b) => {
        const d = b.domainId,
          p = await problem(u, d, b.pid);
        await native(u, d, PERM.PERM_VIEW_DISCUSSION);
        await native(u, d, b.id ? PERM.PERM_REPLY_DISCUSSION : PERM.PERM_CREATE_DISCUSSION);
        const doc = b.id ? await D.get(d, oid(b.id)) : null;
        ensure(
          b.id ? doc && !doc.hidden && !doc.lock && doc.parentType === 10 && doc.parentId === b.pid : b.title,
          '请填写标题或核对主题',
        );
        return {
          view: { problem: p.title, topic: doc?.title, ...b },
          stamp: doc?.content,
          execute: async () => {
            const id = doc
              ? await D.addReply(d, doc.docId, u, b.content, '')
              : await D.add(d, 10, b.pid, u, b.title, b.content, null, false, false);
            return { id: String(id) };
          },
        };
      },
    ),
    message_send: change(
      permission,
      '向本域成员发送站内私信',
      { uid, content: str('站内消息', 2000) },
      ['uid', 'content'],
      async (u, b) => {
        await native(u, b.domainId, PERM.PERM_VIEW);
        const actor = await UserModel.getById(b.domainId, u);
        ensure(
          actor?.hasPriv(PRIV.PRIV_SEND_MESSAGE) && (await a.org.joined(b.domainId, b.uid)),
          '发送权限或收件人无效',
          403,
        );
        const to = await UserModel.getById(b.domainId, b.uid);
        ensure(to, '用户不存在');
        return {
          view: { ...b, recipient: to.uname },
          execute: async () => {
            await M.send(u, b.uid, b.content);
            return { saved: true };
          },
        };
      },
    ),
    messages_list: global.read(permission, '查询本人和指定账号的普通私信', { uid, page }, ['uid'], async (u, b) => {
      ensure(b.uid > 1 && u !== b.uid, '请选择普通用户会话');
      return M.getMulti(u)
        .filter({
          $or: [
            { from: u, to: b.uid },
            { from: b.uid, to: u },
          ],
          flag: { $in: [0, 1] },
        })
        .sort({ _id: -1 })
        .skip(((b.page || 1) - 1) * 30)
        .limit(30)
        .project({ _id: 1, content: 1, from: 1, to: 1 })
        .toArray();
    }),
  };
}
