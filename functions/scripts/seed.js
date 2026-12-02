// Наполняет базу тестовыми данными, чтобы проверить фронтенд.
// Запуск: YDB_ACCESS_TOKEN_CREDENTIALS=... node scripts/seed.js
const { TypedValues } = require('ydb-sdk');
const { getDriver } = require('../db');

const HALL = {
  id: 'hall-1',
  name: 'Основной зал',
  background_image_url: '/images/halls/bg1.png',
  chair_size: 40,
};

// 10 мест: 2 ряда по 5, координаты в пределах 1500x1000.
const CHAIRS = Array.from({ length: 10 }, (_, index) => ({
  id: `chair-${index + 1}`,
  number: index + 1,
  x: 100 + (index % 5) * 120,
  y: 150 + Math.floor(index / 5) * 140,
}));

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
      `UPSERT INTO halls (id, name, background_image_url, chair_size, created_at, updated_at)
       VALUES ($id, $name, $background, $size, $now, $now);`,
      {
        $id: TypedValues.utf8(HALL.id),
        $name: TypedValues.utf8(HALL.name),
        $background: TypedValues.utf8(HALL.background_image_url),
        $size: TypedValues.int32(HALL.chair_size),
        $now: TypedValues.timestamp(now),
      }
    );
    console.log(`hall ${HALL.id}: ok`);

    for (const chair of CHAIRS) {
      await run(
        `UPSERT INTO chairs (id, hall_id, number, x, y, is_deleted, created_at, updated_at)
         VALUES ($id, $hall, $number, $x, $y, false, $now, $now);`,
        {
          $id: TypedValues.utf8(chair.id),
          $hall: TypedValues.utf8(HALL.id),
          $number: TypedValues.int32(chair.number),
          $x: TypedValues.int32(chair.x),
          $y: TypedValues.int32(chair.y),
          $now: TypedValues.timestamp(now),
        }
      );
    }
    console.log(`chairs: ${CHAIRS.length} ok`);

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
