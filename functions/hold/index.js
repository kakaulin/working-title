const { TypedValues, StatusCode, YdbError } = require('ydb-sdk');
const { v4: uuidv4 } = require('uuid');
const { getDriver } = require('../db');

const HOLD_MINUTES = 10;
const BOOKING_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_SEATS_PER_SESSION = 3;
const MAX_ATTEMPTS = 3;

const SELECT_PLAY = `
  DECLARE $play_id AS Utf8;
  SELECT start_time_utc FROM plays WHERE id = $play_id;
`;

const SELECT_CHAIR = `
  DECLARE $chair_id AS Utf8;
  SELECT is_deleted FROM chairs WHERE id = $chair_id;
`;

const COUNT_SESSION_BOOKINGS = `
  DECLARE $play_id AS Utf8;
  DECLARE $session_id AS Utf8;
  SELECT COUNT(*) AS cnt
  FROM bookings
  WHERE play_id = $play_id AND session_id = $session_id AND status IN ('HELD', 'CONFIRMED');
`;

const SELECT_TAKEN_CHAIR = `
  DECLARE $play_id AS Utf8;
  DECLARE $chair_id AS Utf8;
  SELECT id
  FROM bookings
  WHERE play_id = $play_id AND chair_id = $chair_id AND status IN ('HELD', 'CONFIRMED')
  LIMIT 1;
`;

const INSERT_HOLD = `
  DECLARE $id AS Utf8;
  DECLARE $play_id AS Utf8;
  DECLARE $chair_id AS Utf8;
  DECLARE $session_id AS Utf8;
  DECLARE $cancel_token AS Utf8;
  DECLARE $hold_expires_at AS Timestamp;
  DECLARE $now AS Timestamp;

  UPSERT INTO bookings (id, play_id, chair_id, session_id, status, hold_expires_at, cancel_token, created_at, updated_at)
  VALUES ($id, $play_id, $chair_id, $session_id, 'HELD', $hold_expires_at, $cancel_token, $now, $now);
`;

class ApiError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

module.exports.handler = async (event, context) => {
  try {
    const input = parseInput(event);
    const driver = await getDriver();
    const booking = await runInTransaction(driver, (session) => createHold(session, input));

    return respond(200, booking);
  } catch (error) {
    if (error instanceof ApiError) {
      return respond(error.statusCode, { code: error.code, message: error.message });
    }
    if (isTransactionConflict(error)) {
      return respond(409, {
        code: 'TX_CONFLICT',
        message: 'Столкновение одновременных броней, повторите запрос',
      });
    }
    console.error('hold failed:', error);
    return respond(500, { code: 'INTERNAL_ERROR', message: 'Внутренняя ошибка сервиса' });
  }
};

// Все проверки и запись идут в одной сериализуемой транзакции, иначе два запроса
// на одно место успеют пройти проверку до записи.
async function createHold(session, input) {
  const now = new Date();
  const holdExpiresAt = new Date(now.getTime() + HOLD_MINUTES * 60 * 1000);

  const tx = await session.beginTransaction({ serializableReadWrite: {} });
  const query = (sql, params) => session.executeQuery(sql, params, { txId: tx.id, commitTx: false });

  try {
    const play = firstRow(await query(SELECT_PLAY, { $play_id: TypedValues.utf8(input.play_id) }));
    if (!play) {
      throw new ApiError(404, 'PLAY_NOT_FOUND', 'Спектакль не найден');
    }

    const startTime = play.start_time_utc ? new Date(play.start_time_utc) : null;
    if (!startTime || Number.isNaN(startTime.getTime())) {
      throw new ApiError(400, 'PLAY_NOT_SCHEDULED', 'У спектакля не назначено время начала');
    }
    if (now >= startTime) {
      throw new ApiError(400, 'PLAY_STARTED', 'Спектакль уже начался');
    }
    if (startTime.getTime() - now.getTime() > BOOKING_WINDOW_MS) {
      throw new ApiError(400, 'BOOKING_NOT_OPEN', 'Бронирование откроется за 14 дней до спектакля');
    }

    const chair = firstRow(await query(SELECT_CHAIR, { $chair_id: TypedValues.utf8(input.chair_id) }));
    if (!chair) {
      throw new ApiError(404, 'CHAIR_NOT_FOUND', 'Место не найдено');
    }
    if (chair.is_deleted) {
      throw new ApiError(400, 'CHAIR_UNAVAILABLE', 'Место больше не доступно');
    }

    const counted = firstRow(
      await query(COUNT_SESSION_BOOKINGS, {
        $play_id: TypedValues.utf8(input.play_id),
        $session_id: TypedValues.utf8(input.session_id),
      })
    );
    const seatsTaken = Number((counted && counted.cnt) || 0);
    if (seatsTaken >= MAX_SEATS_PER_SESSION) {
      throw new ApiError(
        400,
        'SEAT_LIMIT_REACHED',
        `На одну сессию можно забронировать не больше ${MAX_SEATS_PER_SESSION} мест`
      );
    }

    const taken = firstRow(
      await query(SELECT_TAKEN_CHAIR, {
        $play_id: TypedValues.utf8(input.play_id),
        $chair_id: TypedValues.utf8(input.chair_id),
      })
    );
    if (taken) {
      throw new ApiError(409, 'SEAT_TAKEN', 'Место уже забронировано');
    }

    const bookingId = uuidv4();
    await query(INSERT_HOLD, {
      $id: TypedValues.utf8(bookingId),
      $play_id: TypedValues.utf8(input.play_id),
      $chair_id: TypedValues.utf8(input.chair_id),
      $session_id: TypedValues.utf8(input.session_id),
      $cancel_token: TypedValues.utf8(uuidv4()),
      $hold_expires_at: TypedValues.timestamp(holdExpiresAt),
      $now: TypedValues.timestamp(now),
    });

    await session.commitTransaction(tx);

    return { booking_id: bookingId, hold_expires_at: holdExpiresAt.toISOString() };
  } catch (error) {
    // Транзакция могла быть уже прервана сервером: откат не должен скрыть исходную ошибку.
    await session.rollbackTransaction(tx).catch(() => {});
    throw error;
  }
}

async function runInTransaction(driver, callback) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await driver.tableClient.withSession(callback);
    } catch (error) {
      if (attempt >= MAX_ATTEMPTS || !isTransactionConflict(error)) {
        throw error;
      }
    }
  }
}

// ydb-sdk помечает класс ошибки статусом; у экземпляра собственного status нет.
function isTransactionConflict(error) {
  return error instanceof YdbError && error.constructor.status === StatusCode.ABORTED;
}

function firstRow(result) {
  const [set] = result.resultSets || [];
  return (set && set.rows && set.rows[0]) || null;
}

function parseInput(event) {
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body || '', 'base64').toString('utf8')
    : event.body;

  let body;
  try {
    body = JSON.parse(raw || '{}');
  } catch (error) {
    throw new ApiError(400, 'INVALID_JSON', 'Тело запроса должно быть JSON');
  }

  const input = {
    play_id: body.play_id,
    chair_id: body.chair_id,
    session_id: body.session_id,
  };

  for (const [field, value] of Object.entries(input)) {
    if (typeof value !== 'string' || !value.trim()) {
      throw new ApiError(400, 'INVALID_INPUT', `Поле ${field} обязательно`);
    }
  }

  return input;
}

function respond(statusCode, payload) {
  return { statusCode, body: JSON.stringify(payload) };
}
