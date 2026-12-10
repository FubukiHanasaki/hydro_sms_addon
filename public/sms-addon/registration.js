/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
(()=>{
 const dialog=document.getElementById('sms-registration-dialog');if(!dialog)return;let trigger;
 const registerPath=/^\/(?:d\/[^/]+\/)?register\/?$/;
 function guestLink(container,url){const guest=container.querySelector('a[href*="registration=guest"]');url.search='?registration=guest';url.hash='';guest.href=url.href;}
 function animateSignin(signin,anchor,url){
  const content=signin.querySelector('.dialog__content'),main=signin.querySelector('.dialog--signin__main'),bg=signin.querySelector('.dialog--signin__bg'),side=signin.querySelector('.dialog--signin__side');
  if(!content||!main||!bg||!side)return false;
  let panel=bg.querySelector('.sms-signin-registration'),back=content.querySelector('.sms-signin-return');
  if(!panel){
   panel=document.createElement('section');panel.className='sms-signin-registration';panel.setAttribute('aria-label','请选择注册方式');panel.inert=true;
   const title=document.createElement('h2');title.textContent='请选择注册方式';panel.append(title,dialog.querySelector('.sms-register-choices').cloneNode(true));bg.append(panel);
   back=document.createElement('button');back.type='button';back.className='sms-signin-return';back.textContent='返回登录';back.tabIndex=-1;content.append(back);
   let restoredByEscape=false;const restore=()=>{if(!signin.classList.contains('sms-signin-registering'))return;signin.classList.remove('sms-signin-registering');main.inert=false;panel.inert=true;side.inert=false;back.tabIndex=-1;main.querySelector('input[name=uname]')?.focus({preventScroll:true});};
   back.addEventListener('click',restore);
   document.addEventListener('keydown',e=>{if(e.key==='Tab'&&signin.classList.contains('sms-signin-registering')){const controls=[...panel.querySelectorAll('a[href]'),back],i=controls.indexOf(document.activeElement);if(e.shiftKey&&i<=0){e.preventDefault();controls.at(-1).focus();}else if(!e.shiftKey&&(i<0||i===controls.length-1)){e.preventDefault();controls[0].focus();}}if(e.key==='Escape'&&signin.classList.contains('sms-signin-registering')){e.preventDefault();e.stopPropagation();restoredByEscape=true;restore();}},true);
   // Hydro closes dialogs on keyup; consume the matching Escape as well.
   document.addEventListener('keyup',e=>{if(e.key==='Escape'&&restoredByEscape){e.stopPropagation();restoredByEscape=false;}},true);
   new MutationObserver(()=>{if(getComputedStyle(signin).display==='none')restore();}).observe(signin,{attributes:true,attributeFilter:['style']});
  }
  const target={left:bg.offsetLeft+30,top:bg.offsetTop+bg.offsetHeight-64,width:120,height:40};
  content.style.setProperty('--sms-return-x',`${target.left}px`);content.style.setProperty('--sms-return-y',`${target.top}px`);
  main.style.setProperty('--sms-login-x',`${target.left-main.offsetLeft}px`);main.style.setProperty('--sms-login-y',`${target.top-main.offsetTop}px`);main.style.setProperty('--sms-login-sx',String(target.width/main.offsetWidth));main.style.setProperty('--sms-login-sy',String(target.height/main.offsetHeight));
  side.style.setProperty('--sms-side-shift',`${-side.offsetLeft}px`);guestLink(panel,url);
  signin.classList.add('sms-signin-registering');main.inert=true;side.inert=true;panel.inert=false;back.tabIndex=0;panel.querySelector('h2').tabIndex=-1;panel.querySelector('h2').focus({preventScroll:true});return true;
 }
 dialog.querySelector('[data-registration-close]').addEventListener('click',()=>dialog.close());
 dialog.addEventListener('click',e=>{if(e.target!==dialog)return;const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();});
 dialog.addEventListener('close',()=>trigger?.focus());
 document.addEventListener('click',e=>{
  if(e.button||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
  const anchor=e.target.closest('a[href]');if(!anchor||anchor.target==='_blank'||anchor.hasAttribute('download'))return;
  const url=new URL(anchor.href,location.href);if(url.origin!==location.origin||!registerPath.test(url.pathname)||url.searchParams.get('registration')==='guest')return;
  e.preventDefault();e.stopImmediatePropagation();trigger=anchor;
  const signin=anchor.closest('.dialog--signin');if(signin&&animateSignin(signin,anchor,url))return;
  guestLink(dialog,url);if(!dialog.open)dialog.showModal();const title=dialog.querySelector('h2');title.tabIndex=-1;title.focus();
 },true);
})();
