/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
(() => {
  const app = document.getElementById('sms-app');
  if (!app || app.dataset.initialized) return;
  app.dataset.initialized = 'true';
  const $ = (id) => document.getElementById(id);
  // Hydro's document-level submit-click guard shares a five-second lock across
  // different buttons. These AJAX forms manage their own pending state instead.
  app.addEventListener('click', (event) => {
    if (event.target.closest('button[type="submit"]')) event.stopPropagation();
  });
  const state = { me: null, page: 1, total: 0, students: [], current: null, policy: null, selected: new Map(), tab: 'students', request: 0 };
  const basicFields = [
    ['name', '姓名', 'text', true],
    ['gender', '性别', ['未填写', '男', '女']], ['grade', '年级'],
    ['school', '学校'], ['status', '学生状态', ['在校', '休学', '离校']],
    ['enrollmentDate', '入学日期', 'date'], ['currentStage', '学习阶段'],
  ];
  const sensitiveFields = [['birthday', '生日（年、年月或年月日）', 'text'], ['phone', '联系电话', 'tel'], ['parentName', '家长姓名'], ['parentPhone', '家长电话', 'tel'], ['wechat', '微信'], ['address', '家庭地址']];
  const permissionLabels = { 'students.read': '查看资料', 'students.sensitive': '敏感资料', 'students.write': '编辑资料', 'students.bind': '账号绑定' };
  const actionLabels = { 'authorization.bind':'设置默认权限','authorization.template':'保存权限模板','authorization.grant':'新增模块授权','authorization.revoke':'撤销模块授权','authorization.denied':'权限拒绝', 'schedules.batch.start':'开始批量排课', 'schedules.batch.complete':'完成批量排课', 'schedules.batch.cancel':'放弃未发布排课', 'exports.download':'导出数据', 'students.import.start':'开始导入学生', 'students.import.complete':'完成导入学生', 'bulk.promotion.start':'开始批量升年级', 'bulk.promotion.complete':'完成批量升年级', 'bulk.promotion.undo.start':'开始撤销升年级', 'bulk.promotion.undo.complete':'完成撤销升年级', 'bulk.provision.start':'开始批量补建账号', 'bulk.provision.complete':'完成批量补建账号', 'bulk.password.start':'开始批量重置密码', 'bulk.password.complete':'完成批量重置密码', 'teachers.create': '新建教师档案', 'teachers.update': '修改教师档案', 'teachers.sensitive.read': '查看教师联系资料', 'schedules.save': '保存排课计划', 'courses.record': '登记实际课程', 'courses.link': '关联实际课程', 'courses.save': '保存课程', 'schedules.create': '批量排课', 'lessons.adjust': '调整课次', 'lessons.cancel': '停课', 'lessons.restore': '恢复课次', 'lessons.attendance': '保存教学与考勤', 'rating.import': '导入 Rating', 'rating.configure': '配置 Rating 比赛', 'rating.recalculate': '重新结算 Rating', 'accounts.create': '创建账号', 'accounts.rename': '修改用户名', 'accounts.password': '重置密码', 'accounts.status': '修改账号启用状态', 'domains.role': '修改成员身份', 'domains.create': '新建子域', 'domains.update': '修改子域', 'domains.join': '加入子域', 'domains.leave': '移出子域', 'classes.create': '新建班级', 'classes.update': '修改班级或成员', 'classes.bulletin': '编辑子域公告', 'classes.material.upload': '上传学习资料', 'students.create': '新建学生', 'students.update': '修改资料', 'students.sensitive.read': '查看敏感资料', 'students.sensitive.profile': '资料页查看敏感资料', 'permissions.save': '保存授权', 'permissions.revoke': '撤销授权', 'admin.grant': '设置插件管理员', 'admin.revoke': '移除插件管理员' };
  function element(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = String(content);
    return node;
  }
  function notice(message, error = false) {
    $('sms-notice').hidden = !message;
    $('sms-notice').className = `sms-notice${error ? ' warn' : ''}`;
    $('sms-notice').textContent = message;
  }
  async function api(url, body) {
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-SMS-Request': '1' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    let result;
    try { result = await response.json(); } catch { throw new Error('服务响应异常，请刷新页面后重试'); }
    if(response.status===403)globalThis.SmsRefreshIdentity?.();if (!response.ok) throw new Error(result.message || (response.status === 403 ? '登录已失效或没有访问权限，请重新登录后重试' : '操作未完成，请稍后重试'));
    if (!Object.hasOwn(result, 'data')) throw new Error('服务响应格式异常');
    return result.data;
  }
  function dateTime(value) {
    return new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
  }
  async function loadFilterOptions() {
    const filters = await api(app.dataset.filters);
    const fill = (id, placeholder, entries) => {
      const select = $(id); const current = select.value;
      const all = element('option', '', placeholder); all.value = '';
      select.replaceChildren(all);
      for (const [value, label] of entries) {
        const option = element('option', '', label); option.value = value; select.append(option);
      }
      select.value = entries.some(([value]) => value === current) ? current : '';
    };
    fill('sms-grade', '全部年级', filters.grades.map((grade) => [grade, grade]));
    fill('sms-school', '全部学校', filters.schools.map((school) => [school, school]));
    fill('sms-domain', '全部子域', filters.domains.map((domain) => [domain.id, `${domain.name}（${domain.id}）`]));
  }
  async function loadStudents() {
    state.page=SmsUI.list('students',state.page,{q:$('sms-search'),status:$('sms-status'),grade:$('sms-grade'),domain:$('sms-domain'),school:$('sms-school')});
    const request = ++state.request;
    $('sms-prev').disabled = $('sms-next').disabled = true;
    $('sms-summary').textContent = '正在加载…';
    const url = new URL(app.dataset.api, location.origin);
    url.search = new URLSearchParams({ q: $('sms-search').value.trim(), status: $('sms-status').value, page: state.page, grade: $('sms-grade').value, domainId: $('sms-domain').value, school: $('sms-school').value });
    try {
      const result = await api(url);
      if (request !== state.request) return;
      app.dataset.exportStudents = JSON.stringify(Object.fromEntries(url.searchParams));
      state.students = result.students; state.total = result.total;
      renderStudents();
    } catch (error) {
      if (request !== state.request) return;
      $('sms-student-rows').replaceChildren();
      $('sms-summary').textContent = '暂时无法加载学生档案';
      $('sms-page-label').textContent = '';
      notice(error.message, true);
    }
  }
  function renderStudents() {
    const rows = $('sms-student-rows'); rows.replaceChildren();
    for (const student of state.students) {
      const row = element('tr'); const nameCell = element('td');
      const person = element('div');
      const identity = element('div'); identity.append(element('div', 'sms-student-name', student.name), element('div', 'sms-secondary', student.hydroUid ? `UID ${student.hydroUid}` : '未绑定账号'));
      person.append(identity); nameCell.append(person); row.append(nameCell);
      const school = element('td'); school.append(element('div', '', student.grade || '未填写年级'), element('div', 'sms-secondary', student.school || '未填写学校')); row.append(school);
      row.append(element('td', '', student.currentStage || '—'));
      const status = element('td'); status.append(element('span', student.status === '休学' ? 'text-orange' : student.status === '离校' ? 'text-gray' : 'text-green', student.status)); row.append(status);
      const account = element('td');
      if (student.hydroUid) { const link = element('a', 'link sms-link', `UID ${student.hydroUid}`); link.href = `/user/${student.hydroUid}`; account.append(link); }
      else account.append(element('span', 'sms-secondary', '未绑定'));
      row.append(account);
      const actions = element('td'); const view = element('button', 'link sms-link', '查看资料 →'); view.type = 'button'; view.addEventListener('click', () => openStudent(student.id)); actions.append(view); row.append(actions); rows.append(row);
    }
    $('sms-empty').hidden = state.students.length !== 0;
    const filtered = ['sms-search', 'sms-status', 'sms-grade', 'sms-domain', 'sms-school'].some((id) => $(id).value.trim());
    const empty = $('sms-empty');
    empty.querySelector('p').textContent = filtered ? '没有符合筛选条件的学生' : '暂无学生档案';
    $('sms-summary').textContent = `共 ${state.total} 名学生`;
    $('sms-page-label').textContent = `第 ${state.page} / ${Math.max(1, Math.ceil(state.total / 20))} 页`;
    $('sms-prev').disabled = state.page <= 1;
    $('sms-next').disabled = state.page * 20 >= state.total;
  }
  function newRequestId() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
    const value = [...bytes].map((n) => n.toString(16).padStart(2, '0')).join('');
    return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
  }
  let accountSearchRequest = 0;
  function accountSearch(uidInput) {
    const container = element('div', 'sms-account-search');
    const label = element('label', 'sms-field', '快捷搜索已有账号');
    const input = element('input', 'textbox'); input.type = 'search'; input.id = 'sms-account-query'; input.placeholder = '输入用户名或 UID'; input.maxLength = 60; label.append(input);
    const results = element('div', 'sms-account-results'); results.id = 'sms-account-results'; results.setAttribute('aria-live', 'polite');
    const search = async () => {
      const request = ++accountSearchRequest;
      if (!input.value.trim()) { results.replaceChildren(); return; }
      results.replaceChildren(element('p', 'help-text', '正在查找账号…'));
      try {
        const url = new URL(app.dataset.users, location.origin);
        url.search = new URLSearchParams({ q: input.value.trim(), ...(state.current ? { studentId: state.current.id } : {}) });
        const users = await api(url);
        if (request !== accountSearchRequest || !container.isConnected) return;
        results.replaceChildren();
        for (const user of users) {
          const button = element('button', 'rounded button', `${user.displayName || user.username} · UID ${user.uid}${user.available ? '' : '（已绑定其他学生）'}`);
          button.type = 'button'; button.disabled = !user.available;
          button.addEventListener('click', () => {
            uidInput.value = String(user.uid); input.value = user.username;
            accountSearchRequest++; results.replaceChildren(element('p', 'help-text', `已选择 ${user.username}（UID ${user.uid}）`));
          });
          results.append(button);
        }
        if (!users.length) results.append(element('p', 'help-text', '没有匹配的账号'));
      } catch (error) { if (request === accountSearchRequest) results.replaceChildren(element('p', '', error.message)); }
    };
    let timer;
    input.addEventListener('input', () => { clearTimeout(timer); accountSearchRequest++; timer = setTimeout(search, 250); });
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); clearTimeout(timer); search(); } });
    container.append(label, results); return container;
  }
  function fieldGroup(title, fields, values, editable, prefix) {
    const fragment = document.createDocumentFragment(); fragment.append(element('h2', 'section__title', title));
    const grid = element('div', 'sms-form-grid');
    for (const [key, label, type = 'text', required = false] of fields) {
      const wrapper = element('label', '', label + (required && editable ? ' *' : ''));
      if (editable) {
        let input;
        if (Array.isArray(type)) {
          input = element('select', 'select');
          for (const option of type) { const node = element('option', '', option); node.value = option; input.append(node); }
        } else { input = element('input', 'textbox'); input.type = type; input.maxLength = key === 'name' ? 80 : key === 'address' ? 500 : 160; }
        if (key === 'birthday') { input.placeholder = '如 2012、2012-06 或 2012-06-15'; input.maxLength = 10; }
        input.name = `${prefix}.${key}`; input.value = values[key] || (key === 'status' ? '在校' : key === 'gender' ? '未填写' : ''); input.required = !!required; wrapper.append(input);
      } else wrapper.append(element('div', 'sms-read-value', values[key] || '未填写'));
      grid.append(wrapper);
    }
    fragment.append(grid); return fragment;
  }
  async function openStudent(id) {
    notice('');
    try {
      const student = id ? await api(`${app.dataset.api}/${encodeURIComponent(id)}`) : null;
      state.current = student;
      state.createRequestId = student ? null : newRequestId();
      accountSearchRequest++;
      const caps = student?.capabilities || { edit: !!state.me.capabilities['students.create'], editSensitive: !!state.me.capabilities['students.sensitive'], sensitive: !!state.me.capabilities['students.sensitive'], internalNote: !!state.me.capabilities['students.sensitive'], bind: !!state.me.capabilities['students.bind'] };
      $('sms-dialog-title').textContent = student ? student.basic.name : '新建学生';
      const fields = $('sms-student-fields'); fields.replaceChildren();
      fields.append(fieldGroup('基本资料', basicFields, student?.basic || {}, caps.edit, 'basic'));
      if(caps.editName===false){const name=fields.querySelector('[name="basic.name"]');if(name)name.readOnly=true;}
      if (caps.sensitive) fields.append(fieldGroup('个人与联系资料', sensitiveFields, student?.sensitive || {}, caps.editSensitive, 'sensitive'));
      if (caps.internalNote) {
        fields.append(element('h2', 'section__title', '内部备注'));
        if (caps.edit) { const note = element('textarea', 'textbox'); note.name = 'internalNote'; note.rows = 3; note.maxLength = 3000; note.value = student?.internalNote || ''; note.setAttribute('aria-label', '内部备注'); fields.append(note); }
        else fields.append(element('p', 'sms-read-value', student?.internalNote || '未填写'));
      }
      fields.append(element('h2', 'section__title', 'Hydro 账号关联'));
      if (caps.bind) {
        const label = element('label', 'sms-field', 'Hydro UID'); const input = element('input', 'textbox'); input.type = 'number'; input.min = '1'; input.step = '1'; input.name = 'hydroUid'; input.placeholder = student ? '留空表示解绑账号' : '留空自动创建姓名全拼账号'; input.value = student?.hydroUid || ''; label.append(input); fields.append(label);
        fields.append(accountSearch(input));
      } else fields.append(element('p', 'sms-read-value', student?.hydroUid ? `UID ${student.hydroUid}` : '未绑定'));
      if (student) {
        const footnote = element('p', 'help-text', `最近更新：${dateTime(student.updatedAt)}`); fields.append(footnote);
      }
      $('sms-hydro-profile').hidden = !student?.hydroUid;
      if (student?.hydroUid) $('sms-hydro-profile').href = `/user/${student.hydroUid}`;
      $('sms-save-student').hidden = !caps.edit && !caps.bind;
      $('sms-save-student').disabled = false;
      $('sms-dialog-error').hidden = true;
      $('sms-student-dialog').showModal();
      $('sms-student-dialog').querySelector('.sms-dialog-body').scrollTop = 0;
    } catch (error) { notice(error.message, true); }
  }
  async function saveStudent(event) {
    event.preventDefault();
    const student = state.current; const caps = student?.capabilities || { edit: !!state.me.capabilities['students.create'], editSensitive: !!state.me.capabilities['students.sensitive'], sensitive: !!state.me.capabilities['students.sensitive'], internalNote: !!state.me.capabilities['students.sensitive'], bind: !!state.me.capabilities['students.bind'] };
    const values = new FormData(event.target); const body = {};
    if (student) body.version = student.version;
    else body.requestId = state.createRequestId;
    if (caps.edit) {
      body.basic = Object.fromEntries(basicFields.map(([key]) => [key, values.get(`basic.${key}`) || '']));
      if (caps.editSensitive) body.sensitive = Object.fromEntries(sensitiveFields.map(([key]) => [key, values.get(`sensitive.${key}`) || '']));
      if (caps.internalNote) body.internalNote = values.get('internalNote') || '';
    }
    if (caps.bind) body.hydroUid = values.get('hydroUid') ? Number(values.get('hydroUid')) : null;
    $('sms-save-student').disabled = true;
    try {
      const result = await api(student ? `${app.dataset.api}/${encodeURIComponent(student.id)}` : app.dataset.api, body);
      SmsUI.saved($('sms-student-dialog'));$('sms-student-dialog').close();
      notice(result.generatedAccount ? result.generatedAccount.activationPending?`学生已创建。账号 ${result.generatedAccount.username}（UID ${result.generatedAccount.uid}）待激活。${result.activationOpen===true?'请通知学生在注册页选择「领取老师分发的账号」。':result.activationOpen===false?'激活入口暂不可用，学生暂时无法登录。':'请先确认激活入口可用。'}`:`学生已创建。Hydro 用户名：${result.generatedAccount.username}，初始密码：${result.generatedAccount.username}，UID：${result.generatedAccount.uid}。` : student ? '学生资料已保存。' : '学生档案已创建。');
      await loadFilterOptions();
      await loadStudents();
    } catch (error) { $('sms-dialog-error').textContent = error.message; $('sms-dialog-error').hidden = false; $('sms-dialog-error').scrollIntoView({ block: 'nearest' }); }
    finally { $('sms-save-student').disabled = false; }
  }
  async function loadPolicy() {
    state.policy = await api(app.dataset.permissions);
    $('sms-admin-list').textContent = `插件管理员：${state.policy.admins.map((uid) => `UID ${uid}`).join('、')}`;
    const list = $('sms-grant-list'); list.replaceChildren();
    if (!state.policy.grants.length) list.append(element('p', 'help-text', '暂无授权'));
    for (const grant of state.policy.grants) {
      const row = element('div', 'sms-grant-item'); const info = element('div'); const expired = grant.expiresAt && Date.parse(grant.expiresAt) <= Date.now();
      info.append(element('strong', '', `UID ${grant.uid}${expired ? ' · 已失效' : ''}`));
      info.append(element('p', '', grant.permissions.map((p) => permissionLabels[p]).join(' · ')));
      info.append(element('p', '', `${grant.studentIds === 'all' ? '全部学生' : `指定 ${grant.studentIds.length} 名学生`} · ${grant.expiresAt ? `${dateTime(grant.expiresAt)} 到期` : '长期有效'}`));
      const controls = element('div'); const edit = element('button', 'link sms-link', '编辑'); edit.type = 'button';
      edit.addEventListener('click', async () => {
        $('sms-grant-uid').value = grant.uid;
        $('sms-grant-expires').value = grant.expiresAt ? new Date(Date.parse(grant.expiresAt) + 8 * 3600000).toISOString().slice(0, 16) : '';
        document.querySelectorAll('[name=sms-permission]').forEach((input) => { input.checked = grant.permissions.includes(input.value); });
        $('sms-grant-scope').value = grant.studentIds === 'all' ? 'all' : 'selected';
        state.selected.clear();
        if (grant.studentIds !== 'all') for (const id of grant.studentIds) state.selected.set(id, `档案 ${id.slice(0, 8)}`);
        try { await loadScope(); } catch (error) { notice(error.message, true); }
        $('sms-grant-uid').focus();
      });
      const revoke = element('button', 'link sms-link', '撤销'); revoke.type = 'button'; revoke.addEventListener('click', async () => {
        if (!await SmsConfirm(`撤销 UID ${grant.uid} 的全部追加授权？`, "撤销全部")) return;
        revoke.disabled = true;
        try { await api(app.dataset.permissions, { action: 'revoke', uid: grant.uid, revision: state.policy.revision }); await loadPolicy(); notice('授权已撤销。'); }
        catch (error) { notice(error.message, true); } finally { revoke.disabled = false; }
      });
      controls.append(edit, revoke); row.append(info, controls); list.append(row);
    }
  }
  function renderChips() {
    const chips = $('sms-selected-students'); chips.replaceChildren();
    for (const [id, label] of state.selected) {
      const chip = element('button', 'small rounded button', `${label} ×`); chip.type = 'button'; chip.addEventListener('click', () => { state.selected.delete(id); renderChips(); document.querySelectorAll('[data-student-id]').forEach((c) => { if (c.dataset.studentId === id) c.checked = false; }); }); chips.append(chip);
    }
  }
  let scopeRequest = 0;
  async function loadScope() {
    const request = ++scopeRequest;
    $('sms-grant-students').hidden = $('sms-grant-scope').value !== 'selected';
    renderChips();
    if ($('sms-grant-students').hidden) return;
    const url = new URL(app.dataset.api, location.origin); url.search = new URLSearchParams({ q: $('sms-scope-search').value, page: 1 });
    const result = await api(url); if (request !== scopeRequest) return;
    const options = $('sms-scope-options'); options.replaceChildren();
    for (const student of result.students) {
      if (state.selected.has(student.id)) state.selected.set(student.id, student.name);
      const label = element('label', 'checkbox'); const checkbox = element('input', 'checkbox'); checkbox.type = 'checkbox'; checkbox.dataset.studentId = student.id; checkbox.checked = state.selected.has(student.id);
      checkbox.addEventListener('change', () => { if (checkbox.checked) state.selected.set(student.id, student.name); else state.selected.delete(student.id); renderChips(); });
      label.append(checkbox, document.createTextNode(`${student.name} · ${student.hydroUid ? `UID ${student.hydroUid}` : '未绑定账号'}`)); options.append(label);
    }
    if (result.total > 20) options.append(element('p', 'help-text', '仅显示前 20 条'));
    if (!result.total) options.append(element('p', 'help-text', '没有匹配的学生。'));
    renderChips();
  }
  async function saveGrant(event) {
    event.preventDefault(); const button = event.target.querySelector('[type=submit]'); button.disabled = true;
    try {
      const localTime = $('sms-grant-expires').value;
      const data = { action: 'save', uid: Number($('sms-grant-uid').value), revision: state.policy.revision,
        permissions: ['students.read', ...[...document.querySelectorAll('[name=sms-permission]:checked')].map((i) => i.value)],
        studentIds: $('sms-grant-scope').value === 'all' ? 'all' : [...state.selected.keys()],
        expiresAt: localTime ? new Date(`${localTime}:00+08:00`).toISOString() : null };
      await api(app.dataset.permissions, data); await loadPolicy(); notice('访问授权已保存。');
    } catch (error) { notice(error.message, true); }
    finally { button.disabled = false; }
  }
  async function loadAudit() {
    const records = await api(app.dataset.audit); const rows = $('sms-audit-rows'); rows.replaceChildren();
    for (const record of records) {
      const row = element('tr');
      for (const content of [dateTime(record.at), record.uid ? `UID ${record.uid}` : '服务器命令', actionLabels[record.action] || record.action, record.target, ({ success: '成功', pending: '待核对', failed: '失败', denied:'已拒绝', unchanged: '未变更' })[record.outcome] || '已记录']) row.append(element('td', '', content));
      rows.append(row);
    }
    if (!records.length) { const row = element('tr'); const cell = element('td', '', '暂无操作记录'); cell.colSpan = 5; row.append(cell); rows.append(row); }
  }
  async function switchTab(tab,fromHistory=false) {
    const requested = tab;
    const available = [...app.querySelectorAll('.sms-nav:not([hidden])')].map(button => button.dataset.tab);
    if (!available.length) { notice('当前子域没有可用的管理模块', true); return; }
    if (!available.includes(tab)) tab = available[0];
    if (!fromHistory && !SmsUI.navigate(tab)) {
      if ($('sms-module')) $('sms-module').value = state.tab;
      return;
    }
    if (requested !== tab && location.hash) SmsUI.replaceTab(tab);
    if ($('sms-module')) $('sms-module').value = tab;
    globalThis.SmsRefreshIdentity?.();
    state.tab = tab;
    if (requested !== tab && (!app.dataset.scopeDomain || requested !== 'students')) notice('该模块不可用，已切换到可访问的页面。', true);
    else if (!state.me.initialized) notice('插件尚未初始化，请由服务器维护人员指定首位插件管理员。');
    else notice('');
    document.querySelectorAll('[data-domain-view]').forEach(link=>{const active=link.dataset.domainView===tab;link.classList.toggle('active',active);if(active)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');});
    for (const name of ['students', 'permissions', 'audit', 'organization', 'exams', 'accounts', 'rating', 'courses', 'schedules', 'teachers', 'academic']) $(`sms-${name}-section`).hidden = name !== tab;
    for (const button of app.querySelectorAll('.sms-nav')) {
      const active = button.dataset.tab === tab;
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    try {
      if (tab === 'students') {
        await loadFilterOptions();
        if (state.tab === tab) await loadStudents();
      } else if (tab === 'audit') {
        await loadAudit();
      } else {
        app.dispatchEvent(new CustomEvent('sms:tab', { detail: { tab, me: state.me } }));
        if (tab === 'permissions') await loadPolicy();
      }
    }
    catch (error) { notice(error.message, true); }
  }
  $('sms-search-form').addEventListener('submit', (event) => { event.preventDefault(); state.page = 1; notice(''); loadStudents(); });
  for (const id of ['sms-grade', 'sms-domain', 'sms-school', 'sms-status']) $(id).addEventListener('change', () => { state.page = 1; notice(''); loadStudents(); });
  $('sms-reset-filters').addEventListener('click', () => { $('sms-search-form').reset(); state.page = 1; notice(''); loadStudents(); });
  $('sms-prev').addEventListener('click', () => { state.page--; loadStudents(); });
  $('sms-next').addEventListener('click', () => { state.page++; loadStudents(); });
  app.addEventListener('sms:bulk-complete', () => {
    if (state.tab === 'students') loadFilterOptions().then(loadStudents).catch(e => notice(e.message, true));
  });
  $('sms-create').addEventListener('click', () => openStudent());
  $('sms-close-dialog').addEventListener('click', () => $('sms-student-dialog').close());
  $('sms-cancel-dialog').addEventListener('click', () => $('sms-student-dialog').close());
  $('sms-student-form').addEventListener('submit', saveStudent);
  $('sms-grant-form').addEventListener('submit', saveGrant);
  $('sms-grant-scope').addEventListener('change', () => loadScope().catch((error) => notice(error.message, true)));
  let scopeTimer; $('sms-scope-search').addEventListener('input', () => { clearTimeout(scopeTimer); scopeTimer = setTimeout(() => loadScope().catch((error) => notice(error.message, true)), 250); });
  $('sms-refresh-audit').addEventListener('click', () => loadAudit().catch((error) => notice(error.message, true)));
  document.querySelectorAll('.sms-nav').forEach((button) => button.addEventListener('click', () => switchTab(button.dataset.tab)));
  const route=()=>{if(state.me)return switchTab(['domains','classes'].includes(location.hash.slice(1))?'organization':location.hash.slice(1)||'students',true);};
  app.addEventListener('sms:route',route);
  let identityRequest=null,lastIdentityCheck=0,authoritySignature;
  const signature=me=>JSON.stringify([me.uid,me.admin,me.teacher,me.templateId,me.capabilities,Object.fromEntries(Object.entries(me.scopes).map(([code,ids])=>[code,ids===null?null:[...ids].sort()])),me.grants,me.classes.map(c=>c.id).sort(),me.boundStudentId,me.teacherProfileId]);
  async function refreshIdentity(){if(!app.isConnected||app.hidden||!state.me||document.hidden||identityRequest||Date.now()-lastIdentityCheck<2000)return identityRequest;lastIdentityCheck=Date.now();identityRequest=(async()=>{try{const response=await fetch(app.dataset.me,{credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'}});if(response.status===403){SmsUI.authorityChanged();return;}if(!response.ok)return;const result=await response.json();if(!result.data)return;if(signature(result.data)!==authoritySignature){state.request++;SmsUI.authorityChanged();}}catch{/* Keep transient network failures distinct from revoked access. */}finally{identityRequest=null;}})();return identityRequest;}
  globalThis.SmsRefreshIdentity=refreshIdentity;window.addEventListener('focus',refreshIdentity);window.addEventListener('pageshow',refreshIdentity);document.addEventListener('visibilitychange',refreshIdentity);setInterval(refreshIdentity,30000);
  (async () => {
    try {
      state.me = await api(app.dataset.me);authoritySignature=signature(state.me);lastIdentityCheck=Date.now();
      $('sms-identity').textContent = `UID ${state.me.uid} · ${state.me.admin ? '插件管理员' : state.me.templateId!=='legacy' ? state.me.templateName : state.me.teacher ? '任课教师' : state.me.grants.length ? '已授权用户' : state.me.boundStudentId ? '学生本人' : 'Hydro 用户'}`;
      const me = state.me;
      const allowed = {
        teachers: me.teacher || me.teacherProfileId || me.capabilities['teachers.read'],
        academic: me.capabilities['reports.read'], exams: me.capabilities['exams.read'],
        accounts: me.capabilities['accounts.read'], audit: me.capabilities['audit.read'],
        permissions: me.admin, courses: me.capabilities['courses.read'], schedules: me.capabilities['schedules.read'],
      };
      const scoped = app.dataset.scopeDomain ? app.dataset.scopeTabs.trim().split(/\s+/) : null;
      const mobile = $('sms-module');
      for (const button of app.querySelectorAll('.sms-nav')) {
        const key = button.dataset.tab;
        button.hidden = scoped ? !scoped.includes(key) : Object.hasOwn(allowed, key) && !allowed[key];
        button.parentElement.hidden = button.hidden;
        if (mobile && !button.hidden) mobile.add(new Option(button.textContent.trim(), key));
      }
      if (mobile) {
        mobile.closest('nav').hidden = mobile.options.length < 2;
        mobile.addEventListener('change', () => switchTab(mobile.value));
      }
      $('sms-create').hidden = !me.capabilities['students.create'];
      app.dispatchEvent(new CustomEvent('sms:ready', { detail: state.me }));
      await route();
    } catch (error) { notice(error.message, true); $('sms-identity').textContent = '无法确认访问权限'; $('sms-summary').textContent = '请确认登录状态后刷新页面'; }
  })();
})();
