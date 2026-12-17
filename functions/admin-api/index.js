const { randomUUID } = require('node:crypto');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const { TypedValues } = require('ydb-sdk');
const { getDriver } = require('../db');
const { renderTemplate, escapeHtml, hallLabel } = require('../mail');

const SITE_TIMEZONE = process.env.SITE_TIMEZONE || 'Asia/Novosibirsk';

const LIST_PLAYS = `
  SELECT id, title, event_type, genre, description, poster_url, start_time_utc, duration_minutes, hall_id
  FROM plays
  ORDER BY start_time_utc DESC;
`;

const SELECT_PLAY = `
  DECLARE $id AS Utf8;
  SELECT id, hall_id, title, event_type, genre, start_time_utc FROM plays WHERE id = $id;
`;

const LIST_CONFIRMED_BOOKINGS = `
  DECLARE $play_id AS Utf8;
  SELECT b.id AS booking_id, b.email AS email, b.first_name AS first_name, b.chair_id AS chair_id
  FROM bookings AS b
  WHERE b.play_id = $play_id AND b.status = 'CONFIRMED';
`;

const PLAYS_IN_HALL = `
  DECLARE $hall_id AS Utf8;
  SELECT id FROM plays
  WHERE hall_id = $hall_id AND start_time_utc > CurrentUtcTimestamp()
  LIMIT 1;
`;

const DELETE_CHAIRS_BY_HALL = `
  DECLARE $hall_id AS Utf8;
  DELETE FROM chairs WHERE hall_id = $hall_id;
`;

const DELETE_ZONES_BY_HALL = `
  DECLARE $hall_id AS Utf8;
  DELETE FROM zones WHERE hall_id = $hall_id;
`;

const DELETE_ROWS_BY_HALL = `
  DECLARE $hall_id AS Utf8;
  DELETE FROM rows WHERE hall_id = $hall_id;
`;

const DELETE_HALL = `
  DECLARE $id AS Utf8;
  DELETE FROM halls WHERE id = $id;
`;

const SELECT_ACTIVE_BOOKING_FOR_PLAY = `
  DECLARE $play_id AS Utf8;
  SELECT id FROM bookings
  WHERE play_id = $play_id AND status IN ('HELD', 'CONFIRMED')
  LIMIT 1;
`;

const INSERT_PLAY = `
  DECLARE $id AS Utf8;
  DECLARE $title AS Utf8;
  DECLARE $event_type AS Utf8;
  DECLARE $genre AS Utf8;
  DECLARE $description AS Utf8;
  DECLARE $poster_url AS Utf8;
  DECLARE $start_time_utc AS Timestamp;
  DECLARE $duration_minutes AS Int32;
  DECLARE $hall_id AS Utf8;
  DECLARE $now AS Timestamp;

  UPSERT INTO plays (id, title, event_type, genre, description, poster_url, start_time_utc, duration_minutes, hall_id, created_at, updated_at)
  VALUES ($id, $title, $event_type, $genre, $description, $poster_url, $start_time_utc, $duration_minutes, $hall_id, $now, $now);
`;

const UPDATE_PLAY = `
  DECLARE $id AS Utf8;
  DECLARE $title AS Utf8;
  DECLARE $event_type AS Utf8;
  DECLARE $genre AS Utf8;
  DECLARE $description AS Utf8;
  DECLARE $poster_url AS Utf8;
  DECLARE $start_time_utc AS Timestamp;
  DECLARE $duration_minutes AS Int32;
  DECLARE $hall_id AS Utf8;
  DECLARE $now AS Timestamp;

  UPDATE plays
  SET title = $title, event_type = $event_type, genre = $genre, description = $description,
      poster_url = $poster_url, start_time_utc = $start_time_utc, duration_minutes = $duration_minutes,
      hall_id = $hall_id, updated_at = $now
  WHERE id = $id;
`;

const DELETE_PLAY = `
  DECLARE $id AS Utf8;
  DELETE FROM plays WHERE id = $id;
`;

const CANCEL_PLAY_BOOKINGS = `
  DECLARE $play_id AS Utf8;
  DECLARE $now AS Timestamp;

  UPDATE bookings
  SET status = 'CANCELLED', updated_at = $now
  WHERE play_id = $play_id AND status IN ('HELD', 'CONFIRMED');
`;

// Внимание: при JOIN с алиасом таблицы YDB добавляет префикс к именам колонок
// (b.first_name -> bFirstName), поэтому все поля алиасим явно.
const LIST_BOOKINGS = `
  DECLARE $play_id AS Utf8;

  SELECT b.id AS booking_id,
         b.first_name AS first_name,
         b.last_name AS last_name,
         b.email AS email,
         b.status AS status,
         b.chair_id AS chair_id,
         c.number AS chair_number,
         c.label AS chair_label
  FROM bookings AS b
  LEFT JOIN chairs AS c ON b.chair_id = c.id
  WHERE b.play_id = $play_id AND b.status IN ('HELD', 'CONFIRMED')
  ORDER BY c.number;
`;

const SELECT_BOOKING = `
  DECLARE $id AS Utf8;
  SELECT id FROM bookings WHERE id = $id;
`;

const SELECT_CHAIR = `
  DECLARE $id AS Utf8;
  SELECT id, is_deleted FROM chairs WHERE id = $id;
`;

const SELECT_CHAIR_HOLD = `
  DECLARE $play_id AS Utf8;
  DECLARE $chair_id AS Utf8;
  SELECT id FROM bookings
  WHERE play_id = $play_id AND chair_id = $chair_id AND status IN ('HELD', 'CONFIRMED')
  LIMIT 1;
`;

