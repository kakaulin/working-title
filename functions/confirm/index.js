const crypto = require('node:crypto');
const { TypedValues } = require('ydb-sdk');
const { getDriver } = require('../db');

const MAX_CONFIRMED_PER_PLAY = 3;
const MAX_OTP_ATTEMPTS = 3;
const EPOCH = new Date(0);

const SELECT_BOOKING = `
  DECLARE $id AS Utf8;
  SELECT play_id, status, email, otp_code_hash, otp_expires_at, otp_attempts FROM bookings WHERE id = $id;
`;

const REGISTER_ATTEMPT = `
  DECLARE $id AS Utf8;
  DECLARE $attempts AS Int32;
  UPDATE bookings SET otp_attempts = $attempts WHERE id = $id;
`;

const RESET_OTP = `
  DECLARE $id AS Utf8;
  DECLARE $attempts AS Int32;
  DECLARE $empty AS Utf8;
  DECLARE $epoch AS Timestamp;
  UPDATE bookings
  SET otp_attempts = $attempts, otp_code_hash = $empty, otp_expires_at = $epoch
  WHERE id = $id;
`;

const COUNT_CONFIRMED = `
  DECLARE $email AS Utf8;
  DECLARE $play_id AS Utf8;
  SELECT COUNT(*) AS cnt FROM bookings
  WHERE email = $email AND play_id = $play_id AND status = 'CONFIRMED';
`;

const CONFIRM_BOOKING = `
  DECLARE $id AS Utf8;
  DECLARE $now AS Timestamp;
  DECLARE $empty AS Utf8;
  DECLARE $epoch AS Timestamp;

  UPDATE bookings
  SET status = 'CONFIRMED', otp_code_hash = $empty, otp_expires_at = $epoch, updated_at = $now
  WHERE id = $id;
`;

module.exports.handler = async (event, context) => {
  try {
    const input = parseInput(event);
    const driver = await getDriver();
    const now = new Date();

    const outcome = await driver.queryClient.doTx({
      fn: (session) => confirmBookings(session, input, now),
    });

    if (outcome.error) {
      return respond(outcome.error.statusCode, { code: outcome.error.code, message: outcome.error.message });
    }

    return respond(200, { bookings: outcome.bookings });
  } catch (error) {
    if (error instanceof ApiError) {
      return respond(error.statusCode, { code: error.code, message: error.message });
    }
    console.error('confirm failed:', error);
    return respond(500, { code: 'INTERNAL_ERROR', message: 'Внутренняя ошибка сервиса' });
  }
};

