/**
 * topojson.js — 极简 TopoJSON 解码（只做本项目需要的部分，无第三方依赖）
 *
 * 支持：quantized arcs（transform.scale/translate）、负索引共享弧段、Polygon / MultiPolygon。
 * 返回的坐标一律是 [lon, lat] 十进制度（WGS84）。
 */

/**
 * @param {object} topo 解析后的 TopoJSON 对象
 * @returns {{arcs: Array<Array<[number,number]>>, objects: object}}
 */
export function decodeTopology(topo) {
  const scale = topo.transform ? topo.transform.scale : [1, 1];
  const translate = topo.transform ? topo.transform.translate : [0, 0];
  const arcs = new Array(topo.arcs.length);
  for (let i = 0; i < topo.arcs.length; i += 1) {
    const src = topo.arcs[i];
    const out = new Array(src.length);
    let x = 0;
    let y = 0;
    for (let j = 0; j < src.length; j += 1) {
      x += src[j][0];
      y += src[j][1];
      out[j] = [x * scale[0] + translate[0], y * scale[1] + translate[1]];
    }
    arcs[i] = out;
  }
  return { arcs, objects: topo.objects };
}

/** 取弧段坐标；负索引表示反向共享 */
export function arcCoords(index, arcs) {
  return index >= 0 ? arcs[index] : arcs[~index].slice().reverse();
}

/** 环（由多个弧段拼成）→ 坐标数组 */
export function ringCoords(ringArcs, arcs) {
  const out = [];
  for (const idx of ringArcs) {
    const pts = arcCoords(idx, arcs);
    // 相邻弧段首尾重复，跳过重复点
    for (let i = out.length ? 1 : 0; i < pts.length; i += 1) out.push(pts[i]);
  }
  return out;
}

/**
 * geometry → 多边形数组，每个多边形 = [外环, ...内环]
 * @returns {Array<Array<Array<[number,number]>>>}
 */
export function polygonsOf(geometry, arcs) {
  if (!geometry) return [];
  if (geometry.type === 'GeometryCollection') {
    const out = [];
    for (const g of geometry.geometries) out.push(...polygonsOf(g, arcs));
    return out;
  }
  if (geometry.type === 'Polygon') {
    return [geometry.arcs.map((r) => ringCoords(r, arcs))];
  }
  if (geometry.type === 'MultiPolygon') {
    return geometry.arcs.map((poly) => poly.map((r) => ringCoords(r, arcs)));
  }
  return [];
}

/** 该几何体引用到的全部弧段索引（用于区分海岸线与内部国界） */
export function collectArcIndices(node, out = new Set()) {
  if (node == null) return out;
  if (typeof node === 'number') {
    out.add(node >= 0 ? node : ~node);
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) collectArcIndices(child, out);
    return out;
  }
  if (node.type === 'GeometryCollection') {
    for (const g of node.geometries) collectArcIndices(g, out);
    return out;
  }
  if (node.arcs) collectArcIndices(node.arcs, out);
  return out;
}
