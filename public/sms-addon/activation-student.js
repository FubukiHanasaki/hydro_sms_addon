/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
(() => {
  const $ = (id) => document.getElementById('activation-' + id);
  const paths = {
    cap: 'M2 11.5 16 5l14 6.5L16 18zM7 14.2V22q9 7 18 0v-7.8M29 12v8m0 0-1.2 2m1.2-2 1.2 2',
    info: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5m0-9v.5',
    student: 'M12.4 7a3.4 3.4 0 1 1-6.8 0 3.4 3.4 0 1 1 6.8 0M2.5 20v-2c0-6 12-6 12 0v2m1-10 2.4 2.5L22 8',
    check: 'm4 12 5 5L20 6',
    next: 'M4 12h16m-7-7 7 7-7 7',
  };
  function icon(key) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    const path = document.createElementNS(ns, 'path');
    svg.setAttribute('viewBox', key === 'cap' ? '0 0 32 32' : '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('activation-icon');
    path.setAttribute('d', paths[key]);
    svg.append(path);
    return svg;
  }

  function span(className, ...children) {
    const element = document.createElement('span');
    element.className = className;
    element.append(...children);
    return element;
  }

  const filled = (s) => (typeof s === 'string' && s.trim() !== '未填写' ? s.trim() : '');
  function profile(item) {
    const basic = item.basic || {};
    return {
      name: filled(basic.name) || filled(item.name),
      status: filled(basic.status),
      school: filled(basic.school) || filled(item.school),
      grade: filled(basic.grade) || filled(item.grade),
      classes: (item.classes || []).map(filled).filter(Boolean).join('、'),
      extra: [
        filled(basic.gender),
        filled(basic.currentStage),
        filled(basic.enrollmentDate) && filled(basic.enrollmentDate) + ' 入学',
      ].filter(Boolean),
    };
  }

  function card(item, selectable, expanded) {
    const p = profile(item);
    const box = document.createElement(selectable ? 'label' : 'div');
    box.className = selectable ? 'activation-candidate' : 'activation-profile';
    const info = span('activation-student-info');
    const name = span('activation-student-name', p.name);
    if (p.status) name.append(span('activation-student-status', p.status));
    info.append(name);
    function row(title, value) {
      if (value)
        info.append(span('activation-basic-field', span('activation-basic-label', title), span('', value)));
    }
    if (expanded) {
      row('学校', p.school);
      row('年级', p.grade);
    } else {
      const school = [p.school, p.grade].filter(Boolean);
      if (school.length) info.append(span('activation-school', ...school.map((s) => span('', s))));
    }
    row('班级', p.classes);
    if (p.extra.length) info.append(span('activation-extra', p.extra.join(' · ')));
    box.append(span('activation-cap', icon('cap')), info);
    return box;
  }

  // The public page and the offline walkthrough share all selection and navigation behavior.
  window.SmsActivationPicker = (screen, clearChallenge, restart) => {
    const form = $('selection-form'),
      list = $('candidates'),
      title = $('choice-title');
    const notice = $('choice-notice'),
      next = $('select');
    let selected,
      mixed = false,
      single = false,
      distinctSchoolsAndGrades = false;
    function update(item) {
      selected = item;
      next.disabled = !item;
      next.replaceChildren(item ? (single ? '信息正确，去验证手机号' : '去验证手机号') : '请先选择学生');
      if (item) next.append(icon('next'));
      notice.hidden = single;
      if (single) return;
      notice.classList.toggle('is-selected', !!item);
      const message = span(''),
        highlight = document.createElement('strong');
      if (item) {
        const p = profile(item);
        const fields = distinctSchoolsAndGrades ? [p.school, p.grade] : [p.school, p.grade, p.classes];
        highlight.textContent = fields.filter(Boolean).join(' · ') || p.name;
        message.append('已选中 ', highlight, '。', span('activation-instruction', '请点「去验证手机号」。'));
      } else {
        highlight.textContent = mixed ? '有同名学生已激活' : '有 ' + list.childElementCount + ' 名同名学生';
        const hint = distinctSchoolsAndGrades ? '，请核对学校和年级。' : '，请核对学生信息。';
        message.append(highlight, hint, span('activation-instruction', '确认后点「选择这名学生」。'));
      }
      notice.replaceChildren(icon(item ? 'student' : 'info'), message);
    }
    function display() {
      screen('selection-form', 0);
      if (mixed) $('active').hidden = false;
      title.focus({ preventScroll: true });
      (mixed ? $('active') : title).scrollIntoView({ block: 'nearest' });
    }
    function show(items, hasActive = false) {
      mixed = hasActive;
      single = items.length === 1 && !mixed;
      title.textContent = single ? '这是您的孩子吗？' : '请选择您的孩子';
      list.replaceChildren();
      const profiles = items.map(profile);
      distinctSchoolsAndGrades =
        profiles.every((p) => p.school && p.grade) &&
        new Set(profiles.map((p) => [p.school, p.grade].join(' · '))).size === items.length;
      for (const item of items) {
        const choice = card(item, !single, single);
        if (!single) {
          const radio = document.createElement('input');
          radio.type = 'radio';
          radio.name = 'activation-student';
          radio.required = true;
          radio.addEventListener('change', () => update(item));
          choice.prepend(radio);
          const action = span(
            'activation-pick',
            span('activation-choose', '选择这名学生'),
            span('activation-chosen', icon('check'), '已选中'),
          );
          choice.append(action);
        }
        list.append(choice);
      }
      update(single ? items[0] : null);
      display();
    }
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!selected || form.hidden) return;
      clearChallenge();
      $('selected').replaceChildren(card(selected, false, false));
      screen('phone-form', 1);
      $('phone').focus();
    });
    $('student-back').addEventListener('click', () => {
      if (single || !list.childElementCount) return restart();
      clearChallenge();
      display();
    });
    $('search-back').addEventListener('click', restart);
    return {
      show,
      get selection() {
        return selected;
      },
      reset() {
        selected = null;
        list.replaceChildren();
        notice.replaceChildren();
        $('selected').replaceChildren();
        next.disabled = true;
      },
    };
  };
})();
