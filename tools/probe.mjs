/**
 * probe.mjs — 临时调试工具：在真实浏览器里执行一段表达式并回传结果 / 截图
 * 用法：node tools/probe.mjs "表达式" [--shot 文件名]
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const SHOTS = resolve(ROOT, '.tmp/shots');
const APP = process.env.APP_URL || 'http://127.0.0.1:5173/';
const VW = Number(process.env.VW || 1440);
const VH = Number(process.env.VH || 900);
const PORT = 9700 + Math.floor(Math.random() * 200);
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(SHOTS, { recursive: true });

const profile = resolve(ROOT, `.tmp/probe-${PORT}`);
rmSync(profile, { recursive: true, force: true });
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    `--window-size=${VW},${VH}`,
    '--hide-scrollbars',
    '--no-first-run',
    '--enable-unsafe-swiftshader',
    '--use-angle=swiftshader',
    'about:blank',
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);

let ws;
let id = 0;
const pending = new Map();
const send = (method, params = {}) =>
  new Promise((ok, no) => {
    const i = ++id;
    pending.set(i, { ok, no });
    ws.send(JSON.stringify({ id: i, method, params }));
  });

async function main() {
  let url = null;
  for (let i = 0; i < 60 && !url; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      url = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl || null;
    } catch {
      /* retry */
    }
    if (!url) await sleep(250);
  }
  if (!url) throw new Error('chrome not ready');

  ws = new WebSocket(url);
  await new Promise((ok, no) => {
    ws.onopen = ok;
    ws.onerror = no;
  });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { ok, no } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? no(new Error(m.error.message)) : ok(m.result);
    }
  };

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: VW, height: VH, deviceScaleFactor: 1, mobile: VW < 700 });
  await send('Page.navigate', { url: APP });
  for (let i = 0; i < 120; i += 1) {
    const r = await send('Runtime.evaluate', { expression: 'Boolean(window.__appReady)', returnByValue: true });
    if (r.result.value) break;
    await sleep(250);
  }
  await sleep(900);

  const expr = process.argv[2] || '1';
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) console.log('EXCEPTION', r.exceptionDetails.exception?.description);
  else console.log(JSON.stringify(r.result.value, null, 2));

  if (process.argv.includes('--shot')) {
    const name = process.argv[process.argv.indexOf('--shot') + 1] || 'probe.png';
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(resolve(SHOTS, name), Buffer.from(shot.data, 'base64'));
    console.log('saved', resolve(SHOTS, name));
  }
}

main()
  .catch((e) => console.error('probe failed:', e.message))
  .finally(async () => {
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
    chrome.kill();
    await sleep(200);
    if (existsSync(profile)) rmSync(profile, { recursive: true, force: true });
  });
