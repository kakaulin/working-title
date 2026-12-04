// Модалка донатов: QR-код (адаптация mishanaer/qr — скруглённые точки, волна, логотип
// в центре) + описание из футера. Ссылка и иконка пока случайные.
(function () {
  if (typeof qrcode !== 'function') return;

  const DONATE_TEXT =
    'Наши спектакли бесплатны, но ремонт сцены и реквизит стоят денег. Если вам нравится то, что мы делаем, поддержите нас на любую сумму';

  const ICONS = [
    '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.29 1.51 4.04 3 5.5l7 7Z"/>',
    '<path d="M11.53 2.3a1 1 0 0 1 1.94 0l2.1 6.46h6.79a1 1 0 0 1 .59 1.8l-5.5 4-2.1 6.45a1 1 0 0 1-1.9 0l-2.1-6.45-5.5-4a1 1 0 0 1 .58-1.8h6.8Z"/>',
    '<path d="m12 3 1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3Z"/>',
    '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13"/><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5"/>',
  ];

  const token = Math.random().toString(36).slice(2, 10);
  const donateUrl = `https://example.com/donate/${token}`;
  const iconPath = ICONS[Math.floor(Math.random() * ICONS.length)];

  function renderQr(value) {
    const qr = qrcode(0, 'H');
    qr.addData(value);
    qr.make();

    const count = qr.getModuleCount();
    const cell = 100 / count;
    const ns = 'http://www.w3.org/2000/svg';

    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('class', 'qr__svg');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'QR-код для пожертвования');

    const dots = document.createElementNS(ns, 'g');
    dots.setAttribute('class', 'qr__dots');
    dots.setAttribute('fill', '#000000');

    for (let row = 0; row < count; row += 1) {
      for (let col = 0; col < count; col += 1) {
        if (!qr.isDark(row, col)) continue;

        const dot = document.createElementNS(ns, 'rect');
        dot.setAttribute('x', String(col * cell + cell * 0.08));
        dot.setAttribute('y', String(row * cell + cell * 0.08));
        dot.setAttribute('width', String(cell * 0.84));
        dot.setAttribute('height', String(cell * 0.84));
        dot.setAttribute('rx', String(cell * 0.3));
        dot.style.animationDelay = `${(((row + col) % 12) * 0.12).toFixed(2)}s`;
        dots.append(dot);
      }
    }

    svg.append(dots);
    return svg;
  }

  const dialog = document.createElement('div');
  dialog.className = 'dialog';
  dialog.id = 'donate-dialog';
  dialog.hidden = true;
  dialog.innerHTML = `
    <div class="dialog__overlay" data-dialog-close></div>
    <div class="dialog__content" role="dialog" aria-modal="true" aria-labelledby="donate-title" aria-describedby="donate-text">
      <button type="button" class="dialog__close" data-dialog-close aria-label="Закрыть">
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none"
             stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </svg>
      </button>
      <div class="dialog__body">
        <div class="qr">
          <div class="qr__frame">
            <span class="qr__logo" aria-hidden="true">
              <span class="qr__logo-inner">
                <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"
                     stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  ${iconPath}
                </svg>
              </span>
            </span>
          </div>
        </div>
      </div>
      <div class="dialog__header">
        <h2 id="donate-title" class="dialog__title">Поддержать сообщество</h2>
      </div>
      <div class="dialog__body">
        <p id="donate-text" class="dialog__description">${DONATE_TEXT}</p>
      </div>
      <div class="dialog__footer">
        <button type="button" class="btn-secondary" data-dialog-close>Закрыть</button>
        <button type="button" class="btn-primary" data-donate-link>Пожертвовать</button>
      </div>
    </div>
  `;

  document.body.append(dialog);

  const frame = dialog.querySelector('.qr__frame');
  frame.prepend(renderQr(donateUrl));

  dialog.querySelector('[data-donate-link]').addEventListener('click', () => {
    window.open(donateUrl, '_blank', 'noopener');
  });

  document.querySelectorAll('[data-donate]').forEach((button) => {
    button.addEventListener('click', () => window.Dialog.open(dialog));
  });
})();
