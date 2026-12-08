/**
 * labels.js — 画布标签层
 *
 * 用 Canvas2D 叠在地球上，而不是几百个 DOM 节点：投影 + 碰撞剔除都在一帧内完成。
 * 标签按分数排序后贪心占位，保证「首都 > 大城市 > 省名 > 国名」的阅读优先级。
 */

const STYLES = {
  country: { font: '500 12px', color: 'rgba(150,183,205,0.78)', spacing: 0.6, dy: 0 },
  province: { font: '600 12px', color: 'rgba(240,199,148,0.72)', spacing: 0.3, dy: 0 },
  'cn-prov': { font: '700 13px', color: 'rgba(255,226,178,0.98)', spacing: 0.2, dy: 0 },
  'cn-city': { font: '500 12px', color: 'rgba(240,186,124,0.9)', spacing: 0.2, dy: 0 },
  capital: { font: '600 12px', color: 'rgba(210,236,255,0.95)', spacing: 0.2, dy: 0 },
  city: { font: '400 11px', color: 'rgba(158,199,222,0.82)', spacing: 0.2, dy: 0 },
  lat: { font: '500 11px', color: 'rgba(122,168,196,0.8)', spacing: 0.8, dy: 0 },
};

const FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif';

export class LabelLayer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.items = [];
    this.selectedId = null;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.cell = 7;
    // 左上角品牌区留白，避免标签压到标题上
    this.avoid = [];
    // 左上角品牌区留白，避免标签压到标题上
    this.avoid = [];
  }

  setItems(items) {
    this.items = items;
  }

  resize(w, h) {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.w = w;
    this.h = h;
  }

  /**
   * @param {import('../render/globe.js').GlobeView} view
   * @param {{distance:number, sunDir?:{x:number,y:number,z:number}}} state
   */
  render(view, state) {
    const ctx = this.ctx;
    const { w, h } = this;
    if (!w || !h) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const sun = state.sunDir;
    const DEG = Math.PI / 180;
    // 昼侧标签全亮（靠投影增强可读性），夜侧压到 55%，避免暗面被文字填满
    const alphaAt = (lon, lat) => {
      if (!sun) return 1;
      const phi = lat * DEG;
      const lam = lon * DEG;
      const cp = Math.cos(phi);
      const lit = cp * Math.sin(lam) * sun.x + Math.sin(phi) * sun.y + cp * Math.cos(lam) * sun.z;
      const t = Math.min(1, Math.max(0, (lit + 0.05) / 0.25));
      return 0.55 + 0.45 * (t * t * (3 - 2 * t));
    };

    const zoomIn = state.distance < 2.35;
    const zoomOut = state.distance > 2.9;

    const candidates = [];
    for (const item of this.items) {
      if (item.maxDistance && state.distance > item.maxDistance) continue;
      if (item.minDistance && state.distance < item.minDistance) continue;
      if (!view.isFacing(item.lon, item.lat)) continue;
      const p = view.project(item.lon, item.lat, 1.004);
      if (p.x < -60 || p.x > w + 60 || p.y < -30 || p.y > h + 30) continue;
      let score = item.score || 0;
      if (item.id === this.selectedId) score += 1000;
      if (item.kind === 'country' && zoomOut) score += 26;
      if (item.kind === 'country' && zoomIn) score -= 34;
      if (item.kind === 'province' && zoomIn) score += 24;
      if (item.kind === 'province' && zoomOut) score -= 26;
      if (item.kind === 'cn-city' && zoomIn) score += 18;
      if (item.kind === 'city' && zoomIn) score += 16;
      if (item.kind === 'city' && zoomOut) score -= 18;
      candidates.push({ ...item, x: p.x, y: p.y, score });
    }
    candidates.sort((a, b) => b.score - a.score);

    const cols = Math.ceil(w / this.cell);
    const rows = Math.ceil(h / this.cell);
    const grid = new Uint8Array(cols * rows);

    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';

    for (const item of candidates) {
      const style = STYLES[item.kind] || STYLES.city;
      const font = `${style.font} ${FONT_STACK}`;
      ctx.font = font;
      const text = item.text;
      const width = ctx.measureText(text).width + (style.spacing || 0) * text.length;
      const pad = 3;
      const anchorRight = item.anchor === 'right';
      const x = anchorRight ? item.x - width - 9 : item.x + 9;
      const y = item.y + style.dy;
      if (this.avoid.some((r) => x < r.x + r.w && x + width > r.x && y > r.y - 8 && y < r.y + r.h)) continue;
      if (this.avoid.some((r) => x < r.x + r.w && x + width > r.x && y > r.y - 8 && y < r.y + r.h)) continue;
      const x0 = Math.floor((x - pad) / this.cell);
      const x1 = Math.floor((x + width + pad) / this.cell);
      const y0 = Math.floor((y - 7 - pad) / this.cell);
      const y1 = Math.floor((y + 7 + pad) / this.cell);
      if (x0 < 0 || y0 < 0 || x1 >= cols || y1 >= rows) continue;

      let blocked = false;
      for (let cy = y0; cy <= y1 && !blocked; cy += 1) {
        for (let cx = x0; cx <= x1; cx += 1) {
          if (grid[cy * cols + cx]) {
            blocked = true;
            break;
          }
        }
      }
      if (blocked) continue;
      for (let cy = y0; cy <= y1; cy += 1) {
        for (let cx = x0; cx <= x1; cx += 1) grid[cy * cols + cx] = 1;
      }

      const isSelected = item.id === this.selectedId;
      ctx.save();
      ctx.globalAlpha = isSelected ? 1 : alphaAt(item.lon, item.lat);
      if (isSelected) {
        ctx.shadowColor = 'rgba(255,214,140,0.85)';
        ctx.shadowBlur = 12;
      } else {
        ctx.shadowColor = 'rgba(0,0,0,0.85)';
        ctx.shadowBlur = 4;
      }
      ctx.fillStyle = isSelected ? '#fff4d6' : style.color;
      if (style.spacing) {
        drawSpaced(ctx, text, x, y, style.spacing);
      } else {
        ctx.fillText(text, x, y);
      }
      ctx.restore();

      if (isSelected) {
        ctx.strokeStyle = 'rgba(255,214,140,0.75)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(item.x + 3, item.y);
        ctx.lineTo(x - 3, y);
        ctx.stroke();
      }
    }
  }
}

/** 带字距的文本绘制（中文标题加一点疏排更稳） */
function drawSpaced(ctx, text, x, y, spacing) {
  let cursor = x;
  for (const ch of text) {
    ctx.fillText(ch, cursor, y);
    cursor += ctx.measureText(ch).width + spacing;
  }
}
