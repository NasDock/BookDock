#!/usr/bin/env node
/**
 * 把真实桌面端截图打包成单文件翻页预览 HTML（所有图片内嵌 base64，无外部依赖）。
 * 用法：node build-preview.mjs
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPORT_DIR = join(HERE, '..');
const EVIDENCE = join(REPORT_DIR, 'evidence');
const require = createRequire('/Users/yanshili/me/projects/BookDock/apps/server/');
const sharp = require('sharp');

const PAGES = [
  { n: 1, file: 'page-01-cover.png', kicker: '封面', title: '你的阅读，这一年', note: '由真实页面截图生成' },
  { n: 2, file: 'page-02-totals.png', kicker: '这一年', title: '你一共读了 155 小时 22 分钟' },
  { n: 3, file: 'page-03-monthly.png', kicker: '月度分布', title: '阅读高峰在 10 月' },
  { n: 4, file: 'page-04-hourly.png', kicker: '时段分布', title: '最常在 22 点阅读' },
  { n: 5, file: 'page-05-weekday.png', kicker: '星期分布', title: '周日读得最多' },
  { n: 6, file: 'page-06-top-albums.png', kicker: '书单榜', title: '最常读的书单' },
  { n: 7, file: 'page-07-top-artists.png', kicker: '作者榜', title: '最常读的作者' },
  { n: 8, file: 'page-08-top-tracks.png', kicker: '书籍榜', title: '最常读的书' },
  { n: 9, file: 'page-09-composition.png', kicker: '阅读构成', title: '阅读与听书，都是你的故事' },
  { n: 10, file: 'page-10-extremes.png', kicker: '年度之最', title: '那些特别的时间' },
  { n: 11, file: 'page-11-notes.png', kicker: '数据说明', title: '关于这份报告' },
];

const pages = [];
for (const p of PAGES) {
  const src = join(EVIDENCE, p.file);
  if (!existsSync(src)) throw new Error(`missing screenshot: ${src}`);
  const buf = await sharp(src).resize({ width: 1280, withoutEnlargement: true }).jpeg({ quality: 80, mozjpeg: true }).toBuffer();
  pages.push({ ...p, dataUri: `data:image/jpeg;base64,${buf.toString('base64')}` });
}

const longSrc = join(EVIDENCE, 'bookdock-annual-2026-long.png');
let longUri = '';
if (existsSync(longSrc)) {
  const buf = await sharp(longSrc).resize({ width: 620, withoutEnlargement: true }).jpeg({ quality: 72, mozjpeg: true }).toBuffer();
  longUri = `data:image/jpeg;base64,${buf.toString('base64')}`;
}

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>BookDock 2026 年度报告 · 假数据预览</title>
<style>
  :root {
    --bg: #0d0a18;
    --bg-2: #171226;
    --panel: rgba(255,255,255,0.055);
    --line: rgba(255,255,255,0.12);
    --text: #f6f1ff;
    --sub: #b7aacb;
    --faint: #7d7195;
    --accent: #f4b860;
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body {
    background: radial-gradient(1200px 700px at 15% -10%, #2b1b52 0%, transparent 60%),
                radial-gradient(900px 600px at 95% 110%, #4a2338 0%, transparent 55%),
                var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    display: flex; flex-direction: column;
    min-height: 100%;
  }
  header {
    display: flex; align-items: center; justify-content: space-between; gap: 16px;
    padding: 18px 28px 10px;
  }
  .brand { display: flex; align-items: center; gap: 12px; min-width: 0; }
  .logo {
    width: 34px; height: 34px; border-radius: 10px; flex: none;
    background: linear-gradient(135deg, #f4b860, #e05b7a 60%, #7c5cc4);
    display: grid; place-items: center; font-weight: 900; color: #1b1430; font-size: 16px;
  }
  .brand h1 { font-size: 16px; margin: 0; font-weight: 700; letter-spacing: .02em; white-space: nowrap; }
  .brand p { margin: 2px 0 0; font-size: 12px; color: var(--sub); }
  .badges { display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
  .badge {
    font-size: 11px; padding: 4px 10px; border-radius: 999px;
    border: 1px solid var(--line); background: var(--panel); color: var(--sub); white-space: nowrap;
  }
  .badge.warn { color: #1b1430; background: var(--accent); border-color: transparent; font-weight: 700; }
  main {
    flex: 1; display: grid; grid-template-columns: 216px minmax(0, 1fr); gap: 22px;
    padding: 6px 28px 18px; min-height: 0;
  }
  nav { display: flex; flex-direction: column; gap: 6px; padding-top: 6px; }
  nav button {
    appearance: none; border: 1px solid transparent; background: transparent; color: var(--sub);
    display: flex; align-items: center; gap: 10px; padding: 8px 10px; border-radius: 10px;
    cursor: pointer; text-align: left; font: inherit; font-size: 13px; line-height: 1.3;
    transition: background .15s, color .15s, border-color .15s;
  }
  nav button:hover { background: var(--panel); color: var(--text); }
  nav button.active { background: rgba(244,184,96,0.12); border-color: rgba(244,184,96,0.35); color: var(--text); }
  nav .idx { width: 22px; flex: none; font-variant-numeric: tabular-nums; color: var(--faint); font-size: 11px; }
  nav button.active .idx { color: var(--accent); }
  nav .tt { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  nav .tt small { color: var(--faint); font-size: 10px; letter-spacing: .08em; }
  nav .tt span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .stage-wrap { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
  .stage {
    position: relative; flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center;
    border-radius: 18px; border: 1px solid var(--line); background: rgba(0,0,0,0.28);
    overflow: hidden; padding: 16px;
  }
  .stage img {
    max-width: 100%; max-height: 100%; width: auto; height: auto; border-radius: 12px;
    box-shadow: 0 26px 70px rgba(0,0,0,0.55); display: block; user-select: none;
    cursor: zoom-in; transition: opacity .18s ease;
  }
  .arrow {
    position: absolute; top: 50%; transform: translateY(-50%);
    width: 44px; height: 44px; border-radius: 999px; border: 1px solid var(--line);
    background: rgba(13,10,24,0.62); color: var(--text); font-size: 20px; line-height: 1;
    cursor: pointer; display: grid; place-items: center; backdrop-filter: blur(8px);
    transition: background .15s, transform .15s, opacity .15s;
  }
  .arrow:hover { background: rgba(244,184,96,0.25); }
  .arrow:disabled { opacity: .25; cursor: default; }
  .arrow.prev { left: 14px; } .arrow.next { right: 14px; }

  .meta { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 14px 4px 0; }
  .meta .left { display: flex; align-items: baseline; gap: 12px; min-width: 0; }
  .meta .num { font-size: 12px; color: var(--accent); font-variant-numeric: tabular-nums; letter-spacing: .08em; }
  .meta h2 { margin: 0; font-size: 18px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .meta .hint { color: var(--faint); font-size: 12px; white-space: nowrap; }
  .dots { display: flex; gap: 6px; align-items: center; }
  .dots button {
    width: 7px; height: 7px; padding: 0; border: 0; border-radius: 999px; cursor: pointer;
    background: rgba(255,255,255,0.22); transition: width .2s, background .2s;
  }
  .dots button.active { width: 22px; background: var(--accent); }
  footer { padding: 0 28px 16px; color: var(--faint); font-size: 11px; display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }

  /* 长图弹层 */
  .modal { position: fixed; inset: 0; background: rgba(5,3,10,0.88); backdrop-filter: blur(6px); display: none; z-index: 50; }
  .modal.open { display: flex; flex-direction: column; }
  .modal header { padding: 14px 22px; border-bottom: 1px solid var(--line); }
  .modal .body { flex: 1; overflow: auto; padding: 20px; display: flex; justify-content: center; }
  .modal .body img { width: min(620px, 100%); height: auto; border-radius: 10px; box-shadow: 0 20px 60px rgba(0,0,0,.6); }
  .modal .close {
    appearance: none; border: 1px solid var(--line); background: var(--panel); color: var(--text);
    border-radius: 999px; padding: 7px 14px; cursor: pointer; font: inherit; font-size: 12px;
  }
  .modal .close:hover { background: rgba(244,184,96,.2); }
  .big { position: fixed; inset: 0; background: rgba(5,3,10,0.9); display: none; align-items: center; justify-content: center; z-index: 60; padding: 24px; cursor: zoom-out; }
  .big.open { display: flex; }
  .big img { max-width: 100%; max-height: 100%; border-radius: 10px; box-shadow: 0 30px 80px rgba(0,0,0,.7); }

  @media (max-width: 900px) {
    main { grid-template-columns: 1fr; padding: 4px 14px 12px; gap: 10px; }
    nav { display: none; }
    header { padding: 14px 14px 8px; }
    .brand p { display: none; }
    footer { padding: 0 14px 12px; }
    .meta .hint { display: none; }
  }
