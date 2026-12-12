/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
import { examHidden, visibilitySettings } from './exam-visibility';
import { captureNative, resultFingerprint } from './exam-native';
import { ObjectId } from 'mongodb';
import { Context, ContestModel, DiscussionModel, DomainModel, UserModel, RecordModel, PERM, PRIV, ForbiddenError } from 'hydrooj';
import { SmsValidationError } from './error-pages';
import { installOfflineJudge } from './offline-judge/install';
import { ExamService } from './exams';
import { SmsError } from './types';
import { text } from './validation';
import { installCorrectionRecords } from './correction-records';
import { installDefaultAttendanceScoreboards, publicContest } from './exam-default-attendance';
export function examHost(){return {async contest(actor:number,domain:string,id:string,manager=false){
 if(!actor||!/^[a-f\d]{24}$/i.test(id))return null;const u=await UserModel.getById(domain,actor);if(!u?.hasPriv(PRIV.PRIV_USER_PROFILE)||!u.hasPerm(PERM.PERM_VIEW_CONTEST))return null;
 let c;try{c=await ContestModel.get(domain,new ObjectId(id));}catch(err){if((err as Error).name==='ContestNotFoundError')return null;throw err;}if(!c||c.domainId!==domain||ContestModel.RULES[c.rule]?.hidden)return null;
 if(!manager&&c.assign?.length){const groups=await UserModel.listGroup(domain,actor);if(!groups.some((g:any)=>c.assign.includes(g.name)))return null;}
 return c;
},async standings(c:any){
 const rule=ContestModel.RULES[c.rule];if(!rule||!['oi','ioi','strictioi','acm'].includes(c.rule))throw new SmsError(400,'此赛制暂不支持榜单图片');
 const cursor=ContestModel.getMultiStatus(c.domainId,{docId:c.docId,journal:{$exists:true,$ne:[]},unrank:{$ne:true},uid:{$gt:0}}).sort(rule.statusSort);
 return (await rule.ranked(c,cursor)).map(([rank,s]:[number,any])=>({uid:s.uid,rank:Number(rank),score:Number(c.rule==='acm'?s.accept??0:s.score??0),scores:c.pids.map((pid:number)=>{const d=s.detail?.[pid];return !d?null:c.rule==='acm'?(d.status===1?1:0):Math.round(Number(d.score??0)*(c.score?.[pid]??100))/100;})}));
},async attend(domainId:string,contestId:string,uid:number){
 const tid=new ObjectId(contestId);
 if((await ContestModel.getStatus(domainId,tid,uid))?.attend||ContestModel.getTeamVid&&await ContestModel.getTeamVid(domainId,tid,uid))return;
 const user=await UserModel.getById(domainId,uid);
 if(!user?.hasPriv(PRIV.PRIV_USER_PROFILE)||!user.hasPerm(PERM.PERM_VIEW_CONTEST)||!user.hasPerm(PERM.PERM_ATTEND_CONTEST))return;
 try{await ContestModel.attend(domainId,tid,uid,{smsDefaultAttend:true});}
 catch(error){if(!(await ContestModel.getStatus(domainId,tid,uid))?.attend)throw error;}
},async remove(domainId:string,contestId:string){const tid=new ObjectId(contestId);for(const d of await DiscussionModel.getMulti(domainId,{parentType:30,parentId:tid}).project({_id:1}).toArray())await DiscussionModel.del(domainId,d._id);await ContestModel.del(domainId,tid);}};}
export async function installExams(ctx:Context,exams:ExamService){
 ctx.effect(()=>installDefaultAttendanceScoreboards(ContestModel.RULES,async(domain,id)=>!!(await exams.exams.findOne({_id:exams.key(domain,id)},{projection:{defaultAttendance:1}}))?.defaultAttendance));
 let syncingDefaults=false;
 const syncDefaults=async()=>{if(syncingDefaults)return;syncingDefaults=true;try{await exams.defaultAttendance.sync();}catch(error){console.error('[sms-exam-default-attendance]',error);}finally{syncingDefaults=false;}};
 ctx.on('app/started',syncDefaults);
 ctx.effect(()=>{const timer=setInterval(()=>void syncDefaults(),15000);timer.unref();return()=>clearInterval(timer);});
 // Guard native routes before their own prepare methods, including contests
 // not linked to SMS yet. Native ownership or broad domain roles never bypass
 // independent module scopes. Permission adaptation is request-local only.
 const scopeNative=async(h:any,action?:'create'|'update')=>{
  const actor=h.user?._id??0,domain=h.domain._id;
  // Hydro merges body/query into args before routing. Bind both the operation
  // and its native permission lookup to the actual domain/contest in the URL.
  h.args.domainId=domain;if(h.context.params?.tid)h.args.tid=h.context.params.tid;
  const raw=String(h.args?.tid??''),id=/^[a-f\d]{24}$/i.test(raw)?raw:undefined;
  if(id){const c=await ContestModel.get(domain,new ObjectId(id));if(c&&ContestModel.RULES[c.rule]?.hidden)return;}
  try{if(action)await exams.requireNative(actor,domain,id,`exams.${action}`);}catch(err){if(err instanceof SmsError)throw new ForbiddenError();throw err;}
  const canCreate=await exams.nativeAllowed(actor,domain,undefined,'exams.create');
  const canEdit=id?await exams.nativeAllowed(actor,domain,id,'exams.update'):false;
  // Use the current session ceiling, not a scope retained in Hydro's user cache.
  const fresh=await UserModel.getById(domain,actor);if(!fresh)throw new ForbiddenError();
  const base=await fresh.private();let sessionScope:bigint;
  try{sessionScope=BigInt(h.session?.scope??base.scope);}catch{throw new ForbiddenError();}
  const inScope=(p:bigint)=>(sessionScope&p)===p;
  if(action&&!(action==='create'?inScope(PERM.PERM_CREATE_CONTEST):inScope(PERM.PERM_EDIT_CONTEST)||inScope(PERM.PERM_EDIT_CONTEST_SELF)))throw new ForbiddenError();
  const inspect=(id?canEdit:await exams.nativeAllowed(actor,domain,undefined,'exams.update'))&&(inScope(PERM.PERM_EDIT_CONTEST)||inScope(PERM.PERM_EDIT_CONTEST_SELF));
  if(id)try{await exams.assertVisible(actor,domain,id,canEdit&&(inScope(PERM.PERM_EDIT_CONTEST)||inScope(PERM.PERM_EDIT_CONTEST_SELF)));}catch(err){if(err instanceof SmsError)throw new ForbiddenError();throw err;}
  base.scope=sessionScope;
  const user=Object.assign(Object.create(Object.getPrototypeOf(base)),base),mapped=new Map([[PERM.PERM_CREATE_CONTEST,canCreate],[PERM.PERM_EDIT_CONTEST,canEdit],[PERM.PERM_EDIT_CONTEST_SELF,canEdit],[PERM.PERM_VIEW_HIDDEN_CONTEST,inspect],[PERM.PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD,inspect]]);
  const mappedMask=[...mapped.keys()].reduce((mask,p)=>mask|p,0n),nativePerm=BigInt(base.perm);
  user.perm=(nativePerm&~mappedMask)|[...mapped].reduce((mask,[bit,allowed])=>allowed?mask|bit:mask,0n);
  user.hasPerm=(...perms:bigint[])=>perms.some(p=>inScope(p)&&[...mapped].every(([bit,allowed])=>!(p&bit)||allowed)&&(nativePerm&(p&~mappedMask))===(p&~mappedMask));
  user.own=(doc:any,arg:any=false)=>doc?.docType===30&&doc.domainId===domain?canEdit&&(inScope(PERM.PERM_EDIT_CONTEST)||inScope(PERM.PERM_EDIT_CONTEST_SELF))&&base.own(doc,arg):base.own(doc,arg);
  h.user=user;
  if(id&&actor>0&&!action)await exams.defaultAttendance.sync(domain,id,actor);
 };
 ctx.on('handler/before-prepare/ContestEdit',async(h:any)=>{await scopeNative(h,h.context.params?.tid||h.args?.tid?'update':'create');});
 for(const name of ['ContestManagement','ContestUser','ContestClarification','ContestBalloon','ContestCode'])ctx.on(`handler/before-prepare/${name}`,async(h:any)=>{await scopeNative(h,'update');});
 for(const name of ['ContestList','ContestDetail','ContestProblemList','ContestScoreboard','ContestFileDownload','ContestPrint'])ctx.on(`handler/before-prepare/${name}`,async(h:any)=>{
  await scopeNative(h); // File downloads retain Hydro's participant/time checks.
 });
 // Apply the filter before native pagination/counting. Never repurpose assign
 // (native group membership) or a problem's hidden flag for contest visibility.
 const hiddenIds=async(h:any)=>exams.hiddenIds(h.user?._id??0,h.domain._id,async(id)=>{
  const session=BigInt(h.session?.scope??h.user.scope??0);
  return !!(session&PERM.PERM_EDIT_CONTEST||session&PERM.PERM_EDIT_CONTEST_SELF)&&await exams.nativeAllowed(h.user?._id??0,h.domain._id,id,'exams.update');
 });
 ctx.on('contest/list',async(filter:any,h:any)=>{
  const ids=await hiddenIds(h);if(ids.length)filter.$and=[...(filter.$and??[]),{docId:{$nin:ids}}];
  h.response.addHeader('Cache-Control','private, no-store');
 });
 // Annotate only the already-authorized native results, without changing the
 // contest title or the underlying native document/status.
 const markVisibility=async(domainId:string,docs:any[])=>{
  if(!docs?.length)return;
  const rows=await exams.exams.find({domainId,contestId:{$in:docs.map(c=>String(c.docId))}},{projection:{contestId:1,visibility:1,visibleAt:1,defaultAttendance:1}}).toArray();
  const hidden=new Set(rows.filter(e=>examHidden(e)).map(e=>e.contestId));
  for(const doc of docs){doc.smsHidden=hidden.has(String(doc.docId));doc.smsDefaultAttendance=rows.some(e=>e.contestId===String(doc.docId)&&e.defaultAttendance);if(doc.smsDefaultAttendance)doc.attend=await ctx.db.db.collection('document.status').countDocuments({domainId,docType:30,docId:doc.docId,uid:{$gt:0},unrank:{$ne:true},journal:{$exists:true,$ne:[]}});}
 };
 ctx.on('handler/after/ContestList',async(h:any)=>{
  if(h.response.template!=='contest_main.html')return;
  await markVisibility(h.domain._id,h.response.body.tdocs);
  h.response.body.page_name='contest_main'; // Retain Hydro's list styles and filter controller.
  h.response.template='sms_contest_main.html';
 });
 ctx.on('handler/before/Home',async(h:any)=>{
  if(!h.getContest)return;
  h.getContest=async(domainId:string,limit=10)=>{
   if(!h.user.hasPerm(PERM.PERM_VIEW_CONTEST))return [[],{}];
   const inspect=h.user.hasPerm(PERM.PERM_VIEW_HIDDEN_CONTEST);
   const groups=(await UserModel.listGroup(domainId,inspect?undefined:h.user._id)).map((g:any)=>g.name);
   const filter:any={rule:{$in:Object.keys(ContestModel.RULES).filter(rule=>!ContestModel.RULES[rule].hidden)},
    ...inspect?{}:{$or:[{maintainer:h.user._id},{owner:h.user._id},{assign:{$in:groups}},{assign:{$size:0}}]}};
   const ids=await hiddenIds(h);if(ids.length)filter.docId={$nin:ids};
   // Filter before limit so hidden contests do not consume homepage slots.
   const docs=await ContestModel.getMulti(domainId,filter).sort({endAt:-1,beginAt:-1,_id:-1}).limit(limit).toArray();
   await markVisibility(domainId,docs);
   return [docs,await ContestModel.getListStatus(domainId,h.user._id,docs.map((c:any)=>c.docId))];
  };
  h.response.addHeader('Cache-Control','private, no-store');
 });
 // The native problem UI and submission response consult the same hidden-score
 // permissions as record routes. Do not advertise results that those routes
 // correctly refuse, or let an inherited native owner/role bypass the policy.
 for(const name of ['ProblemDetail','ProblemSubmit','ProblemHack','ProblemFileDownload'])ctx.on(`handler/before-prepare/${name}`,async(h:any)=>{
  if(/^[a-f\d]{24}$/i.test(String(h.args?.tid??'')))await scopeNative(h);
 });
 // Homework handlers share the contest collection and do not themselves
 // verify the document rule. Never let an OI contest be mutated through those
 // alternate forms; genuine homework retains its original authorization.
 for(const name of ['HomeworkEdit','HomeworkFiles'])ctx.on(`handler/before-prepare/${name}`,async(h:any)=>{
  const id=String(h.args?.tid??'');if(!/^[a-f\d]{24}$/i.test(id))return;
  const c=await ContestModel.get(h.domain._id,new ObjectId(id));
  if(c&&!ContestModel.RULES[c.rule]?.hidden)throw new ForbiddenError();
 });
 const correctionRecord=async(actor:number,domain:string,id:string,owner:number)=>{
  try {
  await exams.requireReady();
  await exams.model(actor,domain,id,'exams.read');
  if(owner===actor&&!await exams.correction(actor,domain,id))return null;
  const claim=await ctx.db.db.collection('offline_judge_contests').findOne({_id:`${domain}:${id}` as any});
  if(claim&&claim.state!=='complete')return null;
  return exams.native(actor,{domainId:domain,contestId:id});
  } catch(error) { if(error instanceof SmsError)throw new ForbiddenError();throw error; }
 };
 installCorrectionRecords(ctx,'smsCorrection',(h,record,id)=>correctionRecord(h.user._id,h.domain._id,id,record.uid));
 // Record pages and live feeds are independent routes. Resolve their formal
 // contest before native owner/maintainer shortcuts or hidden-score checks.
 const scopeRecords=async(h:any)=>{
  const detail=['RecordDetailHandler','RecordDetailConnectionHandler'].includes(h.constructor.name);
  const rid=detail?String(h.context.params?.rid??h.args?.rid??''):'';
  if(detail&&h.context.params?.rid)h.args.rid=h.context.params.rid;
  let id=String(h.args?.tid??'');
  if(/^[a-f\d]{24}$/i.test(rid)){
   const record=await RecordModel.get(h.domain._id,new ObjectId(rid));
   if(record?.smsDeletedContest)throw new ForbiddenError();
   if(record?.contest)id=String(record.contest);else return;
  }
  if(h.args.allDomain&&!['false','off','no','0'].includes(h.args.allDomain)&&!await exams.globalRecordAccess(h.user._id))throw new ForbiddenError();
  if(!/^[a-f\d]{24}$/i.test(id)){await scopeNative(h);return;}
  if(id.startsWith('0'.repeat(23)))return;
  h.args.tid=id;await scopeNative(h);
  const e=await exams.exams.findOne({_id:exams.key(h.domain._id,id)});
  if(e)try{await exams.requireReady();await exams.require(h.user._id,e,'exams.read');await exams.native(h.user._id,e);}catch(err){if(err instanceof SmsError)throw new ForbiddenError();throw err;}
 };
 for(const name of ['RecordDetail','RecordList'])ctx.on(`handler/before-prepare/${name}`,scopeRecords);
 const recordAccess=async(h:any,record:any,current:any)=>{
  if(h.allDomain&&(!current.hasPriv(PRIV.PRIV_MANAGE_ALL_DOMAIN)||!await exams.globalRecordAccess(h.user._id)))throw new ForbiddenError();
  // Native record-list/WS projections omit correction markers; resolve their
  // source before deciding that a record is unrelated to a hidden contest.
  if(record?._id&&!record.contest&&!record.smsCorrection&&!record.offlineCorrection){const source=await RecordModel.coll.findOne({_id:record._id,domainId:record.domainId},{projection:{contest:1,smsCorrection:1,offlineCorrection:1,smsDeletedContest:1}});record={...record,...source};}
  if(record?.smsDeletedContest){const denied=new ForbiddenError();(denied as any).smsRecordFiltered=true;throw denied;}
  const id=String(record?.contest??record?.smsCorrection?.contestId??record?.offlineCorrection?.contestId??'');if(!/^[a-f\d]{24}$/i.test(id)||id.startsWith('0'.repeat(23)))return null;
  try{
   await exams.assertVisible(h.user._id,record.domainId,id);
   if(!record.contest)return null;
   if(record.domainId!==h.domain._id&&!h.allDomain)throw new ForbiddenError();
   const domain=record.domainId===h.domain._id?h.domain:await DomainModel.get(record.domainId);if(!domain)throw new ForbiddenError();
   const user=await(await UserModel.getById(domain._id,h.user._id)).private();user.scope=BigInt(h.session?.scope??h.user.scope);
   // A mixed feed may visit several contests. Never replace the subscription's
   // original filter/user with the permissions of the last delivered record.
   const local=Object.assign(Object.create(h),{domain,user,args:{domainId:domain._id,tid:id}});
   await scopeRecords(local);
   const c=await ContestModel.get(domain._id,new ObjectId(id));if(!c)throw new ForbiddenError();
   if(c.assign?.length&&!local.user.own(c)&&!local.user.hasPerm(PERM.PERM_VIEW_HIDDEN_CONTEST)&&!c.assign.some((g:string)=>local.user.group?.includes(g)))throw new ForbiddenError();
   if(!local.user.own(c)&&!(record.uid===local.user._id?ContestModel.canShowSelfRecord.call(local,c,true):ContestModel.canShowRecord.call(local,c,true)))throw new ForbiddenError();
   return {contest:c,own:local.user.own(c),user:local.user};
  }catch(error){if(error instanceof SmsError)error=new ForbiddenError();if(error instanceof ForbiddenError)(error as any).smsRecordFiltered=true;throw error;}
 };
 ctx.on('handler/after/RecordList',async(h:any)=>{
  const body=h.response.body;if(!Array.isArray(body?.rdocs))return;
  const local=Object.assign(Object.create(h),{allDomain:!!body.allDomain}),current=await UserModel.getById(h.domain._id,h.user._id),visible=[];
  for(const record of body.rdocs)try{await recordAccess(local,record,current);visible.push(record);}catch(error){if(!(error instanceof ForbiddenError))throw error;}
  body.rdocs=visible;
  const uids=new Set(visible.map((r:any)=>String(r.uid))),pids=new Set(visible.map((r:any)=>String(r.pid)));
  if(body.udict)body.udict=Object.fromEntries(Object.entries(body.udict).filter(([key])=>uids.has(key)));
  if(body.pdict)body.pdict=Object.fromEntries(Object.entries(body.pdict).filter(([key])=>pids.has(key)));
 });
 ctx.on('handler/create/ws',async(h:any)=>{
  if(!['RecordDetailConnectionHandler','RecordMainConnectionHandler'].includes(h.constructor.name))return;
  h.smsAuthorizeRecord=(record:any,current:any)=>recordAccess(h,record,current);
  const prepare=h.prepare.bind(h);
  h.prepare=async(args:any)=>{await scopeRecords(h);return prepare(args);};
 });
 await installOfflineJudge(ctx, exams, correctionRecord);
 // Apply the independent module scope to every native contest subpage/API,
 // while retaining all original Hydro checkers and hidden/assign restrictions.
 ctx.on('handler/before',async(h:any)=>{
  const id=String(h.args?.tid??'');if(!/^[a-f\d]{24}$/i.test(id))return;
  const e=await exams.exams.findOne({_id:exams.key(h.domain._id,id)});if(!e)return;
  try{await exams.requireReady();await exams.require(h.user?._id??0,e,'exams.read');await exams.native(h.user?._id??0,e);}catch(err){if(err instanceof SmsError)throw new ForbiddenError();throw err;}
 });
 const changed=async(domain:string,id:string)=>{if(domain&&/^[a-f\d]{24}$/i.test(id))await ctx.db.db.collection('sms_rating_contests').updateOne({_id:`${domain}:${id}` as any},{$inc:{resultVersion:1}});};
 ctx.on('contest/edit',async(c:any)=>{
  const prior=await ctx.db.db.collection('sms_exam_native').findOne({_id:`${c.domainId}:${c.docId}` as any});
  if(prior&&resultFingerprint(prior.config)!==resultFingerprint(c))await changed(c.domainId,String(c.docId));
  await captureNative(ctx.db.db,c);
 });
 ctx.on('record/judge',async(r:any)=>{if(r?.contest)await changed(r.domainId,String(r.contest));});
 // Keep Hydro's complete editor, validators, permission checks and scheduling
 // side effects. SMS fields share the same submit, scoped checks and version lock.
 ctx.on('handler/before/ContestEdit',async(h:any)=>{
  const id=String(h.args?.tid??'');
  if(h.context.method!=='POST')return;
  const existing=id?await exams.exams.findOne({_id:exams.key(h.domain._id,id)}):null;
  const b=h.context.request.body??{};
  if(typeof b.operation!=='string')throw new SmsValidationError('操作格式无效');
  if(b.operation==='update'&&!['oi','ioi','strictioi','acm'].includes(b.rule)){if(existing)throw new SmsValidationError('已关联模拟赛的比赛不支持此赛制');return;}
  if(id&&b.operation==='delete'&&(existing||['oi','ioi','strictioi','acm'].includes(h.tdoc?.rule)))throw new SmsValidationError('请使用删除比赛按钮预览并确认 Rating 影响');
  if(id&&!existing&&!Object.hasOwn(b,'smsVersion'))return;
  if(existing)try{await exams.require(h.user._id,existing,'exams.update');}catch(err){if(err instanceof SmsError)throw new ForbiddenError();throw err;}
  if(b.operation!=='update')return;
  const original=h.postUpdate.bind(h);
  h.postUpdate=async(...args:any[])=>{
   try {
    if(id&&!Object.hasOwn(b,'smsVersion'))throw new SmsError(409,'请刷新比赛编辑页后重试');
    const visibility=visibilitySettings({visibility:b.smsVisibility,visibleAt:b.smsVisibleAt},existing??{});
    const defaultAttend=!!(b.smsDefaultAttend&&!['false','off','no','0'].includes(b.smsDefaultAttend));
    // Check the proposed native fields before Hydro writes either document.
    if(defaultAttend&&!publicContest({_code:b.code,assign:b.assign}))throw new SmsError(400,'只有未设置邀请码或指定参赛范围的公开比赛才能默认参赛');
    if(!id){
     await exams.requireReady();await exams.requireNative(h.user._id,h.domain._id,undefined,'exams.create');await exams.requireNative(h.user._id,h.domain._id,undefined,'exams.update');
     // Validate every SMS field before Hydro creates its document.
     const editor=await exams.editor(h.user._id,h.domain._id);
     if(b.smsVersion!==undefined&&(!Number.isSafeInteger(Number(b.smsVersion))||Number(b.smsVersion)<0))throw new SmsError(409,'请刷新比赛创建页后重试');
     text(b.smsExamType??'模拟赛',80,'比赛类型');text(b.smsRemark??'',2000,'说明');
     if(!editor.difficulties.includes(b.smsDifficulty??'CSP-J'))throw new SmsError(400,'模拟赛设置无效');
    }
    const payload={...visibility,defaultAttend,domainId:h.domain._id,contestId:id,version:id?Number(b.smsVersion??0):0,
     classIds:existing?.classIds??[h.domain._id],
     examType:b.smsExamType??'模拟赛',scope:existing?.scope??'',source:existing?.source??'',remark:b.smsRemark??'',
     difficulty:b.smsDifficulty??'CSP-J',rated:!!(b.rated&&!['false','off','no','0'].includes(b.rated))};
    if(!['oi','ioi','strictioi','acm'].includes(b.rule))throw new SmsError(400,'模拟赛暂不支持此赛制');
    if(id)await exams.save(h.user._id,payload,()=>original(...args));
    else {await original(...args);const created=String(h.response.body?.tid??'');if(!/^[a-f\d]{24}$/i.test(created))throw new SmsError(409,'比赛创建结果异常');await exams.save(h.user._id,{...payload,contestId:created});}
   }catch(err){if(err instanceof SmsError){if(err.status===403)throw new ForbiddenError();throw new SmsValidationError(err.message);}throw err;}
  };
 });
 ctx.on('handler/after/ContestEdit',async(h:any)=>{
  if(h.context.method!=='GET'||!['contest_edit.html','offline_contest_edit.html'].includes(h.response.template)||h.tdoc&&!['oi','ioi','strictioi','acm'].includes(h.tdoc.rule))return;
  if(h.tdoc){h.response.body.smsDeleteManaged=true;if(await exams.deletion.can(h.user._id,h.domain._id,String(h.tdoc.docId)))h.response.body.smsDeleteUrl=h.url('sms_api_exam_delete',{domain:h.domain._id,id:String(h.tdoc.docId)});}
  try {h.response.body.smsEditor=await exams.editor(h.user._id,h.domain._id,h.tdoc?String(h.tdoc.docId):undefined);}
  catch(err){if(err instanceof SmsError&&[403,409].includes(err.status))return;throw err;}
  h.response.addHeader('Cache-Control','private, no-store');
  if(h.response.template==='offline_contest_edit.html')h.response.body.offlineEditBaseTemplate='sms_contest_edit.html';else h.response.template='sms_contest_edit.html';
 });
 ctx.on('handler/after/ContestDetail',async(h:any)=>{
  const id=String(h.tdoc?.docId??'');if(!/^[a-f\d]{24}$/i.test(id))return;const e=await exams.exams.findOne({_id:exams.key(h.domain._id,id)});
  if(!e && (h.context.method!=='GET'||h.request.json))return;
  h.response.addHeader('Cache-Control','private, no-store');
  if(e){
   if(e.defaultAttendance)await markVisibility(h.domain._id,[h.response.body.tdoc]);
   h.response.body.smsExam=await exams.detail(h.user._id,h.domain._id,id);h.response.body.smsExam.canExport=await exams.allowed(h.user._id,e,'exams.export');h.response.body.smsExamsApi=h.url('sms_api_exams');
   h.response.body.smsExam.defaultQualified=!!(e.defaultAttendance&&h.tsdoc?.attend&&!h.tsdoc?.journal?.length);
  }
  // Keep Hydro's title, page controller and navigation identity when wrapping its template.
  if(h.response.template==='contest_detail.html'){
   h.response.body.page_name='contest_detail';h.response.template='sms_contest_detail.html';
  }else if(h.response.template==='offline_contest_detail.html'&&h.response.body.offlineBaseTemplate==='contest_detail.html'){
   h.response.body.page_name='contest_detail';h.response.body.offlineBaseTemplate='sms_contest_detail.html';
  }
 });
 ctx.on('handler/before-prepare/ProblemSubmit',async(h:any)=>{
  const id=String(h.args?.tid??'');if(!/^[a-f\d]{24}$/i.test(id))return;const e=await exams.exams.findOne({_id:exams.key(h.domain._id,id)});if(!e)return;
  const c=await exams.native(h.user?._id??0,e);if(+new Date(c.endAt)>Date.now())return;
  const original=h.post.bind(h);h.smsExamCorrection=true;h.args.domainId=h.domain._id;h.args.pid=h.context.params.pid;
  const valid=async()=>{
   if(!h.user?._id||!await exams.correction(h.user._id,h.domain._id,id))throw new ForbiddenError();
   const claim=await ctx.db.db.collection('offline_judge_contests').findOne({_id:`${h.domain._id}:${id}` as any});if(claim&&claim.state!=='complete')throw new ForbiddenError();
   if(!['oi','ioi','strictioi','acm'].includes(h.tdoc?.rule)||h.tdoc.domainId!==h.domain._id||+new Date(h.tdoc.endAt)>Date.now())throw new ForbiddenError();
   const config=h.pdoc?.config;if(!config||typeof config==='string'||!['default',undefined].includes(config.type)||config.langs&&!config.langs.length)throw new ForbiddenError();
  };
  h.prepare=async()=>{await valid();};
  h.post=async(args:any)=>{
   await valid();if(h.context.get('origin')!==`${h.context.request.protocol}://${h.context.request.host}`)throw new ForbiddenError();
   const tid=args.tid;delete args.tid;
   try{await original(args);const rid=h.response.body?.rid;if(rid&&ObjectId.isValid(String(rid)))await RecordModel.coll.updateOne({_id:new ObjectId(String(rid)),domainId:h.domain._id,uid:h.user._id,contest:{$exists:false}},{$set:{smsCorrection:{contestId:id,at:new Date()}}});}
   finally{args.tid=tid;}
  };
 });
 ctx.on('handler/before/ProblemSubmit',async(h:any)=>{
  const id=String(h.tdoc?.docId??h.args?.tid??'');if(h.context.method!=='POST'||!/^[a-f\d]{24}$/i.test(id))return;
  const post=h.post.bind(h);h.post=async(...args:any[])=>{try{return await exams.withSubmission(h.domain._id,id,()=>post(...args));}catch(error){if(error instanceof SmsError){if(error.status===403)throw new ForbiddenError();throw new SmsValidationError(error.message);}throw error;}};
 });
 ctx.on('handler/after/ProblemSubmit',async(h:any)=>{if(h.smsExamCorrection&&h.response.template==='problem_submit.html')h.response.template='sms_problem_correction.html';});
}
