/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
(() => {
  // Keep confirmations outside any underlying form, including editors in a dialog.
  globalThis.SmsConfirm = (message, action = '确认', cancel = '取消', title = '确认操作') => {
    const dialog = document.createElement('dialog');
    if (!dialog.showModal) return Promise.resolve(window.confirm(message));
    dialog.className = 'section visible sms-confirm';
    dialog.setAttribute('aria-label', title);
    const header = document.createElement('header');
    header.className = 'section__header';
    const heading = document.createElement('h2');
    heading.className = 'section__title';
    heading.textContent = title;
    header.append(heading);
    const body = document.createElement('div');
    body.className = 'section__body';
    body.textContent = message;
    body.id = 'sms-confirm-message';
    dialog.setAttribute('aria-describedby', body.id);
    const footer = document.createElement('footer');
    footer.className = 'section__footer';
    for (const [label, accept] of [[cancel, false], [action, true]]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = accept ? 'primary rounded button' : 'rounded button';
      button.textContent = label;
      button.autofocus = !accept;
      button.onclick = () => dialog.close(accept ? 'yes' : '');
      footer.append(button);
    }
    dialog.append(header, body, footer);
    document.body.append(dialog);
    return new Promise(resolve => {
      dialog.addEventListener('close', () => {
        dialog.remove();
        resolve(dialog.returnValue === 'yes');
      }, { once: true });
      dialog.showModal();
    });
  };
})();
