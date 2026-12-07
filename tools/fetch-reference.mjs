/**
 * fetch-reference.mjs — 生成天文参考值夹具（需联网，仅在需要更新夹具时运行）
 *
 * 参考实现：https://api.sunrise-sunset.org （公开实现 NOAA 太阳位置算法）
 * 输出：tests/fixtures/reference-sun.json （含抓取日期与来源，供离线单测使用）
 *
 * 用法：node tools/fetch-reference.mjs
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(__dirname, '../tests/fixtures/reference-sun.json');

const CASES = [
  { id: 'beijing-summer', name: '北京', lat: 39.9042, lon: 116.4074, date: '2026-06-21' },
  { id: 'beijing-winter', name: '北京', lat: 39.9042, lon: 116.4074, date: '2026-12-21' },
  { id: 'london-equinox', name: '伦敦', lat: 51.5074, lon: -0.1278, date: '2026-03-20' },
  { id: 'newyork-sept', name: '纽约', lat: 40.7128, lon: -74.006, date: '2026-09-23' },
  { id: 'sydney-jan', name: '悉尼', lat: -33.8688, lon: 151.2093, date: '2026-01-15' },
  { id: 'reykjavik-summer', name: '雷克雅未克', lat: 64.1466, lon: -21.9426, date: '2026-06-21' },
  { id: 'nairobi-apr', name: '内罗毕', lat: -1.2921, lon: 36.8219, date: '2026-04-10' },
  { id: 'ushuaia-jul', name: '乌斯怀亚', lat: -54.8019, lon: -68.303, date: '2026-07-01' },
  { id: 'honolulu-may', name: '檀香山', lat: 21.3069, lon: -157.8583, date: '2026-05-05' },
  { id: 'nuuk-feb', name: '努克', lat: 64.1814, lon: -51.6941, date: '2026-02-01' },
  { id: 'singapore-aug', name: '新加坡', lat: 1.3521, lon: 103.8198, date: '2026-08-09' },
  { id: 'cairo-oct', name: '开罗', lat: 30.0444, lon: 31.2357, date: '2026-10-01' },
  { id: 'quito-jun', name: '基多', lat: -0.1807, lon: -78.4678, date: '2026-06-21' },
  { id: 'tromso-summer', name: '特罗姆瑟', lat: 69.6492, lon: 18.9553, date: '2026-06-21' },
  { id: 'tromso-winter', name: '特罗姆瑟', lat: 69.6492, lon: 18.9553, date: '2026-12-21' },
  { id: 'mcmurdo-summer', name: '麦克默多站', lat: -77.8419, lon: 166.6863, date: '2026-12-21' },
  { id: 'urumqi-jun', name: '乌鲁木齐', lat: 43.8256, lon: 87.6168, date: '2026-06-21' },
  { id: 'lhasa-jan', name: '拉萨', lat: 29.652, lon: 91.1721, date: '2026-01-01' },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchCase(c) {
  const url = `https://api.sunrise-sunset.org/json?lat=${c.lat}&lng=${c.lon}&date=${c.date}&formatted=0`;
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const body = await res.json();
  if (body.status !== 'OK') throw new Error(`bad status ${JSON.stringify(body)}`);
  const r = body.results;
  const toMs = (s) => (s ? Date.parse(s) : null);
  return {
    ...c,
    sunrise: toMs(r.sunrise),
    sunset: toMs(r.sunset),
    solarNoon: toMs(r.solar_noon),
    civilDawn: toMs(r.civil_twilight_begin),
    civilDusk: toMs(r.civil_twilight_end),
    nauticalDawn: toMs(r.nautical_twilight_begin),
    nauticalDusk: toMs(r.nautical_twilight_end),
    astroDawn: toMs(r.astronomical_twilight_begin),
    astroDusk: toMs(r.astronomical_twilight_end),
  };
}

const out = [];
for (const c of CASES) {
  try {
    const row = await fetchCase(c);
    out.push(row);
    process.stdout.write(`ok   ${c.id}\n`);
  } catch (err) {
    out.push({ ...c, error: String(err) });
    process.stdout.write(`FAIL ${c.id}: ${err}\n`);
  }
  await sleep(600);
}

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(
  OUT,
  `${JSON.stringify(
    {
      source: 'https://api.sunrise-sunset.org/json (NOAA solar position algorithm)',
      fetchedAt: new Date().toISOString().slice(0, 10),
      note: '参考值单位 epoch ms (UTC)。极昼/极夜时 API 返回的日出日落值无效，测试中另行断言 polar 标志。',
      cases: out,
    },
    null,
    2,
  )}\n`,
);
process.stdout.write(`\nwrote ${OUT}\n`);