async function confirmBookings(session, input, now) {
  const bookings = [];

  for (const bookingId of input.booking_ids) {
    const [booking] = await readRows(
      await session.execute({ text: SELECT_BOOKING, parameters: { $id: TypedValues.utf8(bookingId) } })
    );

    if (!booking) {
      return failure(404, 'BOOKING_NOT_FOUND', `Бронь ${bookingId} не найдена`);
    }
    if (booking.status !== 'HELD') {
      return failure(409, 'BOOKING_NOT_HELD', `Бронь ${bookingId} не удерживается`);
    }
    if (booking.email !== input.email) {
      return failure(400, 'EMAIL_MISMATCH', 'Email не совпадает с тем, на который отправлен код');
    }
    if (!booking.otpExpiresAt || booking.otpExpiresAt.getTime() <= now.getTime()) {
      return failure(410, 'OTP_EXPIRED', 'Срок действия кода истёк, запросите новый');
    }
    if (booking.otpCodeHash !== otpHash(input.otp_code)) {
      const attempts = Number(booking.otpAttempts || 0) + 1;

      // Третья неудачная попытка сжигает код: перебор 6 цифр больше не имеет смысла.
      if (attempts >= MAX_OTP_ATTEMPTS) {
        await (
          await session.execute({
            text: RESET_OTP,
            parameters: {
              $id: TypedValues.utf8(bookingId),
              $attempts: TypedValues.int32(attempts),
              $empty: TypedValues.utf8(''),
              $epoch: TypedValues.timestamp(EPOCH),
            },
          })
        ).opFinished;
        return failure(400, 'OTP_ATTEMPTS_EXCEEDED', 'Превышено количество попыток, запросите новый код');
      }

      await (
        await session.execute({
          text: REGISTER_ATTEMPT,
          parameters: { $id: TypedValues.utf8(bookingId), $attempts: TypedValues.int32(attempts) },
        })
      ).opFinished;
      return failure(
        400,
        'OTP_INVALID',
        `Неверный код подтверждения. Осталось попыток: ${MAX_OTP_ATTEMPTS - attempts}`
      );
    }

    bookings.push(booking);
  }

  const playId = bookings[0].playId;
  if (bookings.some((booking) => booking.playId !== playId)) {
    return failure(400, 'MIXED_PLAYS', 'Брони относятся к разным спектаклям');
  }

  const [counted] = await readRows(
    await session.execute({
      text: COUNT_CONFIRMED,
      parameters: {
        $email: TypedValues.utf8(input.email),
        $play_id: TypedValues.utf8(playId),
      },
    })
  );
  const alreadyConfirmed = Number((counted && counted.cnt) || 0);
  if (alreadyConfirmed + input.booking_ids.length > MAX_CONFIRMED_PER_PLAY) {
    return failure(
      400,
      'LIMIT_EXCEEDED',
      `На один спектакль можно подтвердить не больше ${MAX_CONFIRMED_PER_PLAY} мест`
    );
  }

  for (const bookingId of input.booking_ids) {
    await (
      await session.execute({
        text: CONFIRM_BOOKING,
        parameters: {
          $id: TypedValues.utf8(bookingId),
          $now: TypedValues.timestamp(now),
          $empty: TypedValues.utf8(''),
          $epoch: TypedValues.timestamp(EPOCH),
        },
      })
    ).opFinished;
  }

  // cancel_token уже лежит в брони — отдаём его клиенту для отмены.
  const confirmed = [];
  for (const bookingId of input.booking_ids) {
    const [row] = await readRows(
      await session.execute({
        text: 'DECLARE $id AS Utf8; SELECT cancel_token FROM bookings WHERE id = $id;',
        parameters: { $id: TypedValues.utf8(bookingId) },
      })
    );
    confirmed.push({ booking_id: bookingId, cancel_token: row ? row.cancelToken : null });
  }

  return { bookings: confirmed };
}

function parseInput(event) {
  const body = parseBody(event);

  const bookingIds = Array.isArray(body.booking_ids) ? body.booking_ids : [];
  if (bookingIds.length === 0 || bookingIds.some((id) => typeof id !== 'string' || !id.trim())) {
    throw new ApiError(400, 'INVALID_INPUT', 'Поле booking_ids должно быть непустым массивом строк');
  }

  const otpCode = typeof body.otp_code === 'string' ? body.otp_code.trim() : '';
  if (!/^\d{6}$/.test(otpCode)) {
    throw new ApiError(400, 'INVALID_INPUT', 'Код должен состоять из 6 цифр');
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!email) {
    throw new ApiError(400, 'INVALID_INPUT', 'Поле email обязательно');
  }

  return { booking_ids: bookingIds, email, otp_code: otpCode };
}

class ApiError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function otpHash(code) {
  const secret = process.env.OTP_SECRET;
  if (!secret) {
    throw new Error('OTP_SECRET должен быть задан в переменных окружения');
  }
  return crypto.createHmac('sha256', secret).update(code).digest('hex');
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

function parseBody(event) {
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body || '', 'base64').toString('utf8')
    : event.body;

  try {
    return JSON.parse(raw || '{}');
  } catch (error) {
    throw new ApiError(400, 'INVALID_JSON', 'Тело запроса должно быть JSON');
  }
}

function respond(statusCode, payload) {
  return { statusCode, body: JSON.stringify(payload) };
}
