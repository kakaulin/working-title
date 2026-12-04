const nodemailer = require('nodemailer');
const { TypedValues } = require('ydb-sdk');
const { getDriver } = require('../db');
const { renderTemplate, escapeHtml } = require('../mail');
const { buildSeatsTable } = require('../mail-seats');

const WINDOW_START_HOURS = 23;
const WINDOW_END_HOURS = 24;
const SITE_TIMEZONE = process.env.SITE_TIMEZONE || 'Asia/Novosibirsk';

// Напоминание уходит за сутки: окно [now+23ч, now+24ч) при запуске раз в час ловит каждую бронь один раз.
const SELECT_REMINDERS = `
  DECLARE $from AS Timestamp;
  DECLARE $to AS Timestamp;

  SELECT b.id AS booking_id,
         b.email AS email,
         b.first_name AS first_name,
         b.cancel_token AS cancel_token,
         b.play_id AS play_id,
         b.chair_id AS chair_id,
         p.title AS title,
         p.hall_id AS hall_id,
         p.start_time_utc AS start_time,
         c.number AS chair_number,
         c.label AS chair_label
  FROM bookings AS b
  JOIN plays AS p ON b.play_id = p.id
  LEFT JOIN chairs AS c ON b.chair_id = c.id
  WHERE b.status = 'CONFIRMED'
    AND b.reminder_sent_at IS NULL
    AND p.start_time_utc >= $from
    AND p.start_time_utc < $to;
`;

const SELECT_HALL = `
  DECLARE $hall_id AS Utf8;
  SELECT id, grid_cols, grid_rows FROM halls WHERE id = $hall_id;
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

const SELECT_CLAIM_STATE = `
  DECLARE $id AS Utf8;
  SELECT reminder_sent_at FROM bookings WHERE id = $id;
`;

const CLAIM_BOOKING = `
  DECLARE $id AS Utf8;
  UPDATE bookings SET reminder_sent_at = CurrentUtcTimestamp() WHERE id = $id;
`;

const RELEASE_BOOKING = `
  DECLARE $id AS Utf8;
  UPDATE bookings SET reminder_sent_at = NULL WHERE id = $id;
