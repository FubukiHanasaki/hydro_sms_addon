// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { ObjectId } from 'mongodb';
import { Access, Area, digest, ensure, Grant } from './access';
import { Args, Run, Tool, domain, obj } from './registry';

export const oid = (id: string) => {
  ensure(/^[0-9a-f]{24}$/i.test(id), '需要 24 位十六进制编号');
  return new ObjectId(id);
};
interface Plan {
  view: Args;
  stamp?: unknown;
  execute: () => Promise<any>;
}
type Prepare = (uid: number, b: Args, g: Grant) => Promise<Plan>;
export function operations(a: Access, area: Area, global = false) {
  const base = (permission: string, title: string, fields: Args, required: string[], description = title) => {
    const scope: Tool['scope'] = global ? 'global' : 'domain';
    return { area, permission, title, description, scope, schema: (global ? obj : domain)(fields, required) };
  };
  function read(permission: string, title: string, fields: Args, required: string[], run: Run, desc?: string): Tool {
    return { ...base(permission, title, fields, required, desc), run };
  }
  function change(
    permission: string,
    title: string,
    fields: Args,
    required: string[],
    prepare: Prepare,
    desc?: string,
  ): Tool {
    const fingerprint = (p: Plan) => digest(JSON.stringify([p.view, p.stamp]));
    return {
      ...base(permission, title, fields, required, desc),
      write: true,
      async preview(uid, b, g) {
        const plan = await prepare(uid, b, g);
        return { ...plan.view, previousHash: fingerprint(plan) };
      },
      async run(uid, b, g, approval) {
        return a.org.locked('mcp:apply:' + area + ':' + (b.domainId || 'global'), async (verify) => {
          const plan = await prepare(uid, b, g);
          ensure(fingerprint(plan) === approval.previousHash, '预览内容发生变化，请重新申请', 409);
          const current = await a.current(g);
          await a.students.authorization.require(uid, permission, global ? [] : [b.domainId]);
          ensure((current.revision ?? 0) === (g.revision ?? 0), '授权已修改，请重新申请', 409);
          await verify();
          return plan.execute();
        });
      },
    };
  }
  return { read, change };
}
