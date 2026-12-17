const { getDriver } = require('../db');

// Миграция аудита: флаги отправки OTP/билета и индекс для cleanup.
const STATEMENTS = [
  { name: 'bookings.otp_sent_at', sql: 'ALTER TABLE bookings ADD COLUMN otp_sent_at Timestamp;' },
  { name: 'bookings.ticket_sent_at', sql: 'ALTER TABLE bookings ADD COLUMN ticket_sent_at Timestamp;' },
  {
    name: 'bookings.idx_bookings_status_expiry',
    sql: 'ALTER TABLE bookings ADD INDEX idx_bookings_status_expiry GLOBAL ON (status, hold_expires_at);',
  },
];

async function main() {
  const driver = await getDriver();

  try {
    for (const { name, sql } of STATEMENTS) {
      try {
        await driver.queryClient.do({
          fn: async (session) => {
            const result = await session.execute({ text: sql });
            await result.opFinished;
          },
        });
        console.log(`ok: ${name}`);
      } catch (error) {
        const message = String(error && error.message ? error.message : error);
        if (/already exists/i.test(message)) {
          console.log(`skip: ${name}`);
        } else {
          console.log(`warn: ${name}: ${message.slice(0, 200)}`);
        }
      }
    }
  } finally {
    await driver.destroy();
  }
}

main().catch((error) => {
  console.error('migration failed:', error);
  process.exitCode = 1;
});
