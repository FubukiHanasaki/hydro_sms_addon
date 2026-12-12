/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
(() => {
  const card = document.querySelector('.row > .medium-9.columns > .section:first-child');
  const menu = document.querySelector('.row > .medium-3.columns > .section.side .menu');
  if (!card || !menu) return;

  // Move the native control so the form, invitation prompt and login dialog
  // retain Hydro's handlers. Leave join-domain and disabled entries alone.
  const form = menu.querySelector('form > input[name="operation"][value="attend"]')?.form;
  const button = form ? form.querySelector('button[type="submit"]')
    : menu.querySelector('a.menu__link[href^="javascript:showSignInDialog("]');
  if (!button || button.disabled || button.classList.contains('disabled')) return;

  const item = button.closest('.menu__item');
  button.classList.remove('menu__link');
  button.classList.add('rounded', 'primary', 'button', 'sms-register-button');
  button.textContent = !form ? '登录后报名' : button.hasAttribute('data-contest-code') ? '输入邀请码报名' : '立即报名';
  const footer = document.createElement('div');
  footer.className = 'section__footer sms-register-footer';
  footer.append(form || button);
  card.append(footer);
  if (item && !item.children.length) item.remove();
})();
