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

module.exports.handler = async (event, context) => {
  try {
    authorize(event);

    const path = event.path || event.rawPath || '';
    const method = (event.httpMethod || '').toUpperCase();

    if (!/^\/admin\/plays(\/|$)/.test(path)) {
      return respond(404, { code: 'NOT_FOUND', message: 'Маршрут не найден' });
    }

    const id = extractId(event, path);
    const driver = await getDriver();

    if (!id && method === 'GET') {
      const plays = await driver.queryClient.do({
        fn: async (session) => readRows(await session.execute({ text: LIST_PLAYS })),
      });
      return respond(200, plays.map(toPlay));
    }

    if (!id && method === 'POST') {
      const input = parsePlayInput(parseBody(event));
      const play = { id: randomUUID(), ...input };
      const now = new Date();
      await run(driver, INSERT_PLAY, playParams(play, now));
      return respond(200, toPlayObject(play));
    }

    if (id && method === 'PUT') {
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
          await (
            await session.execute({ text: UPDATE_PLAY, parameters: playParams({ ...input, id }, now) })
          ).opFinished;
          return { play: { id, ...input } };
        },
      });

      if (outcome.error) {
        return respond(outcome.error.statusCode, { code: outcome.error.code, message: outcome.error.message });
      }
      return respond(200, toPlayObject(outcome.play));
    }

    if (id && method === 'DELETE') {
      const outcome = await driver.queryClient.doTx({
        fn: async (session) => {
          const [existing] = await readRows(
            await session.execute({ text: SELECT_PLAY, parameters: { $id: TypedValues.utf8(id) } })
          );
          if (!existing) {
            return { error: { statusCode: 404, code: 'PLAY_NOT_FOUND', message: 'Спектакль не найден' } };
          }
          await (
            await session.execute({ text: DELETE_PLAY, parameters: { $id: TypedValues.utf8(id) } })
          ).opFinished;
          return { deleted: true };
        },
      });

      if (outcome.error) {
        return respond(outcome.error.statusCode, { code: outcome.error.code, message: outcome.error.message });
      }
      return respond(200, { deleted: true, id });
    }

    return respond(405, { code: 'METHOD_NOT_ALLOWED', message: 'Метод не поддерживается' });
  } catch (error) {
    if (error.statusCode) {
      return respond(error.statusCode, { code: error.code, message: error.message });
    }
    console.error('admin-api failed:', error);
    return respond(500, { code: 'INTERNAL_ERROR', message: 'Внутренняя ошибка сервиса' });
  }
};

async function run(driver, text, parameters) {
  return driver.queryClient.do({
    fn: async (session) => {
      const result = await session.execute({ text, parameters });
      await result.opFinished;
    },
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

function extractId(event, path) {
  const fromParams = (event.pathParams && event.pathParams.id) || (event.pathParameters && event.pathParameters.id);
  if (fromParams) {
    return fromParams;
  }
  const segments = path.replace(/^\/+|\/+$/g, '').split('/');
  return segments[2] || null;
}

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

// Query Service отдаёт колонки в camelCase, наружу отдаём snake_case схемы БД.
function toPlay(row) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    poster_url: row.posterUrl,
    start_time_utc: row.startTimeUtc instanceof Date ? row.startTimeUtc.toISOString() : row.startTimeUtc,
    duration_minutes: row.durationMinutes,
    hall_id: row.hallId,
  };
}

// Для только что созданных/обновлённых записей поля уже в snake_case.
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
