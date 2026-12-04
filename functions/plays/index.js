const { TypedValues } = require('ydb-sdk');
const { getDriver } = require('../db');

const SELECT_FUTURE_PLAYS = `
  SELECT p.id AS id, p.title AS title, p.event_type AS event_type, p.genre AS genre,
         p.description AS description, p.poster_url AS poster_url, p.start_time_utc AS start_time_utc,
         p.duration_minutes AS duration_minutes, p.hall_id AS hall_id, h.name AS hall_name
  FROM plays AS p
  LEFT JOIN halls AS h ON p.hall_id = h.id
  WHERE p.start_time_utc > CurrentUtcTimestamp()
  ORDER BY p.start_time_utc;
`;

const SELECT_PLAY = `
  DECLARE $play_id AS Utf8;
  SELECT id, title, event_type, genre, description, poster_url, start_time_utc, duration_minutes, hall_id
  FROM plays
  WHERE id = $play_id;
`;

const SELECT_HALL = `
  DECLARE $hall_id AS Utf8;
  SELECT id, name, address, grid_cols, grid_rows FROM halls WHERE id = $hall_id;
`;

const SELECT_CHAIRS = `
  DECLARE $hall_id AS Utf8;
  SELECT id, number, label, grid_x, grid_y FROM chairs
  WHERE hall_id = $hall_id AND is_deleted = false
  ORDER BY number;
`;

const SELECT_ZONES = `
  DECLARE $hall_id AS Utf8;
  SELECT id, label, color, grid_x, grid_y, width, height FROM zones
  WHERE hall_id = $hall_id
  ORDER BY grid_y, grid_x;
`;

const SELECT_ACTIVE_BOOKINGS = `
  DECLARE $play_id AS Utf8;
  SELECT id, chair_id, status, first_name, email FROM bookings
  WHERE play_id = $play_id AND status IN ('HELD', 'CONFIRMED');
`;

module.exports.handler = async (event, context) => {
  try {
    const path = event.path || event.rawPath || '';

    if (event.httpMethod && event.httpMethod !== 'GET') {
      return respond(405, { code: 'METHOD_NOT_ALLOWED', message: 'Поддерживается только GET' });
    }
    if (!/^\/plays(\/|$)/.test(path)) {
      return respond(404, { code: 'NOT_FOUND', message: 'Маршрут не найден' });
    }

    const driver = await getDriver();
    const playId = extractPlayId(event, path);

    if (!playId) {
      const plays = await driver.queryClient.do({
        fn: async (session) => readRows(await session.execute({ text: SELECT_FUTURE_PLAYS })),
      });
      return respond(200, plays.map(toPlay));
    }

    const details = await driver.queryClient.do({
      fn: async (session) => {
        const [play] = await readRows(
          await session.execute({ text: SELECT_PLAY, parameters: { $play_id: TypedValues.utf8(playId) } })
        );
        if (!play) {
          return null;
        }

        const [hall] = await readRows(
          await session.execute({ text: SELECT_HALL, parameters: { $hall_id: TypedValues.utf8(play.hallId) } })
        );
        const chairs = await readRows(
          await session.execute({ text: SELECT_CHAIRS, parameters: { $hall_id: TypedValues.utf8(play.hallId) } })
        );
        const zones = await readRows(
          await session.execute({ text: SELECT_ZONES, parameters: { $hall_id: TypedValues.utf8(play.hallId) } })
        );
        const bookings = await readRows(
          await session.execute({ text: SELECT_ACTIVE_BOOKINGS, parameters: { $play_id: TypedValues.utf8(playId) } })
        );

        return { play, hall, chairs, zones, bookings };
      },
    });

    if (!details) {
      return respond(404, { code: 'PLAY_NOT_FOUND', message: 'Спектакль не найден' });
    }

    return respond(200, {
      play: toPlay(details.play),
      hall: details.hall ? toHall(details.hall) : null,
      chairs: details.chairs.map((chair) => ({
        id: chair.id,
        number: chair.number,
        label: chair.label,
        grid_x: Number(chair.gridX),
        grid_y: Number(chair.gridY),
      })),
      zones: details.zones.map((zone) => ({
        id: zone.id,
        label: zone.label,
        color: zone.color,
        grid_x: Number(zone.gridX),
        grid_y: Number(zone.gridY),
        width: Number(zone.width),
        height: Number(zone.height),
      })),
      // Без лишних персональных данных, но с id/именем/email: админке нужно отличать свои брони.
      bookings: details.bookings.map((booking) => ({
        booking_id: booking.id,
        chair_id: booking.chairId,
        status: booking.status,
        first_name: booking.firstName || '',
        email: booking.email || '',
      })),
    });
  } catch (error) {
    console.error('plays failed:', error);
    return respond(500, { code: 'INTERNAL_ERROR', message: 'Внутренняя ошибка сервиса' });
  }
};

function extractPlayId(event, path) {
  const fromParams = (event.pathParams && event.pathParams.id) || (event.pathParameters && event.pathParameters.id);
  if (fromParams) {
    return fromParams;
  }
  const [, playId] = path.replace(/^\/+|\/+$/g, '').split('/');
  return playId || null;
}

// Query Service отдаёт колонки в camelCase, наружу отдаём привычный snake_case схемы БД.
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
    hall_name: row.hallName || null,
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

function toIso(value) {
  return value instanceof Date ? value.toISOString() : value;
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
