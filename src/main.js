/**
 * main.js — 应用装配：数据加载、时间状态、地点查询、界面联动
 */
import { GlobeView } from './render/globe.js';
import { prepareWorld, prepareChina, buildEarthTexture } from './render/earth.js';
import { LabelLayer } from './ui/labels.js';
import {
  subsolarPoint,
  sunTimes,
  solarElevation,
  solarAzimuth,
  solarPosition,
  elevationGeometric,
  julianDay,
} from './core/astro.js';
import * as tz from './core/timezone.js';
import { COUNTRY_NAMES_ZH } from './data/country-names-zh.js';
import { formatLatLon } from './core/geo.js';

const $ = (id) => document.getElementById(id);
const DEG = Math.PI / 180;

/* ------------------------------------------------------------------ 状态 */

const state = {
  live: true,
  rate: 1,
  base: Date.now(),
  anchor: performance.now(),
  selected: null,
  sun: null,
  sunKey: '',
  cities: [],
};

function simNow() {
  if (state.live && state.rate === 1) return Date.now();
  return state.base + (performance.now() - state.anchor) * state.rate;
}

function reanchor(nextBase, nextRate, live = false) {
  state.base = nextBase;
  state.anchor = performance.now();
  state.rate = nextRate;
  state.live = live;
  syncControls();
}

/* ------------------------------------------------------------------ 启动 */

async function boot() {
  const loaderText = $('loader-text');
  const step = (t) => {
    loaderText.textContent = t;
  };

  step('正在加载地理数据…');
  const fetchJson = async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
    return res.json();
  };

  let topo;
  let chinaGeo;
  let cityFile;
  let sources;
  try {
    [topo, chinaGeo, cityFile, sources] = await Promise.all([
      fetchJson('./data/world-countries.topo.json'),
      fetchJson('./data/china-provinces.geo.json'),
      fetchJson('./data/cities.json'),
      fetchJson('./data/sources.json'),
    ]);
  } catch (err) {
    loaderText.textContent = `数据加载失败：${err.message}`;
    throw err;
  }
  state.cities = cityFile.cities;

  step('正在解析国界与海岸线…');
  await frame();
  const world = prepareWorld(topo);
  const china = prepareChina(chinaGeo);

  step('正在绘制地球贴图…');
  await frame();
  const textureWidth = window.innerWidth < 900 ? 2048 : 4096;
  const texture = buildEarthTexture([...world.landPolygons, ...china.polygonGroups], textureWidth);

  const view = new GlobeView($('globe'), {
    onPick: (lon, lat, x, y) => pickAt(view, lon, lat, x, y),
  });
  view.onAfterRender = () => {
    updateLatitudeLabels(view);
    if (labels) labels.render(view, { distance: view.distance, sunDir: view.sunDirection });
  };

  step('正在生成球面网格…');
  await frame();
  view.setData({ world, china, cities: state.cities, texture });

  // 特殊纬线：按当年黄赤交角计算回归线与极圈
  const obliquity = solarPosition(julianDay(Date.now())).obliquity;
  const tropics = obliquity;
  const polarCircle = 90 - obliquity;
  state.tropics = tropics;
  view.setSpecialLatitudes([
    { lat: 0, color: '#9ecbe4', opacity: 0.4, name: '赤道' },
    { lat: tropics, color: '#7fd4c8', opacity: 0.3, dashed: true, dashSize: 0.02, gapSize: 0.018 },
    { lat: -tropics, color: '#7fd4c8', opacity: 0.3, dashed: true, dashSize: 0.02, gapSize: 0.018 },
    { lat: polarCircle, color: '#9ad6ff', opacity: 0.26, dashed: true, dashSize: 0.014, gapSize: 0.02 },
    { lat: -polarCircle, color: '#9ad6ff', opacity: 0.26, dashed: true, dashSize: 0.014, gapSize: 0.02 },
  ]);

  labels = new LabelLayer($('labels'));
  labels.avoid = [{ x: 0, y: 0, w: 340, h: 78 }];
  labels.avoid = [{ x: 0, y: 0, w: 340, h: 78 }];
  labels.resize(window.innerWidth, window.innerHeight);
  window.addEventListener('resize', () => labels.resize(window.innerWidth, window.innerHeight));

  buildLabels(world, china, state.cities, tropics, polarCircle);
  labels.setItems(labelItems);

  window.__globe = { view, world, china, texture, obliquity };
  window.__globe = { view, world, china, texture, obliquity };
  renderSources(sources);
  wireUI(view);
  syncControls();

  // 初始视角：太阳直射点偏东 48°，晨昏线落在视野内 42° 处，昼夜两侧都能看到
  const sun0 = subsolarPoint(simNow());
  view.azimuth = sun0.lon + 50;
  view.targetAzimuth = view.azimuth;
  view.elevation = Math.max(-30, Math.min(30, sun0.lat * 0.6));
  view.targetElevation = view.elevation;
  view.distance = 4.45;
  view.targetDistance = 4.45;
  view.dirty = true;

  // 默认选中北京
  const beijing = state.cities.find((c) => c.zh === '北京');
  if (beijing) selectCity(beijing, { fly: false });

  updateSun(view);
  view.dirty = true;

  $('loader').classList.add('is-hidden');
  window.__appReady = true;
}

