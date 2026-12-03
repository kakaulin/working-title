// Разовая миграция на сеточную модель: залы (grid_cols/grid_rows), стулья (grid_x/grid_y), таблица zones.
// Запуск: node scripts/migrate-grid.js
const { getDriver } = require('../db');

const STATEMENTS = [
  'ALTER TABLE halls ADD COLUMN grid_cols Int32 DEFAULT 30;',
  'ALTER TABLE halls ADD COLUMN grid_rows Int32 DEFAULT 20;',
  'ALTER TABLE chairs ADD COLUMN grid_x Int32;',
  'ALTER TABLE chairs ADD COLUMN grid_y Int32;',
  `CREATE TABLE IF NOT EXISTS zones (
     id Utf8 NOT NULL,
     hall_id Utf8,
     label Utf8,
     color Utf8,
     grid_x Int32,
     grid_y Int32,
     width Int32,
     height Int32,
     created_at Timestamp,
     updated_at Timestamp,
     PRIMARY KEY (id),
     INDEX idx_zones_hall_id GLOBAL ON (hall_id)
   );`,
];

// Старые пиксельные координаты лежали в диапазоне ~100..600 по x и ~150..300 по y.
// Переводим их в ячейки сетки 30x20: 100px ≈ 1 ячейка.
const CONVERT_CHAIRS = `
  UPDATE chairs
  SET grid_x = CAST(x / 100 AS Int32), grid_y = CAST(y / 100 AS Int32)
  WHERE grid_x IS NULL AND x IS NOT NULL;
`;

const DROP_OLD = [
  'ALTER TABLE halls DROP COLUMN background_image_url;',
  'ALTER TABLE halls DROP COLUMN chair_size;',
  'ALTER TABLE chairs DROP COLUMN x;',
  'ALTER TABLE chairs DROP COLUMN y;',
];

async function main() {
  const driver = await getDriver();
  const run = (text) =>
    driver.queryClient.do({
      fn: async (session) => {
        const result = await session.execute({ text });
        await result.opFinished;
      },
    });

  try {
    for (const sql of STATEMENTS) {
      try {
        await run(sql);
        console.log('ok:', sql.split('\n')[0]);
      } catch (error) {
        console.log('skip:', sql.split('\n')[0], '|', error.message.split('\n')[0]);
      }
    }

    await run(CONVERT_CHAIRS);
    console.log('ok: координаты стульев переведены в сетку');

    // Старые колонки удаляем только после деплоя нового кода: node scripts/migrate-grid.js --drop-old
    if (process.argv.includes('--drop-old')) {
      for (const sql of DROP_OLD) {
        try {
          await run(sql);
          console.log('dropped:', sql);
        } catch (error) {
          console.log('skip:', sql, '|', error.message.split('\n')[0]);
        }
      }
    } else {
      console.log('колонки x/y/background_image_url/chair_size оставлены (запустите с --drop-old после деплоя)');
    }

    const counts = await driver.queryClient.do({
      fn: async (session) => {
        const result = await session.execute({
          text: `SELECT
                   (SELECT COUNT(*) FROM halls) AS halls,
                   (SELECT COUNT(*) FROM chairs) AS chairs,
                   (SELECT COUNT(*) FROM zones) AS zones;`,
        });
        const rows = [];
        for await (const set of result.resultSets) for await (const row of set.rows) rows.push(row);
        await result.opFinished;
        return rows[0];
      },
    });
    console.log('итого:', JSON.stringify(counts));
  } finally {
    await driver.destroy();
  }
}

main().catch((error) => {
  console.error('migration failed:', error);
  process.exitCode = 1;
});
