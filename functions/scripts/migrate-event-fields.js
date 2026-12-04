// Миграция: тип/жанр спектакля и адрес зала.
const path = require('node:path');
const { TypedValues } = require('ydb-sdk');
const { getDriver } = require(path.join(__dirname, '..', 'db.js'));

const STATEMENTS = [
  'ALTER TABLE plays ADD COLUMN event_type Utf8;',
  'ALTER TABLE plays ADD COLUMN genre Utf8;',
  'ALTER TABLE halls ADD COLUMN address Utf8;',
];

(async () => {
  const driver = await getDriver();
  try {
    for (const text of STATEMENTS) {
      try {
        await driver.queryClient.do({
          fn: async (session) => {
            const result = await session.execute({ text });
            await result.opFinished;
          },
        });
        console.log('ok:', text);
      } catch (error) {
        // Повторный запуск: колонка уже существует.
        if (/already exists|Duplicate/i.test(String(error && error.message))) {
          console.log('skip:', text);
        } else {
          throw error;
        }
      }
    }

    // Значения по умолчанию для существующих записей.
    for (const text of [
      "UPDATE plays SET event_type = 'спектакль' WHERE event_type IS NULL;",
      "UPDATE plays SET genre = 'комедия' WHERE genre IS NULL;",
    ]) {
      await driver.queryClient.do({
        fn: async (session) => {
          const result = await session.execute({ text });
          await result.opFinished;
        },
      });
    }
    console.log('готово');
  } finally {
    await driver.destroy();
  }
})().catch((error) => {
  console.error('migration failed:', error);
  process.exitCode = 1;
});
