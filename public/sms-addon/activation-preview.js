/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
// A synthetic UI walkthrough, deliberately separate from the activation API.
(()=>{
 const root=document.getElementById('sms-activation');if(!root)return;
 const $=id=>document.getElementById('activation-'+id);
 function step(n){for(const[i,li]of root.querySelectorAll('.activation-steps li').entries())if(i===n)li.setAttribute('aria-current','step');else li.removeAttribute('aria-current');}
 $('phone').value='13800000000';$('phone').readOnly=true;
 $('code').required=false;$('code').disabled=true;$('code').placeholder='无需短信';
 $('send').disabled=true;$('send').textContent='短信未接入';
 $('verify').disabled=false;$('verify').textContent='预览学生确认';
 $('student').textContent='张三';const badge=document.createElement('span');badge.textContent='示例班级';$('classes').append(badge);
 $('username').value='zhangsan';$('username-state').textContent='预览模式不检查账号占用';
 $('password').disabled=$('password-verify').disabled=true;
 $('password').placeholder=$('password-verify').placeholder='正式激活时填写';
 $('back').textContent='返回手机验证';$('confirm').textContent='预览激活结果';
 for(const form of[$('phone-form'),$('confirm-form')])form.addEventListener('click',e=>{if(e.target.closest('button[type=submit]'))e.stopPropagation();});
 $('phone-form').addEventListener('submit',e=>{e.preventDefault();$('phone-form').hidden=true;$('confirm-form').hidden=false;step(1);});
 $('acknowledge').addEventListener('change',()=>{$('confirm').disabled=!$('acknowledge').checked;});
 $('back').addEventListener('click',()=>{$('phone-form').hidden=false;$('confirm-form').hidden=true;step(0);});
 $('confirm-form').addEventListener('submit',e=>{e.preventDefault();if(!$('acknowledge').checked)return;$('confirm-form').hidden=true;$('result').hidden=false;$('result-title').textContent='激活完成（预览）';$('result-text').textContent=`登录用户名：${$('username').value}`;$('login').hidden=true;step(2);});
 const restart=document.createElement('button');restart.type='button';restart.className='rounded button';restart.textContent='重新预览';restart.addEventListener('click',()=>{$('result').hidden=true;$('phone-form').hidden=false;$('acknowledge').checked=false;$('confirm').disabled=true;step(0);});$('result').append(restart);
})();
