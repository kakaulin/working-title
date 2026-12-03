// Локальный оверрайд адреса API. Подключается после config.js на всех страницах,
// но действует только на localhost/127.0.0.1 — на GitHub Pages файл ничего не меняет.
//
// Чтобы работать с локальным бэкендом, раскомментируйте строку ниже и поднимите
// свою копию функций (например, через `functions` + локальный YDB в Docker):
// window.WT_LOCAL_API_BASE = 'http://127.0.0.1:8081';

(function applyLocalApiOverride() {
  const host = window.location.hostname;
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '';

  if (!isLocal || !window.WT_LOCAL_API_BASE) {
    return;
  }

  window.API_BASE_URL = window.WT_LOCAL_API_BASE;
  console.info(`[working-title] API переопределён на ${window.WT_LOCAL_API_BASE} (локальный бэкенд).`);
})();
