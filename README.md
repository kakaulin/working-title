# working-title

Сайт небольшого театра: статический фронтенд на GitHub Pages и серверless-бэкенд в Yandex Cloud.

- **Фронтенд** — `public/` (чистые HTML/CSS/JS, тёмная тема на токенах shadcn/ui).
- **Бэкенд** — Cloud Functions (Node.js 22) + YDB Serverless + API Gateway.
- **API**: `https://d5dadoivk9ja0rq8oqsg.xxg4zr82.apigw.yandexcloud.net` (меняется в одном месте — `public/config.js`).

## Публичные маршруты

| Метод | Путь | Что делает |
|---|---|---|
| GET | `/plays` | предстоящие спектакли |
| GET | `/plays/{id}` | спектакль, зал, места, активные брони (с `booking_id`, `email`, `first_name`) |
| POST | `/hold` | холд места на 10 минут (проверяет лимит 3 мест по `email`) |
| POST | `/book` | OTP-код на email (Postbox) |
| POST | `/confirm` | подтверждение брони по коду (код и холд — 10 минут) |
| POST | `/cancel` | отмена брони по токену |

## Админка

`/admin.html` — пароль из `ADMIN_PASSWORD`, JWT на 24 часа. Маршруты `/admin/*` требуют `Authorization: Bearer <JWT>`:

- спектакли: `GET|POST /admin/plays`, `PUT|DELETE /admin/plays/{id}` (удаление каскадно отменяет брони и рассылает письма `play_cancelled`; смена времени рассылает `play_changed`; смена зала запрещена, пока у спектакля есть брони — `HALL_CHANGE_FORBIDDEN`);
- брони: `GET /admin/bookings?play_id=`, `DELETE /admin/bookings/{id}`, `POST /admin/bookings` (админская бронь: сразу `CONFIRMED`, без OTP и писем, занятые места пропускаются);
- залы и стулья: `GET|POST /admin/halls`, `PUT|DELETE /admin/halls/{id}`, `GET|PUT /admin/halls/{id}/chairs` (массовое сохранение, soft delete, защита от удаления занятого стула; `DELETE` зала отклоняется с `HALL_IN_USE`, если есть будущие спектакли, иначе удаляет зал со стульями, зонами и рядами; у стула есть `number` для сортировки и `label` вида «A1»/«Y5»);
- зоны зала: `GET|PUT /admin/halls/{id}/zones` (массовое сохранение, отсутствующие удаляются);
- ряды зала: `GET|PUT /admin/halls/{id}/rows` (прямоугольники-ряды, видны только админу; по ним считается `label` стула).

Зал описывается сеткой `grid_cols × grid_rows` (по умолчанию 30×20). Стул занимает одну ячейку (`grid_x`, `grid_y`), зона — прямоугольник (`grid_x`, `grid_y`, `width`, `height`, `label`, `color`). Ряд — тоже прямоугольник (`label`), но без цвета и с пунктирной рамкой в редакторе. Стул внутри ряда получает `<label ряда><номер по порядку>`, вне рядов — `О1, О2…`. Фоновых картинок нет: публичная схема рисуется из сетки.

## Структура

```
public/                 фронтенд (GitHub Pages)
  config.js             единственный адрес API
  index.html            main: hero «Мы здесь — театр», кнопка → афиша
  whats-on.html         афиша: спектакли идут друг за другом
  about.html            о нас: описание проекта и участники сообщества
  privacy.html          политика обработки персональных данных
  play.html             scheduled-event: спектакль, схема зала и бронирование с OTP
  admin.html            админка: спектакли, брони, залы, редактор схемы
  cancel.html           страница отмены по токену из письма
  style.css             компоненты админки и схемы зала на CSS-переменных
  dialog.js             модальные окна по анатомии shadcn Dialog (Esc, оверлей, фокус)
  donate.js             модалка донатов с QR-кодом (адаптация mishanaer/qr)
  vendor/               qrcode-generator.js — генерация QR без внешних запросов
  tailwind.css          собранные Tailwind-утилиты (генерируется)
  script.js             загрузка афиши
src/tailwind.css        входной файл Tailwind (@tailwind-директивы)
tailwind.config.js      дизайн-токены из Figma Variables
api-gateway.yaml        спецификация API Gateway
functions/              Cloud Functions, общий package.json
  db.js                 подключение к YDB (getDriver)
  mail.js               рендер HTML-шаблонов писем + экранирование
  templates/            otp.html, reminder.html, cancelled.html, play_cancelled.html, play_changed.html, ticket.html, feedback.html
  deploy.ps1            сборка плоских zip-архивов (лимит CLI 3.5 МБ)
  hold/ plays/ book/ confirm/ cancel/ cleanup/ reminder/ admin-auth/ admin-api/
  scripts/
    create-tables.js    создание таблиц и индексов
    migrate-grid.js     разовая миграция на сеточную модель (grid_*, таблица zones)
    migrate-rows.js     разовая миграция рядов: таблица rows + колонка chairs.label
    seed.js             тестовые данные
.github/workflows/      деплой public/ на GitHub Pages
```

## Дизайн-токены и Tailwind

Токены перенесены из Figma Variables (коллекции `brand`, `alias`, `mapped`, `responsive`):