const frame = () => new Promise((r) => requestAnimationFrame(() => r()));

/* ------------------------------------------------------------------ 标签 */

const labelItems = [];
const latItems = [];
let labels = null;
let sunLabel = null;

function buildLabels(world, china, cities, tropics, polarCircle) {
  const push = (item) => {
    labelItems.push(item);
    return item;
  };

  for (const c of world.labels) {
    const zh = COUNTRY_NAMES_ZH[c.name];
    if (!zh) continue;
    push({
      id: `country-${c.name}`,
      text: zh,
      lon: c.lon,
      lat: c.lat,
      kind: 'country',
      score: 55 + Math.min(20, Math.log10(c.area + 1) * 6),
    });
  }

  for (const p of china.labels) {
    push({
      id: `prov-${p.adcode}`,
      text: p.name,
      lon: p.lon,
      lat: p.lat,
      kind: 'province',
      score: 44,
      maxDistance: 3.45,
    });
  }

  for (const c of cities) {
    push({
      id: c.id,
      text: c.zh,
      lon: c.lon,
      lat: c.lat,
      kind: c.kind,
      score: { 'cn-prov': 62, capital: 58, 'cn-city': 46, city: 34 }[c.kind] || 34,
      maxDistance: c.kind === 'city' ? 2.45 : c.kind === 'cn-city' ? 2.7 : 4.6,
    });
  }

  const lats = [
    { lat: 0, text: '赤道 0°' },
    { lat: tropics, text: `北回归线 ${tropics.toFixed(2)}°N` },
    { lat: -tropics, text: `南回归线 ${tropics.toFixed(2)}°S` },
    { lat: polarCircle, text: `北极圈 ${polarCircle.toFixed(2)}°N` },
    { lat: -polarCircle, text: `南极圈 ${polarCircle.toFixed(2)}°S` },
  ];
  sunLabel = push({
    id: 'sun-point',
    text: '太阳直射点',
    lon: 0,
    lat: 0,
    kind: 'lat',
    score: 90,
  });

  for (const l of lats) {
    latItems.push(
      push({
        id: `lat-${l.lat}`,
        text: l.text,
        lon: 0,
        lat: l.lat,
        kind: 'lat',
        score: 72,
      }),
    );
  }
}

function updateLatitudeLabels(view) {
  const snapped = Math.round(view.azimuth / 45) * 45;
  for (const item of latItems) item.lon = snapped;
  if (sunLabel && state.sunPoint) {
    sunLabel.lon = state.sunPoint.lon;
    sunLabel.lat = state.sunPoint.lat;
  }
}

/* ------------------------------------------------------------------ 选择 */

