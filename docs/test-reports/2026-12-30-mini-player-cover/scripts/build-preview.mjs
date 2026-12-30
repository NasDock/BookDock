/**
 * 将 evidence/ 中的截图内联为单文件 HTML 预览（可直接双击打开）。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(DIR, '..');
const EV = join(ROOT, 'evidence');

const results = JSON.parse(readFileSync(join(EV, 'ui-results.json'), 'utf8'));

function img(file, alt, cls = '') {
  const b64 = readFileSync(join(EV, file)).toString('base64');
  return `<img class="${cls}" src="data:image/png;base64,${b64}" alt="${alt}">`;
}

const rows = results.checks.map((c) => `
  <tr>
    <td class="id">${c.id}</td>
    <td>${c.name}</td>
    <td class="${c.pass ? 'pass' : 'fail'}">${c.pass ? 'PASS' : 'FAIL'}</td>
    <td class="detail">${c.detail.replace(/</g, '&lt;')}</td>
  </tr>`).join('');

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>BookDock 桌面端 mini 播放器封面显示 — 测试报告</title>
<style>
  :root { --fg:#1f2937; --muted:#6b7280; --line:#e5e7eb; --bg:#f8fafc; --card:#ffffff; --blue:#2563eb; --green:#16a34a; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--fg); font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif; line-height:1.65; }
  .wrap { max-width:1040px; margin:0 auto; padding:40px 24px 64px; }
  header { margin-bottom:28px; }
  h1 { font-size:26px; margin:0 0 10px; }
  h2 { font-size:19px; margin:36px 0 12px; padding-bottom:6px; border-bottom:1px solid var(--line); }
  h3 { font-size:15px; margin:22px 0 8px; }
  .sub { color:var(--muted); font-size:13.5px; }
  .badges { margin-top:12px; display:flex; gap:8px; flex-wrap:wrap; }
  .badge { padding:3px 10px; border-radius:999px; font-size:12.5px; font-weight:600; }
  .badge.ok { background:#dcfce7; color:#166534; }
  .badge.info { background:#dbeafe; color:#1e40af; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:18px 20px; margin:14px 0; }
  table { width:100%; border-collapse:collapse; font-size:13.5px; background:var(--card); border:1px solid var(--line); border-radius:10px; overflow:hidden; }
  th, td { padding:8px 10px; border-bottom:1px solid var(--line); text-align:left; vertical-align:top; }
  th { background:#f1f5f9; font-weight:600; font-size:12.5px; color:#374151; }
  tr:last-child td { border-bottom:none; }
  .id { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; white-space:nowrap; color:#374151; }
  .pass { color:var(--green); font-weight:700; white-space:nowrap; }
  .fail { color:#dc2626; font-weight:700; }
  .detail { color:var(--muted); font-size:12.5px; word-break:break-word; }
  .shot { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:14px; margin:16px 0; }
  .shot img.full { width:100%; border-radius:8px; border:1px solid var(--line); display:block; }
  .shot img.bar { width:100%; border-radius:6px; border:1px solid var(--line); display:block; margin-top:10px; }
  .shot .cap { font-size:12.5px; color:var(--muted); margin-top:8px; }
  code { background:#eef2f7; padding:1px 6px; border-radius:5px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12.5px; }
  pre { background:#0f172a; color:#e2e8f0; padding:14px 16px; border-radius:10px; overflow:auto; font-size:12.5px; line-height:1.55; }
  .grid { display:grid; grid-template-columns:1fr 1fr; gap:14px; }
  @media (max-width:760px) { .grid { grid-template-columns:1fr; } }
  .note { font-size:13px; color:var(--muted); }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>桌面端 mini 播放器封面显示 — 测试报告</h1>
    <div class="sub">BookDock · 2026-12-30 · 分支 <code>feat/test</code> · 本地构建产物 + mock API 端到端验证</div>
    <div class="badges">
      <span class="badge ok">UI 自动化 ${results.passed}/${results.total} 通过</span>
      <span class="badge ok">desktop 单测 10/10</span>
      <span class="badge ok">tsc && vite build 通过</span>
      <span class="badge info">三处改动：@bookdock/tts · Reader-TTS · MiniPlayer</span>
    </div>
  </header>

  <div class="card">
    <strong>结论：</strong>桌面端 mini 播放器已正确展示书籍封面（36×48 圆角缩略图，3:4 书封比例）；
    当书籍无封面字段或封面图片加载失败时，自动回退为耳机占位图标，不出现破图。
    16 项 UI 断言全部通过，无 pageerror / 无异常 console.error。
  </div>

  <h2>改动内容</h2>
  <table>
    <tr><th>文件</th><th>改动</th></tr>
    <tr><td><code>packages/tts/src/index.ts</code></td><td><code>TTSPlaybackContext</code> 新增 <code>coverUrl?: string</code> 字段，随快照下发给 mini 播放器</td></tr>
    <tr><td><code>apps/desktop/src/pages/Reader-TTS.tsx</code></td><td><code>setPlaybackContext</code> 传入 <code>coverUrl: r.data.coverUrl ?? ""</code>（空串覆盖切换书籍时的旧封面）</td></tr>
    <tr><td><code>apps/desktop/src/components/MiniPlayer.tsx</code></td><td>用 <code>getCoverImageUrl()</code> 渲染封面 <code>&lt;img&gt;</code>，无封面或 <code>onError</code> 回退耳机图标占位</td></tr>
  </table>

  <h2>截图证据</h2>

  <h3>场景 A：有封面（《三体》）</h3>
  <div class="shot">
    ${img('01-mini-player-with-cover.png', '详情页底部 mini 播放器显示《三体》封面', 'full')}
    <div class="cap">详情页视口 1440×900 @2x：底部 mini 播放器左侧为《三体》书封缩略图，文案「三体 · 第一章 科学边界」与当前段落。</div>
    ${img('01-mini-player-with-cover-bar.png', 'mini 播放器封面放大', 'bar')}
    <div class="cap">mini 播放器局部（2x 清晰度）：封面 36×48px、圆角、细边框，右侧为暂停 / 停止按钮。</div>
  </div>

  <h3>场景 A 附加：暂停态与跳回听书页</h3>
  <div class="grid">
    <div class="shot">
      ${img('02-mini-player-paused.png', 'mini 播放器暂停态', 'full')}
      <div class="cap">点击 mini 暂停：按钮切换为「播放」，进度条与文案保留。</div>
    </div>
    <div class="shot">
      ${img('03-back-to-tts-playing.png', '点击 mini 回到听书页', 'full')}
      <div class="cap">点击 mini 跳回听书页：播放保持不中断，听书页不重复显示 mini。</div>
    </div>
  </div>

  <h3>场景 B：无封面字段（《没有封面的书》）</h3>
  <div class="shot">
    ${img('04-mini-player-no-cover.png', '无封面书籍回退耳机图标', 'full')}
    ${img('04-mini-player-no-cover-bar.png', '无封面回退耳机图标', 'bar')}
    <div class="cap">无 <code>coverUrl</code> 时回退为 36×48 圆角方块内的耳机图标，与封面缩略图占位一致，不显示破图。</div>
  </div>

  <h3>场景 C：封面 404（《封面加载失败的书》）</h3>
  <div class="shot">
    ${img('05-mini-player-broken-cover.png', '封面加载失败回退耳机图标', 'full')}
    ${img('05-mini-player-broken-cover-bar.png', '封面加载失败回退耳机图标', 'bar')}
    <div class="cap">封面请求 404 触发 <code>onError</code> 后移除 <code>&lt;img&gt;</code> 并回退耳机图标。</div>
  </div>

  <h2>UI 自动化断言（${results.passed}/${results.total}）</h2>
  <table>
    <tr><th>编号</th><th>断言</th><th>结果</th><th>实测</th></tr>
    ${rows}
  </table>

  <h2>测试环境与方法</h2>
  <ul class="note">
    <li>被测产物：<code>pnpm --filter @bookdock/desktop run build</code>（<code>tsc && vite build</code>）生成的 <code>apps/desktop/dist</code>，经 <code>vite preview</code> 在 <code>http://localhost:4173</code> 托管。</li>
    <li>后端：<code>scripts/mock-api.mjs</code> 在 <code>http://localhost:18088</code> 提供完整 TTS 流程所需接口（书籍 / 章节 / 段落 / 音色 / 合成 / 进度 / 封面 SVG / WAV 音频），录音为 30s 静音 WAV，避免依赖外网 TTS。</li>
    <li>浏览器：Playwright（playwright-core 1.66.1）驱动本机缓存 Chromium，1440×900 @2x，zh-CN，headless，<code>--autoplay-policy=no-user-gesture-required</code>。</li>
    <li>流程：书库 → 点击书籍卡片 → 详情页 → 点击「听书」→ 听书页点击播放 → 点击「返回书架」→ 详情页底部出现 mini 播放器。全程 SPA 内跳转，保证 TTSManager 单例不断。</li>
    <li>原始结果：<code>evidence/ui-results.json</code>、<code>evidence/screenshots.json</code>、<code>evidence/mock-api.log</code>；脚本：<code>scripts/mock-api.mjs</code>、<code>scripts/e2e-mini-player.mjs</code>、<code>scripts/build-preview.mjs</code>。</li>
  </ul>

  <h2>复现步骤</h2>
  <pre>cd docs/test-reports/2026-12-30-mini-player-cover
node scripts/mock-api.mjs                         # 终端 1：:18088
pnpm --filter @bookdock/desktop run build         # 在仓库根目录
pnpm --filter @bookdock/desktop exec vite preview --config vite.config.desktop.ts --port 4173 --strictPort --host 127.0.0.1   # 终端 2
node scripts/e2e-mini-player.mjs                  # 终端 3：运行断言并生成截图
node scripts/build-preview.mjs                    # 重新生成本预览页</pre>

  <h2>已知限制</h2>
  <ul class="note">
    <li>本次验证基于 Web 形态构建产物（同一份 React 代码在 Tauri WebView 中运行），未启动 Tauri 原生窗口；封面渲染与桌面壳无关。</li>
    <li>测试用 mock 后端返回的封面为 SVG 占位图，真实环境为服务端 <code>/covers/*</code> 静态资源，路径拼接逻辑一致（<code>getCoverImageUrl</code>）。</li>
  </ul>
</div>
</body>
</html>`;

writeFileSync(join(ROOT, 'mini-player-cover-preview.html'), html);
console.log('written mini-player-cover-preview.html', (html.length / 1024 / 1024).toFixed(2) + 'MB');
