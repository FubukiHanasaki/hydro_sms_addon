/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
(()=>{
 const root=document.getElementById('sms-activation');if(!root||root.dataset.enabled!=='1')return;
 const $=id=>document.getElementById('activation-'+id);let id=sessionStorage.getItem('sms-activation-id'),view,nameVersion=0,validName=false,submitting=false,timer;
 const showError=e=>{const n=$('error');n.textContent=e.message;n.hidden=false;};
 async function api(action,data={}){const r=await fetch('/sms/api/activation',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-SMS-Request':'1',Accept:'application/json'},body:JSON.stringify({action,...data})});const b=await r.json().catch(()=>({}));if(!r.ok||!Object.hasOwn(b,'data'))throw Error(b.message||'操作未完成，请稍后重试');return b.data;}
 function step(n){for(const [i,li]of root.querySelectorAll('.activation-steps li').entries())if(i===n)li.setAttribute('aria-current','step');else li.removeAttribute('aria-current');}
 function passwordFields(){const enabled=view?.passwordRequired||$('change-password').checked;$('password-fields').hidden=!enabled;for(const n of[$('password'),$('password-verify')]){n.required=enabled;n.disabled=!enabled;if(!enabled)n.value='';}}
 function updateConfirm(){$('confirm').disabled=!validName||submitting;}
 async function checkName(){const version=++nameVersion,name=$('username').value;validName=false;updateConfirm();$('username-state').textContent='正在检查用户名…';delete $('username-state').dataset.valid;
  try{const r=await api('username',{id,username:name});if(version!==nameVersion||name!==$('username').value)return;validName=r.available;$('username-state').textContent=r.available?'用户名可用':'用户名已被使用，请修改';$('username-state').dataset.valid=String(r.available);updateConfirm();}catch(e){if(version===nameVersion){$('username-state').textContent=e.message;$('username-state').dataset.valid='false';}}
 }
 function result(title,message,login){$('phone-form').hidden=$('confirm-form').hidden=true;$('result').hidden=false;$('result-title').textContent=title;$('result-text').textContent=message;$('login').hidden=!login;step(2);}
 async function draw(data){view=data;$('error').hidden=true;
  if(data.state==='complete'){result('激活完成',`登录用户名：${data.username}`,true);sessionStorage.removeItem('sms-activation-id');return;}
  if(data.state==='already-active'){result('账号已激活',`登录用户名：${data.username}`,true);return;}
  if(data.state==='unmatched'){result('未找到激活名单','请联系教务核对学生档案和激活手机号。',false);$('result').append(restartButton());return;}
  if(data.state==='running'){result('正在完成激活','学生档案与学习记录正在转入账号，请稍候。',false);clearTimeout(timer);timer=setTimeout(()=>api('preview',{id}).then(draw).catch(showError),2000);return;}
  if(data.state!=='confirm')throw Error('激活状态异常');
  step(1);$('phone-form').hidden=$('result').hidden=true;$('confirm-form').hidden=false;$('student').textContent=data.name;$('classes').replaceChildren();
  for(const name of data.classes){const n=document.createElement('span');n.textContent=name;$('classes').append(n);}
  $('existing').hidden=!data.existing||data.resuming;$('existing').textContent=data.existing?`使用现有账号 ${data.currentUsername} 接收学生档案和学习记录。`:'';
  $('username').value=data.username;$('username').readOnly=!!data.resuming;$('password-choice').hidden=data.passwordRequired;$('change-password').checked=false;passwordFields();await checkName();
 }
 function restart(){clearTimeout(timer);id=null;view=null;validName=false;sessionStorage.removeItem('sms-activation-id');$('result').querySelector('[data-restart]')?.remove();$('phone-form').hidden=false;$('confirm-form').hidden=$('result').hidden=true;$('verify').disabled=true;$('code').value='';$('error').hidden=true;step(0);}
 function restartButton(){const n=document.createElement('button');n.type='button';n.className='rounded button';n.dataset.restart='1';n.textContent='重新验证';n.addEventListener('click',restart);return n;}
 $('back').addEventListener('click',restart);$('change-password').addEventListener('change',passwordFields);
 $('phone').addEventListener('input',()=>{if(id){id=null;sessionStorage.removeItem('sms-activation-id');$('verify').disabled=true;$('code').value='';}});
 for(const form of[$('phone-form'),$('confirm-form')])form.addEventListener('click',e=>{if(e.target.closest('button[type=submit]'))e.stopPropagation();});
 $('username').addEventListener('input',()=>{validName=false;nameVersion++;updateConfirm();clearTimeout(timer);timer=setTimeout(checkName,300);});
 $('send').addEventListener('click',async()=>{const button=$('send');if(!$('phone').reportValidity())return;button.disabled=true;$('error').hidden=true;
  try{const r=await api('send',{phone:$('phone').value});id=r.id;sessionStorage.setItem('sms-activation-id',id);$('verify').disabled=false;$('code').focus();let left=60;button.textContent=`${left} 秒后重发`;const interval=setInterval(()=>{left--;button.textContent=left?`${left} 秒后重发`:'重新发送';if(!left){clearInterval(interval);button.disabled=false;}},1000);}catch(e){button.disabled=false;showError(e);}
 });
 $('phone-form').addEventListener('submit',async e=>{e.preventDefault();$('verify').disabled=true;$('error').hidden=true;try{await draw(await api('verify',{id,code:$('code').value}));}catch(e){showError(e);}finally{$('verify').disabled=!id;}});
 $('confirm-form').addEventListener('submit',async e=>{e.preventDefault();if(!validName||submitting)return;submitting=true;updateConfirm();$('error').hidden=true;
  try{await draw(await api('confirm',{id,username:$('username').value,password:$('password').disabled?'':$('password').value,verifyPassword:$('password-verify').disabled?'':$('password-verify').value,acknowledge:$('acknowledge').checked}));$('password').value=$('password-verify').value='';}catch(e){showError(e);}finally{submitting=false;updateConfirm();}
 });
 if(id)api('preview',{id}).then(draw).catch(()=>restart());
})();
