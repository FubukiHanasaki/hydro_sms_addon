/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
(() => {
 'use strict';
 const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=String(text);if(cls)n.className=cls;return n;};
 let active;
 const number=v=>v==null?'—':Number.isInteger(v)?String(v):Number(v).toFixed(2);
 function alphabet(n){let s='';for(n++;n;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;}
 async function canvasFor(data){
  await document.fonts.ready;
  const cols=[['名次',80],['选手',320],...data.problems.map((p,i)=>[alphabet(i),86]),['总分',105],['赛前 Rating',130],['赛后 Rating',130],['涨跌',100]];
  const width=Math.max(1100,cols.reduce((s,c)=>s+c[1],0)+80),height=246+Math.max(data.rows.length,1)*58;
  const scale=Math.min(2,Math.floor(32760/Math.max(width,height)),Math.sqrt(48000000/(width*height)));
  if(scale<1)throw Error('图片过大，请选择更少的名次');
  const canvas=el('canvas');canvas.width=Math.floor(width*scale);canvas.height=Math.floor(height*scale);const g=canvas.getContext('2d');if(!g)throw Error('浏览器不支持生成图片');g.scale(scale,scale);g.fillStyle='#fff';g.fillRect(0,0,width,height);
  const font=(size,weight=400)=>`${weight} ${size}px "Noto Sans CJK SC", "Microsoft YaHei", "WenQuanYi Micro Hei", sans-serif`;
  function text(value,x,y,size=18,weight=400,color='#111',max=200){g.font=font(size,weight);g.fillStyle=color;let s=String(value);while(s.length>1&&g.measureText(s).width>max)s=s.slice(0,-2)+'…';g.fillText(s,x,y);}
  g.fillStyle='#3498db';g.fillRect(40,36,5,64);text(data.title,60,65,28,700,'#111',width-110);
  text(`${data.difficulty} · ${data.rated?'Rated':'Unrated'} · ${data.ratingStatus} · ${data.top?`前 ${data.top} 名`:'全部选手'} · 共 ${data.total} 人`,60,99,16,400,'#111',width-110);
  g.fillStyle='#edf4fa';g.fillRect(40,129,width-80,44);let x=52;
  for(const [label,w]of cols){text(label,x,157,16,600,'#111',w-14);x+=w;}
  data.rows.forEach((r,index)=>{const y=173+index*58;if(index%2===1){g.fillStyle='#f7f9fc';g.fillRect(40,y,width-80,58);}g.strokeStyle='#e4e9ef';g.beginPath();g.moveTo(40,y+58);g.lineTo(width-40,y+58);g.stroke();
   const values=[r.rank,r.name,...r.scores.map(number),number(r.score),number(r.before),number(r.after),r.delta==null?'—':`${r.delta>0?'+':''}${number(r.delta)}`];let x=52;
   values.forEach((v,i)=>{text(v,x,y+36,i===1?17:18,i===0||i===values.length-1?700:400,i===values.length-1&&r.delta!=null?(r.delta>0?'#087f45':r.delta<0?'#c0392b':'#111'):'#111',cols[i][1]-14);x+=cols[i][1];});
  });
  if(!data.rows.length)text('暂无正式成绩',60,211);
  const when=new Date(data.endAt).toLocaleString('zh-CN',{hour12:false});text(`正式比赛成绩 · ${when}`,40,height-25,14,400,'#111',width-80);
  canvas.setAttribute('role','img');canvas.setAttribute('aria-label',`${data.title}，${data.rows.length} 位选手的逐题得分和 Rating 涨跌`);return canvas;
 }
 async function open(base,domain,id){
  if(active?.isConnected){active.focus();return;}
  const d=el('dialog',undefined,'sms-standings-dialog'),header=el('header'),h=el('h2','榜单图片'),close=el('button','×','link');close.type='button';close.setAttribute('aria-label','关闭');close.onclick=()=>d.close();header.append(h,close);
  const toolbar=el('div',undefined,'sms-standings-toolbar'),label=el('label','榜单范围'),select=el('select',undefined,'select');select.setAttribute('aria-label','榜单范围');for(const [v,t]of [[3,'前 3 名'],[5,'前 5 名'],[10,'前 10 名'],[20,'前 20 名'],[50,'前 50 名'],[100,'前 100 名'],[0,'全部选手'],['custom','自定义名次']]){const o=el('option',t);o.value=v;select.append(o);}select.value='10';label.append(select);const custom=el('input',undefined,'textbox');custom.type='number';custom.min='1';custom.max='500';custom.value='10';custom.hidden=true;custom.setAttribute('aria-label','自定义前几名');label.append(custom);const status=el('span');status.setAttribute('role','status');toolbar.append(label,status);
  const notice=el('p',undefined,'sms-bulk-error');notice.setAttribute('role','alert');notice.hidden=true;const preview=el('div',undefined,'sms-standings-preview');const footer=el('footer'),save=el('button','保存 PNG 图片','primary rounded button');save.type='button';save.disabled=true;footer.append(save);d.append(header,toolbar,notice,preview,footer);active=d;document.body.append(d);d.showModal();let serial=0,current,controller;
  async function load(){const request=++serial;controller?.abort();const top=select.value==='custom'?Number(custom.value):Number(select.value);if(!Number.isSafeInteger(top)||top<0||top>500||select.value==='custom'&&top===0){current=null;preview.replaceChildren();status.textContent='';save.disabled=true;notice.textContent='请输入 1–500 的整数名次';notice.hidden=false;return;}controller=new AbortController();save.disabled=true;notice.hidden=true;status.textContent='正在生成…';preview.setAttribute('aria-busy','true');try{
   const response=await fetch(`${base}/${encodeURIComponent(domain)}/${encodeURIComponent(id)}/standings?top=${top}`,{credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'},signal:controller.signal});const value=await response.json();if(!response.ok||!value.data)throw Error(value.message||'榜单读取失败');const canvas=await canvasFor(value.data);if(request!==serial||!d.open)return;current={canvas,data:value.data};preview.replaceChildren(canvas);status.textContent=`${value.data.ratingStatus} · ${value.data.rows.length} 人`;save.disabled=false;
  }catch(error){if(error.name==='AbortError')return;if(request!==serial)return;current=null;preview.replaceChildren();notice.textContent=error.message;notice.hidden=false;status.textContent='';}finally{if(request===serial)preview.removeAttribute('aria-busy');}}
  select.onchange=()=>{custom.hidden=select.value!=='custom';load();};custom.onchange=load;save.onclick=async()=>{if(!current)return;save.disabled=true;try{await load();if(!current||!d.open)return;const blob=await new Promise(resolve=>current.canvas.toBlob(resolve,'image/png'));if(!blob)throw Error('图片生成失败，请缩小榜单范围');const url=URL.createObjectURL(blob),a=el('a');a.href=url;a.download=`${current.data.title.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').slice(0,80)}-榜单.png`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(error){notice.textContent=error.message;notice.hidden=false;}finally{save.disabled=!current;}};
  d.addEventListener('close',()=>{active=null;++serial;controller?.abort();d.remove();});await load();
 }
 globalThis.SmsStandingsImage={open};
})();
