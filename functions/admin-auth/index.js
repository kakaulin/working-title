const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');

const TOKEN_TTL = '24h';

module.exports.handler = async (event, context) => {
  try {
    const password = parsePassword(event);
    const expected = process.env.ADMIN_PASSWORD;

    if (!expected) {
      throw new Error('ADMIN_PASSWORD должен быть задан в переменных окружения');
    }
    if (!safeEqual(password, expected)) {
      return respond(401, { code: 'INVALID_PASSWORD', message: 'Неверный пароль' });
    }

    const token = jwt.sign({ role: 'admin' }, process.env.JWT_SECRET, { expiresIn: TOKEN_TTL });
    return respond(200, { token, expires_in: TOKEN_TTL });
  } catch (error) {
    if (error.statusCode) {
      return respond(error.statusCode, { code: error.code, message: error.message });
    }
    console.error('admin-auth failed:', error);
    return respond(500, { code: 'INTERNAL_ERROR', message: 'Внутренняя ошибка сервиса' });
  }
};

// Сравнение без утечки длины по времени.
function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  if (a.length !== b.length) {
    crypto.timingSafeEqual(b, b);
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function parsePassword(event) {
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body || '', 'base64').toString('utf8')
    : event.body;

  let body;
  try {
    body = JSON.parse(raw || '{}');
  } catch (error) {
    throw httpError(400, 'INVALID_JSON', 'Тело запроса должно быть JSON');
  }

  const password = typeof body.password === 'string' ? body.password : '';
  if (!password) {
    throw httpError(400, 'INVALID_INPUT', 'Поле password обязательно');
  }
  return password;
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
