// Адрес API. Меняется здесь; локальный оверрайд — в config.local.js.
const PRODUCTION_API_BASE_URL = 'https://d5dadoivk9ja0rq8oqsg.xxg4zr82.apigw.yandexcloud.net';

window.API_BASE_URL = window.API_BASE_URL || PRODUCTION_API_BASE_URL;

(function warnAboutProductionData() {
  const host = window.location.hostname;
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '';

  if (!isLocal) {
    return;
  }

  const target = window.API_BASE_URL === PRODUCTION_API_BASE_URL ? 'PRODUCTION API Gateway' : window.API_BASE_URL;
  console.warn(
    `[working-title] Локальная разработка работает с ${target} и РЕАЛЬНОЙ базой Yandex Cloud. ` +
      'Любые созданные, изменённые или удалённые данные через localhost попадут на прод. ' +
      'Чтобы подключить локальный бэкенд, поправьте public/config.local.js.'
  );
})();
