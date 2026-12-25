'use strict';

/* Логика виджета: приём данных из главного процесса, отрисовка карточек. */

const PALETTE = ['#38e1ff', '#35e08a', '#ffc857', '#ff8a5c', '#b98cff', '#ff5c9e', '#5c9bff', '#7ce0c3'];
const DATA_STALE_MS = 5000;

const els = {
  dot: document.getElementById('statusDot'),
  cards: document.getElementById('cards'),
  empty: document.getElementById('empty'),
  emptyTcp: document.getElementById('emptyTcp'),
  emptyUdp: document.getElementById('emptyUdp'),
  sources: document.getElementById('sources'),
  packets: document.getElementById('packets'),
  settingsPanel: document.getElementById('settings'),
  inTcp: document.getElementById('inTcp'),
  inUdp: document.getElementById('inUdp'),
  inWs: document.getElementById('inWs'),
  inOpacity: document.getElementById('inOpacity'),
  inTop: document.getElementById('inTop')
};

const state = {
  metrics: new Map(), // имя -> { history, value, source, el, elements, color }
  packets: 0,
  lastDataAt: 0,
  settings: { tcpPort: 9000, udpPort: 9001, wsUrl: '', maxPoints: 60 },
  status: null
};

/* ------------------------------------------------------------ форматирование */

function formatValue(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '—';
    const abs = Math.abs(value);
    const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
    const text = value.toFixed(digits);
    return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
  }
  if (typeof value === 'boolean') return value ? 'Да' : 'Нет';
  return String(value);
}

