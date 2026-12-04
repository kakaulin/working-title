// Sonner-подобные тосты: ошибки/предупреждения страницы сверху по центру.
(function () {
  let stack = null;

  function ensureStack() {
    if (!stack) {
      stack = document.createElement('div');
      stack.className = 'toast-stack';
      stack.setAttribute('role', 'status');
      stack.setAttribute('aria-live', 'polite');
      document.body.append(stack);
    }
    return stack;
  }

  function toast(message, kind = 'info') {
    const container = ensureStack();
    const item = document.createElement('div');
    item.className = `toast toast--${kind}`;

    const dot = document.createElement('span');
    dot.className = 'toast__dot';
    dot.setAttribute('aria-hidden', 'true');

    const text = document.createElement('span');
    text.textContent = message;

    item.append(dot, text);
    container.append(item);

    const remove = () => {
      item.classList.add('is-leaving');
      setTimeout(() => item.remove(), 160);
    };

    setTimeout(remove, kind === 'error' ? 6000 : 4000);
    item.addEventListener('click', remove);
    return remove;
  }

  window.toast = toast;
  window.notify = toast;
})();