- палитра: `yellow`/`gray`/`green`/`red`/`orange` 100–900, `black`, `white`;
- семантика: `neutral`, `primary`, `secondary`, `success`, `error`, `warning`, `info`; маппинг тёмной темы — `surface`, `line`, `ink`, `icon` (`bg-surface-page`, `text-ink-primary`, `border-line-default`, `bg-primary`);
- шкалы `spacing` (0…64 + 3xs…3xl), `borderRadius` (none…full), `borderWidth` (hairline…thick), `fontSize`/`lineHeight` (`heading-h1`, `lead-md`, `body-sm`, …), `fontFamily` (`sans` — Golos UI, `display` — Druk Cyr), `letterSpacing.wide = 1.6px`;
- контейнер `max-w-content` = 1408px.

Сборка утилит (нужна после новых классов в HTML/JS; готовый `public/tailwind.css` коммитится):

```powershell
npm install
npm run build:css     # tailwindcss -i src/tailwind.css -o public/tailwind.css --minify
```

Компоненты на CSS-переменных (`style.css`) используют те же значения токенов — админка и схема зала подчинены новой палитре, скруглениям 2px и шрифтам Druk/Golos.

## Запуск локально

```powershell
# фронтенд: статика из public/
cd functions
npm install

# база: один раз
$env:YDB_ENDPOINT = "grpcs://ydb.serverless.yandexcloud.net:2135"
$env:YDB_DATABASE = "/ru-central1/<cloud-id>/<database-id>"
$env:YDB_ACCESS_TOKEN_CREDENTIALS = (yc iam create-token)   # локально
node scripts/create-tables.js   # или scripts/migrate-grid.js для старой схемы
node scripts/seed.js
```

Локальный сервер: `python -m http.server 8080 -d public` → http://127.0.0.1:8080/.

### Локальная разработка и прод

⚠️ Локальная страница по умолчанию обращается к **тому же Production API Gateway и той же YDB**, что и https://kakaulin.github.io/working-title/.
Всё, что вы создаёте или удаляете через `127.0.0.1:8080` (залы, места, брони), попадает в боевую базу. В консоли браузера на localhost выводится предупреждение.

Изоляция:

- `public/config.js` — единственный адрес API (`PRODUCTION_API_BASE_URL`); на localhost печатает `console.warn`.
- `public/config.local.js` подключается после `config.js` на всех страницах и действует **только на localhost**. Чтобы уйти на локальный бэкенд, раскомментируйте в нём `window.WT_LOCAL_API_BASE = 'http://127.0.0.1:8081'` и поднимите свою копию функций с локальной YDB.

### Постеры спектаклей

Картинки лежат в репозитории: `public/images/plays/`. Положите файл туда (например, `public/images/plays/gamlet.jpg`) и в админке в поле «Постер» укажите **относительный** путь:

```
images/plays/gamlet.jpg
```

Путь с ведущим слэшем (`/images/...`) на GitHub Pages указывает в корень домена и даёт 404 — поэтому слэш не ставим.

Внешние ссылки тоже работают, но локальная папка надёжнее: картинка публикуется вместе с сайтом и не зависит от чужих хостингов.

Ряды нумеруются латиницей (`A`, `B`, `C…`), места внутри ряда — `A1, A2…`, вне рядов — `Y1, Y2…`.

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

Переменные окружения функций:

| Переменная | Функции | Назначение |
|---|---|---|
| `YDB_ENDPOINT`, `YDB_DATABASE` | все | подключение к базе |
| `YDB_METADATA_CREDENTIALS=1` | в облаке | токен сервисного аккаунта из метаданных |
| `YDB_ACCESS_TOKEN_CREDENTIALS` | локально | IAM-токен для запуска скриптов с машины |
| `OTP_SECRET` | book, confirm | HMAC-секрет для хэша OTP |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | book, reminder | отправка писем через Postbox (`SMTP_HOST=postbox.cloud.yandex.net`, 465, SSL) |
| `SITE_URL` | reminder | базовый адрес сайта для ссылки отмены, например `https://kakaulin.github.io/working-title`. Из него собирается `${SITE_URL}/cancel.html?tokens=…` — если сайт переедет, поменяйте значение, иначе письма будут вести на старый домен |
| `SITE_TIMEZONE` | reminder | часовой пояс для даты в письме, по умолчанию `Asia/Novosibirsk` |
| `ADMIN_PASSWORD`, `JWT_SECRET` | admin-auth, admin-api | вход в админку и подпись JWT |

## Расписание

- `cleanup` — таймер каждые 10 минут, отменяет просроченные холды точечными UPDATE по PK (выборка идёт по индексу `idx_bookings_status_expiry`).
- `reminder` — таймер каждые 30 минут: напоминание о спектакле за 23–24 часа со ссылкой на отмену и письмо
  «Как вам спектакль?» через 2 часа после начала (плюс запас до 24 часов, чтобы пережить сбой таймера).
  Повторная отправка исключена колонками `bookings.reminder_sent_at` и `bookings.feedback_sent_at`: они
  ставятся после успешной отправки, а при ошибке SMTP остаются пустыми, чтобы следующая попытка отправила письмо.
  Для старой базы новую колонку добавляет `scripts/migrate-feedback.js`. Флаги отправки и индекс для cleanup добавляет `scripts/migrate-audit.js` (`otp_sent_at`, `ticket_sent_at`, `idx_bookings_status_expiry`).

## GitHub Pages

Workflow `.github/workflows/deploy.yml` публикует содержимое `public/` при пуше в `main`.

Один раз включите Pages, иначе action упадёт с `Get Pages site failed`:

1. **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. Если workflow уже запускался и упал — **Actions → Deploy frontend to GitHub Pages → Re-run all jobs**
   (или сделайте любой пуш в `main`).

Сайт проекта будет на `https://<user>.github.io/<repo>/` — этот адрес должен совпадать с `SITE_URL` у функции `reminder`.
Адрес API для фронтенда задаётся только в `public/config.js`.
