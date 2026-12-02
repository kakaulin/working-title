# working-title

Сайт небольшого театра: статический фронтенд и серверless-бэкенд.

- **Фронтенд** — обычные HTML/CSS/JS из `public/`, раздаются через GitHub Pages.
- **Бэкенд** — Yandex Cloud Functions (Node.js) + YDB Serverless.
- **Инфраструктура** в Yandex Cloud пока настраивается вручную; конфигурация API Gateway появится отдельно.

На данный момент в репозитории только структура: логики в функциях нет, каждая отвечает `not implemented`.

## Структура

```
public/                 статический фронтенд (GitHub Pages)
functions/              исходники Cloud Functions, общий package.json
  hold/                 создание временного холда
  book/                 подтверждение брони и отправка OTP
  confirm/              проверка OTP
  cancel/               отмена брони по токену
  cleanup/              фоновая очистка просроченных холдов
  admin/                админские эндпоинты
  reminder/             фоновые напоминания
```

Каждая папка функции — отдельная точка входа `index.js` с экспортом `handler(event, context)`.

## Зависимости функций

`ydb-sdk` (YDB), `nodemailer` (SMTP через Yandex Cloud Postbox), `jsonwebtoken`, `uuid`.
Установка: `cd functions && npm install`.

## Схема YDB

Подключение к базе — `functions/db.js` (`getDriver()`), переменные окружения `YDB_ENDPOINT` и `YDB_DATABASE`.
Создание таблиц `halls`, `chairs`, `plays`, `bookings` с индексами — `functions/scripts/create-tables.js`, запускается один раз:

```bash
cd functions
npm install
npm run create-tables
```

