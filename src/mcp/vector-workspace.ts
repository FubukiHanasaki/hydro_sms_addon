// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { Access, ensure, type Grant } from './access';
import { operations } from './operations';
import { arr, choice, flag, num, obj, str, type Args, type Tool } from './registry';
import { bytes, invoke, routes, upload } from './site';
import { download } from './files';

export function workspaceVector(a: Access): Record<string, Tool> {
  const { read, change } = operations(a, 'vector'),
    jobs = operations(a, 'vectorImport');
  const view = 'problems.update',
    create = 'problems.create',
    page = num('页码'),
    id = str('向量题目编号'),
    jobId = str('本授权的任务号', 32),
    preset = choice('balanced', 'algorithm', 'statement', 'solution', 'model', 'semantic');
  const query = {
    q: str('关键词', 200),
    status: choice('all', 'pending', 'pending-only', 'native', 'legacy', 'invalid', 'partial', 'ready'),
  };
  const slice = (list: any[], p = 1) => ({
    total: list.length,
    page: p,
    rows: list.slice((p - 1) * 50, p * 50),
  });
  const api = async (u: number, b: Args, action: string, query: Args = {}, body?: Args) =>
    (await invoke(a, u, b.domainId, 'vector_bank_api', { params: { action }, query, body })).data;
  const imports = async (u: number, b: Args, action: string, query: Args = {}, body?: Args, file?: any) =>
    (await invoke(a, u, b.domainId, 'vector_bank_import', { params: { action }, query, body, file })).data;
  const owners = a.db.collection<any>('sms_mcp_vector_jobs');
  const owner = (g: Grant, d: string) => ({
    grant: g._id,
    revision: g.revision ?? 0,
    actor: g.actor,
    domain: d,
  });
  async function status(u: number, b: Args, g: Grant) {
    const meta = await owners.findOne({
      _id: b.jobId,
      ...owner(g, b.domainId),
      expiresAt: { $gt: new Date() },
    });
    ensure(meta, '任务过期或不属于本次授权', 404);
    if (meta.mode === 'upgrade') await a.students.authorization.require(u, view, [b.domainId]);
    const job = await imports(u, b, 'status', { id: b.jobId });
    ensure(job.mode === meta.mode, '导入方式已变化');
    return { ...job, hidden: meta.hidden };
  }
  async function migration(u: number, b: Args, full = false) {
    const data = await imports(u, b, 'migration'),
      s = b.status || 'all';
    const rows = data.items.filter(
      (r: Args) =>
        (s === 'all' ||
          (s === 'pending' ? r.status !== 'ready' : r.status === (s === 'pending-only' ? 'pending' : s))) &&
        (r.pid + ' ' + r.title).toLowerCase().includes((b.q || '').trim().toLowerCase()),
    );
    return {
      sync: data.sync,
      pending: data.pending,
      ...(full ? { rows, total: rows.length } : slice(rows, b.page)),
    };
  }
  const tools: Record<string, Tool> = {
    vector_manifest: read(
      view,
      '向量题目清单、预设、分类和可用维度，每页 50 题',
      { page },
      [],
      async (u, b) => {
        const { problems, links, ...meta } = await api(u, b, 'manifest');
        const part = slice(problems, b.page);
        return { ...meta, ...part, rows: part.rows.map((p) => ({ ...p, url: links[p.id] })) };
      },
    ),
    vector_detail: read(
      view,
      '读取向量工作台题目详情和已授权的分析',
      { id },
      ['id'],
      async (u, b) => (await invoke(a, u, b.domainId, 'vector_bank_detail', { params: { pid: b.id } })).data,
    ),
    vector_asset: read(
      view,
      '下载向量题面资源',
      { id, name: str('相对资源名，PNG、JPG、GIF 或 WebP', 1000) },
      ['id', 'name'],
      async (u, b, g) => {
        const buf = await bytes(
          await invoke(a, u, b.domainId, 'vector_bank_asset', {
            params: { pid: b.id },
            query: { name: b.name },
          }),
        );
        return download(a, g, b.name.split('/').at(-1), buf);
      },
    ),
    vector_evidence: read(view, '查看有证据权限的题目向量明细', { id }, ['id'], (u, b) =>
      api(u, b, 'vectors', { pid: b.id }),
    ),
    vector_health: read(view, '向量服务健康状态、索引版本与可见规模', {}, [], (u, b) => api(u, b, 'health')),
    vector_projection: read(view, '三维题云坐标，每页 50 点', { preset, page }, [], async (u, b) => {
      const { points, ...meta } = await api(
        u,
        b,
        'projection',
        {},
        { preset: b.preset || 'balanced', dimensions: 3 },
      );
      return { ...meta, ...slice(points, b.page) };
    }),
    vector_relations: read(
      view,
      '构建题目关系图',
      {
        id,
        preset,
        limit: num('邻接数量', 1, 10),
        tags: arr(str('标签'), 20),
        category: str('分类'),
        minimum: num('最低难度', 1, 10),
        maximum: num('最高难度', 1, 10),
        unknown: flag('未知难度'),
      },
      ['id'],
      (u, { domainId, id, preset = 'balanced', limit = 5, ...facets }) =>
        api(
          u,
          { domainId },
          'relations',
          {},
          {
            id,
            preset,
            limit,
            facets: { q: '', category: '', tags: [], minimum: 1, maximum: 10, unknown: true, ...facets },
          },
        ),
    ),
    vector_students: read('students.read', '向量工作台可选学生', { q: str('搜索词', 80) }, [], (u, b) =>
      api(u, b, 'students', b.q ? { q: b.q } : {}),
    ),
    vector_personal: read(
      'classes.read',
      '读取本人的练习清单',
      {},
      [],
      async (u, b) => (await api(u, b, 'plans')).personal,
    ),
    vector_personal_save: change(
      'classes.read',
      '保存本人练习清单',
      {
        revision: num('原版本', 0),
        title: str('标题', 80),
        note: str('说明', 1000),
        items: arr(
          obj({ id, target: choice('practice', 'simulation'), note: str('备注', 300) }, ['id', 'target']),
          30,
          0,
        ),
      },
      ['revision', 'title', 'items'],
      async (u, b) => {
        const plan = (await api(u, b, 'plans')).personal;
        ensure(plan?.revision === b.revision, '个人清单版本已变化', 409);
        return {
          view: b,
          stamp: plan,
          execute: async () => ({
            version: (
              await api(
                u,
                b,
                'plans',
                {},
                {
                  uid: u,
                  kind: 'personal',
                  title: b.title,
                  note: b.note || '',
                  revision: b.revision,
                  items: b.items.map((i: Args) => ({ note: '', ...i })),
                },
              )
            ).revision,
          }),
        };
      },
    ),
    vector_index_status: read(view, '查询向量索引状态', {}, [], (u, b) => api(u, b, 'index_status')),
    vector_index_sync: jobs.change(view, '重建本域向量索引', {}, [], async (u, b) => ({
      view: b,
      execute: () => api(u, b, 'index_sync', {}, {}),
    })),
    vector_migration: jobs.read(view, '题库适配检查，按状态、关键词筛选', { ...query, page }, [], (u, b) =>
      migration(u, b),
    ),
    vector_migration_export: jobs.change(
      view,
      '导出适配 CSV 或待适配材料 ZIP',
      { ...query, format: choice('csv', 'zip') },
      ['format'],
      async (u, b, g) => {
        const filter = { q: b.q || '', status: b.status || 'pending' },
          zip = b.format === 'zip';
        const data = await migration(u, { ...b, ...filter }, true);
        const rows = zip ? data.rows.filter((r: Args) => r.status !== 'ready') : data.rows;
        ensure(!zip || rows.length, '当前筛选没有待适配题目');
        return {
          view: { ...b, ...filter, matches: rows.length },
          stamp: rows,
          execute: async () => {
            const file = await invoke(a, u, b.domainId, 'vector_bank_import', {
              params: { action: zip ? 'export-package' : 'export' },
              query: filter,
            });
            return download(a, g, 'vector-migration.' + b.format, await bytes(file));
          },
        };
      },
    ),
    vector_audit: jobs.change(
      view,
      '核验单题向量材料并记录审计结果',
      { pid: num('原生题号') },
      ['pid'],
      async (u, b) => ({
        view: b,
        execute: async () => {
          const r = await imports(u, b, 'audit', {}, { docId: b.pid });
          return { ...r, status: r.valid ? 'valid' : 'invalid' };
        },
      }),
    ),
    vector_import_preview: {
      ...jobs.read(
        create,
        '上传并预检新版向量 ZIP，返回任务号和冲突清单',
        { fileId: str('文件编号'), mode: choice('vector', 'upgrade'), hidden: flag('新题默认隐藏') },
        ['fileId', 'mode'],
        async (u, b, g) => {
          if (b.mode === 'upgrade') await a.students.authorization.require(u, view, [b.domainId]);
          const file = await upload(a, g, b.fileId);
          ensure(/\.zip$/i.test(file.name), '请提供 ZIP 题包');
          const hidden = b.mode === 'vector' && (b.hidden ?? true);
          const job = await imports(u, b, 'upload', {}, { mode: b.mode, hidden: String(hidden) }, file);
          await owners.insertOne({
            _id: job.id,
            ...owner(g, b.domainId),
            hidden,
            mode: b.mode,
            expiresAt: new Date(job.expiresAt),
          });
          return { ...job, jobId: job.id, hidden };
        },
      ),
      write: true,
    },
    vector_import_status: jobs.read(
      create,
      '查询向量导入预检、升级进度和失败行',
      { jobId },
      ['jobId'],
      status,
    ),
    vector_import_diff: jobs.read(
      create,
      '查看升级前后的题面差异',
      { jobId, index: num('预检行 index', 0) },
      ['jobId', 'index'],
      async (u, b, g) => {
        await status(u, b, g);
        return imports(u, b, 'diff', { id: b.jobId, index: String(b.index) });
      },
    ),
    vector_import_commit: jobs.change(
      create,
      '确认导入或升级向量题包，保留原题提交记录',
      { jobId, confirmedSkips: arr(num('按预检顺序列出跳过行 index', 0), 5000, 0) },
      ['jobId'],
      async (u, b, g) => {
        const job = await status(u, b, g),
          skips = job.items.filter((r: Args) => r.skipped).map((r: Args) => r.index);
        ensure(
          job.status === 'prepared' && JSON.stringify(skips) === JSON.stringify(b.confirmedSkips || []),
          '检查预检状态并明确列出全部跳过行',
          409,
        );
        return {
          view: {
            ...b,
            mode: job.mode,
            hidden: job.hidden,
            total: job.total,
            items: job.items.map((r: Args) => ({
              pid: r.pid,
              title: r.title,
              index: r.index,
              skip: r.skipped,
              reason: r.error,
              statementChanged: r.statementChanged,
              metadata: r.metadata,
            })),
          },
          stamp: job,
          execute: async () => {
            const r = await imports(u, b, 'commit', {}, { id: b.jobId, confirmedSkips: skips });
            return { id: r.id, status: r.status };
          },
        };
      },
    ),
  };
  for (const [name, t] of Object.entries(tools)) {
    t.available = () =>
      !!routes(a)?.route(t.area === 'vectorImport' ? 'vector_bank_import' : 'vector_bank_api');
    if (t.area === 'vectorImport') t.modules = ['vector'];
    if (name === 'vector_migration_export' || name === 'vector_asset')
      t.modules = [...(t.modules || []), 'files'];
  }
  return tools;
}
