/**
 * globe.js — three.js 地球视图
 *
 * 关键约定：
 *   - 地球固定在原点不动，相机绕球心公转（即「拖拽地球」的观感）。
 *   - 世界坐标系 = 地固坐标系：λ=0,φ=0 指向 +z，北极指向 +y，见 core/geo.js。
 *   - 太阳方向由 core/astro.js 的直射点算出，直接传入着色器；晨昏线在片元着色器内解析求值，
 *     所以「日出线/日落线」永远与面板里算出的时间一致，不存在两套算法打架。
 */
import {
  AdditiveBlending,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  ColorManagement,
  LinearSRGBColorSpace,
  Group,
  LineBasicMaterial,
  LineDashedMaterial,
  LineSegments,
  Mesh,
  PerspectiveCamera,
  Points,
  PointsMaterial,
  Raycaster,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
  RepeatWrapping,
} from 'three';

import { vec3ToLonLat, lonLatToVec3, pushDensified, DEG } from '../core/geo.js';
import { buildArcSegments, buildRingSegments } from './earth.js';
import { patchDayNight } from './daynight.js';
/** 视地平线：太阳中心几何高度角 −0.833°（34′ 折射 + 16′ 太阳半径） */
export const HORIZON_SIN = Math.sin(-0.833 * DEG);

const EARTH_R = 1;

/* ------------------------------------------------------------- 着色器 */

const EARTH_VERT = /* glsl */ `
varying vec3 vPos;
void main() {
  vPos = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const EARTH_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uMap;
uniform vec3 uSunDir;
uniform vec3 uSunrise;
uniform vec3 uSunset;
uniform float uHorizon;
uniform float uLineWidth;
uniform float uSelectedBoost;

varying vec3 vPos;

const float PI = 3.141592653589793;

void main() {
  vec3 n = normalize(vPos);
  float lon = atan(n.x, n.z);
  float lat = asin(clamp(n.y, -1.0, 1.0));
  vec2 uv = vec2(lon / (2.0 * PI) + 0.5, lat / PI + 0.5);
  vec3 tex = texture2D(uMap, uv).rgb;

  float s = dot(n, uSunDir);              // sin(太阳高度角)

  // 昼夜：过渡带压到约 6°，昼侧更亮、夜侧更沉，二者在亮度与色温上都要拉开
  float day = smoothstep(uHorizon - 0.075, uHorizon + 0.035, s);
  float sunUp = clamp(s, 0.0, 1.0);
  vec3 dayCol = tex * (0.64 + 0.98 * pow(sunUp, 1.10));
  // 直射区偏暖、边缘偏冷，比单纯提亮更像「阳光照到」
  dayCol *= mix(vec3(0.95, 0.98, 1.04), vec3(1.05, 1.01, 0.95), smoothstep(0.15, 0.95, sunUp));
  vec3 nightCol = tex * 0.15 + vec3(0.006, 0.013, 0.034);
  vec3 col = mix(nightCol, dayCol, day);

  // 晨昏暖带（贴着晨昏线，只在向阳一侧略有厚度）
  float tw = exp(-pow((s - uHorizon) / 0.075, 2.0));
  col += vec3(0.30, 0.13, 0.05) * tw * 0.85;

  // 日出线 / 日落线：以视地平线为基准，用屏幕空间导数控制线宽
  float d = s - uHorizon;
  float w = max(fwidth(s) * uLineWidth, 0.00045);
  float core = 1.0 - smoothstep(0.0, w, abs(d));
  float halo = 1.0 - smoothstep(0.0, w * 7.0, abs(d));

  float lonS = atan(uSunDir.x, uSunDir.z);
  float H = mod(lon - lonS + PI, 2.0 * PI) - PI;
  float morning = step(H, 0.0);           // H<0 → 太阳尚未过中天 → 日出侧
  vec3 lineCol = mix(uSunset, uSunrise, morning);

  col = mix(col, lineCol, core * 0.96);
  col += lineCol * halo * 0.22 * uSelectedBoost;

  gl_FragColor = vec4(col, 1.0);
}
`;

const ATMO_VERT = /* glsl */ `
varying vec3 vNormal;
varying vec3 vView;
void main() {
  vNormal = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vView = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}
`;

