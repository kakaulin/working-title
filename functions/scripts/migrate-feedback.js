// Миграция: отметка об отправке письма «Как вам спектакль?».
const path = require('node:path');
const { getDriver } = require(path.join(__dirname, '..', 'db.js'));

(async () => {
  const driver = await getDriver();
  try {
    await driver.queryClient.do({
      fn: async (session) => {
        const result = await session.execute({
          text: 'ALTER TABLE bookings ADD COLUMN feedback_sent_at Timestamp;',
        });
        await result.opFinished;
      },
    });
    console.log('ok: bookings.feedback_sent_at');
  } catch (error) {
    // Повторный запуск: колонка уже существует.
    if (/already exists|Duplicate/i.test(String(error && error.message))) {
      console.log('skip: bookings.feedback_sent_at');
    } else {
      throw error;
    }
  } finally {
    await driver.destroy();
  }
})().catch((error) => {
  console.error('migration failed:', error);
  process.exitCode = 1;
});
