/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
// Synthetic UI walkthrough: no activation API, SMS, or account writes.
(()=>{
 const root=document.getElementById('sms-activation');if(!root)return;
 const $=id=>document.getElementById('activation-'+id),forms=['student-form','selection-form','phone-form','confirm-form','result'];
 function screen(key,n){for(const form of forms)$(form).hidden=form!==key;for(const[i,li]of root.querySelectorAll('.activation-steps li').entries())if(i===n)li.setAttribute('aria-current','step');else li.removeAttribute('aria-current');}
 let student='张三';$('name').value=student;$('phone').value='13800000000';
 $('code').required=false;$('code').disabled=true;$('code').placeholder='无需短信';$('send').disabled=true;$('send').textContent='短信未接入';$('verify').disabled=false;$('verify').textContent='预览账号设置';
 $('password').placeholder=$('password-verify').placeholder='正式激活时填写';$('confirm').textContent='预览激活结果';
 const badge=document.createElement('span');badge.textContent='示例班级';$('classes').append(badge);$('username-state').textContent='预览模式不检查账号占用';
 const passwords=()=>{const existing=$('preview-account').value==='existing';$('password-fields').hidden=existing&&!$('change-password').checked;for(const input of[$('password'),$('password-verify')])input.disabled=true;};
 for(const form of forms.slice(0,4).map($))form.addEventListener('click',e=>{if(e.target.closest('button[type=submit]'))e.stopPropagation();});
 $('student-form').addEventListener('submit',e=>{e.preventDefault();student=$('name').value.trim();const label=document.createElement('label');label.className='activation-candidate';const radio=document.createElement('input');radio.type='radio';radio.name='preview-student';radio.required=true;radio.addEventListener('change',()=>{$('select').disabled=false;});const info=document.createElement('span'),name=document.createElement('strong'),details=document.createElement('span');name.textContent=student;details.textContent='示例班级';info.append(name,details);label.append(radio,info);$('candidates').replaceChildren(label);$('select').disabled=true;screen('selection-form',0);});
 $('selection-form').addEventListener('submit',e=>{e.preventDefault();$('selected').textContent=student+' · 示例班级';screen('phone-form',1);});
 $('phone-form').addEventListener('submit',e=>{e.preventDefault();const existing=$('preview-account').value==='existing';$('student').textContent=student;$('username').value=existing?'existing_student':'zhangsan';$('existing').hidden=!existing;$('existing').textContent='此手机号已绑定账号 existing_student，确认后将学生档案、班级和学习记录关联至该账号。';$('password-choice').hidden=!existing;$('change-password').checked=false;passwords();$('acknowledge').checked=false;$('confirm').disabled=true;screen('confirm-form',2);});
 $('change-password').addEventListener('change',passwords);$('acknowledge').addEventListener('change',()=>{$('confirm').disabled=!$('acknowledge').checked;});
 $('back').addEventListener('click',()=>screen('phone-form',1));const restart=()=>{$('acknowledge').checked=false;$('confirm').disabled=true;screen('student-form',0);};$('search-back').addEventListener('click',restart);$('student-back').addEventListener('click',restart);
 $('confirm-form').addEventListener('submit',e=>{e.preventDefault();if(!$('acknowledge').checked)return;screen('result',3);$('result-title').textContent='激活完成（预览）';$('result-text').textContent=`登录用户名：${$('username').value}`;$('login').hidden=true;});
 const button=document.createElement('button');button.type='button';button.className='rounded button';button.textContent='重新预览';button.addEventListener('click',restart);$('result').append(button);
})();
