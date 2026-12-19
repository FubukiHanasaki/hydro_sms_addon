// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { workspace } from './workspace';
import { domains as domainTools } from './domains';
import { reportTools } from './reports';
import { social } from './social';
import { competition } from './competition';
import { workspaceVector } from './vector-workspace';
import type { TeacherService } from '../teachers';
import type { AcademicService } from '../academic';
import type { TeachingService } from '../teaching';
import type { StudentImportService } from '../student-import';
import type { ExamService } from '../exams';
import type { RatingService } from '../rating';
import { readFilter } from '../access';
import { BASIC_FIELDS } from '../types';
import { Access, ensure, inScope } from './access';
import { arr, choice, domain, flag, num, obj, Registry, str, type Args, type Tool } from './registry';
import { homeworkTools } from './homework';
import { judgeTools } from './judge';
import { trainingTools } from './training';
import { paperTools } from './paper';
import { officeTools } from './office';
import { adminTools } from './admin';
import { communityTools } from './community';
import { vectorTools } from './vector';
import { profilesTools } from './profiles';
import { transferTools } from './transfer';
import { bankTools } from './bank';
import { contestTools } from './contests';

export interface Services {
  materials:import('../domain-materials').DomainMaterials;
  accounts:import('../account-management').AccountManagement;
  activation:import('../activation').ActivationService;
  bulk:import('../bulk').BulkService;
  scheduleBatches:import('../schedule-batch').ScheduleBatchService;
  attendanceImports:import('../attendance-import').AttendanceImportService;
  memberImports:import('../member-import').MemberImportService;
  exports:import('../exports').ExportService;
  teachers:TeacherService; academic:AcademicService; teaching:TeachingService; exams:ExamService;
  studentImport:StudentImportService; rating:RatingService;
}
const name=str('姓名',80), uid=num('Hydro UID'), version=num('当前资料版本，新建填 0',0);
const q=str('搜索词',80),page=num('页码',1,100000),id=str('资料 ID',200);
const basic=obj({name,gender:choice('男','女','未填写'),grade:str('年级'),school:str('学校'),status:choice('在校','休学','离校'),
  currentStage:str('学习阶段'),enrollmentDate:str('入学日期 YYYY-MM-DD',10)},['name','status']);
const teacher=obj({name,gender:choice('男','女','未填写'),campus:str('校区',100),teacherNo:str('工号',80),status:choice('在职','离职')},['name','status']);
const requestId=str('稳定的幂等标识，8–80 位字母、数字、下划线或连字符',80);
const date=str('日期 YYYY-MM-DD',10),period={from:date,to:date},clock=str('北京时间 HH:mm',5);
const timing={date,start:clock,end:clock,teacherUid:uid,location:str('地点')};
const title=str('标题',100),remark=str('备注',1000);
const trimProfile=(v:any)=>({id:v.id,hydroUid:v.hydroUid,basic:v.basic,version:v.version});
const approval=async(_actor:number,args:Args)=>args;

