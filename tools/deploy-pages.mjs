/**
 * deploy-pages.mjs — 通过 GitHub REST API 建仓 + 推送提交 + 开启 Pages
 *
 * 为什么不用 git push：本机到 github.com:443 的 CONNECT 被代理拒绝（502），
 * 但 api.github.com 可用，因此改用 Git Data API 逐个上传 blob → tree → commit → ref。
 * 本地提交历史（父链、作者、时间、消息）原样保留。
 *
 * 用法：node tools/deploy-pages.mjs [--dry]
 * 依赖：gh CLI 已登录（用 `gh auth token` 取令牌，不落盘、不打印）。
 */
import { execFileSync, execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const OWNER = 'X-LSH';
const REPO = 'sun-globe';
const BRANCH = 'main';
const DRY = process.argv.includes('--dry');

const git = (...args) =>
  execFileSync('git', args, { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 }).toString('utf8').trim();

// Windows 下 execFileSync 不走 PATHEXT，gh 必须带 .exe 或全路径
const GH_BIN =
  ['C:/Program Files/GitHub CLI/gh.exe', 'gh.exe'].find((p) => (p.includes('/') ? existsSync(p) : true)) ||
  'gh';
const token = (() => {
  try {
    return execFileSync(GH_BIN, ['auth', 'token'], { maxBuffer: 4096 }).toString().trim();
  } catch {
    return execSync('gh auth token', { shell: 'cmd.exe' }).toString().trim();
  }
})();
if (!token) throw new Error('未取得 gh 令牌，先执行 gh auth login');

const API = 'https://api.github.com';

async function api(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'content-type': 'application/json',
      'user-agent': 'sun-globe-deploy',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const msg = data?.message || res.statusText;
    const err = new Error(`${method} ${path} → ${res.status} ${msg}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

/* ---------------------------------------------------------------- 1. 建仓 */
async function ensureRepo() {
  try {
    const repo = await api('GET', `/repos/${OWNER}/${REPO}`);
    console.log(`· 仓库已存在：${repo.full_name}（${repo.private ? '私有' : '公开'}）`);
    return repo;
  } catch (err) {
    if (err.status !== 404) throw err;
    console.log('· 创建仓库…');
    return api('POST', '/user/repos', {
      name: REPO,
      description: '交互式三维地球 · 全球日出日落查询（NOAA 算法 / DataV 中国省级边界）',
      homepage: `https://${OWNER.toLowerCase()}.github.io/${REPO}/`,
      private: false,
      has_issues: true,
      has_wiki: false,
      auto_init: false,
    });
  }
}

/**
 * Git Data API 在「空仓库」上会直接 409（Git Repository is empty），
 * 先用 Contents API 落一个占位文件把仓库变成非空，随后 force 更新 ref 覆盖掉它。
 */
async function ensureNonEmpty() {
  try {
    await api('GET', `/repos/${OWNER}/${REPO}/contents`);
  } catch (err) {
    if (err.status !== 404) throw err;
    console.log('· 空仓库，先写入占位提交以启用 Git Data API…');
    await api('PUT', `/repos/${OWNER}/${REPO}/contents/.nojekyll`, {
      message: 'init: 占位提交（随后会被正式提交覆盖）',
      content: Buffer.from(' ').toString('base64'),
    });
  }
}

/* ---------------------------------------------------------------- 2. 本地提交 */
function localCommits() {
  const shas = git('rev-list', '--reverse', 'HEAD').split('\n').filter(Boolean);
  return shas.map((sha) => {
    const meta = git('show', '-s', '--format=%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI%x00%B', sha);
    const [an, ae, ai, cn, ce, ci, ...rest] = meta.split('\x00');
    const files = git('ls-tree', '-r', sha)
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [info, path] = line.split('\t');
        const [mode, type, blob] = info.split(' ');
        return { path, mode, type, sha: blob };
      });
    return {
      sha,
      author: { name: an, email: ae, date: ai },
      committer: { name: cn, email: ce, date: ci },
      message: rest.join('\x00').trimEnd(),
      files,
    };
  });
}

/* ---------------------------------------------------------------- 3. 上传 blob */
async function uploadBlobs(commits) {
  const wanted = new Map(); // blob sha -> buffer
  for (const c of commits) {
    for (const f of c.files) {
      if (f.type !== 'blob' || wanted.has(f.sha)) continue;
      wanted.set(f.sha, execFileSync('git', ['cat-file', 'blob', f.sha], {
        cwd: ROOT,
        maxBuffer: 128 * 1024 * 1024,
      }));
    }
  }
  const total = wanted.size;
  console.log(`· 需上传 ${total} 个 blob（GitHub 端按内容 sha 去重）`);

  const remote = new Map();
  let done = 0;
  const queue = [...wanted.entries()];
  const workers = Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const [sha, buf] = queue.shift();
      if (DRY) {
        remote.set(sha, sha);
        done += 1;
        continue;
      }
      const res = await api('POST', `/repos/${OWNER}/${REPO}/git/blobs`, {
        content: buf.toString('base64'),
        encoding: 'base64',
      });
      remote.set(sha, res.sha);
      done += 1;
      if (done % 8 === 0 || done === total) process.stdout.write(`\r  ${done}/${total}`);
    }
  });
  await Promise.all(workers);
  process.stdout.write(`\r  ${total}/${total} 完成\n`);
  return remote;
}

