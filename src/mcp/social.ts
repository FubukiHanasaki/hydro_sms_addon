// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import {
  DiscussionModel as D,
  ContestModel as C,
  MessageModel as M,
  PERM,
  SolutionModel as S,
} from 'hydrooj';
import { Access, Grant, ensure, inScope } from './access';
import { nativeAccess } from './native';
import { operations, oid } from './operations';
import { Args, choice, flag, num, str } from './registry';
import { invoke } from './site';
import type { Services } from './tools';
const id = str('主题 ID', 24),
  content = str('正文', 20000),
  title = str('标题', 100),
  replyId = str('一级回复 ID', 24),
  tailId = str('楼中楼 ID', 24);
const type = choice('node', 'problem', 'training', 'contest', 'homework'),
  name = str('板块名称、数字题号、训练、作业或比赛 ID', 100);
const kinds: Args = { node: 20, problem: 10, training: 40, contest: 30, homework: 30 };
const fields = { type, name },
  flags = { pin: flag('置顶'), highlight: flag('加精') };
const post = (v: any): any => ({
  id: String(v.docId ?? v._id),
  title: v.title,
  uid: v.owner,
  content: v.content,
  pin: v.pin,
  lock: v.lock,
  highlight: v.highlight,
  react: v.react,
  replies: v.reply?.map(post),
});
export function social(a: Access, { exams }: Services) {
  const { read, change } = operations(a, 'community'),
    perm = 'classes.read',
    native = nativeAccess(a);
  async function context(u: number, b: Args, g: Grant) {
    const d = b.domainId;
    await native(u, d, PERM.PERM_VIEW_DISCUSSION);
    if (b.type === 'node') ensure(await D.getNode(d, b.name), '请选择现有板块');
    if (b.type === 'problem') ensure(/^[1-9]\d*$/.test(b.name), '请用数字题号');
    if (b.type === 'training') ensure(g.modules.includes('training'), '需要训练授权', 403);
    if (kinds[b.type] === 30) {
      const t = await C.get(d, oid(b.name)),
        hw = t.rule === 'homework';
      ensure(
        hw === (b.type === 'homework') && g.modules.includes(hw ? 'homework' : 'exams'),
        '请核对类型和授权',
        403,
      );
      if (!hw) await exams.assertVisible(u, d, b.name);
      const e = await exams.exams.findOne({ _id: exams.key(d, b.name) }),
        ids = e?.classIds || [d];
      ensure(
        ids.every((v) => inScope(g, v)),
        '关联班级超出授权范围',
        403,
      );
      await a.students.authorization.require(u, hw ? 'homework.read' : 'exams.read', ids);
    }
    return { type: b.type, name: b.name };
  }
  async function detail(u: number, b: Args, g: Grant) {
    await context(u, b, g);
    const r = await invoke(a, u, b.domainId, 'discussion_detail', {
      params: { did: b.id },
      query: { page: b.page || 1 },
    });
    ensure(
      r.ddoc && r.ddoc.parentType === kinds[b.type] && String(r.ddoc.parentId) === b.name,
      '主题与板块不匹配',
    );
    return r;
  }
  return {
    solution_manage: change(
      perm,
      '修改、删除题解与评论或赞踩题解',
      {
        pid: num('题号'),
        id,
        replyId,
        action: choice(
          'edit_solution',
          'delete_solution',
          'edit_reply',
          'delete_reply',
          'upvote',
          'downvote',
        ),
        content,
      },
      ['pid', 'id', 'action'],
      async (u, b) => {
        const d = b.domainId;
        await native(u, d, PERM.PERM_VIEW_PROBLEM_SOLUTION);
        const params = { pid: String(b.pid) },
          p = await S.get(d, oid(b.id));
        ensure(p?.parentId === b.pid, '题解与题目不匹配');
        await invoke(a, u, d, 'problem_solution', { params, query: { sid: b.id } });
        const reply = b.action.endsWith('_reply');
        if (reply) ensure(b.replyId && p.reply?.some((r: any) => String(r._id) === b.replyId), '回复不存在');
        if (b.action.startsWith('edit')) ensure(b.content, '请填写正文');
        const body: Args = { operation: b.action, psid: b.id };
        if (reply) body.psrid = b.replyId;
        if (b.content) body.content = b.content;
        return {
          view: b,
          stamp: p,
          execute: async () => {
            await invoke(a, u, d, 'problem_solution', { params, body });
            return { saved: true };
          },
        };
      },
    ),
    discussion_nodes: read(perm, '列出讨论板块', {}, [], async (u, b) => {
      await native(u, b.domainId, PERM.PERM_VIEW_DISCUSSION);
      return (await D.getNodes(b.domainId)).map((v: any) => ({
        name: v.docId,
        category: v.category,
        title: v.title,
      }));
    }),
    discussion_browse: read(
      perm,
      '按板块、题目、训练、作业或比赛查看主题与楼中楼',
      { ...fields, id, page: num('页码') },
      ['type', 'name'],
      async (u, b, g) => {
        if (b.id) {
          const r = await detail(u, b, g);
          return {
            topic: post(r.ddoc),
            pages: r.pcount,
            replies: r.drdocs.map(post),
            reactions: r.reactions,
          };
        }
        const params = await context(u, b, g);
        const r = await invoke(a, u, b.domainId, 'discussion_node', { params, query: { page: b.page || 1 } });
        return { topics: r.ddocs.map(post), pages: r.dpcount };
      },
    ),
    discussion_create: change(
      perm,
      '在指定板块发表主题',
      { ...fields, title, content, ...flags },
      ['type', 'name', 'title', 'content'],
      async (u, b, g) => {
        const params = await context(u, b, g);
        await invoke(a, u, b.domainId, 'discussion_create', { params });
        return {
          view: b,
          execute: async () => {
            const r = await invoke(a, u, b.domainId, 'discussion_create', {
              params,
              body: { title: b.title, content: b.content, pin: !!b.pin, highlight: !!b.highlight },
            });
            return { id: String(r.did) };
          },
        };
      },
    ),
    discussion_manage: change(
      perm,
      '管理主题、回复与楼中楼，收藏、表态或锁帖',
      {
        ...fields,
        id,
        action: choice(
          'update',
          'delete',
          'reply',
          'edit_reply',
          'delete_reply',
          'tail_reply',
          'edit_tail_reply',
          'delete_tail_reply',
          'star',
          'set_lock',
          'reaction',
        ),
        replyId,
        tailId,
        content,
        title,
        ...flags,
        enabled: flag('开启或取消'),
        emoji: str('表情', 32),
      },
      ['type', 'name', 'id', 'action'],
      async (u, b, g) => {
        const d = b.domainId,
          op = b.action,
          r = await detail(u, b, g),
          doc = r.ddoc;
        const body: Args = { operation: op };
        let reply;
        if (op.endsWith('_reply') || (op === 'reaction' && b.replyId)) {
          ensure(b.replyId, '需要回复 ID');
          reply = await D.getReply(d, oid(b.replyId));
          ensure(reply && String(reply.parentId) === b.id, '回复与主题不符');
          body.drid = b.replyId;
          if (op.endsWith('_tail_reply')) {
            ensure(b.tailId && reply.reply?.some((v: any) => String(v._id) === b.tailId), '楼中楼与回复不符');
            body.drrid = b.tailId;
          }
        }
        if (op === 'update')
          Object.assign(body, {
            title: b.title ?? doc.title,
            content: b.content ?? doc.content,
            pin: b.pin ?? !!doc.pin,
            highlight: b.highlight ?? !!doc.highlight,
          });
        if (op.endsWith('reply') && !op.startsWith('delete')) {
          ensure(b.content, '请填写回复');
          body.content = b.content;
        }
        if (['star', 'set_lock', 'reaction'].includes(op)) {
          ensure(typeof b.enabled === 'boolean', '请明确开启或取消');
          if (op === 'reaction') {
            ensure(b.emoji, '请选择表情');
            Object.assign(body, {
              nodeType: reply ? 'drid' : 'did',
              id: b.replyId || b.id,
              emoji: b.emoji,
              reverse: !b.enabled,
            });
          } else body[op === 'star' ? 'star' : 'lock'] = b.enabled;
        }
        return {
          view: { ...b, topic: doc.title },
          stamp: [doc.content, doc.lock, doc.pin, doc.highlight, reply],
          execute: async () => {
            await invoke(
              a,
              u,
              d,
              ['update', 'delete'].includes(op) ? 'discussion_edit' : 'discussion_detail',
              { params: { did: b.id }, body },
            );
            return { saved: true };
          },
        };
      },
    ),
    message_delete: operations(a, 'community', true).change(
      perm,
      '删除本人发出的普通私信',
      { id },
      ['id'],
      async (u, b) => {
        const m = await M.get(oid(b.id));
        ensure(m?.from === u && [0, 1].includes(m.flag), '只能删除本人发出的普通私信', 403);
        return {
          view: { ...b, to: m.to },
          stamp: m,
          execute: async () => {
            await invoke(a, u, 'system', 'home_messages', {
              body: { operation: 'delete_message', messageId: b.id },
            });
            return { deleted: true };
          },
        };
      },
    ),
  };
}
