/**
 * 时区与本地时间测试
 *
 * 依赖浏览器/Node 内置 IANA 时区库（Intl），以及 tz-lookup 的离线时区边界。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  zoneFor,
  localParts,
  localDate,
  offsetLabel,
  formatClock,
  formatDuration,
  wallToUtc,
  weekdayLabel,
  polarLabel,
} from '../src/core/timezone.js';

test('经度 → 时区（离线边界库）', () => {
  assert.equal(zoneFor(116.4074, 39.9042), 'Asia/Shanghai');
  assert.equal(zoneFor(-74.006, 40.7128), 'America/New_York');
  assert.equal(zoneFor(151.2093, -33.8688), 'Australia/Sydney');
  assert.equal(zoneFor(-0.1278, 51.5074), 'Europe/London');
  assert.equal(zoneFor(139.6917, 35.6895), 'Asia/Tokyo');
  assert.equal(zoneFor(-58.3816, -34.6037), 'America/Argentina/Buenos_Aires');
  // 太平洋中部无夏令时的固定偏移区
  assert.ok(zoneFor(-140, 0).startsWith('Etc/GMT'));
});

test('本地墙上时间与 UTC 偏移', () => {
  // 2026-06-21T00:00Z → 北京 08:00 (+08:00，无夏令时)
  const bj = localParts(Date.parse('2026-06-21T00:00:00Z'), 'Asia/Shanghai');
  assert.deepEqual(
    { y: bj.year, m: bj.month, d: bj.day, h: bj.hour, min: bj.minute },
    { y: 2026, m: 6, d: 21, h: 8, min: 0 },
  );
  assert.equal(bj.offsetMinutes, 480);

  // 纽约 1 月为 EST（−05:00）
  const nyWinter = localParts(Date.parse('2026-01-15T00:00:00Z'), 'America/New_York');
  assert.equal(nyWinter.hour, 19);
  assert.equal(nyWinter.day, 14);
  assert.equal(nyWinter.offsetMinutes, -300);

  // 纽约 7 月为 EDT（−04:00）
  const nySummer = localParts(Date.parse('2026-07-15T00:00:00Z'), 'America/New_York');
  assert.equal(nySummer.hour, 20);
  assert.equal(nySummer.offsetMinutes, -240);

  // 伦敦 7 月为 BST（+01:00）
  const london = localParts(Date.parse('2026-07-15T00:00:00Z'), 'Europe/London');
  assert.equal(london.offsetMinutes, 60);
  assert.equal(london.hour, 1);

  // 悉尼 1 月为 AEDT（+11:00）
  const sydney = localParts(Date.parse('2026-01-15T00:00:00Z'), 'Australia/Sydney');
  assert.equal(sydney.offsetMinutes, 660);
});

test('偏移标签与时钟格式化', () => {
  assert.equal(offsetLabel(480), 'UTC+08:00');
  assert.equal(offsetLabel(-300), 'UTC-05:00');
  assert.equal(offsetLabel(330), 'UTC+05:30');
  assert.equal(offsetLabel(0), 'UTC+00:00');
  assert.equal(formatClock(Date.parse('2026-06-21T00:00:00Z'), 'Asia/Shanghai'), '08:00');
  assert.equal(formatClock(Date.parse('2026-06-21T00:00:07Z'), 'Asia/Shanghai', { seconds: true }), '08:00:07');
});

test('当地日历日与周几', () => {
  const d = localDate(Date.parse('2026-06-20T20:45:00Z'), 'Asia/Shanghai');
  assert.deepEqual(d, { year: 2026, month: 6, day: 21 });
  const p = localParts(Date.parse('2026-06-20T20:45:00Z'), 'Asia/Shanghai');
  assert.equal(p.weekday, 0, '2026-06-21 是周日');
  assert.equal(weekdayLabel(p.weekday), '周日');
});

test('墙上时间 → UTC 毫秒（跨时区回填）', () => {
  const ms = wallToUtc({ year: 2026, month: 6, day: 21, hour: 8, minute: 0 }, 'Asia/Shanghai');
  assert.equal(new Date(ms).toISOString(), '2026-06-21T00:00:00.000Z');
  const ny = wallToUtc({ year: 2026, month: 1, day: 14, hour: 19, minute: 0 }, 'America/New_York');
  assert.equal(new Date(ny).toISOString(), '2026-01-15T00:00:00.000Z');
});

test('时长格式化', () => {
  assert.equal(formatDuration(15 * 3600), '15 小时 00 分');
  assert.equal(formatDuration(9 * 3600 + 38 * 60), '9 小时 38 分');
  assert.equal(formatDuration(null), '—');
});

test('极昼极夜文案', () => {
  assert.equal(polarLabel('midnight-sun'), '极昼（太阳终日不落）');
  assert.equal(polarLabel('polar-night'), '极夜（太阳终日不升）');
  assert.equal(polarLabel(null), '');
});
