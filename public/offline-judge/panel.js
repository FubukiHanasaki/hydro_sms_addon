/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
(() => {
  'use strict';
  const app = document.getElementById('offline-app');
  if (!app || app.dataset.ready) return;
  const dialog = document.getElementById('offline-import-dialog');
  const body = dialog.querySelector('.oj-dialog-body');
  const $ = id => document.getElementById('oj-' + id);
  const base = app.dataset.api;
  const prefix = base.slice(0, base.indexOf('/offline-judge/'));
  const contestUrl = base + '/' + encodeURIComponent(app.dataset.selected);
  const batchUrl = id => app.dataset.batches + '/' + encodeURIComponent(id);
  const labels = {preview:'待确认',confirming:'正在确认',queued:'等待导入',running:'正在导入',interrupted:'导入中断',attention:'需要检查',judging:'正在评测',complete:'评测完成',cancelled:'已取消',expired:'已过期'};
  const shortStatus = {0:'WAIT',1:'AC',2:'WA',3:'TLE',4:'MLE',5:'OLE',6:'RE',7:'CE',8:'SE',9:'IGN',10:'ERR',11:'HK',20:'RUN',21:'COMP',22:'WAIT',30:'IGN',31:'FE'};
  const fullStatus = {0:'Waiting',1:'Accepted',2:'Wrong Answer',3:'Time Limit Exceeded',4:'Memory Limit Exceeded',5:'Output Limit Exceeded',6:'Runtime Error',7:'Compile Error',8:'System Error',9:'Cancelled',10:'Unknown Error',11:'Hacked',20:'Running',21:'Compiling',22:'Fetched',30:'Ignored',31:'Format Error'};
  const statuses = {0:'等待评测',1:'通过',2:'答案错误',3:'超时',4:'内存超限',5:'输出超限',6:'运行错误',7:'编译错误',8:'系统错误，需重测',9:'已取消，需重测',10:'其他错误',11:'被 Hack',20:'正在评测',21:'正在编译',22:'已领取任务',30:'已忽略',31:'格式错误'};
  const activeStates = ['queued','running','judging','confirming'];
  const node = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text !== undefined) n.textContent = String(text);
    if (cls) n.className = cls;
    return n;
  };
  const option = (id, label) => new Option(label, id);
  const time = t => new Date(t).toLocaleString('zh-CN', {hour12:false});
  const language = id => competition.languages.find(l => l.id === id)?.name || id || '—';
  const selected = r => r.file ? selections.get(r.file) !== false : !r.excluded;
  const abnormal = r => selected(r) && (r.errors.length || [8,9,10,30,31].includes(r.result?.status));
  const scoreKey = r => r.uid + ':' + r.pid;
  let competition, batch, timer, busy = false, pollSequence = 0, dirty = false;
  let view = 'matrix', languages = new Map();
  let selections = new Map(), problems = new Map(), oldScores = new Map();

  function message(id, text = '') {
    $(id).textContent = text;
    $(id).hidden = !text;
  }
  function notice(text) {
    message('notice', text);
    if (text && dialog.open) $('notice').scrollIntoView({block:'nearest'});
  }
  async function api(url, data) {
    const multipart = data instanceof FormData, write = data !== undefined;
    const headers = {Accept:'application/json', 'X-Offline-Judge':'1'};
    if (write && !multipart) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await fetch(url, {credentials:'same-origin', cache:'no-store', method:write?'POST':'GET', headers,
        body:multipart ? data : JSON.stringify(data)});
    } catch {
      throw Error(write ? '网络中断，操作结果尚未确认。请刷新批次或查看导入记录，核实后再操作。' : '暂时无法连接服务器，请检查网络后刷新。');
    }
    if (response.status === 413) throw Error('上传的压缩包过大，请缩小文件或按选手拆包后重试。');
    const value = await response.json().catch(() => null);
    if (!response.ok || !value || !Object.hasOwn(value,'data')) {
      throw Error(value?.message || value?.error?.message || (response.status === 403
        ? '无法操作这场比赛，请确认登录状态和班级授权。' : '服务响应异常，请刷新后核对批次状态。'));
    }
    return value.data;
  }
  function controls() {
    const valid = !!competition?.importAllowed, preview = batch?.state === 'preview';
    const editable = preview && batch.canMatch;
    const modified = editable && (dirty || batch.needsMatch);
    const active = preview ? batch.rows.filter(selected) : [];
    const blocked = !active.length || active.some(abnormal) || batch?.needsMatch || dirty || !valid;
    app.setAttribute('aria-busy', String(busy));
    $('upload').hidden = !!competition && !valid;
    message('import-block', competition?.importBlock);
    $('preview').disabled = busy || !valid || !$('language').value || !$('file').files.length;
    for (const id of ['language','file','refresh','back','cancel','resume','apply']) $(id).disabled = busy;
    for (const n of app.querySelectorAll('#oj-mapping input,#oj-mapping select,[data-import-file],[data-lang-file]')) n.disabled = busy || !editable;
    for (const n of $('history').querySelectorAll('button')) n.disabled = busy || n.dataset.id === batch?.id;
    $('actions').hidden = !preview && !batch?.canResume;
    $('cancel').hidden = !preview;
    $('resume').hidden = !batch?.canResume;
    $('dirty').hidden = $('apply').hidden = !modified;
    $('confirm').hidden = $('consent-wrap').hidden = !preview || modified;
    $('consent').disabled = busy || blocked;
    $('confirm').disabled = busy || blocked || !$('consent').checked;
    $('back').hidden = !valid;
  }
  function markDirty() {
    dirty = true;
    $('consent').checked = false;
    controls();
  }
  function showStep(step) {
    app.dataset.step = step;
    if (step !== 'result') app.querySelector('.oj-steps').append($('refresh'));
    else $('back').after($('refresh'));
    $('upload-step').hidden = step !== 'upload';
    $('preview-section').hidden = step === 'upload';
    for (const item of app.querySelectorAll('li[data-step]')) {
      if (item.dataset.step === step) item.setAttribute('aria-current','step');
      else item.removeAttribute('aria-current');
    }
  }
  function showUpload() {
    batch = null;
    dirty = false;
    $('consent').checked = false;
    showStep('upload');
    body.scrollTop = 0;
    controls();
  }
  function history() {
    const list = $('history');
    list.replaceChildren();
    $('history-count').textContent = '（' + competition.history.length + '）';
    if (!competition.history.length) list.append(node('p','暂无导入记录'));
    for (const item of competition.history) {
      const line = node('div', undefined,'oj-history-item');
      const current = item.id === batch?.id;
      const view = node('button',current ? '当前批次' : item.state === 'preview' ? '核对预览' : '查看详情','link');
      view.type = 'button';
      view.dataset.id = item.id;
      view.disabled = current;
      view.onclick = () => run('正在读取批次…', async () => {
        if (!await allowDiscard()) return;
        const value = await api(batchUrl(item.id));
        drawBatch(value);
        $('history-details').open = false;
      });
      line.append(node('span',time(item.createdAt)),node('span',item.count + ' 项 · ' + labels[item.state]),view);
      list.append(line);
    }
  }
  function renderCompetition(c) {
    competition = c;
    problems = new Map(c.problems.map(p => [p.pid,p]));
    document.querySelectorAll('[data-offline-open]').forEach(n => n.textContent = c.formalBatch ? '查看离线代码包' : '提交离线代码包');
    document.getElementById('offline-import-title').textContent = '离线代码包 · ' + c.title;
    const chosen = $('language').value;
    $('language').replaceChildren(option('auto','自动识别每份代码'), ...c.languages.map(l => option(l.id,l.name)));
    if (c.languages.some(l => l.id === chosen)) $('language').value = chosen;
    const problem = $('problem-filter').value;
    $('problem-filter').replaceChildren(option('','全部题目'), ...c.problems.map(p => option(p.pid,p.label + ' · ' + p.title)));
    if (problems.has(Number(problem))) $('problem-filter').value = problem;
    const list = node('div',undefined,'oj-problem-list');
    for (const p of c.problems) list.append(node('div',p.label + ' · ' + p.title + (p.englishName ? ' · ' + p.englishName : '')));
    if (c.settingsUrl) {
      const a = node('a','设置题目英文名与比赛 IO','link');
      a.href = c.settingsUrl;
      list.append(a);
    }
    $('problems').replaceChildren(list);
    const dirs = c.problems.map(p => p.englishName || p.label || p.title)
      .filter(name => /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(name)).slice(0,3);
    if (!dirs.length) dirs.push('tree');
    $('example').textContent = ['src.zip','└─ src/（可省略）','   └─ 张三/',
      ...dirs.map((dir,i) => '      ' + (i === dirs.length - 1 ? '└─ ' : '├─ ') + dir + '.cpp'),
      '', '也可使用「张三/' + dirs[0] + '/' + dirs[0] + '.cpp」或「张三/' + dirs[0] + '/main.cpp」。'].join('\n');
    history();
  }
  function summary() {
    const preview = batch.state === 'preview';
    const active = batch.rows.filter(selected), submitted = active.filter(r => r.pid);
    const done = submitted.filter(r => r.result?.terminal).length;
    const errors = active.filter(abnormal).length;
    const blank = active.filter(r => r.blank).length;
    const stats = isReport() ? [
      ['已完成',done,'done'],['未完成',submitted.length - done,'pending'],
      ['未通过',submitted.filter(failed).length,'failed'],['空白提交',blank,'blank'],['评测异常',errors,'errors'],
    ] : [
      ['匹配选手',new Set(active.filter(r => r.uid > 0).map(r => r.uid)).size],
      ['源代码',active.filter(r => r.file && !r.blank).length],
      ['空白提交',blank],
      [preview ? '检查异常' : '评测异常',errors],
    ];
    $('summary').replaceChildren();
    for (const [title,count,key] of stats) {
      const n = node(key ? 'button' : 'div', undefined,'oj-stat');
      if (key) {
        n.type = 'button';
        n.dataset.filter = key;
        n.setAttribute('aria-pressed',String($('filter').value === key));
        n.onclick = () => {
          $('filter').value = $('filter').value === key ? '' : key;
          $('filter').onchange();
        };
      }
      n.append(node('strong',count),node('span',title));
      $('summary').append(n);
    }
    const pending = batch.state === 'running' || batch.state === 'queued';
    const registered = submitted.filter(r => r.state !== 'pending').length;
    const dispatched = submitted.filter(r => r.state === 'queued').length;
    $('progress').hidden = !activeStates.includes(batch.state) && batch.state !== 'complete';
    $('progress-bar').max = Math.max(1,submitted.length);
    $('progress-bar').value = done;
    $('progress-text').textContent = '成绩已确认 ' + done + ' / ' + submitted.length;
    let guidance = '';
    if (preview) {
      const tips = [];
      if (!competition.importAllowed) tips.push(competition.importBlock);
      if (!active.length) tips.push('没有选中任何提交，请检查匹配或选择要导入的文件。');
      else if (errors) tips.push('有 ' + errors + ' 项需要处理。筛选「异常」查看原因，调整匹配或取消勾选对应文件。');
      if (blank) tips.push('有 ' + blank + ' 项空白提交，将记 0 分，不进入评测队列。');
      if (!batch.canMatch && (errors || batch.needsMatch)) tips.push('请联系上传者调整匹配。');
      guidance = tips.join(' ');
    } else if (errors) guidance = '有 ' + errors + ' 项评测异常，请筛选「异常」并打开评测记录核对。系统错误或取消的提交需要重测。';
    else if (pending) guidance = '已登记 ' + registered + ' / ' + submitted.length + ' 项，已处理 ' + dispatched + ' 项。关闭窗口后仍会继续导入。';
    else if (batch.state === 'judging') guidance = '评测进度自动更新。关闭窗口后仍会继续，可从比赛详情页返回查看。';
    else if (batch.state === 'expired') guidance = '预览已过期，请重新选择代码包。';
    message('guidance',guidance);
    const overwrite = preview && batch.overwrite?.required;
    const targets = batch.overwrite?.targets || [];
    const warning = !overwrite ? '' : targets.length
      ? '将覆盖 ' + targets.length + ' 项原成绩，涉及 ' + batch.overwrite.records + ' 份提交。请筛选「将覆盖」核对原分数，包外成绩保持不变。'
      : '本场已有正式批次。本次将追加所选提交，原批次仍可从导入记录查看。';
    message('overwrite-warning',warning);
    $('consent-text').textContent = overwrite && targets.length ? '已核对覆盖范围，同意覆盖以上正式成绩' : '已核对选手、题目和文件，确认作为正式提交导入';
    $('confirm').textContent = overwrite && targets.length ? '覆盖并评测' : '导入并开始评测';
    $('score-heading').textContent = overwrite ? '原成绩' : '分数';
  }
  function drawBatch(value, keepFilters = false) {
    if (value.contestId !== app.dataset.selected) throw Error('批次与当前比赛不符，请刷新后重试。');
    const same = batch?.id === value.id && (batch.state === 'preview') === (value.state === 'preview');
    batch = value;
    dirty = false;
    selections = new Map(value.rows.filter(r => r.file).map(r => [r.file,!r.excluded]));
    oldScores = new Map((value.overwrite?.targets || []).map(t => [scoreKey(t),t.score]));
    const preview = value.state === 'preview';
    $('consent').checked = false;
    languages.clear();
    if (!same && !keepFilters) {
      view = 'matrix';
      $('problem-filter').value = '';
    }
    $('view').hidden = !isReport();
    $('problem-filter').hidden = competition.problems.length < 2;
    $('batch-title').textContent = preview ? '核对匹配' : isReport() ? '评测结果' : '预览记录';
    message('batch-meta', isReport() ? time(value.createdAt) + ' · 批次 ' + value.id.slice(-8) + ' · '
      + value.participants + ' 名选手' + (activeStates.includes(value.state) ? ' · 自动更新中' : '') : '');
    $('state').textContent = labels[value.state] + (value.superseded ? ' · 已替换' : '');
    $('state').dataset.state = value.state;
    if ($('scoreboard')) $('scoreboard').hidden = value.state !== 'complete' || value.superseded;
    $('back').textContent = preview ? '重新选包' : '上传新代码包';
    message('job-error',value.error);
    showStep(preview ? 'review' : 'result');
    if (!same) {
      body.scrollTop = 0;
      app.querySelector('.oj-table-wrap').scrollTop = 0;
      $('history-details').open = false;
      $('ignored-files')?.remove();
      if (value.ignoredFiles?.length) {
        const ignored = node('details',undefined,'oj-reference');
        ignored.id = 'oj-ignored-files';
        const list = node('ul');
        for (const path of value.ignoredFiles) list.append(node('li',path));
        ignored.append(node('summary','已忽略的文件（' + value.ignoredFiles.length + '）'),list);
        $('mapping-details').before(ignored);
      }
    }
    if (!same && !keepFilters) $('row-search').value = '';
    const filter = same || keepFilters ? $('filter').value : '';
    const choices = [['','全部明细'],['errors','异常'],['blank','空白提交'],['excluded','已排除']];
    if (preview && oldScores.size) choices.push(['overwrite','将覆盖']);
    if (isReport()) choices.push(['pending','未完成'],['done','已完成'],['failed','未通过'],['compile','编译错误'],['pass','通过']);
    $('filter').replaceChildren(...choices.map(([id,label]) => option(id,label)));
    if (choices.some(([id]) => id === filter)) $('filter').value = filter;
    $('mapping-details').hidden = !preview;
    if (preview) drawMapping();
    summary();
    drawRows();
    const item = competition.history.find(v => v.id === value.id);
    if (item) item.state = value.state;
    history();
    controls();
  }
  const isReport = () => !['preview','expired','cancelled'].includes(batch.state);
  const unfinished = r => selected(r) && r.pid && !r.result?.terminal;
  const failed = r => selected(r) && !r.blank && r.result?.terminal && r.result.status !== 1;
  function points(row) {
    if (!row.result?.terminal || row.result.score == null) return null;
    return row.result.score * (problems.get(row.pid)?.fullScore || 100) / 100;
  }
  const scoreText = value => value == null ? '—' : String(+value.toFixed(2));
  function verdict(row) {
    if (row.errors.length) return row.errors.join('，');
    if (row.blank) return '空白提交';
    if (!row.result) return '等待导入';
    if (row.result.status === 0) return row.state === 'registered' ? '等待投递' : '排队中';
    if (!row.result.terminal && [1,2,3,4,5,6,7,11].includes(row.result.status)) return '同步成绩中';
    return statuses[row.result.status] || '等待评测';
  }
  function statusBadge(row) {
    const id = row.result?.status;
    const syncing = !row.result?.terminal && [1,2,3,4,5,6,7,11].includes(id);
    const code = row.blank ? '空白' : syncing ? 'SYNC' : shortStatus[id] || (row.result ? 'ERR' : 'WAIT');
    const label = [!row.blank && !syncing && fullStatus[id],verdict(row)].filter(Boolean).join(' · ');
    const badge = node('span',code,'oj-verdict');
    badge.dataset.code = code;
    badge.dataset.label = label;
    badge.title = label;
    badge.setAttribute('aria-label',label);
    return badge;
  }
  function resultCell(row) {
    const cell = node(row.rid ? 'a' : 'span',undefined,'oj-result');
    const value = points(row), badge = statusBadge(row);
    cell.append(node('strong',scoreText(value)),badge);
    const p = problems.get(row.pid);
    cell.title = [row.username,p?.title,row.file,!row.blank && language(row.language),badge.title].filter(Boolean).join(' · ');
    if (row.rid) {
      cell.href = prefix + '/record/' + encodeURIComponent(row.rid);
      cell.target = '_blank';
      cell.rel = 'noopener';
      cell.dataset.rid = row.rid;
      cell.setAttribute('aria-label',cell.title + '，' + (value == null ? '' : scoreText(value) + ' 分，') + '打开记录');
    }
    return cell;
  }
  function rankStudents() {
    const byUser = new Map();
    for (const row of batch.rows) {
      if (!selected(row) || !row.pid) continue;
      if (!byUser.has(row.uid)) byUser.set(row.uid,{row,entries:new Map(),sum:0,done:0});
      const student = byUser.get(row.uid);
      student.entries.set(row.pid,row);
      const value = points(row);
      if (value != null) {
        student.sum += value;
        student.done++;
      }
    }
    const students = [...byUser.values()];
    for (const student of students) {
      // Use the same precision as the displayed scores for ties.
      student.total = student.done === student.entries.size ? +student.sum.toFixed(2) : null;
    }
    students.sort((a,b) => (b.total ?? -1) - (a.total ?? -1) || a.row.uid - b.row.uid);
    let rank = 0;
    for (const [index,student] of students.entries()) {
      if (student.total == null) continue;
      if (student.total !== students[index-1]?.total) rank = index + 1;
      student.rank = rank;
    }
    return students;
  }
  function drawMatrix(rows,table,cards) {
    const heading = $('matrix-head');
    const columns = [...problems.values()].filter(p => !$('problem-filter').value || String(p.pid) === $('problem-filter').value);
    heading.closest('table').style.setProperty('--problems',columns.length);
    const matches = new Set(rows.filter(selected).map(r => r.uid));
    // Filtering should never renumber students or change their totals.
    const students = rankStudents().filter(student => matches.has(student.row.uid));
    heading.replaceChildren(node('th','排名'),node('th','学生'),node('th','总分'));
    for (const p of columns) {
      const th = node('th',p.label + ' · ' + p.title);
      th.title = th.textContent;
      th.append(node('small','满分 ' + p.fullScore));
      heading.append(th);
    }
    $('row-count').textContent = students.length + ' / ' + batch.participants + ' 人';
    for (const {row,entries,total,done,rank} of students) {
      const tr = node('tr'), user = node('td'), sum = node('td'), card = node('article',undefined,'oj-mobile-card');
      const head = node('div',undefined,'oj-card-head');
      user.append(node('strong',row.studentProfileName || row.username),node('small','UID ' + row.uid,'oj-user-meta'));
      sum.append(node('strong',scoreText(total)));
      if (total == null) sum.append(node('small',done + ' / ' + entries.size + ' 已完成'));
      head.append(node('span',rank ? '第 ' + rank + ' 名' : '待定'),...user.cloneNode(true).childNodes,node('strong','总分 ' + scoreText(total)));
      card.append(head);
      tr.append(node('td',rank ?? '—'),user,sum);
      for (const p of columns) {
        const r = entries.get(p.pid), td = node('td');
        if (r) {
          const cell = resultCell(r), line = node('div',undefined,'oj-result-line');
          td.append(cell);
          line.append(node('span',p.label + ' · ' + p.title),cell.cloneNode(true));
          card.append(line);
        } else {
          td.textContent = '—';
          td.title = '本批未提交';
          const line = node('div',undefined,'oj-result-line');
          line.append(node('span',p.label + ' · ' + p.title),node('span','—'));
          card.append(line);
        }
        tr.append(td);
      }
      table.append(tr);
      cards.append(card);
    }
    if (!students.length) {
      const tr = node('tr'), td = node('td','没有符合条件的成绩','oj-empty');
      td.colSpan = columns.length + 3;
      tr.append(td);
      table.append(tr);
      cards.append(node('p',td.textContent));
    }
    const focused = document.activeElement?.dataset.rid;
    $('rows').replaceChildren(table);
    $('mobile-rows').replaceChildren(cards);
    if (focused) [...app.querySelectorAll('[data-rid]')].find(n => n.dataset.rid === focused && n.offsetWidth)?.focus({preventScroll:true});
  }
  function languageCell(row) {
    const td = node('td');
    if (batch.state === 'preview' && batch.canMatch && row.file && !row.blank) {
      const field = node('select',undefined,'select oj-file-lang');
      field.setAttribute('aria-label','提交语言 ' + row.file);
      field.dataset.langFile = row.file;
      const current = languages.get(row.file) || row.language;
      const opts = [option('auto','自动识别'), ...competition.languages.map(l => option(l.id,l.name))];
      if (!opts.some(o => o.value === current)) opts.push(option(current,current));
      for (const opt of opts) opt.defaultSelected = opt.value === current;
      field.append(...opts);
      td.append(field);
    } else td.append(node('span',row.blank ? '—' : language(row.language)));
    if (row.encoding && row.encoding !== 'utf-8') td.append(node('small',row.encoding.toUpperCase()));
    return td;
  }
  function drawRows() {
    if (!batch) return;
    const matrix = isReport() && view === 'matrix' && $('filter').value !== 'excluded';
    $('matrix-head').hidden = !matrix;
    $('detail-head').hidden = matrix;
    $('rows').closest('table').classList.toggle('oj-matrix',matrix);
    for (const button of $('view').children) button.setAttribute('aria-pressed',String(button.dataset.view === (matrix ? 'matrix' : 'detail')));
    for (const button of $('summary').querySelectorAll('button')) button.setAttribute('aria-pressed',String($('filter').value === button.dataset.filter));
    message('legend',matrix ? '排名和总分按本批全部题目计算，同分并列。「—」表示本批未交或成绩待定。点击单题成绩查看评测记录。' : '');
    const query = $('row-search').value.trim().toLowerCase();
    const test = {
      errors: abnormal,
      blank: r => selected(r) && r.blank,
      excluded: r => !selected(r),
      overwrite: r => selected(r) && oldScores.has(scoreKey(r)),
      pending: unfinished, failed,
      pass: r => selected(r) && r.result?.terminal && r.result.status === 1,
      compile: r => selected(r) && r.result?.status === 7,
      done: r => selected(r) && r.result?.terminal,
    }[$('filter').value];
    const rows = batch.rows.filter(r => {
      if (test && !test(r)) return false;
      if ($('problem-filter').value && String(r.pid) !== $('problem-filter').value) return false;
      const p = problems.get(r.pid);
      return !query || [r.contestantName,r.username,r.studentProfileName,r.uid,r.file,r.problemFolder,r.pid,p?.label,p?.title].join(' ').toLowerCase().includes(query);
    });
    $('row-count').textContent = rows.length + ' / ' + batch.rows.length + ' 项';
    const table = document.createDocumentFragment(), cards = document.createDocumentFragment();
    const preview = batch.state === 'preview';
    if (matrix) return drawMatrix(rows,table,cards);
    for (const row of rows) {
      const user = node('td'), problem = node('td'), check = node('td');
      const original = row.contestantName;
      const name = isReport() && !row.excluded ? row.studentProfileName || row.username : row.username;
      user.append(node('strong',row.uid > 0 ? name : original || '未匹配选手'),
        node('small',row.uid > 0 ? 'UID ' + row.uid + (preview && original && original !== row.username ? ' · ' + original : '') : '未匹配账号','oj-user-meta'));
      const p = problems.get(row.pid);
      problem.append(node('span',p ? p.label + ' · ' + p.title : row.problemFolder || row.problem || '未匹配题目'),
        node('small',row.file || (row.blank ? '无源文件' : '未提交代码'),'oj-file-path'));
      if (preview && row.file) {
        const label = node('label',undefined,'oj-file-choice'), input = node('input');
        input.type = 'checkbox';
        input.checked = selected(row);
        input.dataset.importFile = row.file;
        input.disabled = busy || !batch.canMatch;
        input.setAttribute('aria-label','导入 ' + row.file);
        label.append(input, document.createTextNode('导入'));
        check.append(label);
      }
      const state = !selected(row) ? row.directoryOnly && !row.uid ? '未匹配目录，已忽略' : '已排除'
        : row.errors.length ? row.errors.join('；')
        : ['cancelled','expired'].includes(batch.state) ? labels[batch.state]
        : row.blank ? '空白提交 · 0 分'
        : row.result ? verdict(row)
        : preview ? '检查通过' : '等待导入';
      if (isReport() && selected(row)) check.append(statusBadge(row));
      else check.append(node('span',state,abnormal(row) ? 'oj-error' : selected(row) && (preview || row.result?.status === 1) ? 'oj-pass' : ''));
      if (row.rid) {
        const link = node('a',row.blank ? '成绩记录' : '评测记录','link');
        link.href = prefix + '/record/' + encodeURIComponent(row.rid);
        link.target = '_blank';
        link.rel = 'noopener';
        check.append(link);
      }
      const previous = preview && batch.overwrite?.required;
      const score = !selected(row) ? '—' : previous ? oldScores.get(scoreKey(row)) == null ? '—' : scoreText(oldScores.get(scoreKey(row)) * (p?.fullScore || 100) / 100)
        : row.result?.terminal ? scoreText(points(row)) : preview && row.blank ? '0' : '—';
      const lang = languageCell(row);
      const tr = node('tr'), card = node('article',undefined,'oj-mobile-card');
      if (!selected(row)) { tr.classList.add('oj-excluded'); card.classList.add('oj-excluded'); }
      tr.append(user,problem,lang,check,node('td',score));
      table.append(tr);
      const head = node('div',undefined,'oj-card-head'), file = node('div',undefined,'oj-card-file'), foot = node('div',undefined,'oj-card-foot');
      head.append(...user.cloneNode(true).childNodes,node('strong',(previous ? '原成绩 ' : '') + score));
      file.append(...problem.cloneNode(true).childNodes);
      foot.append(...lang.cloneNode(true).childNodes,...check.cloneNode(true).childNodes);
      card.append(head,file,foot);
      cards.append(card);
    }
    if (!rows.length) {
      const tr = node('tr'), td = node('td','没有符合条件的明细','oj-empty');
      td.colSpan = 5;
      tr.append(td);
      table.append(tr);
      cards.append(node('p',td.textContent));
    }
    $('rows').replaceChildren(table);
    $('mobile-rows').replaceChildren(cards);
  }
  function drawMapping() {
    const box = $('mapping'), names = new Map(), folders = new Map();
    box.replaceChildren();
    for (const r of batch.rows) {
      if (r.contestantName && !names.get(r.contestantName)?.uid) names.set(r.contestantName,r);
      if (r.problemFolder && !folders.get(r.problemFolder)?.pid) folders.set(r.problemFolder,r);
    }
    $('mapping-details').hidden = !names.size && !folders.size;
    const missing = new Set(batch.rows.filter(r => selected(r) && !r.uid).map(r => r.contestantName)).size;
    const unknown = new Set(batch.rows.filter(r => selected(r) && r.problemFolder && !r.pid).map(r => r.problemFolder)).size;
    const issues = [];
    if (missing) issues.push(missing + ' 位选手');
    if (unknown) issues.push(unknown + ' 道题目');
    $('match-status').textContent = !batch.canMatch ? '（由上传者调整）' : issues.length ? '（' + issues.join('、') + '待匹配）' : '（可调整）';
    $('mapping-details').open = !!issues.length;
    for (const [type,items] of [['person',names],['problem',folders]]) {
      if (!items.size) continue;
      const people = type === 'person';
      const group = node('div',undefined,'oj-match-grid');
      box.append(node('h4',people ? '选手账号' : '题目对应关系'),group);
      const key = people ? 'uid' : 'pid';
      for (const [name,row] of [...items].sort((a,b) => Number(!!a[1][key]) - Number(!!b[1][key]))) {
        const label = node('label',name);
        const field = people ? node('input',undefined,'textbox') : node('select',undefined,'select');
        field.dataset[type] = name;
        if (people) {
          field.type = 'number';
          field.min = '1';
          field.placeholder = '填写 Hydro UID';
          field.oninput = markDirty;
        } else {
          field.append(option('','选择比赛题目'));
          for (const p of competition.problems) field.append(option(p.pid,p.label + ' · ' + p.title));
          field.onchange = markDirty;
        }
        field.value = row[key] || '';
        field.dataset.initial = field.value;
        field.setAttribute('aria-label',name + (people ? ' 的 Hydro UID' : ' 对应的题目'));
        if (!row[key] && !row.excluded) label.classList.add('oj-unmatched');
        label.append(field);
        group.append(label);
      }
    }
  }
  // Foreground actions supersede in-flight polls. A late response from a prior
  // batch must never switch the active review or restore a stale confirmation.
  function stopPolling() {
    clearTimeout(timer);
    pollSequence++;
  }
  function schedulePoll(delay = 3000) {
    stopPolling();
    if (busy || !dialog.open || !activeStates.includes(batch?.state)) return;
    const sequence = pollSequence, id = batch.id;
    timer = setTimeout(async () => {
      try {
        const value = await api(batchUrl(id));
        if (sequence !== pollSequence) return;
        const changed = batch.state !== value.state;
        notice();
        if (changed || JSON.stringify(value) !== JSON.stringify(batch)) drawBatch(value);
        if (changed && !activeStates.includes(value.state)) {
          const c = await api(contestUrl);
          if (sequence !== pollSequence) return;
          renderCompetition(c);
          controls();
        }
        schedulePoll();
      } catch (e) {
        if (sequence !== pollSequence) return;
        message('notice',e.message + ' 可手动刷新。');
        schedulePoll(8000);
      }
    },delay);
  }
  async function run(label, work) {
    if (busy) return;
    stopPolling();
    busy = true;
    notice();
    message('busy',label);
    controls();
    try { await work(); }
    catch (e) { notice(e.message); }
    finally {
      busy = false;
      message('busy');
      controls();
      schedulePoll();
    }
  }
  function allowDiscard() {
    return !dirty || SmsConfirm('当前匹配和文件选择还没有应用，放弃后会恢复上一次预览。','放弃修改','继续核对');
  }
  async function refresh() {
    if (!await allowDiscard()) return;
    const c = await api(contestUrl);
    const id = batch?.id || (!competition || !c.importAllowed ? c.formalBatch?.id : null);
    const value = id ? await api(batchUrl(id)) : null;
    renderCompetition(c);
    if (value) drawBatch(value);
    else showUpload();
  }
  async function applyMapping() {
    const people = Object.create(null), mapped = Object.create(null);
    for (const field of $('mapping').querySelectorAll('input, select')) {
      // Preserve automatic matching for entries the uploader has not changed.
      if (field.value === field.dataset.initial) continue;
      const value = Number(field.value);
      if (!Number.isSafeInteger(value) || value <= 0) {
        $('mapping-details').open = true;
        field.focus();
        throw Error(field.dataset.person ? '请填写有效的选手 UID。' : '请选择对应的比赛题目。');
      }
      if (field.dataset.person) people[field.dataset.person] = value;
      else mapped[field.dataset.problem] = value;
    }
    const mapping = {people,problems:mapped,files:Object.fromEntries(selections),languages:Object.fromEntries(languages)};
    const value = await api(batchUrl(batch.id), {action:'match',revision:batch.revision,mapping});
    drawBatch(value,true);
    renderCompetition(await api(contestUrl));
  }
  async function action(operation) {
    if (!batch) return;
    if (operation === 'cancel' && !await SmsConfirm('取消后会清除本次预览的暂存代码，已导入的正式成绩不受影响。','取消预览','继续核对')) return;
    const data = {action:operation,revision:batch.revision};
    if (operation === 'confirm') {
      if (dirty || !$('consent').checked || !batch.rows.some(selected) || batch.rows.some(abnormal)) return;
      data.acknowledgeOverwrite = !!batch.overwrite?.required;
      $('consent').checked = false;
    }
    const value = await api(batchUrl(batch.id),data);
    if (operation === 'cancel') showUpload();
    else drawBatch(value);
    renderCompetition(await api(contestUrl));
  }
  function fileChanged() {
    const file = $('file').files[0];
    const error = !file ? '' : !/\.zip$/i.test(file.name) ? '请选择 ZIP 压缩包。'
      : !file.size ? '这个文件是空的，请检查打包结果。'
      : file.size > 10 * 1024 * 1024 ? '压缩包不能超过 10 MB，请按选手拆包后再上传。' : '';
    if (error) $('file').value = '';
    notice(error);
    const ready = file && !error;
    $('file-name').textContent = ready ? file.name : '点击选择或拖入代码包';
    $('file-meta').textContent = ready ? Math.ceil(file.size / 1024) + ' KB · 点击更换文件' : 'ZIP 格式，最大 10 MB';
    $('file').parentElement.classList.toggle('is-selected',!!ready);
    controls();
  }
  $('upload').onsubmit = e => {
    e.preventDefault();
    if ($('preview').disabled) return;
    const data = new FormData();
    data.append('file',$('file').files[0]);
    data.append('language',$('language').value);
    run('正在上传并核对选手和题目…', async () => {
      const value = await api(contestUrl,data);
      drawBatch(value);
      renderCompetition(await api(contestUrl));
    });
  };
  app.addEventListener('click',e => { if (e.target.closest('button')) e.stopPropagation(); });
  app.addEventListener('change',e => {
    const input = e.target;
    if (input.matches?.('[data-lang-file]')) {
      languages.set(input.dataset.langFile,input.value);
      for (const field of app.querySelectorAll('[data-lang-file]')) if (field.dataset.langFile === input.dataset.langFile) field.value = input.value;
      markDirty();
      return;
    }
    if (!input.matches?.('[data-import-file]')) return;
    selections.set(input.dataset.importFile,input.checked);
    markDirty();
    summary();
    const mobile = input.closest('.oj-mobile-card');
    drawRows();
    const group = mobile ? $('mobile-rows') : $('rows');
    const peer = [...group.querySelectorAll('[data-import-file]')].find(n => n.dataset.importFile === input.dataset.importFile);
    peer?.focus({preventScroll:true});
  });
  $('file').onchange = fileChanged;
  $('language').onchange = controls;
  for (const button of $('view').children) button.onclick = () => {
    view = button.dataset.view;
    if (view === 'matrix' && $('filter').value === 'excluded') $('filter').value = '';
    $('filter').onchange();
  };
  $('problem-filter').onchange = $('filter').onchange = $('row-search').oninput = () => {
    drawRows();
    app.querySelector('.oj-table-wrap').scrollTop = 0;
  };
  $('back').onclick = async () => {
    if (!busy && await allowDiscard()) {
      notice();
      showUpload();
      history();
    }
  };
  $('apply').onclick = () => run('正在重新核对匹配…',applyMapping);
  for (const [operation,label] of Object.entries({confirm:'正在确认正式导入…',cancel:'',resume:'正在恢复原批次…'})) {
    $(operation).onclick = () => {
      if ($(operation).disabled || $(operation).hidden) return;
      run(label,() => action(operation));
    };
  }
  $('consent').onchange = controls;
  $('refresh').onclick = () => run('正在刷新…',refresh);
  function openImporter() {
    if (dialog.open) return;
    dialog.showModal();
    if (!dirty) run('正在读取比赛信息…', refresh);
  }
  if (!document.querySelector('[data-offline-open]')) {
    const header = document.querySelector('.row > .medium-9.columns > .section:first-child > .section__header');
    if (header) {
      const tools = node('div',undefined,'oj-native-entry');
      const button = node('button',app.dataset.entryLabel || '提交离线代码包','tool-button');
      button.type = 'button';
      button.dataset.offlineOpen = '';
      tools.append(button);
      header.append(tools);
    }
  }
  document.querySelectorAll('[data-offline-open]').forEach(b => b.addEventListener('click',openImporter));
  dialog.querySelector('[data-offline-close]').onclick = () => dialog.close();
  dialog.addEventListener('close',stopPolling);
  window.addEventListener('pagehide',stopPolling);
  window.addEventListener('pageshow',e => { if (e.persisted && dialog.open && !dirty) run('正在刷新…',refresh); });
  window.addEventListener('hashchange',() => { if (location.hash === '#offline-code') openImporter(); });
  app.dataset.ready = '1';
  showUpload();
  if (location.hash === '#offline-code') openImporter();
})();
