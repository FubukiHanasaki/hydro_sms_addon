// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import type { Db } from 'mongodb';
import type { Grant, Pending } from './access';

// Account transitions must invalidate the delegated credentials as well as Hydro sessions.
export async function revokeGrants(db:Db,actor:number,reason:string,id?:string){
  const grants=db.collection<Grant>('sms_mcp_grants');
  const filter={actor,...id?{_id:id}:{},revokedAt:{$exists:false}};
  const rows=await grants.find(filter,{projection:{_id:1,agent:1}}).toArray();
  const at=new Date();
  const changed=await grants.updateMany(filter,{$set:{revokedAt:at},
    $unset:{accessHash:1,refreshHash:1,codeHash:1,challenge:1,redirect:1}});
  if(!changed.modifiedCount)return false;
  await db.collection<Pending>('sms_mcp_pending').deleteMany({actor,...id?{grant:id}:{},state:'pending'});
  if(rows.length)await db.collection('sms_mcp_events').insertMany(rows.map(row=>({
    actor,grant:row._id,agent:row.agent,tool:'撤销',outcome:reason,target:'',at,
  })));
  return true;
}
