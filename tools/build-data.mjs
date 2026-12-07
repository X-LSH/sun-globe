/**
 * build-data.mjs — 生成运行时数据（仅在需要更新数据源时运行）
 *
 * 输入（.tmp/ 下的原始下载件，由 README「数据更新」一节说明如何获取）：
 *   .tmp/package/countries-50m.json       world-atlas@2（Natural Earth 1:50m 派生的 TopoJSON）
 *   .tmp/cn.json                          阿里云 DataV.GeoAtlas 中国省级边界
 *   node_modules/all-the-cities/cities.pbf  GeoNames cities1000 的城市点
 *
 * 输出：
 *   public/data/world-countries.topo.json  世界国界（原样拷贝，未改几何）
 *   public/data/china-provinces.geo.json   中国省级边界（原样拷贝，未改几何）
 *   public/data/cities.json                城市点（坐标来自 GeoNames，自动解析，不手写）
 *   public/data/sources.json               数据来源与抓取日期清单（UI 直接展示）
 */
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CN_PROVINCE_CAPITALS, CN_CITIES, WORLD_CITIES } from './city-catalog.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const OUT_DIR = resolve(ROOT, 'public/data');
const TMP = resolve(ROOT, '.tmp');

const require = createRequire(resolve(ROOT, 'noop.js'));
const TODAY = new Date().toISOString().slice(0, 10);

mkdirSync(OUT_DIR, { recursive: true });

/* ---------------------------------------------------------------- 1. 世界国界 */
const worldSrc = resolve(TMP, 'package/countries-50m.json');
if (!existsSync(worldSrc)) throw new Error(`缺少 ${worldSrc}，见 README「数据更新」`);
copyFileSync(worldSrc, resolve(OUT_DIR, 'world-countries.topo.json'));

/* ---------------------------------------------------------------- 2. 中国省级边界 */
const cnSrc = resolve(TMP, 'cn.json');
if (!existsSync(cnSrc)) throw new Error(`缺少 ${cnSrc}，见 README「数据更新」`);
copyFileSync(cnSrc, resolve(OUT_DIR, 'china-provinces.geo.json'));

const cnGeo = JSON.parse(readFileSync(cnSrc, 'utf8'));
const provinces = cnGeo.features
  .filter((f) => f.properties.level === 'province')
  .map((f) => f.properties.name);
const dashLineCount = cnGeo.features.filter((f) => f.properties.adchar === 'JD').length;

/* ---------------------------------------------------------------- 3. 城市点 */
const allCities = require('all-the-cities');

const fold = (s) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** 归一化名称 → 城市数组 */
const index = new Map();
for (const city of allCities) {
  if (!city.name) continue;
  const key = fold(city.name);
  if (!key) continue;
  let bucket = index.get(key);
  if (!bucket) index.set(key, (bucket = []));
  bucket.push(city);
}

function resolveCity(en, variants, cc) {
  const names = [en, ...(variants || [])];
  for (const name of names) {
    const bucket = index.get(fold(name));
    if (!bucket) continue;
    const inCountry = bucket.filter((c) => c.country === cc);
    const pool = inCountry.length ? inCountry : bucket;
    if (!pool.length) continue;
    const best = pool.reduce((a, b) => (b.population > a.population ? b : a));
    return {
      name: best.name,
      geonameId: String(best.cityId),
      lat: Number(best.loc.coordinates[1].toFixed(4)),
      lon: Number(best.loc.coordinates[0].toFixed(4)),
      pop: Number(best.population) || 0,
      country: best.country,
      matchedAs: name,
    };
  }
  return null;
}

const cities = [];
const problems = [];

function addCity(zh, en, cc, opts, kind, extra = {}) {
  const hit = resolveCity(en, opts.variants, cc);
  if (!hit) {
    problems.push(`${zh} / ${en} (${cc})`);
    return;
  }
  const id = `${cc.toLowerCase()}-${fold(en).replace(/ /g, '-')}`;
  if (cities.some((c) => c.id === id)) {
    problems.push(`重复 id: ${id}`);
    return;
  }
  cities.push({
    id,
    zh,
    en: hit.name,
    lat: hit.lat,
    lon: hit.lon,
    kind,
    region: opts.province || '',
    country: opts.country || '中国',
    pop: hit.pop,
    geonameId: hit.geonameId,
    ...extra,
  });
  return hit;
}

for (const [zh, en, cc, opts] of CN_PROVINCE_CAPITALS) {
  addCity(zh, en, cc, opts, 'cn-prov', { country: '中国' });
}
for (const [zh, en, cc, opts] of CN_CITIES) {
  addCity(zh, en, cc, opts, 'cn-city', { country: '中国' });
}
for (const [zh, en, cc, opts] of WORLD_CITIES) {
  addCity(zh, en, cc, opts, opts.kind || 'city');
}

