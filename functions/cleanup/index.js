const { getDriver } = require('../db');

// Выполняется таймером или вручную. Обе операции — в одной транзакции, иначе счёт разойдётся с тем, что отменили.
const SELECT_EXPIRED_HOLDS = `
  SELECT id FROM bookings
  WHERE status = 'HELD' AND hold_expires_at < CurrentUtcTimestamp();
`;

const CANCEL_EXPIRED_HOLDS = `
  UPDATE bookings
  SET status = 'CANCELLED', updated_at = CurrentUtcTimestamp()
  WHERE status = 'HELD' AND hold_expires_at < CurrentUtcTimestamp();
`;

module.exports.handler = async (event, context) => {
  try {
    const driver = await getDriver();
    // doTx даёт сериализуемую транзакцию и повторяет её при конфликтах.
    const cancelled = await driver.queryClient.doTx({
      fn: async (session) => {
        const expired = await readRows(await session.execute({ text: SELECT_EXPIRED_HOLDS }));
        if (expired.length > 0) {
          await (await session.execute({ text: CANCEL_EXPIRED_HOLDS })).opFinished;
        }
        return expired.length;
      },
    });

    return respond(200, { cancelled_count: cancelled });
  } catch (error) {
    console.error('cleanup failed:', error);
    return respond(500, { code: 'INTERNAL_ERROR', message: 'Внутренняя ошибка сервиса' });
  }
};

async function readRows(result) {
  const rows = [];
  for await (const set of result.resultSets) {
    for await (const row of set.rows) {
      rows.push(row);
    }
  }
  await result.opFinished;
  return rows;
}

function respond(statusCode, payload) {
  return { statusCode, body: JSON.stringify(payload) };
}
