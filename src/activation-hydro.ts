/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
import { revokeGrants } from './mcp/lifecycle';
import {randomBytes,randomUUID} from 'node:crypto';
import {Context,Handler,PRIV,Types,UserModel,TokenModel,ForbiddenError} from 'hydrooj';
import type {StudentService} from './service';
import type {RatingService} from './rating';
import {ActivationService,type ActivationPhone,activationPhone} from './activation';
import {parseTableFile} from './student-import-file';
import {inferImportHeaders} from './import-headers';
import {object,text} from './validation';
import {SmsError} from './types';

export async function installActivation(ctx:Context,students:StudentService,rating:RatingService){
 const db=ctx.db.db;
 const bridge=async(action:string,extra:Record<string,unknown>={})=>{const request:any={action,...extra};await (ctx as any).serial('sms/activation/phone',request);return request;};
 const phone:ActivationPhone={ready:async()=>!!(await bridge('status')).available,send:async(phone,nonce)=>{if(!(await bridge('send',{phone,nonce})).result)throw new SmsError(503,'手机认证接口未就绪');},verify:async(phone,nonce,code)=>!!(await bridge('verify',{phone,nonce,code})).result};
 const activation=new ActivationService(db,students,{
  create:(mail,username,password)=>UserModel.create(mail,username,password,undefined,'127.0.0.1',PRIV.PRIV_DEFAULT),rename:(uid,name)=>UserModel.setUname(uid,name),password:(uid,password)=>UserModel.setPassword(uid,password),privileges:(uid,priv)=>UserModel.setPriv(uid,priv),revoke:uid=>Promise.all([TokenModel.delByUid(uid),revokeGrants(db,uid,'账号激活或接管')]),normalizeUsername:value=>{if(!Types.Username[1](value))throw Error('username');return Types.Username[0](value);},profilePrivilege:PRIV.PRIV_USER_PROFILE,defaultPrivileges:PRIV.PRIV_DEFAULT,
 },phone,rating);
 await activation.init();
 const c:any=ctx;
 c.on('auth/before-login',async(_h:any,u:any)=>activation.assertUsable(u._id));
 (ctx.server as any).addServerLayer('sms-activation-fence',async(context:any,next:()=>Promise<void>)=>{
  const path=String(context.path),activationRoute=/^\/sms\/(?:activate|api\/activation)(?:\/|$)/.test(path),staticRoute=/^\/(?:sms-addon|offline-judge|assets|static)\//.test(path);
  const register=/^\/(?:d\/[^/]+\/)?register\/?$/.test(path),guest=register&&context.query.registration==='guest';
  if(register&&!guest){
   if(['GET','HEAD'].includes(context.method)){context.status=302;context.set('Location','/sms/register');}
   else{context.status=403;context.body={message:'请先选择领取学生账号或访客注册'};}
   return;
  }
  if(guest&&!['GET','HEAD'].includes(context.method)){
   const body=context.request.body??{},origin=context.get('origin');
   if(origin!==`${context.request.protocol}://${context.request.host}`||body.mode!=='phone'||body.mail){
    context.status=403;context.body={message:'访客注册需要使用手机号验证'};return;
   }
  }
  if(/^\/(?:d\/[^/]+\/)?register\//.test(path)&&!register&&await activation.enabled()){
   context.status=403;context.body={message:'请使用手机号注册或领取学生账号'};return;
  }
  if(activationRoute||staticRoute)return next();
  if(await db.collection('sms_activation_fence').findOne({_id:'global' as any})){
   context.status=503;context.set('Retry-After','3');context.body='账号资料正在整理，请稍后重试';return;
  }
  const write=!['GET','HEAD','OPTIONS'].includes(context.method);if(!write)return next();
  const id=randomUUID(),leases=db.collection('sms_activation_writers');
  await leases.insertOne({_id:id as any,expiresAt:new Date(Date.now()+120000)});
  const timer=setInterval(()=>void leases.updateOne({_id:id as any},{$set:{expiresAt:new Date(Date.now()+120000)}}).catch(()=>{}),30000);timer.unref();
  try{if(await db.collection('sms_activation_fence').findOne({_id:'global' as any})){context.status=503;context.body='账号资料正在整理，请稍后重试';return;}await next();}finally{clearInterval(timer);await leases.deleteOne({_id:id as any});}
 });
 c.on('handler/create/ws',async(h:any)=>{if(await activation.blocked(h.user?._id??0)||await db.collection('sms_activation_fence').findOne({_id:'global' as any}))throw new ForbiddenError();});
 c.on('handler/before-prepare',async(h:any)=>{
  if(h.user?._id>0&&await activation.blocked(h.user._id)){
   h.session.uid=0;h.session.recreate=true;
   if(/^SmsActivation/.test(h.constructor.name))return;
   throw new ForbiddenError();
  }
 });
 c.on('handler/finish/UserRegister',(h:any)=>{if(h.context.query.registration==='guest')h.response.body={...h.response.body,mailEnabled:false};});
 c.on('handler/before-prepare/UserRegisterWithCode',async()=>{if(await activation.enabled())throw new ForbiddenError();});
 c.on('handler/before-prepare/UserLostPassWithCode',async(h:any)=>{
  const token=await TokenModel.get(h.args.code,5);if(token?.uid)await activation.assertUsable(token.uid);
 });
 // Username claims cover native registration, admin renames and plugin import.
 ctx.effect(()=>{
  const originalRename=UserModel.setUname,originalCreate=UserModel.create;
  const rename=async(uid:number,name:string)=>{await activation.nameGuard(name,uid);return originalRename.call(UserModel,uid,name);};
  const create=async(...args:Parameters<typeof originalCreate>)=>{await activation.nameGuard(args[1]);return originalCreate.apply(UserModel,args);};
  UserModel.setUname=rename;UserModel.create=create;
  return()=>{if(UserModel.setUname===rename)UserModel.setUname=originalRename;if(UserModel.create===create)UserModel.create=originalCreate;};
 });
 function privatePage(h:any){h.response.addHeader('Cache-Control','private, no-store');h.response.addHeader('Vary','Cookie, Authorization');}
 class SmsRegistrationChoice extends Handler {
  noCheckPermView=true;
  async get(){privatePage(this);this.response.template='sms_registration_choice.html';this.response.body={page_name:'sms_register_choice'};}
 }
 class SmsActivationPage extends Handler {
  noCheckPermView=true;
  async get(){privatePage(this);this.response.template='sms_activation.html';this.response.body={page_name:'sms_activation',smsActivationEnabled:await activation.enabled(),smsActivationPreview:this.context.query.preview==='1'};}
 }
 class SmsActivationApi extends Handler {
  noCheckPermView=true;
  async post(){const h:any=this;privatePage(h);h.response.type='application/json';
   try{const origin=h.context.get('origin'),destination=`${h.context.request.protocol}://${h.context.request.host}`;
    if(origin!==destination||h.context.get('x-sms-request')!=='1'||!h.context.is('application/json'))throw new SmsError(403,'请求来源无效');
    const b=object(h.context.request.body),action=text(b.action,30,'操作');
    if(!h.session.smsActivationSession)h.session.smsActivationSession=randomBytes(32).toString('base64url');
    const session=h.session.smsActivationSession;let data:any;
    if(action==='lookup'){await h.limitRate('sms_activation_lookup',600,30);data=await activation.lookup(session,b.name);}
    else if(action==='send'){await h.limitRate('sms_activation_send_ip',3600,20);const phone=activationPhone(b.phone);await h.limitRate('sms_activation_send_phone',60,1,phone);data=await activation.send(session,phone,b.selection);}
    else if(action==='verify'){await h.limitRate('sms_activation_verify',60,20);data=await activation.verify(session,b.id,b.code);}
    else if(action==='preview')data=await activation.preview(session,b.id);
    else if(action==='username'){await h.limitRate('sms_activation_name',60,120);data=await activation.checkName(session,b.id,b.username);}
    else if(action==='confirm'){await h.limitRate('sms_activation_confirm',60,10);const{action,...value}=b;data=await activation.confirm(session,value);if(data.state==='complete'){h.session.uid=0;h.session.recreate=true;}}
    else throw new SmsError(400,'操作无效');h.response.body={data};
   }catch(e){if(!(e instanceof SmsError))throw e;h.response.status=e.status;h.response.body={message:e.message};}
  }
 }
 class SmsActivationAdmin extends Handler {
  noCheckPermView=true;
  async get(){
   privatePage(this);
   try{await students.requireAdmin(this.user._id);}
   catch(error){
    if(error instanceof SmsError && error.status===403 && !this.request.json)throw new ForbiddenError();
    throw error;
   }
   this.response.template='sms_activation_admin.html';this.response.body={page_name:'sms_activation_admin'};
  }
 }
 class SmsActivationAdminApi extends Handler {
  noCheckPermView=true;
  async get(){const h:any=this;privatePage(h);h.response.type='application/json';try{h.response.body={data:await activation.admin(h.user._id,h.context.query)};}catch(e){if(!(e instanceof SmsError))throw e;h.response.status=e.status;h.response.body={message:e.message};}}
  async post(){const h:any=this;privatePage(h);h.response.type='application/json';try{
   await students.requireAdmin(h.user._id);if(h.context.get('origin')!==`${h.context.request.protocol}://${h.context.request.host}`||h.context.get('x-sms-request')!=='1'||!h.context.is('application/json'))throw new SmsError(403,'请求来源无效');
   const b=object(h.context.request.body);let data;
   if(b.action==='configure')data=await activation.configure(h.user._id,{enabled:b.enabled});
   else if(b.action==='parse'){
    data=await activationTable(activation,h.user._id,b.file);
   }else if(b.action==='enroll')data=await activation.enroll(h.user._id,{rows:b.rows,confirmDisable:b.confirmDisable});
   else if(b.action==='retry'){await activation.resume(text(b.id,40,'接管任务'));data={resumed:true};}
   else throw new SmsError(400,'操作无效');h.response.body={data};
  }catch(e){if(!(e instanceof SmsError))throw e;h.response.status=e.status;h.response.body={message:e.message};}}
 }
 ctx.Route('sms_register_choice','/sms/register',SmsRegistrationChoice);
 ctx.Route('sms_activation','/sms/activate',SmsActivationPage);ctx.Route('sms_activation_api','/sms/api/activation',SmsActivationApi);
 ctx.Route('sms_activation_admin','/sms/activation',SmsActivationAdmin);ctx.Route('sms_activation_admin_api','/sms/api/activation/admin',SmsActivationAdminApi);
 ctx.i18n.load('zh',{'sms_register_choice':'注册方式','sms_activation':'账号激活','sms_activation_admin':'账号激活管理'});
 ctx.i18n.load('en',{'sms_register_choice':'Registration options','sms_activation':'Account activation','sms_activation_admin':'Account activation management'});
 let running=false;const recover=async()=>{if(running)return;running=true;try{await activation.recover();}finally{running=false;}};
 c.on('app/started',recover);ctx.effect(()=>{const timer=setInterval(()=>void recover().catch(()=>console.error('[sms-activation] recovery needs administrator')),15000);timer.unref();return()=>clearInterval(timer);});
 return activation;
}

export async function activationTable(activation:ActivationService,actor:number,file:unknown){
    const parsed=await parseTableFile(file),mapping=inferImportHeaders(parsed.headers,{uid:['UID','Hydro UID','HydroUID','账号 UID'],name:['姓名','学生姓名']}).mapping;
    if(mapping.uid===undefined)throw new SmsError(400,'请提供无歧义的 Hydro UID 列');
    const rows=parsed.rows.map(row=>{if(row.errors.length)throw new SmsError(400,`第 ${row.row} 行含公式或错误`);return{uid:row.values[mapping.uid!],...(mapping.name!==undefined?{name:row.values[mapping.name]}:{})};});return {rows,preview:await activation.poolPreview(actor,rows)};
}
