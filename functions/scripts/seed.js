// Наполняет базу тестовыми данными, чтобы проверить фронтенд.
// Запуск: YDB_ACCESS_TOKEN_CREDENTIALS=... node scripts/seed.js
const { TypedValues } = require('ydb-sdk');
const { getDriver } = require('../db');

const HALL = {
  id: 'hall-1',
  name: 'Основной зал',
  grid_cols: 30,
  grid_rows: 20,
};

// 10 мест: 2 ряда по 5, индексы ячеек сетки и подписи вида «А1».
const CHAIRS = Array.from({ length: 10 }, (_, index) => ({
  id: `chair-${index + 1}`,
  number: index + 1,
  label: `${index < 5 ? 'А' : 'Б'}${(index % 5) + 1}`,
  grid_x: 10 + (index % 5),
  grid_y: 8 + Math.floor(index / 5) * 2,
}));

const ROWS = [
  { id: 'row-a', label: 'А', grid_x: 10, grid_y: 8, width: 5, height: 1 },
  { id: 'row-b', label: 'Б', grid_x: 10, grid_y: 10, width: 5, height: 1 },
];

const ZONES = [
  {
    id: 'zone-stage',
    label: 'Сцена',
    color: '#f5f5dc',
    grid_x: 8,
    grid_y: 2,
    width: 14,
    height: 4,
  },
  {
    id: 'zone-entrance',
    label: 'Вход',
    color: '#e4e4e7',
    grid_x: 1,
    grid_y: 16,
    width: 4,
    height: 2,
  },
];

const PLAY = {
  id: 'play-1',
  title: 'Тестовый спектакль',
  description: 'Описание',
  poster_url: '/images/plays/poster1.jpg',
  duration_minutes: 120,
};

async function main() {
  const driver = await getDriver();
  const now = new Date();
  const startTime = new Date(now.getTime() + 10 * 24 * 60 * 60 * 1000);

  const run = (text, parameters) =>
    driver.queryClient.do({
      fn: async (session) => {
        const result = await session.execute({ text, parameters });
        await result.opFinished;
      },
    });

  try {
    await run(
      `UPSERT INTO halls (id, name, grid_cols, grid_rows, created_at, updated_at)
       VALUES ($id, $name, $cols, $rows, $now, $now);`,
      {
        $id: TypedValues.utf8(HALL.id),
        $name: TypedValues.utf8(HALL.name),
        $cols: TypedValues.int32(HALL.grid_cols),
        $rows: TypedValues.int32(HALL.grid_rows),
        $now: TypedValues.timestamp(now),
      }
    );
    console.log(`hall ${HALL.id}: ok (${HALL.grid_cols}x${HALL.grid_rows})`);

    for (const chair of CHAIRS) {
      await run(
        `UPSERT INTO chairs (id, hall_id, number, label, grid_x, grid_y, is_deleted, created_at, updated_at)
         VALUES ($id, $hall, $number, $label, $grid_x, $grid_y, false, $now, $now);`,
        {
          $id: TypedValues.utf8(chair.id),
          $hall: TypedValues.utf8(HALL.id),
          $number: TypedValues.int32(chair.number),
          $label: TypedValues.utf8(chair.label),
          $grid_x: TypedValues.int32(chair.grid_x),
          $grid_y: TypedValues.int32(chair.grid_y),
          $now: TypedValues.timestamp(now),
        }
      );
    }
    console.log(`chairs: ${CHAIRS.length} ok`);

    for (const row of ROWS) {
      await run(
        `UPSERT INTO rows (id, hall_id, label, grid_x, grid_y, width, height, created_at, updated_at)
         VALUES ($id, $hall, $label, $grid_x, $grid_y, $width, $height, $now, $now);`,
        {
          $id: TypedValues.utf8(row.id),
          $hall: TypedValues.utf8(HALL.id),
          $label: TypedValues.utf8(row.label),
          $grid_x: TypedValues.int32(row.grid_x),
          $grid_y: TypedValues.int32(row.grid_y),
          $width: TypedValues.int32(row.width),
          $height: TypedValues.int32(row.height),
          $now: TypedValues.timestamp(now),
        }
      );
    }
    console.log(`rows: ${ROWS.length} ok`);

    for (const zone of ZONES) {
      await run(
        `UPSERT INTO zones (id, hall_id, label, color, grid_x, grid_y, width, height, created_at, updated_at)
         VALUES ($id, $hall, $label, $color, $grid_x, $grid_y, $width, $height, $now, $now);`,
        {
          $id: TypedValues.utf8(zone.id),
          $hall: TypedValues.utf8(HALL.id),
          $label: TypedValues.utf8(zone.label),
          $color: TypedValues.utf8(zone.color),
          $grid_x: TypedValues.int32(zone.grid_x),
          $grid_y: TypedValues.int32(zone.grid_y),
          $width: TypedValues.int32(zone.width),
          $height: TypedValues.int32(zone.height),
          $now: TypedValues.timestamp(now),
        }
      );
    }
    console.log(`zones: ${ZONES.length} ok`);

    await run(
      `UPSERT INTO plays (id, title, description, poster_url, start_time_utc, duration_minutes, hall_id, created_at, updated_at)
       VALUES ($id, $title, $description, $poster, $start, $duration, $hall, $now, $now);`,
      {
        $id: TypedValues.utf8(PLAY.id),
        $title: TypedValues.utf8(PLAY.title),
        $description: TypedValues.utf8(PLAY.description),
        $poster: TypedValues.utf8(PLAY.poster_url),
        $start: TypedValues.timestamp(startTime),
        $duration: TypedValues.int32(PLAY.duration_minutes),
        $hall: TypedValues.utf8(HALL.id),
        $now: TypedValues.timestamp(now),
      }
    );
    console.log(`play ${PLAY.id}: ok (${startTime.toISOString()})`);

    console.log('seed is ready');
  } finally {
    await driver.destroy();
  }
}

main().catch((error) => {
  console.error('seed failed:', error);
  process.exitCode = 1;
});
