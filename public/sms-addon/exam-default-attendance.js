/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
(() => {
 'use strict';
 const form=document.getElementById('contest-editor-form');if(!form)return;
 const enabled=form.querySelector('[name="smsDefaultAttend"]'),visibility=form.querySelector('[name="smsVisibility"]'),permission=form.querySelector('[name="permission"]');
 if(!enabled||!visibility||!permission)return;
 const initial=visibility.value,wasHidden=enabled.dataset.wasHidden==='true';let confirmed='';
 function sync(){
  enabled.disabled=visibility.value==='hidden'||permission.value!=='public';
  if(permission.value!=='public')enabled.checked=false;
 }
 function needsDecision(){
  sync();
  return !enabled.disabled && visibility.value!==initial && (wasHidden||visibility.value==='until') && confirmed!==visibility.value;
 }
 async function confirmRelease(){
  if(!needsDecision())return;
  const value=visibility.value;
  const answer=await SmsConfirm(value==='until'?'结束隐藏时，为当前子域所有成员添加参赛资格吗？有代码提交才计为正式参赛。':'为当前子域所有成员添加参赛资格吗？有代码提交才计为正式参赛。','添加资格','不添加','默认参赛');
  if(value!==visibility.value||enabled.disabled)return;
  enabled.checked=answer;
  confirmed=value;
 }
 visibility.addEventListener('change',confirmRelease);
 permission.addEventListener('change',()=>{confirmed='';sync();});
 form.addEventListener('submit',async event=>{
  if(event.submitter?.value!=='update'||!needsDecision())return;
  event.preventDefault();
  event.stopImmediatePropagation();
  await confirmRelease();
  if(!needsDecision())form.requestSubmit(event.submitter);
 },true);
 sync();
})();
