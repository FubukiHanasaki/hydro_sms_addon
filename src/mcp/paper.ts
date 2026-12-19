// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { syncVisibility } from './visibility';
import { randomUUID } from 'node:crypto';
import { ContestModel as C, PERM, ProblemModel, SettingModel, UserModel } from 'hydrooj';
import { NameService } from '../names';
import { encodeExport } from '../exports';
import { download } from './files';
import { DIFFICULTIES } from '../rating-core';
import { visibilitySettings } from '../exam-visibility';
import { SettingsStore, parseSettings } from '../offline-judge/contest-settings';
import { HydroGateway } from '../offline-judge/gateway';
import { zonedInstant } from '../validation';
import { Access, ensure, Grant, inScope } from './access';
import { nativeAccess } from './native';
import { operations, oid } from './operations';
import { arr, choice, flag, num, obj, str, type Args } from './registry';
import { resources } from './resources';
import type { Services } from './tools';

const contestId = str('比赛 ID', 24),
  pid = num('题号'),
  uid = num('成员 UID'),
  title = str('比赛标题', 100),
  content = str('说明', 50000);
const when = str('带时区的 ISO 时间', 40),
  basic = { contestId },
  rules = ['oi', 'ioi', 'strictioi', 'acm'];
const fields = {
  title,
  content,
  rule: choice(...rules),
  begin: when,
  end: when,
  pids: arr(pid),
  scores: arr(num('依题序给分', 1, 10000)),
  assign: arr(str('分组'), 50, 0),
  invitation: str('设置新邀请码', 64),
  clearInvitation: flag('移除邀请码'),
  maintainer: arr(uid, 50, 0),
  langs: arr(str('允许的语言'), 100, 0),
  duration: num('个人限时，小时', 1, 720),
  lockAt: when,
  allowViewCode: flag('允许查看代码'),
  autoHide: flag('立即隐藏原题，赛后只恢复此前公开的题'),
  allowPrint: flag('允许打印'),
  keepScoreboardHidden: flag('隐藏榜单'),
  visibility: choice('hidden', 'visible', 'until'),
  visibleAt: when,
  defaultAttend: flag('公开时默认参赛'),
  difficulty: choice(...DIFFICULTIES),
  rated: flag('申请 Rated'),
  classIds: arr(str('班级 ID'), 50),
  examType: str('比赛类型', 80),
  scope: str('范围'),
  source: str('来源', 300),
  remark: str('备注', 2000),
};
export function paperTools(a: Access, { exams }: Services) {
  const { read, change } = operations(a, 'paper'),
    native = nativeAccess(a),
    edit = 'exams.update',
    create = 'exams.create';
  const store = new SettingsStore(a.db),
    gateway = new HydroGateway(a.db, exams);
  async function load(u: number, b: Args, g: Grant) {
    const d = b.domainId,
      id = b.contestId,
      has = await native(u, d, PERM.PERM_VIEW_CONTEST);
    const doc = await C.get(d, oid(id));
    ensure(
      doc &&
        rules.includes(doc.rule) &&
        has(
          doc.owner === u || doc.maintainer?.includes(u)
            ? PERM.PERM_EDIT_CONTEST_SELF
            : PERM.PERM_EDIT_CONTEST,
        ),
      '比赛不存在或不可编辑',
      403,
    );
    ensure(await exams.nativeAllowed(u, d, id, edit), '不可管理该比赛', 403);
    const settings = await exams.editor(u, d, id);
    ensure(
      settings.exam.classIds.every((v: string) => inScope(g, v)),
      '关联班级超出授权范围',
      403,
    );
    return { doc, settings };
  }
  async function prepare(u: number, b: Args, g: Grant) {
    const d = b.domainId,
      creating = !b.contestId;
    if (creating) await native(u, d, PERM.PERM_CREATE_CONTEST);
    const base =
      b.contestId || b.cloneFrom
        ? await load(u, { domainId: d, contestId: b.contestId || b.cloneFrom }, g)
        : null;
    const old = base?.doc,
      settings = creating ? await exams.editor(u, d) : base!.settings,
      e: any = settings.exam;
    const classIds: string[] = b.classIds ?? e.classIds;
    ensure(
      new Set(classIds).size === classIds.length && classIds.every((id) => inScope(g, id)),
      '关联班级重复或超出授权范围',
      403,
    );
    if (!e.version) await a.students.authorization.require(u, create, classIds);
    await a.students.authorization.require(u, edit, classIds);
    for (const id of classIds) await a.org.domain(id);
    const pids: number[] = b.pids ?? old?.pids;
    ensure(
      pids?.length && new Set(pids).size === pids.length && (!b.scores || b.scores.length === pids.length),
      '请提供不重复的题号与等长的分值列表',
    );
    const problems = [],
      score: Args = {},
      has = await native(u, d, PERM.PERM_VIEW_PROBLEM);
    for (const [i, id] of pids.entries()) {
      const p = await ProblemModel.get(d, id);
      ensure(
        p && (!p.hidden || p.owner === u || p.maintainer?.includes(u) || has(PERM.PERM_VIEW_PROBLEM_HIDDEN)),
        '无权使用题目 ' + id,
        403,
      );
      score[id] = b.scores?.[i] ?? old?.score?.[id] ?? 100;
      problems.push({ pid: id, title: p.title, hidden: p.hidden, score: score[id] });
    }
    const beginAt = b.begin ? new Date(zonedInstant(b.begin)) : old?.beginAt,
      endAt = b.end ? new Date(zonedInstant(b.end)) : old?.endAt;
    ensure(endAt > beginAt && (!creating || beginAt > new Date()), '检查开赛、结束时间，新比赛须在未来开赛');
    const assign: string[] = b.assign ?? old?.assign ?? [];
    if (assign.length) {
      const groups = await UserModel.listGroup(d, undefined, assign);
      ensure(
        assign.every((n) => groups.some((t) => t.name === n)),
        '请检查分组',
      );
    }
    ensure(!(b.clearInvitation && b.invitation), '邀请码设置冲突');
    const code = b.invitation ?? (creating || b.clearInvitation ? '' : old?._code || '');
    const defaultAttend = b.defaultAttend ?? e.defaultAttend ?? false;
    ensure(!defaultAttend || (!code && !assign.length), '邀请码或限定分组的比赛不能默认参赛');
    const visibility = visibilitySettings(
      { ...b, visibility: b.visibility ?? (creating ? 'hidden' : settings.visibility) },
      e,
    );
    const autoHide = b.autoHide ?? (!creating && !!old.autoHide && endAt > new Date());
    if (autoHide || (!creating && old.autoHide)) {
      ensure(g.modules.includes('problems'), '原题自动隐藏需要题目管理授权', 403);
      await native(u, d, PERM.PERM_EDIT_PROBLEM);
      await a.students.authorization.require(u, 'problems.update', [d]);
      ensure(!autoHide || endAt > new Date(), '已结束的比赛不能开启自动隐藏');
    }
    const data: Args = {
      autoHide,
      title: b.title ?? old?.title,
      content: b.content ?? old?.content,
      rule: b.rule ?? old?.rule ?? 'oi',
      beginAt,
      endAt,
      pids,
      score,
      assign,
    };
    ensure(data.title && data.content, '请提供标题和比赛说明');
    for (const k of [
      'maintainer',
      'langs',
      'duration',
      'allowViewCode',
      'allowPrint',
      'keepScoreboardHidden',
    ]) {
      if (k in b) data[k] = b[k];
      else if (old && k in old && (!creating || k !== 'maintainer')) data[k] = old[k];
    }
    if (b.lockAt) data.lockAt = new Date(zonedInstant(b.lockAt));
    if (b.maintainer) for (const id of b.maintainer) ensure(await a.org.joined(d, id), '维护者不是本域成员');
    ensure(!b.langs || b.langs.every((l: string) => Object.hasOwn(SettingModel.langs, l)), '无效语言');
    if (!creating && old.beginAt <= new Date())
      ensure(
        !['pids', 'rule', 'scores', 'begin', 'duration'].some((k) => k in b),
        '开赛后不能替换试卷或赛制',
      );
    const sms: Args = {
      domainId: d,
      classIds,
      version: e.version,
      difficulty: b.difficulty ?? settings.difficulty,
      rated: b.rated ?? settings.rated,
      defaultAttend,
      ...visibility,
    };
    for (const key of ['examType', 'scope', 'source', 'remark']) sms[key] = b[key] ?? e[key] ?? '';
    const view = {
      ...sms,
      ...data,
      contestId: b.contestId,
      cloneFrom: b.cloneFrom,
      problems,
      invitationRequired: !!code,
      changeInvitation: !!b.invitation,
    };
    return {
      view,
      stamp: [old, e],
      execute: async () => {
        if (!creating) {
          await exams.save(u, { ...sms, contestId: b.contestId }, async () => {
            await C.edit(d, old.docId, { ...data, _code: code, smsAutoHide: autoHide });
          });
          if (autoHide || old.autoHide) {
            const schedule = a.db.collection('schedule');
            const previous = {
              type: 'schedule',
              subType: 'contest',
              domainId: d,
              tid: old.docId,
              operation: 'unhide',
            };
            // Legacy native contests have no snapshot of the initial visibility.
            // Keep their native end-time task when editing an existing contest.
            if (old.autoHide && !old.smsAutoHide && autoHide && (await schedule.findOne(previous))) {
              await schedule.updateMany(previous, { $set: { executeAfter: endAt } });
              for (const pid of pids) await ProblemModel.edit(d, pid, { hidden: true });
              await C.edit(d, old.docId, { smsAutoHide: false });
              return { contestId: b.contestId, saved: true };
            }
            await schedule.deleteMany(previous);
            await syncVisibility(a, d, old.docId, autoHide ? pids : []);
          }
          return { contestId: b.contestId, saved: true };
        }
        // Keep the native contest closed until the SMS visibility rule is installed.
        const id = await C.add(d, data.title, data.content, u, data.rule, beginAt, endAt, pids, false, {
          ...data,
          smsAutoHide: autoHide,
          _code: randomUUID(),
        });
        try {
          await exams.save(u, { ...sms, contestId: String(id), defaultAttend: false });
          if (autoHide) await syncVisibility(a, d, id, pids);
          await C.edit(d, id, { _code: code });
          if (defaultAttend) await exams.save(u, { ...sms, contestId: String(id), version: 1 });
        } catch (error) {
          if (!(await exams.exams.findOne({ _id: exams.key(d, String(id)) }))) await C.del(d, id);
          throw error;
        }
        return { contestId: String(id), saved: true };
      },
    };
  }
  return {
    ...resources(a, 'paper', edit, 'contestId', '比赛', async (u, b, g) => {
      const { doc } = await load(u, b, g);
      return { doc, save: (v) => C.edit(b.domainId, doc.docId, v) };
    }),
    paper_get: read(edit, '还原试卷与关联设置', basic, ['contestId'], async (u, b, g) => {
      const { doc: t, settings } = await load(u, b, g);
      const {
        title,
        content,
        rule,
        beginAt,
        endAt,
        pids,
        score,
        assign,
        langs,
        maintainer,
        duration,
        lockAt,
        allowViewCode,
        allowPrint,
        keepScoreboardHidden,
      } = t;
      return {
        autoHide: !!t.autoHide,
        title,
        content,
        rule,
        beginAt,
        endAt,
        pids,
        score,
        assign,
        langs,
        maintainer,
        duration,
        lockAt,
        allowViewCode,
        allowPrint,
        keepScoreboardHidden,
        invitationRequired: !!t._code,
        settings,
        io: await store.read(b.domainId, b.contestId),
        ioLocked: await store.ioLocked(b.domainId, b.contestId),
      };
    }),
    paper_create: change(
      create,
      '新建或克隆模拟赛，默认隐藏',
      { ...fields, cloneFrom: contestId },
      ['begin', 'end'],
      prepare,
      '提供标题、说明和题号，或用 cloneFrom 复制同域试卷。不会复制附件、邀请码、维护者或成绩。默认隐藏。',
    ),
    paper_edit: change(
      edit,
      '调整试卷、分值与比赛设置，或关联已有比赛',
      { ...fields, contestId },
      ['contestId'],
      prepare,
    ),
    paper_archive: change(
      'exams.archive',
      '归档或恢复模拟赛',
      { contestId, archived: flag('是否归档') },
      ['contestId', 'archived'],
      async (u, b, g) => {
        const { doc, settings } = await load(u, b, g);
        return {
          view: { ...b, title: doc.title, version: settings.exam.version },
          execute: () =>
            exams.archive(u, b.domainId, b.contestId, {
              version: settings.exam.version,
              archived: b.archived,
            }),
        };
      },
    ),
    paper_io: change(
      edit,
      '保存比赛题目英文名和 IO 设置',
      {
        contestId,
        items: arr(
          obj(
            {
              pid,
              name: str('英文名', 64),
              io: choice('inherit', 'stdio', 'file'),
              filename: str('文件前缀', 64),
            },
            ['pid', 'io'],
          ),
        ),
      },
      ['contestId', 'items'],
      async (u, b, g) => {
        const { doc } = await load(u, b, g),
          d = b.domainId,
          id = b.contestId,
          prev = await store.read(d, id);
        const values: Args = { ...prev.problems };
        for (const item of b.items)
          values[item.pid] = { name: item.name || '', io: item.io, filename: item.filename || '' };
        const problems = parseSettings(values, doc.pids);
        for (const n of Object.keys(problems)) await gateway.problem(d, Number(n));
        return {
          view: {
            contestId: id,
            title: doc.title,
            version: prev.version,
            problems,
            ioLocked: await store.ioLocked(d, id, prev),
          },
          execute: () =>
            gateway.withMutation(async (verify) => {
              await verify();
              await store.save(u, d, id, doc.pids, prev.version, problems);
              return { saved: true };
            }),
        };
      },
    ),
    paper_scoreboard: read(
      'exams.export',
      '查询或导出管理端实时榜单',
      { contestId, anonymous: flag('匿名'), page: num('页'), format: choice('csv', 'xlsx', 'svg', 'png') },
      ['contestId'],
      async (u, b, g) => {
        const { doc: t, settings } = await load(u, b, g);
        await a.students.authorization.require(u, 'exams.export', settings.exam.classIds);
        await native(u, b.domainId, PERM.PERM_VIEW_CONTEST_SCOREBOARD);
        if (t.endAt > new Date() || t.keepScoreboardHidden || (t.lockAt && !t.unlocked))
          await native(u, b.domainId, PERM.PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD);
        const rule = C.RULES[t.rule];
        const cursor = C.getMultiStatus(b.domainId, {
          docId: t.docId,
          journal: { $exists: true, $ne: [] },
          unrank: { $ne: true },
          uid: { $gt: 0 },
        }).sort(rule.statusSort);
        const all: [number, any][] = await rule.ranked(t, cursor);
        const offset = b.format ? 0 : ((b.page || 1) - 1) * 100,
          selected = b.format ? all : all.slice(offset, offset + 100);
        const names = b.anonymous
          ? null
          : await new NameService(a.db).resolve(
              u,
              selected.map(([, r]) => r.uid),
            );
        const rows = selected.map(([rank, r], i) => [
          Number(rank),
          b.anonymous ? '选手 ' + (offset + i + 1) : names?.get(r.uid)?.displayName || 'UID ' + r.uid,
          Number(t.rule === 'acm' ? r.accept || 0 : r.score || 0),
          ...t.pids.map((pid: number) => {
            const v = r.detail?.[pid];
            return !v ? '' : t.rule === 'acm' ? (v.status === 1 ? 'AC' : '未通过') : Number(v.score || 0);
          }),
        ]);
        const headers = [
          '名次',
          '选手',
          t.rule === 'acm' ? '通过题数' : '总分',
          ...t.pids.map((_: number, i: number) => '第 ' + (i + 1) + ' 题'),
        ];
        if (!b.format) return { headers, rows, total: all.length };
        if (b.format === 'svg' || b.format === 'png') {
          ensure(rows.length <= 500 && headers.length <= 33, '图片限 500 人、30 题，请选择表格格式');
          const xml = (v: any) =>
            String(v).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
          const w = 200 + 96 * (headers.length - 1),
            h = 56 + 36 * (rows.length + 1);
          const svg =
            '<svg xmlns="http://www.w3.org/2000/svg" width="' +
            w +
            '" height="' +
            h +
            '" font-family="sans-serif" font-size="15"><rect width="100%" height="100%" fill="white"/><text x="20" y="35" font-size="22">' +
            xml(t.title) +
            '</text>' +
            [headers, ...rows]
              .map(
                (r, i) =>
                  '<g transform="translate(0 ' +
                  (56 + 36 * i) +
                  ')"><rect width="100%" height="36" fill="' +
                  (!i ? '#4492cb' : i % 2 ? '#eff5fa' : 'white') +
                  '"/>' +
                  r
                    .map(
                      (v, k) =>
                        '<text x="' +
                        (k * 96 + 16 + (k > 1 ? 104 : 0)) +
                        '" y="24" fill="' +
                        (i ? '#26445f' : 'white') +
                        '">' +
                        xml(String(v).slice(0, 12)) +
                        '</text>',
                    )
                    .join('') +
                  '</g>',
              )
              .join('') +
            '</svg>';
          ensure(g.modules.includes('files'), '需授予文件传输权限', 403);
          if (b.format === 'png') {
            ensure(w * h <= 16000000, '图片超过 1600 万像素，请用 SVG 或表格');
            const { Resvg } = await import('@resvg/resvg-js');
            const image = new Resvg(svg, {
              font: { sansSerifFamily: 'Noto Sans CJK SC', defaultFontFamily: 'Noto Sans CJK SC' },
            });
            return download(a, g, 'standings.png', image.render().asPng());
          }
          return download(a, g, 'standings.svg', Buffer.from(svg));
        }
        const file = encodeExport({ name: '比赛榜单', headers, rows }, b.format);
        return download(a, g, file.filename, file.bytes);
      },
    ),
    paper_tasks: read(
      edit,
      '查询气球与打印任务',
      { contestId, page: num('页') },
      ['contestId'],
      async (u, b, g) => {
        const { doc: t } = await load(u, b, g),
          offset = ((b.page || 1) - 1) * 50;
        await native(u, b.domainId, PERM.PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD);
        const balloons = await C.getMultiBalloon(b.domainId, t.docId)
          .sort({ _id: -1 })
          .skip(offset)
          .limit(50)
          .toArray();
        const prints = await C.getMultiPrintTask(b.domainId, t.docId).skip(offset).limit(50).toArray();
        return {
          colors: t.balloon,
          balloons: balloons.map((v: any) => ({ id: v._id, uid: v.uid, pid: v.pid, sent: v.sent })),
          prints: prints.map((v: any) => ({
            id: v.docId,
            uid: v.owner,
            title: v.title,
            status: v.status,
            content: v.content,
          })),
        };
      },
    ),
    paper_task_update: change(
      edit,
      '设置气球颜色、标记送达或更新打印状态',
      {
        contestId,
        id: str('任务 ID'),
        action: choice('colors', 'delivered', 'pending', 'printed'),
        colors: arr(str('按题序输入 #RRGGBB', 7)),
      },
      ['contestId', 'action'],
      async (u, b, g) => {
        const { doc: t } = await load(u, b, g),
          d = b.domainId,
          id = t.docId;
        await native(u, d, PERM.PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD);
        let before;
        if (b.action === 'colors') {
          ensure(
            b.colors?.length === t.pids.length && b.colors.every((s: string) => /^#[a-f0-9]{6}$/i.test(s)),
            '请逐题设置颜色',
          );
          before = t.balloon;
        } else {
          ensure(b.id, '请指定任务 ID');
          before =
            b.action === 'delivered'
              ? await C.getBalloon(d, id, oid(b.id))
              : await C.getMultiPrintTask(d, id, { docId: oid(b.id) }).next();
          ensure(before && !before.sent, '任务不存在或已送达');
        }
        return {
          view: { ...b, title: t.title },
          stamp: before,
          execute: async () => {
            if (b.action === 'colors')
              await C.edit(d, id, {
                balloon: Object.fromEntries(t.pids.map((pid: number, i: number) => [pid, b.colors[i]])),
              });
            else if (b.action === 'delivered')
              await C.updateBalloon(d, id, oid(b.id), { sent: u, sentAt: new Date() });
            else await C.updatePrintTask(d, id, oid(b.id), { status: C.PrintTaskStatus[b.action] });
            return { saved: true };
          },
        };
      },
    ),
    paper_live: read(
      edit,
      '查看比赛报名和现场提问',
      { contestId, page: num('页') },
      ['contestId'],
      async (u, b, g) => {
        const { doc: t } = await load(u, b, g),
          d = b.domainId;
        const participants = await C.getMultiStatus(d, { docId: t.docId, attend: 1 })
          .project({ _id: 0, uid: 1, attend: 1, startAt: 1, endAt: 1, unrank: 1 })
          .sort({ uid: 1 })
          .skip(((b.page || 1) - 1) * 100)
          .limit(100)
          .toArray();
        const questions = await C.getMultiClarification(d, t.docId);
        return {
          participants,
          questions: questions.map((q: any) => ({
            id: q.docId,
            owner: q.owner,
            subject: q.subject,
            content: q.content,
            replies: q.reply?.map((r: any) => r.content),
          })),
        };
      },
    ),
    paper_manage: change(
      edit,
      '管理参赛者、答疑或解榜',
      {
        contestId,
        action: choice('attend', 'cancel', 'unrank', 'rank', 'resume', 'unlock', 'announce', 'reply'),
        uid,
        message: str('答复或公告', 5000),
        questionId: str('提问 ID', 24),
      },
      ['contestId', 'action'],
      async (u, b, g) => {
        const { doc: t } = await load(u, b, g),
          d = b.domainId,
          id = t.docId;
        let stamp;
        if (['attend', 'cancel', 'unrank', 'rank', 'resume'].includes(b.action)) {
          ensure(b.uid && (await a.org.joined(d, b.uid)), '请选择本域成员');
          stamp = await C.getStatus(d, id, b.uid);
          ensure(b.action === 'attend' ? !stamp?.attend : stamp?.attend, '参赛状态不符合操作');
          if (b.action === 'resume')
            ensure(
              t.endAt > new Date() &&
                (!t.duration || !stamp.startAt || +stamp.startAt + t.duration * 3600000 > Date.now()),
              '个人参赛时间已结束',
            );
          if (b.action === 'cancel')
            ensure(
              t.beginAt > new Date() &&
                !(await a.db.collection('record').findOne({ domainId: d, contest: id, uid: b.uid })),
              '已有提交，不能取消资格',
            );
        } else if (b.action === 'unlock')
          ensure(t.lockAt && !t.unlocked && t.endAt <= new Date(), '请在封榜比赛结束后解榜');
        else {
          ensure(b.message, '请填写内容');
          if (b.action === 'reply') {
            stamp = (await C.getMultiClarification(d, id)).find((q: any) => String(q.docId) === b.questionId);
            ensure(stamp, '未找到比赛提问');
          }
        }
        return {
          view: { ...b, title: t.title },
          stamp,
          execute: async () => {
            switch (b.action) {
              case 'resume':
                await C.setStatus(d, id, b.uid, null, { endAt: '' });
                break;
              case 'unlock':
                await C.unlockScoreboard(d, id);
                break;
              case 'attend':
                await C.attend(d, id, b.uid);
                break;
              case 'cancel':
                await C.cancelAttend(d, id, b.uid);
                break;
              case 'announce':
                await C.addClarification(d, id, 0, b.message, '');
                break;
              case 'reply':
                await C.addClarificationReply(d, oid(b.questionId), 0, b.message, '');
                break;
              default:
                await C.setStatus(d, id, b.uid, { unrank: b.action === 'unrank' });
            }
            return { saved: true };
          },
        };
      },
    ),
  };
}
