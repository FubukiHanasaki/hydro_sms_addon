/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
(() => {
 'use strict';
 const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=String(text);if(cls)n.className=cls;return n;};
 let active;
 const number=v=>v==null?'—':Number.isInteger(v)?String(v):Number(v).toFixed(2);
 function alphabet(n){let s='';for(n++;n;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;}
 async function canvasFor(data,anonymous=false){
  await document.fonts.ready;
  const cols=[['名次',84],['选手',280],...data.problems.map((p,i)=>[alphabet(i),86]),['总分',112],['Rating',120],['涨跌',110],['称号',284]];
  const width=cols.reduce((s,c)=>s+c[1],0)+80,rowHeight=90;
  const font=(size,weight=400)=>`${weight} ${size}px "Noto Sans CJK SC", "Microsoft YaHei", "WenQuanYi Micro Hei", sans-serif`;
  // Measure the heading before sizing the canvas; long contest titles get two lines.
  const measure=el('canvas').getContext('2d');if(!measure)throw Error('浏览器不支持生成图片');
  function lines(value,max,size,weight=400,count=2){
   measure.font=font(size,weight);const result=[];let line='';
   for(const ch of String(value)){if(line&&measure.measureText(line+ch).width>max){result.push(line);line=ch;}else line+=ch;}
   if(line)result.push(line);if(result.length>count){result.length=count;let last=result[count-1];while(last&&measure.measureText(last+'…').width>max)last=last.slice(0,-1);result[count-1]=last+'…';}return result;
  }
  const titleLines=lines(data.title,width-112,38,700),headerHeight=132+titleLines.length*48,tableY=headerHeight+28;
  const height=tableY+54+Math.max(data.rows.length,1)*rowHeight+76;
  const scale=Math.min(2,32760/Math.max(width,height),Math.sqrt(48000000/(width*height)));
  if(scale<.5)throw Error('图片过大，请选择更少的名次');
  const canvas=el('canvas');canvas.width=Math.floor(width*scale);canvas.height=Math.floor(height*scale);const g=canvas.getContext('2d');if(!g)throw Error('浏览器不支持生成图片');g.scale(scale,scale);g.fillStyle='#fff';g.fillRect(0,0,width,height);
  function text(value,x,y,size=18,weight=400,color='#15283b',max=200,align='left'){
   g.font=font(size,weight);g.fillStyle=color;g.textAlign=align;const chars=Array.from(String(value));let s=chars.join('');while(chars.length&&g.measureText(s).width>max){chars.pop();s=chars.join('')+'…';}g.fillText(s,x,y);g.textAlign='left';
  }
  function rect(x,y,w,h,color){g.fillStyle=color;g.fillRect(x,y,w,h);}
  function soften(color){const rgb=color.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i);if(!rgb)return color;const c=rgb.slice(1).map(v=>parseInt(v,16)),gray=c[0]*.2126+c[1]*.7152+c[2]*.0722;return `rgb(${c.map(v=>Math.round(v*.68+gray*.32)).join(',')})`;}
  function changeBadge(x,y,demoted,color){
   g.fillStyle=color;g.globalAlpha=.09;g.beginPath();g.roundRect(x,y,76,26,5);g.fill();g.globalAlpha=1;
   // Draw a filled directional icon, rather than relying on a font's arrow glyph.
   const points=[[0,6],[6,0],[12,6],[8,6],[8,13],[4,13],[4,6]];
   g.beginPath();points.forEach(([px,py],i)=>g[i?'lineTo':'moveTo'](x+9+px,y+6+(demoted?13-py:py)));g.closePath();g.fillStyle=color;g.fill();
   text(demoted?'降级':'晋级',x+29,y+19,14,700,color,40);
  }
  const ink='#15283b',gold='#e2b44d';
  const headerFill=g.createLinearGradient(0,0,width,headerHeight);headerFill.addColorStop(0,'#f4f8fc');headerFill.addColorStop(1,'#e7f1fb');rect(0,0,width,headerHeight,headerFill);rect(0,headerHeight-3,width,3,'#85b2da');rect(40,34,5,28,gold);
  const badge=data.rated?'Rated':'Unrated';rect(58,32,data.rated?88:108,32,data.rated?'#128451':'#40536a');
  text(badge,72,55,18,700,'#fff');
  text(`${data.difficulty}  /  ${data.ratingStatus}`,data.rated?164:184,55,18,500,ink,width-240);
  titleLines.forEach((line,i)=>text(line,52,112+i*48,38,700,ink,width-104));
  text(`${data.top?`前 ${data.top} 名`:'全部选手'}  ·  共 ${data.total} 人`,52,headerHeight-24,17,500,ink,width-104);
  rect(40,tableY,width-80,54,'#edf2f7');let x=40;
  const totalIndex=data.problems.length+2;
  for(let i=0;i<cols.length;i++){const [label,w]=cols[i];if(i===totalIndex)rect(x,tableY,w,54,'#dbeafb');text(label,i===1||i===cols.length-1?x+16:x+w/2,tableY+34,16,600,ink,w-24,i===1||i===cols.length-1?'left':'center');x+=w;}
  data.rows.forEach((r,index)=>{
   const y=tableY+54+index*rowHeight,podium=r.rank>=1&&r.rank<=3,accent=['',gold,'#8295ac','#b87a54'][r.rank];
   rect(40,y,width-80,rowHeight,index%2?'#f6f8fb':'#fff');
   if(podium)rect(40,y,4,rowHeight,accent);
   let x=40;
   if(podium){rect(x+18,y+24,46,42,r.rank===1?'#fff0c9':r.rank===2?'#e6ecf3':'#f3e5db');text(r.rank,x+41,y+54,28,800,ink,42,'center');}
   else text(r.rank,x+42,y+54,23,700,ink,60,'center');
   x+=cols[0][1];const nameLines=lines(anonymous?`选手${index+1}`:r.name,cols[1][1]-32,19,600);nameLines.forEach((line,i)=>text(line,x+16,y+(nameLines.length>1?37:53)+i*25,19,600,ink,cols[1][1]-32));x+=cols[1][1];
   data.problems.forEach((p,i)=>{text(number(r.scores[i]),x+43,y+53,20,r.scores[i]===p.fullScore||r.scores[i]!=null&&p.medianScore!=null&&r.scores[i]<p.medianScore?700:400,r.scores[i]!=null&&p.medianScore!=null&&r.scores[i]<p.medianScore?'#b13d39':r.scores[i]===p.fullScore?'#087f45':ink,70,'center');x+=86;});
   rect(x,y,112,rowHeight,podium?'#e7f0fa':'#eff4fa');text(number(r.score),x+56,y+56,29,800,ink,98,'center');x+=112;
   const after=r.afterTitle,before=r.beforeTitle,changed=after&&before&&after.key!==before.key,demoted=changed&&after.min<before.min;
   const titleColor=after?(demoted?soften(after.color):after.color):ink;
   text(number(r.after),x+60,y+54,23,700,titleColor,102,'center');x+=120;
   const delta=r.delta==null?'—':`${r.delta>0?'+':''}${number(r.delta)}`;
   text(delta,x+55,y+54,25,800,r.delta>0?'#087f45':r.delta<0?'#b13d39':ink,96,'center');x+=110;
   if(changed){text(after.title,x+16,y+36,18,700,titleColor,252);changeBadge(x+16,y+48,demoted,titleColor);}
   else text(after?.title??'—',x+16,y+53,18,600,titleColor,252);
   rect(40,y+rowHeight-1,width-80,1,'#dfe6ee');
  });
  if(!data.rows.length)text('暂无正式成绩',60,tableY+108);
  const when=new Date(data.endAt).toLocaleString('zh-CN',{hour12:false});text(when,40,height-27,15,500,ink,width-80);
  canvas.setAttribute('role','img');canvas.setAttribute('aria-label',`${data.title}，${anonymous?'匿名榜单，':''}${data.rows.length} 位选手的逐题得分、赛后 Rating、涨跌和称号变化`);return canvas;
 }
 async function open(base,domain,id){
  if(active?.isConnected){active.focus();return;}
  const d=el('dialog',undefined,'sms-standings-dialog'),header=el('header'),h=el('h2','榜单图片'),close=el('button','×','link');close.type='button';close.setAttribute('aria-label','关闭');close.onclick=()=>d.close();header.append(h,close);
  const toolbar=el('div',undefined,'sms-standings-toolbar'),label=el('label','榜单范围','sms-standings-range'),select=el('select',undefined,'select');select.setAttribute('aria-label','榜单范围');for(const [v,t]of [[3,'前 3 名'],[5,'前 5 名'],[10,'前 10 名'],[20,'前 20 名'],[50,'前 50 名'],[100,'前 100 名'],[0,'全部选手'],['custom','自定义名次']]){const o=el('option',t);o.value=v;select.append(o);}select.value='10';const custom=el('input',undefined,'textbox');custom.type='number';custom.min='1';custom.max='500';custom.value='10';custom.hidden=true;custom.setAttribute('aria-label','自定义前几名');const rangeControls=el('span',undefined,'sms-standings-range-controls');rangeControls.append(select,custom);label.append(rangeControls);const status=el('span');status.setAttribute('role','status');const anonymousLabel=el('label',undefined,'sms-standings-anonymous'),anonymous=el('input');anonymous.type='checkbox';anonymousLabel.append(anonymous,document.createTextNode('匿名模式'));toolbar.append(label,anonymousLabel,status);
  const notice=el('p',undefined,'sms-bulk-error');notice.setAttribute('role','alert');notice.hidden=true;const preview=el('div',undefined,'sms-standings-preview');const footer=el('footer'),save=el('button','保存 PNG 图片','primary rounded button');save.type='button';save.disabled=true;footer.append(save);d.append(header,toolbar,notice,preview,footer);active=d;document.body.append(d);d.showModal();let serial=0,current,controller,cached,displayedAnonymous=false;
  async function load(reuse=false){const request=++serial,anonymize=anonymous.checked;controller?.abort();current=null;preview.classList.toggle('sms-standings-concealed',anonymize&&!displayedAnonymous);const top=select.value==='custom'?Number(custom.value):Number(select.value);if(!Number.isSafeInteger(top)||top<0||top>500||select.value==='custom'&&top===0){current=null;preview.replaceChildren();status.textContent='';save.disabled=true;notice.textContent='请输入 1–500 的整数名次';notice.hidden=false;preview.removeAttribute('aria-busy');return;}controller=new AbortController();save.disabled=true;notice.hidden=true;status.textContent='正在生成…';preview.setAttribute('aria-busy','true');try{
   let data;if(reuse===true&&cached?.top===top)data=cached.data;else{const response=await fetch(`${base}/${encodeURIComponent(domain)}/${encodeURIComponent(id)}/standings?top=${top}`,{credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'},signal:controller.signal});const value=await response.json();if(!response.ok||!value.data)throw Error(value.message||'榜单读取失败');data=value.data;}const canvas=await canvasFor(data,anonymize);if(request!==serial||!d.open)return;cached={top,data};current={canvas,data,anonymous:anonymize};preview.replaceChildren(canvas);displayedAnonymous=anonymize;preview.classList.remove('sms-standings-concealed');status.textContent=`${data.ratingStatus} · ${data.rows.length} 人`;save.disabled=false;
  }catch(error){if(error.name==='AbortError')return;if(request!==serial)return;current=null;cached=null;preview.replaceChildren();notice.textContent=error.message;notice.hidden=false;status.textContent='';}finally{if(request===serial)preview.removeAttribute('aria-busy');}}
  select.onchange=()=>{custom.hidden=select.value!=='custom';load();};custom.onchange=()=>load();anonymous.onchange=()=>load(true);save.onclick=async()=>{if(!current)return;save.disabled=true;try{await load();if(!current||!d.open)return;const snapshot=current,request=serial;const blob=await new Promise(resolve=>snapshot.canvas.toBlob(resolve,'image/png'));if(request!==serial||current!==snapshot||!d.open)return;if(!blob)throw Error('图片生成失败，请缩小榜单范围');const url=URL.createObjectURL(blob),a=el('a');a.href=url;a.download=`${snapshot.data.title.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').slice(0,80)}-${snapshot.anonymous?'匿名榜单':'榜单'}.png`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(error){notice.textContent=error.message;notice.hidden=false;}finally{save.disabled=!current||preview.getAttribute('aria-busy')==='true';}};
  d.addEventListener('close',()=>{active=null;++serial;controller?.abort();d.remove();});await load();
 }
 globalThis.SmsStandingsImage={open};
})();
