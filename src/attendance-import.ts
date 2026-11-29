/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
import type { Db } from 'mongodb';
import { StudentService } from './service';
import { OrganizationService } from './organization';
import { TeachingService } from './teaching';
import { ATTENDANCE } from './teaching-planner';
import { NameService } from './names';
import { readFilter } from './access';
import { parseTableFile } from './student-import-file';
import { SmsError } from './types';
import { object, text } from './validation';
import { date } from './teaching-planner';

const fields={hydroUid:'Hydro UID',name:'姓名或用户名',status:'考勤',remark:'考勤备注'};
const normalize=(value:string)=>value.normalize('NFKC').replace(/[\s\u200b\uFEFF]+/g,'').toLowerCase();
export function attendanceHeaders(headers:string[]){
 const candidates=headers.map(header=>{
  const h=normalize(header).replace(/[()【】\[\]_*:：/\-]/g,'');
  const keys:string[]=[];
  if((/(?:^|hydro|oj|学生|学员|用户|账号|账户)uid|^uid(?:编号|必填|选填)?$/i.test(h)||/^(?:hydro|oj|平台|用户|账号|账户)(?:id|编号)(?:必填|选填)?$/.test(h))&&!/(uuid|教师|家长|原|旧|新)/.test(h))keys.push('hydroUid');
  if(/姓名|名字|用户名|学生名称|昵称|studentname|fullname|username|uname|hydroname|ojname|^name$/.test(h)&&!/(家长|父|母|教师|老师)/.test(h))keys.push('name');
  if(/考勤|出勤|到课|签到|attendance|^status$/.test(h)&&!/(备注|说明|统计|率|次数)/.test(h))keys.push('status');
  if(/备注|说明|remark|note/.test(h)&&!/(课程|教学)/.test(h))keys.push('remark');
  return keys;
 });
 const mapping:Record<string,number>={};
 for(const key of Object.keys(fields)){
  const cols=candidates.flatMap((keys,i)=>keys.includes(key)?[i]:[]);
  if(cols.length===1&&candidates[cols[0]].length===1)mapping[key]=cols[0];
 }
 return mapping;
}
export function attendanceStatus(value:string):string|null{
 const s=normalize(value).replace(/[。.!！]/g,'');
 const aliases:Record<string,string[]>={
  '':['','未填写','未登记','未记录','待登记','-','—'],
  '到课':['到课','出勤','出席','正常','正常到课','正常出勤','已出勤','已到课','已到','已签到','签到','到','是','√','✓','✔','present','attended','p','1','true','yes'],
  '迟到':['迟到','晚到','late','l'],
  '请假':['请假','事假','病假','因事请假','因病请假','leave','excused','e'],
  '旷课':['旷课','缺勤','缺席','未到','未出勤','未签到','未到课','缺课','absent','a','否','×','✗','0','false','no'],
 };
 if(/^迟到\d+(?:分钟|分|min|m)$/.test(s))return '迟到';
 return Object.entries(aliases).find(([,values])=>values.includes(s))?.[0]??null;
}

