const { Driver, getCredentialsFromEnv } = require('ydb-sdk');

const READY_TIMEOUT_MS = 10000;

let pendingDriver;

// Драйвер кэшируется на тёплый инстанс функции: повторная инициализация дорогая.
// При ошибке кэш сбрасывается, чтобы следующий вызов мог попробовать снова.
function getDriver() {
  if (!pendingDriver) {
    pendingDriver = createDriver().catch((error) => {
      pendingDriver = undefined;
      throw error;
    });
  }
  return pendingDriver;
}

async function createDriver() {
  const driver = new Driver({
    connectionString: buildConnectionString(),
    authService: getCredentialsFromEnv(),
  });

  if (!(await driver.ready(READY_TIMEOUT_MS))) {
    throw new Error('YDB driver is not ready');
  }

  return driver;
}

// YDB_ENDPOINT: grpcs://ydb.serverless.yandexcloud.net:2135 (схема необязательна)
// YDB_DATABASE: /ru-central1/<folder-id>/<database-id>
function buildConnectionString() {
  const endpoint = (process.env.YDB_ENDPOINT || '')
    .replace(/^(grpcs?|https?):\/\//, '')
    .replace(/\/+$/, '');
  const database = (process.env.YDB_DATABASE || '').replace(/^\/+/, '');

  if (!endpoint || !database) {
    throw new Error('YDB_ENDPOINT и YDB_DATABASE должны быть заданы в переменных окружения');
  }

  return `grpcs://${endpoint}/${database}`;
}

module.exports = { getDriver };