const INSERT_ADMIN_BOOKING = `
  DECLARE $id AS Utf8;
  DECLARE $play_id AS Utf8;
  DECLARE $chair_id AS Utf8;
  DECLARE $cancel_token AS Utf8;
  DECLARE $now AS Timestamp;

  UPSERT INTO bookings (
    id, play_id, chair_id, first_name, last_name, email, status,
    hold_expires_at, cancel_token, session_id, created_at, updated_at
  )
  VALUES (
    $id, $play_id, $chair_id, 'Администратор', 'Администратор', '', 'CONFIRMED',
    $now, $cancel_token, 'admin', $now, $now
  );
`;

const CANCEL_BOOKING = `
  DECLARE $id AS Utf8;
  DECLARE $now AS Timestamp;
  UPDATE bookings SET status = 'CANCELLED', updated_at = $now WHERE id = $id;
`;

const LIST_HALLS = `
  SELECT id, name, address, grid_cols, grid_rows FROM halls ORDER BY name;
`;

const SELECT_HALL = `
  DECLARE $id AS Utf8;
  SELECT id, name, address FROM halls WHERE id = $id;
`;

const INSERT_HALL = `
  DECLARE $id AS Utf8;
  DECLARE $name AS Utf8;
  DECLARE $address AS Utf8;
  DECLARE $grid_cols AS Int32;
  DECLARE $grid_rows AS Int32;
  DECLARE $now AS Timestamp;

  UPSERT INTO halls (id, name, address, grid_cols, grid_rows, created_at, updated_at)
  VALUES ($id, $name, $address, $grid_cols, $grid_rows, $now, $now);
`;

const UPDATE_HALL = `
  DECLARE $id AS Utf8;
  DECLARE $name AS Utf8;
  DECLARE $address AS Utf8;
  DECLARE $grid_cols AS Int32;
  DECLARE $grid_rows AS Int32;
  DECLARE $now AS Timestamp;

  UPDATE halls
  SET name = $name, address = $address, grid_cols = $grid_cols, grid_rows = $grid_rows, updated_at = $now
  WHERE id = $id;
`;

const LIST_CHAIRS = `
  DECLARE $hall_id AS Utf8;
  SELECT id, number, label, grid_x, grid_y FROM chairs
  WHERE hall_id = $hall_id AND is_deleted = false
  ORDER BY number;
`;

const UPSERT_CHAIR = `
  DECLARE $id AS Utf8;
  DECLARE $hall_id AS Utf8;
  DECLARE $number AS Int32;
  DECLARE $label AS Utf8;
  DECLARE $grid_x AS Int32;
  DECLARE $grid_y AS Int32;
  DECLARE $now AS Timestamp;

  UPSERT INTO chairs (id, hall_id, number, label, grid_x, grid_y, is_deleted, created_at, updated_at)
  VALUES ($id, $hall_id, $number, $label, $grid_x, $grid_y, false, $now, $now);
`;

const LIST_ROWS = `
  DECLARE $hall_id AS Utf8;
  SELECT id, label, grid_x, grid_y, width, height FROM rows
  WHERE hall_id = $hall_id
  ORDER BY grid_y, grid_x;
`;

const UPSERT_ROW = `
  DECLARE $id AS Utf8;
  DECLARE $hall_id AS Utf8;
  DECLARE $label AS Utf8;
  DECLARE $grid_x AS Int32;
  DECLARE $grid_y AS Int32;
  DECLARE $width AS Int32;
  DECLARE $height AS Int32;
  DECLARE $now AS Timestamp;

  UPSERT INTO rows (id, hall_id, label, grid_x, grid_y, width, height, created_at, updated_at)
  VALUES ($id, $hall_id, $label, $grid_x, $grid_y, $width, $height, $now, $now);
`;

const DELETE_ROW = `
  DECLARE $id AS Utf8;
  DELETE FROM rows WHERE id = $id;
`;

const LIST_ZONES = `
  DECLARE $hall_id AS Utf8;
  SELECT id, label, color, grid_x, grid_y, width, height FROM zones
  WHERE hall_id = $hall_id
  ORDER BY grid_y, grid_x;
`;

const UPSERT_ZONE = `
  DECLARE $id AS Utf8;
  DECLARE $hall_id AS Utf8;
  DECLARE $label AS Utf8;
  DECLARE $color AS Utf8;
  DECLARE $grid_x AS Int32;
  DECLARE $grid_y AS Int32;
  DECLARE $width AS Int32;
  DECLARE $height AS Int32;
  DECLARE $now AS Timestamp;

  UPSERT INTO zones (id, hall_id, label, color, grid_x, grid_y, width, height, created_at, updated_at)
  VALUES ($id, $hall_id, $label, $color, $grid_x, $grid_y, $width, $height, $now, $now);
`;

const DELETE_ZONE = `
  DECLARE $id AS Utf8;
  DELETE FROM zones WHERE id = $id;
`;

const SOFT_DELETE_CHAIR = `
  DECLARE $id AS Utf8;
  DECLARE $now AS Timestamp;
  UPDATE chairs SET is_deleted = true, updated_at = $now WHERE id = $id;
`;

const HAS_ACTIVE_BOOKINGS = `
  DECLARE $chair_id AS Utf8;

  SELECT b.id
  FROM bookings AS b
  JOIN plays AS p ON b.play_id = p.id
  WHERE b.chair_id = $chair_id
    AND b.status IN ('HELD', 'CONFIRMED')
    AND p.start_time_utc > CurrentUtcTimestamp()
  LIMIT 1;
`;

