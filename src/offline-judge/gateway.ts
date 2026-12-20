// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { createHash } from 'node:crypto';
import { ObjectId, type Db } from 'mongodb';
import { ContestModel, ProblemModel, RecordModel, UserModel, SettingModel, SystemModel, PERM, PRIV, STATUS } from 'hydrooj';
import { ImportError, LIMITS, type Contest, type Gateway, type InputRow, type Job, type ImportResult, type ResolvedRow, type Row } from './types';
import { allowedLanguages, languageErrors, detectLanguage } from './languages';
import { ReplacementGuard } from './replacement';
import { SettingsStore } from './contest-settings';
import type { ExamService } from '../exams';

export class HydroGateway implements Gateway {
  constructor(readonly db: Db, private exams: ExamService) {}
  async managed(domain: string, id: string) {
    return !!await this.exams.exams.findOne({ _id: this.exams.key(domain, id) }, { projection: { _id: 1 } });
  }
  withMutation<T>(work: (verify: () => Promise<void>) => Promise<T>) { return new ReplacementGuard(this.db).locked(work); }
  replacement(contest: Contest, rows: Awaited<ReturnType<HydroGateway['resolve']>>) { return new ReplacementGuard(this.db).plan(contest, rows); }
  async importBlock(contest: Contest): Promise<string | null> {
    if (await new ReplacementGuard(this.db).reviewed(contest.domainId, contest.id)) return '本场比赛已核验 Rating，不能再导入或覆盖正式代码';
    const config = await this.db.collection('sms_rating_contests').findOne({ _id: `${contest.domainId}:${contest.id}` as any });
    if (config?.enabled && !await this.managed(contest.domainId, contest.id)) return '请先关闭这场比赛的 Rating 计分，待导入评测完成后再启用';
    return null;
  }
  async authorize(actor: number, domain: string, contestId?: string) {
    if (contestId) {
      if (!/^[a-f\d]{24}$/i.test(contestId)) return false;
      contestId = new ObjectId(contestId).toHexString();
    }
    if(contestId&&await this.db.collection('sms_exam_deletions').findOne({_id:`${domain}:${contestId}` as any}))return false;
    const user = await UserModel.getById(domain, actor);
    if (!(actor > 0 && user?._id === actor && user.hasPriv(PRIV.PRIV_USER_PROFILE) && user.hasPerm(PERM.PERM_VIEW_CONTEST))) return false;
    if (contestId && await this.managed(domain, contestId)) return await this.exams.canUpload(actor, domain, contestId) === true;
    // Native contest editing alone does not confer permission to submit for students.
    if (user.hasPerm(PERM.PERM_EDIT_CONTEST) && await this.exams.uploadRole(actor, [domain])
      && await this.exams.nativeAllowed(actor, domain, undefined, 'exams.submit')) return true;
    return !contestId && await this.exams.canUpload(actor, domain) === true;
  }
  async participants(actor: number, domain: string, id: string, uids: number[]) {
    try { await this.exams.participants(actor, domain, id, uids); }
    catch { throw new ImportError(403, '没有对应班级权限或代码包包含班外账号'); }
  }
  async problem(domain: string, pid: number) {
    const p = await ProblemModel.get(domain, pid);
    if (!p) throw new ImportError(409, `题目 ${pid} 不存在`);
    const effective = p.reference ? await ProblemModel.get(p.reference.domainId, p.reference.pid) : p;
    if (!effective || !effective.config || typeof effective.config === 'string' || !['default', undefined].includes(effective.config.type)) throw new ImportError(409, `题目 ${pid} 需要有效的本地代码评测配置`);
    return { p, effective };
  }
  async contest(domain: string, id: string): Promise<Contest> {
    if (!/^[a-f\d]{24}$/i.test(id)) throw new ImportError(400, '比赛 ID 无效');
    id = new ObjectId(id).toHexString();
    const t = await ContestModel.get(domain, new ObjectId(id));
    if (!t || t.domainId !== domain) throw new ImportError(404, '当前子域中没有这场比赛');
    if (t.rule !== 'oi') throw new ImportError(409, '仅支持 OI 比赛');
    if (!(t.endAt instanceof Date) || t.endAt > new Date()) throw new ImportError(409, '正式代码需要在比赛结束后导入');
    if (t.allowTeam || t.assign?.length) throw new ImportError(409, '暂不支持团队或分组限定的比赛');
    if (t.lockAt && !t.unlocked) throw new ImportError(409, '请先解除比赛封榜');
    if (!t.pids?.length || t.pids.length > 100) throw new ImportError(409, '比赛需要包含 1–100 道题目');
    const d = await this.db.collection('domain').findOne({ _id: domain as any });
    if (!d) throw new ImportError(404, '子域不存在');
    const problems = [];
    for (const pid of t.pids) { const { p, effective: e } = await this.problem(domain, pid); const source=p.reference?await this.db.collection('domain').findOne({_id:p.reference.domainId as any}):null; if(p.reference&&!source)throw new ImportError(409,'题目来源子域不存在');problems.push([pid, p.reference, e.config, e.data, source?.langs]); }
    const settings = [t.title, t.rule, t.beginAt, t.endAt, t.pids, t.score, t.langs, t.lockAt, t.unlocked, d.langs, problems, SettingModel.langs, SystemModel.get('limit.codelength')];
    // Keep existing fixed-time batch fingerprints valid across this upgrade.
    if (t.duration) settings.push({ duration: t.duration });
    const configured=await new SettingsStore(this.db).read(domain,id);if(Object.keys(configured.problems).length)settings.push({offlineSettings:configured.problems} as any);
    const fingerprint = createHash('sha256').update(JSON.stringify(settings)).digest('hex');
    return { id, domainId: domain, title: t.title, rule: t.rule, beginAt: t.beginAt, endAt: t.endAt, pids: t.pids, fingerprint };
  }
  async resolve(contest: Contest, rows: InputRow[], ownJob?: string) {
    const result: ResolvedRow[] = [];
    const d = await this.db.collection('domain').findOne({ _id: contest.domainId as any });
    const t = await ContestModel.get(contest.domainId, new ObjectId(contest.id));
    const configured=await new SettingsStore(this.db).read(contest.domainId,contest.id);
    const configuredNames=new Map(Object.entries(configured.problems).filter(([,v])=>v.name).map(([pid,v])=>[v.name.toLowerCase(),Number(pid)]));
    const nameCache=new Map<string,number[]>(),problemAliases=new Map<string,number[]>();
    if(rows.some(r=>r.problemFolder&&!r.manualProblem))for(const pid of contest.pids){const {p,effective}=await this.problem(contest.domainId,pid);for(const value of new Set([p.pid,p.title,effective.config.filename||effective.config.subType].filter(v=>typeof v==='string'&&v.length>0).map(v=>v.toLowerCase()))){problemAliases.set(value,[...(problemAliases.get(value)||[]),pid]);}}
    for (const original of rows) {
      const row={...original};const errors: string[] = [];
      if(row.contestantName&&!row.manualUid){
        let ids=nameCache.get(row.contestantName);
        if (!ids) {
          const name = row.contestantName;
          const [users,students,aliases] = await Promise.all([
            this.db.collection('user').find({ $or:[{unameLower:name.toLowerCase()},{uname:name},{displayName:name}] },{projection:{_id:1}}).toArray(),
            this.db.collection('sms_students').distinct('hydroUid',{'basic.name':name,hydroUid:{$gt:0}}),
            this.db.collection('domain.user').distinct('uid',{domainId:contest.domainId,join:true,displayName:name}),
          ]);
          let candidates = [...new Set([...users.map(u => u._id as unknown as number), ...students, ...aliases])];
          if (contest.domainId !== 'system') candidates = await this.db.collection('domain.user').distinct('uid',{
            domainId:contest.domainId, join:true, uid:{$in:candidates},
          });
          if (!candidates.length && /^uid[1-9][0-9]{0,9}$/i.test(name)) candidates=[Number(name.slice(3))];
          ids = candidates;
          nameCache.set(name,ids);
        }
        if(!ids.length&&row.directoryOnly&&!(row.uid>0)){row.uid=0;row.excluded=true;}
        else if(ids.length!==1){row.uid=0;errors.push(ids.length?'姓名对应多个账号，请指定 UID':'姓名未匹配到当前子域账号，请指定 UID');}
        else if(row.uid>0&&row.uid!==ids[0])errors.push('姓名对应账号已变化，请重新预览');else row.uid=ids[0];
      }
      if(row.problemFolder&&!row.manualProblem){const mapped=configuredNames.get(row.problemFolder.toLowerCase());const letter = /^[a-z]$/i.test(row.problemFolder) ? contest.pids[row.problemFolder.toUpperCase().charCodeAt(0)-65] : undefined;
        const matches=mapped?[mapped]:problemAliases.get(row.problemFolder.toLowerCase()) || (letter ? [letter] : []);if(matches.length!==1){row.problem='';errors.push(matches.length?'题目英文名不唯一，请指定题目':'题目英文名未匹配，请指定题目');}else{row.problem=String(matches[0]);if('pid'in original&&original.pid&&original.pid!==matches[0])errors.push('题目匹配已变化，请重新预览');}}

      if(row.excluded){result.push({...row,pid:0,username:row.contestantName||`UID ${row.uid}`,errors:[],rid:new ObjectId()});continue;}
      const u = await this.db.collection('user').findOne({ _id: row.uid as any }, { projection: { _id: 1, uname: 1, priv: 1 } });
      if (row.uid>0 && (!u || !((u.priv & PRIV.PRIV_USER_PROFILE) === PRIV.PRIV_USER_PROFILE))) errors.push('账号不存在或已停用');
      const member = await this.db.collection('domain.user').findOne({ domainId: contest.domainId, uid: row.uid, join: true });
      if (row.uid>0&&u&&!member&&contest.domainId!=='system') errors.push('账号尚未加入当前子域');
      let pid = 0;
      if (row.problem) {
        let index = 0;
        if (/^[A-Z]+$/.test(row.problem)) { for (const c of row.problem) index = index * 26 + c.charCodeAt(0) - 64; pid = contest.pids[index - 1] || 0; }
        else pid = contest.pids.includes(+row.problem) ? +row.problem : 0;
        if (!pid) errors.push('题号不在这场比赛中');
        if (pid) {
          try {
            const { p:local, effective:p } = await this.problem(contest.domainId,pid);
            const source=local.reference?await this.db.collection('domain').findOne({_id:local.reference.domainId as any}):null;
            if(local.reference&&!source)throw new ImportError(409,'题目来源子域不存在');
            const allowed=allowedLanguages(SettingModel.langs,{problem:p.config.langs,contest:t.langs,domain:d?.langs,sourceDomain:source?.langs});
            if (!row.blank) {
              if (row.language === 'auto') row.language = detectLanguage(row.file, allowed.ids) || 'auto';
              if (row.language === 'auto') errors.push('未找到此题可用的对应语言，请手动选择');
              else errors.push(...languageErrors(row.language, SettingModel.langs, allowed));
            }
          } catch (e) { errors.push(e instanceof ImportError ? e.message : '无法读取题目'); }
        }
        if(row.blank&&row.code)errors.push('空白提交不能包含源代码');
        if (Buffer.byteLength(row.code) > Math.min(LIMITS.code, SystemModel.get('limit.codelength') || LIMITS.code)) errors.push('代码超过服务器限制');
      }
      result.push({ ...row, pid, username: row.uid>0 ? u?.uname || `UID ${row.uid}` : row.contestantName || '未匹配', errors, rid: new ObjectId() });
    }
    const counts=new Map<string,number>();for(const r of result)if(!r.excluded&&r.uid>0&&r.pid)counts.set(`${r.uid}:${r.pid}`,(counts.get(`${r.uid}:${r.pid}`)||0)+1);
    for(const r of result)if(!r.excluded&&r.uid>0&&r.pid&&(counts.get(`${r.uid}:${r.pid}`)||0)>1&&!r.errors.includes('同一选手同一题只能有一份正式代码'))r.errors.push('同一选手同一题只能有一份正式代码');
    return result;
  }
  async register(job: Job, row: Row) {
    const tid = new ObjectId(job.contestId);
    let status = await ContestModel.getStatus(job.domainId, tid, row.uid);
    if (!status?.attend) {
      // Authorized package imports enroll through the model: invitation codes
      // belong to self-registration and must not block this bulk operation.
      try { await ContestModel.attend(job.domainId, tid, row.uid); }
      catch (e) { if (!(await ContestModel.getStatus(job.domainId, tid, row.uid))?.attend) throw e; }
    }
    status = await ContestModel.getStatus(job.domainId, tid, row.uid);
    if (!status?.attend) throw new ImportError(409, `UID ${row.uid} 登记参赛失败，已停止导入`);
    await ContestModel.setStatus(job.domainId, tid, row.uid, { startAt: status.startAt ?? (await ContestModel.get(job.domainId, tid)).beginAt, offlineImport: String(job._id) });
    if (!row.pid) return;
    if (!job.replacement && await this.db.collection('record').findOne({ domainId: job.domainId, contest: tid, uid: row.uid, pid: row.pid, 'offlineImport.jobId': { $ne: String(job._id) } })) throw new ImportError(409, '旧批次没有覆盖预览，不能覆盖其他正式提交');
    await new ReplacementGuard(this.db).apply(job, row);
    const old = await RecordModel.get(job.domainId, row.rid);
    if (old) {
      if (old.offlineImport?.jobId !== String(job._id) || old.offlineImport?.hash !== row.hash || !!old.offlineImport?.blank!==!!row.blank || old.uid !== row.uid || old.pid !== row.pid || String(old.contest) !== job.contestId) throw new ImportError(409, '评测记录与批次不一致，已停止');
    } else {
      // Hydro 5.x RecordModel.add does not accept a caller-owned record ID.
      // Persist a reserved ID using the same initial schema to close its
      // insert-before-ack crash window; actual task creation and score updates
      // are delegated to the native Hydro models. Adapter integration tested.
      // Blank submissions are terminal zero results, not executable programs.
      // Keep native records/journals so standings and Rating include attendance.
      try { await RecordModel.coll.insertOne({
        _id: row.rid, domainId: job.domainId, contest: tid, uid: row.uid, pid: row.pid,
        lang: row.language, code: row.code, status: row.blank?STATUS.STATUS_WRONG_ANSWER:STATUS.STATUS_WAITING,
        score: 0, time: 0, memory: 0, judgeTexts: row.blank?['空白提交，记 0 分']:[], compilerTexts: [], testCases: [], judger: null, judgeAt: row.blank?new Date():null, rejudged: false,
        offlineImport: { jobId: String(job._id), hash: row.hash, actor: job.actor, ...row.blank?{blank:true}:{} },
      }); } catch (e: any) {
        if (e.code !== 11000) throw e;
        const existing = await RecordModel.get(job.domainId, row.rid);
        if (existing?.offlineImport?.jobId !== String(job._id) || existing?.offlineImport?.hash !== row.hash || !!existing?.offlineImport?.blank!==!!row.blank) throw new ImportError(409, '评测记录冲突');
      }
    }
    const current = await RecordModel.get(job.domainId, row.rid);
    await ContestModel.updateStatus(job.domainId, tid, row.uid, row.rid, row.pid, { status: current.status, score: current.score, subtasks: current.subtasks, lang: row.language });
  }
  async dispatch(job: Job, row: Row) {
    if(row.blank)return;
    // Deliberately lower priority than ordinary online contest submissions.
    await RecordModel.judge(job.domainId, row.rid, -100, { detail: false }, { type: 'judge' });
  }
  async result(job: Job, row: Row) {
    return (await this.results(job, [row]))[0];
  }
  // Poll a whole batch in three bounded queries. Only the matching official
  // journal entry can make a judged record final, including zero scores.
  async results(job: Job, rows: Row[]): Promise<ImportResult[]> {
    if (!rows.length) return [];
    const domainId = job.domainId, ids = rows.map(row => row.rid);
    const [records, tasks, statuses] = await Promise.all([
      RecordModel.coll.find({ domainId, _id: { $in: ids }, 'offlineImport.jobId': String(job._id) })
        .project({ status: 1, score: 1, judgeAt: 1, contest: 1, offlineSuperseded: 1 }).toArray(),
      this.db.collection('task').find({ domainId, rid: { $in: ids } }, { projection: { rid: 1 } }).toArray(),
      ContestModel.getMultiStatus(domainId, { docId: new ObjectId(job.contestId), uid: { $in: [...new Set(rows.map(r => r.uid))] } })
        .project({ uid: 1, 'journal.rid': 1, 'journal.status': 1, 'journal.score': 1 }).toArray(),
    ]);
    const byId = new Map<string, any>(records.map((r: any) => [String(r._id), r]));
    const queued = new Set(tasks.map(t => String(t.rid)));
    const journals = new Map<string, { status: number; score: number }>();
    for (const s of statuses) for (const entry of s.journal ?? []) journals.set(`${s.uid}:${entry.rid}`, entry);
    return rows.map(row => {
      const id = String(row.rid), r = byId.get(id);
      if (!r) return { status: null, score: null, terminal: false, queued: false };
      if (!r.contest && r.offlineSuperseded?.contestId === job.contestId) {
        return { status: r.offlineSuperseded.status ?? r.status, score: r.offlineSuperseded.score ?? r.score, terminal: true, queued: false };
      }
      const journal = journals.get(`${row.uid}:${id}`);
      // A score can be canceled before the first judge callback (no judgeAt).
      // Wait for Hydro to remove the task and update the official journal.
      const settled = r.status === STATUS.STATUS_CANCELED
        ? !queued.has(id) && r.score === 0
        : !!r.judgeAt && [1, 2, 3, 4, 5, 6, 7, 11].includes(r.status);
      const terminal = settled
        && journal?.status === r.status && journal?.score === r.score;
      return { status: r.status, score: r.score, queued: queued.has(id), terminal };
    });
  }
}
