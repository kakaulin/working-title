# working-title

Сайт небольшого театра: статический фронтенд на GitHub Pages и серверless-бэкенд в Yandex Cloud.

- **Фронтенд** — `public/` (чистые HTML/CSS/JS, тёмная тема на токенах shadcn/ui).
- **Бэкенд** — Cloud Functions (Node.js 22) + YDB Serverless + API Gateway.
- **API**: `https://d5dadoivk9ja0rq8oqsg.xxg4zr82.apigw.yandexcloud.net` (меняется в одном месте — `public/config.js`).

## Публичные маршруты

| Метод | Путь | Что делает |
|---|---|---|
| GET | `/plays` | предстоящие спектакли |
| GET | `/plays/{id}` | спектакль, зал, места, активные брони |
| POST | `/hold` | холд места на 10 минут |
| POST | `/book` | OTP-код на email (Postbox) |
| POST | `/confirm` | подтверждение брони по коду |
| POST | `/cancel` | отмена брони по токену |

## Админка

`/admin.html` — пароль из `ADMIN_PASSWORD`, JWT на 24 часа. Маршруты `/admin/*` требуют `Authorization: Bearer <JWT>`:

- спектакли: `GET|POST /admin/plays`, `PUT|DELETE /admin/plays/{id}` (удаление каскадно отменяет брони);
- брони: `GET /admin/bookings?play_id=`, `DELETE /admin/bookings/{id}`;
- залы и стулья: `GET|POST /admin/halls`, `PUT /admin/halls/{id}`, `GET|PUT /admin/halls/{id}/chairs` (массовое сохранение, soft delete, защита от удаления занятого стула).

## Структура

```
public/                 фронтенд (GitHub Pages)
  config.js             единственный адрес API
  index.html            афиша
  play.html             схема зала и бронирование с OTP
  admin.html            админка: спектакли, брони, залы, редактор схемы
  cancel.html           страница отмены по токену из письма-напоминания
api-gateway.yaml        спецификация API Gateway
functions/              Cloud Functions, общий package.json
  db.js                 подключение к YDB (getDriver)
  deploy.ps1            сборка плоских zip-архивов (лимит CLI 3.5 МБ)
  hold/ plays/ book/ confirm/ cancel/ cleanup/ reminder/ admin-auth/ admin-api/
  scripts/
    create-tables.js    создание таблиц и индексов
    seed.js             тестовые данные
.github/workflows/      деплой public/ на GitHub Pages
```

## Запуск локально

```powershell
# фронтенд: статика из public/
cd functions
npm install

# база: один раз
$env:YDB_ENDPOINT = "grpcs://ydb.serverless.yandexcloud.net:2135"
$env:YDB_DATABASE = "/ru-central1/<cloud-id>/<database-id>"
$env:YDB_ACCESS_TOKEN_CREDENTIALS = (yc iam create-token)   # локально
node scripts/create-tables.js
node scripts/seed.js
```

Локальный сервер: `python -m http.server 8080 -d public` → http://127.0.0.1:8080/.

## Деплой функций

```powershell
cd functions
.\deploy.ps1
yc serverless function version create --function-name hold `
  --runtime nodejs22 --entrypoint index.handler --memory 128MB --execution-timeout 10s `
  --source-path .build/hold.zip --service-account-id <sa-id> `
  --environment YDB_ENDPOINT=... --environment YDB_DATABASE=... --environment YDB_METADATA_CREDENTIALS=1
yc serverless api-gateway update --name theatre-api --spec ../api-gateway.yaml
```

После деплоя новой версии функции **обязательно** обновляйте API Gateway: шлюз фиксирует версию `$latest` на момент обновления спеки.

Переменные окружения функций: `YDB_*`, `OTP_SECRET` (book, confirm), `SMTP_*` (book, reminder), `SITE_URL` (reminder), `ADMIN_PASSWORD` и `JWT_SECRET` (admin-*).

## Расписание

- `cleanup` — таймер каждые 5 минут, отменяет просроченные холды.
- `reminder` — таймер каждый час, письма о спектаклях через 23–24 часа, со ссылкой на отмену.

## GitHub Pages

Actions-workflow `.github/workflows/deploy.yml` публикует `public/` при пуше в `main`.
В настройках репозитория: **Settings → Pages → Source: GitHub Actions**.