export function createRegistry(access:Access,s:Services){
  const {org,students}=access;
  const {teachers,academic,teaching,studentImport}=s;
  const tools:Record<string,Tool>={
    classes_list:{area:'classes',title:'查询班级',description:'列出本授权可读的班级与子域 ID。',scope:'list',permission:'classes.read',
      schema:obj({q,page}),async run(actor,b,g){
        const scope=await students.authorization.scope(actor,'classes.read');
        const rows=(await org.domainList(actor)).filter(d=>inScope(g,d._id) && (scope===null||scope.includes(d._id)) &&
          (!b.q||[d._id,d.name].join(' ').toLowerCase().includes(b.q.toLowerCase())));
        const start=((b.page||1)-1)*50;
        return {total:rows.length,classes:rows.slice(start,start+50).map(d=>({domainId:d._id,name:d.name}))};
      }},
    class_members:{area:'classes',title:'查询班级成员',description:'分页获取成员账号、角色及班级版本。',scope:'domain',permission:'classes.read',
      schema:domain({q,page}),async run(actor,b){
        const roster=await org.domainMembers(actor,b.domainId,b.q,b.page);
        return {version:(await org.metadata(b.domainId))?.version??0,total:roster.total,
          members:roster.members.map((m:any)=>({uid:m.uid,username:m.username,kind:m.kind}))};
      }},
    class_membership:{area:'classes',title:'调整成员与任课教师',description:'加入、移除成员或设置任课教师。先查询班级版本。',scope:'domain',permission:'classes.members',write:true,
      schema:domain({uid,version,joined:flag('是否加入'),kind:choice('student','member','teacher'),roleOnly:flag('只修改已有成员的身份')},['uid','version','joined','kind']),
      preview:approval,run:(actor,{domainId,...values})=>org.domainMembership(actor,domainId,values)},
    students_list:{area:'students',title:'查询学生',description:'按班级、姓名或用户名查询学生基本档案，不含联系方式。',scope:'domain',permission:'students.read',
      schema:domain({q,page,school:str('学校',160),grade:str('年级'),status:choice('在校','休学','离校')}),
      run:(actor,b)=>students.list(actor,b.q,b.page,b.status,{domainId:b.domainId,grade:b.grade,school:b.school})},
    student_create:{area:'students',title:'新建学生档案',description:'为已有 Hydro 账号创建并绑定档案。需要全局授权。',scope:'global',permission:'students.create',write:true,
      schema:obj({hydroUid:uid,basic},['hydroUid','basic']),preview:approval,async run(actor,b){return trimProfile(await students.create(actor,b));}},
    student_update:{area:'students',title:'修改学生基本资料',description:'按档案 ID 和版本更新。只提交要修改的字段。',scope:'domain',permission:'students.write',write:true,
      schema:domain({id,version,changes:obj(basic.properties)},['id','version','changes']),async run(actor,b,g){
        ensure(Object.keys(b.changes).length,'请填写修改内容');
        const policy=await students.studentPolicy(actor);
        const row=await students.students.findOne({$and:[{_id:b.id},readFilter(policy,actor)]},
          {projection:{hydroUid:1,basic:1}});
        ensure(row?.hydroUid && await org.joined(b.domainId,row.hydroUid),'该学生不存在或不在可操作范围',403);
        if(g.domains!=='*'){
          const memberships=await access.db.collection('domain.user').distinct('domainId',{uid:row.hydroUid,join:true,domainId:{$ne:'system'}});
          ensure(memberships.every(d=>inScope(g,d)),'该学生还属于未授权班级',403);
        }
        return trimProfile(await students.update(actor,b.id,{version:b.version,basic:{...row.basic,...b.changes}}));
      }},
    students_import:{area:'students',title:'批量导入学生',description:'按姓名和基本资料预览批量建档，自动跳过未选行。需要全局授权。',scope:'global',permission:'students.import',write:true,
      schema:obj({rows:arr(basic,200)},['rows']),async preview(actor,b){
        const p=await studentImport.preview(actor,{filename:'Agent.csv',headers:[...BASIC_FIELDS],mapping:Object.fromEntries(BASIC_FIELDS.map((k,i)=>[k,i])),
          rows:b.rows.map((r:any,i:number)=>({row:i+2,errors:[],values:BASIC_FIELDS.map(k=>r[k]??'')}))});
        return {id:p.id,counts:p.counts,selected:p.selected,items:p.items?.map(r=>({row:r.row,kind:r.kind,selected:r.selected,basic:r.basic,reason:r.reason}))};
      },async run(actor,b,g,p){const result=await studentImport.execute(actor,p.id);return {id:p.id,status:result.status,done:result.done};}},
    teachers_list:{area:'teachers',title:'查询教师',description:'查询教师基本信息和任课班级。需要全局授权。',scope:'global',permission:'teachers.read',
      schema:obj({q,page,status:choice('在职','离职','待建档')}),run:(actor,b)=>teachers.list(actor,b.q,b.status,b.page)},
    teacher_create:{area:'teachers',title:'创建教师档案',description:'为已有账号创建教师档案。',scope:'global',permission:'teachers.create',write:true,
      schema:obj({hydroUid:uid,requestId,basic:teacher},['hydroUid','requestId','basic']),preview:approval,
      async run(actor,b){return trimProfile(await teachers.save(actor,{...b,version:0}));}},
    teacher_update:{area:'teachers',title:'修改教师档案',description:'更新指定版本的教师基本信息，需完整资料。',scope:'global',permission:'teachers.update',write:true,
      schema:obj({id,hydroUid:uid,requestId,version,basic:teacher},['id','hydroUid','requestId','version','basic']),preview:approval,
      async run(actor,{id,...values}){return trimProfile(await teachers.save(actor,values,id));}},
    schedule_list:{area:'schedules',title:'查询课表',description:'按班级、起止日期查询课次和计划。最多 93 天。',scope:'domain',permission:'schedules.read',
      schema:domain(period),async run(actor,b){const {plans,lessons,period}=await teaching.overview(actor,b.domainId,b.from,b.to);return {period,plans,lessons};}},
    schedule_save:{area:'schedules',title:'新增或修改排课',description:'指定日期范围及每周时段，weekday 从周一 1 到周日 7。修改时需 id 和版本。',scope:'domain',permission:'schedules.read',requiresAny:['schedules.create','schedules.update'],write:true,
      schema:domain({id,version,requestId,title,...period,teacherUid:uid,location:timing.location,remark,status:choice('active','draft','paused'),
        slots:arr(obj({id,weekday:num('星期',1,7),start:clock,end:clock},['weekday','start','end']),14)},
        ['version','requestId','title','teacherUid','from','to','slots','status']),
      async preview(actor,{domainId,...values}){return {...values,...await teaching.savePlan(actor,domainId,{...values,preview:true}),domainId};},
      run:(actor,{domainId,...values},g,p)=>teaching.savePlan(actor,domainId,{...values,previewToken:p.previewToken})},
    lesson_change:{area:'schedules',title:'调课或停复课',description:'提供课次 ID、版本和操作。调课需提供新日期、时间和教师。',scope:'domain',permission:'schedules.adjust',write:true,
      schema:domain({id,version:str('课次版本，取自 schedule_list'),...timing,reason:str('原因',500),action:choice('adjust','cancel','restore')},['id','version','action']),
      run:(actor,{domainId,id,...values})=>teaching.changeLesson(actor,domainId,id,values)},
    courses_list:{area:'courses',title:'查询课程和出勤',description:'查询班级实际课程和考勤汇总，最多 93 天。',scope:'domain',permission:'courses.read',
      schema:domain(period),async run(actor,b){
        const {courses,attendance,period}=await teaching.overview(actor,b.domainId,b.from,b.to);
        // Avoid exposing the linked exam and snapshots of other modules.
        return {period,attendance,courses:courses.map(({_id,date,start,end,title,teacherUid,location,content,version,attendance})=>({
          _id,date,start,end,title,teacherUid,location,content,version,
          attendance:attendance.map(({uid,status,expectation})=>({uid,status,expectation})),
        }))};
      }},
    course_roster:{area:'courses',title:'查询应到学生',description:'按日期获取考勤名单和版本。',scope:'domain',permission:'courses.read',requiresAny:['courses.create','courses.update'],
      schema:domain({date},['date']),run:(actor,b)=>teaching.courseRoster(actor,b.domainId,b.date)},
    course_save:{area:'courses',title:'登记课程和考勤',description:'登记实际课程和完整考勤名单。新建时版本为 0，修改时提供 id。',scope:'domain',permission:'courses.read',requiresAny:['courses.create','courses.update'],write:true,
      schema:domain({id,version,requestId,...timing,title,content:str('课程内容',3000),remark,examId:str('模拟赛 ID',24),lessonId:id,lessonVersion:str('课次版本，取自 schedule_list'),rosterVersion:version,
        attendance:arr(obj({uid,status:choice('到课','迟到','请假','旷课',''),remark},['uid','status']),1000,0)},
        ['requestId','version','date','start','end','title','teacherUid','attendance']),
      async run(actor,{domainId,...values},g){
        if(values.lessonId)ensure(g.modules.includes('schedules')&&await students.authorization.can(actor,'schedules.read',[domainId]),
          '关联课次需排课模块授权与课表查看权限',403);
        const members=new Set((await org.classDetail(actor,domainId)).students.map(r=>r.hydroUid));
        if(!values.attendance.every((r:any)=>members.has(r.uid))){
          ensure(g.modules.includes('office')&&g.domains==='*','班外学生需要全部范围和批量教务授权',403);
          await students.authorization.require(actor,'courses.roster',[domainId]);
        }
        const linking=!!values.examId;
        if(values.id){
          const old=await teaching.records.findOne({_id:values.id,domainId,version:values.version});
          ensure(old,'课程不存在或已变化，请重新读取',409);
          // Saving attendance must not clear unrelated information omitted by the client.
          for(const key of ['location','content','remark','examId'] as const)values[key]??=old[key];
          const prior=new Map(old.attendance.map(entry=>[entry.uid,entry.remark]));
          for(const entry of values.attendance)entry.remark??=prior.get(entry.uid)??'';
        }
        if(linking){
          ensure(g.modules.includes('exams')&&g.modules.includes('office'),'新增关联需要模拟赛和批量教务授权',403);
          const e=await s.exams.exams.findOne({contestId:values.examId,classIds:domainId});
          ensure(e&&inScope(g,e.domainId)&&e.classIds.every(id=>inScope(g,id))&&await students.authorization.can(actor,'exams.read',e.classIds),'请核对关联比赛权限',403);
        }
        return teaching.saveCourse(actor,domainId,values);
      }},
    academic_report:{area:'reports',title:'生成教务报表',description:'按班级汇总课次、出勤与异常情况。',scope:'domain',permission:'reports.read',
      schema:domain({...period,page}),async run(actor,b){
        const {classes,teachers,...report}=await academic.board(actor,{classId:b.domainId,from:b.from,to:b.to,page:b.page});
        return report;
      }},
    ...judgeTools(access,s),
    ...trainingTools(access),
    ...paperTools(access,s),
    ...officeTools(access,s),
    ...adminTools(access,s),
    ...communityTools(access),
    ...vectorTools(access),
    ...workspaceVector(access),
    ...competition(access,s),
    ...social(access,s),
    ...reportTools(access,s),
    ...domainTools(access),
    ...workspace(access),
    ...profilesTools(access,s),
    ...transferTools(access),
    ...bankTools(access),
    ...contestTools(access,s),
    ...homeworkTools(access),
  };
  tools.class_member_import.reject=(actor,b,g,p)=>s.memberImports.cancel(actor,b.domainId,p.internalTicket);
  for(const [name,t] of Object.entries(tools)){
    if(name==='homework_settings'||name==='homework_claim')t.modules=['homework'];
    if(t.area==='office'&&name.startsWith('rating_'))t.modules=['rating'];
    if(name==='contest_join')t.modules=['exams'];
    if(t.schema.required?.includes('fileId')||name.endsWith('_download')||name.endsWith('_attachments')||name.endsWith('_attachment_save')||name==='admin_export')t.modules=[...new Set<import('./access').Area>([...(t.modules||[]),'files'])];
  }
  return new Registry(access,tools);
}