const { randomUUID } = require('node:crypto');
const jwt = require('jsonwebtoken');
const { TypedValues } = require('ydb-sdk');
const { getDriver } = require('../db');

const LIST_PLAYS = `
  SELECT id, title, description, poster_url, start_time_utc, duration_minutes, hall_id
  FROM plays
  ORDER BY start_time_utc DESC;
`;

const SELECT_PLAY = `
  DECLARE $id AS Utf8;
  SELECT id FROM plays WHERE id = $id;
`;

const INSERT_PLAY = `
  DECLARE $id AS Utf8;
  DECLARE $title AS Utf8;
  DECLARE $description AS Utf8;
  DECLARE $poster_url AS Utf8;
  DECLARE $start_time_utc AS Timestamp;
  DECLARE $duration_minutes AS Int32;
  DECLARE $hall_id AS Utf8;
  DECLARE $now AS Timestamp;

  UPSERT INTO plays (id, title, description, poster_url, start_time_utc, duration_minutes, hall_id, created_at, updated_at)
  VALUES ($id, $title, $description, $poster_url, $start_time_utc, $duration_minutes, $hall_id, $now, $now);
`;

const UPDATE_PLAY = `
  DECLARE $id AS Utf8;
  DECLARE $title AS Utf8;
  DECLARE $description AS Utf8;
  DECLARE $poster_url AS Utf8;
  DECLARE $start_time_utc AS Timestamp;
  DECLARE $duration_minutes AS Int32;
  DECLARE $hall_id AS Utf8;
  DECLARE $now AS Timestamp;

  UPDATE plays
  SET title = $title, description = $description, poster_url = $poster_url,
      start_time_utc = $start_time_utc, duration_minutes = $duration_minutes,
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
         c.number AS chair_number
  FROM bookings AS b
  LEFT JOIN chairs AS c ON b.chair_id = c.id
  WHERE b.play_id = $play_id AND b.status IN ('HELD', 'CONFIRMED')
  ORDER BY c.number;
`;

const SELECT_BOOKING = `
  DECLARE $id AS Utf8;
  SELECT id FROM bookings WHERE id = $id;
`;

const CANCEL_BOOKING = `
  DECLARE $id AS Utf8;
  DECLARE $now AS Timestamp;
  UPDATE bookings SET status = 'CANCELLED', updated_at = $now WHERE id = $id;
`;

const LIST_HALLS = `
  SELECT id, name, background_image_url, chair_size FROM halls ORDER BY name;
`;

const SELECT_HALL = `
  DECLARE $id AS Utf8;
  SELECT id FROM halls WHERE id = $id;
`;

const INSERT_HALL = `
  DECLARE $id AS Utf8;
  DECLARE $name AS Utf8;
  DECLARE $background_image_url AS Utf8;
  DECLARE $chair_size AS Int32;
  DECLARE $now AS Timestamp;

  UPSERT INTO halls (id, name, background_image_url, chair_size, created_at, updated_at)
  VALUES ($id, $name, $background_image_url, $chair_size, $now, $now);
`;

const UPDATE_HALL = `
  DECLARE $id AS Utf8;
  DECLARE $name AS Utf8;
  DECLARE $background_image_url AS Utf8;
  DECLARE $chair_size AS Int32;
  DECLARE $now AS Timestamp;

  UPDATE halls
  SET name = $name, background_image_url = $background_image_url,
      chair_size = $chair_size, updated_at = $now
  WHERE id = $id;
`;

const LIST_CHAIRS = `
  DECLARE $hall_id AS Utf8;
  SELECT id, number, x, y FROM chairs
  WHERE hall_id = $hall_id AND is_deleted = false
  ORDER BY number;
`;

const UPSERT_CHAIR = `
  DECLARE $id AS Utf8;
  DECLARE $hall_id AS Utf8;
  DECLARE $number AS Int32;
  DECLARE $x AS Int32;
  DECLARE $y AS Int32;
  DECLARE $now AS Timestamp;

  UPSERT INTO chairs (id, hall_id, number, x, y, is_deleted, created_at, updated_at)
  VALUES ($id, $hall_id, $number, $x, $y, false, $now, $now);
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
      bookings: { GET: listBookings, DELETE: cancelBooking },
      halls: { GET: listHalls, POST: createHall, PUT: updateHall, 'chairs:GET': listChairs, 'chairs:PUT': saveChairs },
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
      await (await session.execute({ text: UPDATE_PLAY, parameters: playParams({ ...input, id }, now) })).opFinished;
      return { play: { id, ...input } };
    },
  });

  if (outcome.error) {
    return respond(outcome.error.statusCode, outcome.error);
  }
  return respond(200, toPlayObject(outcome.play));
}

// Спектакль удаляется вместе со своими активными бронями: они отменяются в той же транзакции.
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

      await (
        await session.execute({
          text: CANCEL_PLAY_BOOKINGS,
          parameters: { $play_id: TypedValues.utf8(id), $now: TypedValues.timestamp(now) },
        })
      ).opFinished;

      await (await session.execute({ text: DELETE_PLAY, parameters: { $id: TypedValues.utf8(id) } })).opFinished;

      return { deleted: true };
    },
  });

  if (outcome.error) {
    return respond(outcome.error.statusCode, outcome.error);
  }
  return respond(200, { deleted: true, id, bookings_cancelled: true });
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
    }))
  );
}

async function cancelBooking({ driver, id }) {
  if (!id) {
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
              $x: TypedValues.int32(chair.x),
              $y: TypedValues.int32(chair.y),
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

  const chairSize = Number(body.chair_size);
  if (!Number.isInteger(chairSize) || chairSize <= 0 || chairSize > 200) {
    throw httpError(400, 'INVALID_INPUT', 'Поле chair_size должно быть целым числом от 1 до 200');
  }

  return {
    name,
    background_image_url: typeof body.background_image_url === 'string' ? body.background_image_url : '',
    chair_size: chairSize,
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

    const x = Number(chair.x);
    const y = Number(chair.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw httpError(400, 'INVALID_INPUT', 'Координаты стула должны быть числами');
    }

    const number = Number(chair.number);
    return {
      id,
      number: Number.isInteger(number) && number > 0 ? number : index + 1,
      x: Math.round(x),
      y: Math.round(y),
    };
  });
}

function playParams(play, now) {
  return {
    $id: TypedValues.utf8(play.id),
    $title: TypedValues.utf8(play.title),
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
    $background_image_url: TypedValues.utf8(hall.background_image_url || ''),
    $chair_size: TypedValues.int32(hall.chair_size),
    $now: TypedValues.timestamp(now),
  };
}

// Query Service отдаёт колонки в camelCase, наружу отдаём snake_case схемы БД.
function toPlay(row) {
  return {
    id: row.id,
    title: row.title,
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
    background_image_url: row.backgroundImageUrl,
    chair_size: row.chairSize,
  };
}

function toChair(row) {
  return { id: row.id, number: Number(row.number), x: Number(row.x), y: Number(row.y) };
}

function toPlayObject(play) {
  return {
    id: play.id,
    title: play.title,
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
    background_image_url: hall.background_image_url,
    chair_size: hall.chair_size,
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
