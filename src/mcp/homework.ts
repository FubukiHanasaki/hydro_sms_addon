// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { ObjectId } from 'mongodb';
import { ContestModel, PERM, ProblemModel, RecordModel, SettingModel, StorageModel, UserModel } from 'hydrooj';
import { resources } from './resources';
import { operations } from './operations';
import { NameService } from '../names';
import { zonedInstant } from '../validation';
import { Access, digest, ensure } from './access';
import { nativeAccess, statuses } from './native';
import { arr, choice, domain, flag, num, obj, str, type Args, type Tool } from './registry';

const homeworkId=str('作业 ID，24 位十六进制',24);
const page=num('页码，从 1 开始',1,10000);
const group=str('当前子域的分组名称',100);
const fields={
  title:str('作业标题',100),content:str('Markdown 作业说明',50000),
  pids:arr(num('本子域题目数字 ID'),100),
  assign:arr(group,100,0),
  beginAt:str('开始时间，带时区 ISO 8601。新建时省略表示确认后立即开始',40),
  deadline:str('正常截止时间，带时区 ISO 8601。修改时默认保留原补交时长',40),
  endAt:str('最终截止时间，带时区 ISO 8601。与正常截止相同表示不允许补交',40),
  penalties:arr(obj({afterHours:num('逾期满几小时生效',0,87600),percent:num('保留分数百分比',0,100)},
    ['afterHours','percent']),50,0),
};
const owns=(t:any,actor:number)=>t.owner===actor||t.maintainer?.includes(actor);
const info=(t:any)=>({
  homeworkId:String(t.docId),title:t.title,beginAt:t.beginAt,deadline:t.penaltySince,endAt:t.endAt,
  assign:t.assign||[],problemCount:t.pids.length,claimed:t.attend||0,
  state:Date.now()<+t.beginAt?'upcoming':Date.now()>=+t.endAt?'closed':Date.now()>=+t.penaltySince?'late':'open',
});
const selection=(b:Args)=>b.assign?.length?b.assign:'整个子域';
function penalties(input:{afterHours:number;percent:number}[]){
  const rules:Record<string,number>={};
  for(const {afterHours,percent} of input){
    ensure(!Object.hasOwn(rules,afterHours),'补交计分规则的时间不能重复');
    rules[afterHours]=percent/100;
  }
  return rules;
}
function penaltyList(rules:Record<string,number>){
  return Object.entries(rules).map(([hours,c])=>({afterHours:Number(hours),percent:Number((c*100).toFixed(6))}));
}
function metadata(t:any){
  return {...info(t),content:t.content,pids:t.pids,penalties:penaltyList(t.penaltyRules||{})};
}

