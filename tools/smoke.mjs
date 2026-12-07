/**
 * smoke.mjs — 真实浏览器冒烟测试（Chrome DevTools Protocol，无第三方依赖）
 *
 * 做三件事：
 *   1. 起一个 Chrome（headless=new），打开应用，收集 console / 异常。
 *   2. 在页面里跑天文与交互断言（日出日落时刻、晨昏线一致性、搜索、时间流速）。
 *   3. 截图并存到 .tmp/shots/，同时把截图回灌页面统计像素，确认地球真的画出来了。
 *
 * 用法：node tools/smoke.mjs [url]
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const SHOTS = resolve(ROOT, '.tmp/shots');
const URL_APP = process.argv[2] || 'http://127.0.0.1:5173/';
const PORT = 9333 + Math.floor(Math.random() * 200);
const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => existsSync(p));

if (!CHROME) {
  console.error('✗ 未找到 Chrome / Edge');
  process.exit(1);
}
mkdirSync(SHOTS, { recursive: true });
const profile = resolve(ROOT, `.tmp/chrome-${PORT}`);
rmSync(profile, { recursive: true, force: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    '--window-size=1440,900',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--enable-unsafe-swiftshader',
    '--use-angle=swiftshader',
    'about:blank',
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);

chrome.stderr.on('data', (d) => {
  const t = String(d);
  if (/DevTools listening|error/i.test(t) && process.env.SMOKE_DEBUG) process.stderr.write(t);
});
chrome.on('exit', (code) => {
  if (process.env.SMOKE_DEBUG) console.error('chrome exited', code);
});

chrome.stderr.on('data', (d) => {
  const t = String(d);
  if (/DevTools listening|error/i.test(t) && process.env.SMOKE_DEBUG) process.stderr.write(t);
});
chrome.on('exit', (code) => {
  if (process.env.SMOKE_DEBUG) console.error('chrome exited', code);
});

let ws;
let msgId = 0;
const pending = new Map();
const consoleErrors = [];
const pageErrors = [];

function send(method, params = {}, sessionId) {
  const id = ++msgId;
  return new Promise((resolveP, rejectP) => {
    pending.set(id, { resolve: resolveP, reject: rejectP });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
}

async function connect() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      /* not ready */
    }
    await sleep(250);
  }
  throw new Error('Chrome 调试端口未就绪');
}

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function shoot(name) {
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const file = resolve(SHOTS, name);
  writeFileSync(file, Buffer.from(shot.data, 'base64'));
  return { file, data: shot.data };
}

/** 在页面里执行表达式（可返回 Promise） */
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description || 'evaluate failed');
  }
  return r.result.value;
}

