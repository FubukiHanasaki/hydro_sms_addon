// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { randomUUID } from 'node:crypto';
import { Access, after, Area, ensure, Grant, inScope, origin } from './access';
import { NameService } from '../names';
import { SmsError } from '../types';
import { ImportError } from '../offline-judge/types';

export type Args=Record<string,any>;
export type Schema=Record<string,any>;
export const str=(description:string,maxLength=160)=>({type:'string',description,minLength:1,maxLength});
export const num=(description:string,minimum=1,maximum=2147483647)=>({type:'integer',description,minimum,maximum});
export const flag=(description:string)=>({type:'boolean',description});
export const choice=(...options:string[])=>({type:'string',enum:options});
export const obj=(properties:Schema,required:string[]=[])=>({type:'object',properties,required,additionalProperties:false});
export const arr=(items:Schema,maxItems=100,minItems=1)=>({type:'array',items,maxItems,minItems});
export function validate(s:Schema,v:any,path='参数'){
  const fail=()=>{throw new SmsError(400,path+' 格式错误或超出范围');};
  if(s.type==='object'){
    if(!v||typeof v!=='object'||Array.isArray(v))fail();
    for(const k of s.required)if(!Object.hasOwn(v,k))throw new SmsError(400,path+' 缺少 '+k);
    for(const k of Object.keys(v)){
      if(!Object.hasOwn(s.properties,k))throw new SmsError(400,path+' 包含未声明字段');
      validate(s.properties[k],v[k],path+'.'+k);
    }
  }else if(s.type==='array'){
    if(!Array.isArray(v)||v.length>s.maxItems||v.length<s.minItems)fail();
    v.forEach((x:any,i:number)=>validate(s.items,x,path+'['+i+']'));
  }else if(s.type==='integer'){
    if(!Number.isSafeInteger(v)||v<s.minimum||v>s.maximum)fail();
  }else if(typeof v!==s.type || (s.enum && !s.enum.includes(v)) ||
    (s.type==='string' && (v.length>s.maxLength || v.trim().length<s.minLength || v.includes('\0'))))fail();
}
export function domain(fields:Args={},required:string[]=[]){
  return obj({domainId:str('班级所在的准确子域 ID'),...fields},['domainId',...required]);
}
export type Run=(actor:number,args:Args,g:Grant,approval?:any)=>Promise<any>;
export interface Tool {
  area:Area; title:string; description:string; permission:string; schema:Schema;
  scope:'domain'|'global'|'list'; modules?:Area[]; available?:()=>boolean; openWorld?:boolean; requiresAny?:string[]; write?:boolean; preview?:Run; reject?:Run; run:Run;
}
// The same rule drives both discovery and dispatch. A mixed tool only queues
// the specific deletion branch, including requests that also upload files.
function deletionRule(name:string,t:Tool):((args:Args)=>boolean)|undefined {
  if(!t.write)return;
  if(name.endsWith('_delete'))return ()=>true;
  const fields=t.schema.properties;
  const actions:string[]|undefined=fields.action?.enum;
  if(actions?.some(action=>/^delete(?:_|$)/.test(action)))return b=>/^delete(?:_|$)/.test(b.action);
  if(fields.remove)return b=>b.remove===true||(Array.isArray(b.remove)&&b.remove.length>0);
  if(name==='class_bulletin')return b=>b.clear===true;
  if(name==='class_membership')return b=>b.joined===false;
}
function writeReceipt(result:any){
  const receipt:Record<string,any>={};
  if(Array.isArray(result?.pids)&&result.pids.every(Number.isSafeInteger))receipt.pids=result.pids;
  for(const key of ['id','uid','count','added','skipped','pid','contestId','homeworkId','fileId','rid','trainingId','runId','version','state','status','saved','published','deleted','done']){
    if(['number','string','boolean'].includes(typeof result?.[key]))receipt[key]=result[key];
  }
  return receipt;
}
// Business services return their own approval tickets and version digests.
function publicSummary(tool:string,summary:Args){
  const {previewToken,previousHash,internalTicket,...rest}=summary;
  if(['students_import','exam_delete','rating_review'].includes(tool))delete rest.id;
  return rest;
}
export class Registry {
  constructor(readonly access:Access,readonly tools:Record<string,Tool>){}
  async allowed(g:Grant,t:Tool,domain?:string){
    if(t.available&&!t.available()||t.modules?.some(m=>!g.modules.includes(m))||!g.modules.includes(t.area)||t.write&&!g.write||t.scope==='global'&&g.domains!=='*')return false;
    const auth=this.access.students.authorization;
    if(t.scope==='global')return auth.can(g.actor,t.permission,[]);
    if(domain!==undefined){
      if(!inScope(g,domain))return false;
      const meta=await this.access.org.metadata(domain);
      if(meta && meta.domainId!==domain)return false;
      if(!await auth.can(g.actor,t.permission,[domain]))return false;
      if(t.requiresAny){
        for(const code of t.requiresAny)if(await auth.can(g.actor,code,[domain]))return true;
        return false;
      }
      return true;
    }
    return t.scope==='list' && auth.can(g.actor,t.permission);
  }
  async list(g:Grant){
    const candidates=Object.entries(this.tools).filter(([,t])=>(!t.available||t.available())&&(!t.modules||t.modules.every(m=>g.modules.includes(m)))&&g.modules.includes(t.area)&&(!t.write||g.write)&&
      (t.scope!=='global'||g.domains==='*'));
    const codes=[...new Set(candidates.flatMap(([,t])=>[t.permission,...(t.requiresAny||[])]))];
    const {scopes}=await this.access.students.authorization.dependencyScopes(g.actor,undefined,Date.now(),codes);
    const items=candidates.map(([name,t])=>{
      const scope=scopes[t.permission];
      const domains:string[]|undefined=t.schema.properties.domainId?.enum;
      if(domains && !domains.some(id=>inScope(g,id)&&(scope===null||scope.includes(id))))return null;
      const covers=(code:string)=>scopes[code]===null||scopes[code].some(id=>inScope(g,id)&&(scope===null||scope.includes(id)));
      if(t.scope==='global'?scope!==null:!covers(t.permission)||t.requiresAny&&!t.requiresAny.some(covers))return null;
      const deletion=deletionRule(name,t);
      const hint=deletion?(name.endsWith('_delete')?' 删除须本人在 OJ 确认。':' 仅删除、移除或清空操作需本人在 OJ 确认，其他操作直接执行。')
        :t.write?' 授权范围内直接执行。':'';
      return {name,title:t.title,description:t.description+hint,
        inputSchema:t.schema,annotations:{readOnlyHint:!t.write,destructiveHint:!!deletion,openWorldHint:!!t.openWorld}};
    });
    return items.filter(Boolean);
  }
  async check(g:Grant,name:string,args:Args){
    ensure(Object.hasOwn(this.tools,name),'未知工具或未授权',403);
    const t=this.tools[name];
    validate(t.schema,args);
    ensure(await this.allowed(g,t,t.scope==='domain'?args.domainId:undefined),'当前账号或授权范围不允许此操作',403);
    if(t.scope==='domain'||Object.hasOwn(args,'domainId')){
      ensure(typeof args.domainId==='string' && args.domainId.trim()===args.domainId,'请指定准确的班级 ID');
      await this.access.org.domain(args.domainId);
    }
    return t;
  }
  async call(g:Grant,name:string,args:Args){
    const safeName=Object.hasOwn(this.tools,name)?name:'unknown';
    let target='';
    try{
      const t=await this.check(g,name,args);
      target=[args.domainId,args.contestId,args.homeworkId,args.id,args.uid,args.batchId,args.pid].filter(Boolean).join('/');
      if(t.write&&name!=='file_upload'){
        await this.access.limit('writes:'+g._id,20);
        await this.access.limit('actor-writes:'+g.actor,40);
      }
      await this.access.log(g,safeName,'调用',target);
      const project=(value:any)=>new NameService(this.access.db).project(g.actor,value);
      const deleting=deletionRule(name,t)?.(args)??false;
      if(deleting){
        ensure(t.preview,'删除操作缺少确认流程',409);
        const count=await this.access.pending.countDocuments({actor:g.actor,state:'pending',expiresAt:{$gt:new Date()}},{limit:30});
        ensure(count<30,'请先处理待确认操作',429);
        const preview=await t.preview(g.actor,args,g);
        const summary=await project({
          ...args.domainId?{domainId:args.domainId}:{},
          ...args.contestId?{contestId:args.contestId}:{},
          ...preview,
        });
        await this.access.current(g);
        const id=randomUUID(),expiresAt=new Date(Math.min(+g.expiresAt,+after(600)));
        await this.access.pending.insertOne({_id:id,actor:g.actor,grant:g._id,revision:g.revision??0,tool:name,args,summary,createdAt:new Date(),expiresAt,state:'pending'});
        await this.access.log(g,name,'待确认',target);
        return {state:'pending',requestId:id,expiresAt,confirmUrl:origin()+'/sms/agent',summary:publicSummary(name,summary)};
      }
      // A service preview may supply a single-use ticket, validation results or
      // a version fingerprint. Keep it internal for immediately executed writes.
      const plan=t.preview?await t.preview(g.actor,args,g):undefined;
      if(t.write){
        const now=await this.access.current(g);
        ensure(now.accessHash===g.accessHash,'令牌已变更',401);
      }
      const output=await t.run(g.actor,args,g,plan);
      // Formerly confirmed calls only exposed a receipt to the client. Keep
      // browser-only service responses and internal tokens out of MCP.
      const result=t.preview ? writeReceipt(output) : await project(output);
      if(!t.write)await this.access.current(g);
      await this.access.log(g,name,'成功',target);
      return t.preview&&!Object.keys(result).length?{done:true}:result;
    }catch(e){
      await this.access.log(g,safeName,'拒绝或失败',target);
      if(e instanceof ImportError)throw new SmsError(e.status,e.message);
      throw e;
    }
  }
  async inbox(actor:number){
    const pending=await this.access.pending.find({actor,state:'pending',expiresAt:{$gt:new Date()}})
      .sort({createdAt:-1}).limit(30).toArray();
    const grants=new Map<string,Grant>(),visible=[];
    for(const p of pending){
      try{
        const g=grants.get(p.grant)??await this.access.active({_id:p.grant,actor});
        grants.set(p.grant,g);
        ensure((p.revision??0)===(g.revision??0),'授权已变更',403);
        const tool=await this.check(g,p.tool,p.args);
        if(tool.preview)visible.push({_id:p._id,grant:p.grant,tool:p.tool,title:tool.title,expiresAt:p.expiresAt,
          summary:publicSummary(p.tool,p.summary as Args)});
      }catch(e){
        if(!(e instanceof SmsError)||![401,403,404].includes(e.status))throw e;
        await this.access.pending.deleteOne({_id:p._id,actor,state:'pending'});
      }
    }
    return visible;
  }
  async decide(actor:number,id:string,approve:boolean){
    const p=await this.access.pending.findOneAndUpdate({_id:id,actor,state:'pending',expiresAt:{$gt:new Date()}},
      {$set:{state:approve?'executing':'denied'}},{returnDocument:'after'});
    ensure(p,'待确认操作不存在、已过期或已处理',409);
    let g:Grant|undefined;
    try{
      g=await this.access.active({_id:p.grant,actor});
      ensure((p.revision??0)===(g.revision??0),'授权已变更，请重新发起操作',409);
      if(!approve){
        await this.access.pending.updateOne({_id:id},{$unset:{args:1,summary:1}});
        await this.tools[p.tool]?.reject?.(actor,p.args,g,p.summary);
        await this.access.log(g,p.tool,'已驳回',id);
        return {state:'denied'};
      }
      const t=await this.check(g,p.tool,p.args);
      ensure(t.preview,'确认操作已变更',409);
      await this.access.log(g,p.tool,'本人确认',id);
      await this.access.current(g);
      ensure(p.expiresAt>new Date(),'确认操作已过期',409);
      const result=await t.run(actor,p.args,g,p.summary);
      // Keep only non-sensitive identifiers for the originating client to poll.
      const receipt=writeReceipt(result);
      await this.access.pending.updateOne({_id:id},{$set:{state:'done',result:receipt},$unset:{args:1,summary:1}});
      await this.access.log(g,p.tool,'执行成功',id);
      return {state:'done',result};
    }catch(e){
      await this.access.pending.updateOne({_id:id,state:'executing'},{$set:{state:'failed'},$unset:{args:1,summary:1}});
      if(g)await this.access.log(g,p.tool,'执行失败',id);
      if(e instanceof ImportError)throw new SmsError(e.status,e.message);
      throw e;
    }
  }
}