module.exports.handler = async (event, context) => {
  try {
    authorize(event);

    const path = event.path || event.rawPath || '';
    const segments = path.replace(/^\/+|\/+$/g, '').split('/');
    const method = (event.httpMethod || '').toUpperCase();

    if (segments[0] !== 'admin') {
      return respond(404, { code: 'NOT_FOUND', message: 'Маршрут не найден' });
    }

    const driver = await getDriver();
    const handler = {
      plays: { GET: listPlays, POST: createPlay, PUT: updatePlay, DELETE: deletePlay },
      bookings: { GET: listBookings, POST: createAdminBookings, DELETE: cancelBooking },
      halls: {
        GET: listHalls,
        POST: createHall,
        PUT: updateHall,
        DELETE: deleteHall,
        'chairs:GET': listChairs,
        'chairs:PUT': saveChairs,
        'zones:GET': listZones,
        'zones:PUT': saveZones,
        'rows:GET': listRows,
        'rows:PUT': saveRows,
      },
    };

    const section = segments[1];
    const id = extractId(event, segments);
    const subresource = segments[3];
    const table = handler[section];
    if (!table) {
      return respond(404, { code: 'NOT_FOUND', message: 'Маршрут не найден' });
    }

    const action = subresource ? table[`${subresource}:${method}`] : table[method];
    if (!action) {
      return respond(405, { code: 'METHOD_NOT_ALLOWED', message: 'Метод не поддерживается' });
    }

    return await action({ driver, event, id, method });
  } catch (error) {
    if (error.statusCode) {
      return respond(error.statusCode, { code: error.code, message: error.message });
    }
    console.error('admin-api failed:', error);
    return respond(500, { code: 'INTERNAL_ERROR', message: 'Внутренняя ошибка сервиса' });
  }
};

/* ---------------- спектакли ---------------- */

async function listPlays({ driver }) {
  const plays = await driver.queryClient.do({
    fn: async (session) => readRows(await session.execute({ text: LIST_PLAYS })),
  });
  return respond(200, plays.map(toPlay));
}

async function createPlay({ driver, event }) {
  const input = parsePlayInput(parseBody(event));
  const play = { id: randomUUID(), ...input };
  await run(driver, INSERT_PLAY, playParams(play, new Date()));
  return respond(200, toPlayObject(play));
}

async function updatePlay({ driver, event, id }) {
  if (!id) {
    throw httpError(400, 'INVALID_INPUT', 'Не указан id спектакля');
  }
  const input = parsePlayInput(parseBody(event));
  const now = new Date();

  const outcome = await driver.queryClient.doTx({
    fn: async (session) => {
      const [existing] = await readRows(
        await session.execute({ text: SELECT_PLAY, parameters: { $id: TypedValues.utf8(id) } })
      );
      if (!existing) {
        return { error: { statusCode: 404, code: 'PLAY_NOT_FOUND', message: 'Спектакль не найден' } };
      }

      // Перенос спектакля в другой зал сломал бы уже проданные места: их номера относятся к старой схеме.
      if (existing.hallId !== input.hall_id) {
        const [busy] = await readRows(
          await session.execute({
            text: SELECT_ACTIVE_BOOKING_FOR_PLAY,
            parameters: { $play_id: TypedValues.utf8(id) },
          })
        );
        if (busy) {
          return {
            error: {
              statusCode: 400,
              code: 'HALL_CHANGE_FORBIDDEN',
              message: 'Нельзя менять зал у спектакля, на который уже есть брони',
            },
          };
        }
      }

      await (await session.execute({ text: UPDATE_PLAY, parameters: playParams({ ...input, id }, now) })).opFinished;

      // Зал и адрес нужны в письме об изменении времени.
      const [hall] = await readRows(
        await session.execute({ text: SELECT_HALL, parameters: { $id: TypedValues.utf8(input.hall_id) } })
      );

      return {
        play: { id, ...input },
        oldStartTime: existing.startTimeUtc,
        titleBefore: existing.title,
        hall,
      };
    },
  });

  if (outcome.error) {
    return respond(outcome.error.statusCode, outcome.error);
  }

  // Если время поменялось — предупреждаем всех, кто уже подтвердил бронь.
  const newStart = new Date(input.start_time_utc).getTime();
  const oldStart = outcome.oldStartTime ? new Date(outcome.oldStartTime).getTime() : null;
  let emailed = 0;

  if (oldStart !== null && oldStart !== newStart) {
    const bookings = await loadConfirmedBookings(driver, id);
    // Одно письмо на адрес, а не на каждое место: бронь из 3 мест не шлёт 3 одинаковых письма.
    for (const recipient of groupBookingsByEmail(bookings)) {
      try {
        await getTransport().sendMail({
          from: process.env.SMTP_FROM,
          to: recipient.email,
          subject: 'Время спектакля изменилось',
          text: `Здравствуйте, ${recipient.firstName || ''}! Время спектакля «${input.title}» изменилось. Старое время: ${formatDateTime(oldStart)}. Новое время: ${formatDateTime(newStart)}.`,
          html: renderTemplate('play_changed', {
            NAME: escapeHtml(recipient.firstName || 'гость'),
            PLAY_TITLE: escapeHtml(input.title),
            OLD_TIME: escapeHtml(formatDateTime(oldStart)),
            NEW_TIME: escapeHtml(formatDateTime(newStart)),
            HALL: escapeHtml(hallLabel(outcome.hall)),
          }),
        });
        emailed += 1;
      } catch (error) {
        console.error(`play_changed email failed for ${recipient.email}:`, error);
      }
    }
  }

  const response = toPlayObject(outcome.play);
  response.notified = emailed;
  return respond(200, response);
}

