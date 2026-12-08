/**
 * earth.js — 由矢量数据生成地球贴图与球面线几何
 *
 * 所有几何来自原始 GeoJSON/TopoJSON，不做简化；经纬度边界按 0.4° 细分后投到球面，
 * 保证沿纬线的界线（美加 49°N 一类）不会因大圆插值而鼓起。
 */
import { lonLatToVec3, pushDensified, ringArea, labelPointOfRing, createRingIndex } from '../core/geo.js';
import { decodeTopology, polygonsOf, collectArcIndices } from './topojson.js';

export const PALETTE = {
  ocean: '#0f3149',
  oceanDeep: '#0a2237',
  land: '#3b4d40',
  landIce: '#93a5a0',
  coast: '#b6dcef',
  border: '#7ba0b3',
  province: '#4d6b78',
};

/* ------------------------------------------------------------------ 贴图 */

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/**
 * 把一条环画到等距圆柱画布上，并处理跨 180° 经线的情况：
 * 先按最短路径解卷经度，再在 -360/0/+360 三个偏移处各填一次。
 */
function drawRing(ctx, ring, W, H, { fill, stroke, lineWidth = 1 }) {
  if (ring.length < 3) return;
  const pts = [];
  let prevLon = ring[0][0];
  let offset = 0;
  for (let i = 0; i < ring.length; i += 1) {
    let lon = ring[i][0] + offset;
    if (i > 0) {
      let d = lon - prevLon;
      if (d > 180) {
        offset -= 360;
        lon -= 360;
      } else if (d < -180) {
        offset += 360;
        lon += 360;
      }
    }
    prevLon = lon;
    pts.push([((lon + 180) / 360) * W, ((90 - ring[i][1]) / 180) * H]);
  }
  for (const shift of [-W, 0, W]) {
    ctx.beginPath();
    for (let i = 0; i < pts.length; i += 1) {
      const [x, y] = pts[i];
      if (i === 0) ctx.moveTo(x + shift, y);
      else ctx.lineTo(x + shift, y);
    }
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill('evenodd');
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    }
  }
}

/**
 * 生成 2:1 等距圆柱地球贴图（运行时绘制，仓库里不存位图）。
 * @param {Array<{ring:Array, ice?:boolean}>} polygons 每个多边形含外环与内环
 */
export function buildEarthTexture(polygonGroups, width = 4096) {
  const W = width;
  const H = width / 2;
  const canvas = makeCanvas(W, H);
  const ctx = canvas.getContext('2d', { alpha: false });

  ctx.fillStyle = PALETTE.ocean;
  ctx.fillRect(0, 0, W, H);

  // 深海：极区略暗，赤道略亮
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, 'rgba(3,10,18,0.55)');
  grad.addColorStop(0.28, 'rgba(6,20,34,0.12)');
  grad.addColorStop(0.5, 'rgba(12,42,64,0.10)');
  grad.addColorStop(0.72, 'rgba(6,20,34,0.12)');
  grad.addColorStop(1, 'rgba(3,10,18,0.55)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  for (const group of polygonGroups) {
    const [outer, ...holes] = group.rings;
    const fill = group.ice ? PALETTE.landIce : PALETTE.land;
    drawRing(ctx, outer, W, H, { fill, stroke: fill, lineWidth: 1 });
    for (const hole of holes) drawRing(ctx, hole, W, H, { fill: PALETTE.ocean, stroke: PALETTE.ocean });
  }

  // 细密经纬网（很淡，提供球面感；粗网格由 3D 线层负责）
  ctx.strokeStyle = 'rgba(120,170,200,0.10)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let lon = -180; lon <= 180; lon += 10) {
    const x = ((lon + 180) / 360) * W;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
  }
  for (let lat = -80; lat <= 80; lat += 10) {
    const y = ((90 - lat) / 180) * H;
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
  }
  ctx.stroke();

  return canvas;
}

/* ------------------------------------------------------------------ 线几何 */

/**
 * 由弧段集合生成 LineSegments 用的坐标数组（每两个点一段）。
 * @param {object} opts
 * @param {Array<Array<[number,number]>>} opts.arcs
 * @param {Set<number>} opts.arcIndices 要绘制的弧段下标
 * @param {number} opts.radius 球面半径（略大于 1 避免与球体 z-fighting）
 * @param {{contains:(lon:number,lat:number)=>boolean}} [opts.mask] 命中则跳过该段
 * @param {number} [opts.maxStepDeg]
 */
