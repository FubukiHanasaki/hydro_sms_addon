// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { randomUUID } from 'node:crypto';
import { Access, ensure, secret } from './access';
import { arr, choice, flag, num, obj, str } from './registry';
import { operations } from './operations';
import { download } from './files';
import { DIFFICULTIES } from '../rating-core';
import type { Services } from './tools';

const uid = num('Hydro UID'),
  q = str('关键词', 80),
  page = num('页码', 1, 100000),
  username = str('用户名', 100),
  version = num('账号版本', 0);
export function adminTools(a: Access, { accounts, activation, bulk, rating, exams, exports }: Services) {
  const { read, change } = operations(a, 'administration', true);
  const auth = a.students.authorization;
  const ratings = operations(a, 'office', true);
  const accountChange = (action: 'status' | 'rename') =>
    change(
      'accounts.' + action,
      action === 'rename' ? '修改普通账号用户名' : '启停普通账号',
      { uid, version, ...(action === 'rename' ? { username } : { enabled: flag('启用账号') }) },
      ['uid', 'version', action === 'rename' ? 'username' : 'enabled'],
      async (u, { uid, ...b }) => {
        await auth.require(u, 'accounts.read');
        const target = await a.db.collection<any>('user').findOne({ _id: uid }, { projection: { uname: 1, priv: 1 } });
        ensure(target && uid !== u, '账号不存在或为本人', 403);
        await activation.protected(uid);
        return {
          view: { uid, previous: target.uname, ...b },
          stamp: target,
          execute: async () => {
            await accounts.update(u, uid, { ...b, action });
            return { uid, saved: true };
          },
        };
      },
    );
  return {
    accounts_list: read(
      'accounts.read',
      '按用户名或档案姓名搜索账号',
      { q, enabled: choice('enabled', 'disabled'), page },
      [],
      (u, b) => accounts.list(u, b.q, b.enabled, b.page),
    ),
    account_create: change(
      'accounts.create',
      '创建普通账号，初始密码随机且不返回，登录前须由管理员在网页设置',
      { username },
      ['username'],
      async (u, b) => {
        const username = accounts.username(b.username);
        return {
          view: { username, login: '须在网页单独设置密码' },
          execute: () => accounts.create(u, { username, password: secret(''), requestId: randomUUID() }),
        };
      },
    ),
    account_rename: accountChange('rename'),
    account_status: accountChange('status'),
    accounts_provision: {
      ...read(
        'accounts.provision',
        '为缺失账号的档案批量补建账号',
        { joinActivationPool: flag('加入激活池') },
        ['joinActivationPool'],
        async (u, b, g, p) => {
          await bulk.execute(u, p.id, { confirmWarning: true });
          return { id: p.id, saved: true };
        },
      ),
      write: true,
      preview: (u: number, b: any) => bulk.preview(u, { kind: 'provision', ...b }),
    },
    batch_history: read('accounts.read', '查询批量操作历史', {}, [], async (u) => bulk.history(u)),
    activation_list: read(
      'accounts.read',
      '查询激活池和待恢复任务',
      { q, page, jobPage: page, status: choice('pending', 'preparing', 'active', 'retired') },
      [],
      (u, b) => activation.admin(u, b),
    ),
    activation_enroll: change(
      'accounts.status',
      '停用指定账号并加入激活池',
      { rows: arr(obj({ uid, name: str('档案名'), expectedName: str('表格中的姓名') }, ['uid']), 1000) },
      ['rows'],
      async (u, b) => {
        const entries = b.rows.map((r: { uid:number; name?: string; expectedName?: string }) => {
          ensure(!r.name || !r.expectedName || r.name === r.expectedName, '两处姓名不一致');
          return { uid: r.uid, name: r.name || r.expectedName };
        });
        const rows = await activation.poolPreview(u, entries);
        ensure(
          rows.every((r) => !r.error),
          rows.find((r) => r.error)?.error || '名单不可用',
        );
        return {
          view: { disabledImmediately: b.rows },
          stamp: rows,
          execute: () => activation.enroll(u, { rows: entries, confirmDisable: true }),
        };
      },
    ),
    activation_configure: change(
      'accounts.status',
      '设置学生自助激活入口',
      { enabled: flag('启用') },
      ['enabled'],
      async (u, b) => {
        await a.students.requireAdmin(u);
        return {
          view: { ...b, before: await activation.enabled() },
          execute: async () => {
            await activation.configure(u, b);
            return { saved: true };
          },
        };
      },
    ),
    activation_resume: change(
      'accounts.status',
      '恢复本人已授权且凭据已就绪的接管任务',
      { id: str('接管任务 ID') },
      ['id'],
      async (u, b) => {
        await a.students.requireAdmin(u);
        const job = await activation.jobs.findOne(
          { _id: b.id, passwordReady: true, state: { $ne: 'complete' } },
          { projection: { from: 1, to: 1, state: 1 } },
        );
        ensure(job, '没有可安全恢复的任务');
        return {
          view: { ...job },
          execute: async () => {
            await activation.resume(b.id);
            return { id: b.id, saved: true };
          },
        };
      },
    ),
    permission_policy: read('audit.read', '查看教务权限模板、绑定和临时授权', {}, [], (u) => auth.manage(u)),
    account_permissions: read('audit.read', '核对账号实际权限与依赖', { uid }, [], async (u, b) => {
      if (b.uid && b.uid !== u) await auth.requireAdmin(u);
      return auth.snapshot(b.uid || u);
    }),
    audit_list: read('audit.read', '查看教务审计记录', {}, [], (u) => a.students.auditList(u)),
    admin_export: read(
      'audit.read',
      '导出授权、审计或账号列表',
      { kind: choice('accounts', 'audit', 'permissions', 'module-permissions'), q, format: choice('csv', 'xlsx') },
      ['kind'],
      async (u, b, g) => {
        const f = await exports.download(u, b.kind, { q: b.q, format: b.format });
        return download(a, g, f.filename, f.bytes);
      },
    ),
    rating_settings: ratings.read('rating.configure', '查看 Rating 计分设置', {}, [], (u) => rating.configList(u)),
    rating_configure: ratings.change(
      'rating.configure',
      '调整比赛 Rating 设置',
      {
        domainId: str('子域'),
        contestId: str('比赛 ID', 24),
        difficulty: choice(...DIFFICULTIES),
        enabled: flag('是否计分'),
      },
      ['domainId', 'contestId', 'difficulty', 'enabled'],
      async (u, b) => {
        const current = await a.db
          .collection('sms_rating_contests')
          .findOne({ _id: exams.key(b.domainId, b.contestId) as any });
        return {
          view: b,
          stamp: current,
          execute: async () => {
            await rating.configure(u, b);
            return { saved: true };
          },
        };
      },
    ),
    rating_import: ratings.change(
      'rating.import',
      '导入历史 Rating',
      {
        records: arr(
          obj({ uid, rating: num('Rating', 0, 100000), recordedAt: str('带时区的时间', 50) }, [
            'uid',
            'rating',
            'recordedAt',
          ]),
          500,
        ),
      },
      ['records'],
      async (u, b) => {
        const preview = await rating.importRecords(u, { ...b, preview: true });
        return {
          view: { ...preview, records: b.records },
          execute: () => rating.importRecords(u, { ...b, revision: preview.revision }),
        };
      },
    ),
    rating_recalculate: ratings.change(
      'rating.recalculate',
      '按当前引擎同步 Rating，保留已核验快照',
      {},
      [],
      async (u) => ({
        view: { revision: (await rating.head()).revision },
        execute: async () => {
          await rating.sync(u);
          return { version: (await rating.head()).revision };
        },
      }),
    ),
    exams_initialize: {
      ...ratings.read(
        'exams.review',
        '首次初始化模拟赛与历史计分',
        { ratedKeys: arr(str('域:比赛 ID'), 2000, 0) },
        ['ratedKeys'],
        (u, b, g, p) =>
          exams.initializationConfirm(u, {
            id: p.internalTicket,
            ratedKeys: b.ratedKeys,
            acknowledgeRatingChanges: true,
          }),
      ),
      write: true,
      async preview(u: number, b: any) {
        const { id, ...preview } = await exams.initializationPreview(u);
        return { ...preview, ratedKeys: b.ratedKeys, internalTicket: id };
      },
    },
  };
}
