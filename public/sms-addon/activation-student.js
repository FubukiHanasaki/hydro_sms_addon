/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
(()=>{
 const fields=[['gender','性别'],['grade','年级'],['school','学校'],['status','学生状态'],['enrollmentDate','入学日期'],['currentStage','学习阶段']];
 const filled=value=>typeof value==='string'&&value.trim()!=='未填写'?value.trim():'';
 window.SmsActivationStudentCard=item=>{
  const info=document.createElement('span'),name=document.createElement('strong'),details=document.createElement('span');
  info.className='activation-student-info';name.textContent=item.basic?.name||item.name;details.className='activation-basic';
  for(const[key,title]of[...fields,['classes','班级']]){
   const content=key==='classes'?item.classes?.map(filled).filter(Boolean).join('、'):filled(item.basic?.[key]);if(!content)continue;
   const row=document.createElement('span'),label=document.createElement('span'),value=document.createElement('span');
   row.className='activation-basic-field';if(['school','currentStage','classes'].includes(key))row.classList.add('is-wide');
   label.className='activation-basic-label';label.textContent=title;value.textContent=content;
   row.append(label,value);details.append(row);
  }
  info.append(name);if(details.childElementCount)info.append(details);return info;
 };
})();