export function buildArcSegments({ arcs, arcIndices, radius, mask, maxStepDeg = 0.4 }) {
  const out = [];
  for (const idx of arcIndices) {
    const arc = arcs[idx];
    if (!arc || arc.length < 2) continue;
    for (let i = 1; i < arc.length; i += 1) {
      const [lon1, lat1] = arc[i - 1];
      const [lon2, lat2] = arc[i];
      if (mask) {
        const midLon = (lon1 + lon2) / 2;
        const midLat = (lat1 + lat2) / 2;
        if (mask.contains(midLon, midLat)) continue;
      }
      pushDensified(out, lon1, lat1, lon2, lat2, radius, maxStepDeg);
    }
  }
  return new Float32Array(out);
}

/** 由多边形环集合生成线段数组（中国省界、国界线用） */
export function buildRingSegments({ rings, radius, maxStepDeg = 0.4, closed = true }) {
  const out = [];
  for (const ring of rings) {
    const n = ring.length;
    const last = closed ? n : n - 1;
    for (let i = 0; i < last; i += 1) {
      const [lon1, lat1] = ring[i];
      const [lon2, lat2] = ring[(i + 1) % n];
      pushDensified(out, lon1, lat1, lon2, lat2, radius, maxStepDeg);
    }
  }
  return new Float32Array(out);
}

/* ------------------------------------------------------------------ 数据装配 */

/** 解析世界国界 TopoJSON，返回绘制所需的一切 */
export function prepareWorld(topoJson) {
  const { arcs, objects } = decodeTopology(topoJson);
  const countries = objects.countries.geometries;
  const coastArcs = collectArcIndices(objects.land);
  const allArcs = collectArcIndices(objects.countries);
  const borderArcs = new Set([...allArcs].filter((i) => !coastArcs.has(i)));

  // 贴图用「陆地整体」，避免逐国填色在争议区留缝
  const landPolygons = [];
  for (const poly of polygonsOf(objects.land, arcs)) {
    const ring = poly[0];
    if (!ring || ring.length < 4) continue;
    let minLat = 90;
    let maxLat = -90;
    for (const [, lat] of ring) {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
    // 极地冰盖：南极洲整体、格陵兰与北极群岛的高纬陆块
    const ice = minLat < -60 || (maxLat > 72 && minLat > 55);
    landPolygons.push({ rings: poly, ice });
  }

  // 国名标签锚点：取面积最大的一块的外环，用「最大内三角形重心」近似
  const labels = [];
  const chinaRelated = new Set(['China', 'Taiwan', 'Hong Kong', 'Macao']);
  for (const g of countries) {
    const name = g.properties?.name || '';
    if (chinaRelated.has(name)) continue;
    let bestRing = null;
    let bestArea = -1;
    for (const poly of polygonsOf(g, arcs)) {
      const ring = poly[0];
      if (!ring || ring.length < 4) continue;
      const area = ringArea(ring);
      if (area > bestArea) {
        bestArea = area;
        bestRing = ring;
      }
    }
    if (bestRing && bestArea > 4) {
      const [lon, lat] = labelPointOfRing(bestRing);
      labels.push({ name, lon, lat, area: bestArea });
    }
  }

  return { arcs, coastArcs, borderArcs, landPolygons, labels, totalArcs: arcs.length };
}

/** 解析中国省级 GeoJSON，返回：贴图多边形、省界线、省标签、境内判定器 */
export function prepareChina(geoJson) {
  const polygonGroups = [];
  const borderRings = [];
  const labels = [];
  const allRings = [];

  for (const f of geoJson.features) {
    const props = f.properties || {};
    const isDash = props.adchar === 'JD' || props.adcode === '100000_JD';
    const polys =
      f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;

    for (const poly of polys) {
      for (const ring of poly) {
        allRings.push(ring);
        borderRings.push(ring);
      }
      if (!isDash) polygonGroups.push({ rings: poly, ice: false });
    }

    if (!isDash && props.name) {
      const center = props.centroid || props.center;
      if (center) labels.push({ name: props.name, lon: center[0], lat: center[1], adcode: props.adcode });
    }
  }

  return {
    polygonGroups,
    borderRings,
    labels,
    insideChina: createRingIndex(allRings),
  };
}
