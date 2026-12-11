/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
import type { Context } from 'hydrooj';
import type { Db } from 'mongodb';
import type { StudentService } from './service';
import type { ExamService } from './exams';
import { readFilter } from './access';
import { NameService } from './names';
import { SmsError } from './types';

/** Optional, versioned integration boundary. No native permission is granted here. */
export const VECTOR_ACCESS = Symbol.for('hydro.sms.vector-access');
export function installVectorAccess(
  ctx: Context,
  db: Db,
  students: StudentService,
  exams: ExamService,
) {
  const auth = students.authorization;
  const memberIds = async (domain: string) =>
    db.collection('domain.user').distinct('uid', { domainId: domain, join: true });
  const allowedStudents = async (actor: number, domain: string, ids: number[]) => {
    const members = new Set(await memberIds(domain));
    const policy = await students.policy();
    // Class-derived read grants must not turn into global student grants when
    // the same student joins another domain. Explicit legacy student-ID grants
    // remain global; retired staff cannot retain them.
    const legacy =
      (await auth.departed(actor)) && !(await auth.admin(actor))
        ? { ...policy, grants: policy.grants.filter((grant) => grant.uid !== actor) }
        : policy;
    const filter = (await auth.can(actor, 'students.read', [domain]))
      ? {}
      : readFilter(legacy, actor);
    const rows = await students.students
      .find(
        {
          $and: [filter, { hydroUid: { $in: ids.filter((id) => members.has(id)) } }],
        },
        { projection: { hydroUid: 1 } },
      )
      .toArray();
    return rows.flatMap((row) => (typeof row.hydroUid === 'number' ? [row.hydroUid] : []));
  };
  const canReadContest = async (
    actor: number,
    domain: string,
    id: string,
    nativeManage: boolean,
  ) => {
    try {
      await exams.requireReady();
      const manager =
        nativeManage && (await exams.nativeAllowed(actor, domain, id, 'exams.update'));
      await exams.assertVisible(actor, domain, id, manager);
      return await exams.nativeAllowed(actor, domain, id, 'exams.read');
    } catch (error) {
      if (error instanceof SmsError) return false;
      throw error;
    }
  };
  const bridge = {
    version: 1 as const,
    async permissions(actor: number, domain: string) {
      const administrator = await auth.admin(actor),
        members = await memberIds(domain);
      const permitted = await allowedStudents(
        actor,
        domain,
        members.filter((id) => id !== actor),
      );
      const readTraining =
        administrator || (await auth.can(actor, 'students.read', [domain])) || permitted.length > 0;
      return {
        administrator,
        readTraining,
        assignTraining: readTraining && (await auth.can(actor, 'courses.update', [domain])),
        createProblems: await auth.can(actor, 'problems.create', [domain]),
        updateProblems: await auth.can(actor, 'problems.update', [domain]),
      };
    },
    allowedStudents,
    async canAssign(actor: number, domain: string, target: number) {
      if (!(await auth.can(actor, 'courses.update', [domain]))) return false;
      return (await allowedStudents(actor, domain, [target])).includes(target);
    },
    canReadContest,
    async filterRecords(actor: number, domain: string, records: any[], nativeManage: boolean) {
      const cache = new Map<string, Promise<boolean>>();
      const result = [];
      for (const record of records) {
        if (record.smsDeletedContest) continue;
        const id = String(
          record.contest ??
            record.smsCorrection?.contestId ??
            record.offlineCorrection?.contestId ??
            '',
        );
        if (!id) {
          result.push(record);
          continue;
        }
        // Pretest sentinels remain excluded by the vector aggregate's own rules.
        if (id.startsWith('0'.repeat(23))) continue;
        if (!cache.has(id)) cache.set(id, canReadContest(actor, domain, id, nativeManage));
        if (await cache.get(id)) result.push(record);
      }
      return result;
    },
    async names(actor: number, ids: number[]) {
      const resolved = await new NameService(db).resolve(actor, ids);
      return Object.fromEntries([...resolved].map(([id, name]) => [id, name.displayName]));
    },
  };
  ctx.effect(() => {
    (globalThis as any)[VECTOR_ACCESS] = bridge;
    return () => {
      if ((globalThis as any)[VECTOR_ACCESS] === bridge) delete (globalThis as any)[VECTOR_ACCESS];
    };
  });
}