async function main() {
  const wsUrl = await connect();
  ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve: ok, reject: no } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) no(new Error(msg.error.message));
      else ok(msg.result);
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      pageErrors.push(msg.params.exceptionDetails.exception?.description || 'exception');
    }
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      consoleErrors.push(`${msg.params.entry.text} ${msg.params.entry.url || ''}`);
    }
  };

  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send('Page.navigate', { url: URL_APP });

  // 等待应用就绪
  let ready = false;
  for (let i = 0; i < 120; i += 1) {
    try {
      ready = await evaluate('Boolean(window.__appReady)');
    } catch {
      ready = false;
    }
    if (ready) break;
    await sleep(250);
  }
  check('应用启动完成（window.__appReady）', ready);

  if (!ready) {
    const text = await evaluate('document.getElementById("loader-text")?.textContent || ""');
    console.log(`  加载状态文案：${text}`);
    throw new Error('应用未能启动');
  }

  await sleep(1200);
  const initial = await shoot('globe-initial.png');
  check('初始视角截图', existsSync(initial.file), initial.file);

  const initialStats = await evaluate(`(async () => {
    const res = await fetch('data:image/png;base64,${initial.data}');
    const bmp = await createImageBitmap(await res.blob());
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(bmp, 0, 0);
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    let lit = 0, warm = 0, total = 0, sum = 0, blueish = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i+1], b = data[i+2];
      total++;
      const lum = 0.2126*r + 0.7152*g + 0.0722*b;
      sum += lum;
      if (lum > 42) lit++;
      if (r > 190 && g > 90 && g < 210 && b < 130) warm++;
      if (b > 40 && b > r + 8) blueish++;
    }
    return { w: c.width, h: c.height, litRatio: lit/total, warm, blueish, avg: sum/total };
  })()`);
  check('初始画面有效（非全黑）', initialStats.litRatio > 0.14, `亮像素 ${(initialStats.litRatio*100).toFixed(1)}%，均值 ${initialStats.avg.toFixed(1)}`);
  check('地球球面可见（大面积蓝色像素）', initialStats.blueish / (initialStats.w * initialStats.h) > 0.2, `${(initialStats.blueish/(initialStats.w*initialStats.h)*100).toFixed(0)}%`);
  check('晨昏线暖色可见', initialStats.warm > 500, `暖色像素 ${initialStats.warm}`);

  /* ---------------- 天文断言 ---------------- */
  const fixture = JSON.parse(readFileSync(resolve(ROOT, 'tests/fixtures/reference-sun.json'), 'utf8'));
  const cases = fixture.cases.filter((c) => c.sunrise && c.sunset);
  let worst = 0;
  let worstId = '';
  for (const c of cases) {
    const [y, m, d] = c.date.split('-').map(Number);
    const got = await evaluate(
      `(() => { const t = window.__sunGlobe.sunTimes(${JSON.stringify({ year: y, month: m, day: d })}, ${c.lat}, ${c.lon});
        return { r: t.sunrise, s: t.sunset }; })()`,
    );
    const dr = Math.abs(got.r - c.sunrise) / 1000;
    const ds = Math.abs(got.s - c.sunset) / 1000;
    const d0 = Math.max(dr, ds);
    if (d0 > worst) {
      worst = d0;
      worstId = c.id;
    }
  }
  check(`日出日落与 NOAA 参考值偏差 ≤ 90s（${cases.length} 组）`, worst <= 90, `最大 ${worst.toFixed(0)}s @ ${worstId}`);

  // 晨昏线一致性：在「日出时刻」，该点的几何高度角必须正好是 −0.833°
  const horizon = await evaluate(`(() => {
    const A = window.__sunGlobe;
    let worst = 0, at = null;
    for (const [lat, lon, d] of [[39.9042, 116.4074, [2026,6,21]], [-33.8688, 151.2093, [2026,1,15]], [51.5074, -0.1278, [2026,3,20]], [64.1466, -21.9426, [2026,6,21]]]) {
      const t = A.sunTimes({ year: d[0], month: d[1], day: d[2] }, lat, lon);
      if (t.sunrise == null) continue;
      const e1 = A.elevationGeometric(t.sunrise, lat, lon);
      const e2 = A.elevationGeometric(t.sunset, lat, lon);
      if (Math.abs(e1 + 0.833) > worst) { worst = Math.abs(e1 + 0.833); at = 'sunrise ' + lat; }
      if (Math.abs(e2 + 0.833) > worst) { worst = Math.abs(e2 + 0.833); at = 'sunset ' + lat; }
    }
    return { worst, at };
  })()`);
  check(
    '日出/日落时刻与视地平线（−0.833°）自洽',
    horizon.worst < 0.02,
    `最大偏差 ${horizon.worst.toFixed(4)}° @ ${horizon.at}`,
  );

  /* ---------------- 交互断言 ---------------- */
  const search = await evaluate(`(() => {
    const r = window.__sunGlobe.searchCities('上海');
    return r.length ? { zh: r[0].zh, n: r.length } : null;
  })()`);
  check('搜索「上海」命中', Boolean(search && search.zh === '上海'), search ? `${search.n} 条结果` : '无结果');

  const select = await evaluate(`(() => {
    const city = window.__sunGlobe.searchCities('拉萨')[0];
    window.__sunGlobe.selectCity(city, { fly: true });
    return document.getElementById('place-name').textContent;
  })()`);
  check('选择拉萨后面板更新', select === '拉萨', select);

  await sleep(700);
  const card = await evaluate(`(() => ({
    rise: document.getElementById('sun-rise').textContent,
    set: document.getElementById('sun-set').textContent,
    length: document.getElementById('sun-length').textContent,
    clock: document.getElementById('local-time').textContent,
    zone: document.getElementById('local-zone').textContent,
  }))()`);
  check(
    '日出/日落/白昼读数齐全',
    /^\d{2}:\d{2}$/.test(card.rise) && /^\d{2}:\d{2}$/.test(card.set) && card.length.includes('小时'),
    `${card.rise} / ${card.set} / ${card.length} / ${card.zone}`,
  );

  // 时间流速：180× 时页面时间应明显快于真实时间
  await evaluate(`document.querySelector('[data-speed="180"]').click()`);
  await sleep(120);
  const fast = await evaluate(`(async () => {
    const A = window.__sunGlobe;
    const t0 = A.simNow();
    const w0 = Date.now();
    await new Promise(r => setTimeout(r, 600));
    const t1 = A.simNow();
    const w1 = Date.now();
    return { sim: t1 - t0, real: w1 - w0, rate: A.state.rate };
  })()`);
  check(
    '时间流速可快进（模拟时间推进快于真实）',
    fast.sim > fast.real * 5,
    `模拟 ${(fast.sim / 1000).toFixed(1)}s / 真实 ${(fast.real / 1000).toFixed(1)}s（×${fast.rate}）`,
  );

  /* ---------------- 像素断言 ---------------- */
  await evaluate(`(() => {
    const A = window.__sunGlobe;
    A.state.live = false;
    A.state.rate = 0;
    A.state.base = Date.parse('2026-06-21T04:00:00Z');
    A.state.anchor = performance.now();
    A.view.flyTo(96, 30, 2.1);
  })()`);
  await sleep(1400);
  const shot = await shoot('globe-city.png');
  check('城市视角截图', existsSync(shot.file), shot.file);

  const stats = await evaluate(`(async () => {
    const res = await fetch('data:image/png;base64,${shot.data}');
    const blob = await res.blob();
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(bmp, 0, 0);
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    let lit = 0, warm = 0, total = 0, sum = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i+1], b = data[i+2];
      total++;
      const lum = 0.2126*r + 0.7152*g + 0.0722*b;
      sum += lum;
      if (lum > 42) lit++;
      if (r > 190 && g > 90 && g < 210 && b < 130) warm++;
    }
    return { w: c.width, h: c.height, litRatio: lit/total, warm, avg: sum/total };
  })()`);
  check('城市视角画面有效', stats.litRatio > 0.12, `亮像素占比 ${(stats.litRatio * 100).toFixed(1)}%，均值 ${stats.avg.toFixed(1)}`);

  /* ---------------- 报错 ---------------- */
  check('无页面异常', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));
  check('无 console 错误', consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${failed.length ? '✗' : '✓'} ${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(`\n✗ 冒烟测试异常：${err.message}`);
    if (pageErrors.length) console.error(pageErrors.join('\n'));
    if (consoleErrors.length) console.error(consoleErrors.join('\n'));
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
    chrome.kill();
    await sleep(300);
    rmSync(profile, { recursive: true, force: true });
  });
