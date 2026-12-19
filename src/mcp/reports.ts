// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { PERM } from 'hydrooj';
import { Access, ensure, inScope } from './access';
import { operations } from './operations';
import { choice, str, num } from './registry';
import { nativeAccess } from './native';
import { download, take } from './files';
import type { Services } from './tools';
import { activationTable } from '../activation-hydro';

export function reportTools(a: Access, s: Services) {
  const students = operations(a, 'students', true),
    native = nativeAccess(a),
    format = choice('csv', 'xlsx'),
    q = str('姓名或用户名', 80),
    grade = str('年级'),
    school = str('学校');
  return {
    students_search: students.read(
      'students.read',
      '跨班级筛选学生基本资料',
      { q, page: num('页码'), status: choice('在校', '休学', '离校'), grade, school },
      [],
      async (u, b) => a.students.list(u, b.q, b.page, b.status, { grade: b.grade, school: b.school }),
    ),
    students_filters: students.read('students.read', '查询可选学校、年级和班级', {}, [], (u) =>
      a.students.filterOptions(u),
    ),
    activation_parse: operations(a, 'administration', true).read(
      'accounts.status',
      '解析激活名单并核对 UID 和姓名，未停用账号',
      { fileId: str('表格文件 ID'), sheet: str('工作表') },
      ['fileId'],
      async (u, b, g) => {
        await a.students.requireAdmin(u);
        const f = await take(a, g, b.fileId, 2 * 1024 * 1024);
        const { rows, preview } = await activationTable(s.activation, u, {
          filename: f.name,
          content: f.data.toString('base64'),
          sheet: b.sheet,
        });
        return {
          rows: rows.map((r) => ({ uid: Number(r.uid), ...(r.name ? { expectedName: r.name } : {}) })),
          preview: preview.map(({ fingerprint, ...item }: any) => item),
        };
      },
    ),
    exam_candidates: operations(a, 'exams').read(
      'exams.create',
      '列出可关联为模拟赛的原生比赛',
      {},
      [],
      async (u, b, g) => {
        await native(u, b.domainId, PERM.PERM_VIEW_CONTEST);
        const list = await s.exams.candidates(u, b.domainId);
        const docs = await s.exams.exams
          .find({ domainId: b.domainId, contestId: { $in: list.map((c) => c.id) } })
          .toArray();
        const hide = new Set(
          docs.filter((e) => !e.classIds.every((id) => inScope(g, id))).map((e) => e.contestId),
        );
        return list.filter((c) => !hide.has(c.id));
      },
    ),
    rating_board_download: operations(a, 'rating').read(
      'classes.read',
      '按网页口径导出 Rating 排行榜',
      { format, q, grade, school, mode: choice('all', 'recent') },
      [],
      async (u, b, g) => {
        const d = b.domainId;
        ensure(d !== 'system' || g.domains === '*', '全站榜单需全部范围授权', 403);
        await native(u, d, PERM.PERM_VIEW_RANKING);
        const f = await s.exports.download(u, 'rating', { ...b, classId: d === 'system' ? '' : d }, d);
        return download(a, g, f.filename, f.bytes);
      },
    ),
    rating_history_download: operations(a, 'rating', true).read(
      'classes.read',
      '按网页口径导出个人 Rating 历史',
      { uid: num('用户 UID'), format, period: choice('all', 'recent') },
      ['uid'],
      async (u, b, g) => {
        await native(u, 'system', PERM.PERM_VIEW_RANKING);
        const f = await s.exports.download(u, 'rating-history', b);
        return download(a, g, f.filename, f.bytes);
      },
    ),
  };
}