// Спектакль удаляется вместе со своими бронями: активные отменяются в той же транзакции.
// Подтверждённым гостям после успешного удаления уходит письмо об отмене.
async function deletePlay({ driver, id }) {
  if (!id) {
    throw httpError(400, 'INVALID_INPUT', 'Не указан id спектакля');
  }
  const now = new Date();

  const outcome = await driver.queryClient.doTx({
    fn: async (session) => {
      const [existing] = await readRows(
        await session.execute({ text: SELECT_PLAY, parameters: { $id: TypedValues.utf8(id) } })
      );
      if (!existing) {
        return { error: { statusCode: 404, code: 'PLAY_NOT_FOUND', message: 'Спектакль не найден' } };
      }

      const confirmed = await readRows(
        await session.execute({
          text: LIST_CONFIRMED_BOOKINGS,
          parameters: { $play_id: TypedValues.utf8(id) },
        })
      );

      await (
        await session.execute({
          text: CANCEL_PLAY_BOOKINGS,
          parameters: { $play_id: TypedValues.utf8(id), $now: TypedValues.timestamp(now) },
        })
      ).opFinished;

      await (await session.execute({ text: DELETE_PLAY, parameters: { $id: TypedValues.utf8(id) } })).opFinished;

      return { deleted: true, title: existing.title, confirmed };
    },
  });

  if (outcome.error) {
    return respond(outcome.error.statusCode, outcome.error);
  }

  let emailed = 0;
  // Одно письмо об отмене спектакля на адрес, даже если у зрителя несколько мест.
  for (const recipient of groupBookingsByEmail(outcome.confirmed)) {
    try {
      await getTransport().sendMail({
        from: process.env.SMTP_FROM,
        to: recipient.email,
        subject: 'Спектакль отменён',
        text: `Здравствуйте, ${recipient.firstName || ''}! К сожалению, спектакль «${outcome.title}», на который вы бронировали места, отменён. Приносим свои извинения.`,
        html: renderTemplate('play_cancelled', {
          NAME: escapeHtml(recipient.firstName || 'гость'),
          PLAY_TITLE: escapeHtml(outcome.title || ''),
        }),
      });
      emailed += 1;
    } catch (error) {
      console.error(`play_cancelled email failed for ${recipient.email}:`, error);
    }
  }

  return respond(200, { deleted: true, id, bookings_cancelled: true, notified: emailed });
}

/* ---------------- брони ---------------- */

async function listBookings({ driver, event }) {
  const params = event.queryStringParameters || {};
  const playId = params.play_id || params.playId;
  if (!playId) {
    throw httpError(400, 'INVALID_INPUT', 'Параметр play_id обязателен');
  }

  const rows = await driver.queryClient.do({
    fn: async (session) =>
      readRows(
        await session.execute({ text: LIST_BOOKINGS, parameters: { $play_id: TypedValues.utf8(playId) } })
      ),
  });

  return respond(
    200,
    rows.map((row) => ({
      booking_id: row.bookingId,
      first_name: row.firstName,
      last_name: row.lastName,
      email: row.email,
      status: row.status,
      chair_id: row.chairId,
      chair_number: row.chairNumber === null || row.chairNumber === undefined ? null : Number(row.chairNumber),
      chair_label: row.chairLabel || null,
    }))
  );
}

// Админская бронь: места подтверждаются сразу, без OTP и писем. Занятые места пропускаются.
async function createAdminBookings({ driver, event }) {
  const body = parseBody(event);
  const playId = typeof body.play_id === 'string' ? body.play_id.trim() : '';
  const chairIds = Array.isArray(body.chair_ids)
    ? body.chair_ids.filter((id) => typeof id === 'string' && id.trim())
    : [];

  if (!playId) {
    throw httpError(400, 'INVALID_INPUT', 'Поле play_id обязательно');
  }
  if (chairIds.length === 0) {
    throw httpError(400, 'INVALID_INPUT', 'Выберите хотя бы одно место');
  }

  const now = new Date();

  const outcome = await driver.queryClient.doTx({
    fn: async (session) => {
      const [play] = await readRows(
        await session.execute({ text: SELECT_PLAY, parameters: { $id: TypedValues.utf8(playId) } })
      );
      if (!play) {
        return { error: { statusCode: 404, code: 'PLAY_NOT_FOUND', message: 'Спектакль не найден' } };
      }

      const created = [];
      const skipped = [];

      for (const chairId of chairIds) {
        const [chair] = await readRows(
          await session.execute({ text: SELECT_CHAIR, parameters: { $id: TypedValues.utf8(chairId) } })
        );
        if (!chair || chair.isDeleted) {
          skipped.push({ chair_id: chairId, reason: 'CHAIR_NOT_FOUND' });
          continue;
        }

        const [busy] = await readRows(
          await session.execute({
            text: SELECT_CHAIR_HOLD,
            parameters: { $play_id: TypedValues.utf8(playId), $chair_id: TypedValues.utf8(chairId) },
          })
        );
        if (busy) {
          skipped.push({ chair_id: chairId, reason: 'SEAT_TAKEN' });
          continue;
        }

        const bookingId = randomUUID();
        await (
          await session.execute({
            text: INSERT_ADMIN_BOOKING,
            parameters: {
              $id: TypedValues.utf8(bookingId),
              $play_id: TypedValues.utf8(playId),
              $chair_id: TypedValues.utf8(chairId),
              $cancel_token: TypedValues.utf8(randomUUID()),
              $now: TypedValues.timestamp(now),
            },
          })
        ).opFinished;

        created.push({ booking_id: bookingId, chair_id: chairId });
      }

      return { created, skipped };
    },
  });

  if (outcome.error) {
    return respond(outcome.error.statusCode, outcome.error);
  }
  return respond(200, { created: outcome.created, skipped: outcome.skipped });
}

