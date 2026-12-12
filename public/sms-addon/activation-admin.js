/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
(()=>{
 if(!document.getElementById('sms-activation-admin'))return;const $=id=>document.getElementById('activation-'+id);let state,rows=[];
 const node=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
 function error(e){const n=$('import-dialog').open?$('import-error'):$('admin-error');n.textContent=e.message;n.hidden=false;}
 async function api(body,query=''){const r=await fetch('/sms/api/activation/admin'+query,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-SMS-Request':'1',Accept:'application/json'},...(body?{body:JSON.stringify(body)}:{})});const b=await r.json().catch(()=>({}));if(!r.ok||!Object.hasOwn(b,'data'))throw Error(b.message||'操作未完成');return b.data;}
 let filters={page:1,jobPage:1,status:'',q:''},serial=0;
 const labels={pending:'待激活',preparing:'准备中',active:'已激活',retired:'已接管、停用'};
 function pager(id,key,page,size,total,unit){
  const root=$(id),pages=Math.max(1,Math.ceil(total/size));
  root.replaceChildren(node('span',`共 ${total} ${unit} · 第 ${page} / ${pages} 页`));
  if(pages===1)return;
  if(pages>5){
   const jump=node('select');
   jump.className='select';
   jump.setAttribute('aria-label',key==='page'?'跳至名单页':'跳至任务页');
   for(let n=1;n<=pages;n++)jump.add(new Option(`第 ${n} 页`,String(n)));
   jump.value=String(page);
   jump.onchange=()=>load({[key]:Number(jump.value)}).catch(error);
   root.append(jump);
  }
  for(const [label,step] of [['上一页',-1],['下一页',1]]){
   const b=node('button',label);
   b.className='rounded button';b.type='button';
   b.disabled=page+step<1||page+step>pages;
   b.onclick=()=>load({[key]:page+step}).catch(error);
   root.append(b);
  }
 }
 async function load(change={}){
  const request=++serial,next={...filters,...change};
  const root=$('admin-rows');
  root.setAttribute('aria-busy','true');
  $('admin-error').hidden=true;
  try{
   const data=await api(null,'?'+new URLSearchParams(next));
   if(request!==serial)return;
   // A completion or a status change can remove the last record of a page.
   const page=Math.min(next.page,Math.max(1,Math.ceil(data.total/data.pageSize)));
   const jobPage=Math.min(next.jobPage,Math.max(1,Math.ceil(data.jobTotal/data.jobPageSize)));
   if(page!==next.page||jobPage!==next.jobPage)return load({...next,page,jobPage});
   const changedPage=filters.page!==page;
   state=data;filters=next;
   $('admin-toggle').disabled=!state.ready&&!state.enabled;
   $('admin-toggle').textContent=state.enabled?'停用激活入口':'启用激活入口';
   $('admin-state').textContent=(state.enabled?'激活入口已启用':'激活入口未启用')+(state.ready?'':' · 手机认证接口未就绪');
   root.replaceChildren();
   for(const r of state.rows){
    const tr=node('tr');
    for(const value of [r.studentName,(r.username?r.username+' · ':'')+'UID '+r.uid,labels[r.status]||r.status,r.targetUid?'接管 UID '+r.targetUid:'—'])tr.append(node('td',value));
    if(r.status==='active'||r.status==='retired')tr.className='activation-'+r.status;
    root.append(tr);
   }
   if(!state.rows.length){
    const tr=node('tr'),td=node('td',next.q||next.status?'没有符合条件的账号':'暂无激活名单');
    td.colSpan=4;tr.append(td);root.append(tr);
   }
   pager('admin-count','page',page,state.pageSize,state.total,'个账号');
   $('tasks').hidden=!state.jobTotal;
   $('admin-jobs').replaceChildren();
   for(const j of state.jobs){
    const wrap=node('div');wrap.className='activation-job';
    wrap.append(node('span',`UID ${j.from} → UID ${j.to} · ${j.error||'接管处理中'}`));
    if(j.passwordReady){
     const b=node('button','继续处理');b.type='button';b.className='rounded button';
     b.onclick=async()=>{b.disabled=true;try{await api({action:'retry',id:j._id});await load();}catch(e){error(e);b.disabled=false;}};
     wrap.append(b);
    }
    $('admin-jobs').append(wrap);
   }
   pager('job-pager','jobPage',jobPage,state.jobPageSize,state.jobTotal,'项任务');
   if(changedPage && $('filter').getBoundingClientRect().top<0)$('filter').scrollIntoView({block:'start'});
  }catch(e){if(request===serial)throw e;}
  finally{if(request===serial)root.removeAttribute('aria-busy');}
 }
 const search=()=>load({page:1,q:$('query').value.trim(),status:$('status').value}).catch(error);
 $('filter').onsubmit=e=>{e.preventDefault();search();};
 $('filter').onclick=e=>{if(e.target.closest('button[type=submit]'))e.stopPropagation();};
 $('filter').onreset=()=>queueMicrotask(search);
 $('status').onchange=search;
 $('admin-toggle').addEventListener('click',async()=>{
  const enabled=!state.enabled;
  const message=enabled?'学生可在注册页领取账号，访客仍可单独注册。手动新建学生时自动生成的账号将等待激活，批量建号按每批选择处理。':'待激活的学生将暂时无法领取账号。已激活账号仍可登录。';
  if(!await SmsConfirm(message,enabled?'启用入口':'停用入口','取消','账号激活'))return;
  $('admin-toggle').disabled=true;
  try{await api({action:'configure',enabled});await load();}
  catch(e){error(e);$('admin-toggle').disabled=false;}
 });
 $('template').addEventListener('click',()=>{const a=node('a');a.href=URL.createObjectURL(new Blob(['\ufeffHydro UID,姓名\r\n'],{type:'text/csv;charset=utf-8'}));a.download='账号激活名单模板.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);});
 $('upload').addEventListener('click',()=>$('file').click());$('file').addEventListener('change',async()=>{const file=$('file').files[0];if(!file)return;$('upload').disabled=true;try{if(file.size>2*1024*1024)throw Error('文件不能超过 2 MB');const bytes=new Uint8Array(await file.arrayBuffer());let raw='';for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));const r=await api({action:'parse',file:{filename:file.name,content:btoa(raw)}});rows=r.rows;$('import-rows').replaceChildren();let errors=0;for(const row of r.preview){const tr=node('tr');for(const v of[row.row,row.name||'—',row.uid||'—',row.error||'检查通过'])tr.append(node('td',v));if(row.error){tr.className='text-red';errors++;}$('import-rows').append(tr);}$('import-count').textContent=errors?`共 ${rows.length} 行，${errors} 行需修改`:`将有 ${rows.length} 个账号待激活。${state?.enabled&&state.ready?'激活入口已开放。':'请确认激活入口可用。'}`;$('enroll').disabled=errors>0;$('enroll-ack').checked=false;$('import-error').hidden=true;$('import-dialog').showModal();}catch(e){error(e);}finally{$('file').value='';$('upload').disabled=false;}});
 $('import-close').addEventListener('click',()=>$('import-dialog').close());$('enroll-form').addEventListener('submit',async e=>{e.preventDefault();$('enroll').disabled=true;try{await api({action:'enroll',rows,confirmDisable:$('enroll-ack').checked});$('import-dialog').close();rows=[];$('query').value=$('status').value='';await load({page:1,q:'',status:''});}catch(e){error(e);$('enroll').disabled=false;}});
 $('enroll-form').addEventListener('click',e=>{if(e.target.closest('button[type=submit]'))e.stopPropagation();});
 load().catch(error);
})();
