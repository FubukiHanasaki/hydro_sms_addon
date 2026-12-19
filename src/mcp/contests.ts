// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { ObjectId } from 'mongodb';
import { ContestModel, PERM, ProblemModel, UserModel } from 'hydrooj';
import { Access, digest, ensure, inScope, type Grant } from './access';
import { arr, choice, domain, flag, num, obj, str, type Args, type Tool } from './registry';
import { type Services } from './tools';
import { nativeAccess, statuses } from './native';
import { DIFFICULTIES } from '../rating-core';
import { ImportService } from '../offline-judge/service';
import { HydroGateway } from '../offline-judge/gateway';
import { SmsError } from '../types';
import { take } from './files';
import { operations } from './operations';
import { text } from '../validation';

const contestId=str('比赛 ID，24 位十六进制',24),page=num('页码',1,10000),q=str('关键词',80);
const contest=()=>domain({contestId},['contestId']);
const batchId=str('离线批次 ID',24),revision=num('当前批次版本');
const pid=num('题目数字 ID'),title=str('标题',100),content=str('Markdown 正文',50000);
const fullScope=(g:Grant,e:{domainId:string;classIds:string[]})=>inScope(g,e.domainId)&&e.classIds.every(id=>inScope(g,id));
export function contestTools(a:Access,{exams,rating}:Services):Record<string,Tool>{
  const native=nativeAccess(a);
  const offline=new ImportService(a.db,new HydroGateway(a.db,exams));
  async function check(actor:number,b:Args,g:Grant){
    await exams.requireReady();
    await native(actor,b.domainId,PERM.PERM_VIEW_CONTEST);
    const e=await exams.model(actor,b.domainId,b.contestId);
    ensure(fullScope(g,e)&&await a.students.authorization.can(actor,'exams.read',e.classIds),'比赛关联班级超出授权范围',403);
    return e;
  }
  async function offlineCheck(actor:number,b:Args,g:Grant){
    await check(actor,b,g);
    ensure(await exams.canUpload(actor,b.domainId,b.contestId),'需要任课教师或插件管理员权限',403);
  }
  async function batch(actor:number,b:Args,g:Grant){
    const job=await offline.job(actor,b.domainId,b.batchId);
    await offlineCheck(actor,{domainId:b.domainId,contestId:job.contestId},g);
    ensure(job.state!=='preview'||job.actor===actor,'只能操作本人的预览',403);
    const data=await offline.view(actor,b.domainId,b.batchId);
    return data;
  }
  async function problem(actor:number,b:Args){
    const has=await native(actor,b.domainId,PERM.PERM_VIEW_PROBLEM);
    const p=await ProblemModel.get(b.domainId,b.pid);
    ensure(p && p.domainId===b.domainId && (!p.hidden||p.owner===actor||has(PERM.PERM_VIEW_PROBLEM_HIDDEN)),'题目不存在或不可见',404);
    return p;
  }
  async function createCheck(actor:number,b:Args){
    await native(actor,b.domainId,PERM.PERM_CREATE_CONTEST);
    await exams.requireReady();
    await exams.requireNative(actor,b.domainId,undefined,'exams.update');
    const begin=new Date(b.begin),end=new Date(b.end);
    ensure([b.begin,b.end].every(v=>/(?:Z|[+-]\d\d:\d\d)$/.test(v)) && begin>new Date() && end>begin,'请指定未来开赛时间、结束时间和时区');
    ensure(new Set(b.pids).size===b.pids.length,'题目不能重复');
    const problems=[];
    for(const n of b.pids){
      const p=await problem(actor,{domainId:b.domainId,pid:n});
      ensure(!p.hidden,'仅可选择已公开的题目');
      problems.push({pid:n,title:p.title});
    }
    return {...b,problems};
  }
  async function nativeContest(actor:number,domainId:string,id:string,g:Grant){
    const has=await native(actor,domainId,PERM.PERM_VIEW_CONTEST);
    ensure(/^[a-f0-9]{24}$/.test(id),'比赛 ID 无效');
    const e=await exams.exams.findOne({_id:exams.key(domainId,id)});
    if(e)await check(actor,{domainId,contestId:id},g);
    const t=await exams.native(actor,{domainId,contestId:id});
    if(t.assign?.length && t.owner!==actor && !t.maintainer?.includes(actor) && !has(PERM.PERM_VIEW_HIDDEN_CONTEST)){
      const groups=await UserModel.listGroup(domainId,actor);
      ensure(groups.some(group=>t.assign.includes(group.name)),'比赛不可见',404);
    }
    return t;
  }
  const mapping=obj({people:arr(obj({folder:str('选手目录'),uid:num('UID')},['folder','uid']),500),
    problems:arr(obj({folder:str('题目目录'),pid},['folder','pid']),500),
    files:arr(obj({path:str('包内完整路径',240),include:flag('是否导入')},['path','include']),500)});
  return {
    contest_join:operations(a,'personal').change('exams.read','本人报名比赛',{contestId,invitation:str('邀请码',64)},['contestId'],async(actor,b,g)=>{
      const t=await nativeContest(actor,b.domainId,b.contestId,g);
      await native(actor,b.domainId,PERM.PERM_ATTEND_CONTEST);
      ensure(t.rule!=='homework'&&t.endAt>new Date()&&(!t._code||t._code===b.invitation),'不可报名或邀请码不正确');
      ensure(!(await ContestModel.getStatus(b.domainId,t.docId,actor))?.attend,'已经参赛');
      return {view:{title:t.title,contestId:b.contestId},stamp:[t.beginAt,t.endAt,t.assign,t._code],execute:async()=>{
        await ContestModel.attend(b.domainId,t.docId,actor,{subscribe:1});return {saved:true};
      }};
    }),
    exams_list:{area:'exams',title:'查询模拟赛',description:'按班级查询可见模拟赛，按开赛时间倒序。',permission:'exams.read',scope:'domain',
      schema:domain({q,page}),async run(actor,b,g){
        const list=await exams.list(actor,{q:b.q,classId:b.domainId,page:b.page});
        const scope=await a.students.authorization.scope(actor,'exams.read');
        const rows=list.exams.filter(e=>fullScope(g,e)&&(!scope||e.classIds.every(id=>scope.includes(id))));
        const visible=new Set<string>();
        for(const id of new Set(rows.map(e=>e.domainId))){
          try{await native(actor,id,PERM.PERM_VIEW_CONTEST);visible.add(id);}
          catch(e){if(!(e instanceof SmsError)||e.status!==403)throw e;}
        }
        return {page:list.page,exams:rows.filter(e=>visible.has(e.domainId)).map(e=>({title:e.title,domainId:e.domainId,
          contestId:e.contestId,version:e.version,rule:e.rule,beginAt:e.beginAt,endAt:e.endAt,difficulty:e.difficulty,fullScore:e.fullScore,
          rated:e.rated,hidden:e.hidden,defaultAttend:e.defaultAttend}))};
      }},
    exam_standings:{area:'exams',title:'查询比赛成绩',description:'查询已结束的正式成绩、名次与各题得分，top 为 0 时列出全部（至多 500 人）。',permission:'exams.export',scope:'domain',
      schema:domain({contestId,top:num('前几名',0,500)},['contestId']),async run(actor,b,g){
        const exam=await check(actor,b,g);
        ensure(await a.students.authorization.can(actor,'exams.export',exam.classIds),'缺少关联班级的成绩导出权限',403);
        const result=await exams.standings(actor,b.domainId,b.contestId,b.top??0);
        return {title:result.title,total:result.total,problems:result.problems,rows:result.rows.map(({uid,name,rank,score,scores})=>({uid,name,rank,score,scores}))};
      }},
    exam_create:{area:'exams',title:'创建公开模拟赛',description:'为指定班级创建未计分的 OI 模拟赛，使用公开题目。时间为带时区的 ISO 8601。',permission:'exams.create',scope:'domain',write:true,
      schema:domain({title,content,begin:str('开赛时间',40),end:str('结束时间',40),pids:arr(pid,100),
        difficulty:choice(...DIFFICULTIES),defaultAttend:flag('为班级成员授予参赛资格')},['title','content','begin','end','pids']),
      preview:createCheck,async run(actor,b,g,p){
        const current=await createCheck(actor,b);
        ensure(JSON.stringify(current.problems)===JSON.stringify(p.problems),'题目已发生变化，请重新预览',409);
        const id=await ContestModel.add(b.domainId,text(b.title,100,'标题'),text(b.content,50000,'正文'),actor,'oi',new Date(b.begin),new Date(b.end),b.pids,false);
        try{await exams.save(actor,{domainId:b.domainId,contestId:String(id),classIds:[b.domainId],version:0,difficulty:b.difficulty||'CSP-J',
          rated:false,defaultAttend:b.defaultAttend??false});}
        catch{throw new SmsError(409,'已创建 Hydro 比赛 '+id+'，教务关联尚需在比赛页核对，请勿重复创建');}
        return {contestId:String(id)};
      }},
    exam_attendance:{area:'exams',title:'调整默认参赛资格',description:'调整本场公开模拟赛的默认参赛设置。版本来自模拟赛列表。',permission:'exams.update',scope:'domain',write:true,
      schema:domain({contestId,version:num('版本'),enabled:flag('默认参赛')},['contestId','version','enabled']),
      async preview(actor,b,g){await check(actor,b,g);return {...b,title:(await exams.detail(actor,b.domainId,b.contestId)).title};},
      async run(actor,b,g){
        const e=await check(actor,b,g),v=await exams.detail(actor,b.domainId,b.contestId);
        await exams.save(actor,{domainId:e.domainId,contestId:e.contestId,classIds:e.classIds,examType:e.examType,scope:e.scope,
          source:e.source,remark:e.remark,difficulty:v.difficulty,rated:v.rated,version:b.version,defaultAttend:b.enabled});
        return {saved:true};
      }},
    exam_delete:{area:'exams',title:'删除比赛',description:'预览删除影响，包括关联成绩和 Rating 重算。',permission:'exams.delete',scope:'domain',write:true,
      schema:contest(),async preview(actor,b,g){
        await check(actor,b,g);const preview=await exams.deletion.preview(actor,b.domainId,b.contestId);
        ensure('changes' in preview,'比赛已经删除',409);
        const {changes,...result}=preview;
        ensure(!result.published||g.domains==='*','已结算比赛需全局授权',403);return result;
      },async run(actor,b,g,p){
        await check(actor,b,g);
        await exams.deletion.confirm(actor,b.domainId,b.contestId,{id:p.id,title:p.title,acknowledgeRatingChanges:true});
        return {deleted:true};
      }},
    rating_board:{area:'rating',title:'查询班级 Rating',description:'查询本班当前 Rating 排名，保留匿名规则。',scope:'domain',permission:'classes.read',
      schema:domain({q,page}),async run(actor,b){
        await native(actor,b.domainId,PERM.PERM_VIEW_RANKING);
        await a.org.ratingScope(actor,b.domainId,b.domainId);
        return rating.publicBoard(b.domainId,b.q,b.page,'all','','',actor);
      }},
    rating_history:{area:'rating',title:'查询 Rating 变化',description:'查询账号历史变化，跨班级数据需要全局授权。',scope:'global',permission:'classes.read',
      schema:obj({uid:num('UID'),page},['uid']),async run(actor,b){
        await native(actor,'system',PERM.PERM_VIEW_RANKING);return rating.visibleHistory(actor,b.uid,b.page);
      }},
    rating_review:{area:'rating',title:'核验与发布 Rating',description:'核验后直接发布或重新结算，仅插件管理员可调用。',scope:'global',permission:'exams.review',write:true,
      schema:contest(),async preview(actor,b,g){
        await check(actor,b,g);
        const {participants,...preview}=await rating.reviewPreview(actor,b.domainId,b.contestId);return preview;
      },async run(actor,b,g,p){await check(actor,b,g);await rating.reviewConfirm(actor,p.id);return {published:true};}},
    hydro_contests:{area:'native',title:'查询 Hydro 原生比赛',description:'列出子域内可见比赛，包含未关联教务的原生比赛。',scope:'domain',permission:'exams.read',
      schema:domain({q,page}),async run(actor,b,g){
        const has=await native(actor,b.domainId,PERM.PERM_VIEW_CONTEST);
        const groups=(await UserModel.listGroup(b.domainId,actor)).map(group=>group.name);
        const filter:any={rule:{$in:Object.keys(ContestModel.RULES).filter(r=>!ContestModel.RULES[r].hidden)},
          ...has(PERM.PERM_VIEW_HIDDEN_CONTEST)?{}:{$or:[{owner:actor},{maintainer:actor},{assign:{$exists:false}},{assign:{$size:0}},{assign:{$in:groups}}]},docId:{$nin:await exams.hiddenIds(actor,b.domainId)}};
        if(b.q)filter.title={$regex:a.org.pattern(b.q),$options:'i'};
        const rows=await ContestModel.getMulti(b.domainId,filter).sort({beginAt:-1}).skip(((b.page||1)-1)*20).limit(20)
          .project({docId:1,title:1,rule:1,beginAt:1,endAt:1}).toArray();
        const visible=[];
        for(const row of rows){
          try{await nativeContest(actor,b.domainId,String(row.docId),g);}
          catch(e){if(e instanceof SmsError && [403,404].includes(e.status))continue;throw e;}
          visible.push({contestId:String(row.docId),title:row.title,rule:row.rule,beginAt:row.beginAt,endAt:row.endAt});
        }
        return {contests:visible};
      }},
    hydro_contest:{area:'native',title:'读取 Hydro 比赛详情',description:'查询可见比赛的说明、赛制、时间和题数，不返回邀请码或未公开的题目。',scope:'domain',permission:'exams.read',
      schema:contest(),async run(actor,b,g){
        const t=await nativeContest(actor,b.domainId,b.contestId,g);
        return {contestId:b.contestId,title:t.title,content:t.content,rule:t.rule,beginAt:t.beginAt,endAt:t.endAt,
          problemCount:t.pids.length,invitationRequired:!!t._code};
      }},
    hydro_problem:{area:'problems',title:'读取 Hydro 题目详情',description:'按数字 ID 查询可见题目正文，不包含题解、测试数据和附件。',scope:'domain',permission:'classes.read',
      schema:domain({pid},['pid']),async run(actor,b){
        const p=await problem(actor,b);
        ensure(!p.reference,'引用题请在来源子域中查询');
        return {pid:p.docId,label:p.pid,title:p.title,content:p.content,tags:p.tag,difficulty:p.difficulty,hidden:!!p.hidden};
      }},
    hydro_records:{area:'native',title:'查询提交及评测状态',description:'默认查询普通练习记录。比赛记录需指定 contestId。按 rid 可跟踪单条记录，不返回代码或测试点。',scope:'domain',permission:'classes.read',
      schema:domain({contestId,uid:num('提交者 UID'),pid,rid:str('记录 ID',24),page}),async run(actor,b,g){
        const has=await native(actor,b.domainId,PERM.PERM_VIEW_PROBLEM);
        ensure(b.uid===actor || has(PERM.PERM_VIEW_RECORD),'仅可查询本人的提交记录',403);
        const filter:any={domainId:b.domainId,contest:null,smsDeletedContest:{$exists:false},offlineSuperseded:{$exists:false},
          smsCorrection:{$exists:false},offlineCorrection:{$exists:false}};
        if(b.contestId){
          ensure(await a.students.authorization.can(actor,'exams.read',[b.domainId]),'没有比赛查看权限',403);
          const t=await nativeContest(actor,b.domainId,b.contestId,g);
          const show=b.uid===actor?ContestModel.canShowSelfRecord:ContestModel.canShowRecord;
          ensure(!t.allowTeam && ContestModel.canShowScoreboard.call({},t,false) && show.call({},t,false),'当前比赛尚未开放成绩或提交记录',403);
          filter.contest=new ObjectId(b.contestId);
        }
        if(b.rid){ensure(/^[a-f0-9]{24}$/.test(b.rid),'评测记录 ID 无效');filter._id=new ObjectId(b.rid);}
        if(b.uid)filter.uid=b.uid;
        if(b.pid)filter.pid=b.pid;
        const rows=await a.db.collection('record').find(filter,{projection:{uid:1,pid:1,status:1,score:1,lang:1,time:1,memory:1,judgeAt:1}})
          .sort({_id:-1}).skip(((b.page||1)-1)*30).limit(30).toArray();
        const visible=new Set<number>();
        for(const n of new Set(rows.map(r=>r.pid))){
          const p=await ProblemModel.get(b.domainId,n);
          if(p && (!p.hidden||p.owner===actor||has(PERM.PERM_VIEW_PROBLEM_HIDDEN)))visible.add(n);
        }
        return {records:rows.filter(r=>visible.has(r.pid)).map(({_id,...r})=>({...r,rid:String(_id),verdict:statuses[r.status]||'OTHER'}))};
      }},
    problems_list:{area:'problems',title:'检索题目',description:'检索当前子域公开题目，返回数字 ID、题号、标题、标签及难度。',scope:'domain',permission:'classes.read',
      schema:domain({q,page}),async run(actor,b){
        await native(actor,b.domainId,PERM.PERM_VIEW_PROBLEM);
        const filter:any={domainId:b.domainId,docType:10,hidden:{$ne:true}};
        if(b.q)filter.title={$regex:a.org.pattern(b.q),$options:'i'};
        const list=await a.db.collection('document').find(filter,{projection:{_id:0,docId:1,pid:1,title:1,tag:1,difficulty:1}})
          .sort({docId:-1}).skip(((b.page||1)-1)*30).limit(30).toArray();
        return {problems:list.map(({docId,pid,...rest})=>({pid:docId,label:pid,...rest}))};
      }},
    problem_create:{area:'problems',title:'创建题目草稿',description:'创建隐藏的题面草稿。用 problem_files 上传测试数据和配置，再用 problem_data 核对。',scope:'domain',permission:'problems.create',write:true,
      schema:domain({title,content,tags:arr(str('标签',40),20)},['title','content']),
      async run(actor,b){await native(actor,b.domainId,PERM.PERM_CREATE_PROBLEM);
        return {pid:await ProblemModel.add(b.domainId,'',text(b.title,100,'标题'),text(b.content,50000,'正文'),actor,b.tags||[],{hidden:true})};}},
    problem_edit:{area:'problems',title:'修改题面',description:'更新题目标题和正文，不改变测试数据或公开状态。',scope:'domain',permission:'problems.update',write:true,
      schema:domain({pid,title,content},['pid','title','content']),
      async preview(actor,b){
        const p=await problem(actor,b),has=await native(actor,b.domainId,PERM.PERM_VIEW_PROBLEM);
        ensure(!p.reference&&(has(PERM.PERM_EDIT_PROBLEM)||p.owner===actor&&has(PERM.PERM_EDIT_PROBLEM_SELF)),'题目不可编辑',403);
        return {...b,previousTitle:p.title,previousHash:digest(p.content),hidden:!!p.hidden,owner:p.owner};
      },
      async run(actor,b,g,p){
        const prev=await problem(actor,b),has=await native(actor,b.domainId,PERM.PERM_VIEW_PROBLEM);
        ensure(prev.title===p.previousTitle && prev.owner===p.owner && !!prev.hidden===p.hidden && digest(prev.content)===p.previousHash && !prev.reference && (has(PERM.PERM_EDIT_PROBLEM)||prev.owner===actor&&has(PERM.PERM_EDIT_PROBLEM_SELF)),'题目已变化或不可编辑',403);
        await ProblemModel.edit(b.domainId,b.pid,{title:text(b.title,100,'标题'),content:text(b.content,50000,'正文')});return {saved:true};
      }},
    offline_history:{area:'offline',title:'查询离线批次',description:'查询本场最近的离线导入与评测批次。',scope:'domain',permission:'exams.submit',schema:contest(),
      async run(actor,b,g){await offlineCheck(actor,b,g);return {batches:(await offline.history(actor,b.domainId,b.contestId)).filter(j=>j.state!=='preview'||j.actor===actor)};}},
    offline_results:{area:'offline',title:'查看评测结果',description:'按批次查看匹配、单题分数与状态，不返回源码。',scope:'domain',permission:'exams.submit',
      schema:domain({batchId},['batchId']),run:batch},
    offline_recover:operations(a,'offline').change('exams.submit','取消预览或恢复中断批次',{batchId,revision,action:choice('cancel','resume')},['batchId','revision','action'],async(actor,b,g)=>{
      const v=await batch(actor,b,g);
      ensure(v.revision===b.revision,'批次版本已变化');
      return {view:{...b,title:v.title,state:v.state},execute:async()=>{
        const job=await (b.action==='cancel'?offline.cancel:offline.resume).call(offline,actor,b.domainId,b.batchId,b.revision);
        return {id:job.id,state:job.state};
      }};
    }),
    offline_preview:{area:'offline',title:'上传离线代码包',description:'用 fileId（最多 10 MiB）或 ZIP 的 Base64 内容并预览，默认自动识别语言，不会正式导入。',scope:'domain',permission:'exams.submit',write:true,
      schema:domain({contestId,fileId:str('上传文件编号'),encoding:choice('auto','utf-8','gb18030','big5','utf-16le','utf-16be'),zipBase64:str('Base64 编码的 ZIP，原包最多 5 MiB',6990508),language:str('auto 或语言 ID',64)},['contestId']),
      async run(actor,b,g){
        await offlineCheck(actor,b,g);
        ensure(!!b.zipBase64!==!!b.fileId,'请提供一个代码包');
        if(b.fileId)return offline.preview(actor,b.domainId,b.contestId,(await take(a,g,b.fileId,10*1024*1024)).data,undefined,b.language||'auto',b.encoding||'auto',true);
        const bytes=Buffer.from(b.zipBase64,'base64');
        ensure(bytes.length<=5*1024*1024,'ZIP 超过 5 MiB，请改用 fileId 上传，最多 10 MiB');
        ensure(bytes.toString('base64')===b.zipBase64,'ZIP 编码错误');
        return offline.preview(actor,b.domainId,b.contestId,bytes,undefined,b.language||'auto',b.encoding||'auto',true);
      }},
    offline_match:{area:'offline',title:'调整选手与题目匹配',description:'按预览版本修正 UID、题号和勾选文件，返回新批次。',scope:'domain',permission:'exams.submit',write:true,
      schema:domain({batchId,revision,mapping,language:str('语言 ID',64)},['batchId','revision','mapping']),async run(actor,b,g){
        await batch(actor,b,g);
        const m=b.mapping;
        return offline.match(actor,b.domainId,b.batchId,b.revision,{
          people:Object.fromEntries((m.people||[]).map((x:any)=>[x.folder,x.uid])),
          problems:Object.fromEntries((m.problems||[]).map((x:any)=>[x.folder,x.pid])),
          files:Object.fromEntries((m.files||[]).map((x:any)=>[x.path,x.include]))},b.language);
      }},
    offline_submit:{area:'offline',title:'正式导入离线成绩',description:'按指定预览版本直接导入并开始评测，可能覆盖已有成绩。',scope:'domain',permission:'exams.submit',write:true,
      schema:domain({batchId,revision},['batchId','revision']),async preview(actor,b,g){
        const v=await batch(actor,b,g);
        ensure(v.state==='preview'&&v.revision===b.revision&&!v.needsMatch&&!v.rows.some(r=>!r.excluded&&r.errors.length),'预览已变化或存在匹配错误',409);
        return {title:v.title,contestId:v.contestId,batchId:b.batchId,overwrite:v.overwrite,participants:v.participants,submissions:v.rows.filter(r=>!r.excluded)
          .map(r=>({uid:r.uid,username:r.username,pid:r.pid,file:r.file,language:r.language,blank:r.blank,hash:r.hash}))};
      },async run(actor,b,g,p){await batch(actor,b,g);const r=await offline.confirm(actor,b.domainId,b.batchId,b.revision,p.overwrite.required);
        return {id:r.id,state:r.state};}},
  };
}