/**
 * mini 播放器封面 UI 自动化验证（Playwright，驱动真实 desktop 构建产物 + mock API）。
 * 运行前需启动 mock-api.mjs 与 desktop preview 服务。
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright-core'));
} catch {
  ({ chromium } = require('/tmp/bookdock-e2e/node_modules/playwright-core'));
}

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPORT_DIR = join(SCRIPT_DIR, '..');
const EV = join(REPORT_DIR, 'evidence');
mkdirSync(EV, { recursive: true });

const APP = process.env.APP_URL || 'http://localhost:4173';
const API = process.env.API_URL || 'http://localhost:18088/api';

const chromeCandidates = [
  join(homedir(), 'Library/Caches/ms-playwright/chromium-1259/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
  join(homedir(), 'Library/Caches/ms-playwright/chromium_headless_shell-1259/chrome-headless-shell-mac-arm64/chrome-headless-shell'),
];
const executablePath = chromeCandidates.find((p) => existsSync(p));
if (!executablePath) throw new Error('no chromium executable found');

const USER = {
  id: 'u1',
  username: 'tester',
  nickname: '测试用户',
  isAdmin: false,
  membership: 'free',
};

const MINI = 'div.fixed.inset-x-0.bottom-0.z-50';
const checks = [];
function check(id, name, pass, detail = '') {
  checks.push({ id, name, pass: !!pass, detail: String(detail) });
  console.log(`${pass ? 'PASS' : 'FAIL'} [${id}] ${name}${detail ? ` — ${detail}` : ''}`);
}

function pngSize(file) {
  const buf = readFileSync(file);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

async function newPage(browser, errors) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    locale: 'zh-CN',
    serviceWorkers: 'block',
  });
  await context.addInitScript(({ apiBase }) => {
    localStorage.setItem('bookdock_auth_token', 'mock-token');
    localStorage.setItem('bookdock_auth_user', JSON.stringify({
      id: 'u1', username: 'tester', nickname: '测试用户', isAdmin: false, membership: 'free',
    }));
    localStorage.setItem('bookdock_server_address', apiBase);
  }, { apiBase: API });

  const page = await context.newPage();
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.console.push(msg.text().slice(0, 240));
  });
  page.on('pageerror', (err) => errors.page.push(String(err).slice(0, 240)));
  page.on('requestfailed', (req) => {
    const failure = req.failure()?.errorText || '';
    // 场景 3 故意请求 404 封面，Chromium 可能不触发 requestfailed（收到 404 响应）
    errors.failed.push(`${req.method()} ${req.url()} :: ${failure}`);
  });
  return { context, page };
}

/**
 * 从书库进入指定书籍 → 详情 → 听书 → 播放 → 返回详情页，等待 mini 播放器出现。
 * 全程 SPA 内跳转（点击驱动），保证单例 TTSManager 不被页面刷新销毁。
 */
async function enterMiniPlayer(page, bookId, bookTitle) {
  await page.goto(`${APP}/library`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.locator(`h3[title="${bookTitle}"]`).waitFor({ state: 'visible', timeout: 30000 });
  await page.locator(`h3[title="${bookTitle}"]`).click();
  await page.waitForURL(`**/book/${bookId}/detail`, { timeout: 20000 });

  const ttsBtn = page.locator('button[title="听书"]').first();
  await ttsBtn.waitFor({ state: 'visible', timeout: 20000 });
  await ttsBtn.click();
  await page.waitForURL(`**/book/${bookId}/tts**`, { timeout: 20000 });

  const playBtn = page.locator('button.tts-play');
  await playBtn.waitFor({ state: 'visible', timeout: 20000 });
  await page.locator('.read-body').waitFor({ state: 'visible', timeout: 20000 });
  await page.waitForFunction(() => {
    const b = document.querySelector('button.tts-play');
    return b && !b.disabled;
  }, null, { timeout: 20000 });

  await playBtn.click();
  // 进入播放态（aria-label 由「播放」变为「暂停」）
  await page.waitForFunction(() => {
    const b = document.querySelector('button.tts-play');
    return b && b.getAttribute('aria-label') === '暂停';
  }, null, { timeout: 30000 });

  // 返回 → 详情页（SPA history back），全局播放不中断，mini 播放器接管
  await page.locator('button.tts-back').click();
  await page.waitForURL(`**/book/${bookId}/detail`, { timeout: 20000 });
  await page.locator(MINI).waitFor({ state: 'visible', timeout: 20000 });
}

async function miniSnapshot(page) {
  return page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return null;
    const img = root.querySelector('img');
    const rect = root.getBoundingClientRect();
    const imgRect = img ? img.getBoundingClientRect() : null;
    return {
      text: (root.innerText || '').replace(/\s+/g, ' ').trim(),
      hasImg: !!img,
      imgSrc: img ? img.getAttribute('src') : null,
      imgComplete: img ? img.complete : null,
      naturalWidth: img ? img.naturalWidth : null,
      naturalHeight: img ? img.naturalHeight : null,
      imgBox: imgRect ? { w: Math.round(imgRect.width), h: Math.round(imgRect.height) } : null,
      barHeight: Math.round(rect.height),
      hasFallbackIcon: !!root.querySelector('svg.lucide-headphones'),
      buttons: Array.from(root.querySelectorAll('button')).map((b) => b.getAttribute('title')),
    };
  }, MINI);
}