async function cancelBooking({ driver, id }) {  if (!id) {
    throw httpError(400, 'INVALID_INPUT', 'Не указан id брони');
  }
  const now = new Date();

  const outcome = await driver.queryClient.doTx({
    fn: async (session) => {
      const [existing] = await readRows(
        await session.execute({ text: SELECT_BOOKING, parameters: { $id: TypedValues.utf8(id) } })
      );
      if (!existing) {
        return { error: { statusCode: 404, code: 'BOOKING_NOT_FOUND', message: 'Бронь не найдена' } };
      }
      await (
        await session.execute({
          text: CANCEL_BOOKING,
          parameters: { $id: TypedValues.utf8(id), $now: TypedValues.timestamp(now) },
        })
      ).opFinished;
      return { cancelled: true };
    },
  });

  if (outcome.error) {
    return respond(outcome.error.statusCode, outcome.error);
  }
  return respond(200, { cancelled: true, booking_id: id });
}

/* ---------------- залы и стулья ---------------- */

async function listHalls({ driver }) {
  const halls = await driver.queryClient.do({
    fn: async (session) => readRows(await session.execute({ text: LIST_HALLS })),
  });
  return respond(200, halls.map(toHall));
}

async function createHall({ driver, event }) {
  const input = parseHallInput(parseBody(event));
  const hall = { id: randomUUID(), ...input };
  await run(driver, INSERT_HALL, hallParams(hall, new Date()));
  return respond(200, toHallObject(hall));
}

async function updateHall({ driver, event, id }) {
  if (!id) {
    throw httpError(400, 'INVALID_INPUT', 'Не указан id зала');
  }
  const input = parseHallInput(parseBody(event));
  const now = new Date();

  const outcome = await driver.queryClient.doTx({
    fn: async (session) => {
      const [existing] = await readRows(
        await session.execute({ text: SELECT_HALL, parameters: { $id: TypedValues.utf8(id) } })
      );
      if (!existing) {
        return { error: { statusCode: 404, code: 'HALL_NOT_FOUND', message: 'Зал не найден' } };
      }
      await (await session.execute({ text: UPDATE_HALL, parameters: hallParams({ ...input, id }, now) })).opFinished;
      return { hall: { id, ...input } };
    },
  });

  if (outcome.error) {
    return respond(outcome.error.statusCode, outcome.error);
  }
  return respond(200, toHallObject(outcome.hall));
}

// Зал удаляем только если на него нет будущих спектаклей; вместе с залом уходят стулья, зоны и ряды.
async function deleteHall({ driver, id }) {
  if (!id) {
    throw httpError(400, 'INVALID_INPUT', 'Не указан id зала');
  }

  const outcome = await driver.queryClient.doTx({
    fn: async (session) => {
      const [existing] = await readRows(
        await session.execute({ text: SELECT_HALL, parameters: { $id: TypedValues.utf8(id) } })
      );
      if (!existing) {
        return { error: { statusCode: 404, code: 'HALL_NOT_FOUND', message: 'Зал не найден' } };
      }

      const [busy] = await readRows(
        await session.execute({ text: PLAYS_IN_HALL, parameters: { $hall_id: TypedValues.utf8(id) } })
      );
      if (busy) {
        return {
          error: {
            statusCode: 400,
            code: 'HALL_IN_USE',
            message: 'Нельзя удалить зал, он используется в будущих спектаклях',
          },
        };
      }

      for (const sql of [DELETE_CHAIRS_BY_HALL, DELETE_ZONES_BY_HALL, DELETE_ROWS_BY_HALL, DELETE_HALL]) {
        const parameters = sql === DELETE_HALL ? { $id: TypedValues.utf8(id) } : { $hall_id: TypedValues.utf8(id) };
        await (await session.execute({ text: sql, parameters })).opFinished;
      }

      return { deleted: true };
    },
  });

  if (outcome.error) {
    return respond(outcome.error.statusCode, outcome.error);
  }
  return respond(200, { deleted: true, id });
}

async function listChairs({ driver, id }) {
  if (!id) {
    throw httpError(400, 'INVALID_INPUT', 'Не указан id зала');
  }
  const chairs = await driver.queryClient.do({
    fn: async (session) =>
      readRows(await session.execute({ text: LIST_CHAIRS, parameters: { $hall_id: TypedValues.utf8(id) } })),
  });
  return respond(200, chairs.map(toChair));
}

// Массовое сохранение: переданные стулья создаются/обновляются, отсутствующие — soft delete.
// Стул с активной бронью на будущий спектакль удалить нельзя.
async function saveChairs({ driver, event, id }) {
  if (!id) {
    throw httpError(400, 'INVALID_INPUT', 'Не указан id зала');
  }

  const incoming = parseChairsInput(parseBody(event));
  const now = new Date();

  const outcome = await driver.queryClient.doTx({
    fn: async (session) => {
      const existing = await readRows(
        await session.execute({ text: LIST_CHAIRS, parameters: { $hall_id: TypedValues.utf8(id) } })
      );

      const incomingIds = new Set(incoming.map((chair) => chair.id));
      const removed = existing.filter((chair) => !incomingIds.has(chair.id));

      for (const chair of removed) {
        const [busy] = await readRows(
          await session.execute({
            text: HAS_ACTIVE_BOOKINGS,
            parameters: { $chair_id: TypedValues.utf8(chair.id) },
          })
        );
        if (busy) {
          return {
            error: {
              statusCode: 400,
              code: 'CHAIR_HAS_BOOKINGS',
              message: 'Нельзя удалить стул, на который есть активные брони',
              chair_id: chair.id,
            },
          };
        }
      }

      for (const chair of incoming) {
        await (
          await session.execute({
            text: UPSERT_CHAIR,
            parameters: {
              $id: TypedValues.utf8(chair.id),
              $hall_id: TypedValues.utf8(id),
              $number: TypedValues.int32(chair.number),
              $label: TypedValues.utf8(chair.label),
              $grid_x: TypedValues.int32(chair.grid_x),
              $grid_y: TypedValues.int32(chair.grid_y),
              $now: TypedValues.timestamp(now),
            },
          })
        ).opFinished;
      }

      for (const chair of removed) {
        await (
          await session.execute({
            text: SOFT_DELETE_CHAIR,
            parameters: { $id: TypedValues.utf8(chair.id), $now: TypedValues.timestamp(now) },
          })
        ).opFinished;
      }

      return { saved: true };
    },
  });

  if (outcome.error) {
    const { statusCode, code, message, chair_id: chairId } = outcome.error;
    return respond(statusCode, chairId ? { code, message, chair_id: chairId } : { code, message });
  }

  const chairs = await driver.queryClient.do({
    fn: async (session) =>
      readRows(await session.execute({ text: LIST_CHAIRS, parameters: { $hall_id: TypedValues.utf8(id) } })),
  });
  return respond(200, { saved: true, chairs: chairs.map(toChair) });
}

