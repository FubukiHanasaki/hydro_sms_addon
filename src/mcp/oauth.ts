// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { revokeGrants } from './lifecycle';
import { randomUUID } from 'node:crypto';
import { Access, after, digest, ensure, origin, resource, secret } from './access';

const scopes=['sms.read','sms.write'];
const authorize='/sms/oauth/authorize', token='/sms/oauth/token', register='/sms/oauth/register';
export const metadataPath='/.well-known/oauth-protected-resource/sms/mcp';
const serverPath='/.well-known/oauth-authorization-server';
export const oauthPaths=[metadataPath,'/.well-known/oauth-protected-resource',serverPath,authorize,token,register];
interface Client { _id:string; name:string; redirects:string[]; expiresAt:Date }
interface Request { _id:string; browserHash:string; audience:string; clientId:string; name:string; redirect:string; state:string; challenge:string; write:boolean; expiresAt:Date }
function allowedRedirect(value:unknown){
  if (typeof value!=='string'||value.length>1024||/[#\\\s\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/i.test(value)||!/^https?:\/\//.test(value)) return false;
  try {
    const u=new URL(value);
    if (u.username||u.password||['code','state','iss','error'].some(k=>u.searchParams.has(k))) return false;
    if (u.protocol==='http:' && ['127.0.0.1','[::1]','localhost'].includes(u.hostname)) return true;
    return u.protocol==='https:' && (process.env.SMS_MCP_REDIRECTS||'').split(',').map(v=>v.trim()).includes(value);
  } catch {return false;}
}
function redirect(req:Request,code?:string){
  const url=new URL(req.redirect);
  url.searchParams.set(code?'code':'error',code || 'access_denied');
  if(req.state)url.searchParams.set('state',req.state);
  url.searchParams.set('iss',origin());
  return {redirect:url.href};
}
export const browserCookie=()=>origin().startsWith('https:')?'__Host-sms-mcp-browser':'sms-mcp-browser';
export class OAuth {
  constructor(readonly access:Access){}
  get clients(){return this.access.db.collection<Client>('sms_mcp_clients');}
  get requests(){return this.access.db.collection<Request>('sms_mcp_requests');}
  async request(id:string,browser:string|undefined){
    ensure(browser && /^mcp_[\w-]{43}$/.test(browser),'请在发起授权的浏览器中继续',403);
    const req=await this.requests.findOne({_id:id,browserHash:digest(browser),audience:resource(),expiresAt:{$gt:new Date()}});
    ensure(req && allowedRedirect(req.redirect),'授权请求无效或已过期，请从客户端重新连接');
    return req;
  }
  async describe(id:string,browser:string|undefined){
    const {name,redirect,write}=await this.request(id,browser);
    return {name,redirect,write};
  }
  async decide(actor:number,id:string,b:any,browser:string|undefined){
    const req=await this.request(id,browser);
    ensure(!b.write||req.write,'客户端未申请写入权限');
    const grant=b.action==='allow' ? await this.access.settings(actor,{...b,agent:req.name}) : null;
    const taken=await this.requests.deleteOne({_id:id,expiresAt:{$gt:new Date()}});
    ensure(taken.deletedCount,'授权请求已经处理');
    if(!grant)return redirect(req);
    const code=secret('sms_code_');
    Object.assign(grant,{kind:'oauth',clientId:req.clientId,redirect:req.redirect,challenge:req.challenge,
      codeHash:digest(code),codeUntil:after(120)});
    await this.access.issue(grant);
    await this.access.log(grant,'OAuth 授权','成功');
    return redirect(req,code);
  }
  private get spent(){
    return this.access.db.collection<{_id:string;grant:string;actor:number;client:string;expiresAt:Date}>('sms_mcp_used_refresh');
  }
  private async replay(hash:string,client:string){
    const used=await this.spent.findOne({_id:hash,client,expiresAt:{$gt:new Date()}});
    if(used)await revokeGrants(this.access.db,used.actor,'检测到刷新令牌重复使用',used.grant);
  }
  async exchange(b:any){
    ensure(typeof b.client_id==='string' && b.client_id.length<=128 && b.resource===resource(),'invalid_target');
    const first=b.grant_type==='authorization_code';
    ensure(first||b.grant_type==='refresh_token','unsupported_grant_type');
    const raw=first?b.code:b.refresh_token;
    ensure(typeof raw==='string'&&raw.length<160,'invalid_grant');
    const hash=digest(raw),filter=first?{codeHash:hash}:{refreshHash:hash};
    let g;
    try {g=await this.access.active({...filter,clientId:b.client_id,kind:'oauth'});}
    catch(e){if(!first)await this.replay(hash,b.client_id);throw e;}
    const scope=g.write?scopes.join(' '):scopes[0];
    ensure(b.scope===undefined||b.scope===scope,'invalid_scope');
    if(first){
      ensure(g.codeUntil && g.codeUntil>new Date() && b.redirect_uri===g.redirect && allowedRedirect(g.redirect) &&
        typeof b.code_verifier==='string' && /^[a-zA-Z0-9._~-]{43,128}$/.test(b.code_verifier) &&
        digest(b.code_verifier)===g.challenge,'invalid_grant');
    }
    if(!first){
      // Reserve before rotating. A concurrent second use invalidates the same grant.
      try{await this.spent.insertOne({_id:hash,client:b.client_id,grant:g._id,actor:g.actor,expiresAt:g.expiresAt});}
      catch(e){
        if((e as {code?:number}).code!==11000)throw e;
        await this.replay(hash,b.client_id);
        ensure(false,'invalid_grant');
      }
    }
    const access=secret('sms_at_'),refresh=secret('sms_rt_');
    const expires=Math.min(3600,Math.floor((+g.expiresAt-Date.now())/1000));
    ensure(expires>0,'invalid_grant');
    const change=await this.access.grants.updateOne({_id:g._id,...filter,...first?{codeUntil:{$gt:new Date()}}:{},revokedAt:{$exists:false},expiresAt:{$gt:new Date()}},
      {$set:{accessHash:digest(access),accessUntil:after(expires),refreshHash:digest(refresh)},
        $unset:{codeHash:1,codeUntil:1,challenge:1,redirect:1}});
    ensure(change.modifiedCount,'invalid_grant');
    return {access_token:access,token_type:'Bearer',expires_in:expires,refresh_token:refresh,scope};
  }
  async http(c:any){
    const base=origin(),path=c.path;
    const method=[register,token].includes(path)?'POST':'GET';
    if(c.method!==method){c.set('Allow',method);c.status=405;return;}
    if(path===serverPath){
      c.body={issuer:base,authorization_endpoint:base+authorize,token_endpoint:base+token,registration_endpoint:base+register,
        scopes_supported:scopes,response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token'],
        token_endpoint_auth_methods_supported:['none'],code_challenge_methods_supported:['S256'],authorization_response_iss_parameter_supported:true};
    } else if(path===register){
      await this.access.limit('register:'+c.ip,30);
      const b=c.request.body;
      ensure(c.is('application/json') && b && Array.isArray(b.redirect_uris) && b.redirect_uris.length &&
        b.redirect_uris.length<=10 && b.redirect_uris.every(allowedRedirect) &&
        (!b.token_endpoint_auth_method || b.token_endpoint_auth_method==='none'),'invalid_client_metadata');
      const name=b.client_name??'MCP Client';
      ensure(typeof name==='string' && name.trim() && name.length<=80 && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name),'invalid_client_metadata');
      const client:Client={_id:randomUUID(),name:name.trim(),
        redirects:b.redirect_uris,expiresAt:after(180*86400)};
      await this.clients.insertOne(client);
      c.status=201;c.body={client_id:client._id,client_name:client.name,redirect_uris:client.redirects,token_endpoint_auth_method:'none',
        grant_types:['authorization_code','refresh_token'],response_types:['code']};
    } else if(path===authorize){
      await this.access.limit('authorize:'+c.ip,60);
      const q=c.query;
      ensure(typeof q.client_id==='string' && q.response_type==='code' && q.code_challenge_method==='S256' &&
        typeof q.code_challenge==='string' && /^[\w-]{43}$/.test(q.code_challenge) &&
        (!q.state||typeof q.state==='string'&&q.state.length<=1024) && q.resource===resource(),'invalid_request');
      const client=await this.clients.findOne({_id:q.client_id,expiresAt:{$gt:new Date()}});
      ensure(client && client.redirects.includes(q.redirect_uri) && allowedRedirect(q.redirect_uri),'invalid_client');
      const want=String(q.scope||scopes[0]).split(' ');
      ensure(want.every(v=>scopes.includes(v)) && want.includes('sms.read'),'invalid_scope');
      const cookie=browserCookie(),existing=c.cookies.get(cookie);
      const browser=existing && /^mcp_[\w-]{43}$/.test(existing)?existing:secret('mcp_');
      c.cookies.set(cookie,browser,{path:'/',httpOnly:true,sameSite:'lax',secure:base.startsWith('https:'),maxAge:600000});
      const request:Request={_id:secret('req_'),browserHash:digest(browser),audience:resource(),clientId:client._id,name:client.name,redirect:q.redirect_uri,state:q.state||'',
        challenge:q.code_challenge,write:want.includes('sms.write'),expiresAt:after(600)};
      await this.requests.insertOne(request);
      c.redirect(base+'/sms/agent?request='+request._id);
    } else if(path===token){
      await this.access.limit('token:'+c.ip,90);
      ensure(c.is('application/x-www-form-urlencoded') && c.request.body,'invalid_request');
      c.body=await this.exchange(c.request.body);
    } else c.body={resource:resource(),authorization_servers:[base],scopes_supported:scopes,bearer_methods_supported:['header']};
  }
}