// Preview only. The existing versioned course save is the sole attendance writer.
export class AttendanceImportService {
 constructor(private db:Db,private students:StudentService,private org:OrganizationService,private teaching:TeachingService){}
 async preview(actor:number,domainId:string,value:unknown){
  const b=object(value);this.org.fields(b,['file','courseId','courseVersion','mapping','defaultStatus','date']);
  const ctx=await this.teaching.context(actor,domainId);domainId=ctx.domain._id;
  const courseId=b.courseId===undefined?'':text(b.courseId,200,'课程 ID');
  const action=courseId?'courses.update':'courses.create';
  await this.students.requireAction(actor,action,[domainId]);await this.students.requireAction(actor,'courses.read',[domainId]);
  const old=courseId?await this.teaching.records.findOne({_id:courseId,domainId}):null;
  if(courseId&&!old)throw new SmsError(404,'实际课程不存在');
  if(old&&old.version!==b.courseVersion)throw new SmsError(409,'实际课程已更新，请重新打开');
  const day=date(b.date??old?.date??new Date(Date.now()+8*3600000).toISOString().slice(0,10)),roster=await this.teaching.rosterAt(domainId,day);
  const expectation=(uid:number)=>old?.attendance.find(a=>a.uid===uid)?.expectation??(old?.attendance.some(a=>a.uid===uid)?'expected':roster.states.get(uid)??'expected');
  const parsed=await parseTableFile(b.file,true);
  const mapping=b.mapping===undefined?attendanceHeaders(parsed.headers):object(b.mapping) as Record<string,number>;
  if(b.defaultStatus!==undefined&&(typeof b.defaultStatus!=='string'||!ATTENDANCE.includes(b.defaultStatus)))throw new SmsError(400,'统一考勤状态无效');
  if(b.defaultStatus!==undefined&&mapping.status!==undefined)throw new SmsError(400,'请选择考勤列或统一考勤其中一种');
  this.org.fields(mapping,Object.keys(fields));const used=new Set<number>();
  for(const index of Object.values(mapping)){
   if(!Number.isInteger(index)||index<0||index>=parsed.headers.length||used.has(index))throw new SmsError(400,'列对应无效或重复');used.add(index);
  }
  const detail=await this.org.classDetail(actor,domainId);
  const allowed=new Set<number>([...detail.students.map(s=>s.hydroUid),...(old?.attendance.map(a=>a.uid)??[])].filter((uid):uid is number=>!!uid));
  if(await this.students.authorization.can(actor,'courses.roster',[domainId])){
   for(const s of await this.students.students.find(readFilter(await this.students.studentPolicy(actor),actor),{projection:{hydroUid:1}}).toArray())if(s.hydroUid)allowed.add(s.hydroUid);
  }
  const names=await new NameService(this.db).resolve(actor,allowed);
  const choices=[...allowed].map(uid=>({uid,name:names.get(uid)?.displayName||`UID ${uid}`,expectation:expectation(uid)})).sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
  const nameIndex=new Map<string,Set<number>>();
  for(const [uid,n]of names)for(const value of[n.username,n.profileName,n.displayName])if(value){const key=normalize(value);if(!nameIndex.has(key))nameIndex.set(key,new Set());nameIndex.get(key)!.add(uid);}
  const missing=[];if(mapping.hydroUid===undefined&&mapping.name===undefined)missing.push('请选择 UID 或姓名列');if(mapping.status===undefined&&b.defaultStatus===undefined)missing.push('请选择考勤列，也可选择统一考勤');
  const rows=parsed.rows.map(row=>{
   const get=(key:string)=>mapping[key]===undefined?'':row.values[mapping[key]]||'';
   const rawUid=get('hydroUid'),rawName=get('name'),rawStatus=get('status'),remark=get('remark');
   const cellErrors=row.errors.filter(error=>{const column=/第 (\d+) 列/.exec(error);return !column||used.has(Number(column[1])-1);}),errors=[...cellErrors];
   let uid:number|undefined;
   if(rawUid){const numeric=normalize(rawUid).replace(/^uid[:：]?/,'');if(/^\d+(?:\.0+)?$/.test(numeric)&&Number.isSafeInteger(Number(numeric))&&allowed.has(Number(numeric)))uid=Number(numeric);else errors.push('UID 不在可登记名单中');}
   const matched=rawName?nameIndex.get(normalize(rawName)):undefined;
   if(!rawUid&&rawName){if(matched?.size===1)uid=[...matched][0];else errors.push(matched?.size?'同名学生，请选择':'未匹配到学生，请选择');}
   if(uid&&rawName&&!matched?.has(uid))errors.push('UID 与姓名不一致，请确认学生');
   if(!rawUid&&!rawName)errors.push('缺少学生信息');
   const mode=uid?expectation(uid):'expected';
   const status=mode==='long-leave'?'':b.defaultStatus!==undefined?b.defaultStatus as string:attendanceStatus(rawStatus);if(status===null)errors.push('考勤写法未识别，请选择');
   if(remark.length>500)errors.push('备注超过 500 字');
   return {row:row.row,rawName:rawName||rawUid,rawStatus,uid,name:uid?names.get(uid)?.displayName||`UID ${uid}`:'',expectation:mode,status,remark,errors,blocked:!!cellErrors.length||remark.length>500};
  });
  const counts=new Map<number,number>();for(const r of rows)if(r.uid)counts.set(r.uid,(counts.get(r.uid)||0)+1);
  for(const r of rows)if(r.uid&&(counts.get(r.uid)||0)>1)r.errors.push('学生重复，请仅保留一行');
  await this.students.requireAction(actor,action,[domainId]);await this.students.requireAction(actor,'courses.read',[domainId]);
  if(old&&(await this.teaching.records.findOne({_id:courseId,domainId}))?.version!==old.version)throw new SmsError(409,'实际课程已更新，请重新打开');
  return {...parsed,rows,mapping,fields,missing,choices,date:day,rosterVersion:roster.version,hasRemark:mapping.remark!==undefined,...b.defaultStatus!==undefined?{defaultStatus:b.defaultStatus}:{}};
 }
}