function formatTime(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/* ------------------------------------------------------------------ карточки */

function createCard(name, color) {
  const card = document.createElement('div');
  card.className = 'card';

  const source = document.createElement('span');
  source.className = 'source';

  const nameEl = document.createElement('div');
  nameEl.className = 'name';
  nameEl.textContent = name;
  nameEl.title = name;

  const valueEl = document.createElement('div');
  valueEl.className = 'value';
  valueEl.textContent = '—';

  const rangeEl = document.createElement('div');
  rangeEl.className = 'range';
  rangeEl.textContent = '';

  const canvas = document.createElement('canvas');
  canvas.className = 'spark';

  card.append(source, nameEl, valueEl, rangeEl, canvas);
  els.cards.appendChild(card);

  return { el: card, source, value: valueEl, range: rangeEl, canvas };
}

function getMetric(name) {
  let metric = state.metrics.get(name);
  if (!metric) {
    const color = PALETTE[state.metrics.size % PALETTE.length];
    metric = {
      history: [],
      value: null,
      source: '',
      color,
      elements: createCard(name, color)
    };
    state.metrics.set(name, metric);
  }
  return metric;
}

function drawSparkline(metric) {
  const canvas = metric.elements.canvas;
  const dpr = window.devicePixelRatio || 1;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;

  const pixelWidth = Math.round(width * dpr);
  const pixelHeight = Math.round(height * dpr);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const history = metric.history;
  if (history.length < 2) return;

  const min = Math.min(...history);
  const max = Math.max(...history);
  const span = max - min || 1;
  const padY = 3;
  const stepX = width / (history.length - 1);

  const points = history.map((value, index) => ({
    x: index * stepX,
    y: height - padY - ((value - min) / span) * (height - padY * 2)
  }));

  // Заливка под графиком
  const fill = ctx.createLinearGradient(0, 0, 0, height);
  fill.addColorStop(0, `${metric.color}55`);
  fill.addColorStop(1, `${metric.color}00`);
  ctx.beginPath();
  ctx.moveTo(points[0].x, height);
  for (const p of points) ctx.lineTo(p.x, p.y);
  ctx.lineTo(points[points.length - 1].x, height);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();

  // Линия
  ctx.beginPath();
  points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.strokeStyle = metric.color;
  ctx.lineWidth = 1.6;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();

  // Точка последнего значения
  const last = points[points.length - 1];
  ctx.beginPath();
  ctx.arc(last.x, last.y, 2, 0, Math.PI * 2);
  ctx.fillStyle = metric.color;
  ctx.fill();
}

/* ------------------------------------------------------------- обновление */

function upsertMetric(name, rawValue, source) {
  const metric = getMetric(name);
  metric.value = rawValue;
  metric.source = source;

  const numeric = typeof rawValue === 'number' && Number.isFinite(rawValue);
  if (numeric) {
    metric.history.push(rawValue);
    const limit = Math.max(10, state.settings.maxPoints || 60);
    if (metric.history.length > limit) metric.history.splice(0, metric.history.length - limit);
  }

  const { value, range, source: sourceEl } = metric.elements;
  const valueText = formatValue(rawValue);
  if (metric.lastValueText !== valueText) {
    value.textContent = valueText;
    metric.lastValueText = valueText;
  }
  if (metric.lastColor !== metric.color) {
    value.style.color = metric.color;
    metric.lastColor = metric.color;
  }
  value.classList.toggle('text', !numeric);
  if (metric.lastSource !== source) {
    sourceEl.textContent = source;
    metric.lastSource = source;
  }

  let rangeText = '';
  if (numeric && metric.history.length > 1) {
    const min = Math.min(...metric.history);
    const max = Math.max(...metric.history);
    rangeText = `мин ${formatValue(min)} · макс ${formatValue(max)}`;
  }
  if (metric.lastRangeText !== rangeText) {
    range.textContent = rangeText;
    metric.lastRangeText = rangeText;
  }

  drawSparkline(metric);
}

function handleData(payload) {
  state.packets += 1;
  state.lastDataAt = Date.now();
  els.packets.textContent = `пакетов: ${state.packets}`;
  els.packets.title = `Последний пакет: ${formatTime(state.lastDataAt)}`;

  const entries = Object.entries(payload.values || {});
  if (entries.length === 0) return;

  els.empty.classList.add('hidden');
  for (const [name, value] of entries) upsertMetric(name, value, payload.source || '');
  updateStatusDot();
}

/* -------------------------------------------------------------- состояние */

function buildStatusTitle(status) {
  const lines = [];
  lines.push(`TCP :${status.tcp.port} — ${status.tcp.state}${status.tcp.clients ? `, клиентов: ${status.tcp.clients}` : ''}${status.tcp.error ? ` (${status.tcp.error})` : ''}`);
  lines.push(`UDP :${status.udp.port} — ${status.udp.state}${status.udp.error ? ` (${status.udp.error})` : ''}`);
  if (status.ws.state !== 'disabled') {
    lines.push(`WebSocket ${status.ws.url} — ${status.ws.state}${status.ws.error ? ` (${status.ws.error})` : ''}`);
  }
  return lines.join('\n');
}

function renderSources() {
  const status = state.status;
  if (!status) return;

  els.emptyTcp.textContent = status.tcp.port;
  els.emptyUdp.textContent = status.udp.port;

  const parts = [
    `TCP :${status.tcp.port}${status.tcp.state === 'error' ? ' ✕' : ''}`,
    `UDP :${status.udp.port}${status.udp.state === 'error' ? ' ✕' : ''}`
  ];
  if (status.ws.state !== 'disabled') {
    const wsLabel = status.ws.state === 'open' ? 'подключён' : status.ws.state === 'connecting' ? 'подключение…' : 'нет связи';
    parts.push(`WS ${wsLabel}`);
  }
  els.sources.textContent = parts.join(' · ');
  els.sources.title = buildStatusTitle(status);
}

function handleStatus(status) {
  state.status = status;
  renderSources();
  updateStatusDot();
}

function updateStatusDot() {
  const status = state.status;
  const hasError = Boolean(
    status && (status.tcp.state === 'error' || status.udp.state === 'error' || status.ws.state === 'error')
  );
  const fresh = state.lastDataAt > 0 && Date.now() - state.lastDataAt < DATA_STALE_MS;

  let cls = 'dot';
  let label;
  if (fresh) {
    cls += ' ok';
    label = `Данные получены в ${formatTime(state.lastDataAt)}`;
  } else if (hasError) {
    cls += ' bad';
    label = 'Ошибка сети';
  } else {
    cls += ' warn';
    label = 'Данные не поступают';
  }
  els.dot.className = cls;
  els.dot.title = label;
}

/* --------------------------------------------------------------- настройки */

function openSettings() {
  const s = state.settings || {};
  els.inTcp.value = s.tcpPort ?? 9000;
  els.inUdp.value = s.udpPort ?? 9001;
  els.inWs.value = s.wsUrl ?? '';
  els.inOpacity.value = Math.round((s.opacity ?? 0.92) * 100);
  els.inTop.checked = Boolean(s.alwaysOnTop);
  els.settingsPanel.classList.remove('hidden');
}

function closeSettings() {
  els.settingsPanel.classList.add('hidden');
}

async function applyForm() {
  const patch = {
    tcpPort: Number(els.inTcp.value),
    udpPort: Number(els.inUdp.value),
    wsUrl: els.inWs.value.trim(),
    opacity: Number(els.inOpacity.value) / 100,
    alwaysOnTop: els.inTop.checked
  };
  state.settings = await window.widget.updateSettings(patch);
  closeSettings();
}

/* ------------------------------------------------------------------- старт */

document.getElementById('btnSettings').addEventListener('click', openSettings);
document.getElementById('btnClose').addEventListener('click', () => window.widget.close());
document.getElementById('btnMin').addEventListener('click', () => window.widget.minimize());
document.getElementById('btnApply').addEventListener('click', applyForm);
document.getElementById('btnCancel').addEventListener('click', closeSettings);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeSettings();
});

window.widget.onData(handleData);
window.widget.onStatus(handleStatus);
window.widget.onSettings((settings) => {
  state.settings = settings;
});

window.widget.getSettings().then((settings) => {
  if (settings) state.settings = settings;
});

// Периодическая проверка «свежести» данных (индикатор в заголовке)
setInterval(updateStatusDot, 1000);

// Перерисовка графиков при изменении размера окна
const cardObserver = new ResizeObserver(() => {
  for (const metric of state.metrics.values()) drawSparkline(metric);
});
cardObserver.observe(els.cards);
