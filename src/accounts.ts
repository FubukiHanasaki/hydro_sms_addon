import { pinyin } from 'pinyin-pro';
import type { Db } from 'mongodb';
import { SmsError } from './types';

export function normalizeUsernamePrefix(value:unknown) {
  if(value===undefined)return '';
  if(typeof value!=='string'||!/^[A-Za-z0-9_-]{0,16}$/.test(value.trim()))throw new SmsError(400,'用户名统一前缀最多 16 位，只能包含英文字母、数字、下划线或连字符');
  return value.trim();
}
export function usernameBase(name: string, prefix='') {
  prefix=normalizeUsernamePrefix(prefix);
  const value = pinyin(name, { toneType: 'none', type: 'array', mode: 'surname', surname: 'head' }).join('')
    .toLowerCase().replace(/ü/g, 'v').replace(/[^a-z0-9]/g, '');
  if (!value) throw new SmsError(400, '姓名无法生成拼音账号，请选择已有 Hydro UID');
  // Initial passwords equal usernames, so generated names must also satisfy
  // Hydro's six-character password minimum.
  const combined=prefix+value;
  return combined.length < 6 ? `${combined.padEnd(5, '0')}1` : combined.slice(0, 27);
}
export interface CreatedAccount { uid: number; username: string; activationPending?:boolean }
export function activationPoolChoice(value:unknown, fallback=true) {
  if(value===undefined)return fallback;
  if(typeof value!=='boolean')throw new SmsError(400,'激活池选项无效');
  return value;
}
export interface AccountGateway { provision(name: string, requestKey: string, preferredUsername?: string, joinActivationPool?:boolean): Promise<CreatedAccount> }
export class HydroAccounts implements AccountGateway {
  constructor(private db: Db, private createUser: (mail: string, username: string, password: string, joinActivationPool?:boolean) => Promise<number>) {}
  async provision(name: string, requestKey: string, preferredUsername?: string, joinActivationPool?:boolean): Promise<CreatedAccount> {
    const pending=activationPoolChoice(joinActivationPool,!!(await this.db.collection('sms_activation_control').findOne({_id:'global' as any}))?.enabled);
    const users = this.db.collection<{ _id: number; uname: string; unameLower: string; mailLower: string }>('user');
    // A stable internal email lets a retried/parallel request recover the same
    // account if Hydro committed it before the student record was written.
    const mail = `sms-${requestKey}@accounts.invalid`;
    const receipt=async(user:{_id:number;uname:string})=>{
      // Also repair enrollment after Hydro committed the user but pool storage failed.
      if(pending)await this.db.collection('sms_activation_accounts').updateOne({_id:user._id as any},{$setOnInsert:{status:'pending',originalUsername:user.uname,createdAt:new Date()}},{upsert:true});
      const state=await this.db.collection('sms_activation_accounts').findOne({_id:user._id as any});
      return {uid:user._id,username:user.uname,...state&&state.status!=='active'?{activationPending:true}:{}};
    };
    const recover = async () => {
      const user = await users.findOne({ mailLower: mail });
      if (user) await this.db.collection('domain.user').updateOne({ uid: user._id, domainId: 'system' }, { $set: { join: true } }, { upsert: true });
      return user ? receipt(user) : null;
    };
    const existing = await recover();
    if (existing) return existing;
    const base = preferredUsername || usernameBase(name);
    if (base.length < 6 || base.length > 31) throw new SmsError(409, '预览用户名不满足初始密码长度要求，请重新预览；未完成批次请由管理员核对');
    for (let suffix = 0; suffix < 10000; suffix++) {
      const username = suffix ? `${base}${suffix}` : base;
      if (await users.findOne({ unameLower: username.toLowerCase() }, { projection: { _id: 1 } })) { if (preferredUsername) throw new SmsError(409, '预览用户名已被占用'); continue; }
      try {
        const uid=await this.createUser(mail,username,username,pending);
        return receipt({_id:uid,uname:username});
      } catch (error) {
        const account = await recover();
        if (account) return account;
        if (preferredUsername && ((error as {code?:number}).code === 11000 || (error as Error).name === 'UserAlreadyExistError')) throw new SmsError(409, '预览用户名已被占用');
        if ((error as { name?: string }).name !== 'UserAlreadyExistError' && (error as { code?: number }).code !== 11000) throw error;
      }
    }
    throw new SmsError(409, '同名账号过多，请选择已有 Hydro UID');
  }
}