async function main() {
  // 确认 mock API 可达
  const ping = await fetch(`${API}/auth/me`).catch(() => null);
  if (!ping || !ping.ok) throw new Error(`mock api not reachable at ${API}`);

  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [
      '--font-render-hinting=none',
      '--hide-scrollbars',
      '--autoplay-policy=no-user-gesture-required',
      '--mute-audio',
    ],
  });

  const scenarioResults = {};

  // ── 场景 A：有封面 → mini 播放器应显示真实书封 ─────────────────────
  {
    const errors = { console: [], page: [], failed: [] };
    const { context, page } = await newPage(browser, errors);
    const t0 = Date.now();
    await enterMiniPlayer(page, 'b1', '三体');
    const loadMs = Date.now() - t0;

    const snap = await miniSnapshot(page);
    check('A1', 'mini 播放器在详情页底部出现（返回后播放不中断）', !!snap && snap.barHeight >= 60, `barHeight=${snap?.barHeight}ms=${loadMs}`);
    check('A2', 'mini 播放器文案包含书名「三体」与章节名', !!snap && snap.text.includes('三体') && snap.text.includes('第一章 科学边界'), snap?.text);
    check('A3', 'mini 播放器渲染封面 <img> 且 src 指向书封地址', !!snap?.hasImg && snap.imgSrc === 'http://localhost:18088/covers/santi.svg', snap?.imgSrc);
    check('A4', '封面图片实际加载成功（naturalWidth > 0，无破图）', !!snap && snap.imgComplete && snap.naturalWidth === 300 && snap.naturalHeight === 420, `natural=${snap?.naturalWidth}x${snap?.naturalHeight}`);
    check('A5', '封面上视觉尺寸为 36×48（3:4 书封缩略图）', !!snap?.imgBox && snap.imgBox.w === 36 && snap.imgBox.h === 48, JSON.stringify(snap?.imgBox));
    check('A6', '有封面时不显示耳机占位图标', !!snap && !snap.hasFallbackIcon, `hasFallback=${snap?.hasFallbackIcon}`);
    check('A7', 'mini 播放器提供 暂停/停止播放 两个控制按钮', !!snap && snap.buttons.includes('暂停') && snap.buttons.includes('停止播放'), JSON.stringify(snap?.buttons));

    await page.screenshot({ path: join(EV, '01-mini-player-with-cover.png') });
    await page.locator(MINI).screenshot({ path: join(EV, '01-mini-player-with-cover-bar.png') });

    // mini 暂停 → 播放
    await page.locator(`${MINI} button[title="暂停"]`).click();
    await page.waitForFunction((sel) => {
      const root = document.querySelector(sel);
      return root && !!root.querySelector('button[title="播放"]');
    }, MINI, { timeout: 10000 });
    const paused = await miniSnapshot(page);
    check('A8', '点击 mini 暂停按钮后切换为「播放」按钮', !!paused && paused.buttons.includes('播放'), JSON.stringify(paused?.buttons));
    await page.screenshot({ path: join(EV, '02-mini-player-paused.png') });
    await page.locator(`${MINI} button[title="播放"]`).click();
    await page.waitForFunction((sel) => {
      const root = document.querySelector(sel);
      return root && !!root.querySelector('button[title="暂停"]');
    }, MINI, { timeout: 10000 });

    // 点击 mini 播放器 → 回到对应听书页，mini 隐藏，播放继续
    await page.locator(MINI).click({ position: { x: 700, y: 30 } });
    await page.waitForURL('**/book/b1/tts', { timeout: 15000 });
    await page.waitForFunction((sel) => !document.querySelector(sel), MINI, { timeout: 10000 });
    const resumedTitle = await page.locator('button.tts-play').getAttribute('aria-label');
    check('A9', '点击 mini 跳回听书页且保持播放中（听书页不显示 mini）', resumedTitle === '暂停', `tts-play aria-label=${resumedTitle}`);
    await page.screenshot({ path: join(EV, '03-back-to-tts-playing.png') });

    // 再返回详情页，测试停止按钮
    await page.locator('button.tts-back').click();
    await page.waitForURL('**/book/b1/detail', { timeout: 15000 });
    await page.locator(MINI).waitFor({ state: 'visible', timeout: 10000 });
    await page.locator(`${MINI} button[title="停止播放"]`).click();
    await page.locator(MINI).waitFor({ state: 'detached', timeout: 10000 });
    check('A10', '点击停止播放后 mini 播放器关闭', true, 'mini detached');

    const nonExpectedConsole = errors.console.filter((t) => !/favicon|Failed to load resource/i.test(t));
    check('A11', '场景 A 无 pageerror / 无异常 console.error', errors.page.length === 0 && nonExpectedConsole.length === 0, `page=${errors.page.length} console=${nonExpectedConsole.length}`);
    scenarioResults.A = { snap, errors, checks: checks.filter((c) => c.id.startsWith('A')) };
    await context.close();
  }

  // ── 场景 B：无封面字段 → 回退显示耳机图标，不出现破图 ─────────────
  {
    const errors = { console: [], page: [], failed: [] };
    const { context, page } = await newPage(browser, errors);
    await enterMiniPlayer(page, 'b2', '没有封面的书');
    const snap = await miniSnapshot(page);
    check('B1', '无封面书籍：mini 播放器不渲染 <img>', !!snap && !snap.hasImg, `hasImg=${snap?.hasImg}`);
    check('B2', '无封面书籍：回退显示耳机占位图标', !!snap && snap.hasFallbackIcon, `hasFallback=${snap?.hasFallbackIcon}`);
    check('B3', '无封面书籍：标题与章节文案正常', !!snap && snap.text.includes('没有封面的书'), snap?.text);

    await page.screenshot({ path: join(EV, '04-mini-player-no-cover.png') });
    await page.locator(MINI).screenshot({ path: join(EV, '04-mini-player-no-cover-bar.png') });
    scenarioResults.B = { snap, errors, checks: checks.filter((c) => c.id.startsWith('B')) };
    await context.close();
  }

  // ── 场景 C：封面地址 404 → onError 后回退耳机图标 ─────────────────
  {
    const errors = { console: [], page: [], failed: [] };
    const { context, page } = await newPage(browser, errors);
    await enterMiniPlayer(page, 'b3', '封面加载失败的书');
    // 等 <img> 触发 error 后替换为占位图标
    await page.waitForFunction((sel) => {
      const root = document.querySelector(sel);
      return !!root && !root.querySelector('img') && !!root.querySelector('svg.lucide-headphones');
    }, MINI, { timeout: 15000 });
    const snap = await miniSnapshot(page);
    check('C1', '封面 404 后 <img> 被移除并回退为耳机占位图标', !!snap && !snap.hasImg && snap.hasFallbackIcon, JSON.stringify({ hasImg: snap?.hasImg, fallback: snap?.hasFallbackIcon }));
    check('C2', '封面 404 场景无 pageerror / 无异常 console.error（404 请求本身除外）', (() => {
      const nonExpected = errors.console.filter((t) => !/404|Failed to load resource|favicon/i.test(t));
      return errors.page.length === 0 && nonExpected.length === 0;
    })(), `page=${errors.page.length} console=${errors.console.length}`);

    await page.screenshot({ path: join(EV, '05-mini-player-broken-cover.png') });
    await page.locator(MINI).screenshot({ path: join(EV, '05-mini-player-broken-cover-bar.png') });
    scenarioResults.C = { snap, errors, checks: checks.filter((c) => c.id.startsWith('C')) };
    await context.close();
  }

  await browser.close();

  const summary = {
    ranAt: new Date().toISOString(),
    app: APP,
    api: API,
    chromium: executablePath,
    total: checks.length,
    passed: checks.filter((c) => c.pass).length,
    failed: checks.filter((c) => !c.pass).length,
    checks,
    scenarios: scenarioResults,
  };
  writeFileSync(join(EV, 'ui-results.json'), JSON.stringify(summary, null, 2));

  // 截图尺寸记录
  const shots = {};
  for (const f of ['01-mini-player-with-cover.png', '01-mini-player-with-cover-bar.png', '02-mini-player-paused.png', '03-back-to-tts-playing.png', '04-mini-player-no-cover.png', '04-mini-player-no-cover-bar.png', '05-mini-player-broken-cover.png', '05-mini-player-broken-cover-bar.png']) {
    const fp = join(EV, f);
    if (existsSync(fp)) shots[f] = pngSize(fp);
  }
  writeFileSync(join(EV, 'screenshots.json'), JSON.stringify(shots, null, 2));
  console.log(`\nRESULT ${summary.passed}/${summary.total} passed, ${summary.failed} failed`);
  if (summary.failed > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
