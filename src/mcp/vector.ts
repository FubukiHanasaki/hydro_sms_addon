// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { PERM } from 'hydrooj';
import { Access, ensure, type Grant } from './access';
import { operations } from './operations';
import { arr, choice, flag, num, obj, str, type Args, type Tool } from './registry';
import { take } from './files';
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
  async function textFile(g: Grant, id: string) {
    const file = await take(a, g, id, 128 * 1024);
    ensure(/\.(md|markdown|txt)$/i.test(file.name), '仅支持 Markdown 或 TXT 文件');
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(file.data);
    } catch {
      ensure(false, '请使用 UTF-8 编码的文本文件');
    }
    ensure(
      text.trim() && !text.includes('\0') && text.length <= 32000,
      '文件须为非空文本，每份最多 32,000 字符',
    );
    return text;
  }
  async function duplicates(u: number, g: Grant, query: Args | null) {
    await nativeAccess(a)(u, 'system', PERM.PERM_CREATE_PROBLEM);
    const check = bridge()?.duplicateCheck;
    ensure(typeof check === 'function', '请升级向量题库并启用主域原生题库');
    let payload = null;
    if (query) {
      const { statement, statementFileId, solution, solutionFileId, semantic = false } = query;
      ensure(!!statement !== !!statementFileId, '请在 statement 和 statementFileId 中提供一份题面');
      ensure(solution === undefined || !solutionFileId, '题解文本与题解文件只能提供一份');
      ensure(
        semantic || (!solution && !solutionFileId),
        '题解仅用于语义查重。设置 semantic=true 会将题面及题解发送到站点配置的外部编码服务',
      );
      payload = {
        statement: statementFileId ? await textFile(g, statementFileId) : statement,
        solution: solutionFileId ? await textFile(g, solutionFileId) : (solution ?? ''),
        semantic,
      };
      await a.limit('vector-duplicates:' + u, 12);
    }
    try {
      return await check(u, g.domains, payload);
    } catch (e: any) {
      if (e?.status === 429) ensure(false, '查重服务繁忙，请稍后重试', 429);
      if (e?.status === 422) ensure(false, '请检查题面、题解长度及编码服务的输入限制');
      if (e?.status === 503)
        ensure(
          false,
          query?.semantic
            ? '语义查重不可用，请检查编码服务配置或改用原文查重'
            : '向量服务暂不可用，请稍后重试',
          503,
        );
      ensure(false, '查重需要主域上传题目权限及向量题库授权', 403);
    }
  }
  const main = { domainId: choice('system') };
  const facets = {
    q: str('关键词'),
    tags: arr(str('标签'), 20, 0),
    category: str('分类'),
    minimum: num('最低难度', 1, 10),
    maximum: num('最高难度', 1, 10),
    unknown: flag('包含未知难度'),
  };
  const filter = (b: Args) => ({
    q: '',
    tags: [],
    category: '',
    minimum: 1,
    maximum: 10,
    unknown: true,
    ...b,
  });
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
        call(u, domainId, 'neighbors', {
          id,
          preset: preset || 'balanced',
          limit: limit || 8,
          facets: filter(b),
        }),
    ),
    vector_compare: read(
      view,
      '对比两道题',
      { a: pid, b: pid, preset },
      ['a', 'b'],
      (u, { domainId, ...b }) => call(u, domainId, 'compare', { preset: 'balanced', ...b }),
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
          obj({ id: pid, target: choice('practice', 'simulation'), note: str('备注', 300) }, [
            'id',
            'target',
          ]),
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
  // Older vector plugins support the original six operations only.
  const available = () => typeof bridge()?.duplicateCheck === 'function';
  tools.vector_duplicate_status = {
    ...read('problems.create', '查询题面查重是否已配置语义编码服务', main, [], (u, _args, g) =>
      duplicates(u, g, null),
    ),
    available,
  };
  tools.vector_duplicate_check = {
    ...read(
      'problems.create',
      '题面查重（可附题解）',
      {
        ...main,
        statement: str('完整题面，保留 Markdown 和换行', 32000),
        statementFileId: str('暂存的 UTF-8 Markdown 或 TXT 题面文件编号，和 statement 二选一'),
        solutionFileId: str('暂存的 UTF-8 Markdown 或 TXT 题解文件编号，和 solution 互斥'),
        solution: { ...str('可选题解，仅在 semantic=true 时使用', 32000), minLength: 0 },
        semantic: flag('默认 false，仅比对原文。true 会将题面和可选题解发送到站点配置的外部编码服务'),
      },
      [],
      (u, args, g) => duplicates(u, g, args),
      '提供 statement 或 statementFileId，在授权域的新版向量题库中查重，含隐藏题的匹配摘要，最多返回 10 条。默认仅核对原文。设置 semantic=true 会将题面和可选题解发送到站点配置的外部编码服务进行语义比较。',
    ),
    available,
    openWorld: true,
  };
  return tools;
}