async function listZones({ driver, id }) {
  if (!id) {
    throw httpError(400, 'INVALID_INPUT', 'Не указан id зала');
  }
  const zones = await driver.queryClient.do({
    fn: async (session) =>
      readRows(await session.execute({ text: LIST_ZONES, parameters: { $hall_id: TypedValues.utf8(id) } })),
  });
  return respond(200, zones.map(toZone));
}

// Массовое сохранение зон: присланные создаются/обновляются, отсутствующие удаляются.
async function saveZones({ driver, event, id }) {
  if (!id) {
    throw httpError(400, 'INVALID_INPUT', 'Не указан id зала');
  }

  const incoming = parseZonesInput(parseBody(event));
  const now = new Date();

  await driver.queryClient.doTx({
    fn: async (session) => {
      const existing = await readRows(
        await session.execute({ text: LIST_ZONES, parameters: { $hall_id: TypedValues.utf8(id) } })
      );

      const incomingIds = new Set(incoming.map((zone) => zone.id));

      for (const zone of incoming) {
        await (
          await session.execute({
            text: UPSERT_ZONE,
            parameters: {
              $id: TypedValues.utf8(zone.id),
              $hall_id: TypedValues.utf8(id),
              $label: TypedValues.utf8(zone.label),
              $color: TypedValues.utf8(zone.color),
              $grid_x: TypedValues.int32(zone.grid_x),
              $grid_y: TypedValues.int32(zone.grid_y),
              $width: TypedValues.int32(zone.width),
              $height: TypedValues.int32(zone.height),
              $now: TypedValues.timestamp(now),
            },
          })
        ).opFinished;
      }

      for (const zone of existing.filter((item) => !incomingIds.has(item.id))) {
        await (
          await session.execute({
            text: DELETE_ZONE,
            parameters: { $id: TypedValues.utf8(zone.id) },
          })
        ).opFinished;
      }
    },
  });

  const zones = await driver.queryClient.do({
    fn: async (session) =>
      readRows(await session.execute({ text: LIST_ZONES, parameters: { $hall_id: TypedValues.utf8(id) } })),
  });
  return respond(200, { saved: true, zones: zones.map(toZone) });
}

async function listRows({ driver, id }) {
  if (!id) {
    throw httpError(400, 'INVALID_INPUT', 'Не указан id зала');
  }
  const rows = await driver.queryClient.do({
    fn: async (session) =>
      readRows(await session.execute({ text: LIST_ROWS, parameters: { $hall_id: TypedValues.utf8(id) } })),
  });
  return respond(200, rows.map(toRow));
}

// Массовое сохранение рядов: присланные создаются/обновляются, отсутствующие удаляются.
async function saveRows({ driver, event, id }) {
  if (!id) {
    throw httpError(400, 'INVALID_INPUT', 'Не указан id зала');
  }

  const incoming = parseRowsInput(parseBody(event));
  const now = new Date();

  await driver.queryClient.doTx({
    fn: async (session) => {
      const existing = await readRows(
        await session.execute({ text: LIST_ROWS, parameters: { $hall_id: TypedValues.utf8(id) } })
      );

      const incomingIds = new Set(incoming.map((row) => row.id));

      for (const row of incoming) {
        await (
          await session.execute({
            text: UPSERT_ROW,
            parameters: {
              $id: TypedValues.utf8(row.id),
              $hall_id: TypedValues.utf8(id),
              $label: TypedValues.utf8(row.label),
              $grid_x: TypedValues.int32(row.grid_x),
              $grid_y: TypedValues.int32(row.grid_y),
              $width: TypedValues.int32(row.width),
              $height: TypedValues.int32(row.height),
              $now: TypedValues.timestamp(now),
            },
          })
        ).opFinished;
      }

      for (const row of existing.filter((item) => !incomingIds.has(item.id))) {
        await (
          await session.execute({
            text: DELETE_ROW,
            parameters: { $id: TypedValues.utf8(row.id) },
          })
        ).opFinished;
      }
    },
  });

  const rows = await driver.queryClient.do({
    fn: async (session) =>
      readRows(await session.execute({ text: LIST_ROWS, parameters: { $hall_id: TypedValues.utf8(id) } })),
  });
  return respond(200, { saved: true, rows: rows.map(toRow) });
}

/* ---------------- валидация и преобразования ---------------- */

