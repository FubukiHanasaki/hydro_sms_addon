/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
(() => {
 const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
 const button=(text,work)=>{const n=el('button','rounded button',text);n.type='button';n.onclick=work;return n;};
 globalThis.SmsCourseRoster={mount({root,heading,api,path,course,date,inputs,editor,canManage}){
  const panel=el('section','sms-attendance-import sms-class-roster'),error=el('p','sms-teaching-error'),summary=el('span','sms-roster-summary');error.setAttribute('role','alert');panel.setAttribute('aria-label','长期请假管理');panel.hidden=true;heading.append(summary);heading.after(panel);let serial=0,version=0,pending,loadError,states=new Map(),initial=true,touched=false,panelDirty=false;root.addEventListener('input',()=>{touched=true;});root.addEventListener('change',()=>{touched=true;});
  const alive=()=>root.isConnected&&editor.open;
  const updateSummary=()=>{const leave=inputs.filter(a=>a.expectation==='long-leave').length;summary.textContent=`应到 ${inputs.length-leave} 人 · 长期请假 ${leave} 人`;};
  async function refresh(){
   const current=++serial;loadError=null;
   try{const data=await api(path+'?date='+encodeURIComponent(date.value));if(!alive()||current!==serial)return;version=data.version;states=new Map(data.entries.map(a=>[a.uid,a.expectation]));if(!course)for(const input of inputs)input.setExpectation(states.get(input.uid)||'expected');updateSummary();error.textContent='';if(!course&&initial){initial=false;if(!touched)SmsUI.saved(editor);}}
   catch(e){if(alive()&&current===serial){loadError=e;panel.hidden=false;panel.replaceChildren(error,button('重新载入',()=>{pending=refresh();}));error.textContent=e.message;}}
  }
  if(!course){pending=refresh();date.addEventListener('change',()=>{pending=refresh();});}else updateSummary();
  if(canManage){const open=button('长期请假管理',async()=>{
   if(panelDirty&&!await SmsConfirm('放弃未保存的长期请假安排并重新载入？'))return;panelDirty=false;panel.hidden=false;panel.replaceChildren(el('p','','正在载入长期请假安排…'));const effective=el('input','textbox');effective.type='date';effective.value=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());let data,entries=[],loadSerial=0;
   async function load(){const id=++loadSerial;try{const result=await api(path+'?date='+encodeURIComponent(effective.value));if(!alive()||id!==loadSerial)return;data=result;draw();}catch(e){if(alive()&&id===loadSerial){panel.replaceChildren(error);error.textContent=e.message;}}}
   function draw(){
    panelDirty=false;panel.replaceChildren();const head=el('div','sms-attendance-preview-head');head.append(el('h3','','长期请假管理'),button('关闭',async()=>{if(entries.some(e=>e.select.value!==e.original)&&!await SmsConfirm('放弃未保存的长期请假安排？'))return;panelDirty=false;panel.hidden=true;panel.replaceChildren();}));panel.append(head);
    const tools=el('div','sms-attendance-columns'),label=el('label','','生效日期'),search=el('input','textbox');label.append(effective);search.placeholder='查找学生';search.setAttribute('aria-label','查找应到安排中的学生');tools.append(label,search);panel.append(tools);const list=el('div','sms-roster-state-list');entries=[];
    for(const student of data.entries){const row=el('label','sms-roster-state-row'),name=el('span','',student.name),select=el('select','select');for(const[value,text]of [['expected','应到'],['long-leave','长期请假']]){const o=el('option','',text);o.value=value;select.append(o);}select.value=student.expectation;select.onchange=()=>{panelDirty=true;};select.setAttribute('aria-label',student.name+'应到安排');row.append(name,select);list.append(row);entries.push({uid:student.uid,select,original:student.expectation,row,search:(student.name+' '+student.uid).toLowerCase()});}
    search.oninput=()=>entries.forEach(e=>e.row.hidden=!e.search.includes(search.value.trim().toLowerCase()));panel.append(list,error);error.className='sms-teaching-error';error.textContent='';
    const save=button('保存长期请假安排',async()=>{error.className='sms-teaching-error';const changed=entries.filter(e=>e.select.value!==e.original);if(!changed.length){error.textContent='没有需要保存的变更';return;}if(!await SmsConfirm(`从 ${effective.value} 起更新 ${changed.length} 名学生的长期请假状态？已登记课程保留原安排和考勤。`))return;save.disabled=true;try{await api(path,{version:data.version,effectiveFrom:effective.value,entries:changed.map(e=>({uid:e.uid,expectation:e.select.value}))});if(!alive())return;pending=refresh();await pending;if(loadError)throw loadError;await load();error.className='sms-roster-notice';error.textContent=course?'班级安排已保存，已登记课程保持原样':'班级安排已保存，本节应到名单已更新';root.dispatchEvent(new Event('input',{bubbles:true}));}catch(e){error.textContent=e.message;}finally{save.disabled=false;}});save.classList.add('primary');panel.append(save);
   }
   effective.onchange=async()=>{if(entries.some(e=>e.select.value!==e.original)&&!await SmsConfirm('放弃未保存的安排并查看其他日期？')){effective.value=data.effectiveFrom;return;}void load();};await load();panel.scrollIntoView({block:'start'});
  });heading.append(open);}
  return {version:()=>version,async ready(){let current;do{current=pending;await current;}while(current!==pending);if(loadError)throw loadError;},expectation:uid=>states.get(uid)||'expected'};
 }};
})();
