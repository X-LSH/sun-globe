/**
 * geo.js 几何工具测试
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  lonLatToVec3,
  vec3ToLonLat,
  haversineKm,
  pushDensified,
  pointInRing,
  createRingIndex,
  ringArea,
  labelPointOfRing,
  formatLatLon,
  wrapLon,
  EARTH_RADIUS_KM,
} from '../src/core/geo.js';

test('经纬度 ↔ 三维坐标往返无损', () => {
  for (const [lon, lat] of [
    [0, 0],
    [116.4, 39.9],
    [-74, 40.7],
    [179.9, -0.5],
    [-180, 0],
    [0, 89.9],
    [45, -66.5],
  ]) {
    const [x, y, z] = lonLatToVec3(lon, lat);
    const [lon2, lat2] = vec3ToLonLat(x, y, z);
    assert.ok(Math.abs(lat2 - lat) < 1e-9, `${lon},${lat} 纬度往返 ${lat2}`);
    const dLon = Math.abs(wrapLon(lon2 - lon));
    assert.ok(dLon < 1e-9, `${lon},${lat} 经度往返 ${lon2}`);
  }
});

test('坐标轴约定：0,0 → +z；90E → +x；北极 → +y', () => {
  const [x0, y0, z0] = lonLatToVec3(0, 0);
  assert.ok(Math.abs(z0 - 1) < 1e-12 && Math.abs(x0) < 1e-12 && Math.abs(y0) < 1e-12);
  const [x1, , z1] = lonLatToVec3(90, 0);
  assert.ok(Math.abs(x1 - 1) < 1e-12 && Math.abs(z1) < 1e-12);
  const [, y2] = lonLatToVec3(0, 90);
  assert.ok(Math.abs(y2 - 1) < 1e-12);
});

test('球面距离与已知值一致', () => {
  // 北京 → 上海 约 1067 km
  const d = haversineKm(116.4074, 39.9042, 121.4737, 31.2304);
  assert.ok(Math.abs(d - 1067) < 25, `北京上海 ${d.toFixed(0)} km`);
  // 对径点 = 半个周长
  const half = haversineKm(0, 0, 180, 0);
  assert.ok(Math.abs(half - Math.PI * EARTH_RADIUS_KM) < 1, `对径点 ${half.toFixed(0)}`);
  // 赤道 1 经度 ≈ 111.3 km
  const one = haversineKm(0, 0, 1, 0);
  assert.ok(Math.abs(one - 111.32) < 1, `1° 经度 ${one.toFixed(2)}`);
});

test('细分保持纬线形状（不向极点鼓起）', () => {
  // 沿 49°N 从 -120 到 -100 做细分，所有中间点纬度必须仍是 49
  const out = pushDensified([], -120, 49, -100, 49, 1, 0.4);
  const count = out.length / 3;
  assert.ok(count > 2, `应产生多个点，实际 ${count}`);
  for (let i = 0; i < count; i += 1) {
    const [, lat] = vec3ToLonLat(out[i * 3], out[i * 3 + 1], out[i * 3 + 2]);
    assert.ok(Math.abs(lat - 49) < 1e-9, `第 ${i} 点纬度 ${lat}`);
  }
});

test('跨 180° 经线时按最短路径插值', () => {
  const out = pushDensified([], 179, 0, -179, 0, 1, 0.5);
  const count = out.length / 3;
  for (let i = 0; i < count; i += 1) {
    const [, lat] = vec3ToLonLat(out[i * 3], out[i * 3 + 1], out[i * 3 + 2]);
    assert.ok(Math.abs(lat) < 1e-9, '跨日界线不应偏离赤道');
  }
  // 中点应落在 180 附近而不是 0
  const mid = vec3ToLonLat(out[3], out[4], out[5]);
  assert.ok(Math.abs(Math.abs(mid[0]) - 180) < 2, `中点经度 ${mid[0]}`);
});

test('点在多边形内判定（含内环空洞）', () => {
  const outer = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ];
  assert.equal(pointInRing(5, 5, outer), true);
  assert.equal(pointInRing(15, 5, outer), false);
  assert.equal(pointInRing(-1, -1, outer), false);

  // 用纬度分带索引，奇偶规则处理洞
  const hole = [
    [4, 4],
    [6, 4],
    [6, 6],
    [4, 6],
  ];
  const idx = createRingIndex([outer, hole]);
  assert.equal(idx.contains(2, 2), true);
  assert.equal(idx.contains(5, 5), false, '洞内应判为外部');
  assert.equal(idx.contains(20, 20), false);
});

test('中国境内判定：北京在内、东京在外', () => {
  // 用 DataV 数据的简化包围盒做冒烟检查（完整判定在 data.test.mjs）
  const china = [
    [73, 18],
    [135, 18],
    [135, 54],
    [73, 54],
  ];
  const idx = createRingIndex([china]);
  assert.equal(idx.contains(116.4, 39.9), true);
  assert.equal(idx.contains(139.7, 35.7), false);
});

test('环面积与标注点', () => {
  const square = [
    [0, 0],
    [2, 0],
    [2, 2],
    [0, 2],
  ];
  assert.equal(ringArea(square), 4);
  const [lon, lat] = labelPointOfRing(square);
  assert.ok(lon >= 0 && lon <= 2 && lat >= 0 && lat <= 2, `标注点 ${lon},${lat}`);
});

test('凹多边形的标注点仍落在内部', () => {
  const u = [
    [0, 0],
    [3, 0],
    [3, 3],
    [2, 3],
    [2, 1],
    [1, 1],
    [1, 3],
    [0, 3],
  ];
  const [lon, lat] = labelPointOfRing(u);
  assert.ok(pointInRing(lon, lat, u), `标注点 ${lon},${lat} 落在多边形外`);
});

test('坐标格式化', () => {
  assert.equal(formatLatLon(39.9042, 116.4074), '39°54′N 116°24′E');
  assert.equal(formatLatLon(-33.8688, -70.6), '33°52′S 70°36′W');
});

test('wrapLon 归一化', () => {
  assert.equal(wrapLon(190), -170);
  assert.equal(wrapLon(-190), 170);
  assert.equal(wrapLon(180), 180);
  assert.equal(wrapLon(-180), 180);
});
