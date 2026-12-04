const nodemailer = require('nodemailer');
const { TypedValues } = require('ydb-sdk');
const { getDriver } = require('../db');
const { renderTemplate, escapeHtml } = require('../mail');

const SELECT_BY_TOKEN = `
  DECLARE $token AS Utf8;
  SELECT b.id AS id, b.status AS status, b.email AS email, b.first_name AS first_name,
         p.title AS title
  FROM bookings AS b
  JOIN plays AS p ON b.play_id = p.id
  WHERE b.cancel_token = $token
  LIMIT 1;
`;

const CANCEL_BOOKING = `
  DECLARE $id AS Utf8;
  DECLARE $now AS Timestamp;
  UPDATE bookings SET status = 'CANCELLED', updated_at = $now WHERE id = $id;
`;

module.exports.handler = async (event, context) => {
  try {
    const tokens = parseTokens(event);
    const driver = await getDriver();
    const now = new Date();

    const outcome = await driver.queryClient.doTx({
      fn: async (session) => {
        let count = 0;
        let notify = null;
        let found = false;

        for (const token of tokens) {
          const [booking] = await readRows(
            await session.execute({ text: SELECT_BY_TOKEN, parameters: { $token: TypedValues.utf8(token) } })
          );
          if (!booking) {
            continue;
          }
          found = true;
          if (booking.status === 'CANCELLED') {
            continue;
          }

          await (
            await session.execute({
              text: CANCEL_BOOKING,
              parameters: { $id: TypedValues.utf8(booking.id), $now: TypedValues.timestamp(now) },
            })
          ).opFinished;

          count += 1;
          // Одно письмо на всю отмену, а не по одному на каждое место.
          if (!notify) {
            notify = {
              email: booking.email || '',
              first_name: booking.firstName || '',
              title: booking.title || '',
            };
          }
        }

        if (!found) {
          return { error: { statusCode: 404, code: 'BOOKING_NOT_FOUND', message: 'Бронь не найдена' } };
        }
        return { count, notify };
      },
    });

    if (outcome.error) {
      return respond(outcome.error.statusCode, { code: outcome.error.code, message: outcome.error.message });
    }

    // Письмо шлём только при реальной отмене и только если есть email (админ-брони без почты).
    if (outcome.count > 0 && outcome.notify && outcome.notify.email) {
      try {
        await getTransport().sendMail({
          from: process.env.SMTP_FROM,
          to: outcome.notify.email,
          subject: 'Бронь отменена',
          text: `Здравствуйте, ${outcome.notify.first_name || ''}! Ваша бронь на спектакль «${outcome.notify.title}» отменена.`,
          html: renderTemplate('cancelled', {
            NAME: escapeHtml(outcome.notify.first_name || 'гость'),
            PLAY_TITLE: escapeHtml(outcome.notify.title),
          }),
        });
      } catch (error) {
        console.error('cancelled email failed:', error);
      }
    }

    return respond(200, { cancelled: outcome.count > 0, count: outcome.count, notified: Boolean(outcome.count > 0 && outcome.notify && outcome.notify.email) });
  } catch (error) {
    if (error.statusCode) {
      return respond(error.statusCode, { code: error.code, message: error.message });
    }
    console.error('cancel failed:', error);
    return respond(500, { code: 'INTERNAL_ERROR', message: 'Внутренняя ошибка сервиса' });
  }
};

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

function parseTokens(event) {
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body || '', 'base64').toString('utf8')
    : event.body;

  let body;
  try {
    body = JSON.parse(raw || '{}');
  } catch (error) {
    throw httpError(400, 'INVALID_JSON', 'Тело запроса должно быть JSON');
  }

  const list = Array.isArray(body.tokens) ? body.tokens : [];
  if (typeof body.token === 'string') {
    list.push(body.token);
  }

  const tokens = [...new Set(list.map((token) => (typeof token === 'string' ? token.trim() : '')).filter(Boolean))];
  if (tokens.length === 0) {
    throw httpError(400, 'INVALID_INPUT', 'Поле token обязательно');
  }
  return tokens;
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
