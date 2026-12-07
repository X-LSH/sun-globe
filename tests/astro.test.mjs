/**
 * 天文算法测试
 *
 * 参考值来源：tests/fixtures/reference-sun.json
 *   —— 由 tools/fetch-reference.mjs 从 api.sunrise-sunset.org（公开实现 NOAA 太阳位置算法）抓取，
 *      逐条写入夹具，测试本身不联网。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  sunTimes,
  subsolarPoint,
  solarPosition,
  solarElevation,
  elevationGeometric,
  solarAzimuth,
  terminatorPoints,
  julianDay,
  norm180,
} from '../src/core/astro.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/reference-sun.json'), 'utf8'));

const TOL_SECONDS = 90;

test('日出/日落/太阳正午与 NOAA 参考值偏差 ≤ 90 秒', () => {
  let worst = { d: 0, id: '' };
  for (const c of fixture.cases) {
    if (!c.sunrise || !c.sunset) continue; // 极昼极夜由下一条用例覆盖
    const [year, month, day] = c.date.split('-').map(Number);
    const t = sunTimes({ year, month, day }, c.lat, c.lon);
    for (const key of ['sunrise', 'sunset', 'solarNoon']) {
      const d = Math.abs(t[key] - c[key]) / 1000;
      if (d > worst.d) worst = { d, id: `${c.id}:${key}` };
    }
    assert.ok(
      Math.abs(t.sunrise - c.sunrise) / 1000 <= TOL_SECONDS,
      `${c.id} 日出偏差 ${((t.sunrise - c.sunrise) / 1000).toFixed(1)}s`,
    );
    assert.ok(
      Math.abs(t.sunset - c.sunset) / 1000 <= TOL_SECONDS,
      `${c.id} 日落偏差 ${((t.sunset - c.sunset) / 1000).toFixed(1)}s`,
    );
  }
  assert.ok(worst.d <= TOL_SECONDS, `最大偏差 ${worst.d.toFixed(1)}s @ ${worst.id}`);
});

test('民用晨昏蒙影与参考值偏差 ≤ 120 秒', () => {
  for (const c of fixture.cases) {
    if (!c.civilDawn || !c.civilDusk) continue;
    const [year, month, day] = c.date.split('-').map(Number);
    const t = sunTimes({ year, month, day }, c.lat, c.lon);
    if (t.civilDawn == null) continue;
    assert.ok(Math.abs(t.civilDawn - c.civilDawn) / 1000 <= 120, `${c.id} 民用晨光`);
    assert.ok(Math.abs(t.civilDusk - c.civilDusk) / 1000 <= 120, `${c.id} 民用暮光`);
  }
});

test('极昼与极夜判定正确', () => {
  const tromsoSummer = sunTimes({ year: 2026, month: 6, day: 21 }, 69.6492, 18.9553);
  assert.equal(tromsoSummer.polar, 'midnight-sun');
  assert.equal(tromsoSummer.sunrise, null);

  const tromsoWinter = sunTimes({ year: 2026, month: 12, day: 21 }, 69.6492, 18.9553);
  assert.equal(tromsoWinter.polar, 'polar-night');

  const mcmurdo = sunTimes({ year: 2026, month: 12, day: 21 }, -77.8419, 166.6863);
  assert.equal(mcmurdo.polar, 'midnight-sun');

  const beijing = sunTimes({ year: 2026, month: 6, day: 21 }, 39.9042, 116.4074);
  assert.equal(beijing.polar, null);
});

test('日出/日落时刻正好落在视地平线（−0.833°）上', () => {
  const cases = [
    [39.9042, 116.4074, 2026, 6, 21],
    [-33.8688, 151.2093, 2026, 1, 15],
    [51.5074, -0.1278, 2026, 3, 20],
    [64.1466, -21.9426, 2026, 6, 21],
    [-1.2921, 36.8219, 2026, 4, 10],
  ];
  for (const [lat, lon, year, month, day] of cases) {
    const t = sunTimes({ year, month, day }, lat, lon);
    if (t.sunrise == null) continue;
    assert.ok(
      Math.abs(elevationGeometric(t.sunrise, lat, lon) + 0.833) < 0.02,
      `${lat},${lon} 日出高度角偏差`,
    );
    assert.ok(
      Math.abs(elevationGeometric(t.sunset, lat, lon) + 0.833) < 0.02,
      `${lat},${lon} 日落高度角偏差`,
    );
  }
});

test('太阳直射点在至点与分点的位置正确', () => {
  // 2026 年夏至：太阳直射北回归线附近
  const solstice = subsolarPoint(Date.parse('2026-06-21T12:00:00Z'));
  assert.ok(Math.abs(solstice.lat - 23.44) < 0.05, `夏至赤纬 ${solstice.lat}`);
  assert.ok(Math.abs(solstice.lon - 0.5) < 2, `夏至直射经度 ${solstice.lon}`);

  // 2026 年冬至
  const winter = subsolarPoint(Date.parse('2026-12-21T12:00:00Z'));
  assert.ok(Math.abs(winter.lat + 23.44) < 0.05, `冬至赤纬 ${winter.lat}`);

  // 2026 年春分（官方时刻 2026-03-20 14:46 UTC）：赤纬应近似 0
  const equinox = subsolarPoint(Date.parse('2026-03-20T14:46:00Z'));
  assert.ok(Math.abs(equinox.lat) < 0.02, `分点赤纬 ${equinox.lat}`);
});

test('均时差在年内极值附近符合已知范围', () => {
  // 均时差年内约 −14.2 ~ +16.4 分钟
  const samples = [];
  for (let day = 0; day < 365; day += 1) {
    const ms = Date.parse('2026-01-01T12:00:00Z') + day * 86400000;
    samples.push(solarPosition(julianDay(ms)).eqTime);
  }
  const min = Math.min(...samples);
  const max = Math.max(...samples);
  assert.ok(min > -15 && min < -13, `均时差最小 ${min.toFixed(2)}`);
  assert.ok(max > 15 && max < 17, `均时差最大 ${max.toFixed(2)}`);
});

test('晨昏线上各点的几何高度角为 0', () => {
  const ms = Date.parse('2026-05-15T03:20:00Z');
  for (const p of terminatorPoints(ms, 72)) {
    const e = elevationGeometric(ms, p.lat, p.lon);
    assert.ok(Math.abs(e) < 0.35, `晨昏线点 ${p.lat.toFixed(2)},${p.lon.toFixed(2)} 高度角 ${e.toFixed(3)}`);
  }
});

test('太阳方位角：正午偏南、日出自东向西推进', () => {
  const lat = 39.9042;
  const lon = 116.4074;
  const t = sunTimes({ year: 2026, month: 6, day: 21 }, lat, lon);
  const noonAz = solarAzimuth(t.solarNoon, lat, lon);
  assert.ok(noonAz > 150 && noonAz < 210, `正午方位角 ${noonAz}`); // 北半球夏季正午偏南
  const riseAz = solarAzimuth(t.sunrise, lat, lon);
  const setAz = solarAzimuth(t.sunset, lat, lon);
  assert.ok(riseAz > 20 && riseAz < 100, `日出自东北 ${riseAz}`);
  assert.ok(setAz > 260 && setAz < 340, `日落自西北 ${setAz}`);
});

test('太阳高度角随时间呈现单峰形态', () => {
  const lat = -33.8688;
  const lon = 151.2093;
  const t = sunTimes({ year: 2026, month: 1, day: 15 }, lat, lon);
  const alt = (ms) => solarElevation(ms, lat, lon);
  assert.ok(alt(t.solarNoon) > 70, '悉尼夏季正午高度角应 > 70°');
  assert.ok(alt(t.sunrise) < alt(t.solarNoon) && alt(t.sunset) < alt(t.solarNoon));
  assert.ok(alt(t.solarNoon - 6 * 3600000) < alt(t.solarNoon));
});

test('白昼长度随季节变化的方向正确', () => {
  const lat = 39.9;
  const lon = 116.4;
  const summer = sunTimes({ year: 2026, month: 6, day: 21 }, lat, lon).dayLength;
  const winter = sunTimes({ year: 2026, month: 12, day: 21 }, lat, lon).dayLength;
  assert.ok(summer > 14.5 * 3600 && summer < 15.5 * 3600, `夏至白昼 ${summer}`);
  assert.ok(winter > 9 * 3600 && winter < 10 * 3600, `冬至白昼 ${winter}`);
  assert.ok(summer - winter > 4 * 3600);
});

test('太阳直射点处高度角为 90°（几何自洽）', () => {
  for (const iso of ['2026-01-05T00:00:00Z', '2026-08-01T06:30:00Z', '2026-11-11T18:45:00Z']) {
    const ms = Date.parse(iso);
    const s = subsolarPoint(ms);
    const e = elevationGeometric(ms, s.lat, s.lon);
    assert.ok(Math.abs(90 - e) < 0.4, `${iso} 直射点高度角 ${e.toFixed(2)}°`);
  }
});

test('norm180 归一化正确', () => {
  assert.equal(norm180(0), 0);
  assert.equal(norm180(181), -179);
  assert.equal(norm180(-181), 179);
  assert.equal(norm180(360), 0);
});
