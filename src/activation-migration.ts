/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
import {createHash} from 'node:crypto';
import {BSON,ObjectId,type Db} from 'mongodb';
import {SmsError} from './types';
import type {RatingService,RatingSource} from './rating';

export function identityFingerprint(value:unknown){return createHash('sha256').update(BSON.EJSON.stringify(value,{relaxed:false})).digest('hex');}
export interface IdentityOperation {collection:string;before:any;after:any|null}
const clone=<T>(x:T):T=>BSON.EJSON.parse(BSON.EJSON.stringify(x,{relaxed:false}),{relaxed:false});
const conflict=(what:string):never=>{throw new SmsError(409,`${what}存在重叠或权限冲突，请联系教务处理`);};
export function transferRatingSources(sources:RatingSource[],from:number,to:number){
 if(from===to)return sources;
 const next=sources.map(source=>{
  if(source.kind==='contest'){
   const p=source.participants??[];
   if(p.some(r=>r.uid===from)&&p.some(r=>r.uid===to))conflict('比赛成绩');
   return {...source,participants:p.map(r=>r.uid===from?{...r,uid:to}:r)};
  }
  return source.uid===from?{...source,uid:to,key:`import:${to}:${source.at}`}:source;
 });
 const map=new Map<string,RatingSource>();
 for(const s of next){const prior=map.get(s.key);if(prior&&identityFingerprint(prior)!==identityFingerprint(s))conflict('Rating 记录');map.set(s.key,s);}
 return [...map.values()];
}