/* ---------------------------------------------------------------- 4. tree/commit/ref */
async function pushCommits(commits, blobMap) {
  let parent = null;
  let lastCommit = null;
  for (const [i, c] of commits.entries()) {
    const tree = c.files.map((f) => ({
      path: f.path,
      mode: f.mode === '100755' ? '100755' : f.mode === '120000' ? '120000' : '100644',
      type: f.type === 'commit' ? 'commit' : 'blob',
      sha: f.type === 'commit' ? f.sha : blobMap.get(f.sha),
    }));
    const treeRes = DRY
      ? { sha: `dry-tree-${i}` }
      : await api('POST', `/repos/${OWNER}/${REPO}/git/trees`, { tree });
    const body = {
      message: c.message,
      tree: treeRes.sha,
      parents: parent ? [parent] : [],
      author: c.author,
      committer: c.committer,
    };
    lastCommit = DRY ? `dry-commit-${i}` : (await api('POST', `/repos/${OWNER}/${REPO}/git/commits`, body)).sha;
    console.log(`  [${i + 1}/${commits.length}] ${c.sha.slice(0, 7)} → ${lastCommit.slice(0, 7)} ${c.message.split('\n')[0]}`);
    parent = lastCommit;
  }
  return lastCommit;
}

async function updateRef(sha) {
  try {
    await api('GET', `/repos/${OWNER}/${REPO}/git/ref/heads/${BRANCH}`);
    await api('PATCH', `/repos/${OWNER}/${REPO}/git/refs/heads/${BRANCH}`, { sha, force: true });
    console.log(`· 已更新 ${BRANCH} → ${sha.slice(0, 7)}`);
  } catch (err) {
    if (err.status !== 404) throw err;
    await api('POST', `/repos/${OWNER}/${REPO}/git/refs`, { ref: `refs/heads/${BRANCH}`, sha });
    console.log(`· 已创建 ${BRANCH} → ${sha.slice(0, 7)}`);
  }
}

/* ---------------------------------------------------------------- 5. Pages */
async function enablePages() {
  let pages = null;
  try {
    pages = await api('GET', `/repos/${OWNER}/${REPO}/pages`);
  } catch (err) {
    if (err.status !== 404) throw err;
  }
  if (pages) {
    console.log(`· Pages 已启用：${pages.html_url}（${pages.status || 'building'}）`);
    return pages;
  }
  const created = await api('POST', `/repos/${OWNER}/${REPO}/pages`, {
    source: { branch: BRANCH, path: '/' },
    build_type: 'legacy',
  });
  console.log(`· 已启用 Pages：${created.html_url || ''}`);
  return created;
}

async function waitBuild() {
  for (let i = 0; i < 40; i += 1) {
    const p = await api('GET', `/repos/${OWNER}/${REPO}/pages`);
    const b = await api('GET', `/repos/${OWNER}/${REPO}/pages/builds/latest`).catch(() => null);
    const state = b?.status || p.status;
    process.stdout.write(`\r  Pages 构建：${state}${b?.error?.message ? ` (${b.error.message})` : ''}   `);
    if (state === 'built') {
      process.stdout.write('\n');
      return p;
    }
    if (state === 'errored') {
      process.stdout.write('\n');
      throw new Error(`Pages 构建失败：${b?.error?.message || 'unknown'}`);
    }
    await new Promise((r) => setTimeout(r, 6000));
  }
  process.stdout.write('\n');
  throw new Error('Pages 构建超时');
}

/* ---------------------------------------------------------------- main */
async function main() {
  console.log(`部署 ${OWNER}/${REPO} → GitHub Pages${DRY ? '（干跑）' : ''}`);
  await ensureRepo();
  await ensureNonEmpty();
  const commits = localCommits();
  console.log(`· 本地提交 ${commits.length} 个，最新 ${commits.at(-1).sha.slice(0, 7)}`);
  const blobMap = await uploadBlobs(commits);
  const head = await pushCommits(commits, blobMap);
  if (!DRY) {
    await updateRef(head);
    await enablePages();
    const pages = await waitBuild();
    console.log(`\n✓ https://${OWNER.toLowerCase()}.github.io/${REPO}/`);
    console.log(`  Pages 状态：${pages.status}｜来源：${pages.source?.branch}${pages.source?.path}`);
  }
}

main().catch((err) => {
  console.error(`\n✗ ${err.message}`);
  if (err.data) console.error(JSON.stringify(err.data).slice(0, 400));
  process.exitCode = 1;
});