</style>
</head>
<body>
<header>
  <div class="brand">
    <div class="logo">书</div>
    <div>
      <h1>BookDock 2026 年度阅读 / 听书报告</h1>
      <p>真实桌面端页面截图 · 假数据演练版</p>
    </div>
  </div>
  <div class="badges">
    <span class="badge">阅读 155 小时 22 分钟</span>
    <span class="badge">14 本书 · 154 个活跃日</span>
    <span class="badge warn">演示数据</span>
    ${longUri ? '<button class="badge" id="openLong" style="cursor:pointer;font-weight:600;color:#f6f1ff">查看长图导出</button>' : ''}
  </div>
</header>

<main>
  <nav id="nav" aria-label="页面列表"></nav>
  <div class="stage-wrap">
    <div class="stage" id="stage">
      <button class="arrow prev" id="prev" aria-label="上一页">‹</button>
      <img id="shot" alt="" />
      <button class="arrow next" id="next" aria-label="下一页">›</button>
    </div>
    <div class="meta">
      <div class="left">
        <span class="num" id="num">01 / 11</span>
        <h2 id="title"></h2>
      </div>
      <div class="dots" id="dots"></div>
    </div>
  </div>
</main>

<footer>
  <span>← → / ↑ ↓ / Space 翻页 · 点击图片放大 · 点击左右箭头切换</span>
  <span>数据说明：本页全部为假数据（2026 全年，UTC+8），仅用于预览年度报告视觉与交互效果。</span>
