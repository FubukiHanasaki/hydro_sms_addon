/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
(() => {
 const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
 const select=(options,value)=>{const n=el('select','select');for(const[v,label]of options){const o=el('option','',label);o.value=v;n.append(o);}n.value=String(value??'');return n;};
 const button=(label,work)=>{const n=el('button','rounded button',label);n.type='button';n.onclick=work;return n;};
 globalThis.SmsAttendanceImport={mount({root,heading,api,path,course,inputs,append,editor,date}){
  const controls=el('div','sms-attendance-tools'),panel=el('section','sms-attendance-import'),error=el('p','sms-teaching-error');error.setAttribute('role','alert');panel.setAttribute('aria-label','考勤导入预览');panel.tabIndex=-1;panel.hidden=true;
  const picker=el('input');picker.type='file';picker.accept='.xlsx,.xls,.csv';picker.hidden=true;
  const importButton=button('导入考勤',()=>picker.click());
  const template=button('下载模板',()=>{const a=el('a');a.href=URL.createObjectURL(new Blob(['\uFEFFHydro UID,学生姓名,考勤状态,考勤备注\r\n'],{type:'text/csv;charset=utf-8'}));a.download='课程考勤模板.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);});
  controls.append(importButton,template,picker);heading.append(controls);heading.after(panel);let file,serial=0,dirty=false;
  const fingerprint=()=>JSON.stringify([date.value,inputs.map(a=>[a.uid,a.expectation,a.status.value,a.remark.value])]);
  const alive=()=>root.isConnected&&editor.open;
  async function preview(mapping,sheet,defaultStatus){
   const current=++serial;importButton.disabled=true;panel.hidden=false;panel.setAttribute('aria-busy','true');const previousHeight=panel.offsetHeight;panel.style.minHeight=previousHeight>100?previousHeight+'px':'';for(const n of panel.querySelectorAll('button,select'))n.disabled=true;if(!panel.childElementCount)panel.append(el('p','','正在读取考勤表…'));panel.scrollIntoView({block:'start'});const before=fingerprint();
   try{
    const data=await api(path,{date:date.value,file:{...file,...sheet?{sheet}:{}},...course?{courseId:course._id,courseVersion:course.version}:{},...mapping?{mapping}:{},...defaultStatus!==undefined?{defaultStatus}:{}});
    if(!alive()||current!==serial)return;
    panel.replaceChildren();dirty=false;const head=el('div','sms-attendance-preview-head');head.append(el('h3','','考勤导入预览'),button('关闭预览',async()=>{if(dirty&&!await SmsConfirm('放弃预览中的调整？'))return;++serial;panel.hidden=true;panel.replaceChildren();dirty=false;}));panel.append(head);
    const columns=el('div','sms-attendance-columns');
    if(data.sheets.length>1){const label=el('label','','工作表'),s=select(data.sheets.map(s=>[s,s]),data.sheet);label.append(s);columns.append(label);s.onchange=()=>preview(undefined,s.value);}
    const mappings={};for(const[key,label]of Object.entries(data.fields)){
     const wrap=el('label','',label),s=select([['','不使用'],...data.headers.map((h,i)=>[i,`${i+1} · ${h||'未命名列'}`]),...key==='status'?['到课','迟到','请假','旷课',''].map(v=>['uniform:'+v,'统一：'+(v||'未填写')]):[]],key==='status'&&data.defaultStatus!==undefined?'uniform:'+data.defaultStatus:data.mapping[key]);s.setAttribute('aria-label',label+'列对应');wrap.append(s);columns.append(wrap);mappings[key]=s;
    }
    columns.append(button('更新列对应',()=>{const m={};let uniform;for(const[k,s]of Object.entries(mappings))if(k==='status'&&s.value.startsWith('uniform:'))uniform=s.value.slice(8);else if(s.value!=='')m[k]=Number(s.value);preview(m,data.sheet,uniform);}));panel.append(columns);
    if(data.missing.length){panel.append(el('p','sms-teaching-error',data.missing.join('；')));return;}
    const wrap=el('div','sms-attendance-preview-scroll'),table=el('table','sms-teaching-table'),thead=el('thead'),hr=el('tr');for(const text of ['行 / 原表信息','对应学生','考勤','检查'])hr.append(el('th','',text));thead.append(hr);table.append(thead);const body=el('tbody'),entries=[];
    for(const row of data.rows){
     const tr=el('tr'),source=el('td','','第 '+row.row+' 行 · '+row.rawName+(row.rawStatus?' · '+row.rawStatus:'')),who=el('td'),state=el('td'),check=el('td');
     const identityError=row.errors.some(e=>/UID|未匹配|同名|缺少学生/.test(e));
     const student=select([['','请选择学生'],['skip','忽略此行'],...data.choices.map(c=>[c.uid,`${c.name} · UID ${c.uid}`])],identityError?'':row.uid);
     student.setAttribute('aria-label',`第 ${row.row} 行对应学生`);const status=select([['?','请选择考勤'],['','未填写'],['exempt','长期请假 · 免登记'],...['到课','迟到','请假','旷课'].map(s=>[s,s])],row.status===null?'?':row.status);status.setAttribute('aria-label',`第 ${row.row} 行考勤`);
     function sync(){const exempt=data.choices.find(c=>c.uid===Number(student.value))?.expectation==='long-leave';status.disabled=exempt||row.blocked;status.querySelector('option[value=exempt]').hidden=!exempt;if(exempt)status.value='exempt';else if(status.value==='exempt')status.value=row.status??'?';}sync();
     if(row.blocked){student.value='skip';student.disabled=status.disabled=true;}
     who.append(student);state.append(status);check.textContent=row.errors.join('；')||'已匹配';tr.append(source,who,state,check);body.append(tr);entries.push({row,student,status,check});
     const changed=()=>{sync();dirty=true;check.textContent=student.value==='skip'?'已忽略':!student.value?'请选择学生':status.value==='?'?'请选择考勤':status.value==='exempt'?'长期请假，不登记考勤':'已选择';};student.onchange=status.onchange=changed;if(status.value==='exempt')check.textContent='长期请假，不登记考勤';
    }
    table.append(body);wrap.append(table);panel.append(wrap,error);error.textContent='';
    const tools=el('div','sms-attendance-apply'),count=el('span','',`${data.rows.length} 行，未列出的已有考勤保持原样`),apply=button('应用到考勤名单',()=>{
     error.textContent='';if(before!==fingerprint()){error.textContent='考勤名单已手动修改，请重新预览后应用';return;}
     const selected=entries.filter(e=>e.student.value!=='skip'),uids=new Set();if(!selected.length){error.textContent='请至少保留一行考勤';return;}
     for(const entry of selected){const uid=Number(entry.student.value);if(!uid||entry.status.value==='?'||entry.status.value==='exempt'&&data.choices.find(c=>c.uid===uid)?.expectation!=='long-leave'){error.textContent=`请完成第 ${entry.row.row} 行的学生和考勤选择`;return;}if(uids.has(uid)){error.textContent=`第 ${entry.row.row} 行学生重复，请忽略多余行或重新选择`;return;}uids.add(uid);}
     for(const entry of selected){const uid=Number(entry.student.value);let input=inputs.find(a=>a.uid===uid);if(!input)input=append(uid,data.choices.find(c=>c.uid===uid).name);input.setExpectation(data.choices.find(c=>c.uid===uid).expectation||'expected');input.status.value=entry.status.value==='exempt'?'':entry.status.value;if(data.hasRemark)input.remark.value=entry.row.remark;}
     root.dispatchEvent(new Event('input',{bubbles:true}));panel.replaceChildren(el('p','',`已应用 ${selected.length} 名学生的考勤，请保存课程`));dirty=false;
    });apply.classList.add('primary');tools.append(count,apply);panel.append(tools);
    for(const s of Object.values(mappings))s.onchange=()=>{dirty=true;apply.disabled=true;error.textContent='列对应已修改，请点击“更新列对应”重新预览';};
    panel.scrollIntoView({block:'start'});panel.focus({preventScroll:true});
   }catch(e){if(alive()&&current===serial){panel.replaceChildren(error);error.textContent=e.message;}}finally{if(current===serial){importButton.disabled=false;panel.removeAttribute('aria-busy');panel.style.minHeight='';}}
  }
  picker.onchange=async()=>{const selected=picker.files[0];if(!selected)return;if(selected.size>2*1024*1024){panel.hidden=false;panel.replaceChildren(error);error.textContent='文件不能超过 2 MB';return;}if(dirty&&!await SmsConfirm('放弃当前导入预览中的调整，读取新表格？'))return;
   try{const content=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=()=>reject(Error('无法读取文件'));reader.readAsDataURL(selected);});if(!alive())return;file={filename:selected.name,content};dirty=false;await preview();}catch(e){panel.hidden=false;panel.replaceChildren(error);error.textContent=e.message;}finally{picker.value='';}
  };
 }};
})();
