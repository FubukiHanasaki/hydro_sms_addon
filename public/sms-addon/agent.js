/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
(() => {
  'use strict';
  const $ = key => document.getElementById('ag-'+key);
  const request = new URLSearchParams(location.search).get('request');
  const api = '/sms/api/agent';
  let busy = false, state, editing;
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
      message(result.result?.homeworkId?'作业操作已完成 '+result.result.homeworkId:result.result?.contestId?'已创建比赛 '+result.result.contestId:label+'成功');
    });
    item.append(b);
  }
  function describe(s){
    const localTime=new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'long'});
    const fields={
      fileId:'文件编号',sha256:'文件 SHA-256',added:'写入数',replaced:'覆盖文件',renames:'重命名',remove:'移除',
      tags:'标签',label:'展示题号',code:'源码',input:'输入',mode:'模式',lang:'编程语言',config:'配置文件',
      rule:'赛制',visibility:'显示方式',visibleAt:'公开时间',invitationRequired:'需要邀请码',changeInvitation:'修改邀请码',
      maintainers:'维护者',maintainer:'维护者',classIds:'参赛班级',scores:'各题分值',rated:'计入 Rating',archived:'归档',
      recipient:'收件人',action:'操作',message:'消息',pinned:'置顶',changes:'变更',rows:'明细',disabledImmediately:'立即停用',
      trainingId:'训练 ID',dag:'训练节点',requireNids:'先修节点',langs:'允许语言',ioLocked:'IO 已锁定',
      roleName:'角色名',expectedName:'表格姓名',autoHide:'隐藏原题并在赛后恢复',keepOwner:'保留原作者',keepStats:'保留历史统计',warning:'注意',confirmName:'核对子域名称',
      action:'操作',context:'提交场景',topic:'主题',activity:'比赛或作业',replyId:'回复编号',tailId:'楼中楼编号',mode:'方式',
      filename:'文件名',fileId:'文件编号',size:'文件字节数',all:'全部提交',jobId:'任务编号',skip:'跳过',statementChanged:'题面变化',
      confirmedSkips:'确认跳过的行',related:'关联比赛或作业',subject:'提问题号',lang:'语言',code:'提交内容',group:'用户组',
      homeworkId:'作业 ID',assignedTo:'分配范围',assign:'指定分组（空表示全域）',deadline:'正常截止',endAt:'最终截止',beginAt:'开始时间',
      penalties:'补交计分',afterHours:'逾期小时',percent:'保留分数百分比',files:'附件数',effect:'影响',claimed:'已领取人数',problemCount:'题数',state:'状态',
      domainId:'班级与子域',contestId:'比赛 ID',title:'标题',content:'正文',previousTitle:'原标题',hidden:'隐藏题目',owner:'创建者 UID',pid:'题目 ID',pids:'题目编号',
      begin:'开赛',end:'结束',difficulty:'难度',defaultAttend:'默认参赛',enabled:'启用',version:'版本',id:'编号',problems:'题目',
      participants:'参赛人数',records:'提交记录数',published:'已发布 Rating',affected:'受影响人数',predictions:'预计 Rating 变化',
      name:'姓名',username:'用户名',gender:'性别',status:'状态',grade:'年级',school:'学校',teacherNo:'工号',campus:'校区',
      joined:'加入班级',kind:'类型',roleOnly:'仅修改身份',uid:'UID',hydroUid:'账号 UID',teacherUid:'任课教师 UID',basic:'基本资料',
      from:'起始日期',to:'结束日期',location:'地点',remark:'备注',slots:'每周时段',weekday:'星期',date:'日期',start:'开始',
      lessons:'课次预览',count:'数量',counts:'处理统计',items:'导入明细',selected:'选中',reason:'原因',row:'行号',
      batchId:'离线批次',overwrite:'覆盖情况',required:'需要覆盖',targets:'原成绩',previousBatch:'原批次',score:'分数',
      submissions:'提交明细',language:'语言',file:'文件',blank:'空提交',before:'原值',after:'新值',delta:'变化',
      displayName:'显示名',profileName:'档案姓名',enrollmentDate:'入学日期',currentStage:'学习阶段'
    };
    function render(v,level,key){
      if(['beginAt','deadline','endAt','visibleAt','lockAt'].includes(key)&&typeof v==='string'&&Number.isFinite(Date.parse(v)))
        return localTime.format(new Date(v));
      if(key==='state'&&Object.hasOwn({upcoming:1,open:1,late:1,closed:1},v))
        return {upcoming:'未开始',open:'进行中',late:'补交中',closed:'已截止'}[v];
      if(v===null||v===undefined||v==='')return '无';
      if(typeof v==='boolean')return v?'是':'否';
      if(typeof v==='string'&&['content','code','config'].includes(key))return '\n'+v.split('\n').map(line=>'  '.repeat(level)+line).join('\n');
      if(typeof v!=='object')return JSON.stringify(v);
      const pad='  '.repeat(level);
      if(Array.isArray(v))return v.length?v.map((r,i)=>pad+(i+1)+'. '+render(r,level+1).trimStart()).join('\n'):'无';
      return Object.entries(v).filter(([k])=>!['hash','previewToken','previousHash'].includes(k)).map(([k,x])=>
        pad+(Object.hasOwn(fields,k)?fields[k]:k)+'  '+(x&&typeof x==='object'?'\n':'')+render(x,level+1,k)).join('\n');
    }
    return render(s,0);
  }
  function openForm(grant=null){
    editing=grant;
    const oauth=grant?.kind==='oauth';
    if(grant)forget();
    const req=state.request;
    $('form').reset();
    $('form').hidden=false;
    $('new').hidden=true;
    $('name').readOnly=!!req||oauth;
    $('name').value=grant?.agent||req?.name||'';
    $('days').options[0].hidden=!grant;
    $('days').options[0].textContent=grant?'保持至 '+time(grant.expiresAt):'保持原到期时间';
    $('days').value=grant?'0':'7';
    $('days').disabled=oauth;
    $('mode').value=grant?.write?'write':'read';
    $('title').textContent=grant?'编辑授权':req?'确认 MCP 客户端授权':'新建个人令牌';
    $('request').hidden=!req&&!grant;
    if(grant)$('request').textContent=oauth?'保存后原连接将使用新权限。续期或重新开启写入需重新连接。':'所有持有此令牌的客户端都会获得新权限。选择天数将从保存时重新计算有效期。';
    $('mode').disabled=req?!req.write:oauth&&!grant.write;
    if(req)$('request').textContent='请核对客户端和回调地址。仅在本人发起连接时授权。回调地址为 '+req.redirect;
    $('submit').textContent=grant?'保存修改':req?'允许连接':'生成令牌';
    $('cancel').textContent=req?'拒绝':'取消';
    options('modules',Object.entries(state.modules));
    options('domains',state.domains.map(d=>[d._id,d.name&&d.name!==d._id?d.name+' ('+d._id+')':d._id]));
    $('all').checked=grant?.domains==='*';
    if(grant){
      for(const box of $('modules').querySelectorAll('input'))box.checked=grant.modules.includes(box.value);
      for(const box of $('domains').querySelectorAll('input'))box.checked=grant.domains!=='*'&&grant.domains.includes(box.value);
    }
    $('domains').hidden=$('all').checked;
    $('write-info').hidden=$('mode').value!=='write';
    if(grant)$('form').scrollIntoView({block:'start'});
    else if(!req)$('name').focus();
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
      if(enabled&&!request&&!g.revokedAt&&until>Date.now()){
        const edit=el('button','编辑','button rounded');
        edit.type='button';
        edit.onclick=()=>{if(!busy)openForm(g);};
        item.append(edit);
      }
      if(!g.revokedAt&&until>Date.now())action(item,'撤销','revoke',g._id,'撤销后该客户端将无法继续调用，未执行的请求也会失效。');
      $('list').append(item);
    }
    $('inbox').hidden=!pending.length;
    $('pending').replaceChildren();
    const batchable=pending.filter(p=>p.tool!=='domain_delete').length>1;
    $('batch').hidden=!batchable;
    for(const p of pending){
      const g=grants.find(x=>x._id===p.grant);
      const s=p.summary;
      const detail=[s.domainId,s.title||s.basic?.name,s.overwrite?.required?'将覆盖原有成绩':'',s.published?'将重算 Rating':''].filter(Boolean);
      const item=row(p.title||p.tool,detail.join(' · '),(g?.agent||'已授权客户端')+' · 截止 '+time(p.expiresAt));
      if(p.tool==='domain_delete'){
        const link=el('a','前往账号安全完成二次验证');
        link.href='/home/security';link.target='_blank';link.rel='noopener';item.append(link);
      }else if(batchable){
        const select=el('input');select.type='checkbox';select.value=p._id;
        select.setAttribute('aria-label','选择 '+p.title);
        item.prepend(select);
      }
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
  $('new').onclick=()=>openForm();
  $('approve').onclick=()=>run(async()=>{
    const ids=selected('pending').reverse();
    if(!ids.length)throw Error('请先勾选已核对的申请');
    const actions=ids.map(id=>state.pending.find(p=>p._id===id));
    if(!await SmsConfirm('将按提交顺序执行 '+ids.length+' 项操作。'+actions.map(p=>p.title+'（'+(p.summary.domainId||'全局')+'）').join('、')+'。遇错停止，已执行的操作不会回滚。','确认执行'))return;
    const r=await send({action:'approveBatch',ids});
    await load();
    message('已完成 '+r.done.length+' 项。'+(r.failed?'已停止，'+r.message:''),!!r.failed);
  });
  $('refresh').onclick=()=>run(load);
  $('mode').onchange=()=>$('write-info').hidden=$('mode').value!=='write';
  $('all').onchange=()=>$('domains').hidden=$('all').checked;
  $('cancel').onclick=()=>run(async()=>{
    if(request){location.replace((await send({action:'deny',id:request})).redirect);return;}
    editing=null;$('form').hidden=true;$('new').hidden=false;
  });
  $('form').onsubmit=e=>{
    e.preventDefault();
    run(async()=>{
      const modules=selected('modules'),domains=$('all').checked?'*':selected('domains');
      if(!modules.length||!domains.length)throw Error('请至少选择一个模块和一个班级范围');
      if(editing&&$('days').value==='0'&&$('name').value.trim()===editing.agent&&($('mode').value==='write')===editing.write&&
        modules.length===editing.modules.length&&modules.every(m=>editing.modules.includes(m))&&
        (domains==='*'?editing.domains==='*':editing.domains!=='*'&&domains.length===editing.domains.length&&domains.every(d=>editing.domains.includes(d)))){
        message('授权没有变化，原有待确认操作已保留。');
        return;
      }
      if(editing&&!await SmsConfirm('将更新「'+editing.agent+'」的权限，原令牌或连接继续有效。此授权下未执行的待确认操作将失效。','保存修改'))return;
      const result=await send({action:request?'allow':editing?'edit':'create',id:editing?._id||request,revision:editing?(editing.revision??0):undefined,agent:$('name').value,days:Number($('days').value),
        modules,domains,write:$('mode').value==='write'});
      if(request){location.replace(result.redirect);return;}
      $('form').hidden=true;
      if(editing){
        editing=null;
        await load();
        message('授权已更新。若客户端仍显示旧工具列表，请重新连接。');
      }else{
        $('token').value=result.token;$('secret').hidden=false;
        await load();
      }
    });
  };
  window.addEventListener('pagehide',forget);
  run(async()=>{await load();if(request&&state.enabled&&state.endpoint)openForm();});
})();