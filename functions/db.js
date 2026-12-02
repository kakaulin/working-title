const { Metadata } = require('@grpc/grpc-js');
const { Driver, getCredentialsFromEnv } = require('ydb-sdk');

const READY_TIMEOUT_MS = 10000;
const METADATA_TOKEN_URL =
  'http://169.254.169.254/computeMetadata/v1/instance/service-accounts/default/token';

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
    authService: createAuthService(),
  });

  if (!(await driver.ready(READY_TIMEOUT_MS))) {
    throw new Error('YDB driver is not ready');
  }

  return driver;
}

// ydb-sdk для метаданных лениво подтягивает @yandex-cloud/nodejs-sdk, а он не влезает
// в лимит архива Cloud Functions (3.5 МБ). Токен сервисного аккаунта берём сами.
function createAuthService() {
  if (process.env.YDB_METADATA_CREDENTIALS === '1') {
    return new MetadataAuthService();
  }
  return getCredentialsFromEnv();
}

class MetadataAuthService {
  constructor() {
    this.token = null;
    this.expiresAt = 0;
  }

  async getAuthMetadata() {
    const metadata = new Metadata();
    metadata.set('x-ydb-auth-ticket', await this.getToken());
    return metadata;
  }

  async getToken() {
    if (this.token && Date.now() < this.expiresAt) {
      return this.token;
    }

    const response = await fetch(METADATA_TOKEN_URL, { headers: { 'Metadata-Flavor': 'Google' } });
    if (!response.ok) {
      throw new Error(`metadata token request failed with status ${response.status}`);
    }

    const { access_token: token, expires_in: expiresIn } = await response.json();
    this.token = token;
    // Минута запаса, чтобы не отдать токен, который истечёт прямо в полёте.
    this.expiresAt = Date.now() + (expiresIn - 60) * 1000;
    return token;
  }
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
