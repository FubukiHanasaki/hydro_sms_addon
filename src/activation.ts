/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {pinyin} from 'pinyin-pro';
import type {Db} from 'mongodb';
import type {StudentService} from './service';
import type {RatingService} from './rating';
import type {UserGateway} from './account-management';
import {ActivationMigration,identityFingerprint} from './activation-migration';
import {studentLock,requireNoStudentBatch} from './student-lock';
import {SmsError,basicView} from './types';
import {object,positiveInt,text} from './validation';

export interface ActivationPhone {ready():Promise<boolean>;send(phone:string,nonce:string):Promise<void>;verify(phone:string,nonce:string,code:string):Promise<boolean>}
const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
export function activationPhone(v:unknown){let p=text(v,40,'手机号').normalize('NFKC').replace(/[\s()（）-]/g,'').replace(/^(?:\+86|0086)/,'');if(!/^1[3-9]\d{9}$/.test(p))throw new SmsError(400,'请输入有效的中国大陆手机号');return p;}
export function activationUsername(v:unknown,host:Pick<UserGateway,'normalizeUsername'>){const name=text(v,100,'用户名');if(/^retired_/i.test(name))throw new SmsError(400,'此用户名前缀由系统保留');try{return host.normalizeUsername(name);}catch{throw new SmsError(400,'用户名须为 3–31 个有效字符或至少两个汉字');}}
export function defaultActivationUsername(name:string){return pinyin(name,{toneType:'none',type:'array',mode:'surname',surname:'head'}).join('').toLowerCase().replace(/ü/g,'v').replace(/[^a-z0-9]/g,'').slice(0,31);}
function password(value:unknown){if(typeof value!=='string'||value.length<8||value.length>255||!/[A-Za-z]/.test(value)||!/[0-9]/.test(value)||/[\u0000-\u001f]/.test(value))throw new SmsError(400,'密码须为 8–255 个字符，并包含字母和数字');return value;}
export class ActivationService {
 readonly migration:ActivationMigration;
 constructor(readonly db:Db,readonly students:StudentService,readonly host:UserGateway,readonly phone:ActivationPhone,rating:RatingService){this.migration=new ActivationMigration(db,rating);}
 get pool(){return this.db.collection<any>('sms_activation_accounts');}
 get jobs(){return this.db.collection<any>('sms_activation_jobs');}
 get challenges(){return this.db.collection<any>('sms_activation_challenges');}
 async init(){
  await this.challenges.createIndex({expiresAt:1},{expireAfterSeconds:0});
  await this.db.collection('sms_activation_names').createIndex({name:1},{unique:true});
  await this.db.collection('sms_activation_writers').createIndex({expiresAt:1},{expireAfterSeconds:0});
  await this.db.collection('sms_activation_control').updateOne({_id:'global' as any},{$setOnInsert:{enabled:false,revision:0}},{upsert:true});
 }
 async enabled(){return !!(await this.db.collection('sms_activation_control').findOne({_id:'global' as any}))?.enabled;}
 private async phoneAccount(phone:string){const relation=await this.db.collection('oauth').findOne({platform:'phone',id:phone});const users=await this.db.collection<any>('user').find({phone,phoneVerified:true},{projection:{_id:1}}).limit(3).toArray();if(users.length>1||users.some(u=>u._id!==relation?.uid))throw new SmsError(409,'主站手机号记录不一致，请联系管理员核对');if(relation&&!await this.db.collection('user').findOne({_id:relation.uid as any}))throw new SmsError(409,'主站手机绑定账号不存在，请联系管理员核对');return relation;}
 async busy(){return this.jobs.findOne({state:{$in:['prepared','moving','finishing']}});}
 async blocked(uid:number){return !!await this.pool.findOne({_id:uid,status:{$in:['preparing','pending','retired']}})||!!await this.jobs.findOne({state:{$in:['awaiting-password','prepared','moving','finishing']},$or:[{from:uid},{to:uid}]});}
 async assertUsable(uid:number){if(uid>0&&await this.blocked(uid))throw new SmsError(403,'此账号待激活、正在接管或已停用，请使用账号激活入口');}
 async protected(uid:number){const u=await this.db.collection<any>('user').findOne({_id:uid});if(!u)throw new SmsError(409,'关联账号不存在');
  const policy=await this.students.policy(),auth=await this.db.collection('sms_authorization').findOne({_id:'global' as any});
  if(uid<=1||policy.admins.includes(uid)||(u.priv&~this.host.defaultPrivileges)!==0||policy.grants.some(g=>g.uid===uid)||await this.db.collection('sms_teachers').findOne({hydroUid:uid})||await this.db.collection('sms_classes').findOne({teacherUids:uid})||await this.db.collection('domain').findOne({owner:uid})||(auth?.bindings??[]).some((b:any)=>b.uid===uid&&b.templateId!=='none')||(auth?.grants??[]).some((g:any)=>g.uid===uid))throw new SmsError(409,'此账号有教师或管理身份，请联系教务处理');return u;
 }
 async usernameAvailable(value:unknown,uid:number,ownJob?:string){const name=activationUsername(value,this.host);const u=await this.db.collection<any>('user').findOne({unameLower:name.toLowerCase(),_id:{$ne:uid}});
  const job=ownJob?await this.jobs.findOne({_id:ownJob}):null;
  const reserved=await this.db.collection('sms_activation_names').findOne({name:name.toLowerCase()});
  return {name,available:(!u||!!job&&u._id===job.from)&&( !reserved||reserved.job===ownJob)};
 }
 async nameGuard(name:string,uid?:number){if(/^retired_/i.test(name)){const u=uid?await this.pool.findOne({_id:uid,status:{$in:['pending','retired']}}):null;if(!u)throw new SmsError(409,'此用户名前缀由系统保留');}
  const r=await this.db.collection('sms_activation_names').findOne({name:name.trim().toLowerCase()});if(r&&r.uid!==uid)throw new SmsError(409,'用户名正在激活，请使用其他用户名');}
 async admin(actor:number,query:Record<string,unknown>={}){
  await this.students.requireAdmin(actor);
  const q=text(query.q??'',80,'搜索内容'),status=text(query.status??'',16,'激活状态');
  if(status&&!['pending','preparing','active','retired'].includes(status))throw new SmsError(400,'激活状态无效');
  const page=positiveInt(Number(query.page??1),'页码'),jobPage=positiveInt(Number(query.jobPage??1),'任务页码');
  const pageSize=20,jobPageSize=5;
  const profileFields=[
   {$lookup:{from:'sms_students',localField:'_id',foreignField:'hydroUid',pipeline:[{$project:{_id:0,'basic.name':1}}],as:'profile'}},
   {$lookup:{from:'user',localField:'_id',foreignField:'_id',pipeline:[{$project:{_id:0,uname:1}}],as:'user'}},
   {$project:{_id:0,uid:'$_id',status:1,targetUid:{$ifNull:['$targetUid',null]},
    username:{$ifNull:[{$first:'$user.uname'},'']},studentName:{$ifNull:[{$first:'$profile.basic.name'},'$studentName','']}}},
  ];
  const match=new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'i');
  const jobs={state:{$ne:'complete'}};
  const [[result],jobTotal,enabled,ready]=await Promise.all([
   this.pool.aggregate([
    {$match:status?{status}:{}},{$sort:{_id:1}},
    ...(q?[...profileFields,{$match:{$or:[{studentName:match},{username:match},...(/^\d+$/.test(q)?[{uid:Number(q)},{targetUid:Number(q)}]:[])]}}]:[]),
    {$facet:{count:[{$count:'total'}],rows:[{$skip:(page-1)*pageSize},{$limit:pageSize},...(q?[]:profileFields)]}},
   ]).toArray(),this.jobs.countDocuments(jobs),this.enabled(),this.phone.ready(),
  ]);
  const pendingJobs=await this.jobs.find(jobs,{projection:{_id:1,from:1,to:1,state:1,error:1,passwordReady:1}})
   .sort({_id:1}).skip((jobPage-1)*jobPageSize).limit(jobPageSize).toArray();
  return {enabled,ready,rows:result.rows,total:result.count[0]?.total??0,page,pageSize,jobs:pendingJobs,jobTotal,jobPage,jobPageSize};
 }
 async configure(actor:number,value:unknown){await this.students.requireAdmin(actor);const b=object(value);if(typeof b.enabled!=='boolean'||Object.keys(b).some(k=>k!=='enabled'))throw new SmsError(400,'激活配置无效');if(b.enabled&&!await this.phone.ready())throw new SmsError(503,'手机认证接口尚未就绪，暂不能接管注册入口');
  await this.db.collection('sms_activation_control').updateOne({_id:'global' as any},{$set:{enabled:b.enabled,updatedAt:new Date(),updatedBy:actor},$inc:{revision:1}});await this.students.audit(actor,'activation.configure','global',['enabled']);return {enabled:b.enabled};}
 async poolPreview(actor:number,rows:unknown){await this.students.requireAdmin(actor);if(!Array.isArray(rows)||!rows.length||rows.length>1000)throw new SmsError(400,'每次导入 1–1000 条激活名单');
  const seenUid=new Set<number>(),result=[];
  for(let n=0;n<rows.length;n++){try{const b=object(rows[n]),uid=positiveInt(Number(b.uid));if(seenUid.has(uid))throw new SmsError(409,'名单内 UID 重复');seenUid.add(uid);
   const u=await this.protected(uid),s=await this.students.students.findOne({hydroUid:uid});if(!s)throw new SmsError(409,'账号尚未绑定学生档案');if(b.name&&text(b.name,80,'姓名')!==s.basic.name)throw new SmsError(409,'姓名与学生档案不一致');
   const prior=await this.pool.findOne({_id:uid});if(prior&&prior.status!=='pending')throw new SmsError(409,'此账号已经进入接管流程或已经退役');
   result.push({row:n+2,uid,name:s.basic.name,studentId:s._id,username:u.uname,fingerprint:identityFingerprint([u._id,u.uname,u.priv,s._id,s.version,prior?.status??null]),error:''});
  }catch(e){if(!(e instanceof SmsError))throw e;result.push({row:n+2,error:e.message});}}
  return result;
 }
 async enroll(actor:number,value:unknown){await this.students.requireAdmin(actor);const b=object(value);if(b.confirmDisable!==true)throw new SmsError(400,'请确认名单中的账号将立即停用，等待学生激活');const rows=await this.poolPreview(actor,b.rows);if(rows.some(r=>r.error))throw new SmsError(409,'请先处理名单中的错误');
  return studentLock(this.db,async verify=>{await requireNoStudentBatch(this.db);if(await this.busy())throw new SmsError(409,'有接管正在进行');
   for(const r of rows){await verify();const fresh=(await this.poolPreview(actor,[{uid:r.uid,name:r.name}]))[0];if(fresh.error||fresh.fingerprint!==r.fingerprint)throw new SmsError(409,'名单已变化，请重新预览');
    await this.pool.updateOne({_id:r.uid},{$setOnInsert:{originalUsername:r.username,createdAt:new Date(),createdBy:actor},$set:{studentName:r.name,studentId:r.studentId,status:'preparing'}},{upsert:true});
    await this.finishEnrollment(r.uid!);
   }await this.students.audit(actor,'activation.enroll','pool',['uid','student']);return {count:rows.length};
  });
 }
 async finishEnrollment(uid:number){const r=await this.pool.findOne({_id:uid,status:'preparing'});if(!r)return;const u=await this.db.collection<any>('user').findOne({_id:uid});if(!u)throw new SmsError(409,'待激活账号不存在');await this.host.privileges(uid,u.priv&~this.host.profilePrivilege);await this.host.password(uid,randomBytes(32).toString('base64url'));await this.host.revoke(uid);await this.pool.updateOne({_id:uid,status:'preparing'},{$set:{status:'pending'}});}
 async lookup(session:string,value:unknown){
  if(!await this.enabled())throw new SmsError(404,'账号激活尚未开放');
  const name=text(value,80,'学生姓名').normalize('NFKC').trim();if(!name)throw new SmsError(400,'请输入学生姓名');
  const pools=await this.pool.find({status:{$in:['pending','active','retired']}},{projection:{status:1,targetUid:1,studentId:1}}).toArray();
  const pending=new Set(pools.filter(p=>p.status==='pending').map(p=>p._id));
  // A phone takeover retires the pool UID. Only the current student binding can supply a login name.
  const activated=new Map(pools.filter(p=>p.status!=='pending').map(p=>[p.status==='retired'?p.targetUid:p._id,p.studentId]));
  const unfinished=await this.jobs.find({state:{$ne:'complete'},from:{$in:[...pending]}},{projection:{from:1,studentId:1}}).toArray();
  const profiles=await this.students.students.find({$or:[{hydroUid:{$in:[...pending,...activated.keys()].filter(Number.isSafeInteger)}},{_id:{$in:unfinished.map(j=>j.studentId)}}]},{projection:{basic:1,hydroUid:1,version:1}}).toArray();
  const matches=profiles.filter(s=>s.basic.name.normalize('NFKC').trim()===name);
  if(matches.length>10)throw new SmsError(409,'同名学生较多，请联系教务确认档案');
  const candidates=[],activeUsernames:string[]=[];
  for(const student of matches){
   const job=unfinished.find(j=>j.studentId===student._id),uid=job?.from??student.hydroUid;
   if(!pending.has(uid)){
    if(!activated.has(uid)||activated.get(uid)&&activated.get(uid)!==student._id||await this.blocked(uid))continue;
    const user=await this.db.collection<any>('user').findOne({_id:uid},{projection:{uname:1,priv:1}});
    if(user?.uname&&(user.priv&this.host.profilePrivilege))activeUsernames.push(user.uname);
    continue;
   }
   const id=randomUUID(),memberships=await this.db.collection('domain.user').find({uid,join:true}).toArray();
   const domains=await this.db.collection<any>('domain').find({_id:{$in:memberships.map(m=>m.domainId).filter(d=>d!=='system')}}).toArray();
   await this.challenges.insertOne({_id:id,session:sha(session),from:uid,selectedStudentId:student._id,selectedStudentVersion:student.version,state:'selected',expiresAt:new Date(Date.now()+900000)});
   candidates.push({selection:id,name:student.basic.name,grade:student.basic.grade??'',school:student.basic.school??'',basic:basicView(student.basic),classes:domains.map(d=>d.name||d._id)});
  }
  return {candidates,activeUsernames};
 }
 async send(session:string,value:unknown,selection:unknown){
  if(!await this.enabled())throw new SmsError(404,'账号激活尚未开放');if(!await this.phone.ready())throw new SmsError(503,'手机认证服务暂不可用');
  if(typeof selection!=='string'||!selection.trim())throw new SmsError(400,'请先按姓名选择学生档案，再获取短信验证码');
  const selected=await this.challenge(session,selection,['selected']),phone=activationPhone(value),id=randomUUID();
  if(!await this.pool.findOne({_id:selected.from,status:'pending'}))throw new SmsError(409,'学生档案已被激活，请重新选择');
  await this.challenges.insertOne({_id:id,session:sha(session),phone,from:selected.from,selectedStudentId:selected.selectedStudentId,selectedStudentVersion:selected.selectedStudentVersion,state:'sending',attempts:0,expiresAt:new Date(Date.now()+900000)});
  try{await this.phone.send(phone,id);await this.challenges.updateOne({_id:id,state:'sending'},{$set:{state:'sent'}});}catch(e){await this.challenges.deleteOne({_id:id});throw e;}return {id};
 }
 private async challenge(session:string,id:unknown,states:string[]){const r=await this.challenges.findOne({_id:text(id,40,'激活验证'),session:sha(session),expiresAt:{$gt:new Date()},state:{$in:states}});if(!r)throw new SmsError(409,'激活验证已失效，请重新选择档案并验证');return r;}
 async verify(session:string,id:unknown,value:unknown){const c=await this.challenge(session,id,['sent']),code=text(value,8,'验证码');if(!/^\d{4,8}$/.test(code))throw new SmsError(400,'请输入短信验证码');
  const taken=await this.challenges.findOneAndUpdate({_id:c._id,state:'sent',attempts:{$lt:5}},{$inc:{attempts:1},$set:{state:'verifying'}},{returnDocument:'after'});if(!taken)throw new SmsError(409,'验证正在进行或尝试过多，请重新获取验证码');
  let valid=false;try{valid=await this.phone.verify(c.phone,c._id,code);}catch(e){await this.challenges.updateOne({_id:c._id,state:'verifying'},{$set:{state:'sent'}});throw e;}
  if(!valid){await this.challenges.updateOne({_id:c._id,state:'verifying'},{$set:{state:'sent'}});throw new SmsError(400,'验证码不正确或已过期');}
  await this.challenges.updateOne({_id:c._id,state:'verifying'},{$set:{state:'verified',expiresAt:new Date(Date.now()+900000)}});return this.preview(session,c._id);
 }
 async preview(session:string,id:unknown){const c=await this.challenge(session,id,['verified','running','complete']);if(!c.selectedStudentId&&!c.resumeJob&&!await this.jobs.findOne({_id:c._id}))throw new SmsError(409,'请重新按姓名选择学生档案');if(c.state==='complete')return {state:'complete',username:c.username};
  const own=await this.jobs.findOne({_id:c.resumeJob??c._id});if(own?.state==='complete'){await this.challenges.updateOne({_id:c._id},{$set:{state:'complete',username:own.username}});return {state:'complete',username:own.username};}
  if(c.state==='running')return {state:'running',id:c._id};
  const unfinished=await this.jobs.findOne({from:c.from,state:{$ne:'complete'}});
  if(unfinished&&unfinished.phone!==c.phone)throw new SmsError(409,'此学生已有未完成的接管，请使用原验证手机号继续');
  if(unfinished){
   await this.challenges.updateOne({_id:c._id},{$set:{resumeJob:unfinished._id}});
   if(unfinished.passwordReady){void this.resume(unfinished._id).catch(()=>{});return {state:'running',id:c._id};}
   const student=await this.students.students.findOne({_id:unfinished.studentId});
   return {state:'confirm',id:c._id,name:student?.basic.name??'',username:unfinished.username,existing:unfinished.from!==unfinished.to,passwordRequired:true,resuming:true,classes:[]};
  }
  const source=await this.pool.findOne({_id:c.from,status:'pending'}),relation=await this.phoneAccount(c.phone);
  const to=relation?.uid as number|undefined;if(to){const existing=await this.protected(to);if(!(existing.priv&this.host.profilePrivilege)&&source?._id!==to)throw new SmsError(409,'手机号绑定的账号已停用，请联系管理员');}
  if(!source)throw new SmsError(409,'选中的学生已被激活或名单已变化，请重新选择');
  const student=await this.students.students.findOne({_id:c.selectedStudentId,hydroUid:source._id,version:c.selectedStudentVersion});if(!student)throw new SmsError(409,'学生档案已变化，请重新选择');
  const target=to??source._id,other=await this.students.students.findOne({hydroUid:target});if(other&&other._id!==student._id)throw new SmsError(409,'现有账号已绑定另一名学生，请联系教务');if(target!==source._id&&await this.blocked(target))throw new SmsError(409,'现有账号状态异常，请联系教务');
  const memberships=await this.db.collection('domain.user').find({uid:source._id,join:true}).toArray(),domains=await this.db.collection<any>('domain').find({_id:{$in:memberships.map(m=>m.domainId)}}).toArray();
  const user=await this.db.collection<any>('user').findOne({_id:target}),username=to?user?.uname:defaultActivationUsername(student.basic.name);
  await this.challenges.updateOne({_id:c._id,state:'verified'},{$set:{from:source._id,to:target,studentId:student._id,studentVersion:student.version}});
  return {state:'confirm',id:c._id,name:student.basic.name,username,currentUsername:user?.uname,existing:!!to&&target!==source._id,passwordRequired:!to||target===source._id,classes:domains.filter(d=>d._id!=='system').map(d=>d.name||d._id)};
 }
 async checkName(session:string,id:unknown,value:unknown){const c=await this.challenge(session,id,['verified']);const name=activationUsername(value,this.host);const u=await this.db.collection<any>('user').findOne({unameLower:name.toLowerCase()});const reserved=await this.db.collection('sms_activation_names').findOne({name:name.toLowerCase()});
  if(c.resumeJob){const j=await this.jobs.findOne({_id:c.resumeJob,phone:c.phone});return {name,available:!!j&&j.username===name};}
  return {name,available:!!c.from&&(!u||[c.from,c.to].includes(u._id))&&!reserved};}
 async confirm(session:string,value:unknown){const b=object(value);if(Object.keys(b).some(k=>!['id','username','password','verifyPassword','acknowledge'].includes(k)))throw new SmsError(400,'激活参数无效');const c=await this.challenge(session,b.id,['verified','running','complete']);if(!c.selectedStudentId&&!c.resumeJob&&!await this.jobs.findOne({_id:c._id}))throw new SmsError(409,'请重新按姓名选择学生档案');if(c.state==='complete')return {state:'complete',username:c.username};if(c.state==='running'){await this.resume(c.resumeJob??c._id);return this.preview(session,c._id);}
  const pending=await this.jobs.findOne({_id:c.resumeJob??c._id,phone:c.phone,state:{$ne:'complete'}});if(pending){
   if(b.acknowledge!==true||b.username!==pending.username)throw new SmsError(409,'请确认原接管任务中的学生和用户名');
   if(!pending.passwordReady){const p=password(b.password);if(p!==b.verifyPassword)throw new SmsError(400,'两次密码输入不一致');await studentLock(this.db,async verify=>{
    const other=await this.busy();if(other&&other._id!==pending._id)throw new SmsError(409,'其他账号正在接管，请稍后重试');
    await this.protected(pending.from);const currentTarget=await this.protected(pending.to);if(currentTarget.priv!==pending.targetPriv)throw new SmsError(409,'接管账号权限已变化，请联系管理员');
    const relation=await this.phoneAccount(c.phone);if((relation?.uid??pending.from)!==pending.to)throw new SmsError(409,'手机号绑定已变化，请联系教务');
    if(!await this.pool.findOne({_id:pending.from,status:'pending'}))throw new SmsError(409,'激活名单已变化，请联系教务');
    if(!await this.students.students.findOne({_id:pending.studentId,hydroUid:pending.from})||await this.students.students.findOne({hydroUid:pending.to,_id:{$ne:pending.studentId}}))throw new SmsError(409,'学生绑定已变化，请联系教务');
    await this.db.collection('sms_activation_fence').updateOne({_id:'global' as any,job:pending._id},{$setOnInsert:{job:pending._id,from:pending.from,to:pending.to,at:new Date()}},{upsert:true});
    try{
     const deadline=Date.now()+15000;while(await this.db.collection('sms_activation_writers').findOne({expiresAt:{$gt:new Date()}})){if(Date.now()>deadline)throw new SmsError(409,'其他操作仍在执行，请稍后重试');await new Promise(r=>setTimeout(r,50));await verify();}
     if(await this.db.collection('offline_judge_jobs').findOne({state:{$in:['confirming','queued','running','judging','attention','interrupted']}}))throw new SmsError(409,'请完成离线评测后再继续激活');
     const ops=await this.migration.plan(pending.from,pending.to);await this.db.collection('sms_activation_operations').deleteMany({job:pending._id});await this.migration.store(pending._id,ops);
     await this.host.password(pending.to,p);await this.host.revoke(pending.to);await this.jobs.updateOne({_id:pending._id},{$set:{passwordReady:true,state:'prepared'}});await this.challenges.updateOne({_id:c._id},{$set:{state:'running',resumeJob:pending._id}});
    }catch(e){await this.db.collection('sms_activation_fence').deleteOne({job:pending._id});throw e;}
   });}
   await this.resume(pending._id);return this.preview(session,c._id);
  }
  if(b.acknowledge!==true)throw new SmsError(400,'请确认学生身份与班级信息');const fresh=await this.challenge(session,c._id,['verified']);if(!fresh.from||!fresh.to)throw new SmsError(409,'未找到可激活学生');
  const username=activationUsername(b.username,this.host),required=fresh.from===fresh.to;let newPassword:string|undefined;
  if(required||b.password){newPassword=password(b.password);if(newPassword!==b.verifyPassword)throw new SmsError(400,'两次密码输入不一致');}
  return studentLock(this.db,async verify=>{
   await requireNoStudentBatch(this.db);if(await this.busy())throw new SmsError(409,'账号接管正在处理，请稍后重试');
   const from=await this.protected(fresh.from),to=await this.protected(fresh.to),pool=await this.pool.findOne({_id:fresh.from,status:'pending'});
   if(fresh.from!==fresh.to&&!(to.priv&this.host.profilePrivilege))throw new SmsError(409,'接管账号已停用，请联系管理员');
   if(!pool||await this.students.students.findOne({hydroUid:fresh.to,_id:{$ne:fresh.studentId}}))throw new SmsError(409,'绑定关系已变化，请重新验证');
   const profile=await this.students.students.findOne({_id:fresh.studentId,hydroUid:fresh.from,version:fresh.studentVersion});if(!profile)throw new SmsError(409,'学生资料已变化，请重新验证');
   const relation=await this.phoneAccount(fresh.phone);if((relation?.uid??fresh.from)!==fresh.to)throw new SmsError(409,'手机绑定已变化，请重新验证');
   if(await this.db.collection('oauth').findOne({platform:'phone',uid:fresh.to,id:{$ne:fresh.phone}}))throw new SmsError(409,'接收账号已经绑定其他手机号，请联系教务核对');
   if(await this.db.collection('offline_judge_jobs').findOne({state:{$in:['confirming','queued','running','judging','attention','interrupted']}})||await this.db.collection('sms_rating_reviews').findOne({state:'confirming'})||await this.db.collection('sms_exam_deletions').findOne({state:{$ne:'complete'}}))throw new SmsError(409,'请先完成正在进行的比赛评测或核验，再激活账号');
   if(!(await this.checkName(session,c._id,username)).available)throw new SmsError(409,'用户名已被使用，请修改');
   // Claim the global migration fence before reading foreign keys. Native and
   // plugin writers must drain before a durable migration plan is published.
   try{await this.db.collection('sms_activation_fence').insertOne({_id:'global' as any,job:c._id,from:fresh.from,to:fresh.to,at:new Date()});}catch(e){if((e as any).code===11000)throw new SmsError(409,'其他账号接管尚未完成');throw e;}
   let published=false,identityStarted=false;
   try{
    // Requests that passed the old fence must finish before snapshots are taken.
    const deadline=Date.now()+15000;while(await this.db.collection('sms_activation_writers').findOne({expiresAt:{$gt:new Date()}})){if(Date.now()>deadline)throw new SmsError(409,'其他操作仍在执行，请稍后重试');await new Promise(r=>setTimeout(r,50));await verify();}
    if(await this.db.collection('offline_judge_jobs').findOne({state:{$in:['confirming','queued','running','judging','attention','interrupted']}}))throw new SmsError(409,'离线导入已开始，请完成评测后重试');
    await verify();const ops=await this.migration.plan(fresh.from,fresh.to);const nameKey=username.toLowerCase();
    await this.db.collection('sms_activation_names').insertOne({name:nameKey,uid:fresh.to,job:c._id});
    await this.migration.store(c._id,ops);
    await this.jobs.insertOne({_id:c._id,from:fresh.from,to:fresh.to,studentId:fresh.studentId,phone:fresh.phone,username,originalUsername:from.uname,targetOriginalUsername:to.uname,targetPriv:to.priv,passwordReady:!newPassword,state:'prepared',at:new Date()});published=true;
    // Claim an available username through Hydro's unique index before moving
    // student data. The pool's current name remains occupied until retirement.
    if(username.toLowerCase()!==from.unameLower||fresh.from===fresh.to)await this.host.rename(fresh.to,username);
    // Password is written through Hydro; neither challenge nor job stores it.
    if(newPassword){await this.host.password(fresh.to,newPassword);await this.host.revoke(fresh.to);}
    await this.jobs.updateOne({_id:c._id},{$set:{passwordReady:true}});
    await this.challenges.updateOne({_id:c._id,state:'verified'},{$set:{state:'running'}});
    identityStarted=true;await this.finish(c._id,verify);return this.preview(session,c._id);
   }catch(e){if(published&&!identityStarted&&(e as any).code===11000){await this.jobs.deleteOne({_id:c._id,state:'prepared'});await this.db.collection('sms_activation_operations').deleteMany({job:c._id});published=false;}
    if(published&&!identityStarted&&!(await this.jobs.findOne({_id:c._id}))?.passwordReady){await this.jobs.updateOne({_id:c._id},{$set:{state:'awaiting-password',error:'等待学生重新验证手机号并设置密码'}});await this.db.collection('sms_activation_fence').deleteOne({job:c._id});}
    if(!published){await this.db.collection('sms_activation_fence').deleteOne({job:c._id});await this.db.collection('sms_activation_names').deleteMany({job:c._id});}if((e as any).code===11000)throw new SmsError(409,'用户名或绑定关系已被占用，请修改后重试');throw e;}
  });
 }
 async resume(id:string){return studentLock(this.db,verify=>this.finish(id,verify));}
 private async finish(id:string,verify:()=>Promise<void>){let j=await this.jobs.findOne({_id:id});if(!j||j.state==='complete')return;if(!j.passwordReady)throw new SmsError(409,'密码设置尚未完成，请重新验证手机号并设置密码');
  try{await verify();const current=await this.protected(j.to);if(![j.targetPriv,j.targetPriv|this.host.profilePrivilege].includes(current.priv)||![j.username,j.targetOriginalUsername].includes(current.uname))throw new SmsError(409,'接管账号被其他操作修改，请联系管理员');await this.host.revoke(j.from);if(j.to!==j.from)await this.host.revoke(j.to);
   await this.jobs.updateOne({_id:id},{$set:{state:'moving'},$unset:{error:''}});
   await this.migration.apply(id,verify);await this.migration.ratingTransfer(j.to,j.from,j.to);
   const owner=await this.students.students.findOne({_id:j.studentId});if(!owner||![j.from,j.to].includes(owner.hydroUid))throw new SmsError(409,'学生绑定出现冲突');
   if(owner.hydroUid!==j.to)await this.students.students.updateOne({_id:j.studentId,hydroUid:j.from},{$set:{hydroUid:j.to,updatedAt:new Date(),updatedBy:j.to},$inc:{version:1}});
   await this.jobs.updateOne({_id:id},{$set:{state:'finishing'}});await verify();
   if(j.from!==j.to){
    let retired=j.retiredUsername;if(!retired){let suffix=0;do{retired=`retired_${j.from}${suffix?'_'+suffix:''}`;suffix++;}while(await this.db.collection('user').findOne({unameLower:retired.toLowerCase(),_id:{$ne:j.from}}));await this.jobs.updateOne({_id:id},{$set:{retiredUsername:retired}});}
    await this.host.privileges(j.from,0);await this.host.rename(j.from,retired);
    await this.pool.updateOne({_id:j.from},{$set:{status:'retired',targetUid:j.to,retiredUsername:retired,retiredAt:new Date()}});
    await this.db.collection('oauth').deleteMany({uid:j.from});await this.db.collection('user').updateOne({_id:j.from},{$unset:{phone:'',phoneVerified:'',authn:'',authenticators:'',tfa:''}});
   }
   await this.host.rename(j.to,j.username);
   const claim=await this.db.collection('oauth').findOne({platform:'phone',id:j.phone});if(claim&&claim.uid!==j.to)throw new SmsError(409,'手机号绑定出现冲突');
   if(!claim)await this.db.collection('oauth').insertOne({platform:'phone',id:j.phone,uid:j.to});
   await this.db.collection('user').updateOne({_id:j.to},{$set:{phone:j.phone,phoneVerified:true}});
   await this.host.privileges(j.to,j.targetPriv|this.host.profilePrivilege);await this.host.revoke(j.to);
   if(j.from===j.to)await this.pool.updateOne({_id:j.from},{$set:{status:'active',activatedAt:new Date()}});
   await this.students.audit(j.to,'activation.complete',id,['student','memberships','attendance','records','rating','username']);
   await this.jobs.updateOne({_id:id},{$set:{state:'complete',completedAt:new Date()},$unset:{error:''}});
   await this.challenges.updateOne({_id:id},{$set:{state:'complete',username:j.username}});
   await this.db.collection('sms_activation_operations').updateMany({job:id},{$unset:{before:'',after:''},$set:{done:true,completedAt:new Date()}});
   await this.db.collection('sms_activation_names').deleteMany({job:id});await this.db.collection('sms_activation_fence').deleteOne({job:id});
  }catch(e){await this.jobs.updateOne({_id:id},{$set:{error:e instanceof SmsError?e.message:'接管处理中断，请由管理员续办',updatedAt:new Date()}});throw e;}
 }
 async recover(){
  // A crash before the approved job exists leaves no business writes. Clear
  // only an abandoned preparation fence while holding the student lock.
  const fence=await this.db.collection('sms_activation_fence').findOne({_id:'global' as any});
  if(fence&&(await this.jobs.findOne({_id:fence.job}))?.state==='complete'){await this.db.collection('sms_activation_operations').updateMany({job:fence.job},{$unset:{before:'',after:''},$set:{done:true,completedAt:new Date()}});await this.db.collection('sms_activation_names').deleteMany({job:fence.job});await this.db.collection('sms_activation_fence').deleteOne({job:fence.job});}
  if(fence){const waiting=await this.jobs.findOne({_id:fence.job,state:'prepared',passwordReady:false});if(waiting)try{await studentLock(this.db,async()=>{const current=await this.jobs.findOne({_id:waiting._id,state:'prepared',passwordReady:false});if(current){await this.jobs.updateOne({_id:waiting._id},{$set:{state:'awaiting-password',error:'等待学生重新验证手机号并设置密码'}});await this.db.collection('sms_activation_fence').deleteOne({job:waiting._id});}});}catch(e){if(!(e instanceof SmsError))throw e;}}
  if(fence&&!await this.jobs.findOne({_id:fence.job})&&+new Date(fence.at)<Date.now()-180000)try{await studentLock(this.db,async()=>{if(!await this.jobs.findOne({_id:fence.job})){await this.db.collection('sms_activation_operations').deleteMany({job:fence.job});await this.db.collection('sms_activation_names').deleteMany({job:fence.job});await this.db.collection('sms_activation_fence').deleteOne({_id:fence._id,job:fence.job});}});}catch(e){if(!(e instanceof SmsError))throw e;}
  for await(const p of this.pool.find({status:'preparing'}).limit(20))await this.finishEnrollment(p._id);
  for await(const j of this.jobs.find({state:{$ne:'complete'},passwordReady:true}).limit(5))try{await this.resume(j._id);}catch(e){if(!(e instanceof SmsError))console.error('[sms-activation] recovery needs administrator');}
 }
}
