// Мини-реализация shadcn Dialog (без React): оверлей, контент, закрытие по Esc/оверлею,
// возврат фокуса. Разметка диалогов — по анатомии shadcn dialog.
(function () {
  let lastFocus = null;

  function focusables(dialog) {
    return dialog.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])'
    );
  }

  function open(dialog) {
    if (!dialog) return;
    lastFocus = document.activeElement;
    dialog.hidden = false;
    document.body.classList.add('dialog-open');
    const first = dialog.querySelector('[data-dialog-autofocus]') || focusables(dialog)[0];
    if (first) first.focus();
  }

  function close(dialog) {
    if (!dialog) return;
    if (dialog.hidden) return;
    dialog.hidden = true;
    const anyOpen = Array.from(document.querySelectorAll('.dialog')).some((item) => !item.hidden);
    if (!anyOpen) document.body.classList.remove('dialog-open');
    dialog.dispatchEvent(new CustomEvent('dialog:close'));
    if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
  }

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const opened = Array.from(document.querySelectorAll('.dialog')).filter((item) => !item.hidden);
    if (opened.length === 0) return;
    event.preventDefault();
    close(opened[opened.length - 1]);
  });

  document.addEventListener('click', (event) => {
    const closer = event.target.closest('[data-dialog-close]');
    if (closer) {
      close(closer.closest('.dialog'));
    }
  });

  window.Dialog = { open, close };
})();
