# working-title

Сайт небольшого театра: статический фронтенд и серверless-бэкенд.

- **Фронтенд** — обычные HTML/CSS/JS из `public/`, раздаются через GitHub Pages.
- **Бэкенд** — Yandex Cloud Functions (Node.js) + YDB Serverless + API Gateway.
- **API**: `https://d5dadoivk9ja0rq8oqsg.xxg4zr82.apigw.yandexcloud.net`
  - `GET /plays` — предстоящие спектакли
  - `GET /plays/{id}` — спектакль, зал, места и активные брони
  - `POST /hold` — временный холд места на 10 минут
  - `POST /book` — отправка OTP-кода на email (nodemailer + Postbox)
  - `POST /confirm` — подтверждение брони по OTP, возвращает `cancel_token`
  - `POST /cancel` — отмена брони по токену
  - `POST /admin-auth` — JWT для админки (пароль из `ADMIN_PASSWORD`)
  - `GET|POST /admin/plays`, `PUT|DELETE /admin/plays/{id}` — CRUD спектаклей (`Authorization: Bearer <JWT>`)
  - `GET /admin/bookings?play_id=`, `DELETE /admin/bookings/{id}` — активные брони и их отмена
  - `GET|POST /admin/halls`, `PUT /admin/halls/{id}` — залы
  - `GET|PUT /admin/halls/{id}/chairs` — стулья (массовое сохранение, soft delete)

## Структура

```
public/                 статический фронтенд (GitHub Pages)
api-gateway.yaml        спецификация API Gateway
functions/              исходники Cloud Functions, общий package.json
  db.js                 подключение к YDB (getDriver)
  deploy.ps1            сборка плоских zip-архивов для деплоя
  hold/                 создание временного холда
  plays/                чтение афиши и данных спектакля
  cleanup/              фоновая очистка просроченных холдов (таймер каждые 5 минут)
  book/                 отправка OTP на email через Postbox
  confirm/              проверка OTP и подтверждение брони
  cancel/               отмена брони по токену
  admin-auth/           пароль → JWT на 24 часа
  admin-api/            CRUD спектаклей по JWT
  admin/                старый плейсхолдер (не используется)
  reminder/             фоновые напоминания
  scripts/
    create-tables.js    создание таблиц и индексов (запускается один раз)
    seed.js             тестовые данные для фронтенда
```

Каждая папка функции — отдельная точка входа `index.js` с экспортом `handler(event, context)`.

## Зависимости функций

`ydb-sdk` (YDB), `nodemailer` (SMTP через Yandex Cloud Postbox), `jsonwebtoken`, `uuid`.
Установка: `cd functions && npm install`.

## Схема YDB

Подключение к базе — `functions/db.js` (`getDriver()`), переменные окружения `YDB_ENDPOINT` и `YDB_DATABASE`.
Путь к базе берётся из консоли YDB (поле «Эндпоинт»), формат: `grpcs://ydb.serverless.yandexcloud.net:2135`, `/ru-central1/<folder-id>/<database-id>`.
Создание таблиц `halls`, `chairs`, `plays`, `bookings` с индексами — `functions/scripts/create-tables.js`, запускается один раз
(DDL идёт через Query Service: Table-сервис возвращает `Operation 'CreateTable' can't be performed in data query`):

```powershell
cd functions
npm install
$env:YDB_ENDPOINT = "grpcs://ydb.serverless.yandexcloud.net:2135"
$env:YDB_DATABASE = "/ru-central1/b1g2k4bm11jrodjois3p/etnrvg67526eia0q831v"
$env:YDB_ACCESS_TOKEN_CREDENTIALS = (yc iam create-token)   # локально; в функциях YDB_METADATA_CREDENTIALS=1
npm run create-tables
```

Тестовые данные для фронтенда — `node scripts/seed.js` с теми же переменными.

## Деплой

```powershell
cd functions
.\deploy.ps1                      # собирает .build/hold.zip, cleanup.zip, plays.zip
yc serverless function version create --function-name plays `
  --runtime nodejs22 --entrypoint index.handler --memory 128MB --execution-timeout 10s `
  --source-path .build/plays.zip --service-account-id <sa-id> `
  --environment YDB_ENDPOINT=... --environment YDB_DATABASE=... --environment YDB_METADATA_CREDENTIALS=1
yc serverless api-gateway update --name theatre-api --spec ../api-gateway.yaml
```

CLI не принимает архивы больше 3.5 МБ, поэтому `deploy.ps1` вырезает из `node_modules` типы, source-мапы и тесты.
