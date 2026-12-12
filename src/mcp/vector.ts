// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { PERM } from 'hydrooj';
import { Access, ensure } from './access';
import { operations } from './operations';
import { arr, choice, flag, num, obj, str, type Args, type Tool } from './registry';
import { nativeAccess } from './native';

const bridge = () => (globalThis as any)[Symbol.for('hydro.vector-bank.mcp.v1')];
export function vectorTools(a: Access) {
  const { read, change } = operations(a, 'vector'),
    view = 'problems.update',
    pid = str('向量库题目 ID'),
    uid = num('学生 UID');
  const preset = choice('balanced', 'algorithm', 'statement', 'solution', 'model', 'semantic');
  async function call(u: number, d: string, action: string, payload: Args) {
    await nativeAccess(a)(u, d, PERM.PERM_VIEW_PROBLEM);
    const run = bridge();
    ensure(typeof run === 'function', '此站点未安装支持 MCP 的向量题库');
    try {
      return await run(u, d, action, payload);
    } catch (e: any) {
      ensure(
        false,
        e?.status === 422 ? '请检查向量查询条件、预设与清单格式' : '向量库未开放、权限不足或服务暂不可用',
        e?.status === 422 ? 400 : 403,
      );
    }
  }
  const facets = {
    q: str('关键词'),
    tags: arr(str('标签'), 20, 0),
    category: str('分类'),
    minimum: num('最低难度', 1, 10),
    maximum: num('最高难度', 1, 10),
    unknown: flag('包含未知难度'),
  };
  const filter = (b: Args) => ({ q: '', tags: [], category: '', minimum: 1, maximum: 10, unknown: true, ...b });
  const tools: Record<string, Tool> = {
    vector_search: read(
      view,
      '按关键词、标签和难度检索向量题库',
      { ...facets, preset, page: num('页码') },
      [],
      async (u, { domainId, preset, page = 1, ...b }) => {
        const rows = await call(u, domainId, 'filter', { facets: filter(b), preset: preset || 'balanced' });
        return { total: rows.length, rows: rows.slice((page - 1) * 50, page * 50) };
      },
    ),
    vector_neighbors: read(
      view,
      '查找相似题',
      { id: pid, preset, limit: num('条数', 1, 30), ...facets },
      ['id'],
      (u, { domainId, id, preset, limit, ...b }) =>
        call(u, domainId, 'neighbors', { id, preset: preset || 'balanced', limit: limit || 8, facets: filter(b) }),
    ),
    vector_compare: read(view, '对比两道题', { a: pid, b: pid, preset }, ['a', 'b'], (u, { domainId, ...b }) =>
      call(u, domainId, 'compare', { preset: 'balanced', ...b }),
    ),
    vector_training: read(
      'students.read',
      '查询向量训练进展',
      { uid, since: str('起始日期'), until: str('截止日期') },
      ['uid'],
      (u, { domainId, ...b }) => call(u, domainId, 'training', b),
    ),
    vector_plan: read('students.read', '查询教师安排的练习清单', { uid }, ['uid'], (u, { domainId, ...b }) =>
      call(u, domainId, 'plan', b),
    ),
    vector_assign: change(
      'courses.update',
      '保存向量练习清单',
      {
        uid,
        title: str('标题', 80),
        note: str('备注', 1000),
        revision: num('当前版本', 0),
        items: arr(
          obj({ id: pid, target: choice('practice', 'simulation'), note: str('备注', 300) }, ['id', 'target']),
          30,
          0,
        ),
      },
      ['uid', 'title', 'revision', 'items'],
      async (u, { domainId, ...b }) => {
        const current = await call(u, domainId, 'plan', { uid: b.uid });
        ensure(current.editable && current.revision === b.revision, '无权分配或清单版本已变化');
        return {
          view: b,
          stamp: current,
          execute: async () => {
            const r = await call(u, domainId, 'plans', {
              note: '',
              ...b,
              kind: 'assigned',
              items: b.items.map((i: Args) => ({ note: '', ...i })),
            });
            return { version: r.revision };
          },
        };
      },
    ),
  };
  for (const t of Object.values(tools)) t.available = () => typeof bridge() === 'function';
  return tools;
}
