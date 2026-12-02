const { TypedValues } = require('ydb-sdk');
const { getDriver } = require('../db');

const SELECT_BY_TOKEN = `
  DECLARE $token AS Utf8;
  SELECT id, status FROM bookings WHERE cancel_token = $token LIMIT 1;
`;

const CANCEL_BOOKING = `
  DECLARE $id AS Utf8;
  DECLARE $now AS Timestamp;
  UPDATE bookings SET status = 'CANCELLED', updated_at = $now WHERE id = $id;
`;

module.exports.handler = async (event, context) => {
  try {
    const token = parseToken(event);
    const driver = await getDriver();
    const now = new Date();

    const outcome = await driver.queryClient.doTx({
      fn: async (session) => {
        const [booking] = await readRows(
          await session.execute({ text: SELECT_BY_TOKEN, parameters: { $token: TypedValues.utf8(token) } })
        );

        if (!booking) {
          return { error: { statusCode: 404, code: 'BOOKING_NOT_FOUND', message: 'Бронь не найдена' } };
        }
        if (booking.status === 'CANCELLED') {
          return { booking_id: booking.id, cancelled: true };
        }

        await (
          await session.execute({
            text: CANCEL_BOOKING,
            parameters: { $id: TypedValues.utf8(booking.id), $now: TypedValues.timestamp(now) },
          })
        ).opFinished;

        return { booking_id: booking.id, cancelled: true };
      },
    });

    if (outcome.error) {
      return respond(outcome.error.statusCode, { code: outcome.error.code, message: outcome.error.message });
    }

    return respond(200, outcome);
  } catch (error) {
    if (error.statusCode) {
      return respond(error.statusCode, { code: error.code, message: error.message });
    }
    console.error('cancel failed:', error);
    return respond(500, { code: 'INTERNAL_ERROR', message: 'Внутренняя ошибка сервиса' });
  }
};

function parseToken(event) {
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body || '', 'base64').toString('utf8')
    : event.body;

  let body;
  try {
    body = JSON.parse(raw || '{}');
  } catch (error) {
    throw httpError(400, 'INVALID_JSON', 'Тело запроса должно быть JSON');
  }

  const token = typeof body.token === 'string' ? body.token.trim() : '';
  if (!token) {
    throw httpError(400, 'INVALID_INPUT', 'Поле token обязательно');
  }
  return token;
}

function httpError(statusCode, code, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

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