const ATMO_FRAG = /* glsl */ `
precision mediump float;
uniform vec3 uColor;
uniform vec3 uSunDir;
varying vec3 vNormal;
varying vec3 vView;
void main() {
  float rim = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 3.4);
  float sun = smoothstep(-0.55, 0.45, dot(normalize(vNormal), normalize(uSunDir)));
  vec3 c = uColor * rim * (0.55 + 0.95 * sun);
  gl_FragColor = vec4(c, clamp(rim * (0.34 + 0.72 * sun), 0.0, 1.0));
}
`;

/* ------------------------------------------------------------- 工具 */

function discTexture(size = 64) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.95)');
  g.addColorStop(0.7, 'rgba(255,255,255,0.35)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const t = new CanvasTexture(c);
  t.needsUpdate = true;
  return t;
}

function ringTexture(size = 128) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  ctx.strokeStyle = 'rgba(255,255,255,0.95)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2 - 6, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2 - 6, 0, Math.PI * 2);
  ctx.stroke();
  const t = new CanvasTexture(c);
  t.needsUpdate = true;
  return t;
}

/* ------------------------------------------------------------- 视图 */

export class GlobeView {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{onPick?:(lon:number,lat:number)=>void, onViewChange?:()=>void}} handlers
   */
  constructor(canvas, handlers = {}) {
    this.canvas = canvas;
    this.handlers = handlers;

    // 统一走「sRGB 直通」：不做线性空间转换，颜色以设计稿数值原样进出，
    // 自定义着色器里乘算的明暗关系才与肉眼预期一致。
    ColorManagement.enabled = false;
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = LinearSRGBColorSpace;
    this.renderer.setClearColor(0x05080f, 1);

    this.scene = new Scene();
    this.camera = new PerspectiveCamera(34, 1, 0.01, 400);

    // 相机球坐标：方位角 = 视野中心经度，仰角 = 视野中心纬度
    this.azimuth = 105;
    this.elevation = 22;
    this.distance = 3.7;
    this.targetAzimuth = this.azimuth;
    this.targetElevation = this.elevation;
    this.targetDistance = this.distance;
    this.velocityAz = 0;
    this.velocityEl = 0;

    this.autoRotate = false;
    this.dirty = true;
    this.layers = {};
    this.selected = null;

    this.sunDirection = new Vector3(0, 0, 1);
    // 所有「昼夜感知」材质共享这一个 uniform 引用
    this.sunUniform = { value: this.sunDirection };
    this._initScene();
    this._initInput();

    this._resizeObserver = new ResizeObserver(() => this.resize());
    this._resizeObserver.observe(canvas.parentElement || canvas);
    this.resize();
    this._loop = this._loop.bind(this);
    this._raf = requestAnimationFrame(this._loop);
  }

  /* --------------------------------------------------- 场景搭建 */

  _initScene() {
    const scene = this.scene;

    // 星空
    const starCount = 2600;
    const pos = new Float32Array(starCount * 3);
    const sizes = new Float32Array(starCount);
    for (let i = 0; i < starCount; i += 1) {
      const u = Math.random() * 2 - 1;
      const theta = Math.random() * Math.PI * 2;
      const r = 60 + Math.random() * 40;
      const s = Math.sqrt(1 - u * u);
      pos[i * 3] = r * s * Math.cos(theta);
      pos[i * 3 + 1] = r * u;
      pos[i * 3 + 2] = r * s * Math.sin(theta);
      sizes[i] = 0.6 + Math.random() * 1.6;
    }
    const starGeo = new BufferGeometry();
    starGeo.setAttribute('position', new BufferAttribute(pos, 3));
    starGeo.setAttribute('aSize', new BufferAttribute(sizes, 1));
    const starMat = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uPixelRatio: { value: this.renderer.getPixelRatio() } },
      vertexShader: /* glsl */ `
        attribute float aSize;
        varying float vA;
        uniform float uPixelRatio;
        void main() {
          vA = 0.45 + 0.55 * fract(sin(position.x * 12.9898 + position.y * 78.233) * 43758.5453);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * uPixelRatio * 1.6;
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vA;
        void main() {
          vec2 p = gl_PointCoord - 0.5;
          float d = length(p);
          if (d > 0.5) discard;
          gl_FragColor = vec4(vec3(0.82, 0.88, 1.0), vA * smoothstep(0.5, 0.1, d) * 0.75);
        }
      `,
    });
    scene.add(new Points(starGeo, starMat));

    // 球体
    const sphere = new SphereGeometry(EARTH_R, 128, 96);
    this.earthMaterial = new ShaderMaterial({
      uniforms: {
        uMap: { value: null },
        uSunDir: { value: new Vector3(0, 0, 1) },
        uSunrise: { value: new Color('#ffd166') },
        uSunset: { value: new Color('#ff5a3c') },
        uHorizon: { value: HORIZON_SIN },
        uLineWidth: { value: 1.35 },
        uSelectedBoost: { value: 1 },
      },
      vertexShader: EARTH_VERT,
      fragmentShader: EARTH_FRAG,
    });
    this.earth = new Mesh(sphere, this.earthMaterial);
    scene.add(this.earth);

    // 大气光晕（背面球，只在地球边缘之外可见）
    const atmoMat = new ShaderMaterial({
      uniforms: {
        uColor: { value: new Color('#5aa9e6') },
        uSunDir: { value: new Vector3(0, 0, 1) },
      },
      vertexShader: ATMO_VERT,
      fragmentShader: ATMO_FRAG,
      transparent: true,
      blending: AdditiveBlending,
      depthWrite: false,
      side: BackSide,
    });
    this.atmosphere = new Mesh(new SphereGeometry(EARTH_R * 1.07, 64, 48), atmoMat);
    scene.add(this.atmosphere);

    // 线层容器
    this.lineGroup = new Group();
    scene.add(this.lineGroup);

    // 太阳直射点标记
    const sunGeo = new BufferGeometry();
    sunGeo.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0]), 3));
    const sunMat = new PointsMaterial({
      color: new Color('#ffe6a8'),
      size: 11 * this.renderer.getPixelRatio(),
      sizeAttenuation: false,
      map: discTexture(),
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      blending: AdditiveBlending,
    });
    this.sunMarker = new Points(sunGeo, sunMat);
    this.sunMarker.renderOrder = 3;
    scene.add(this.sunMarker);

    this.atmoMaterial = atmoMat;
  }

  _lineMaterial(color, opacity, dashed = false, dashSize = 0.012, gapSize = 0.01) {
    const mat = dashed
      ? new LineDashedMaterial({
          color: new Color(color),
          transparent: true,
          opacity,
          depthWrite: false,
          dashSize,
          gapSize,
        })
      : new LineBasicMaterial({
          color: new Color(color),
          transparent: true,
          opacity,
          depthWrite: false,
        });
    // 夜侧线条更亮、昼侧退到背景，昼夜对比才不会糊成一片
    return patchDayNight(mat, this.sunUniform, { dayAlpha: 0.42, lo: -0.05, hi: 0.26 });
  }

  _addLines(positions, material, name, computeDash = false) {
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(positions, 3));
    const line = new LineSegments(geo, material);
    line.name = name;
    if (computeDash) line.computeLineDistances();
    line.renderOrder = 1;
    this.lineGroup.add(line);
    return line;
  }

  /* --------------------------------------------------- 数据装载 */

  /**
   * @param {object} data
   * @param {object} data.world  prepareWorld 的结果
   * @param {object} data.china  prepareChina 的结果
   * @param {Array} data.cities
   * @param {HTMLCanvasElement} data.texture
   */
  setData(data) {
    const { world, china, cities, texture } = data;

    const tex = new CanvasTexture(texture);
    tex.wrapS = RepeatWrapping;
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    tex.needsUpdate = true;
    this.earthMaterial.uniforms.uMap.value = tex;

    // 地平线网格（每 30°）
    const grid = buildGraticuleSegments(EARTH_R * 1.0009, 30);
    this._addLines(grid, this._lineMaterial('#8fc3dd', 0.09), 'graticule');

    // 特殊纬线由外部注入（需要按当年黄赤交角计算）
    this.specialLatGroup = new Group();
    this.lineGroup.add(this.specialLatGroup);

    // 国界（不含中国相关区域，避免与官方表述冲突）
    if (world.borderArcs.size) {
      const borderPos = buildArcSegments({
        arcs: world.arcs,
        arcIndices: world.borderArcs,
        radius: EARTH_R * 1.0016,
        mask: china.insideChina,
      });
      this._addLines(borderPos, this._lineMaterial('#6d8fa2', 0.5), 'borders');
    }

    // 海岸线
    const coastPos = buildArcSegments({
      arcs: world.arcs,
      arcIndices: world.coastArcs,
      radius: EARTH_R * 1.0022,
    });
    this._addLines(coastPos, this._lineMaterial('#a9d2e6', 0.62), 'coast');

    // 中国省界
    const provPos = buildRingSegments({
      rings: china.borderRings,
      radius: EARTH_R * 1.0028,
    });
    this.chinaProvinceLines = this._addLines(
      provPos,
      this._lineMaterial('#c8a06a', 0.5),
      'china-provinces',
    );

    // 城市点
    this._buildCities(cities);
    this.dirty = true;
  }

  /** 特殊纬线：赤道、南北回归线、南北极圈 */
  setSpecialLatitudes(list) {
    if (!this.specialLatGroup) return;
    this.specialLatGroup.clear();
    for (const item of list) {
      const positions = buildParallelSegments(item.lat, EARTH_R * 1.0035, 0.6);
      const mat = this._lineMaterial(
        item.color,
        item.opacity,
        Boolean(item.dashed),
        item.dashSize || 0.014,
        item.gapSize || 0.012,
      );
      const geo = new BufferGeometry();
      geo.setAttribute('position', new BufferAttribute(positions, 3));
      const line = new LineSegments(geo, mat);
      line.computeLineDistances();
      line.userData.latitude = item;
      this.specialLatGroup.add(line);
    }
    this.dirty = true;
  }

  _buildCities(cities) {
    const colors = {
      'cn-prov': new Color('#ffcf8a'),
      'cn-city': new Color('#f0ae63'),
      capital: new Color('#9fd8ff'),
      city: new Color('#77b4d6'),
    };
    const sizes = { 'cn-prov': 7.5, 'cn-city': 5.6, capital: 6.6, city: 4.8 };

    const group = new Group();
    for (const kind of Object.keys(colors)) {
      const subset = cities.filter((c) => c.kind === kind);
      if (!subset.length) continue;
      const pos = new Float32Array(subset.length * 3);
      subset.forEach((c, i) => {
        const [x, y, z] = lonLatToVec3(c.lon, c.lat, EARTH_R * 1.004);
        pos[i * 3] = x;
        pos[i * 3 + 1] = y;
        pos[i * 3 + 2] = z;
      });
      const geo = new BufferGeometry();
      geo.setAttribute('position', new BufferAttribute(pos, 3));
      const mat = new PointsMaterial({
        color: colors[kind],
        size: sizes[kind] * this.renderer.getPixelRatio(),
        sizeAttenuation: false,
        map: discTexture(),
        transparent: true,
        depthWrite: false,
        opacity: 0.95,
      });
      // 昼侧城市点淡出（让太阳照到的地方像白天），夜侧保持亮点
      patchDayNight(mat, this.sunUniform, { dayAlpha: 0.34, lo: -0.08, hi: 0.2 });
      const points = new Points(geo, mat);
      points.renderOrder = 2;
      group.add(points);
    }
    this.cityGroup = group;
    this.scene.add(group);
    this.cityPoints = cities;
  }

  /** 高亮选中点 */
  setSelected(city) {
    this.selected = city;
    if (this.selectedMarker) {
      this.scene.remove(this.selectedMarker);
      this.selectedMarker.geometry.dispose();
      this.selectedMarker.material.dispose();
      this.selectedMarker = null;
    }
    if (!city) {
      this.dirty = true;
      return;
    }
    const mat = new PointsMaterial({
      color: new Color('#ffe9b0'),
      size: 20 * this.renderer.getPixelRatio(),
      sizeAttenuation: false,
      map: ringTexture(),
      transparent: true,
      depthWrite: false,
      depthTest: false,
    });
    const geo = new BufferGeometry();
    const [x, y, z] = lonLatToVec3(city.lon, city.lat, EARTH_R * 1.006);
    geo.setAttribute('position', new BufferAttribute(new Float32Array([x, y, z]), 3));
    const marker = new Points(geo, mat);
    marker.renderOrder = 4;
    this.selectedMarker = marker;
    this.scene.add(marker);
    this.dirty = true;
  }

  /* --------------------------------------------------- 太阳与相机 */

  /** @param {{lat:number, lon:number}} sun 直射点 */
  setSun(sun) {
    const [x, y, z] = lonLatToVec3(sun.lon, sun.lat, 1);
    this.sunDirection.set(x, y, z).normalize();
    this.sunMarker.position.copy(this.sunDirection).multiplyScalar(EARTH_R * 1.008);
    this.earthMaterial.uniforms.uSunDir.value.copy(this.sunDirection);
    this.atmoMaterial.uniforms.uSunDir.value.copy(this.sunDirection);
    this.dirty = true;
  }

  focusOn(lon, lat, distance = 1.55) {
    this.targetAzimuth = lon;
    this.targetElevation = Math.max(-80, Math.min(80, lat));
    this.targetDistance = distance;
    this.autoRotate = false;
    this.dirty = true;
  }

  flyTo(lon, lat, distance) {
    // 取最短路径，避免跨 180° 时绕地球半圈
    let d = lon - this.targetAzimuth;
    while (d > 180) d -= 360;
    while (d < -180) d += 360;
    this.targetAzimuth = this.targetAzimuth + d;
    this.targetElevation = Math.max(-80, Math.min(80, lat));
    if (distance) this.targetDistance = distance;
    this.dirty = true;
  }

  _initInput() {
    const el = this.canvas;
    const pointers = new Map();
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let moved = 0;
    let pinchStart = 0;

    const degPerPx = () => 0.15 * (this.distance / 3.7);

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
      el.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1) {
        dragging = true;
        lastX = e.clientX;
        lastY = e.clientY;
        moved = 0;
        this.velocityAz = 0;
        this.velocityEl = 0;
        el.style.cursor = 'grabbing';
      } else if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinchStart = Math.hypot(a.x - b.x, a.y - b.y);
      }
    });

    el.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) {
        this._hover(e);
        return;
      }
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size >= 2) {
        const [a, b] = [...pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinchStart > 0) {
          this.targetDistance = clamp(this.targetDistance * (pinchStart / dist), 1.15, 6);
          this.dirty = true;
        }
        pinchStart = dist;
        return;
      }
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      moved += Math.abs(dx) + Math.abs(dy);
      const k = degPerPx();
      this.targetAzimuth -= dx * k;
      this.targetElevation = clamp(this.targetElevation + dy * k, -85, 85);
      this.velocityAz = -dx * k;
      this.velocityEl = dy * k;
      this.dirty = true;
    });

    const end = (e) => {
      pointers.delete(e.pointerId);
      if (pointers.size === 0) {
        if (dragging && moved < 5) this._pick(e);
        dragging = false;
        el.style.cursor = 'grab';
        pinchStart = 0;
      }
      if (pointers.size < 2) pinchStart = 0;
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);

    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = Math.exp(e.deltaY * 0.0011);
        this.targetDistance = clamp(this.targetDistance * factor, 1.15, 6);
        this.velocityAz = 0;
        this.velocityEl = 0;
        this.dirty = true;
      },
      { passive: false },
    );

    el.style.cursor = 'grab';
  }

  _hover(e) {
    if (!this.onHover) return;
    const hit = this._raycast(e);
    this.onHover(hit);
  }

  _raycast(e) {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    const ray = new Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const hits = ray.intersectObject(this.earth, false);
    if (!hits.length) return null;
    const p = hits[0].point;
    const [lon, lat] = vec3ToLonLat(p.x, p.y, p.z);
    return { lon, lat };
  }

  _pick(e) {
    const hit = this._raycast(e);
    if (!hit) return;
    const rect = this.canvas.getBoundingClientRect();
    if (this.handlers.onPick) {
      this.handlers.onPick(hit.lon, hit.lat, e.clientX - rect.left, e.clientY - rect.top);
    }
  }

  /* --------------------------------------------------- 循环 */

  resize() {
    const parent = this.canvas.parentElement || this.canvas;
    const w = Math.max(1, parent.clientWidth);
    const h = Math.max(1, parent.clientHeight);
    this.renderer.setSize(w, h, false);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.viewport = { w, h };
    this.dirty = true;
  }

  /** 当前球心在屏幕上的半径（像素），标签避让用 */
  screenRadius() {
    const { w, h } = this.viewport || { w: 1, h: 1 };
    const d = Math.max(1.0001, this.distance);
    const angular = Math.asin(Math.min(0.999, EARTH_R / d));
    const r = (Math.tan(angular) / Math.tan((this.camera.fov * DEG) / 2)) * (h / 2);
    return Math.min(r, Math.min(w, h) / 2);
  }

  project(lon, lat, radius = EARTH_R) {
    const [x, y, z] = lonLatToVec3(lon, lat, radius);
    const v = new Vector3(x, y, z).project(this.camera);
    const { w, h } = this.viewport || { w: 1, h: 1 };
    return {
      x: (v.x * 0.5 + 0.5) * w,
      y: (-v.y * 0.5 + 0.5) * h,
      visible: v.z < 1 && v.z > -1,
    };
  }

  /** 该点是否朝向相机（用于标签剔除） */
  isFacing(lon, lat) {
    const [x, y, z] = lonLatToVec3(lon, lat, EARTH_R);
    const p = new Vector3(x, y, z);
    const camDir = p.clone().normalize();
    const toCam = this.camera.position.clone().sub(p).normalize();
    return camDir.dot(toCam) > 0.06;
  }

  _loop() {
    this._raf = requestAnimationFrame(this._loop);

    const k = 0.18;
    let changed = false;
    if (Math.abs(this.targetAzimuth - this.azimuth) > 1e-4) {
      this.azimuth += (this.targetAzimuth - this.azimuth) * k;
      changed = true;
    }
    if (Math.abs(this.targetElevation - this.elevation) > 1e-4) {
      this.elevation += (this.targetElevation - this.elevation) * k;
      changed = true;
    }
    if (Math.abs(this.targetDistance - this.distance) > 1e-5) {
      this.distance += (this.targetDistance - this.distance) * 0.2;
      changed = true;
    }
    if (Math.abs(this.velocityAz) > 0.002 || Math.abs(this.velocityEl) > 0.002) {
      this.targetAzimuth += this.velocityAz;
      this.targetElevation = clamp(this.targetElevation + this.velocityEl, -85, 85);
      this.velocityAz *= 0.9;
      this.velocityEl *= 0.9;
      changed = true;
    }
    if (this.autoRotate) {
      this.targetAzimuth += 0.07;
      changed = true;
    }

    if (changed || this.dirty) {
      const az = this.azimuth * DEG;
      const el = this.elevation * DEG;
      const d = this.distance;
      this.camera.position.set(
        d * Math.cos(el) * Math.sin(az),
        d * Math.sin(el),
        d * Math.cos(el) * Math.cos(az),
      );
      this.camera.lookAt(0, 0, 0);
      this.camera.updateMatrixWorld();
      this.renderer.render(this.scene, this.camera);
      this.dirty = false;
      if (this.onAfterRender) this.onAfterRender();
    }
  }

  dispose() {
    cancelAnimationFrame(this._raf);
    this._resizeObserver.disconnect();
    this.renderer.dispose();
  }
}

function clamp(v, a, b) {
  return Math.max(a, Math.min(b, v));
}

/* ---- 几何构建 ---- */
function buildParallelSegments(lat, radius, maxStepDeg = 1) {
  const out = [];
  for (let lon = -180; lon < 180; lon += 1) {
    pushDensified(out, lon, lat, lon + 1, lat, radius, maxStepDeg);
  }
  return new Float32Array(out);
}

function buildGraticuleSegments(radius, stepDeg) {
  const out = [];
  for (let lon = -180; lon < 180; lon += stepDeg) {
    for (let lat = -90; lat < 90; lat += 2) {
      pushDensified(out, lon, lat, lon, lat + 2, radius, 2);
    }
  }
  for (let lat = -60; lat <= 60; lat += stepDeg) {
    for (let lon = -180; lon < 180; lon += 2) {
      pushDensified(out, lon, lat, lon + 2, lat, radius, 2);
    }
  }
  return new Float32Array(out);
}

