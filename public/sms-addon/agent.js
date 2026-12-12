/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
(() => {
  'use strict';
  const $ = key => document.getElementById('ag-'+key);
  const request = new URLSearchParams(location.search).get('request');
  const api = '/sms/api/agent';
  let busy = false, state;
  function el(tag, label, cls) {
    const node = document.createElement(tag);
    if (label != null) node.textContent = label;
    if (cls) node.className = cls;
    return node;
  }
  const time = t => t ? new Date(t).toLocaleString('zh-CN',{hour12:false}) : '未使用';
  function message(label='',error=false){
    $('alert').classList.toggle('warn',error);
    $('alert').textContent=label;
    $('alert').hidden=!label;
    if(label) $('alert').scrollIntoView({block:'nearest'});
  }
  async function run(work) {
    if(busy)return;
    busy=true;
    const buttons=[...document.querySelectorAll('#sms-agent button:enabled')];
    buttons.forEach(b=>b.disabled=true);
    try { message(); await work(); }
    catch(e){message(e.message,true);}
    finally {busy=false;buttons.forEach(b=>b.disabled=false);}
  }
  async function send(body){
    const response=await fetch(api+(request&&!body?'?request='+encodeURIComponent(request):''),{
      credentials:'same-origin',method:body?'POST':'GET',cache:'no-store',
      headers:{Accept:'application/json','X-SMS-Request':'1','Content-Type':'application/json'},
      body:body?JSON.stringify(body):undefined,
    });
    const r=await response.json().catch(()=>null);
    if(!response.ok||!r?.data)throw Error(r?.message||'请确认登录状态后重试');
    return r.data;
  }
  function options(id,items){
    $(id).replaceChildren(...items.map(([key,label])=>{
      const l=el('label'),input=el('input');
      input.type='checkbox';input.value=key;
      l.append(input,document.createTextNode(' '+label));
      return l;
    }));
  }
  const selected=id=>[...$(id).querySelectorAll('input:checked')].map(i=>i.value);
  function row(title,summary,secondary){
    const item=el('div',null,'ag-item'),main=el('div',null,'ag-fill');
    main.append(el('strong',title),el('div',summary),el('div',secondary,'ag-note'));
    item.append(main);
    return item;
  }
  function action(item,label,op,id,confirm){
    const b=el('button',label,'rounded button'+(op==='approve'?' primary':''));
    b.type='button';
    b.onclick=()=>run(async()=>{
      if(confirm&&!await SmsConfirm(confirm,label))return;
      const result=await send({action:op,id});
      await load();
      message(result.result?.contestId?'已创建比赛 '+result.result.contestId:label+'成功');
    });
    item.append(b);
  }
  function describe(s){
    const fields={
      domainId:'班级与子域',contestId:'比赛 ID',title:'标题',content:'正文',previousTitle:'原标题',hidden:'隐藏题目',owner:'创建者 UID',pid:'题目 ID',pids:'题目编号',
      begin:'开赛',end:'结束',difficulty:'难度',defaultAttend:'默认参赛',enabled:'启用',version:'版本',id:'编号',problems:'题目',
      participants:'参赛人数',records:'提交记录数',published:'已发布 Rating',affected:'受影响人数',predictions:'预计 Rating 变化',
      name:'姓名',username:'用户名',gender:'性别',status:'状态',grade:'年级',school:'学校',teacherNo:'工号',campus:'校区',
      joined:'加入班级',kind:'类型',roleOnly:'仅修改身份',uid:'UID',hydroUid:'账号 UID',teacherUid:'任课教师 UID',basic:'基本资料',
      from:'起始日期',to:'结束日期',location:'地点',remark:'备注',slots:'每周时段',weekday:'星期',date:'日期',start:'开始',
      lessons:'课次预览',count:'课次数',counts:'处理统计',items:'导入明细',selected:'选中',reason:'原因',row:'行号',
      batchId:'离线批次',overwrite:'覆盖情况',required:'需要覆盖',targets:'原成绩',previousBatch:'原批次',score:'分数',
      submissions:'提交明细',language:'语言',file:'文件',blank:'空提交',before:'原值',after:'新值',delta:'变化',
      displayName:'显示名',profileName:'档案姓名',enrollmentDate:'入学日期',currentStage:'学习阶段'
    };
    function render(v,level){
      if(v===null||v===undefined||v==='')return '无';
      if(typeof v==='boolean')return v?'是':'否';
      if(typeof v!=='object')return JSON.stringify(v);
      const pad='  '.repeat(level);
      if(Array.isArray(v))return v.length?v.map((r,i)=>pad+(i+1)+'. '+render(r,level+1).trimStart()).join('\n'):'无';
      return Object.entries(v).filter(([k])=>!['hash','previewToken','previousHash'].includes(k)).map(([k,x])=>
        pad+(Object.hasOwn(fields,k)?fields[k]:k)+'  '+(x&&typeof x==='object'?'\n':'')+render(x,level+1)).join('\n');
    }
    return render(s,0);
  }
  function openForm(){
    const req=state.request;
    $('form').reset();
    $('form').hidden=false;
    $('new').hidden=true;
    $('name').readOnly=!!req;
    $('name').value=req?.name||'';
    $('title').textContent=req?'确认 MCP 客户端授权':'新建个人令牌';
    $('request').hidden=!req;
    $('mode').disabled=!!req&&!req.write;
    if(req)$('request').textContent='请核对客户端和回调地址。仅在本人发起连接时授权。回调地址为 '+req.redirect;
    $('submit').textContent=req?'允许连接':'生成令牌';
    $('cancel').textContent=req?'拒绝':'取消';
    options('modules',Object.entries(state.modules));
    options('domains',state.domains.map(d=>[d._id,(d.name||d._id)+' ('+d._id+')']));
    $('domains').hidden=false;
    $('write-info').hidden=true;
    if(!req)$('name').focus();
  }
  async function load(){
    state=await send();
    const {grants,pending,events,modules,endpoint,enabled,warning}=state;
    $('connect').hidden=!endpoint;
    $('address').value=endpoint;
    $('new').hidden=!enabled||!!request||!$('form').hidden||!$('secret').hidden;
    if(warning||!enabled)message(warning||'当前账号没有创建授权的权限。已有授权仍可撤销。',true);
    $('list').replaceChildren();
    if(!grants.length)$('list').append(el('div','暂无授权'));
    for(const g of grants){
      const until=+new Date(g.expiresAt);
      const status=g.revokedAt?'已撤销':until<=Date.now()?'已过期':g.write?'可写入':'只读';
      const item=row(g.agent,g.modules.map(m=>modules[m]).join('、')+' · '+(g.domains==='*'?'全部可访问范围':g.domains.join('、')),
        (g.kind==='oauth'?'OAuth':'个人令牌')+' · 到期 '+time(g.expiresAt)+' · 最近使用 '+time(g.lastUsed));
      item.querySelector('strong').after(el('span',status,'ag-tag'));
      if(!g.revokedAt&&until>Date.now())action(item,'撤销','revoke',g._id,'撤销后该客户端将无法继续调用，未执行的请求也会失效。');
      $('list').append(item);
    }
    $('inbox').hidden=!pending.length;
    $('pending').replaceChildren();
    for(const p of pending){
      const g=grants.find(x=>x._id===p.grant);
      const s=p.summary;
      const detail=[s.domainId,s.title||s.basic?.name,s.overwrite?.required?'将覆盖原有成绩':'',s.published?'将重算 Rating':''].filter(Boolean);
      const item=row(p.title||p.tool,detail.join(' · '),(g?.agent||'已授权客户端')+' · 截止 '+time(p.expiresAt));
      const details=el('details');
      details.append(el('summary','核对操作内容'),el('pre',describe(s)));
      details.open=true;
      item.append(details);
      action(item,'驳回','reject',p._id);
      action(item,'确认执行','approve',p._id,'即将执行「'+(p.title||p.tool)+'」。请确认已核对操作内容及影响范围。');
      $('pending').append(item);
    }
    $('events').replaceChildren();
    if(!events.length)$('events').append(el('div','暂无调用记录'));
    for(const e of events)$('events').append(row(e.agent+' · '+e.outcome,[e.title,e.target].filter(Boolean).join(' · '),time(e.at)));
  }
  function forget(){
    $('token').value='';$('secret').hidden=true;
    $('new').hidden=!state?.enabled||!!request;
  }
  function copy(id){
    return run(async()=>{
      try{await navigator.clipboard.writeText($(id).value);message('已复制');}
      catch{$(id).select();message('请按 Ctrl+C 或使用系统复制功能');}
    });
  }
  $('copy').onclick=()=>copy('address');
  $('copy-token').onclick=()=>copy('token');
  $('finish').onclick=forget;
  $('new').onclick=openForm;
  $('refresh').onclick=()=>run(load);
  $('mode').onchange=()=>$('write-info').hidden=$('mode').value!=='write';
  $('all').onchange=()=>$('domains').hidden=$('all').checked;
  $('cancel').onclick=()=>run(async()=>{
    if(request){location.replace((await send({action:'deny',id:request})).redirect);return;}
    $('form').hidden=true;$('new').hidden=false;
  });
  $('form').onsubmit=e=>{
    e.preventDefault();
    run(async()=>{
      const modules=selected('modules'),domains=$('all').checked?'*':selected('domains');
      if(!modules.length||!domains.length)throw Error('请至少选择一个模块和一个班级范围');
      const result=await send({action:request?'allow':'create',id:request,agent:$('name').value,days:Number($('days').value),
        modules,domains,write:$('mode').value==='write'});
      if(request){location.replace(result.redirect);return;}
      $('form').hidden=true;$('token').value=result.token;$('secret').hidden=false;
      await load();
    });
  };
  window.addEventListener('pagehide',forget);
  run(async()=>{await load();if(request&&state.enabled&&state.endpoint)openForm();});
})();