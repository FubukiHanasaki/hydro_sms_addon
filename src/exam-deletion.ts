/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
import {createHash,randomUUID} from 'node:crypto';
import {ObjectId,type Db} from 'mongodb';
import type {ExamHost,ExamService} from './exams';
import type {StudentService} from './service';
import type {OrganizationService} from './organization';
import type {RatingService} from './rating';
import {SmsError} from './types';
import {object,text} from './validation';
import {NameService} from './names';

// A durable, approved intent is the deletion boundary. Rating is published as
// one immutable generation before native data is removed. Retrying after any
// interruption only removes this source from the latest generation, never
// restores an older generation or subtracts historical deltas.
export class ExamDeletionService {
 constructor(private db:Db,private students:StudentService,private org:OrganizationService,private rating:RatingService,private exams:ExamService,private host:ExamHost){}
 private get jobs(){return this.db.collection('sms_exam_deletions');}
 private get previews(){return this.db.collection('sms_exam_delete_previews');}
 async init(){await this.previews.createIndex({expiresAt:1},{expireAfterSeconds:0});}
 async can(actor:number,domainId:string,contestId:string){
  if(!await this.exams.nativeAllowed(actor,domainId,contestId,'exams.delete'))return false;
  const head=await this.rating.head();
  return !await this.rating.sources.findOne({generation:head.generation,key:`contest:${domainId}:${contestId}`})||await this.students.authorization.admin(actor);
 }
 private async permit(actor:number,domainId:string,contestId:string){
  await this.exams.requireNative(actor,domainId,contestId,'exams.delete');
  if(!await this.can(actor,domainId,contestId))throw new SmsError(403,'已结算比赛只能由插件管理员删除并重算 Rating');
 }
 private async snapshot(domainId:string,contestId:string){
  const key=this.exams.key(domainId,contestId),tid=new ObjectId(contestId);
  const contest=await this.db.collection('document').findOne({domainId,docType:30,docId:tid});
  if(!contest)throw new SmsError(404,'比赛不存在');
  const claim=await this.db.collection('offline_judge_contests').findOne({_id:key as any});
  const active=await this.db.collection('offline_judge_jobs').findOne({domainId,contestId,state:{$in:['confirming','queued','running','judging','attention','interrupted']}});
  if(claim&&claim.state!=='complete'||active)throw new SmsError(409,'请先完成离线代码包导入和评测，再删除比赛');
  const records=await this.db.collection('record').find({domainId,$or:[{contest:tid},{'smsCorrection.contestId':contestId},{'offlineCorrection.contestId':contestId}]},{projection:{_id:1,status:1,score:1}}).sort({_id:1}).toArray();
  if(records.some(r=>![1,2,3,4,5,6,7,11].includes(r.status))||await this.db.collection('task').findOne({domainId,rid:{$in:records.map(r=>r._id)}}))throw new SmsError(409,'比赛仍有待评测或需要重测的提交，请处理完成后再删除');
  if(await this.db.collection('sms_rating_reviews').findOne({domainId,contestId,state:'confirming'}))throw new SmsError(409,'Rating 正在核验，请稍后重新预览');
  const exam=await this.db.collection('sms_exams').findOne({_id:key as any});
  const config=await this.db.collection('sms_rating_contests').findOne({_id:key as any});
  const statuses=await this.db.collection('document.status').find({domainId,docType:30,docId:tid},{projection:{_id:1,uid:1,rev:1}}).sort({uid:1}).toArray();
  const fingerprint=createHash('sha256').update(JSON.stringify([contest,exam,config,claim,records,statuses])).digest('hex');
  return {contest,exam,config,fingerprint,records:records.length,participants:statuses.length};
 }
 private async jobView(actor:number,job:any){
  if(actor!==job.actor&&!await this.students.authorization.admin(actor))throw new SmsError(403,'没有查看此删除操作的权限');
  return {state:job.state==='complete'?'complete':'deleting',title:job.title,deleted:job.state==='complete',revision:job.ratingRevision??null};
 }
 async preview(actor:number,domain:unknown,id:unknown){
  const key=this.exams.key(domain,id),split=key.lastIndexOf(':'),domainId=key.slice(0,split),contestId=key.slice(split+1);
  const job=await this.jobs.findOne({_id:key as any});if(job)return this.jobView(actor,job);
  await this.permit(actor,domainId,contestId);await this.exams.native(actor,{domainId,contestId});
  const s=await this.snapshot(domainId,contestId),impact=await this.rating.removalPreview(`contest:${key}`);
  // Permissions may have changed while the global replay was calculated.
  await this.permit(actor,domainId,contestId);
  if((await this.snapshot(domainId,contestId)).fingerprint!==s.fingerprint)throw new SmsError(409,'比赛已更新，请重新预览');
  const previewId=randomUUID();
  await this.previews.insertOne({_id:previewId as any,actor,domainId,contestId,title:s.contest.title,fingerprint:s.fingerprint,revision:impact.revision,expiresAt:new Date(Date.now()+900000)});
  const selected=impact.changes.slice(0,200),names=await new NameService(this.db).resolve(actor,selected.map(r=>r.uid));
  return {state:'preview',id:previewId,title:s.contest.title,domainId,contestId,records:s.records,participants:s.participants,published:impact.published,affected:impact.affected,changes:selected.map(r=>({...r,name:names.get(r.uid)?.displayName||names.get(r.uid)?.username||`UID ${r.uid}`}))};
 }
 async confirm(actor:number,domain:unknown,id:unknown,value:unknown){
  const key=this.exams.key(domain,id),split=key.lastIndexOf(':'),domainId=key.slice(0,split),contestId=key.slice(split+1),b=object(value);
  this.org.fields(b,['id','title','acknowledgeRatingChanges']);
  if(b.acknowledgeRatingChanges!==true)throw new SmsError(400,'请确认删除比赛及 Rating 重算影响');
  const previewId=text(b.id,40,'删除预览');text(b.title,1000,'比赛名称');const title=b.title as string;
  return this.org.locked(`exam:${key}`,async verify=>{
   let job=await this.jobs.findOne({_id:key as any});
   if(job){if(job.previewId!==previewId||job.title!==title)throw new SmsError(409,'删除操作与预览不一致');await this.jobView(actor,job);}
   else {
    const preview=await this.previews.findOne({_id:previewId as any,actor,domainId,contestId,expiresAt:{$gt:new Date()}});
    if(!preview||preview.title!==title)throw new SmsError(409,'请重新预览并输入完整比赛名称');
    await this.permit(actor,domainId,contestId);
    if(!this.host.remove)throw new SmsError(503,'比赛删除适配器不可用');
    // Shares Rating's lease with review publication and offline confirmation.
    await this.rating.mutate(actor,'exams.delete.prepare',async old=>{
     await verify();await this.permit(actor,domainId,contestId);
     const fresh=await this.snapshot(domainId,contestId);
     if(fresh.fingerprint!==preview.fingerprint)throw new SmsError(409,'比赛、成绩或导入状态已变化，请重新预览');
     const blockToken=await this.exams.blockSubmissions(domainId,contestId);
     try{if((await this.snapshot(domainId,contestId)).fingerprint!==preview.fingerprint)throw new SmsError(409,'比赛或提交已变化，请重新预览');
     await verify();await this.jobs.insertOne({_id:key as any,previewId,actor,domainId,contestId,title,state:'rating-pending',approvedAt:new Date(),native:fresh.contest,exam:fresh.exam,config:fresh.config});}catch(error){await this.db.collection('sms_exam_submission_gates').updateOne({_id:key as any,blockToken},{$set:{blocked:false}});throw error;}
     return old.filter(s=>s.key!==`contest:${key}`);
    },preview.revision);
    job=await this.jobs.findOne({_id:key as any});
   }
   if(job!.state!=='complete')await this.finish(job!,verify);
   return this.jobView(actor,(await this.jobs.findOne({_id:key as any}))!);
  });
 }
 private async finish(job:any,verify:()=>Promise<void>){
  try {
   await verify();
   // This also resolves a crash between publication and recording completion.
   const result=await this.rating.mutate(job.actor,'exams.delete.rating',async old=>old.filter(s=>s.key!==`contest:${job._id}`));
   await this.jobs.updateOne({_id:job._id},{$set:{state:'cleaning',ratingRevision:result.revision},$unset:{error:''}});
   await verify();
   const domainId=job.domainId,contestId=job.contestId,tid=new ObjectId(contestId);
   // Preserve the native journals privately for audit, then remove all public
   // routes. Code remains in records, with a marker preventing ordinary access.
   for await(const status of this.db.collection('document.status').find({domainId,docType:30,docId:tid}))await this.db.collection('sms_exam_deleted_status').updateOne({_id:status._id},{$setOnInsert:{...status,deletion:job._id}},{upsert:true});
   await verify();
   await this.db.collection('record').updateMany({domainId,$or:[{contest:tid},{'smsCorrection.contestId':contestId},{'offlineCorrection.contestId':contestId}]},{$unset:{contest:''},$set:{smsDeletedContest:{contestId,deletion:job._id,at:job.approvedAt}}});
   if(await this.db.collection('document').findOne({domainId,docType:30,docId:tid}))await this.host.remove!(domainId,contestId);
   await this.db.collection('schedule').deleteMany({domainId,type:'schedule',subType:'contest',tid});
   const previews=await this.db.collection('offline_judge_jobs').find({domainId,contestId,state:'preview'},{projection:{_id:1}}).toArray();
   await this.db.collection('offline_judge_rows').updateMany({jobId:{$in:previews.map(p=>p._id)}},{$set:{code:''}});
   await this.db.collection('offline_judge_jobs').updateMany({_id:{$in:previews.map(p=>p._id)},state:'preview'},{$set:{state:'cancelled',error:'比赛已删除',updatedAt:new Date()}});
   await this.db.collection('sms_exams').deleteOne({_id:job._id});
   await this.db.collection('sms_exam_native').deleteOne({_id:job._id});
   await this.db.collection('sms_rating_contests').deleteOne({_id:job._id});
   await verify();
   await this.students.audit(job.actor,'exams.delete',job._id,['rating-replayed','records-preserved']);
   await this.jobs.updateOne({_id:job._id},{$set:{state:'complete',completedAt:new Date()},$unset:{error:''}});
  }catch(error){await this.jobs.updateOne({_id:job._id},{$set:{error:error instanceof Error?error.message:'删除中断',updatedAt:new Date()}});throw error;}
 }
 async recover(){
  for await(const job of this.jobs.find({state:{$ne:'complete'}}).sort({updatedAt:1,approvedAt:1}).limit(10)){
   try{await this.org.locked(`exam:${job._id}`,verify=>this.finish(job,verify));}
   catch(error){if(!(error instanceof SmsError&&error.status===409))console.error('[sms-exam-delete]',error instanceof Error?error.message:'删除恢复失败');}
  }
 }
}