function cityScreenNear(view, x, y) {
  let best = null;
  let bestDist = 18;
  for (const c of state.cities) {
    if (!view.isFacing(c.lon, c.lat)) continue;
    const p = view.project(c.lon, c.lat);
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return best;
}

function pickAt(view, lon, lat, sx, sy) {
  // 先按屏幕距离吸附到看得见的城市点，再退化为自由坐标
  const near = cityScreenNear(view, sx, sy);
  if (near) {
    selectCity(near, { fly: false });
    return;
  }
  selectCity(
    {
      id: `free-${lon.toFixed(2)}-${lat.toFixed(2)}`,
      zh: formatLatLon(lat, lon),
      en: '',
      lon,
      lat,
      kind: 'free',
      region: '自由选取位置',
      country: '',
    },
    { fly: false },
  );
}

function selectCity(target, { fly = false } = {}) {
  const zone = target.zone || tz.zoneFor(target.lon, target.lat);
  state.selected = { ...target, zone };
  state.sunKey = '';
  const view = state.view;
  if (view) {
    view.setSelected(target);
    if (fly) view.flyTo(target.lon, target.lat, Math.min(view.targetDistance, 1.9));
  }
  if (labels) labels.selectedId = target.id;
  $('btn-locate').hidden = false;
  updatePlaceCard(true);
}

/* ------------------------------------------------------------------ 面板 */

const PLACE_LABELS = {
  'cn-prov': '省级行政中心',
  'cn-city': '中国主要城市',
  capital: '首都',
  city: '重要城市',
  free: '自由选取位置',
};

function updatePlaceCard(force = false) {
  const sel = state.selected;
  if (!sel) return;
  const ms = simNow();
  const zone = sel.zone;
  const p = tz.localParts(ms, zone);

  $('place-name').textContent = sel.zh;
  const regionBits = [sel.region, sel.country].filter(Boolean);
  const kindLabel = PLACE_LABELS[sel.kind] || '';
  $('place-region').textContent = [
    regionBits.join(' · '),
    formatLatLon(sel.lat, sel.lon),
    kindLabel,
  ]
    .filter(Boolean)
    .join(' · ');

  $('local-time').textContent = `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
  $('local-seconds').textContent = `:${String(p.second).padStart(2, '0')}`;
  $('local-date').textContent = `${p.year} 年 ${p.month} 月 ${p.day} 日 ${tz.weekdayLabel(p.weekday)}`;
  $('local-zone').textContent = `${zone} · ${tz.offsetLabel(p.offsetMinutes)}`;

  const key = `${zone}|${p.year}-${p.month}-${p.day}|${sel.lat.toFixed(3)},${sel.lon.toFixed(3)}`;
  if (force || key !== state.sunKey) {
    state.sunKey = key;
    state.sun = sunTimes({ year: p.year, month: p.month, day: p.day }, sel.lat, sel.lon);
  }
  const sun = state.sun;

  const fmt = (v) => (v == null ? '—' : tz.formatClock(v, zone));
  const polar = sun.polar;
  $('sun-rise').textContent = polar === 'midnight-sun' ? '极昼' : polar === 'polar-night' ? '极夜' : fmt(sun.sunrise);
  $('sun-set').textContent = polar === 'midnight-sun' ? '极昼' : polar === 'polar-night' ? '极夜' : fmt(sun.sunset);
  $('sun-length').textContent =
    polar === 'midnight-sun' ? '24 小时' : polar === 'polar-night' ? '0 小时' : tz.formatDuration(sun.dayLength);
  $('sun-noon').textContent = fmt(sun.solarNoon);

  const range = (a, b) => (a == null || b == null ? '—' : `${fmt(a)} / ${fmt(b)}`);
  $('tw-civil').textContent = range(sun.civilDawn, sun.civilDusk);
  $('tw-nautical').textContent = range(sun.nauticalDawn, sun.nauticalDusk);

  const alt = solarElevation(ms, sel.lat, sel.lon);
  const az = solarAzimuth(ms, sel.lat, sel.lon);
  $('sun-alt').textContent = `${alt >= 0 ? '+' : ''}${alt.toFixed(1)}°${
    alt > 0.5 ? '（白昼）' : alt > -6 ? '（晨昏）' : '（夜间）'
  }`;
  $('sun-az').textContent = `${az.toFixed(0)}° ${compass(az)}`;

  const note = $('place-note');
  if (polar) {
    note.hidden = false;
    note.textContent =
      polar === 'midnight-sun'
        ? '该日太阳终日位于地平线以上，没有日出与日落。'
        : '该日太阳终日位于地平线以下，没有日出与日落。';
  } else if (zone === 'Asia/Urumqi') {
    note.hidden = false;
    note.textContent =
      '新疆地区官方统一使用北京时间（UTC+8），本面板显示 tzdata 的 Asia/Urumqi 地方时（UTC+6）；日出日落时刻为当地时间，与官方时间相差 2 小时。';
  } else {
    note.hidden = true;
  }
}

const COMPASS = ['北', '东北偏北', '东北', '东北偏东', '东', '东南偏东', '东南', '东南偏南', '南', '西南偏南', '西南', '西南偏西', '西', '西北偏西', '西北', '西北偏北'];

function compass(deg) {
  const norm = (((deg % 360) + 360) % 360) / 22.5;
  return COMPASS[Math.round(norm) % 16];
}

/* ------------------------------------------------------------------ 太阳 */

function updateSun(view) {
  const ms = simNow();
  const sun = subsolarPoint(ms);
  view.setSun(sun);
  state.sunPoint = sun;
}

/* ------------------------------------------------------------------ 搜索 */

function normalize(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function searchCities(query) {
  const q = query.trim();
  if (!q) return [];
  const ql = normalize(q);
  const out = [];
  for (const c of state.cities) {
    const zh = c.zh;
    const en = normalize(c.en);
    const region = normalize(c.region || '');
    const country = normalize(c.country || '');
    let score = -1;
    if (zh === q) score = 120;
    else if (zh.startsWith(q)) score = 90;
    else if (zh.includes(q)) score = 70;
    else if (en === ql) score = 100;
    else if (en.startsWith(ql)) score = 80;
    else if (en.includes(ql)) score = 50;
    else if (region.includes(ql) || country.includes(ql)) score = 25;
    if (score < 0) continue;
    score += { 'cn-prov': 9, capital: 8, 'cn-city': 6, city: 4 }[c.kind] || 0;
    score += Math.log10(Math.max(c.pop, 1));
    out.push([score, c]);
  }
  out.sort((a, b) => b[0] - a[0]);
  return out.slice(0, 8).map((x) => x[1]);
}

function renderSearchResults(list, activeIndex) {
  const ul = $('search-results');
  ul.innerHTML = '';
  if (!list.length) {
    ul.hidden = true;
    $('search').setAttribute('aria-expanded', 'false');
    return;
  }
  list.forEach((c, i) => {
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', String(i === activeIndex));
    li.dataset.index = String(i);
    const name = document.createElement('span');
    name.className = 'res-name';
    name.textContent = c.zh;
    const meta = document.createElement('span');
    meta.className = 'res-meta';
    meta.textContent = [c.region || c.country, `${c.lat.toFixed(2)}, ${c.lon.toFixed(2)}`]
      .filter(Boolean)
      .join(' · ');
    li.append(name, meta);
    li.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      chooseResult(c);
    });
    ul.append(li);
  });
  ul.hidden = false;
  $('search').setAttribute('aria-expanded', 'true');
}

let searchList = [];
let searchIndex = -1;

function chooseResult(city) {
  $('search-results').hidden = true;
  $('search').setAttribute('aria-expanded', 'false');
  $('search').value = '';
  searchList = [];
  searchIndex = -1;
  selectCity(city, { fly: true });
}

/* ------------------------------------------------------------------ 控件 */

function syncControls() {
  const btn = $('btn-live');
  btn.classList.toggle('is-on', state.live);
  btn.setAttribute('aria-pressed', String(state.live));

  document.querySelectorAll('[data-speed]').forEach((b) => {
    b.classList.toggle('is-on', Number(b.dataset.speed) === state.rate);
  });

  const ms = simNow();
  const d = new Date(ms);
  $('date-input').value = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
    d.getUTCDate(),
  ).padStart(2, '0')}`;
  $('time-range').value = String(d.getUTCHours() * 60 + d.getUTCMinutes());
}

function wireUI(view) {
  state.view = view;

  const live = $('btn-live');
  live.addEventListener('click', () => {
    reanchor(Date.now(), 1, true);
    updateSun(view);
  });

  document.querySelectorAll('[data-speed]').forEach((b) => {
    b.addEventListener('click', () => {
      const rate = Number(b.dataset.speed);
      const now = simNow();
      reanchor(now, rate, false);
      updateSun(view);
    });
  });

  document.querySelectorAll('[data-day]').forEach((b) => {
    b.addEventListener('click', () => {
      const next = simNow() + Number(b.dataset.day) * 86400000;
      reanchor(next, 0, false);
      updateSun(view);
      updatePlaceCard(true);
    });
  });

  $('date-input').addEventListener('change', (e) => {
    const [y, m, d] = e.target.value.split('-').map(Number);
    if (!y) return;
    const cur = new Date(simNow());
    const ms = Date.UTC(y, m - 1, d, cur.getUTCHours(), cur.getUTCMinutes());
    reanchor(ms, 0, false);
    updateSun(view);
    updatePlaceCard(true);
  });

  $('time-range').addEventListener('input', (e) => {
    const minutes = Number(e.target.value);
    const cur = new Date(simNow());
    const ms = Date.UTC(cur.getUTCFullYear(), cur.getUTCMonth(), cur.getUTCDate(), 0, 0) + minutes * 60000;
    reanchor(ms, 0, false);
    updateSun(view);
    $('utc-time').textContent = clockUtc(ms);
    updatePlaceCard(true);
  });

  $('toggle-rotate').addEventListener('change', (e) => {
    view.autoRotate = e.target.checked;
    view.dirty = true;
  });

  $('btn-locate').addEventListener('click', () => {
    const sel = state.selected;
    if (sel) view.flyTo(sel.lon, sel.lat, 1.9);
  });

  const input = $('search');
  input.addEventListener('input', () => {
    searchList = searchCities(input.value);
    searchIndex = searchList.length ? 0 : -1;
    renderSearchResults(searchList, searchIndex);
  });
  input.addEventListener('keydown', (e) => {
    if (!searchList.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      searchIndex = (searchIndex + 1) % searchList.length;
      renderSearchResults(searchList, searchIndex);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      searchIndex = (searchIndex - 1 + searchList.length) % searchList.length;
      renderSearchResults(searchList, searchIndex);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const pick = searchList[searchIndex] || searchList[0];
      if (pick) chooseResult(pick);
    } else if (e.key === 'Escape') {
      $('search-results').hidden = true;
      $('search').setAttribute('aria-expanded', 'false');
    }
  });
  input.addEventListener('blur', () => {
    setTimeout(() => {
      $('search-results').hidden = true;
      $('search').setAttribute('aria-expanded', 'false');
    }, 120);
  });

  // 每 200ms 刷新读数
  setInterval(() => {
    const ms = simNow();
    $('utc-time').textContent = clockUtc(ms);
    $('utc-date').textContent = `${ms ? new Date(ms).toISOString().slice(0, 10) : ''}`;
    if (!state.selected) return;
    updatePlaceCard(false);
    const d = new Date(ms);
    const cur = $('date-input').value;
    const nextDate = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
      d.getUTCDate(),
    ).padStart(2, '0')}`;
    if (cur !== nextDate) $('date-input').value = nextDate;
    $('time-range').value = String(d.getUTCHours() * 60 + d.getUTCMinutes());
  }, 200);
}

function clockUtc(ms) {
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}:${String(
    d.getUTCSeconds(),
  ).padStart(2, '0')}`;
}

/* ------------------------------------------------------------------ 来源 */

function renderSources(sources) {
  $('sources-date').textContent = sources.generated;
  const host = $('sources-list');
  host.innerHTML = '';
  for (const e of sources.entries) {
    const div = document.createElement('div');
    div.className = 'src-item';
    const h = document.createElement('h4');
    h.textContent = e.name;
    const p1 = document.createElement('p');
    p1.textContent = `${e.publisher} · ${e.license} · 取用 ${e.retrieved}`;
    const p2 = document.createElement('p');
    const a = document.createElement('a');
    a.href = e.url;
    a.target = '_blank';
    a.rel = 'noreferrer noopener';
    a.textContent = e.url;
    p2.append(a);
    const p3 = document.createElement('p');
    p3.textContent = e.note || '';
    div.append(h, p1, p2, p3);
    host.append(div);
  }
}

/* ------------------------------------------------------------------ 主循环 */

function tick() {
  const view = state.view;
  if (!view) return;
  const ms = simNow();
  const interval = state.rate > 1 ? 32 : 1000;
  if (!state.lastSun || Math.abs(ms - state.lastSun) > interval) {
    state.lastSun = ms;
    updateSun(view);
  }
  requestAnimationFrame(tick);
}

boot().then(() => {
  requestAnimationFrame(tick);
});

/* 供冒烟测试读取 */
window.__sunGlobe = {
  state,
  simNow,
  get view() {
    return state.view;
  },
  get view() {
    return state.view;
  },
  sunTimes,
  elevationGeometric,
  solarElevation,
  subsolarPoint,
  zoneFor: tz.zoneFor,
  selectCity,
  searchCities,
};