// 中国城市经纬度范围体检（防止把同名城市解析到别处）
const cnBad = cities.filter(
  (c) => c.kind.startsWith('cn') && (c.lat < 18 || c.lat > 54 || c.lon < 73 || c.lon > 136),
);
for (const c of cnBad) problems.push(`坐标越界: ${c.zh} ${c.lat},${c.lon}`);

// 省级行政区覆盖体检
const missingProv = provinces.filter((p) => !cities.some((c) => c.region === p));
for (const p of missingProv) problems.push(`缺省级中心点: ${p}`);

if (problems.length) {
  console.error(`\n✗ 数据构建失败，${problems.length} 项问题：`);
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}

writeFileSync(
  resolve(OUT_DIR, 'cities.json'),
  `${JSON.stringify({ generated: TODAY, count: cities.length, cities })}\n`,
);

/* ---------------------------------------------------------------- 4. 来源清单 */
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 16);

writeFileSync(
  resolve(OUT_DIR, 'sources.json'),
  `${JSON.stringify(
    {
      generated: TODAY,
      entries: [
        {
          id: 'natural-earth',
          name: '全球国界与海岸线',
          publisher: 'Natural Earth 1:50m Cultural Vectors（经 world-atlas 转 TopoJSON）',
          url: 'https://www.naturalearthdata.com/downloads/50m-cultural-vectors/',
          license: 'Public Domain（Natural Earth）',
          retrieved: '2026-12-07',
          file: 'world-countries.topo.json',
          checksum: sha256(resolve(OUT_DIR, 'world-countries.topo.json')),
          note: '中国、台湾、香港、澳门四个要素不在本图层绘制，改由 DataV 数据绘制，避免边界表述冲突。',
        },
        {
          id: 'datav-china',
          name: '中国省级行政区边界（34 个省级行政区 + 南海诸岛断续线）',
          publisher: '阿里云 DataV.GeoAtlas，依据民政部《中华人民共和国行政区划代码》标准区划',
          url: 'https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json',
          license: '阿里云 DataV.GeoAtlas 数据服务条款',
          retrieved: '2026-12-07',
          file: 'china-provinces.geo.json',
          checksum: sha256(resolve(OUT_DIR, 'china-provinces.geo.json')),
          note: `原始响应原样保存（未改几何、未改坐标系）。含 ${provinces.length} 个省级行政区与 ${dashLineCount} 组南海诸岛断续线。`,
        },
        {
          id: 'geonames',
          name: '城市坐标与人口',
          publisher: 'GeoNames cities1000（经 all-the-cities 打包）',
          url: 'https://download.geonames.org/export/dump/',
          license: 'CC BY 4.0（GeoNames）',
          retrieved: '2026-12-07',
          file: 'cities.json',
          checksum: sha256(resolve(OUT_DIR, 'cities.json')),
          note: `共 ${cities.length} 个城市点，坐标由 GeoNames 自动解析（不手写），中文名为人工对照。`,
        },
        {
          id: 'noaa',
          name: '太阳位置与日出日落算法',
          publisher: 'NOAA Global Monitoring Laboratory, Solar Calculator',
          url: 'https://gml.noaa.gov/grad/solcalc/calcdetails.html',
          license: '公有领域（美国政府作品）',
          retrieved: '2026-12-07',
          file: 'src/core/astro.js',
          checksum: '—',
          note: '赤纬、均时差、时角按 NOAA 文档逐项实现；日出日落改用步进 + 二分求根。',
        },
        {
          id: 'tzdata',
          name: '时区边界与时区规则',
          publisher: 'IANA tzdata（经 tz-lookup 6.1.25 与浏览器 Intl 时区数据库）',
          url: 'https://www.iana.org/time-zones',
          license: 'Public Domain / tz-lookup MIT',
          retrieved: '2026-12-07',
          file: 'vendor/tz-lookup.mjs',
          checksum: sha256(resolve(ROOT, 'vendor/tz-lookup.mjs')),
          note: '时区边界离线查询；夏令时偏移由浏览器内建 Intl 时区库计算。',
        },
      ],
    },
    null,
    2,
  )}\n`,
);

console.log(`✓ world-countries.topo.json`);
console.log(`✓ china-provinces.geo.json（${provinces.length} 省级 + ${dashLineCount} 断续线）`);
console.log(`✓ cities.json（${cities.length} 个城市点）`);
console.log(`✓ sources.json`);
console.log(
  `  cn-prov ${cities.filter((c) => c.kind === 'cn-prov').length} / cn-city ${
    cities.filter((c) => c.kind === 'cn-city').length
  } / capital ${cities.filter((c) => c.kind === 'capital').length} / city ${
    cities.filter((c) => c.kind === 'city').length
  }`,
);
