# BookDock 桌面端 mini 播放器封面显示测试报告

- **日期**：2026-12-30
- **分支**：`feat/test`
- **测试对象**：桌面端全局听书 mini 播放器（`apps/desktop/src/components/MiniPlayer.tsx`）封面显示
- **结论**：**通过**。mini 播放器已展示书籍封面（36×48 圆角缩略图）；无封面字段或封面加载失败时回退为耳机占位图标，无破图。UI 自动化 **16/16** 通过，desktop 单测 **10/10**，`tsc && vite build` 通过。

> 预览入口：[`mini-player-cover-preview.html`](./mini-player-cover-preview.html)（单文件报告，内嵌真实页面截图，可直接双击打开）

## 1. 问题回顾

原实现的 mini 播放器固定渲染一个 `Headphones` 图标圆形占位，不显示封面；根因是 `TTSPlaybackContext` 没有封面字段，`Reader-TTS` 设置上下文时也未传入封面。

## 2. 改动

| 文件 | 说明 |
| --- | --- |
| `packages/tts/src/index.ts` | `TTSPlaybackContext` 新增 `coverUrl?: string`，随 `getSnapshot()` 下发给订阅者 |
| `apps/desktop/src/pages/Reader-TTS.tsx` | `setPlaybackContext({ bookId, bookTitle, coverUrl: r.data.coverUrl ?? "" })`；空串用于覆盖切书时残留的旧封面 |
| `apps/desktop/src/components/MiniPlayer.tsx` | 用 `getCoverImageUrl(snap.context.coverUrl)` 渲染 36×48 圆角封面 `<img>`；无封面或 `onError` 回退耳机图标占位（`coverFailed` 在封面地址变化时重置） |

## 3. 测试环境与方法

| 项 | 值 |
| --- | --- |
| 构建 | `pnpm --filter @bookdock/desktop run build`（`tsc && vite build`） |
| 前端 | `vite preview` 托管 `apps/desktop/dist`，`http://localhost:4173`，1440×900 @2x |
| 后端 | 本地 mock API `scripts/mock-api.mjs`（`:18088`），提供书籍/章节/段落/音色/合成/进度/封面 SVG/30s WAV |
| 浏览器 | Playwright（playwright-core 1.66.1）+ 本机缓存 Chromium，zh-CN，headless，`--autoplay-policy=no-user-gesture-required` |
| 流程 | 书库 → 点击书籍卡片 → 详情页 → 「听书」→ 点击播放 → 「返回书架」→ 详情页底部出现 mini 播放器（全程 SPA 跳转，TTSManager 单例不重建） |

## 4. 结果

### 4.1 构建与单测

| 项 | 结果 | 证据 |
| --- | --- | --- |
| `@bookdock/desktop` 单测 | **10/10 通过** | [`evidence/test-desktop.log`](./evidence/test-desktop.log) |
| desktop `tsc && vite build` | **通过**（3.46s，仅既有 chunk 体积警告） | [`evidence/desktop-build.log`](./evidence/desktop-build.log) |

### 4.2 UI 自动化（16/16）

- **场景 A 有封面（《三体》）**：A1 mini 播放器在返回详情页后出现（barHeight=67，全流程 1.45s）；A2 文案含书名与章节名；A3 渲染 `<img>` 且 `src=http://localhost:18088/covers/santi.svg`；A4 图片加载成功 300×420；A5 显示尺寸 36×48；A6 不显示耳机占位；A7 按钮为「暂停 / 停止播放」；A8 点击暂停后切换为「播放」；A9 点击 mini 跳回听书页并保持播放（听书页隐藏 mini）；A10 点击停止后 mini 关闭；A11 无 pageerror、无异常 console.error。
- **场景 B 无封面（《没有封面的书》）**：B1 不渲染 `<img>`；B2 回退耳机图标；B3 标题与章节文案正常。
- **场景 C 封面 404（《封面加载失败的书》）**：C1 `onError` 后移除 `<img>` 并回退耳机图标；C2 无 pageerror、无异常 console.error。

原始结果见 [`evidence/ui-results.json`](./evidence/ui-results.json)，截图尺寸见 [`evidence/screenshots.json`](./evidence/screenshots.json)，请求日志见 [`evidence/mock-api.log`](./evidence/mock-api.log)。

### 4.3 截图

| 文件 | 内容 |
| --- | --- |
| `evidence/01-mini-player-with-cover.png` | 详情页全屏：底部 mini 播放器显示《三体》封面 |
| `evidence/01-mini-player-with-cover-bar.png` | mini 播放器局部放大（封面 36×48） |
| `evidence/02-mini-player-paused.png` | mini 暂停态（按钮变为「播放」） |
| `evidence/03-back-to-tts-playing.png` | 点击 mini 回到听书页，播放继续 |
| `evidence/04-mini-player-no-cover.png` / `-bar.png` | 无封面字段：耳机占位图标 |
| `evidence/05-mini-player-broken-cover.png` / `-bar.png` | 封面 404：回退耳机占位图标 |

## 5. 复现

```bash
cd docs/test-reports/2026-12-30-mini-player-cover
node scripts/mock-api.mjs                                    # 终端 1：:18088
pnpm --filter @bookdock/desktop run build                    # 仓库根目录
pnpm --filter @bookdock/desktop exec vite preview --config vite.config.desktop.ts --port 4173 --strictPort --host 127.0.0.1   # 终端 2
node scripts/e2e-mini-player.mjs                             # 终端 3
node scripts/build-preview.mjs                               # 重新生成单文件报告
```

## 6. 已知限制

- 在 Web 形态构建产物上验证（与 Tauri 桌面端共用同一份 React 代码），未启动 Tauri 原生窗口。
- mock 后端封面为 SVG 占位图，真实环境为服务端 `/covers/*` 静态资源，地址拼接均走 `getCoverImageUrl()`，逻辑一致。
- 本测试报告目录（`docs/test-reports/`）按要求不提交 git。
