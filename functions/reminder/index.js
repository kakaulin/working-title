const nodemailer = require('nodemailer');
const { TypedValues } = require('ydb-sdk');
const { getDriver } = require('../db');
const { renderTemplate, escapeHtml, hallLabel } = require('../mail');
const { buildSeatsTable } = require('../mail-seats');

const HOUR_MS = 60 * 60 * 1000;
const WINDOW_START_HOURS = 23;
const WINDOW_END_HOURS = 24;
const FEEDBACK_AFTER_HOURS = 2;
const FEEDBACK_MAX_HOURS = 24;
const SITE_TIMEZONE = process.env.SITE_TIMEZONE || 'Asia/Novosibirsk';
const COMMUNITY_VK = 'https://vk.ru/raboch_ts';
const COMMUNITY_TG = 'https://t.me/working_title_theater_community';
// TODO: заменить на настоящую ссылку сбора, пока заглушка.
const DONATE_URL = 'https://t.tb.ru/pm_short/608JMi96yLh';

// Одна функция возит оба письма зрителям, чтобы не держать второй таймер:
// напоминание за сутки и «как вам спектакль?» через 2 часа после начала.
// Таймер раз в 5 минут: окно [now+23ч, now+24ч) ловит каждую бронь один раз.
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
    AND b.email <> ''
    AND p.start_time_utc >= $from
    AND p.start_time_utc < $to;
`;

const SELECT_HALL = `
  DECLARE $hall_id AS Utf8;
  SELECT id, name, address, grid_cols, grid_rows FROM halls WHERE id = $hall_id;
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
  SELECT reminder_sent_at AS sent_at FROM bookings WHERE id = $id;
`;

const CLAIM_BOOKING = `
  DECLARE $id AS Utf8;
  UPDATE bookings SET reminder_sent_at = CurrentUtcTimestamp() WHERE id = $id;
`;

const RELEASE_BOOKING = `
  DECLARE $id AS Utf8;
  UPDATE bookings SET reminder_sent_at = NULL WHERE id = $id;
`;

// Письмо после спектакля: брони с началом в (now-24ч, now-2ч], ещё не отмеченные feedback_sent_at.
const SELECT_FEEDBACK = `
  DECLARE $from AS Timestamp;
  DECLARE $to AS Timestamp;

  SELECT b.id AS booking_id,
         b.email AS email,
         b.first_name AS first_name,
         p.id AS play_id,
         p.title AS title,
         p.start_time_utc AS start_time
  FROM bookings AS b
  JOIN plays AS p ON b.play_id = p.id
  WHERE b.status = 'CONFIRMED'
    AND b.feedback_sent_at IS NULL
    AND b.email <> ''
    AND p.start_time_utc >= $from
    AND p.start_time_utc <= $to;
`;

const SELECT_FEEDBACK_CLAIM_STATE = `
  DECLARE $id AS Utf8;
  SELECT feedback_sent_at AS sent_at FROM bookings WHERE id = $id;
`;

const CLAIM_FEEDBACK = `
  DECLARE $id AS Utf8;
  UPDATE bookings SET feedback_sent_at = CurrentUtcTimestamp() WHERE id = $id;
`;

const RELEASE_FEEDBACK = `
  DECLARE $id AS Utf8;
  UPDATE bookings SET feedback_sent_at = NULL WHERE id = $id;
