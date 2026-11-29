/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
(() => {
 'use strict';
 const form=document.getElementById('contest-editor-form'),advanced=document.getElementById('contest-advanced');
 if(!form||!advanced)return;
 function revealAnchor(){const id=location.hash.slice(1),target=document.getElementById(id);if(id==='offline-contest-settings'||target&&advanced.contains(target)){advanced.open=true;requestAnimationFrame(()=>document.getElementById(id)?.scrollIntoView({block:'start'}));}}
 window.addEventListener('hashchange',revealAnchor);revealAnchor();
 form.addEventListener('invalid',event=>{if(advanced.contains(event.target))advanced.open=true;},true);
})();