function parsePlayInput(body) {
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (!title) {
    throw httpError(400, 'INVALID_INPUT', 'Поле title обязательно');
  }

  const hallId = typeof body.hall_id === 'string' ? body.hall_id.trim() : '';
  if (!hallId) {
    throw httpError(400, 'INVALID_INPUT', 'Поле hall_id обязательно');
  }

  const start = new Date(body.start_time_utc);
  if (!body.start_time_utc || Number.isNaN(start.getTime())) {
    throw httpError(400, 'INVALID_INPUT', 'Поле start_time_utc должно быть датой');
  }

  const duration = Number(body.duration_minutes);
  if (!Number.isInteger(duration) || duration <= 0) {
    throw httpError(400, 'INVALID_INPUT', 'Поле duration_minutes должно быть целым числом больше нуля');
  }

  return {
    title,
    event_type: typeof body.event_type === 'string' ? body.event_type.trim() : '',
    genre: typeof body.genre === 'string' ? body.genre.trim() : '',
    description: typeof body.description === 'string' ? body.description : '',
    poster_url: typeof body.poster_url === 'string' ? body.poster_url : '',
    start_time_utc: start.toISOString(),
    duration_minutes: duration,
    hall_id: hallId,
  };
}

function parseHallInput(body) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) {
    throw httpError(400, 'INVALID_INPUT', 'Поле name обязательно');
  }

  const gridCols = body.grid_cols === undefined ? 30 : Number(body.grid_cols);
  const gridRows = body.grid_rows === undefined ? 20 : Number(body.grid_rows);
  if (!Number.isInteger(gridCols) || gridCols < 1 || gridCols > 100) {
    throw httpError(400, 'INVALID_INPUT', 'Поле grid_cols должно быть целым числом от 1 до 100');
  }
  if (!Number.isInteger(gridRows) || gridRows < 1 || gridRows > 100) {
    throw httpError(400, 'INVALID_INPUT', 'Поле grid_rows должно быть целым числом от 1 до 100');
  }

  return {
    name,
    address: typeof body.address === 'string' ? body.address.trim() : '',
    grid_cols: gridCols,
    grid_rows: gridRows,
  };
}

function parseChairsInput(body) {
  const list = Array.isArray(body.chairs) ? body.chairs : Array.isArray(body) ? body : null;
  if (!list) {
    throw httpError(400, 'INVALID_INPUT', 'Ожидается массив стульев в поле chairs');
  }

  const seen = new Set();
  return list.map((chair, index) => {
    const id = typeof chair.id === 'string' && chair.id.trim() ? chair.id.trim() : randomUUID();
    if (seen.has(id)) {
      throw httpError(400, 'INVALID_INPUT', `Дублирующийся стул ${id}`);
    }
    seen.add(id);

    const gridX = Number(chair.grid_x);
    const gridY = Number(chair.grid_y);
    if (!Number.isInteger(gridX) || !Number.isInteger(gridY) || gridX < 0 || gridY < 0) {
      throw httpError(400, 'INVALID_INPUT', 'Координаты стула grid_x/grid_y должны быть целыми и неотрицательными');
    }

    const number = Number(chair.number);
    const label = typeof chair.label === 'string' && chair.label.trim() ? chair.label.trim() : `Y${number}`;
    return {
      id,
      number: Number.isInteger(number) && number > 0 ? number : index + 1,
      label,
      grid_x: gridX,
      grid_y: gridY,
    };
  });
}

function parseRowsInput(body) {
  const list = Array.isArray(body.rows) ? body.rows : Array.isArray(body) ? body : null;
  if (!list) {
    throw httpError(400, 'INVALID_INPUT', 'Ожидается массив рядов в поле rows');
  }

  const seen = new Set();
  return list.map((row) => {
    const id = typeof row.id === 'string' && row.id.trim() ? row.id.trim() : randomUUID();
    if (seen.has(id)) {
      throw httpError(400, 'INVALID_INPUT', `Дублирующийся ряд ${id}`);
    }
    seen.add(id);

    const label = typeof row.label === 'string' ? row.label.trim() : '';
    if (!label) {
      throw httpError(400, 'INVALID_INPUT', 'Поле label у ряда обязательно');
    }

    const gridX = Number(row.grid_x);
    const gridY = Number(row.grid_y);
    const width = Number(row.width);
    const height = Number(row.height);
    if (![gridX, gridY, width, height].every((value) => Number.isInteger(value))) {
      throw httpError(400, 'INVALID_INPUT', 'Координаты и размеры ряда должны быть целыми числами');
    }
    if (gridX < 0 || gridY < 0 || width < 1 || height < 1) {
      throw httpError(400, 'INVALID_INPUT', 'Координаты ряда не могут быть отрицательными, размер — меньше 1');
    }

    return { id, label, grid_x: gridX, grid_y: gridY, width, height };
  });
}

function parseZonesInput(body) {
  const list = Array.isArray(body.zones) ? body.zones : Array.isArray(body) ? body : null;
  if (!list) {
    throw httpError(400, 'INVALID_INPUT', 'Ожидается массив зон в поле zones');
  }

  const seen = new Set();
  return list.map((zone) => {
    const id = typeof zone.id === 'string' && zone.id.trim() ? zone.id.trim() : randomUUID();
    if (seen.has(id)) {
      throw httpError(400, 'INVALID_INPUT', `Дублирующаяся зона ${id}`);
    }
    seen.add(id);

    const label = typeof zone.label === 'string' ? zone.label.trim() : '';
    if (!label) {
      throw httpError(400, 'INVALID_INPUT', 'Поле label у зоны обязательно');
    }

    const color = typeof zone.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(zone.color) ? zone.color : '#f5f5dc';

    const gridX = Number(zone.grid_x);
    const gridY = Number(zone.grid_y);
    const width = Number(zone.width);
    const height = Number(zone.height);
    if (![gridX, gridY, width, height].every((value) => Number.isInteger(value))) {
      throw httpError(400, 'INVALID_INPUT', 'Координаты и размеры зоны должны быть целыми числами');
    }
    if (gridX < 0 || gridY < 0 || width < 1 || height < 1) {
      throw httpError(400, 'INVALID_INPUT', 'Координаты зоны не могут быть отрицательными, размер — меньше 1');
    }

    return { id, label, color, grid_x: gridX, grid_y: gridY, width, height };
  });
}

