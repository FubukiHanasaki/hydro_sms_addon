// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { ProblemModel as P, type Context } from 'hydrooj';
import { Access } from './access';
import { ObjectId } from 'mongodb';

// Claims exist only for problems which were public before the first hide.
// Keep the problem document identity so a recycled number cannot be published.
interface Claim {
  _id: string;
  domainId: string;
  pid: number;
  problem: string;
  contests: ObjectId[];
}
export async function syncVisibility(
  a: Access,
  d: string,
  tid?: ObjectId,
  pids: number[] = [],
  publicBefore?: Set<string>,
) {
  const claims = a.db.collection<Claim>('sms_mcp_problem_visibility');
  await a.org.locked('mcp:visibility:' + d, async (verify) => {
    if (tid)
      for (const pid of pids) {
        const p = await P.get(d, pid, undefined, true),
          _id = d + ':' + pid;
        if (!p) continue;
        const problem = String(p._id);
        if (p.hidden && !publicBefore?.has(problem) && !(await claims.findOne({ _id, problem }))) continue;
        await verify();
        await claims.updateOne(
          { _id, problem },
          { $setOnInsert: { domainId: d, pid }, $addToSet: { contests: tid } },
          { upsert: true },
        );
      }
    for await (const row of claims.find({ domainId: d })) {
      const p = await P.get(d, row.pid, undefined, true);
      const active = await a.db
        .collection('document')
        .find({
          domainId: d,
          docType: 30,
          docId: { $in: row.contests },
          autoHide: true,
          pids: row.pid,
          endAt: { $gt: new Date() },
        })
        .project({ docId: 1 })
        .toArray();
      await verify();
      if (p && String(p._id) === row.problem) {
        if (!!p.hidden !== !!active.length) await P.edit(d, row.pid, { hidden: !!active.length });
        if (active.length) {
          if (active.length !== row.contests.length)
            await claims.updateOne({ _id: row._id }, { $set: { contests: active.map((t) => t.docId) } });
          continue;
        }
      }
      await claims.deleteOne({ _id: row._id });
    }
  });
}
export function installVisibility(ctx: Context, a: Access) {
  // Hydro recreates its blanket unhide schedule when a teacher later edits
  // the contest on the website. Keep the existing MCP visibility snapshot.
  ctx.on('handler/before/ContestEdit', async (h: any) => {
    if (h.context.method !== 'POST' || h.args?.operation !== 'update' || !h.tdoc?.smsAutoHide) return;
    const ids = String(h.args.pids || '')
      .split(/[,，]/)
      .map(Number)
      .filter(Number.isSafeInteger);
    const visible = await a.db
      .collection('document')
      .find({ domainId: h.domain._id, docType: 10, docId: { $in: ids }, hidden: { $ne: true } })
      .project({ _id: 1 })
      .toArray();
    h.smsPublicProblems = new Set(visible.map((p) => String(p._id)));
  });
  ctx.on('handler/after/ContestEdit', async (h: any) => {
    if (!h.smsPublicProblems || !h.response.body?.tid) return;
    const d = h.domain._id,
      tid = h.tdoc.docId;
    const t = await a.db.collection('document').findOne({ domainId: d, docType: 30, docId: tid });
    if (!t?.smsAutoHide) return;
    await a.db
      .collection('schedule')
      .deleteMany({ type: 'schedule', subType: 'contest', domainId: d, tid, operation: 'unhide' });
    await syncVisibility(a, d, tid, t.autoHide ? t.pids : [], h.smsPublicProblems);
  });
  ctx.effect(() => {
    let running = false;
    const check = async () => {
      if (running) return;
      running = true;
      try {
        for (const d of await a.db.collection<Claim>('sms_mcp_problem_visibility').distinct('domainId')) {
          try {
            await syncVisibility(a, d);
          } catch (err) {
            console.error('[sms-mcp-visibility]', d, err);
          }
        }
      } finally {
        running = false;
      }
    };
    const timer = setInterval(
      () => void check().catch((err) => console.error('[sms-mcp-visibility]', err)),
      15000,
    );
    timer.unref();
    return () => clearInterval(timer);
  });
}