// Only student-owned foreign keys are transferred. Actors, owners, grants,
// teacher assignments, audit entries and completed import receipts stay intact.
export class ActivationMigration {
 constructor(private db:Db,private rating:RatingService){}
 async plan(from:number,to:number):Promise<IdentityOperation[]>{
  if(from===to)return [];
  const ops:IdentityOperation[]=[];
  const add=(collection:string,before:any,after:any|null)=>{if(after===null||identityFingerprint(before)!==identityFingerprint(after))ops.push({collection,before,after});if(ops.length>20000)throw new SmsError(409,'待迁移数据过多，请联系教务处理');};
  for await(const m of this.db.collection('domain.user').find({uid:from})){
   if(m.role&&!['default','guest'].includes(m.role)||m.perm)conflict('子域角色');
   const target=await this.db.collection('domain.user').findOne({domainId:m.domainId,uid:to});
   // Use Hydro's distinct attempted/accepted problem counts, rather than adding
   // two accounts' cached counters (which can double-count the same problem).
   const [counts]=await this.db.collection('record').aggregate([
    {$match:{domainId:m.domainId,uid:{$in:[from,to]},status:{$ne:9},contest:{$nin:[new ObjectId('000000000000000000000000'),new ObjectId('000000000000000000000001')]}}},
    {$group:{_id:'$pid',accepted:{$max:{$cond:[{$eq:['$status',1]},1,0]}}}},{$group:{_id:null,nSubmit:{$sum:1},nAccept:{$sum:'$accepted'}}}
   ]).toArray();
   const stats={nSubmit:counts?.nSubmit??0,nAccept:counts?.nAccept??0};
   if(target){if(target.role&&!['default','guest'].includes(target.role))conflict('目标子域角色');add('domain.user',target,{...target,...stats,join:!!(target.join||m.join)});add('domain.user',m,null);}
   else add('domain.user',m,{...m,...stats,uid:to});
  }
  for await(const s of this.db.collection('document.status').find({uid:from})){
   if(await this.db.collection('document.status').findOne({domainId:s.domainId,docType:s.docType,docId:s.docId,uid:to}))conflict(s.docType===30?'比赛成绩':'学习记录');
   add('document.status',s,{...s,uid:to});
  }
  for await(const r of this.db.collection('record').find({uid:from})){
   if([0,8,20,21,22].includes(r.status)||await this.db.collection('task').findOne({rid:r._id}))throw new SmsError(409,'学生仍有待评测代码，请稍后激活');
   if(r.contest&&await this.db.collection('record').findOne({domainId:r.domainId,contest:r.contest,uid:to}))conflict('比赛提交');
   add('record',r,{...r,uid:to});
  }
  for await(const g of this.db.collection('user.group').find({uids:from}))add('user.group',g,{...g,uids:[...new Set(g.uids.map((u:number)=>u===from?to:u))]});
  for await(const c of this.db.collection('sms_classes').find({[`memberKinds.${from}`]:{$exists:true}})){
   const kinds={...c.memberKinds};if(kinds[from]==='teacher'||kinds[to]==='teacher')conflict('任课关系');
   kinds[to]=kinds[from]==='student'||kinds[to]==='student'?'student':'member';delete kinds[from];add('sms_classes',c,{...c,memberKinds:kinds,version:(c.version??0)+1});
  }
  for(const [collection,field] of [['sms_teaching_records','attendance'],['sms_teaching_rosters','entries']]){
   for await(const d of this.db.collection(collection).find({[`${field}.uid`]:from})){
    if(d[field].some((r:any)=>r.uid===to))conflict(field==='attendance'?'课程考勤':'长期请假安排');
    add(collection,d,{...d,[field]:d[field].map((r:any)=>r.uid===from?{...r,uid:to}:r),version:(d.version??0)+1});
   }
  }
  for await(const r of this.db.collection('offline_judge_rows').find({uid:from})){
   const job=await this.db.collection('offline_judge_jobs').findOne({_id:r.jobId});
   if(job?.state==='preview'){
    if(!ops.some(o=>o.collection==='offline_judge_jobs'&&String(o.before._id)===String(job._id)))add('offline_judge_jobs',job,{...job,state:'cancelled',error:'学生账号已激活，请重新预览代码包',updatedAt:new Date()});
    add('offline_judge_rows',r,{...r,uid:to,code:''});
   }else{if(job&&!['complete','cancelled','expired'].includes(job.state))throw new SmsError(409,'请先处理未完成的离线导入，再激活账号');add('offline_judge_rows',r,{...r,uid:to});}
  }
  const head=await this.rating.head();transferRatingSources(await this.rating.allSources(head.generation),from,to);
  return ops;
 }
 async store(job:string,ops:IdentityOperation[]){
  const c=this.db.collection('sms_activation_operations');
  for(let n=0;n<ops.length;n++)await c.updateOne({_id:`${job}:${n}` as any},{$setOnInsert:{job,n,targetId:ops[n].before._id,...clone(ops[n]),done:false}},{upsert:true});
 }
 async apply(job:string,verify:()=>Promise<void>){
  for await(const op of this.db.collection('sms_activation_operations').find({job}).sort({n:1})){
   if(op.done)continue;await verify();
   const c=this.db.collection(op.collection),current=await c.findOne({_id:op.before._id});
   if(identityFingerprint(current)===identityFingerprint(op.after)){} // Crash after write, before receipt.
   else {
    if(identityFingerprint(current)!==identityFingerprint(op.before))throw new SmsError(409,'接管数据发生变化，请联系管理员继续处理');
    // Full snapshot CAS detects writes from CLI/other workers, too.
    const filter={_id:op.before._id,$expr:{$eq:['$$ROOT',{$literal:op.before}]}};
    const result=op.after===null?await c.deleteOne(filter):await c.replaceOne(filter,op.after);
    if(('deletedCount' in result?result.deletedCount:result.matchedCount)!==1)throw new SmsError(409,'接管数据更新冲突，请重试');
   }
   await this.db.collection('sms_activation_operations').updateOne({_id:op._id},{$set:{done:true}});
  }
 }
 async ratingTransfer(actor:number,from:number,to:number){return this.rating.mutate(actor,'accounts.activation.rating',async old=>transferRatingSources(old,from,to));}
}
