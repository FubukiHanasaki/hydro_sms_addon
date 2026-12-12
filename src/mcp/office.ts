// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { randomUUID } from 'node:crypto';
import { Access, ensure, Grant } from './access';
import { download, take, temporary } from './files';
import { operations } from './operations';
import { arr, choice, flag, num, obj, str, type Args, type Run, type Tool } from './registry';
import type { Services } from './tools';
import { SENSITIVE_FIELDS } from '../types';
import { encodeExport } from '../exports';

const id = str('记录或批次 ID', 160),
  version = num('当前版本', 0),
  date = str('YYYY-MM-DD', 10),
  uid = num('UID');
const fileId = str('上传文件编号'),
  sheet = str('工作表名'),
  fileFields = { fileId, sheet };
const columns = arr(obj({ key: str('字段代码'), index: num('从零开始的列号', 0, 49) }, ['key', 'index']), 50);
const mapping = (b: Args) => Object.fromEntries(b.columns.map((x: Args) => [x.key, x.index]));
const period = { from: date, to: date },
  q = str('关键词', 80),
  page = num('页码', 1, 100000);
const details = {
  name: str('名称', 100),
  type: str('班型', 80),
  academicYear: str('学年', 80),
  schedule: str('上课安排', 200),
  location: str('地点', 200),
  description: str('班级公告', 50000),
  avatar: str('图标', 1000),
  langs: str('语言列表', 2000),
  share: str('共享域列表', 2000),
  status: choice('active', 'archived'),
};
const formats = choice('xlsx', 'csv');
const domainExports: Record<string, string> = {
  members: 'classes.export',
  courses: 'courses.export',
  attendance: 'courses.export',
  'attendance-summary': 'courses.export',
  plans: 'schedules.export',
  schedule: 'schedules.export',
  'class-summary': 'reports.export',
  'class-rating': 'reports.export',
  'rating-timeline': 'reports.export',
  'contest-analysis': 'reports.export',
};
const globalExports: Record<string, string> = {
  exams: 'exams.export',
  'academic-daily': 'reports.export',
  'academic-actual': 'reports.export',
  students: 'students.export',
  classes: 'classes.export',
  'bulk-result': 'students.promote',
  'import-result': 'students.import',
  'schedule-batch-result': 'schedules.batch',
  'schedule-batch-conflicts': 'schedules.batch',
};
export function officeTools(a: Access, s: Services) {
  const { org } = a,
    { materials, memberImports, studentImport, scheduleBatches, teaching, attendanceImports, bulk } = s;
  const { read, change } = operations(a, 'office'),
    global = operations(a, 'office', true);
  // Service previews carry a single-use, actor-bound ticket. Do not recreate them on approval.
  function batch(
    permission: string,
    title: string,
    fields: Args,
    required: string[],
    preview: Run,
    run: Run,
    domain = false,
  ): Tool {
    return { ...(domain ? read : global.read)(permission, title, fields, required, run), preview, write: true };
  }
  async function table(g: Grant, b: Args) {
    const f = await take(a, g, b.fileId, 2 * 1024 * 1024);
    return { filename: f.name, content: f.data.toString('base64'), sheet: b.sheet };
  }
  async function parse(u: number, b: Args, g: Grant, students: boolean) {
    const input = await table(g, b);
    const {
      headers,
      rows,
      mapping: guessed,
    } = students ? await studentImport.parse(u, input) : await scheduleBatches.parse(u, input);
    const selected = b.columns ? mapping(b) : guessed;
    if (students && !g.modules.includes('privateProfiles')) {
      for (const field of [...SENSITIVE_FIELDS, 'internalNote']) {
        const column = (selected as Args)[field];
        if (column !== undefined)
          ensure(!rows.some((row) => row.values[column]?.trim()), '导入联系方式和内部备注需额外授权', 403);
      }
    }
    return { filename: input.filename, headers, rows, mapping: selected };
  }
  function report(kinds: Record<string, string>, isGlobal: boolean) {
    const factory = isGlobal ? global.read : read;
    return factory(
      'reports.export',
      isGlobal ? '导出跨班报表与批次明细' : '导出班级报表与考勤',
      { kind: choice(...Object.keys(kinds)), format: formats, id, q, ...period, teacherUid: uid },
      ['kind'],
      async (u, b, g) => {
        const { kind, domainId, ...query } = b;
        if (query.teacherUid) query.teacherUid = String(query.teacherUid);
        await a.students.authorization.require(u, kinds[kind], isGlobal ? [] : [domainId]);
        const f = await s.exports.download(u, kind, { ...query, ...(domainId ? { classId: domainId } : {}) }, domainId);
        return download(a, g, f.filename, f.bytes);
      },
    );
  }
  return {
    class_create: global.change(
      'classes.create',
      '创建教学子域和班级',
      { ...details, target: str('新子域 ID', 64) },
      ['target', 'name'],
      async (u, { target, ...values }) => {
        ensure(/^[a-z0-9][a-z0-9_-]{0,63}$/.test(target), '请使用小写字母、数字、短横线或下划线');
        return {
          view: { target, ...values },
          execute: async () => {
            await org.classSave(u, null, { domainId: target, status: 'active', ...values, createDomain: true });
            return { id: target };
          },
        };
      },
    ),
    class_settings: read('classes.read', '查看班级设置和版本', {}, [], async (u, b) => {
      const row = await org.classDetail(u, b.domainId);
      return Object.fromEntries(
        Object.entries(row).filter(([k]) => Object.hasOwn(details, k) || k === 'version' || k === 'domainId'),
      );
    }),
    class_update: change('classes.update', '修改或归档班级', { version, ...details }, ['version'], async (u, b) => {
      const row = await org.classDetail(u, b.domainId);
      ensure(row.version === b.version, '班级资料已变化');
      const prev = Object.fromEntries(
        Object.entries(row).filter(([k]) => Object.hasOwn(details, k) && !['avatar', 'langs', 'share'].includes(k)),
      );
      return {
        view: b,
        stamp: prev,
        execute: async () => {
          await org.classSave(u, b.domainId, { ...prev, ...b });
          return { saved: true };
        },
      };
    }),
    class_pin: change('classes.read', '调整本人置顶班级', { pinned: flag('是否置顶') }, ['pinned'], async (u, b) => ({
      view: b,
      execute: () => org.setPin(u, b.domainId, { pinned: b.pinned }),
    })),
    class_bulletin: change(
      'classes.bulletin',
      '发布或清空公告',
      { version, description: details.description, clear: flag('清空公告') },
      ['version'],
      async (u, b) => {
        ensure(!!b.clear !== !!b.description, '请提供公告或指定清空');
        return {
          view: b,
          execute: async () => {
            await org.bulletinSave(u, b.domainId, { version: b.version, description: b.description || '' });
            return { saved: true };
          },
        };
      },
    ),
    class_materials: read('classes.bulletin', '列出或下载班级资料', { id }, [], async (u, b, g) => {
      const files = await materials.list(u, b.domainId);
      if (!b.id) return { files };
      ensure(
        files.some((f) => f.id === b.id),
        '本班没有这份资料',
      );
      const f = await materials.download(u, b.id),
        chunks = [];
      for await (const chunk of f.body) chunks.push(Buffer.from(chunk));
      return download(a, g, f.filename, Buffer.concat(chunks));
    }),
    class_material_upload: change('classes.bulletin', '上传学习资料', { fileId }, ['fileId'], async (u, b, g) => {
      const f = await take(a, g, b.fileId);
      return {
        view: { name: f.name, size: f.size, sha256: f.hash },
        execute: () =>
          temporary(f, (filepath) =>
            materials.upload(u, b.domainId, { originalFilename: f.name, size: f.size, filepath }),
          ),
      };
    }),
    class_member_import: batch(
      'classes.members',
      '按 UID 导入班级成员',
      fileFields,
      ['fileId'],
      async (u, b, g) => {
        const j = await memberImports.preview(u, b.domainId, await table(g, b));
        return { internalTicket: j._id, rows: j.rows, version: j.version };
      },
      (u, b, g, p) => memberImports.confirm(u, b.domainId, p.internalTicket),
      true,
    ),
    student_import_columns: global.read(
      'students.import',
      '识别学生表格列名与字段',
      fileFields,
      ['fileId'],
      async (u, b, g) => {
        const { rows, ...rest } = await studentImport.parse(u, await table(g, b));
        return { ...rest, count: rows.length };
      },
    ),
    student_import: batch(
      'students.import',
      '导入学生表格',
      {
        ...fileFields,
        columns,
        allowNewRows: arr(num('同名仍新建的行'), 1000),
        skipRows: arr(num('跳过的行'), 1000),
        usernamePrefix: str('账号前缀', 24),
        joinActivationPool: flag('加入激活池'),
      },
      ['fileId'],
      async (u, b, g) => {
        const { columns, fileId, sheet, ...options } = b;
        const { items, ...job } = await studentImport.preview(u, { ...(await parse(u, b, g, true)), ...options });
        return {
          ...job,
          internalTicket: job.id,
          rows: items?.map((i) => ({
            row: i.row,
            kind: i.kind,
            selected: i.selected,
            reason: i.reason,
            name: i.basic?.name,
          })),
        };
      },
      async (u, b, g, p) => {
        const r = await studentImport.execute(u, p.internalTicket);
        return { id: p.internalTicket, status: r.status };
      },
    ),
    student_import_history: global.read('students.import', '查询学生导入历史与处理结果', { id }, [], async (u, b) => {
      if (!b.id) return studentImport.history(u);
      const { items, ...job } = await studentImport.detail(u, b.id);
      return {
        ...job,
        rows: items?.map((i) => ({ row: i.row, kind: i.kind, selected: i.selected, done: i.done, reason: i.reason })),
      };
    }),
    student_import_resume: global.change('students.import', '继续本人中断的档案导入', { id }, ['id'], async (u, b) => {
      const { items, ...job } = await studentImport.detail(u, b.id);
      ensure(job.actor === u && !['preview', 'completed'].includes(job.status), '仅限本人未完成的正式批次');
      return {
        view: job,
        stamp: items,
        execute: async () => {
          const r = await studentImport.execute(u, b.id);
          return { id: b.id, status: r.status };
        },
      };
    }),
    student_promotion: batch(
      'students.promote',
      '批量升年级',
      { resumeIds: arr(id, 1000, 0) },
      [],
      (u, b) => bulk.preview(u, { ...b, kind: 'promotion' }),
      async (u, b, g, p) => {
        await bulk.execute(u, p.id, { confirmWarning: true });
        return { id: p.id, saved: true };
      },
    ),
    student_promotion_undo: global.change('students.promote', '撤销升年级', { id }, ['id'], async (u, b) => {
      const job = await bulk.detail(u, b.id);
      ensure(job.kind === 'promotion', '请选择升年级批次');
      return { view: { id: b.id, status: job.status }, stamp: job, execute: () => bulk.undo(u, b.id) };
    }),
    schedule_overview: global.read('schedules.read', '查看全局课表', { teacherUid: uid, ...period }, [], (u, b) =>
      teaching.scheduleBoard(u, b.teacherUid, b.from, b.to),
    ),
    course_candidates: global.read(
      'courses.roster',
      '搜索课程可补充的班外学生',
      { domainId: id, q },
      ['domainId', 'q'],
      (u, b) => s.academic.candidates(u, b.domainId, b.q),
    ),
    schedule_manage: change(
      'schedules.update',
      '归档、恢复或删除排课计划',
      { id, version, action: choice('archive', 'restore', 'delete') },
      ['id', 'version', 'action'],
      async (u, { domainId, ...b }) => ({
        view: b,
        execute: () => teaching.managePlan(u, domainId, b),
      }),
    ),
    schedule_import: batch(
      'schedules.batch',
      '按表格批量排课',
      { ...fileFields, columns },
      ['fileId'],
      async (u, b, g) => {
        const plan = await scheduleBatches.preview(u, { ...(await parse(u, b, g, false)), requestId: randomUUID() });
        return { ...plan, internalTicket: plan.id };
      },
      async (u, b, g, p) => {
        await scheduleBatches.confirm(u, p.internalTicket);
        return { id: p.internalTicket, saved: true };
      },
    ),
    schedule_batch: global.read('schedules.batch', '查询排课批次和冲突', { id }, ['id'], (u, b) =>
      scheduleBatches.detail(u, b.id),
    ),
    schedule_batch_cancel: global.change('schedules.batch', '取消排课批次', { id }, ['id'], async (u, b) => ({
      view: await scheduleBatches.detail(u, b.id),
      execute: () => scheduleBatches.cancel(u, b.id),
    })),
    course_roster_save: change(
      'courses.roster',
      '调整长期请假与应到名单',
      {
        effectiveFrom: date,
        version,
        entries: arr(obj({ uid, expectation: choice('expected', 'long-leave') }, ['uid', 'expectation']), 1000),
      },
      ['effectiveFrom', 'version', 'entries'],
      async (u, { domainId, ...b }) => ({
        view: b,
        execute: () => teaching.saveRoster(u, domainId, b),
      }),
    ),
    attendance_import: read(
      'courses.read',
      '读取考勤表，核对后将名单传给 course_save',
      { ...fileFields, columns, date, courseId: id, courseVersion: version, defaultStatus: str('默认考勤状态') },
      ['fileId'],
      async (u, b, g) => {
        const { domainId, columns, fileId, sheet, ...options } = b;
        return attendanceImports.preview(u, domainId, {
          ...options,
          file: await table(g, b),
          ...(columns ? { mapping: mapping(b) } : {}),
        });
      },
    ),
    academic_overview: global.read(
      'reports.read',
      '汇总跨班教务情况',
      { ...period, page, teacherUid: uid },
      [],
      (u, b) => s.academic.board(u, { ...b, teacherUid: b.teacherUid ? String(b.teacherUid) : '' }),
    ),
    report_download: report(domainExports, false),
    report_global_download: report(globalExports, true),
    standings_download: read(
      'exams.export',
      '导出模拟赛成绩',
      { contestId: id, format: formats },
      ['contestId'],
      async (u, b, g) => {
        const e = await s.exams.model(u, b.domainId, b.contestId);
        ensure(g.domains === '*' || e.classIds.every((v) => g.domains.includes(v)), '关联班级超出范围', 403);
        await a.students.authorization.require(u, 'exams.export', e.classIds);
        const data = await s.exams.standings(u, b.domainId, b.contestId, 0);
        const f = encodeExport(
          {
            name: '模拟赛成绩',
            headers: ['排名', 'UID', '姓名', '总分', ...data.problems.map((p: any) => '题 ' + p.pid)],
            rows: data.rows.map((r) => [r.rank, r.uid, r.name, r.score, ...r.scores.map((v) => v ?? '')]),
          },
          b.format || 'xlsx',
        );
        return download(a, g, f.filename, f.bytes);
      },
    ),
  };
}
