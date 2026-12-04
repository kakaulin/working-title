const API_BASE = window.API_BASE_URL;

const grid = document.getElementById('plays');
const statusEl = document.getElementById('status');

function formatDate(iso) {
  const date = new Date(iso);
  const time = date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const day = date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  return `${time}, ${day}`;
}

function createCard(play) {
  const card = document.createElement('article');
  card.className = 'play-item mx-auto flex w-full max-w-[796px] flex-col gap-24 md:flex-row md:items-start';

  const playHref = `play.html?id=${encodeURIComponent(play.id)}`;

  // Постер — тоже ссылка: кликабельна вся карточка.
  const media = document.createElement('a');
  media.href = playHref;
  media.className = 'play-item__media mx-auto h-[496px] w-full max-w-[334px] shrink-0 overflow-hidden bg-gray-500 md:mx-0';
  const poster = document.createElement('img');
  poster.className = 'h-full w-full object-cover';
  poster.loading = 'lazy';
  poster.alt = play.title;
  poster.addEventListener('error', () => poster.remove());
  if (play.poster_url) {
    // На GitHub Pages относительный путь обязателен: /images/... указывает в корень домена.
    poster.src = play.poster_url.replace(/^\//, '');
    media.append(poster);
  }
  card.append(media);

  const body = document.createElement('div');
  body.className = 'mx-auto flex w-full max-w-[438px] flex-col md:mx-0';

  const meta = document.createElement('p');
  meta.className = 'text-caption-md font-bold uppercase tracking-wide text-gray-500';
  const duration = play.duration_minutes ? `${play.duration_minutes} минут` : '';
  meta.textContent = [play.event_type || 'спектакль', play.genre, duration].filter(Boolean).join(' · ');

  const title = document.createElement('a');
  title.href = playHref;
  title.className =
    'play-item__title mt-8 block font-display text-[4rem] font-bold uppercase leading-[1.04] text-ink-primary lg:text-heading-h2';
  title.textContent = play.title;

  const description = document.createElement('p');
  description.className = 'mt-16 max-w-[389px] text-lead-sm text-ink-primary';
  description.textContent = play.description || 'Описание скоро появится';

  const when = document.createElement('p');
  when.className = 'mt-16 text-overline-md font-bold uppercase tracking-wide text-ink-primary';
  const time = document.createElement('time');
  time.dateTime = play.start_time_utc;
  time.textContent = formatDate(play.start_time_utc);
  when.append(time, ' · ', play.hall_name || '');

  body.append(meta, title, description, when);
  card.append(body);
  return card;
}

function hideLoader() {
  const loader = document.getElementById('page-loader');
  if (loader) loader.hidden = true;
}

async function loadPlays() {
  if (!grid || !statusEl) {
    hideLoader();
    return;
  }

  try {
    const response = await fetch(`${API_BASE}/plays`);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const plays = await response.json();
    if (plays.length === 0) {
      statusEl.textContent = 'Пока нет предстоящих спектаклей.';
      hideLoader();
      return;
    }

    statusEl.textContent = '';
    grid.append(...plays.map(createCard));
    hideLoader();
  } catch (error) {
    statusEl.textContent = '';
    if (window.toast) window.toast(`Не удалось загрузить афишу: ${error.message}`, 'error');
    hideLoader();
  }
}

loadPlays();
