// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import {
  ContestModel,
  DomainModel,
  PERM,
  ProblemModel,
  RecordModel as R,
  SettingModel,
  TaskModel,
  postJudge,
  STATUS,
  SystemModel,
} from 'hydrooj';
import type { Services } from './tools';
import { Access, ensure, inScope, type Grant } from './access';
import { editable } from './bank';
import { nativeAccess, statuses } from './native';
import { oid, operations } from './operations';
import { arr, choice, num, str } from './registry';
import { filename, take } from './files';
import { utf8 } from './data';

async function language(d: string, lang: string, cfg: any) {
  const l = SettingModel.langs[lang],
    langs = (await DomainModel.get(d))?.langs;
  ensure(
    Object.hasOwn(SettingModel.langs, lang) &&
      l &&
      !l.disabled &&
      !l.remote &&
      !l.hidden &&
      (!cfg.langs || cfg.langs.includes(lang)) &&
      (!langs ||
        langs
          .split(',')
          .map((v: string) => v.trim())
          .includes(lang)),
    '该语言不可用',
  );
  return l;
}
export function judgeTools(a: Access, { exams }: Services) {
  const { read, change } = operations(a, 'judge'),
    perm = 'problems.update',
    native = nativeAccess(a);
  const pid = num('数字题号'),
    rid = str('评测记录 ID', 24),
    lang = str('语言 ID', 64);
  async function record(u: number, d: string, id: string, g: Grant) {
    await native(u, d, PERM.PERM_VIEW_RECORD);
    const r = await R.get(d, oid(id));
    ensure(r && r.domainId === d && !r.offlineSuperseded && !r.smsDeletedContest, '未找到记录');
    const trial = [String(R.RECORD_GENERATE), String(R.RECORD_PRETEST)].includes(String(r.contest));
    if (trial) ensure(r.uid === u, '仅能查看自己的验题记录', 403);
    else if (r.contest) {
      const t = await ContestModel.get(d, r.contest);
      ensure(t?.pids.includes(r.pid), '比赛记录不可用');
      const own = t.owner === u || t.maintainer?.includes(u);
      if (t.rule === 'homework') {
        ensure(g.modules.includes('homework'), '需授予作业管理权限', 403);
        await a.students.authorization.require(u, 'homework.results', [d]);
        await a.students.authorization.require(u, 'homework.update', [d]);
        await native(
          u,
          d,
          PERM.PERM_VIEW_HOMEWORK |
            PERM.PERM_VIEW_HOMEWORK_HIDDEN_SCOREBOARD |
            (own ? PERM.PERM_EDIT_HOMEWORK_SELF : PERM.PERM_EDIT_HOMEWORK),
        );
      } else {
        ensure(g.modules.includes('paper'), '需授予赛务权限', 403);
        const e = await exams.model(u, d, String(r.contest), 'exams.update');
        ensure(
          e.classIds.every((v) => inScope(g, v)),
          '关联班级超出授权',
          403,
        );
        await a.students.authorization.require(u, 'exams.export', e.classIds);
        await native(
          u,
          d,
          PERM.PERM_VIEW_CONTEST |
            PERM.PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD |
            (own ? PERM.PERM_EDIT_CONTEST_SELF : PERM.PERM_EDIT_CONTEST),
        );
      }
    }
    const p = await editable(a, u, d, r.pid);
    return { r, p, trial };
  }
  return {
    practice_submit: operations(a, 'personal').change(
      'classes.read',
      '本人提交普通练习，计入提交统计',
      { pid, lang, code: str('源代码', 130000) },
      ['pid', 'lang', 'code'],
      async (u, b) => {
        const d = b.domainId;
        await native(u, d, PERM.PERM_SUBMIT_PROBLEM);
        await native(u, d, PERM.PERM_VIEW_PROBLEM);
        const p = await ProblemModel.get(d, b.pid);
        ensure(
          p &&
            !p.hidden &&
            !p.reference &&
            typeof p.config === 'object' &&
            ['default', 'interactive', 'communication'].includes(p.config?.type),
          '仅支持已公开的本地编程题',
        );
        await language(d, b.lang, p.config);
        ensure(Buffer.byteLength(b.code) <= (Number(SystemModel.get('limit.codelength')) || 131072), '代码过长');
        return {
          view: { ...b, title: p.title },
          stamp: [p.content, p.data],
          execute: async () => {
            const rid = await R.add(d, b.pid, u, b.lang, b.code, true, { type: 'judge' });
            await Promise.all([ProblemModel.inc(d, b.pid, 'nSubmit', 1), DomainModel.incUserInDomain(d, u, 'nSubmit')]);
            return { rid: String(rid) };
          },
        };
      },
    ),
    judge_languages: read(perm, '查询可用评测语言', {}, [], async (u, b) => {
      await native(u, b.domainId, PERM.PERM_SUBMIT_PROBLEM);
      return Object.keys(SettingModel.langs).filter(
        (k) => !SettingModel.langs[k].disabled && !SettingModel.langs[k].hidden,
      );
    }),
    judge_trial: change(
      perm,
      '提交标程、错误解、自测或数据生成任务',
      {
        pid,
        mode: choice('verify', 'pretest', 'generate'),
        lang,
        code: str('源代码', 130000),
        fileId: str('源代码文件编号'),
        input: arr(str('自测输入', 16000), 10),
        generator: str('已上传的生成器'),
        standard: str('已上传的标程'),
      },
      ['pid', 'mode'],
      async (u, b, g) => {
        const d = b.domainId,
          gen = b.mode === 'generate',
          pre = b.mode === 'pretest';
        await native(u, d, PERM.PERM_SUBMIT_PROBLEM);
        const p = await editable(a, u, d, b.pid),
          cfg = (await ProblemModel.get(d, b.pid)).config;
        ensure(cfg && typeof cfg === 'object' && cfg.type !== 'remote_judge', '请检查本地评测配置');
        let code: string;
        if (gen) {
          ensure(g.modules.includes('bank'), '生成数据需要配题与数据授权', 403);
          for (const key of [b.generator, b.standard])
            ensure(key && p.data?.some((v: any) => v.name === filename(key)), '先上传生成器和标程');
          code = b.generator + '\n' + b.standard;
        } else {
          ensure(pre || cfg.count > 0, '没有识别到测试点');
          await language(d, b.lang, cfg);
          ensure(!pre || cfg.type === 'default', '这种题型不能自测');
          ensure(!!b.fileId !== !!b.code && pre === !!b.input, '提供一份源码，仅 pretest 须指定 input');
          code = b.code || utf8((await take(a, g, b.fileId, 1024 * 1024)).data);
          ensure(
            code.trim() && Buffer.byteLength(code) <= (Number(SystemModel.get('limit.codelength')) || 131072),
            '代码为空或过长',
          );
        }
        return {
          view: { pid: b.pid, title: p.title, mode: b.mode, lang: b.lang, code, input: b.input, count: cfg.count },
          stamp: [p.config, p.data],
          execute: async () => {
            // The all-zero marker runs custom input. The other reserved marker excludes
            // trials from statistics, while the judge task type runs all test cases.
            const args = gen
              ? { type: 'generate' }
              : pre
                ? { type: 'pretest', input: b.input }
                : { type: 'judge', contest: R.RECORD_GENERATE };
            const id = await R.add(
              d,
              b.pid,
              u,
              gen ? '_' : (pre && SettingModel.langs[b.lang].pretest) || b.lang,
              code,
              true,
              args,
            );
            return { rid: String(id) };
          },
        };
      },
    ),
    judge_detail: read(
      perm,
      '查询验题、练习、作业或模拟赛评测详情',
      { rid, page: num('测试点页码') },
      ['rid'],
      async (u, b, g) => {
        const { r } = await record(u, b.domainId, b.rid, g);
        if (r.uid !== u) await native(u, b.domainId, PERM.PERM_READ_RECORD_CODE);
        const offset = ((b.page || 1) - 1) * 100;
        return {
          rid: b.rid,
          pid: r.pid,
          lang: r.lang,
          status: statuses[r.status] || r.status,
          score: r.score,
          time: r.time,
          memory: r.memory,
          compiler: r.compilerTexts,
          judge: r.judgeTexts,
          subtasks: r.subtasks,
          cases: r.testCases
            ?.slice(offset, offset + 100)
            .map((c: any) => ({ ...c, status: statuses[c.status] || c.status })),
        };
      },
    ),
    judge_source: read(perm, '读取有权限的提交源码', { rid }, ['rid'], async (u, b, g) => {
      const { r } = await record(u, b.domainId, b.rid, g);
      if (r.uid !== u) await native(u, b.domainId, PERM.PERM_READ_RECORD_CODE);
      return { rid: b.rid, pid: r.pid, lang: r.lang, code: r.code };
    }),
    judge_manage: change(
      perm,
      '重评或取消普通提交记录',
      { rid, action: choice('rejudge', 'cancel') },
      ['rid', 'action'],
      async (u, b, g) => {
        const d = b.domainId,
          { r, p, trial } = await record(u, d, b.rid, g);
        const cfg = (await ProblemModel.get(d, r.pid))?.config;
        ensure(
          cfg && typeof cfg === 'object' && !r.offlineIo && !r.offlineCorrection && !r.smsCorrection,
          '请检查评测配置，离线导入及订正记录请从原批次处理',
        );
        await native(u, d, PERM.PERM_REJUDGE);
        ensure(!trial && !r.files?.hack, '自测、验题或 Hack 记录请重新提交');
        return {
          view: {
            ...b,
            contestId: r.contest ? String(r.contest) : undefined,
            pid: r.pid,
            uid: r.uid,
            status: r.status,
            score: r.score,
          },
          stamp: [r.judgeAt, p.config, p.data],
          execute: async () => {
            if (b.action === 'rejudge') {
              const priority = await R.submissionPriority(u, -20);
              await R.reset(d, r._id, true);
              await R.judge(d, [r._id], priority, r.contest ? { detail: false } : {});
            } else {
              await TaskModel.deleteMany({ rid: r._id });
              const latest = await R.update(d, r._id, {
                status: STATUS.STATUS_CANCELED,
                score: 0,
                time: 0,
                memory: 0,
                testCases: [],
                subtasks: {},
              });
              if (latest) await postJudge(latest);
            }
            return { rid: b.rid, saved: true };
          },
        };
      },
    ),
  };
}
