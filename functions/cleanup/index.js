const { TypedValues } = require('ydb-sdk');
const { getDriver } = require('../db');

// Таймер раз в 10 минут. WHERE status + hold_expires_at покрыт индексом idx_bookings_status_expiry.
const SELECT_EXPIRED_HOLDS = `
  SELECT id FROM bookings
  WHERE status = 'HELD' AND hold_expires_at < CurrentUtcTimestamp();
`;

// Точечная отмена по PK вместо UPDATE с полным сканом таблицы.
const CANCEL_HOLD_BY_ID = `
  DECLARE $id AS Utf8;
  UPDATE bookings
  SET status = 'CANCELLED', updated_at = CurrentUtcTimestamp()
  WHERE id = $id AND status = 'HELD';
`;

module.exports.handler = async (event, context) => {
  try {
    const driver = await getDriver();
    // doTx даёт сериализуемую транзакцию и повторяет её при конфликтах.
    const cancelled = await driver.queryClient.doTx({
      fn: async (session) => {
        const expired = await readRows(await session.execute({ text: SELECT_EXPIRED_HOLDS }));
        for (const row of expired) {
          await (
            await session.execute({ text: CANCEL_HOLD_BY_ID, parameters: { $id: TypedValues.utf8(row.id) } })
          ).opFinished;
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
