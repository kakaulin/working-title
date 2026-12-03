const crypto = require('node:crypto');
const nodemailer = require('nodemailer');
const { TypedValues } = require('ydb-sdk');
const { getDriver } = require('../db');
const { renderTemplate, escapeHtml } = require('../mail');

const MAX_CONFIRMED_PER_PLAY = 3;
const MAX_OTP_ATTEMPTS = 3;
const EPOCH = new Date(0);
const SITE_TIMEZONE = process.env.SITE_TIMEZONE || 'Asia/Novosibirsk';
const SITE_URL = (process.env.SITE_URL || 'https://kakaulin.github.io/working-title').replace(/\/+$/, '');
const SEAT_CELL_PX = 16;

const SELECT_BOOKING = `
  DECLARE $id AS Utf8;
  SELECT play_id, status, email, otp_code_hash, otp_expires_at, otp_attempts FROM bookings WHERE id = $id;
`;

const SELECT_TICKET_PLAY = `
  DECLARE $id AS Utf8;
  SELECT p.id AS play_id, p.title AS title, p.start_time_utc AS start_time, p.hall_id AS hall_id,
         b.first_name AS first_name
  FROM bookings AS b
  JOIN plays AS p ON b.play_id = p.id
  WHERE b.id = $id;
`;

const SELECT_HALL = `
  DECLARE $hall_id AS Utf8;
  SELECT id, name, grid_cols, grid_rows FROM halls WHERE id = $hall_id;
`;

const SELECT_ZONES = `
  DECLARE $hall_id AS Utf8;
  SELECT id, label, color, grid_x, grid_y, width, height FROM zones WHERE hall_id = $hall_id;
`;

const SELECT_HALL_CHAIRS = `
  DECLARE $hall_id AS Utf8;
  SELECT id, number, label, grid_x, grid_y FROM chairs
  WHERE hall_id = $hall_id AND is_deleted = false;
`;

