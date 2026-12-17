const crypto = require('node:crypto');
const nodemailer = require('nodemailer');
const { TypedValues } = require('ydb-sdk');
const { getDriver } = require('../db');
const { renderTemplate, escapeHtml } = require('../mail');

const OTP_TTL_MINUTES = 10;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Алиасы обязательны: при JOIN YDB добавляет префикс алиаса к именам колонок.
const SELECT_BOOKING = `
  DECLARE $id AS Utf8;
  SELECT b.play_id AS play_id, b.status AS status, b.hold_expires_at AS hold_expires_at,
         b.email AS email, b.otp_sent_at AS otp_sent_at, p.title AS play_title
  FROM bookings AS b
  JOIN plays AS p ON b.play_id = p.id
  WHERE b.id = $id;
`;

const UPDATE_BOOKING = `
  DECLARE $id AS Utf8;
  DECLARE $hash AS Utf8;
  DECLARE $expires AS Timestamp;
  DECLARE $now AS Timestamp;
  DECLARE $first_name AS Utf8;
  DECLARE $last_name AS Utf8;
  DECLARE $email AS Utf8;

  UPDATE bookings
  SET otp_code_hash = $hash, otp_expires_at = $expires, otp_attempts = 0, otp_sent_at = $now,
      first_name = $first_name, last_name = $last_name, email = $email, updated_at = $now
  WHERE id = $id;
`;

const CLEAR_OTP_SENT = `
  DECLARE $id AS Utf8;
  UPDATE bookings SET otp_sent_at = NULL WHERE id = $id;
`;

// Не чаще одного кода в минуту на бронь: защита от дублей при ретраях и спама письмами.
const OTP_RESEND_COOLDOWN_MS = 55 * 1000;

let transport;

module.exports.handler = async (event, context) => {
  try {
    const input = parseInput(event);
    const driver = await getDriver();
    const code = crypto.randomInt(100000, 1000000).toString();
    const codeHash = otpHash(code);
    const now = new Date();
    const otpExpiresAt = new Date(now.getTime() + OTP_TTL_MINUTES * 60 * 1000);

    const outcome = await driver.queryClient.doTx({
      fn: (session) => prepareBookings(session, input, { codeHash, otpExpiresAt, now }),
    });

    if (outcome.error) {
      return respond(outcome.error.statusCode, { code: outcome.error.code, message: outcome.error.message });
    }

    // Письмо отправляем после успешной транзакции: код уже сохранён. При сбое SMTP
    // снимаем otp_sent_at, чтобы код можно было запросить сразу, не ожидая минуту.
    try {
      await getTransport().sendMail({
        from: process.env.SMTP_FROM,
        to: input.email,
        subject: 'Подтверждение брони',
        text: `Здравствуйте, ${input.first_name}! Ваш код подтверждения: ${code}. Код действует ${OTP_TTL_MINUTES} минут.`,
        html: renderTemplate('otp', {
          NAME: escapeHtml(input.first_name),
          PLAY_TITLE: escapeHtml(outcome.playTitle),
          CODE: escapeHtml(code),
        }),
      });
    } catch (error) {
      for (const bookingId of input.booking_ids) {
        await driver.queryClient.do({
          fn: async (session) => {
            const result = await session.execute({
              text: CLEAR_OTP_SENT,
              parameters: { $id: TypedValues.utf8(bookingId) },
            });
            await result.opFinished;
          },
        });
      }
      throw error;
    }

    return respond(200, { sent: true, otp_expires_at: otpExpiresAt.toISOString() });
  } catch (error) {
    if (error instanceof ApiError) {
      return respond(error.statusCode, { code: error.code, message: error.message });
    }
    console.error('book failed:', error);
    return respond(500, { code: 'INTERNAL_ERROR', message: 'Внутренняя ошибка сервиса' });
  }
};

async function prepareBookings(session, input, { codeHash, otpExpiresAt, now }) {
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
    if (!booking.holdExpiresAt || booking.holdExpiresAt.getTime() <= now.getTime()) {
      return failure(410, 'HOLD_EXPIRED', 'Время удержания истекло, выберите места заново');
    }
    if (booking.otpSentAt && now.getTime() - new Date(booking.otpSentAt).getTime() < OTP_RESEND_COOLDOWN_MS) {
      return failure(429, 'OTP_RATE_LIMITED', 'Код уже отправлен. Повторите попытку через минуту.');
    }

    bookings.push(booking);
  }

  const playIds = new Set(bookings.map((booking) => booking.playId));
  if (playIds.size > 1) {
    return failure(400, 'MIXED_PLAYS', 'Нельзя подтвердить брони разных спектаклей одним кодом');
  }

  for (const bookingId of input.booking_ids) {
    await (
      await session.execute({
        text: UPDATE_BOOKING,
        parameters: {
          $id: TypedValues.utf8(bookingId),
          $hash: TypedValues.utf8(codeHash),
          $expires: TypedValues.timestamp(otpExpiresAt),
          $now: TypedValues.timestamp(now),
          $first_name: TypedValues.utf8(input.first_name),
          $last_name: TypedValues.utf8(input.last_name),
          $email: TypedValues.utf8(input.email),
        },
      })
    ).opFinished;
  }

  return { ok: true, playTitle: bookings[0].playTitle };
}

function parseInput(event) {
  const body = parseBody(event);

  const bookingIds = Array.isArray(body.booking_ids) ? body.booking_ids : [];
  if (bookingIds.length === 0 || bookingIds.some((id) => typeof id !== 'string' || !id.trim())) {
    throw new ApiError(400, 'INVALID_INPUT', 'Поле booking_ids должно быть непустым массивом строк');
  }

  const input = {
    booking_ids: bookingIds,
    first_name: typeof body.first_name === 'string' ? body.first_name.trim() : '',
    last_name: typeof body.last_name === 'string' ? body.last_name.trim() : '',
    email: typeof body.email === 'string' ? body.email.trim().toLowerCase() : '',
  };

  if (!input.first_name || !input.last_name) {
    throw new ApiError(400, 'INVALID_INPUT', 'Поля first_name и last_name обязательны');
  }
  if (!EMAIL_PATTERN.test(input.email)) {
    throw new ApiError(400, 'INVALID_INPUT', 'Неверный email');
  }

  return input;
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

function getTransport() {
  if (!transport) {
    const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM } = process.env;
    if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS || !SMTP_FROM) {
      throw new Error('SMTP_HOST, SMTP_USER, SMTP_PASS и SMTP_FROM должны быть заданы');
    }
    transport = nodemailer.createTransport({
      host: SMTP_HOST,
      port: Number(SMTP_PORT || 465),
      secure: true,
      auth: { user: SMTP_USER, pass: SMTP_PASS },
    });
  }
  return transport;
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
