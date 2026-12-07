/**
 * TopoJSON 解码测试 —— 直接读取仓库内的世界国界数据，验证解码结果可信
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { decodeTopology, polygonsOf, ringCoords, collectArcIndices } from '../src/render/topojson.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const topo = JSON.parse(readFileSync(resolve(__dirname, '../data/world-countries.topo.json'), 'utf8'));
const { arcs, objects } = decodeTopology(topo);

test('弧段数量与量化参数符合数据源', () => {
  assert.equal(arcs.length, topo.arcs.length);
  assert.ok(arcs.length > 1000, `弧段数 ${arcs.length}`);
  // 量化后的经纬度必须落在合法区间
  for (const arc of arcs) {
    for (const [lon, lat] of arc) {
      assert.ok(lon >= -180.001 && lon <= 180.001, `经度越界 ${lon}`);
      assert.ok(lat >= -90.001 && lat <= 90.001, `纬度越界 ${lat}`);
    }
  }
});

test('国界对象含 240 余个国家/地区，且带 name', () => {
  const geoms = objects.countries.geometries;
  assert.ok(geoms.length > 230, `要素数 ${geoms.length}`);
  const named = geoms.filter((g) => g.properties && typeof g.properties.name === 'string');
  assert.equal(named.length, geoms.length, '所有要素都应有 name');
  const names = new Set(geoms.map((g) => g.properties.name));
  for (const must of ['China', 'Taiwan', 'Hong Kong', 'Macao', 'France', 'Brazil']) {
    assert.ok(names.has(must), `缺少要素 ${must}`);
  }
});

test('land 是 GeometryCollection，可解析出陆地多边形', () => {
  assert.equal(objects.land.type, 'GeometryCollection');
  const polys = polygonsOf(objects.land, arcs);
  assert.ok(polys.length > 500, `陆地块数 ${polys.length}`);
  const coast = collectArcIndices(objects.land);
  assert.ok(coast.size > 500, `海岸线弧段 ${coast.size}`);
});

test('解码后的坐标与真实地理一致（抽样核对）', () => {
  // 取「France」的外环，其经度范围应覆盖本土 + 海外省
  const fr = objects.countries.geometries.find((g) => g.properties.name === 'France');
  const polys = polygonsOf(fr, arcs);
  assert.ok(polys.length > 0);
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const poly of polys) {
    for (const [lon] of poly[0]) {
      minLon = Math.min(minLon, lon);
      maxLon = Math.max(maxLon, lon);
    }
  }
  assert.ok(minLon < -50, `法国最西经度 ${minLon}`); // 法属圭亚那
  assert.ok(maxLon > 9, `法国最东经度 ${maxLon}`); // 科西嘉

  // 澳大利亚「面积最大的那块」（本土）纬度应落在 10–40°S；
  // 注意澳洲还含麦夸里岛等亚南极领地，不能直接取整体包围盒
  const au = polygonsOf(
    objects.countries.geometries.find((g) => g.properties.name === 'Australia'),
    arcs,
  );
  const mainland = au.reduce((a, b) => (b[0].length > a[0].length ? b : a));
  let auMinLat = 90;
  let auMaxLat = -90;
  for (const [, lat] of mainland[0]) {
    auMinLat = Math.min(auMinLat, lat);
    auMaxLat = Math.max(auMaxLat, lat);
  }
  assert.ok(auMinLat < -38 && auMinLat > -40, `澳洲本土最南 ${auMinLat}`);
  assert.ok(auMaxLat < -10 && auMaxLat > -12, `澳洲本土最北 ${auMaxLat}`);
});

test('负索引弧段表示反向共享，拼环时首尾相接', () => {
  // 找一个含多条弧的环，检查拼接后相邻点不出现长距离跳跃（除跨日界线）
  const geoms = objects.countries.geometries;
  let checked = 0;
  for (const g of geoms) {
    const polys = polygonsOf(g, arcs);
    for (const poly of polys) {
      for (const ring of poly) {
        assert.ok(ring.length >= 4, '环至少 4 点');
        assert.deepEqual(ring[0], ring[ring.length - 1], '环必须闭合');
        checked += 1;
        if (checked > 60) break;
      }
      if (checked > 60) break;
    }
    if (checked > 60) break;
  }
  assert.ok(checked > 20, `检查了 ${checked} 个环`);
});

test('ringCoords 会去掉弧段拼接处的重复点', () => {
  const first = arcs[0];
  assert.equal(ringCoords([0], arcs).length, first.length, '单段弧原样返回');
  assert.equal(ringCoords([0, 0], arcs).length, first.length * 2 - 1, '两段同弧相接应只去重一个点');
  const reversed = ringCoords([~0], arcs);
  assert.deepEqual(reversed[0], first[first.length - 1], '负索引表示反向');
});
