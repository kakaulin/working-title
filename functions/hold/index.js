const { StatusCode, YdbError, TypedValues } = require('ydb-sdk');
const { v4: uuidv4 } = require('uuid');
const { getDriver } = require('../db');

const HOLD_MINUTES = 10;
const BOOKING_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_SEATS_PER_SESSION = 3;

const SELECT_PLAY = `
  DECLARE $play_id AS Utf8;
  SELECT hall_id, start_time_utc FROM plays WHERE id = $play_id;
`;

const SELECT_CHAIR = `
  DECLARE $chair_id AS Utf8;
  SELECT hall_id, is_deleted FROM chairs WHERE id = $chair_id;
`;

const COUNT_SESSION_BOOKINGS = `
  DECLARE $play_id AS Utf8;
  DECLARE $session_id AS Utf8;
  SELECT COUNT(*) AS cnt
  FROM bookings
  WHERE play_id = $play_id AND session_id = $session_id AND status IN ('HELD', 'CONFIRMED');
`;

const COUNT_EMAIL_BOOKINGS = `
  DECLARE $play_id AS Utf8;
  DECLARE $email AS Utf8;
  SELECT COUNT(*) AS cnt
  FROM bookings
  WHERE play_id = $play_id AND email = $email AND status IN ('HELD', 'CONFIRMED');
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
  DECLARE $email AS Utf8;
  DECLARE $cancel_token AS Utf8;
  DECLARE $hold_expires_at AS Timestamp;
  DECLARE $now AS Timestamp;

  UPSERT INTO bookings (id, play_id, chair_id, session_id, email, status, hold_expires_at, cancel_token, created_at, updated_at)
  VALUES ($id, $play_id, $chair_id, $session_id, $email, 'HELD', $hold_expires_at, $cancel_token, $now, $now);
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

    // doTx даёт сериализуемую транзакцию и повторяет её при конфликтах.
    // Бизнес-ошибки возвращаются значением, чтобы не бросать исключение внутри открытой транзакции.
    const outcome = await driver.queryClient.doTx({ fn: (session) => createHold(session, input) });

    if (outcome.error) {
      return respond(outcome.error.statusCode, {
        code: outcome.error.code,
        message: outcome.error.message,
      });
    }
    return respond(200, outcome.booking);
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

  const [play] = await readRows(
    await session.execute({ text: SELECT_PLAY, parameters: { $play_id: TypedValues.utf8(input.play_id) } })
  );
  if (!play) {
    return failure(404, 'PLAY_NOT_FOUND', 'Спектакль не найден');
  }

  const startTime = play.startTimeUtc ? new Date(play.startTimeUtc) : null;
  if (!startTime || Number.isNaN(startTime.getTime())) {
    return failure(400, 'PLAY_NOT_SCHEDULED', 'У спектакля не назначено время начала');
  }
  if (now >= startTime) {
    return failure(400, 'PLAY_STARTED', 'Спектакль уже начался');
  }
  if (startTime.getTime() - now.getTime() > BOOKING_WINDOW_MS) {
    return failure(400, 'BOOKING_NOT_OPEN', 'Бронирование откроется за 14 дней до спектакля');
  }

  const [chair] = await readRows(
    await session.execute({ text: SELECT_CHAIR, parameters: { $chair_id: TypedValues.utf8(input.chair_id) } })
  );
  if (!chair) {
    return failure(404, 'CHAIR_NOT_FOUND', 'Место не найдено');
  }
  if (chair.isDeleted) {
    return failure(400, 'CHAIR_UNAVAILABLE', 'Место больше не доступно');
  }
  if (play.hallId !== chair.hallId) {
    return failure(400, 'WRONG_HALL', 'Этот стул принадлежит другому залу');
  }

  const [counted] = await readRows(
    await session.execute({
      text: COUNT_SESSION_BOOKINGS,
      parameters: {
        $play_id: TypedValues.utf8(input.play_id),
        $session_id: TypedValues.utf8(input.session_id),
      },
    })
  );
  const seatsTaken = Number((counted && counted.cnt) || 0);
  if (seatsTaken >= MAX_SEATS_PER_SESSION) {
    return failure(
      400,
      'SEAT_LIMIT_REACHED',
      `На одну сессию можно забронировать не больше ${MAX_SEATS_PER_SESSION} мест`
    );
  }

  // Лимит по email проверяем ещё до создания холда: иначе пользователь узнает о нём только на OTP.
  if (input.email) {
    const [byEmail] = await readRows(
      await session.execute({
        text: COUNT_EMAIL_BOOKINGS,
        parameters: {
          $play_id: TypedValues.utf8(input.play_id),
          $email: TypedValues.utf8(input.email),
        },
      })
    );
    const emailTaken = Number((byEmail && byEmail.cnt) || 0);
    if (emailTaken >= MAX_SEATS_PER_SESSION) {
      return failure(
        400,
        'LIMIT_EXCEEDED',
        `Вы уже забронировали максимум мест (${MAX_SEATS_PER_SESSION}) на этот спектакль`
      );
    }
  }

  const [taken] = await readRows(
    await session.execute({
      text: SELECT_TAKEN_CHAIR,
      parameters: {
        $play_id: TypedValues.utf8(input.play_id),
        $chair_id: TypedValues.utf8(input.chair_id),
      },
    })
  );
  if (taken) {
    return failure(409, 'SEAT_TAKEN', 'Место уже забронировано');
  }

  const bookingId = uuidv4();
  await (
    await session.execute({
      text: INSERT_HOLD,
      parameters: {
        $id: TypedValues.utf8(bookingId),
        $play_id: TypedValues.utf8(input.play_id),
        $chair_id: TypedValues.utf8(input.chair_id),
        $session_id: TypedValues.utf8(input.session_id),
        $email: TypedValues.utf8(input.email || ''),
        $cancel_token: TypedValues.utf8(uuidv4()),
        $hold_expires_at: TypedValues.timestamp(holdExpiresAt),
        $now: TypedValues.timestamp(now),
      },
    })
  ).opFinished;

  return { booking: { booking_id: bookingId, hold_expires_at: holdExpiresAt.toISOString() } };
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

function failure(statusCode, code, message) {
  return { error: { statusCode, code, message } };
}

// ydb-sdk помечает класс ошибки статусом; у экземпляра собственного status нет.
function isTransactionConflict(error) {
  return error instanceof YdbError && error.constructor.status === StatusCode.ABORTED;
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
    email: typeof body.email === 'string' ? body.email.trim().toLowerCase() : '',
  };

  for (const field of ['play_id', 'chair_id', 'session_id']) {
    const value = input[field];
    if (typeof value !== 'string' || !value.trim()) {
      throw new ApiError(400, 'INVALID_INPUT', `Поле ${field} обязательно`);
    }
  }

  return input;
}

function respond(statusCode, payload) {
  return { statusCode, body: JSON.stringify(payload) };
}
