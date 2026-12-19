// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Db } from 'mongodb';
import { PRIV, SystemModel } from 'hydrooj';
import { SmsError } from '../types';
import { NameService } from '../names';
import { revokeGrants } from './lifecycle';
import type { ActivationService } from '../activation';
import type { StudentService } from '../service';
import type { OrganizationService } from '../organization';

export const modules = {
  vectorImport:'向量包与索引管理',codeExport:'整包导出提交源码',domainAdmin:'子域高级管理',workspace:'个人资料与网盘',
  personal:'本人练习与报名',privateProfiles:'档案联系方式与内部备注',vector:'向量题库',files:'文件传输',bank:'配题与数据',judge:'验题与重评',paper:'组卷与赛务',training:'训练计划',
  office:'批量教务',administration:'账号与审计',community:'交流与发布',
  students:'学生档案', classes:'班级与子域', teachers:'教师档案', schedules:'排课管理',
  courses:'课程与考勤', exams:'模拟赛', homework:'作业管理', offline:'离线评测', problems:'题目管理', native:'原生比赛与评测记录', rating:'Rating', reports:'教务报表',
};
export type Area = keyof typeof modules;
export interface Grant {
  _id:string; actor:number; agent:string; modules:Area[]; domains:string[] | '*'; write:boolean;
  revision?:number; kind:'pat'|'oauth'; createdAt:Date; expiresAt:Date; revokedAt?:Date; lastUsed?:Date;
  accountStamp:string; audience:string; accessHash?:string; accessUntil?:Date; refreshHash?:string; clientId?:string;
  codeHash?:string; codeUntil?:Date; challenge?:string; redirect?:string;
}
export interface Pending {
  _id:string; actor:number; grant:string; revision?:number; tool:string; args:Record<string,any>; summary:unknown; result?:Record<string,string|number|boolean>;
  state:'pending'|'executing'|'done'|'failed'|'denied'; createdAt:Date; expiresAt:Date;
}
export const digest = (s:string) => createHash('sha256').update(s).digest('base64url');
export const secret = (prefix:string) => prefix + randomBytes(32).toString('base64url');
export const after = (seconds:number) => new Date(Date.now()+seconds*1000);
export function ensure(ok:unknown, message:string, status=400):asserts ok {
  if (!ok) throw new SmsError(status,message);
}
export function origin() {
  let url:URL;
  try { url = new URL(process.env.SMS_MCP_ORIGIN || SystemModel.get('server.url')); }
  catch { throw new SmsError(503,'请配置 MCP 站点地址'); }
  ensure(!url.username && !url.password && url.pathname==='/' && !url.search && !url.hash &&
    (url.protocol==='https:' || url.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)),
    '请将 SMS_MCP_ORIGIN 或 Hydro 的 server.url 配置为 HTTPS 站点根地址。本机调试可使用回环地址。',503);
  return url.origin;
}
export const resource = () => origin()+'/sms/mcp';
export const inScope = (g:Grant,id:string) => g.domains==='*'||g.domains.includes(id);
export class Access {
  constructor(readonly db:Db, readonly students:StudentService, readonly org:OrganizationService, readonly activation:Pick<ActivationService,'blocked'>) {}
  get grants(){ return this.db.collection<Grant>('sms_mcp_grants'); }
  get pending(){ return this.db.collection<Pending>('sms_mcp_pending'); }
  get events(){ return this.db.collection('sms_mcp_events'); }
  async init(){
    await Promise.all([
      this.grants.createIndex({actor:1,createdAt:-1}),
      this.grants.createIndex({codeUntil:1},{expireAfterSeconds:0}),
      ...['accessHash','refreshHash','codeHash'].map(field=>this.grants.createIndex({[field]:1},{unique:true,sparse:true})),
      this.pending.createIndex({actor:1,state:1}),this.events.createIndex({actor:1,at:-1}),
      ...['vector_jobs','pending','requests','clients','limits','used_refresh','files','chunks'].map(name=>this.db.collection('sms_mcp_'+name).createIndex({expiresAt:1},{expireAfterSeconds:0})),
    ]);
  }
  private async accountStamp(actor:number){
    if (!Number.isSafeInteger(actor)||actor<=0) return null;
    const auth=this.students.authorization;
    const user=await this.db.collection<{_id:number;priv:number;salt?:string;regat?:Date}>('user')
      .findOne({_id:actor},{projection:{priv:1,salt:1,regat:1}});
    if (!user || !(user.priv & PRIV.PRIV_USER_PROFILE) || await this.activation.blocked(actor) || await auth.departed(actor))return null;
    if(!await auth.admin(actor) && !(await auth.teaching(actor)).length && !(await new NameService(this.db).staffIds()).has(actor))return null;
    // Hydro rotates the salt on password changes. Never read the password hash.
    return digest(JSON.stringify([actor,user.salt,user.regat,user.priv]));
  }
  async eligible(actor:number){return !!await this.accountStamp(actor);}
  async limit(key:string,max:number){
    const minute=Math.floor(Date.now()/60000);
    const row=await this.db.collection<{_id:string;count:number;expiresAt:Date}>('sms_mcp_limits')
      .findOneAndUpdate({_id:digest(key)+minute},{$inc:{count:1},$setOnInsert:{expiresAt:after(120)}},{upsert:true,returnDocument:'after'});
    ensure(row && row.count<=max,'请求过于频繁，请稍后再试',429);
  }
  async settings(actor:number,b:any):Promise<Grant>{
    const accountStamp=await this.accountStamp(actor);
    ensure(accountStamp,'账号已停用或没有 Agent 授权资格',403);
    await this.limit('issue:'+actor,12);
    const agent=typeof b.agent==='string' ? b.agent.trim() : '';
    ensure(agent && agent.length<=80 && !/[\x00-\x1f]/.test(agent),'请填写 Agent 名称');
    ensure(typeof b.write==='boolean' && Number.isSafeInteger(b.days) && b.days>0 && b.days<=90,'有效期应为 1–90 天');
    ensure(Array.isArray(b.modules) && b.modules.length && b.modules.length<=Object.keys(modules).length &&
      b.modules.every((v:unknown)=>typeof v==='string' && Object.hasOwn(modules,v)),'请选择要授权的模块');
    const domains=b.domains;
    if (domains!=='*') {
      const ids=new Set((await this.org.domainList(actor)).map(d=>d._id));
      ensure(Array.isArray(domains) && domains.length>0 && domains.length<=500 &&
        domains.every(d=>typeof d==='string' && ids.has(d)),'请选择有权访问的班级');
    }
    return {_id:randomUUID(),actor,accountStamp,agent,write:b.write,domains,modules:[...new Set<Area>(b.modules)],
      createdAt:new Date(),expiresAt:after(b.days*86400),kind:'pat',audience:resource()};
  }
  async log(g:Grant,tool:string,outcome:string,target=''){
    await this.events.insertOne({actor:g.actor,grant:g._id,agent:g.agent,tool,outcome,target:target.slice(0,250),at:new Date()});
  }
  async issue(g:Grant){
    await this.org.locked('mcp:issue:'+g.actor,async verify=>{
      const count=await this.grants.countDocuments({actor:g.actor,expiresAt:{$gt:new Date()},revokedAt:{$exists:false}},{limit:50});
      ensure(count<50,'请先撤销不再使用的授权');
      ensure(g.accountStamp===await this.accountStamp(g.actor),'账号状态已变化，请重新授权',403);
      await verify();
      await this.grants.insertOne(g);
    });
  }
  async create(actor:number,b:any){
    const g=await this.settings(actor,b), token=secret('sms_pat_');
    g.accessHash=digest(token);g.accessUntil=g.expiresAt;
    await this.issue(g);
    await this.log(g,'授权','成功');
    return {token,id:g._id};
  }
  async edit(actor:number,b:any){
    ensure(typeof b.id==='string' && Number.isSafeInteger(b.revision) && b.revision>=0,'请刷新授权列表后重试');
    const g=await this.active({_id:b.id,actor});
    ensure(g.accessHash && (g.revision??0)===b.revision,'授权尚未签发或已更新，请刷新后重试',409);
    const keep=b.days===0;
    const next=await this.settings(actor,{...b,days:keep?1:b.days});
    ensure(g.accountStamp===next.accountStamp,'账号状态已变化，请重新授权',403);
    if(g.kind==='oauth'){
      ensure(keep && next.agent===g.agent && (!next.write||g.write),'OAuth 改名、续期或新增写权限需重新连接',403);
    }
    const expiresAt=keep?g.expiresAt:next.expiresAt;
    const {agent,write,modules,domains}=next;
    const revision=b.revision+1;
    const updated=await this.grants.findOneAndUpdate({
      _id:g._id,actor,accountStamp:g.accountStamp,revokedAt:{$exists:false},expiresAt:{$gt:new Date()},
      revision:g.revision??{$exists:false},
    },{$set:{agent,write,modules,domains,revision,expiresAt,...g.kind==='pat'?{accessUntil:expiresAt}:{}}},
    {returnDocument:'after'});
    ensure(updated,'授权已更新、过期或撤销，请刷新后重试',409);
    await this.pending.deleteMany({actor,grant:g._id,state:'pending',$or:[{revision:{$exists:false}},{revision:{$lt:revision}}]});
    await this.log(updated,'编辑授权','成功',g._id);
    return {id:g._id,revision,expiresAt};
  }
  async current(g:Grant){
    const now=await this.active({_id:g._id,actor:g.actor});
    ensure((now.revision??0)===(g.revision??0),'授权已变更，请重新请求',409);
    return now;
  }
  async revoke(actor:number,id:string){
    ensure(await revokeGrants(this.db,actor,'成功',id),'授权不存在或已撤销',404);
    return {revoked:true};
  }
  async active(filter:Partial<Grant>){
    const g=await this.grants.findOne({...filter,audience:resource(),revokedAt:{$exists:false},expiresAt:{$gt:new Date()}});
    ensure(g,'授权无效或已过期',401);
    const stamp=await this.accountStamp(g.actor);
    if(!stamp || stamp!==g.accountStamp){
      await revokeGrants(this.db,g.actor,'账号权限或凭据已变化',g._id);
      throw new SmsError(401,'授权无效或已过期');
    }
    return g;
  }
  async authenticate(header:string){
    const match=/^Bearer (sms_(?:pat|at)_[A-Za-z0-9_-]{43})$/i.exec(header);
    ensure(match,'请提供 MCP 专用访问令牌',401);
    const g=await this.active({accessHash:digest(match[1])});
    ensure(g.accessUntil && g.accessUntil>new Date(),'访问令牌已过期',401);
    await this.limit('calls:'+g._id,120);
    await this.limit('actor:'+g.actor,300);
    const used=await this.grants.updateOne({_id:g._id,accessHash:g.accessHash,revision:g.revision??{$exists:false},revokedAt:{$exists:false},
      expiresAt:{$gt:new Date()},accessUntil:{$gt:new Date()}},{$set:{lastUsed:new Date()}});
    ensure(used.matchedCount,'授权无效或已过期',401);
    return g;
  }
  async dashboard(actor:number,host:string){
    let endpoint='',warning='';
    try{
      if(host===origin())endpoint=resource();
      else warning='请在配置的站点地址登录后授权。';
    }catch(e){warning=(e as Error).message;}
    if(!endpoint)return {enabled:false,grants:[],events:[],modules,domains:[],endpoint,warning};
    // Active grants must remain revocable, even after many short-lived grants.
    const now=new Date(),projection={revision:1,agent:1,modules:1,domains:1,write:1,kind:1,createdAt:1,expiresAt:1,lastUsed:1,revokedAt:1};
    const grants=await this.grants.find({actor,expiresAt:{$gt:now},revokedAt:{$exists:false}},{projection})
      .sort({createdAt:-1}).toArray();
    const history=await this.grants.find({actor,$or:[{expiresAt:{$lte:now}},{revokedAt:{$exists:true}}]},{projection})
      .sort({createdAt:-1}).limit(50).toArray();
    grants.push(...history);
    grants.sort((a,b)=>+b.createdAt- +a.createdAt);
    const events=await this.events.find({actor}).sort({at:-1}).limit(50).toArray();
    const enabled=await this.eligible(actor);
    const domains=enabled ? await this.org.domainList(actor) : [];
    return {enabled,grants,events,modules,domains,endpoint,warning};
  }
}