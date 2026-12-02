const nodemailer = require('nodemailer');
const { TypedValues } = require('ydb-sdk');
const { getDriver } = require('../db');

const WINDOW_START_HOURS = 23;
const WINDOW_END_HOURS = 24;

// Напоминание уходит за сутки: окно [now+23ч, now+24ч) при запуске раз в час ловит каждую бронь один раз.
// reminder_sent_at защищает от повторной отправки при ретраях триггера.
const SELECT_REMINDERS = `
  DECLARE $from AS Timestamp;
  DECLARE $to AS Timestamp;

  SELECT b.id AS booking_id,
         b.email AS email,
         b.cancel_token AS cancel_token,
         p.title AS title,
         p.start_time_utc AS start_time,
         c.number AS chair_number
  FROM bookings AS b
  JOIN plays AS p ON b.play_id = p.id
  LEFT JOIN chairs AS c ON b.chair_id = c.id
  WHERE b.status = 'CONFIRMED'
    AND b.reminder_sent_at IS NULL
    AND p.start_time_utc >= $from
    AND p.start_time_utc < $to;
`;

const MARK_SENT = `
  DECLARE $id AS Utf8;
  UPDATE bookings SET reminder_sent_at = CurrentUtcTimestamp() WHERE id = $id;
`;

let transport;

module.exports.handler = async (event, context) => {
  try {
    const driver = await getDriver();
    const now = new Date();
    const from = new Date(now.getTime() + WINDOW_START_HOURS * 60 * 60 * 1000);
    const to = new Date(now.getTime() + WINDOW_END_HOURS * 60 * 60 * 1000);

    const reminders = await driver.queryClient.do({
      fn: async (session) =>
        readRows(
          await session.execute({
            text: SELECT_REMINDERS,
            parameters: { $from: TypedValues.timestamp(from), $to: TypedValues.timestamp(to) },
          })
        ),
    });

    let sent = 0;
    const failed = [];

    for (const reminder of reminders) {
      try {
        await getTransport().sendMail({
          from: process.env.SMTP_FROM,
          to: reminder.email,
          subject: 'Напоминание о спектакле',
          text: buildText(reminder),
        });
        // Помечаем только после успешной отправки: при сбое SMTP повтор будет на следующем запуске.
        await run(driver, MARK_SENT, { $id: TypedValues.utf8(reminder.bookingId) });
        sent += 1;
      } catch (error) {
        console.error(`reminder failed for booking ${reminder.bookingId}:`, error);
        failed.push(reminder.bookingId);
      }
    }

    return respond(200, { candidates: reminders.length, sent, failed });
  } catch (error) {
    console.error('reminder failed:', error);
    return respond(500, { code: 'INTERNAL_ERROR', message: 'Внутренняя ошибка сервиса' });
  }
};

function buildText(reminder) {
  const chair = reminder.chairNumber === null || reminder.chairNumber === undefined
    ? 'не указано'
    : `№${reminder.chairNumber}`;
  const link = `${process.env.SITE_URL}/cancel.html?token=${encodeURIComponent(reminder.cancelToken)}`;

  return [
    `Напоминаем, что завтра состоится спектакль «${reminder.title}».`,
    `Ваше место: ${chair}.`,
    `Если вы не сможете прийти, отмените бронь по ссылке: ${link}`,
  ].join('\n');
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

function respond(statusCode, payload) {
  return { statusCode, body: JSON.stringify(payload) };
}

async function run(driver, text, parameters) {
  return driver.queryClient.do({
    fn: async (session) => {
      const result = await session.execute({ text, parameters });
      await result.opFinished;
    },
  });
}
