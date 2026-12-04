const fs = require('node:fs');
const path = require('node:path');

// В архиве Cloud Function шаблоны лежат рядом (templates/), локально — на уровень выше.
const TEMPLATE_DIRS = [path.join(__dirname, 'templates'), path.join(__dirname, '..', 'templates')];
const cache = new Map();

function renderTemplate(name, data) {
  return loadTemplate(name).replace(/\{\{([A-Z_]+)\}\}/g, (match, key) => {
    return data[key] === undefined || data[key] === null ? '' : String(data[key]);
  });
}

function loadTemplate(name) {
  if (!cache.has(name)) {
    const file = findTemplate(name);
    if (!file) {
      throw new Error(`Шаблон ${name}.html не найден`);
    }
    cache.set(name, fs.readFileSync(file, 'utf8'));
  }
  return cache.get(name);
}

function findTemplate(name) {
  const fileName = `${name}.html`;

  for (const dir of TEMPLATE_DIRS) {
    const candidate = path.join(dir, fileName);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  // Cloud Functions иногда распаковывает вложенные пути как плоские имена с '\'
  // в качестве разделителя: файл называется "templates\reminder.html".
  try {
    const flat = fs
      .readdirSync(__dirname)
      .find((entry) => entry.includes('templates') && entry.split(/[\\/]/).pop() === fileName);
    if (flat) {
      return path.join(__dirname, flat);
    }
  } catch (error) {
    /* каталог недоступен — вернём null ниже */
  }

  return null;
}

// Имена и названия приходят от пользователя и админа — в письмо их кладём только экранированными.
function escapeHtml(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Зал для писем: «Основная сцена», ул. Ленина, 5. Адрес необязателен.
function hallLabel(hall) {
  if (!hall) {
    return '';
  }
  const name = hall.name ? `«${hall.name}»` : '';
  return [name, hall.address || ''].filter(Boolean).join(', ');
}

module.exports = { renderTemplate, escapeHtml, hallLabel };
