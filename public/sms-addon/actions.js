/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
(() => {
  // Keep the original controls (and their permission checks, handlers and form state).
  let current, serial = 0;
  function close() {
    if (current?.matches(':popover-open')) current.hidePopover();
  }

  function group(container, controls, label, subject = '') {
    const items = controls.filter(item => item && !item.hidden);
    if (items.length < 2 || !HTMLElement.prototype.showPopover) return;
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'link sms-more';
    trigger.textContent = label;
    if (subject) trigger.setAttribute('aria-label', subject + '的' + label);
    const list = document.createElement('div');
    list.className = 'sms-action-list';
    list.id = 'sms-actions-' + ++serial;
    list.popover = 'auto';
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', subject + label);
    trigger.popoverTargetElement = list;
    trigger.setAttribute('aria-controls', list.id);
    trigger.setAttribute('aria-expanded', 'false');
    container.insertBefore(trigger, items.find(item => item.parentNode === container) || null);
    trigger.after(list);
    list.append(...items);
    function position() {
      const box = trigger.getBoundingClientRect();
      const above = box.top - 12, below = innerHeight - box.bottom - 12;
      const flip = list.scrollHeight > below && above > below;
      list.style.maxHeight = Math.max(60, flip ? above : below) + 'px';
      list.style.left = Math.max(8, Math.min(innerWidth - list.offsetWidth - 8, box.right - list.offsetWidth)) + 'px';
      list.style.top = (flip ? box.top - list.offsetHeight - 4 : box.bottom + 4) + 'px';
    }
    list.addEventListener('toggle', () => {
      const open = list.matches(':popover-open');
      trigger.setAttribute('aria-expanded', String(open));
      if (open) {
        current = list;
        position();
      } else {
        if (current === list) current = null;
      }
    });
    list.addEventListener('click', event => {
      if (event.target.closest('a,button')) list.hidePopover();
    }, true);
    list.addEventListener('keydown', event => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const options = [...list.querySelectorAll('a,button:enabled,input')].filter(el => el.getClientRects().length);
      if (!options.length) return;
      event.preventDefault();
      const step = event.key === 'ArrowUp' ? -1 : 1;
      const index = (options.indexOf(document.activeElement) + step + options.length) % options.length;
      options[event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : index].focus();
    });
    trigger.addEventListener('keydown', event => {
      if (event.key !== 'ArrowDown') return;
      event.preventDefault();
      if (!list.matches(':popover-open')) list.showPopover();
      position();
      list.querySelector('button:enabled,a')?.focus({preventScroll:true});
    });
  }

  globalThis.SmsActions = { group };
  document.addEventListener('scroll', event => {
    if (current && !current.contains(event.target)) close();
  }, true);
  window.addEventListener('resize', close);
  const app = document.getElementById('sms-app');
  app?.addEventListener('sms:route', close);
})();