function playParams(play, now) {
  return {
    $id: TypedValues.utf8(play.id),
    $title: TypedValues.utf8(play.title),
    $event_type: TypedValues.utf8(play.event_type || ''),
    $genre: TypedValues.utf8(play.genre || ''),
    $description: TypedValues.utf8(play.description || ''),
    $poster_url: TypedValues.utf8(play.poster_url || ''),
    $start_time_utc: TypedValues.timestamp(new Date(play.start_time_utc)),
    $duration_minutes: TypedValues.int32(play.duration_minutes),
    $hall_id: TypedValues.utf8(play.hall_id),
    $now: TypedValues.timestamp(now),
  };
}

function hallParams(hall, now) {
  return {
    $id: TypedValues.utf8(hall.id),
    $name: TypedValues.utf8(hall.name),
    $address: TypedValues.utf8(hall.address || ''),
    $grid_cols: TypedValues.int32(hall.grid_cols),
    $grid_rows: TypedValues.int32(hall.grid_rows),
    $now: TypedValues.timestamp(now),
  };
}

// Query Service отдаёт колонки в camelCase, наружу отдаём snake_case схемы БД.
function toPlay(row) {
  return {
    id: row.id,
    title: row.title,
    event_type: row.eventType || '',
    genre: row.genre || '',
    description: row.description,
    poster_url: row.posterUrl,
    start_time_utc: toIso(row.startTimeUtc),
    duration_minutes: row.durationMinutes,
    hall_id: row.hallId,
  };
}

function toHall(row) {
  return {
    id: row.id,
    name: row.name,
    address: row.address || '',
    grid_cols: Number(row.gridCols),
    grid_rows: Number(row.gridRows),
  };
}

function toChair(row) {
  return {
    id: row.id,
    number: Number(row.number),
    label: row.label,
    grid_x: Number(row.gridX),
    grid_y: Number(row.gridY),
  };
}

function toRow(row) {
  return {
    id: row.id,
    label: row.label,
    grid_x: Number(row.gridX),
    grid_y: Number(row.gridY),
    width: Number(row.width),
    height: Number(row.height),
  };
}

function toZone(row) {
  return {
    id: row.id,
    label: row.label,
    color: row.color,
    grid_x: Number(row.gridX),
    grid_y: Number(row.gridY),
    width: Number(row.width),
    height: Number(row.height),
  };
}

function toPlayObject(play) {
  return {
    id: play.id,
    title: play.title,
    event_type: play.event_type || '',
    genre: play.genre || '',
    description: play.description,
    poster_url: play.poster_url,
    start_time_utc: play.start_time_utc,
    duration_minutes: play.duration_minutes,
    hall_id: play.hall_id,
  };
}

function toHallObject(hall) {
  return {
    id: hall.id,
    name: hall.name,
    address: hall.address || '',
    grid_cols: hall.grid_cols,
    grid_rows: hall.grid_rows,
  };
}

function toIso(value) {
  return value instanceof Date ? value.toISOString() : value;
}

/* ---------------- служебное ---------------- */

// API Gateway отдаёт в event.path путь из спецификации (/admin/plays/{id}),
// а реальное значение параметра — в pathParams.
function extractId(event, segments) {
  const params = event.pathParams || event.pathParameters || {};
  if (params.id) {
    return params.id;
  }
  const candidate = segments[2];
  return candidate && !candidate.startsWith('{') ? candidate : null;
}

async function run(driver, text, parameters) {
  return driver.queryClient.do({
    fn: async (session) => {
      const result = await session.execute({ text, parameters });
      await result.opFinished;
    },
  });
}

function authorize(event) {
  const headers = event.headers || {};
  const raw = headers.Authorization || headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(String(raw).trim());

  if (!match) {
    throw httpError(401, 'UNAUTHORIZED', 'Нужен заголовок Authorization: Bearer <token>');
  }

  try {
    return jwt.verify(match[1], process.env.JWT_SECRET);
  } catch (error) {
    throw httpError(401, 'INVALID_TOKEN', 'Токен недействителен или истёк');
  }
}

async function loadConfirmedBookings(driver, playId) {
  return driver.queryClient.do({
    fn: async (session) =>
      readRows(
        await session.execute({
          text: LIST_CONFIRMED_BOOKINGS,
          parameters: { $play_id: TypedValues.utf8(playId) },
        })
      ),
  });
}

function groupBookingsByEmail(bookings) {
  const recipients = new Map();
  for (const booking of bookings) {
    const email = String(booking.email || '').trim().toLowerCase();
    if (!email || recipients.has(email)) {
      continue;
    }
    recipients.set(email, { email, firstName: booking.firstName || '' });
  }
  return [...recipients.values()];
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

function formatDateTime(value) {
  return new Intl.DateTimeFormat('ru-RU', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: SITE_TIMEZONE,
  }).format(new Date(value));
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

function parseBody(event) {
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body || '', 'base64').toString('utf8')
    : event.body;

  try {
    return JSON.parse(raw || '{}');
  } catch (error) {
    throw httpError(400, 'INVALID_JSON', 'Тело запроса должно быть JSON');
  }
}

function httpError(statusCode, code, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

function respond(statusCode, payload) {
  return { statusCode, body: JSON.stringify(payload) };
}