`;

let transport;

module.exports.handler = async (event, context) => {
  try {
    const driver = await getDriver();
    const now = new Date();
    const from = new Date(now.getTime() + WINDOW_START_HOURS * 60 * 60 * 1000);
    const to = new Date(now.getTime() + WINDOW_END_HOURS * 60 * 60 * 1000);

    const rows = await driver.queryClient.do({
      fn: async (session) =>
        readRows(
          await session.execute({
            text: SELECT_REMINDERS,
            parameters: { $from: TypedValues.timestamp(from), $to: TypedValues.timestamp(to) },
          })
        ),
    });

    const groups = groupByEmailAndPlay(rows);
    let sent = 0;
    const failed = [];

    for (const group of groups) {
      const bookingIds = group.bookings.map((booking) => booking.bookingId);

      // Claim в транзакции: параллельный запуск получит конфликт и письмо не продублирует.
      const claim = await claimGroup(driver, bookingIds);
      if (!claim.claimed) {
        continue;
      }

      try {
        await getTransport().sendMail({
          from: process.env.SMTP_FROM,
          to: group.email,
          subject: 'Ждём вас завтра в театре!',
          text: buildText(group),
          html: buildHtml(group, await loadScheme(driver, group)),
        });
        sent += 1;
      } catch (error) {
        console.error(`reminder failed for ${group.email}:`, error);
        failed.push(`${group.email}: ${error.message}`);
        // Письмо не ушло — снимаем отметку, чтобы следующая попытка отправила его снова.
        for (const bookingId of bookingIds) {
          await run(driver, RELEASE_BOOKING, { $id: TypedValues.utf8(bookingId) });
        }
      }
    }

    return respond(200, { bookings: rows.length, groups: groups.length, sent, failed });
  } catch (error) {
    console.error('reminder failed:', error);
    return respond(500, { code: 'INTERNAL_ERROR', message: 'Внутренняя ошибка сервиса' });
  }
};

function groupByEmailAndPlay(rows) {
  const groups = new Map();

  for (const row of rows) {
    const key = `${row.email}|${row.playId}`;
    if (!groups.has(key)) {
      groups.set(key, {
        email: row.email,
        name: row.firstName,
        playId: row.playId,
        title: row.title,
        startTime: row.startTime,
        hallId: row.hallId,
        bookings: [],
      });
    }
    groups.get(key).bookings.push({
      bookingId: row.bookingId,
      cancelToken: row.cancelToken,
      chairId: row.chairId,
      chairNumber: row.chairNumber,
      chairLabel: row.chairLabel,
    });
  }

  return [...groups.values()];
}

async function claimGroup(driver, bookingIds) {
  return driver.queryClient.doTx({
    fn: async (session) => {
      for (const bookingId of bookingIds) {
        const [row] = await readRows(
          await session.execute({
            text: SELECT_CLAIM_STATE,
            parameters: { $id: TypedValues.utf8(bookingId) },
          })
        );
        if (!row || row.reminderSentAt) {
          return { claimed: false };
        }
      }

      for (const bookingId of bookingIds) {
        await (
          await session.execute({
            text: CLAIM_BOOKING,
            parameters: { $id: TypedValues.utf8(bookingId) },
          })
        ).opFinished;
      }

      return { claimed: true };
    },
  });
}

function formatDate(value) {
  return new Intl.DateTimeFormat('ru-RU', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: SITE_TIMEZONE,
  }).format(new Date(value));
}

function seatsOf(group) {
  return group.bookings
    .map((booking) => {
      if (booking.chairLabel) {
        return `№${booking.chairLabel}`;
      }
      return booking.chairNumber === null || booking.chairNumber === undefined ? null : `№${booking.chairNumber}`;
    })
    .filter(Boolean)
    .join(', ');
}

function cancelLinkOf(group) {
  const tokens = group.bookings.map((booking) => booking.cancelToken).filter(Boolean).join(',');
  return `${process.env.SITE_URL}/cancel.html?tokens=${encodeURIComponent(tokens)}`;
}

function buildText(group) {
  return [
    `Здравствуйте, ${group.name || ''}!`.trim(),
    `Напоминаем, что завтра, ${formatDate(group.startTime)}, состоится спектакль «${group.title}».`,
    `Ваши места: ${seatsOf(group)}.`,
    `Если вы не сможете прийти, отмените бронь по ссылке: ${cancelLinkOf(group)}`,
  ].join('\n');
}

async function loadScheme(driver, group) {
  if (!group.hallId) {
    return null;
  }
  return driver.queryClient.do({
    fn: async (session) => {
      const [hall] = await readRows(
        await session.execute({ text: SELECT_HALL, parameters: { $hall_id: TypedValues.utf8(group.hallId) } })
      );
      if (!hall) {
        return null;
      }
      const zones = await readRows(
        await session.execute({ text: SELECT_ZONES, parameters: { $hall_id: TypedValues.utf8(group.hallId) } })
      );
      const chairs = await readRows(
        await session.execute({ text: SELECT_HALL_CHAIRS, parameters: { $hall_id: TypedValues.utf8(group.hallId) } })
      );
      return { hall, zones, chairs };
    },
  });
}

function buildHtml(group, scheme) {
  const booked = new Set(group.bookings.map((booking) => booking.chairId).filter(Boolean));
  const seatsTable = scheme ? buildSeatsTable(scheme.hall, scheme.zones, scheme.chairs, booked) : '';

  return renderTemplate('reminder', {
    NAME: escapeHtml(group.name || 'гость'),
    PLAY_TITLE: escapeHtml(group.title),
    DATE: escapeHtml(formatDate(group.startTime)),
    SEATS: escapeHtml(seatsOf(group)),
    SEATS_TABLE: seatsTable,
    CANCEL_LINK: escapeHtml(cancelLinkOf(group)),
  });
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

async function run(driver, text, parameters) {
  return driver.queryClient.do({
    fn: async (session) => {
      const result = await session.execute({ text, parameters });
      await result.opFinished;
    },
  });
}

function respond(statusCode, payload) {
  return { statusCode, body: JSON.stringify(payload) };
}
