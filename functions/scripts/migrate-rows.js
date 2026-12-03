// Разовая миграция для «рядов»: таблица rows + колонка chairs.label с заполнением старых стульев.
// Запуск: node scripts/migrate-rows.js
const { TypedValues } = require('ydb-sdk');
const { getDriver } = require('../db');

const CREATE_ROWS = `
  CREATE TABLE IF NOT EXISTS rows (
    id Utf8 NOT NULL,
    hall_id Utf8,
    label Utf8,
    grid_x Int32,
    grid_y Int32,
    width Int32,
    height Int32,
    created_at Timestamp,
    updated_at Timestamp,
    PRIMARY KEY (id),
    INDEX idx_rows_hall_id GLOBAL ON (hall_id)
  );
`;

const ALTER_CHAIRS = 'ALTER TABLE chairs ADD COLUMN label Utf8;';

const LIST_CHAIRS = `
  SELECT id, hall_id, number, label FROM chairs WHERE is_deleted = false ORDER BY hall_id, number;
`;

const SET_LABEL = `
  DECLARE $id AS Utf8;
  DECLARE $label AS Utf8;
  UPDATE chairs SET label = $label WHERE id = $id;
`;

async function main() {
  const driver = await getDriver();
  const run = (text, parameters) =>
    driver.queryClient.do({
      fn: async (session) => {
        const result = await session.execute({ text, parameters });
        await result.opFinished;
      },
    });
  const read = (text) =>
    driver.queryClient.do({
      fn: async (session) => {
        const result = await session.execute({ text });
        const rows = [];
        for await (const set of result.resultSets) for await (const row of set.rows) rows.push(row);
        await result.opFinished;
        return rows;
      },
    });

  try {
    for (const sql of [CREATE_ROWS, ALTER_CHAIRS]) {
      try {
        await run(sql);
        console.log('ok:', sql.split('\n')[0].trim());
      } catch (error) {
        console.log('skip:', sql.split('\n')[0].trim(), '|', error.message.split('\n')[0]);
      }
    }

    // Старым стульям без label даём «Y1..Yn» в пределах зала, в порядке number.
    const chairs = await read(LIST_CHAIRS);
    const counters = new Map();
    let updated = 0;

    for (const chair of chairs) {
      if (chair.label) {
        continue;
      }
      const hall = chair.hallId;
      const next = (counters.get(hall) || 0) + 1;
      counters.set(hall, next);
      await run(SET_LABEL, { $id: TypedValues.utf8(chair.id), $label: TypedValues.utf8(`Y${next}`) });
      updated += 1;
    }

    console.log(`label проставлен у ${updated} стулов`);
  } finally {
    await driver.destroy();
  }
}

main().catch((error) => {
  console.error('migration failed:', error);
  process.exitCode = 1;
});