const SELECT_PLAY_BOOKINGS = `
  DECLARE $play_id AS Utf8;
  SELECT chair_id, status FROM bookings
  WHERE play_id = $play_id AND status IN ('HELD', 'CONFIRMED');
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

    // Билет со схемой зала отправляем после успешного подтверждения; сбой почты не отменяет бронь.
    try {
      await sendTicketEmail(driver, input, outcome.bookings);
    } catch (error) {
      console.error('ticket email failed:', error);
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

/* ---------------- билет со схемой зала ---------------- */

async function sendTicketEmail(driver, input, confirmedBookings = []) {
  const cancelToken = confirmedBookings.find((booking) => booking.cancel_token)?.cancel_token || '';
  const cancelLink = cancelToken
    ? `${SITE_URL}/cancel.html?token=${encodeURIComponent(cancelToken)}`
    : `${SITE_URL}/index.html`;
  const data = await driver.queryClient.do({
    fn: async (session) => {
      const [play] = await readRows(
        await session.execute({
          text: SELECT_TICKET_PLAY,
          parameters: { $id: TypedValues.utf8(input.booking_ids[0]) },
        })
      );
      if (!play || !play.hallId) {
        return null;
      }

      const [hall] = await readRows(
        await session.execute({ text: SELECT_HALL, parameters: { $hall_id: TypedValues.utf8(play.hallId) } })
      );
      const zones = await readRows(
        await session.execute({ text: SELECT_ZONES, parameters: { $hall_id: TypedValues.utf8(play.hallId) } })
      );
      const chairs = await readRows(
        await session.execute({ text: SELECT_HALL_CHAIRS, parameters: { $hall_id: TypedValues.utf8(play.hallId) } })
      );

      const bookedChairIds = new Set();
      for (const bookingId of input.booking_ids) {
        const [row] = await readRows(
          await session.execute({
            text: 'DECLARE $id AS Utf8; SELECT chair_id FROM bookings WHERE id = $id;',
            parameters: { $id: TypedValues.utf8(bookingId) },
          })
        );
        if (row && row.chairId) {
          bookedChairIds.add(row.chairId);
        }
      }

      return { play, hall, zones, chairs, bookedChairIds };
    },
  });

  if (!data || !data.hall) {
    console.warn('ticket email skipped: no hall for play');
    return;
  }

  const seatsTable = buildSeatsTable(data.hall, data.zones, data.chairs, data.bookedChairIds);
  const start = new Date(data.play.startTime);

  await getTransport().sendMail({
    from: process.env.SMTP_FROM,
    to: input.email,
    subject: 'Ваш билет',
    text:
      `Здравствуйте! Ваш билет на спектакль «${data.play.title}»: ` +
      `${formatDate(start)}, ${formatTime(start)}. Места указаны на схеме в письме.`,
    html: renderTemplate('ticket', {
      NAME: escapeHtml(data.play.firstName || 'гость'),
      PLAY_TITLE: escapeHtml(data.play.title),
      DATE: escapeHtml(formatDate(start)),
      TIME: escapeHtml(formatTime(start)),
      SEATS_TABLE: seatsTable,
      CANCEL_LINK: escapeHtml(cancelLink),
    }),
  });
}

// SVG почтовики (Gmail) вырезают, поэтому схема — обычная HTML-таблица.
function buildSeatsTable(hall, zones, chairs, bookedChairIds) {
  const cols = Number(hall.gridCols) || 0;
  const rows = Number(hall.gridRows) || 0;
  if (cols <= 0 || rows <= 0) {
    return '';
  }

  const chairByCell = new Map();
  for (const chair of chairs) {
    chairByCell.set(`${Number(chair.gridX)},${Number(chair.gridY)}`, chair);
  }

  const zoneAt = (x, y) =>
    zones.find(
      (zone) =>
        x >= Number(zone.gridX) &&
        x < Number(zone.gridX) + Number(zone.width) &&
        y >= Number(zone.gridY) &&
        y < Number(zone.gridY) + Number(zone.height)
    );

  const cell = (content, background, color) =>
    `<td width="${SEAT_CELL_PX}" height="${SEAT_CELL_PX}" align="center" valign="middle" ` +
    `style="width:${SEAT_CELL_PX}px;height:${SEAT_CELL_PX}px;padding:0;border:1px solid #ffffff;` +
    `background:${background};color:${color};font-family:Arial,Helvetica,sans-serif;font-size:8px;line-height:1;">` +
    `${content}</td>`;

  const parts = [
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" ' +
      'style="border-collapse:collapse;margin:0 auto;">',
  ];

  for (let y = 0; y < rows; y += 1) {
    parts.push('<tr>');
    for (let x = 0; x < cols; x += 1) {
      const chair = chairByCell.get(`${x},${y}`);

      if (chair) {
        const isBooked = bookedChairIds.has(chair.id);
        const label = escapeHtml(chair.label || String(chair.number));
        parts.push(cell(label, isBooked ? '#f0b100' : '#3f3f46', isBooked ? '#733e0a' : '#e4e4e7'));
        continue;
      }

      const zone = zoneAt(x, y);
      if (zone) {
        const isTopLeft = x === Number(zone.gridX) && y === Number(zone.gridY);
        const color = /^#[0-9a-fA-F]{6}$/.test(zone.color || '') ? zone.color : '#e4e4e7';
        parts.push(cell(isTopLeft ? escapeHtml(zone.label) : '', color, '#52525b'));
        continue;
      }

      parts.push(cell('', '#ffffff', '#ffffff'));
    }
    parts.push('</tr>');
  }

  parts.push('</table>');
  return parts.join('');
}

function formatDate(value) {
  return new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeZone: SITE_TIMEZONE }).format(value);
}

function formatTime(value) {
  return new Intl.DateTimeFormat('ru-RU', { timeStyle: 'short', timeZone: SITE_TIMEZONE }).format(value);
}

let transport;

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

// Экспорт для локальной проверки рендера схемы в тестах.
module.exports.buildSeatsTable = buildSeatsTable;
