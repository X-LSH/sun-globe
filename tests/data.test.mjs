/**
 * 数据完整性测试 —— 校验仓库内数据文件与权威来源的一致性约束
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { pointInRing } from '../src/core/geo.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (p) => JSON.parse(readFileSync(resolve(__dirname, '..', p), 'utf8'));

const cities = read('data/cities.json');
const china = read('data/china-provinces.geo.json');
const sources = read('data/sources.json');

const CN_BBOX = { minLon: 73, maxLon: 136, minLat: 3, maxLat: 54 };

test('城市点数量与分类符合预期', () => {
  assert.equal(cities.count, cities.cities.length);
  assert.ok(cities.cities.length >= 200, `城市数 ${cities.cities.length}`);
  const byKind = {};
  for (const c of cities.cities) byKind[c.kind] = (byKind[c.kind] || 0) + 1;
  assert.equal(byKind['cn-prov'], 34, '34 个省级行政区中心');
  assert.ok(byKind['cn-city'] >= 20, `中国主要城市 ${byKind['cn-city']}`);
  assert.ok(byKind.capital >= 100, `各国首都 ${byKind.capital}`);
  assert.ok(byKind.city >= 30, `国际城市 ${byKind.city}`);
});

test('每个城市都有合法坐标与唯一 id', () => {
  const ids = new Set();
  for (const c of cities.cities) {
    assert.ok(Number.isFinite(c.lat) && c.lat >= -90 && c.lat <= 90, `${c.zh} 纬度 ${c.lat}`);
    assert.ok(Number.isFinite(c.lon) && c.lon >= -180 && c.lon <= 180, `${c.zh} 经度 ${c.lon}`);
    assert.ok(c.zh && c.en, `${c.id} 缺少名称`);
    assert.ok(!ids.has(c.id), `重复 id ${c.id}`);
    ids.add(c.id);
    assert.ok(/^\d+$/.test(c.geonameId), `${c.zh} 缺少 GeoNames id`);
  }
});

test('中国城市落在国境范围内', () => {
  for (const c of cities.cities.filter((x) => x.kind.startsWith('cn'))) {
    assert.ok(
      c.lon >= CN_BBOX.minLon && c.lon <= CN_BBOX.maxLon,
      `${c.zh} 经度 ${c.lon} 越界`,
    );
    assert.ok(c.lat >= CN_BBOX.minLat && c.lat <= CN_BBOX.maxLat, `${c.zh} 纬度 ${c.lat} 越界`);
  }
});

test('34 个省级行政区都有中心点，且省名与边界数据一致', () => {
  const provinces = china.features
    .filter((f) => f.properties.level === 'province')
    .map((f) => f.properties.name);
  assert.equal(provinces.length, 34, `省级行政区 ${provinces.length}`);
  for (const name of provinces) {
    const hit = cities.cities.find((c) => c.region === name && c.kind === 'cn-prov');
    assert.ok(hit, `缺少省级中心点：${name}`);
  }
});

test('省级中心点落在本省边界内（数据交叉校验）', () => {
  // 台湾/香港/澳门中心点与其省级多边形同名，一并验证
  for (const f of china.features) {
    const props = f.properties;
    if (props.level !== 'province') continue;
    const city = cities.cities.find((c) => c.region === props.name && c.kind === 'cn-prov');
    assert.ok(city, `缺少 ${props.name} 的中心点`);
    const polys =
      f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
    let inside = false;
    for (const poly of polys) {
      // 奇偶规则：外环命中奇数、洞命中偶数
      let parity = false;
      for (const ring of poly) {
        if (pointInRing(city.lon, city.lat, ring)) parity = !parity;
      }
      if (parity) inside = true;
    }
    assert.ok(inside, `${city.zh}（${city.lon},${city.lat}）不在 ${props.name} 边界内`);
  }
});

test('中国边界数据包含台湾省、港澳与南海诸岛断续线', () => {
  const names = china.features.map((f) => f.properties.name).filter(Boolean);
  for (const must of ['台湾省', '香港特别行政区', '澳门特别行政区']) {
    assert.ok(names.includes(must), `缺少 ${must}`);
  }
  const dash = china.features.filter((f) => f.properties.adchar === 'JD');
  assert.equal(dash.length, 1, '应有且仅有一组南海诸岛断续线要素');
  assert.equal(dash[0].geometry.coordinates.length, 10, '断续线由 10 段组成');
});

test('数据来源清单完整（URL / 许可 / 取用日期）', () => {
  assert.match(sources.generated, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(sources.entries.length >= 4);
  const ids = sources.entries.map((e) => e.id);
  for (const must of ['natural-earth', 'datav-china', 'geonames', 'noaa', 'tzdata']) {
    assert.ok(ids.includes(must), `缺少来源 ${must}`);
  }
  for (const e of sources.entries) {
    assert.ok(e.url.startsWith('https://'), `${e.id} URL 必须是 https`);
    assert.ok(e.license && e.license.length > 3, `${e.id} 缺少许可说明`);
    assert.match(e.retrieved, /^\d{4}-\d{2}-\d{2}$/, `${e.id} 取用日期格式`);
    assert.ok(e.publisher && e.name, `${e.id} 缺少出版方/名称`);
  }
});

test('世界国界数据含全部主要国家', () => {
  const topo = read('data/world-countries.topo.json');
  const names = new Set(topo.objects.countries.geometries.map((g) => g.properties.name));
  const required = [
    'United States of America',
    'Russia',
    'India',
    'Brazil',
    'Australia',
    'Japan',
    'Germany',
    'South Africa',
    'Egypt',
    'Canada',
  ];
  for (const n of required) assert.ok(names.has(n), `缺少 ${n}`);
  assert.ok(names.size > 230, `国界要素 ${names.size}`);
});
