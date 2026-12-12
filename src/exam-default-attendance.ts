/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
import { ObjectId, type Db } from 'mongodb';
import { examHidden, type VisibilitySettings } from './exam-visibility';
import { SmsError } from './types';

export function publicContest(contest: any) {
 return !contest._code && !contest.assign?.length;
}

export function defaultAttendanceSetting(value: unknown, previous = false) {
 if (value === undefined) return previous;
 if (typeof value !== 'boolean') throw new SmsError(400, '默认参赛设置无效');
 return value;
}

export interface DefaultAttendanceExam extends VisibilitySettings {
 _id: string; domainId: string; contestId: string; defaultAttend?: boolean; archived: boolean;
}
export interface DefaultAttendanceHost {
 attend?(domainId: string, contestId: string, uid: number): Promise<void>;
}

export class ExamDefaultAttendance {
 constructor(private db: Db, private host: DefaultAttendanceHost,
  private locked: <T>(key: string, work: (verify: () => Promise<void>) => Promise<T>) => Promise<T>) {}

 async sync(domainId?: string, contestId?: string, uid?: number) {
  if (!this.host.attend) return;
  const query = { defaultAttend: true, archived: false, ...(domainId ? { domainId } : {}), ...(contestId ? { contestId } : {}) };
  for await (const candidate of this.db.collection<DefaultAttendanceExam>('sms_exams').find(query)) {
   try {
    await this.locked(`exam:${candidate._id}`, async verify => {
     const exam = await this.db.collection<DefaultAttendanceExam>('sms_exams').findOne({ _id: candidate._id });
     if (!exam?.defaultAttend || exam.archived || examHidden(exam)) return;
     if (await this.db.collection('sms_exam_deletions').findOne({ _id: exam._id as any })) return;
     const contest = await this.db.collection('document').findOne({ domainId: exam.domainId, docType: 30, docId: new ObjectId(exam.contestId) });
     if (!contest || !['oi','ioi','strictioi','acm'].includes(contest.rule) || !publicContest(contest)) return;
     const registered = new Set(await this.db.collection('document.status').distinct('uid', { domainId: exam.domainId, docType: 30, docId: contest.docId, attend: 1, ...(uid === undefined ? {} : { uid }) }));
     if (uid !== undefined && registered.has(uid)) return;
     const members = this.db.collection('domain.user').find({ domainId: exam.domainId, join: true, uid: uid === undefined ? { $gt: 0 } : uid }, { projection: { uid: 1 } });
     for await (const member of members) {
      if (!Number.isSafeInteger(member.uid) || member.uid <= 0 || registered.has(member.uid)) continue;
      await verify();
      if (!await this.db.collection('domain.user').findOne({ domainId: exam.domainId, uid: member.uid, join: true })) continue;
      await this.host.attend!(exam.domainId, exam.contestId, member.uid);
     }
    });
   } catch (error) {
    // An edit or another worker owns this contest. A later tick/request retries.
    if (!(error instanceof SmsError && error.status === 409)) throw error;
   }
  }
 }
}

// Filter the sorted native cursor before ranking; retain its query and display config.
export function installDefaultAttendanceScoreboards(rules: Record<string, any>, managed: (domain: string, id: string) => Promise<boolean>) {
 const restore: (() => void)[] = [];
 for (const name of ['oi', 'ioi', 'strictioi', 'acm']) {
  const rule = rules[name]; if (!rule?.scoreboard) continue;
  const original = rule.scoreboard;
  const wrapped = async function(this: any, config: any, translate: any, contest: any, problems: any, cursor: any) {
   if (await managed(contest.domainId, String(contest.docId))) {
    const rows = Array.isArray(cursor) ? cursor : await cursor.toArray();
    cursor = rows.filter((row: any) => Array.isArray(row.journal) && row.journal.length > 0);
   }
   return original.call(this, config, translate, contest, problems, cursor);
  };
  rule.scoreboard = wrapped;
  restore.push(() => { if (rule.scoreboard === wrapped) rule.scoreboard = original; });
 }
 return () => { for (const reset of restore) reset(); };
}