</footer>

<div class="modal" id="longModal" role="dialog" aria-label="长图导出">
  <header style="display:flex;align-items:center;justify-content:space-between">
    <strong style="font-size:14px">Canvas 长图导出 · 720 × 11880（11 页拼接，缩略预览）</strong>
    <button class="close" id="closeLong">关闭</button>
  </header>
  <div class="body">${longUri ? `<img src="${longUri}" alt="长图导出" />` : '<p>未找到长图导出文件</p>'}</div>
</div>
<div class="big" id="big"><img id="bigImg" alt="" /></div>

<script>
  const PAGES = ${JSON.stringify(pages.map(({ n, kicker, title, dataUri }) => ({ n, kicker, title, dataUri })))};
  let cur = Math.max(0, Math.min(PAGES.length - 1, Number(location.hash.replace('#p', '')) - 1 || 0));

  const nav = document.getElementById('nav');
  const dots = document.getElementById('dots');
  const shot = document.getElementById('shot');
  const num = document.getElementById('num');
  const title = document.getElementById('title');
  const prev = document.getElementById('prev');
  const next = document.getElementById('next');

  PAGES.forEach((p, i) => {
    const b = document.createElement('button');
    b.innerHTML = '<span class="idx">' + String(p.n).padStart(2, '0') + '</span><span class="tt"><small>' + p.kicker + '</small><span>' + p.title + '</span></span>';
    b.addEventListener('click', () => go(i));
    nav.appendChild(b);
    const d = document.createElement('button');
    d.setAttribute('aria-label', '第 ' + p.n + ' 页');
    d.addEventListener('click', () => go(i));
    dots.appendChild(d);
  });

  function render() {
    const p = PAGES[cur];
    shot.src = p.dataUri;
    shot.alt = p.kicker + '：' + p.title;
    num.textContent = String(p.n).padStart(2, '0') + ' / ' + String(PAGES.length).padStart(2, '0');
    title.textContent = p.title;
    [...nav.children].forEach((el, i) => el.classList.toggle('active', i === cur));
    [...dots.children].forEach((el, i) => el.classList.toggle('active', i === cur));
    prev.disabled = cur === 0;
    next.disabled = cur === PAGES.length - 1;
    document.title = String(p.n).padStart(2, '0') + ' · ' + p.title + ' — BookDock 2026 年度报告';
    history.replaceState(null, '', '#p' + p.n);
  }
  function go(i) {
    cur = Math.max(0, Math.min(PAGES.length - 1, i));
    render();
  }
  prev.addEventListener('click', () => go(cur - 1));
  next.addEventListener('click', () => go(cur + 1));

  document.addEventListener('keydown', (e) => {
    if (document.getElementById('big').classList.contains('open')) { if (e.key === 'Escape') closeBig(); return; }
    if (document.getElementById('longModal').classList.contains('open')) { if (e.key === 'Escape') closeLong(); return; }
    if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'].includes(e.key)) { e.preventDefault(); go(cur + 1); }
    else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) { e.preventDefault(); go(cur - 1); }
    else if (e.key === 'Home') { e.preventDefault(); go(0); }
    else if (e.key === 'End') { e.preventDefault(); go(PAGES.length - 1); }
  });

  // 触摸滑动
  let tx = null;
  const stage = document.getElementById('stage');
  stage.addEventListener('touchstart', (e) => { tx = e.touches[0].clientX; }, { passive: true });
  stage.addEventListener('touchend', (e) => {
    if (tx === null) return;
    const dx = e.changedTouches[0].clientX - tx;
    tx = null;
    if (Math.abs(dx) > 48) go(cur + (dx < 0 ? 1 : -1));
  }, { passive: true });

  // 放大
  const big = document.getElementById('big');
  const bigImg = document.getElementById('bigImg');
  function closeBig() { big.classList.remove('open'); }
  shot.addEventListener('click', () => { bigImg.src = shot.src; big.classList.add('open'); });
  big.addEventListener('click', closeBig);

  // 长图弹层
  const longModal = document.getElementById('longModal');
  const openLong = document.getElementById('openLong');
  function closeLong() { longModal.classList.remove('open'); }
  if (openLong) openLong.addEventListener('click', () => longModal.classList.add('open'));
  document.getElementById('closeLong').addEventListener('click', closeLong);

  render();
</script>
</body>
</html>`;

const outFile = join(REPORT_DIR, 'annual-report-preview.html');
writeFileSync(outFile, html, 'utf8');
console.log(`written ${outFile} (${(Buffer.byteLength(html) / 1024 / 1024).toFixed(2)} MB, ${pages.length} pages${longUri ? ', long image embedded' : ''})`);
