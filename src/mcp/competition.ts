// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { ContestModel as C, ProblemModel as P, PERM, UserModel, RecordModel as R, STATUS } from 'hydrooj';
import { Access, Grant, ensure, inScope } from './access';
import { oid, operations } from './operations';
import { choice, num, str, flag, Args, Tool } from './registry';
import { nativeAccess } from './native';
import { download } from './files';
import { invoke, bytes, upload } from './site';
import { editable } from './bank';
import type { Services } from './tools';

const contestId = str('比赛 ID', 24),
  homeworkId = str('作业 ID', 24),
  pid = num('数字题号'),
  fileId = str('本人授权内的文件 ID');
const all = flag('导出全部提交，默认仅计分提交');
export function competition(a: Access, { exams }: Services) {
  const native = nativeAccess(a),
    personal = operations(a, 'personal'),
    auth = a.students.authorization;
  async function load(u: number, b: Args, g: Grant, hw = false, manage = false) {
    const d = b.domainId,
      id = hw ? b.homeworkId : b.contestId;
    ensure(
      g.modules.includes(hw ? 'homework' : manage ? 'paper' : 'exams') && id,
      '请核对模块授权与比赛或作业 ID',
      403,
    );
    const has = await native(u, d, hw ? PERM.PERM_VIEW_HOMEWORK : PERM.PERM_VIEW_CONTEST);
    const t = await C.get(d, oid(id));
    ensure((t.rule === 'homework') === hw, '类型不匹配');
    const own = t.owner === u || t.maintainer?.includes(u);
    if (
      !own &&
      t.assign?.length &&
      !has(hw ? PERM.PERM_VIEW_HIDDEN_HOMEWORK : PERM.PERM_VIEW_HIDDEN_CONTEST)
    ) {
      ensure(
        (await UserModel.listGroup(d, u)).some((g) => t.assign.includes(g.name)),
        '不在指定分组内',
        403,
      );
    }
    if (!hw) {
      await exams.assertVisible(u, d, id);
      const e = await exams.exams.findOne({ _id: exams.key(d, id) });
      const ids = e?.classIds || [d];
      ensure(
        ids.every((v) => inScope(g, v)),
        '超出授权范围',
        403,
      );
      await auth.require(u, manage ? 'exams.update' : 'exams.read', ids);
      if (manage) await auth.require(u, 'exams.export', ids);
    } else await auth.require(u, manage ? 'homework.update' : 'homework.read', [d]);
    if (manage) {
      await native(
        u,
        d,
        hw
          ? PERM.PERM_VIEW_HOMEWORK_HIDDEN_SCOREBOARD |
              (own ? PERM.PERM_EDIT_HOMEWORK_SELF : PERM.PERM_EDIT_HOMEWORK)
          : PERM.PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD |
              (own ? PERM.PERM_EDIT_CONTEST_SELF : PERM.PERM_EDIT_CONTEST),
      );
    }
    return t;
  }
  function exportCode(hw: boolean): Tool {
    const key = hw ? 'homeworkId' : 'contestId';
    const tool = operations(a, 'codeExport').change(
      hw ? 'homework.results' : 'exams.export',
      hw ? '导出作业代码 ZIP' : '导出比赛代码 ZIP',
      hw ? { homeworkId, all } : { contestId, all },
      [key],
      async (u, b, g) => {
        const t = await load(u, b, g, hw, true),
          d = b.domainId;
        ensure(t.endAt <= new Date(), '请在结束后导出');
        await native(u, d, PERM.PERM_READ_RECORD_CODE);
        const rows = await a.db
          .collection('document.status')
          .find({ domainId: d, docId: t.docId })
          .sort({ _id: 1 })
          .project({ journal: 1, detail: 1, uid: 1 })
          .toArray();
        return {
          view: { ...b, title: t.title, participants: rows.length },
          stamp: [rows, t.endAt],
          execute: async () => {
            const zip = await invoke(a, u, d, hw ? 'homework_code' : 'contest_code', {
              params: { tid: b[key] },
              query: { all: String(!!b.all) },
            });
            return download(a, g, (hw ? 'homework-' : 'contest-') + b[key] + '.zip', await bytes(zip));
          },
        };
      },
    );
    tool.modules = [hw ? 'homework' : 'paper'];
    return tool;
  }
  const tools: Record<string, Tool> = {
    contest_code_download: exportCode(false),
    homework_code_download: exportCode(true),
    judge_rejudge_problem: operations(a, 'judge').change(
      'problems.update',
      '整题重评，包括关联比赛和作业',
      { pid },
      ['pid'],
      async (u, b, g) => {
        const d = b.domainId,
          p = await editable(a, u, d, b.pid);
        await native(u, d, PERM.PERM_REJUDGE_PROBLEM);
        const cfg = (await P.get(d, b.pid)).config;
        ensure(cfg && typeof cfg !== 'string', '请先配置评测');
        const rows = await a.db
          .collection('record')
          .find({
            domainId: d,
            pid: b.pid,
            contest: { $nin: [R.RECORD_GENERATE, R.RECORD_PRETEST] },
            status: { $ne: STATUS.STATUS_CANCELED },
            'files.hack': { $exists: false },
          })
          .project({ _id: 1, contest: 1, offlineSuperseded: 1, smsDeletedContest: 1 })
          .sort({ _id: 1 })
          .toArray();
        ensure(
          !rows.some((r) => r.offlineSuperseded || r.smsDeletedContest),
          '包含已替换或已移除的记录，不能整题重评',
        );
        const related = new Set(rows.filter((r) => r.contest).map((r) => String(r.contest)));
        for (const id of related) {
          const t = await C.get(d, oid(id));
          await load(u, { domainId: d, contestId: id, homeworkId: id }, g, t.rule === 'homework', true);
        }
        return {
          view: { ...b, title: p.title, count: rows.length, related: [...related] },
          stamp: [rows, p.config, p.data],
          execute: async () => {
            await invoke(a, u, d, 'problem_detail', {
              params: { pid: String(b.pid) },
              body: { operation: 'rejudge' },
            });
            return { count: rows.length, saved: true };
          },
        };
      },
    ),
    contest_participate: personal.change(
      'exams.read',
      '本人开赛、订阅、提问、打印或提前结束',
      {
        contestId,
        action: choice('start', 'subscribe', 'unsubscribe', 'clarification', 'print', 'early_end'),
        subject: num('提问题号，0 为比赛', 0),
        title: str('打印标题', 100),
        content: str('内容', 100000),
        fileId,
      },
      ['contestId', 'action'],
      async (u, b, g) => {
        const t = await load(u, b, g),
          d = b.domainId,
          s = await C.getStatus(d, t.docId, u),
          action = b.action;
        ensure(s?.attend, '请先报名');
        const params = { tid: b.contestId },
          sub = ['subscribe', 'unsubscribe'].includes(action);
        if (!sub)
          ensure(
            t.beginAt <= new Date() &&
              t.endAt > new Date() &&
              !s.endAt &&
              (!s.startAt || !t.duration || +s.startAt + t.duration * 3600000 > Date.now()),
            '比赛尚未开始或已经结束',
          );
        ensure(!b.fileId || action === 'print', '仅打印任务支持文件');
        if (action === 'start') ensure(!s.startAt, '已经开始参赛');
        if (action === 'clarification')
          ensure(b.content && (!b.subject || t.pids.includes(b.subject)), '请核对提问内容和题号');
        if (action === 'print')
          ensure(t.allowPrint && !!b.content !== !!b.fileId, '请确认允许打印，并提供正文或文件');
        const file = b.fileId && action === 'print' ? await upload(a, g, b.fileId, 1048576) : undefined;
        return {
          view: { ...b, contest: t.title, file: file?.name },
          stamp: [t.endAt, s.startAt, s.endAt, s.subscribe],
          execute: async () => {
            if (action === 'start') await invoke(a, u, d, 'contest_problemlist', { params });
            else if (action === 'clarification')
              await invoke(a, u, d, 'contest_problemlist', {
                params,
                body: { operation: action, content: b.content, subject: b.subject || 0 },
              });
            else if (action === 'print')
              await invoke(a, u, d, 'contest_print', {
                params,
                body: { operation: action, title: b.title || '', content: b.content || '' },
                file,
              });
            else
              await invoke(a, u, d, 'contest_detail', {
                params,
                body: sub
                  ? { operation: 'subscribe', subscribe: action === 'subscribe' }
                  : { operation: 'early_end' },
              });
            return { saved: true };
          },
        };
      },
    ),
    contest_print_allocate: operations(a, 'paper').change(
      'exams.update',
      '领取下一份打印任务并下载正文',
      { contestId },
      ['contestId'],
      async (u, b, g) => {
        const t = await load(u, b, g, false, true);
        ensure(t.allowPrint, '未开放打印');
        const next = await (C as any)
          .getMultiPrintTask(b.domainId, t.docId, { status: 'pending' })
          .sort({ _id: 1 })
          .next();
        ensure(next, '暂无待领取任务');
        return {
          view: { ...b, title: next.title, id: String(next._id), uid: next.owner },
          stamp: next,
          execute: async () => {
            const has = await native(u, b.domainId, PERM.PERM_VIEW_CONTEST);
            ensure(
              t.owner === u || t.maintainer?.includes(u) || has(PERM.PERM_EDIT_CONTEST),
              '无权领取打印任务',
              403,
            );
            const task = await a.db
              .collection('document')
              .findOneAndUpdate(
                { _id: next._id, domainId: b.domainId, parentId: t.docId, status: 'pending' },
                { $set: { status: 'printing' } },
                { returnDocument: 'after' },
              );
            ensure(task, '任务已被领取', 409);
            return {
              id: String(task._id),
              uid: task.owner,
              ...(await download(a, g, 'print-' + task._id + '.txt', Buffer.from(task.content))),
            };
          },
        };
      },
    ),
    personal_submit: personal.change(
      'classes.read',
      '本人在线提交练习、比赛、作业或赛后订正',
      {
        pid,
        context: choice('practice', 'contest', 'homework', 'correction'),
        contestId,
        homeworkId,
        lang: str('语言，客观题或提交答案可省略', 64),
        code: str('源代码或答案', 131072),
        fileId,
      },
      ['pid', 'context'],
      async (u, b, g) => {
        const d = b.domainId,
          hw = b.context === 'homework',
          practice = b.context === 'practice',
          correct = b.context === 'correction';
        ensure(!!b.code !== !!b.fileId, '请选择正文或文件提交');
        ensure(!!b.homeworkId === hw && !!b.contestId === (!practice && !hw), '请核对提交场景和 ID');
        await native(u, d, PERM.PERM_SUBMIT_PROBLEM);
        const t = practice ? null : await load(u, b, g, hw);
        if (t) {
          ensure(t.pids.includes(b.pid), '题目不在试卷内');
          const s = await C.getStatus(d, t.docId, u);
          if (correct)
            ensure(t.endAt <= new Date() && (await exams.correction(u, d, b.contestId)), '未开放订正');
          else
            ensure(
              s?.attend && t.beginAt <= new Date() && t.endAt > new Date() && !s.endAt && (hw || s.startAt),
              '请先领取作业或使用 contest_participate 开始比赛，并核对时间',
            );
        } else await native(u, d, PERM.PERM_VIEW_PROBLEM);
        const p = await P.get(d, b.pid);
        ensure(p && (!practice || !p.hidden), '题目不可用');
        const file = b.fileId ? await upload(a, g, b.fileId) : undefined;
        const body: Args = { lang: b.lang || 'text', code: b.code || '', pretest: false };
        if (t) body.tid = String(t.docId);
        return {
          view: { ...b, title: p.title, activity: t?.title, file: file?.name },
          stamp: [p.config, p.reference, t?.endAt],
          execute: async () => {
            const r = await invoke(a, u, d, 'problem_submit', { params: { pid: String(b.pid) }, body, file });
            return { saved: true, ...(r.rid ? { rid: String(r.rid) } : { contestId: String(r.tid) }) };
          },
        };
      },
    ),
    personal_challenge: personal.change(
      'classes.read',
      '本人提交题目挑战',
      {
        pid,
        contestId,
        rid: str('目标提交 ID', 24),
        input: str('挑战数据', 131072),
        autoOrganizeInput: flag('自动整理输入'),
      },
      ['pid', 'rid', 'input'],
      async (u, b, g) => {
        const d = b.domainId;
        await native(u, d, PERM.PERM_SUBMIT_PROBLEM);
        await invoke(a, u, d, 'problem_hack', {
          params: { pid: String(b.pid), rid: b.rid },
          query: b.contestId ? { tid: b.contestId } : {},
        });
        if (b.contestId) await load(u, b, g);
        const r = await R.get(d, oid(b.rid));
        ensure(r?.pid === b.pid && r.contest?.toString() === b.contestId, '记录不匹配');
        return {
          view: b,
          stamp: [r.status, r.score],
          execute: async () => {
            const result = await invoke(a, u, d, 'problem_hack', {
              params: { pid: String(b.pid), rid: b.rid },
              body: {
                input: b.input,
                autoOrganizeInput: !!b.autoOrganizeInput,
                ...(b.contestId ? { tid: b.contestId } : {}),
              },
            });
            return { rid: String(result.rid) };
          },
        };
      },
    ),
  };
  tools.contest_participate.modules = ['exams'];
  tools.contest_print_allocate.modules = ['files'];
  return tools;
}
