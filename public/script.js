const API_BASE = 'https://d5dadoivk9ja0rq8oqsg.xxg4zr82.apigw.yandexcloud.net';

const grid = document.getElementById('plays');
const statusEl = document.getElementById('status');

function formatDate(iso) {
  return new Date(iso).toLocaleString('ru-RU', { dateStyle: 'long', timeStyle: 'short' });
}

function createCard(play) {
  const card = document.createElement('article');
  card.className = 'play-card';

  if (play.poster_url) {
    const poster = document.createElement('img');
    poster.className = 'play-card__poster';
    poster.src = play.poster_url;
    poster.alt = play.title;
    // Постеры ещё не загружены в репозиторий: битую картинку просто прячем.
    poster.addEventListener('error', () => poster.remove());
    card.append(poster);
  }

  const body = document.createElement('div');
  body.className = 'play-card__body';

  const link = document.createElement('a');
  link.className = 'play-card__title';
  link.href = `play.html?id=${encodeURIComponent(play.id)}`;
  link.textContent = play.title;

  const date = document.createElement('time');
  date.className = 'play-card__date';
  date.dateTime = play.start_time_utc;
  date.textContent = formatDate(play.start_time_utc);

  body.append(link, date);
  card.append(body);
  return card;
}

async function loadPlays() {
  try {
    const response = await fetch(`${API_BASE}/plays`);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const plays = await response.json();
    if (plays.length === 0) {
      statusEl.textContent = 'Пока нет предстоящих спектаклей.';
      return;
    }

    statusEl.textContent = '';
    grid.append(...plays.map(createCard));
  } catch (error) {
    statusEl.textContent = `Не удалось загрузить афишу: ${error.message}`;
  }
}

loadPlays();