export function homeworkTools(a:Access):Record<string,Tool>{
  const native=nativeAccess(a);
  const view=(actor:number,id:string)=>native(actor,id,PERM.PERM_VIEW_HOMEWORK);
  async function load(actor:number,b:Args){
    const has=await view(actor,b.domainId);
    ensure(/^[a-f\d]{24}$/i.test(b.homeworkId),'作业 ID 无效');
    const t=await ContestModel.getMulti(b.domainId,{rule:'homework',docId:new ObjectId(b.homeworkId)}).next();
    ensure(t,'作业不存在或不可见',404);
    if(t.assign?.length&&!owns(t,actor)&&!has(PERM.PERM_VIEW_HIDDEN_HOMEWORK)){
      const groups=await UserModel.listGroup(b.domainId,actor);
      ensure(groups.some(g=>t.assign.includes(g.name)),'作业不存在或不可见',404);
    }
    return {t,has};
  }
  async function list(actor:number,b:Args){
    const has=await view(actor,b.domainId);
    const filter:Args={rule:'homework'};
    if(!has(PERM.PERM_VIEW_HIDDEN_HOMEWORK)){
      const groups=(await UserModel.listGroup(b.domainId,actor)).map(g=>g.name);
      filter.$or=[{owner:actor},{maintainer:actor},{assign:{$size:0}},{assign:{$in:groups}}];
    }
    if(b.q)filter.title={$regex:a.org.pattern(b.q),$options:'i'};
    if(b.group)filter.assign=b.group;
    const rows=await ContestModel.getMulti(b.domainId,filter).sort({penaltySince:-1,endAt:-1,_id:-1})
      .skip(((b.page||1)-1)*20).limit(21).project({docId:1,title:1,assign:1,pids:1,attend:1,penaltySince:1,beginAt:1,endAt:1}).toArray();
    return {homework:rows.slice(0,20).map(info),hasMore:rows.length>20};
  }
  async function detail(actor:number,b:Args){
    const {t,has}=await load(actor,b);
    const visible=owns(t,actor)||has(PERM.PERM_VIEW_HOMEWORK_HIDDEN_SCOREBOARD)||
      Date.now()>=+t.endAt||Date.now()>=+t.beginAt&&(await ContestModel.getStatus(b.domainId,t.docId,actor))?.attend;
    if(!visible)return {...info(t),content:t.content};
    const problems=await Promise.all(t.pids.map(async(pid:number)=>{
      const p=await ProblemModel.get(b.domainId,pid);
      return {pid,title:p?.title,label:p?.pid};
    }));
    return {...metadata(t),problems};
  }

  async function prepare(actor:number,b:Args,operation:'create'|'update'|'delete'){
    const id=b.domainId;
    const {t,has}=operation==='create'?{t:null,has:await view(actor,id)}:await load(actor,b);
    ensure(has(!t?PERM.PERM_CREATE_HOMEWORK:owns(t,actor)?PERM.PERM_EDIT_HOMEWORK_SELF:PERM.PERM_EDIT_HOMEWORK),
      '缺少 Hydro 作业管理权限',403);
    const reference=t?{homeworkId:String(t.docId),claimed:t.attend||0}:{};
    if(operation==='delete'){
      const records=await a.db.collection('record').countDocuments({domainId:id,contest:t.docId});
      return {summary:{...reference,title:t.title,assignedTo:selection(t),records,files:t.files?.length||0,
        effect:'将删除作业、作业成绩和附件，保留提交记录并解除作业关联。',previousHash:digest(JSON.stringify([t,records]))}};
    }
    ensure(!t||Object.keys(fields).some(k=>Object.hasOwn(b,k)),'请指定需要修改的作业内容');
    const beginAt=b.beginAt?new Date(zonedInstant(b.beginAt,'开始时间')):t?.beginAt;
    const penaltySince=b.deadline?new Date(zonedInstant(b.deadline,'正常截止时间')):t.penaltySince;
    const endAt=b.endAt?new Date(zonedInstant(b.endAt,'最终截止时间')):
      new Date(+penaltySince+(t?+t.endAt-+t.penaltySince:0));
    ensure(+(beginAt??new Date())<+penaltySince&&+penaltySince<=+endAt,'开始时间须早于正常截止时间，最终截止不能早于正常截止');
    ensure(t||+endAt>Date.now(),'新作业的截止时间已过');
    const penaltyRules=b.penalties?penalties(b.penalties):t?.penaltyRules||{};
    const assign:string[]=b.assign??t?.assign??[];
    let assignedGroups:any[]=[];
    if(b.assign?.length){
      ensure(new Set(assign).size===assign.length,'分组不能重复');
      assignedGroups=await UserModel.listGroup(id,undefined,assign);
      ensure(assign.every(name=>assignedGroups.some(g=>g.name===name)),'分组不存在，请先查询本子域的作业分组');
    }
    const pids:number[]=b.pids??t.pids;
    ensure(new Set(pids).size===pids.length,'题目不能重复');
    const problems=[];
    if(b.pids){
      ensure(has(PERM.PERM_VIEW_PROBLEM),'缺少题目查看权限',403);
      for(const pid of pids){
        const p=await ProblemModel.get(id,pid);
        ensure(p&&p.domainId===id&&(!p.hidden||p.owner===actor||has(PERM.PERM_VIEW_PROBLEM_HIDDEN)),
          '题目不存在或不可见：'+pid,404);
        problems.push({pid,title:p.title,hidden:!!p.hidden});
      }
    }
    const title=b.title?.trim()??t.title,content=b.content??t.content;
    const payload={title,content,pids,assign,beginAt,penaltySince,endAt,penaltyRules};
    const summary={...reference,title,content,assignedTo:selection(payload),beginAt:beginAt??'确认后立即开始',
      deadline:penaltySince,endAt,penalties:penaltyList(penaltyRules),...(b.pids?{problems}:{pids}),
      ...t?{before:metadata(t)}:{},previousHash:digest(JSON.stringify([t,payload,problems,assignedGroups]))};
    return {payload,summary};
  }
  function mutation(operation:'create'|'update'|'delete',title:string,description:string,schema:Args):Tool{
    return {area:'homework',scope:'domain',permission:'homework.'+operation,write:true,title,description,schema,
      async preview(actor,b){return (await prepare(actor,b,operation)).summary;},
      async run(actor,b,g,approval){
        const id=b.domainId;
        return a.org.locked('mcp:homework:'+id+':'+(b.homeworkId||'new'),async verify=>{
          const {summary,payload}=await prepare(actor,b,operation);
          ensure(summary.previousHash===approval.previousHash,'作业、分组或题目已变化，请重新预览',409);
          await a.current(g);
          await verify();
          if(!payload){
            const tid=new ObjectId(b.homeworkId);
            const existing=await ContestModel.get(id,tid);
            ensure(existing.rule==='homework'&&digest(JSON.stringify([existing,summary.records]))===summary.previousHash,
              '作业已变化，请重新预览',409);
            await RecordModel.updateMulti(id,{contest:tid},undefined,undefined,{contest:''});
            await ContestModel.del(id,tid);
            if(existing.files?.length)await StorageModel.del(existing.files.map((f:any)=>'contest/'+id+'/'+tid+'/public/'+f.name),actor);
            return {homeworkId:b.homeworkId,deleted:true};
          }
          if(operation==='create'){
            const {title,content,pids,assign,beginAt,penaltySince,endAt,penaltyRules}=payload;
            const tid=await ContestModel.add(id,title,content,actor,'homework',beginAt??new Date(),endAt,pids,false,
              {assign,penaltySince,penaltyRules});
            return {homeworkId:String(tid),saved:true};
          }
          const tid=new ObjectId(b.homeworkId);
          await ContestModel.edit(id,tid,payload);
          if(b.pids||b.beginAt||b.deadline||b.endAt||b.penalties)await ContestModel.recalcStatus(id,tid);
          return {homeworkId:b.homeworkId,saved:true};
        });
      }};
  }

  async function progress(actor:number,b:Args){
    const {t,has}=await load(actor,b);
    ensure(has(PERM.PERM_VIEW_HOMEWORK_SCOREBOARD),'缺少作业成绩查看权限',403);
    ensure(owns(t,actor)||Date.now()>=+t.beginAt,'作业尚未开始',403);
    const id=b.domainId, names=new NameService(a.db);
    const [meta,domainDoc,staff]=await Promise.all([a.org.metadata(id),a.org.domain(id),names.staffIds()]);
    const excluded=new Set([...staff,domainDoc.owner,...meta?.teacherUids??[]]);
    const members:Args={domainId:id,join:true,uid:{$gt:0}};
    if(t.assign?.length){
      // Hydro also treats each UID as a single-member group.
      const groups=await UserModel.listGroup(id,undefined,t.assign);
      const individual=t.assign.filter((n:string)=>/^[1-9]\d*$/.test(n)).map(Number);
      members.uid.$in=[...new Set([...individual,...groups.flatMap(group=>group.uids)])];
    }
    const uids:number[]=(await a.db.collection('domain.user').distinct('uid',members))
      .filter(uid=>!excluded.has(uid)&&meta?.memberKinds?.[String(uid)]!=='teacher');
    const roster=await a.db.collection<{_id:number;uname:string}>('user')
      .find({_id:{$in:uids},priv:{$ne:0}},{projection:{uname:1}}).sort({_id:1}).toArray();
    const pids:number[]=t.pids;
    const stats=new Map(pids.map(pid=>[pid,{pid,attempts:0,submitted:0,accepted:0,wrong:0}]));
    const rows=new Map<number,any>();
    const cursor=ContestModel.getMultiStatus(id,{docId:t.docId,uid:{$in:roster.map(u=>u._id)}})
      .project({uid:1,attend:1,detail:1,'journal.pid':1,'journal.rid':1,'journal.status':1,penaltyScore:1,score:1});
    for await(const row of cursor){
      const counts=new Map<number,number>();
      let late=false;
      for(const entry of row.journal||[]){
        const stat=stats.get(entry.pid);
        if(!stat)continue;
        counts.set(entry.pid,(counts.get(entry.pid)||0)+1);
        if(+entry.rid.getTimestamp()>=+t.penaltySince)late=true;
        if(entry.status===2)stat.wrong++;
      }
      rows.set(row.uid,{claimed:!!row.attend,score:row.penaltyScore??0,rawScore:row.score??0,late,counts,detail:row.detail||{}});
    }
    const total=roster.length,offset=((b.page||1)-1)*20;
    const summary={total,claimed:0,submitted:0,submittedAll:0,completed:0,late:0,missing:0};
    const students=[];
    let matched=0;
    for(const {_id:uid,uname:username} of roster){
      const row=rows.get(uid);
      let accepted=0,submitted=0;
      const problems=pids.map(pid=>{
        const detail=row?.detail[pid],attempts=row?.counts.get(pid)||0;
        const stat=stats.get(pid)!;
        stat.attempts+=attempts;
        if(attempts){stat.submitted++;submitted++;}
        if(detail?.status===1){stat.accepted++;accepted++;}
        return {pid,attempts,verdict:detail?statuses[detail.status]||'OTHER':attempts?'WAIT':'NONE',
          score:detail?.penaltyScore??0,rawScore:detail?.score??0};
      });
      const complete=accepted===pids.length&&!!accepted;
      if(row?.claimed)summary.claimed++;
      if(submitted)summary.submitted++;else summary.missing++;
      if(submitted&&submitted===pids.length)summary.submittedAll++;
      if(complete)summary.completed++;
      if(row?.late)summary.late++;
      const state=complete?'complete':submitted?'partial':row?.claimed?'unsubmitted':'unclaimed';
      if(b.uid&&uid!==b.uid||b.filter==='missing'&&submitted||b.filter==='incomplete'&&complete||
        b.filter==='complete'&&!complete||b.filter==='late'&&!row?.late)continue;
      if(matched++<offset||students.length>=20)continue;
      students.push({uid,username,state,late:!!row?.late,accepted,submitted,score:row?.score??0,rawScore:row?.rawScore??0,problems});
    }
    const percent=(n:number)=>total?Math.round(n*10000/total)/100:null;
    const problems=[...stats.values()].map(p=>({...p,notPassed:p.submitted-p.accepted,missing:total-p.submitted,
      acceptedPercent:percent(p.accepted)}));
    return {homeworkId:b.homeworkId,title:t.title,summary:{...summary,completedPercent:percent(summary.completed),
      submittedPercent:percent(summary.submitted)},problems,students,matched,hasMore:matched>offset+20};
  }

  const read={area:'homework',scope:'domain',permission:'homework.read'} as const;
  return {
    ...resources(a,'homework','homework.update','homeworkId','作业',async(u,b,g)=>{
      ensure(g.modules.includes('files'),'请授予文件传输权限',403);
      const {t,has}=await load(u,b);
      ensure(has(owns(t,u)?PERM.PERM_EDIT_HOMEWORK_SELF:PERM.PERM_EDIT_HOMEWORK),'缺少作业编辑权限',403);
      return {doc:t,save:v=>ContestModel.edit(b.domainId,t.docId,v)};
    }),
    homework_settings:operations(a,'office').change('homework.update','调整作业维护者、语言与计分',{homeworkId,maintainer:arr(num('维护者 UID'),30,0),
      langs:arr(str('语言 ID'),80,0),rated:flag('原生 Rated')},['homeworkId'],async(u,b,g)=>{
      ensure(g.modules.includes('homework'),'需要作业授权',403);
      const {t,has}=await load(u,b);
      ensure(has(owns(t,u)?PERM.PERM_EDIT_HOMEWORK_SELF:PERM.PERM_EDIT_HOMEWORK),'缺少作业编辑权限',403);
      const {domainId,homeworkId,...changes}=b;
      ensure(Object.keys(changes).length&&(!b.langs||b.langs.every((l:string)=>Object.hasOwn(SettingModel.langs,l))),'请选择设置并核对语言');
      for(const uid of b.maintainer||[])ensure(await a.org.joined(domainId,uid),'维护者不是子域成员');
      return {view:{homeworkId,title:t.title,changes},stamp:t,execute:async()=>{
        await ContestModel.edit(domainId,t.docId,changes);return {homeworkId,saved:true};
      }};
    }),
    homework_claim:operations(a,'personal').change('homework.read','本人领取作业',{homeworkId},['homeworkId'],async(u,b)=>{
      const {t,has}=await load(u,b);
      ensure(has(PERM.PERM_ATTEND_HOMEWORK)&&t.endAt>new Date()&&!(await ContestModel.getStatus(b.domainId,t.docId,u))?.attend,'已领取或不可领取');
      return {view:{...b,title:t.title,endAt:t.endAt},execute:async()=>{await ContestModel.attend(b.domainId,t.docId,u);return {saved:true};}};
    }),
    homework_list:{...read,title:'查询作业',description:'按正常截止时间倒序列出本子域可见的原生作业，每页 20 份。',
      schema:domain({q:str('标题关键词',80),group,page}),run:list},
    homework_detail:{...read,title:'查看作业详情',description:'查看作业说明、时间、补交计分、分组及当前可见的题目。',
      schema:domain({homeworkId},['homeworkId']),run:detail},
    homework_groups:{...read,title:'查看作业分组',description:'查询可分配作业的分组名称，不返回组员。',schema:domain({}),
      async run(actor,b){
        const has=await view(actor,b.domainId);
        const all=has(PERM.PERM_VIEW_HIDDEN_HOMEWORK)||has(PERM.PERM_CREATE_HOMEWORK)||has(PERM.PERM_EDIT_HOMEWORK);
        const groups=await UserModel.listGroup(b.domainId,all?undefined:actor);
        return {groups:groups.map(g=>g.name).filter(name=>!/^\d+$/.test(name))};
      }},
    homework_progress:{...read,permission:'homework.results',title:'查询作业学情',
      description:'按当前分组和子域成员统计，排除教职人员。整份统计含每题提交、通过、WA 次数。学生明细每页 20 人，missing 未提交，incomplete 未全 AC，late 有补交。分数按 Hydro 补交规则计算。',
      schema:domain({homeworkId,uid:num('学生 UID'),filter:choice('all','missing','incomplete','complete','late'),page},['homeworkId']),run:progress},
    homework_create:mutation('create','布置作业','在指定子域创建原生作业。assign 填分组名称数组，空数组表示整个子域。默认没有补交期。',
      domain(fields,['title','content','pids','assign','deadline'])),
    homework_update:mutation('update','修改作业','仅传需要修改的字段。assign 空数组改为全域，penalties 空数组清除扣分。调整时间或题目会重算作业成绩。',
      domain({homeworkId,...fields},['homeworkId'])),
    homework_delete:mutation('delete','删除作业','删除作业、作业成绩及附件，解除提交记录关联。',
      domain({homeworkId},['homeworkId'])),
  };
}
