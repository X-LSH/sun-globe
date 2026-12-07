/**
 * geo.js — 球面几何与多边形工具
 *
 * 坐标约定（与 three.js Y-up 对齐）：
 *   x = cosφ·sinλ   y = sinφ   z = cosφ·cosλ
 *   φ 纬度（北正），λ 经度（东正）。λ=0,φ=0 → +z；λ=90°E → +x；北极 → +y。
 *   该系右手：东 × 北 = 天顶。
 */

export const DEG = Math.PI / 180;
export const RAD = 180 / Math.PI;
export const EARTH_RADIUS_KM = 6371.0088;

export function lonLatToVec3(lon, lat, radius = 1) {
  const phi = lat * DEG;
  const lambda = lon * DEG;
  const cosPhi = Math.cos(phi);
  return [cosPhi * Math.sin(lambda) * radius, Math.sin(phi) * radius, cosPhi * Math.cos(lambda) * radius];
}

export function vec3ToLonLat(x, y, z) {
  const r = Math.hypot(x, y, z) || 1;
  const lat = Math.asin(y / r) * RAD;
  const lon = Math.atan2(x, z) * RAD;
  return [lon, lat];
}

/** 两点球面距离（km） */
export function haversineKm(lon1, lat1, lon2, lat2) {
  const dLat = (lat2 - lat1) * DEG;
  const dLon = (lon2 - lon1) * DEG;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * 经纬度平面内线性细分（保持纬线/经线形状），再转 3D。
 * 直接对 3D 点做大圆插值会让「沿纬线」的界线（如美加 49°N）向北鼓起。
 */
export function pushDensified(out, lon1, lat1, lon2, lat2, radius, maxStepDeg = 0.4) {
  let dLon = lon2 - lon1;
  if (dLon > 180) dLon -= 360;
  if (dLon < -180) dLon += 360;
  const dLat = lat2 - lat1;
  const steps = Math.ceil(Math.max(Math.abs(dLon), Math.abs(dLat)) / maxStepDeg);
  if (steps <= 1) {
    out.push(...lonLatToVec3(lon1, lat1, radius), ...lonLatToVec3(lon2, lat2, radius));
    return out;
  }
  let prev = lonLatToVec3(lon1, lat1, radius);
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const cur = lonLatToVec3(lon1 + dLon * t, lat1 + dLat * t, radius);
    out.push(...prev, ...cur);
    prev = cur;
  }
  return out;
}

/** 射线法判定点是否在多边形环内（环为 [lon,lat] 数组） */
export function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * 给一组环建立按纬度分带的索引，加速「点是否在中国境内」这类批量判定。
 * 奇偶规则天然处理内环（洞）。
 * @param {Array<Array<[number,number]>>} rings
 */
export function createRingIndex(rings) {
  const outer = { minLon: Infinity, maxLon: -Infinity, minLat: Infinity, maxLat: -Infinity };
  const bands = new Map(); // 整数纬度带 → 边数组 [x1,y1,x2,y2]
  const BAND = 1;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i += 1) {
      const [x1, y1] = ring[i];
      const [x2, y2] = ring[(i + 1) % ring.length];
      outer.minLon = Math.min(outer.minLon, x1, x2);
      outer.maxLon = Math.max(outer.maxLon, x1, x2);
      outer.minLat = Math.min(outer.minLat, y1, y2);
      outer.maxLat = Math.max(outer.maxLat, y1, y2);
      const b0 = Math.floor(Math.min(y1, y2) / BAND);
      const b1 = Math.floor(Math.max(y1, y2) / BAND);
      for (let b = b0; b <= b1; b += 1) {
        let arr = bands.get(b);
        if (!arr) bands.set(b, (arr = []));
        arr.push(x1, y1, x2, y2);
      }
    }
  }
  return {
    bbox: outer,
    contains(lon, lat) {
      if (lon < outer.minLon || lon > outer.maxLon || lat < outer.minLat || lat > outer.maxLat) return false;
      const arr = bands.get(Math.floor(lat / BAND));
      if (!arr) return false;
      let inside = false;
      for (let i = 0; i < arr.length; i += 4) {
        const x1 = arr[i];
        const y1 = arr[i + 1];
        const x2 = arr[i + 2];
        const y2 = arr[i + 3];
        if (y1 > lat !== y2 > lat && lon < ((x2 - x1) * (lat - y1)) / (y2 - y1) + x1) {
          inside = !inside;
        }
      }
      return inside;
    },
  };
}

/** 多边形面积（球面近似，用平面公式 × cos(lat)，仅用于比较大小） */
export function ringArea(ring) {
  let sum = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum / 2);
}

/** 环的「内点」近似：取面积最大三角形的重心，避免质心落到多边形外 */
export function labelPointOfRing(ring) {
  if (ring.length < 3) return ring[0];
  let best = null;
  let bestArea = -1;
  const step = Math.max(1, Math.floor(ring.length / 240));
  for (let i = 0; i < ring.length - 2; i += step) {
    for (let j = i + 1; j < ring.length - 1; j += step * 3) {
      const k = Math.min(ring.length - 1, j + step * 3);
      const [ax, ay] = ring[i];
      const [bx, by] = ring[j];
      const [cx, cy] = ring[k];
      const area = Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay));
      if (area > bestArea) {
        bestArea = area;
        best = [(ax + bx + cx) / 3, (ay + by + cy) / 3];
      }
    }
  }
  if (!best) return ring[0];
  if (!pointInRing(best[0], best[1], ring)) {
    // 三角形重心偶尔落在凹多边形外，退回包围盒中心
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [x, y] of ring) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    return [(minX + maxX) / 2, (minY + maxY) / 2];
  }
  return best;
}

/** 度分格式，如 39°54′N */
export function formatLatLon(lat, lon) {
  const fmt = (v, posName, negName) => {
    const abs = Math.abs(v);
    const d = Math.floor(abs);
    const m = Math.round((abs - d) * 60);
    const dir = v >= 0 ? posName : negName;
    return `${d}°${String(m).padStart(2, '0')}′${dir}`;
  };
  return `${fmt(lat, 'N', 'S')} ${fmt(lon, 'E', 'W')}`;
}

/** 归一化经度到 (-180,180] */
export function wrapLon(lon) {
  let x = ((lon + 180) % 360 + 360) % 360 - 180;
  if (x === -180) x = 180;
  return x;
}