`;

const REMINDER_CLAIM = { check: SELECT_CLAIM_STATE, claim: CLAIM_BOOKING };
const FEEDBACK_CLAIM = { check: SELECT_FEEDBACK_CLAIM_STATE, claim: CLAIM_FEEDBACK };

let transport;

module.exports.handler = async (event, context) => {
  try {
    const driver = await getDriver();
    const now = new Date();
    const from = new Date(now.getTime() + WINDOW_START_HOURS * HOUR_MS);
    const to = new Date(now.getTime() + WINDOW_END_HOURS * HOUR_MS);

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
      const claim = await claimGroup(driver, bookingIds, REMINDER_CLAIM);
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

    // Письма после спектакля не должны ронять напоминания: сбой одной рассылки не отменяет вторую.
    let feedback;
    try {
      feedback = await sendFeedback(driver, now);
    } catch (error) {
      console.error('feedback pass failed:', error);
      feedback = { error: error.message };
    }

    return respond(200, { bookings: rows.length, groups: groups.length, sent, failed, feedback });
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

async function claimGroup(driver, bookingIds, { check, claim }) {
  return driver.queryClient.doTx({
    fn: async (session) => {
      for (const bookingId of bookingIds) {
        const [row] = await readRows(
          await session.execute({
            text: check,
            parameters: { $id: TypedValues.utf8(bookingId) },
          })
        );
        if (!row || row.sentAt) {
          return { claimed: false };
        }
      }

      for (const bookingId of bookingIds) {
        await (
          await session.execute({
            text: claim,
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
    HALL: escapeHtml(hallLabel(scheme && scheme.hall)),
    SEATS: escapeHtml(seatsOf(group)),
    SEATS_TABLE: seatsTable,
    CANCEL_LINK: escapeHtml(cancelLinkOf(group)),
  });
}

// «Как вам спектакль?» — группировка та же, что у напоминания: одно письмо на email и спектакль.
async function sendFeedback(driver, now) {
  const from = new Date(now.getTime() - FEEDBACK_MAX_HOURS * HOUR_MS);
  const to = new Date(now.getTime() - FEEDBACK_AFTER_HOURS * HOUR_MS);

  const rows = await driver.queryClient.do({
    fn: async (session) =>
      readRows(
        await session.execute({
          text: SELECT_FEEDBACK,
          parameters: { $from: TypedValues.timestamp(from), $to: TypedValues.timestamp(to) },
        })
      ),
  });

  const groups = groupByEmailAndPlay(rows);
  let sent = 0;
  const failed = [];

  for (const group of groups) {
    const bookingIds = group.bookings.map((booking) => booking.bookingId);

    const claim = await claimGroup(driver, bookingIds, FEEDBACK_CLAIM);
    if (!claim.claimed) {
      continue;
    }

    try {
      await getTransport().sendMail({
        from: process.env.SMTP_FROM,
        to: group.email,
        subject: 'Как вам спектакль?',
        text: buildFeedbackText(group),
        html: buildFeedbackHtml(group),
      });
      sent += 1;
    } catch (error) {
      console.error(`feedback failed for ${group.email}:`, error);
      failed.push(`${group.email}: ${error.message}`);
      // Письмо не ушло — снимаем отметку, чтобы следующая попытка отправила его снова.
      for (const bookingId of bookingIds) {
        await run(driver, RELEASE_FEEDBACK, { $id: TypedValues.utf8(bookingId) });
      }
    }
  }

  return { bookings: rows.length, groups: groups.length, sent, failed };
}

function buildFeedbackText(group) {
  return [
    `Здравствуйте, ${group.name || ''}!`.trim(),
    `Как вам спектакль «${group.title}»? Расскажите нам: нам важны впечатления, фотографии, видео и мнения наших зрителей.`,
    `Присылайте их в группу Вконтакте: ${COMMUNITY_VK} или в канал в Телеграме: ${COMMUNITY_TG}.`,
    'Наши спектакли бесплатны, но ремонт сцены и реквизит стоят денег. ' +
      `Если вам нравится то, что мы делаем, поддержите нас на любую сумму: ${DONATE_URL}`,
  ].join('\n');
}

function buildFeedbackHtml(group) {
  return renderTemplate('feedback', {
    NAME: escapeHtml(group.name || 'гость'),
    PLAY_TITLE: escapeHtml(group.title),
    VK_LINK: escapeHtml(COMMUNITY_VK),
    TG_LINK: escapeHtml(COMMUNITY_TG),
    DONATE_LINK: escapeHtml(DONATE_URL),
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
