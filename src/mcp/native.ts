// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { DomainModel, PERM } from 'hydrooj';
import { Access, ensure } from './access';

export const statuses:Record<number,string>={0:'WAIT',1:'AC',2:'WA',3:'TLE',4:'MLE',5:'OLE',6:'RE',7:'CE',8:'SE',9:'IGN',10:'ERR',11:'HK',20:'RUN',21:'COMP',22:'WAIT',30:'IGN',31:'FE'};

export function nativeAccess(a:Access){
  return async function native(actor:number,id:string,permission:bigint){
    // Re-resolve the domain role instead of inheriting a cached web session's scope.
    const user=await a.db.collection<{_id:number;priv:number}>('user').findOne({_id:actor},{projection:{priv:1}});
    ensure(user,'账号不可用',403);
    const current=await DomainModel.getDomainUser(id,user),mask=current.perm??0n;
    const has=(p:bigint)=>(mask&p)===p;
    ensure(has(PERM.PERM_VIEW)&&has(permission),'缺少 Hydro 子域操作权限',403);
    return has;
  };
}
