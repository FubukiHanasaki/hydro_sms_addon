/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
(()=>{
 const root=document.getElementById('sms-activation');if(!root||root.dataset.enabled!=='1')return;
 const $=id=>document.getElementById('activation-'+id);let id=sessionStorage.getItem('sms-activation-id'),selection,view,nameVersion=0,validName=false,submitting=false,timer;
 const forms=['student-form','selection-form','phone-form','confirm-form','result'];
 function screen(key,n){for(const form of forms)$(form).hidden=form!==key;for(const[i,li]of root.querySelectorAll('.activation-steps li').entries())if(i===n)li.setAttribute('aria-current','step');else li.removeAttribute('aria-current');$('error').hidden=true;}
 const showError=e=>{const n=$('error');n.textContent=e.message;n.hidden=false;};
 async function api(action,data={}){const r=await fetch('/sms/api/activation',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-SMS-Request':'1',Accept:'application/json'},body:JSON.stringify({action,...data})});const b=await r.json().catch(()=>({}));if(!r.ok||!Object.hasOwn(b,'data'))throw Error(b.message||'操作未完成，请稍后重试');return b.data;}
 function passwordFields(){const enabled=view?.passwordRequired||$('change-password').checked;$('password-fields').hidden=!enabled;for(const n of[$('password'),$('password-verify')]){n.required=enabled;n.disabled=!enabled;if(!enabled)n.value='';}}
 function updateConfirm(){$('confirm').disabled=!validName||submitting||!$('acknowledge').checked;}
 async function checkName(){const version=++nameVersion,name=$('username').value;validName=false;updateConfirm();$('username-state').textContent='正在检查用户名…';delete $('username-state').dataset.valid;
  try{const r=await api('username',{id,username:name});if(version!==nameVersion||name!==$('username').value)return;validName=r.available;$('username-state').textContent=r.available?'用户名可用':'用户名已被使用，请修改';$('username-state').dataset.valid=String(r.available);updateConfirm();}catch(e){if(version===nameVersion){$('username-state').textContent=e.message;$('username-state').dataset.valid='false';}}
 }
 function result(title,message,login){screen('result',3);$('result-title').textContent=title;$('result-text').textContent=message;$('login').hidden=!login;}
 async function draw(data){view=data;
  if(data.state==='complete'){result('激活完成',`登录用户名：${data.username}`,true);sessionStorage.removeItem('sms-activation-id');return;}
  if(data.state==='running'){result('正在完成激活','学生档案与学习记录正在转入账号，请稍候。',false);clearTimeout(timer);timer=setTimeout(()=>api('preview',{id}).then(draw).catch(showError),2000);return;}
  if(data.state!=='confirm')throw Error('激活状态异常');
  screen('confirm-form',2);$('student').textContent=data.name;$('classes').replaceChildren();
  for(const name of data.classes){const n=document.createElement('span');n.textContent=name;$('classes').append(n);}
  $('existing').hidden=!data.existing||data.resuming;$('existing').textContent=data.existing?`此手机号已绑定账号 ${data.currentUsername}，确认后将学生档案、班级和学习记录关联至该账号。`:'';
  $('username').value=data.username;$('username').readOnly=!!data.resuming;$('password-choice').hidden=data.passwordRequired;$('change-password').checked=false;$('acknowledge').checked=false;passwordFields();await checkName();
 }
 function clearChallenge(){clearTimeout(timer);id=null;view=null;validName=false;nameVersion++;sessionStorage.removeItem('sms-activation-id');$('verify').disabled=true;$('code').value='';$('password').value=$('password-verify').value='';}
 function restart(){clearChallenge();selection=null;screen('student-form',0);}
 function showSelection(candidates){$('candidates').replaceChildren();const legend=document.createElement('legend');legend.textContent='选择学生档案';$('candidates').append(legend);$('select').disabled=true;
  for(const item of candidates){const label=document.createElement('label');label.className='activation-candidate';const radio=document.createElement('input');radio.type='radio';radio.name='activation-student';radio.required=true;const info=document.createElement('span'),name=document.createElement('strong'),details=document.createElement('span');name.textContent=item.name;details.textContent=[item.grade,item.school,...item.classes].filter(Boolean).join(' · ')||'待激活学生';info.append(name,details);label.append(radio,info);radio.addEventListener('change',()=>{selection=item;$('select').disabled=false;});$('candidates').append(label);}
  screen('selection-form',0);
 }
 $('student-form').addEventListener('submit',async e=>{e.preventDefault();$('search').disabled=true;$('error').hidden=true;try{const {candidates}=await api('lookup',{name:$('name').value});if(!candidates.length)throw Error('未找到该姓名的待激活档案，请核对姓名或联系教务');showSelection(candidates);}catch(e){showError(e);}finally{$('search').disabled=false;}});
 $('selection-form').addEventListener('submit',e=>{e.preventDefault();if(!selection)return;clearChallenge();$('selected').textContent=[selection.name,...selection.classes].join(' · ');screen('phone-form',1);$('phone').focus();});
 $('search-back').addEventListener('click',restart);$('student-back').addEventListener('click',restart);
 $('acknowledge').addEventListener('change',updateConfirm);
 $('back').addEventListener('click',()=>{clearChallenge();if(selection)screen('phone-form',1);else restart();});$('change-password').addEventListener('change',passwordFields);
 $('phone').addEventListener('input',()=>{if(id)clearChallenge();});
 for(const form of forms.slice(0,4).map($))form.addEventListener('click',e=>{if(e.target.closest('button[type=submit]'))e.stopPropagation();});
 $('username').addEventListener('input',()=>{validName=false;nameVersion++;updateConfirm();clearTimeout(timer);timer=setTimeout(checkName,300);});
 $('send').addEventListener('click',async()=>{const button=$('send');if(!selection){restart();return;}if(!$('phone').reportValidity())return;button.disabled=true;$('error').hidden=true;
  try{const r=await api('send',{phone:$('phone').value,selection:selection.selection});id=r.id;sessionStorage.setItem('sms-activation-id',id);$('verify').disabled=false;$('code').focus();let left=60;button.textContent=`${left} 秒后重发`;const interval=setInterval(()=>{left--;button.textContent=left?`${left} 秒后重发`:'重新发送';if(!left){clearInterval(interval);button.disabled=false;}},1000);}catch(e){button.disabled=false;showError(e);}
 });
 $('phone-form').addEventListener('submit',async e=>{e.preventDefault();$('verify').disabled=true;$('error').hidden=true;try{await draw(await api('verify',{id,code:$('code').value}));}catch(e){showError(e);}finally{$('verify').disabled=!id;}});
 $('confirm-form').addEventListener('submit',async e=>{e.preventDefault();if(!validName||submitting)return;submitting=true;updateConfirm();$('error').hidden=true;
  try{await draw(await api('confirm',{id,username:$('username').value,password:$('password').disabled?'':$('password').value,verifyPassword:$('password-verify').disabled?'':$('password-verify').value,acknowledge:$('acknowledge').checked}));$('password').value=$('password-verify').value='';}catch(e){showError(e);}finally{submitting=false;updateConfirm();}
 });
 if(id)api('preview',{id}).then(draw).catch(restart);
})();
