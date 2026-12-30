# BookDock 项目长期记忆

## 架构事实
- **Monorepo**：pnpm workspace，apps/{desktop,server,mobile,hm} + packages/*。
- **desktop 基座**：Tauri 2（Rust `apps/desktop/src-tauri/`），2026-12-09 从 Electron 迁回。
  - 前端通过 `apps/desktop/src/desktop/tauriBridge.ts` 注入 `window.desktopBridge` 桥调用 Tauri 命令；业务代码（useDesktopCommands/WindowTitleBar/App）无需区分基座。改通信前先看这个桥。
  - 新增 Rust command 时：在 `src-tauri/src/lib.rs` 加 `#[tauri::command]` 并注册到 generate_handler；前端参数 camelCase 会自动转 snake_case。
  - 桌面启动：`pnpm --filter @bookdock/desktop run tauri:dev`；原生包 `tauri:build`。`pnpm build` 只构建前端静态资源。
  - Rust 端 tauri 2.13，JS @tauri-apps/* 2.10.x，2.x IPC 向后兼容。
- **mobile**：Expo ~52 + RN 0.76.9，包名 com.bookdock.app。Hermes + R8 + shrinkResources + ABI 仅 arm 已启用。
- **TTS 实时流（2026-12-30 起）**：主链路为 WebSocket `WS /ws/tts?token=<JWT>`（NestJS `tts-stream.gateway.ts` 鉴权并代理到 Python `tts-service` `/ws/tts`）。协议 `start/cancel` → `start` + binary + `end/error/cancelled`；`format=pcm`（24kHz s16le mono，Edge 流式 + ffmpeg/imageio-ffmpeg 解码）用于桌面(WebAudio `PcmStreamEngine`)与鸿蒙(AudioRenderer writeData)，`format=mp3-segments`（≤120 字独立 MP3 分段）用于 React Native(TrackPlayer 增量追加)。REST `/api/tts/synthesize` 与磁盘缓存保留作试听/降级，实时流不落缓存。改 TTS 播放/协议先读 `packages/tts/src/streaming.ts`、`apps/server/src/modules/tts/tts-stream.gateway.ts`、`tts-service/app/main.py`。
- **hm**：HarmonyOS 子项目，bundleName com.bookdock.app。鸿蒙 HAP 构建已抽成复合 Action `.github/actions/harmony-build`（工具链镜像 `monster-echo/harmonyos-cli` 26.0.0.105-4，action 内 actions/cache 缓存 + SHA256 校验，`DEVECO_SDK_HOME` + `node hvigor.js assembleHap`，按 `HARMONY_*` Secrets 签名），被 `feat-test-release.yml`（mode=test）和 `desktop-release.yml`（mode=release）的 mac job 调用，仍放在桌面端 macOS job 内顺序执行（**不要拆成独立 macOS job**：两个 macOS job 会加倍争抢容量紧张的托管 macos arm64 runner，历史上排队 15 分钟被取消；2026-12-23 实测单个 macOS job 在容量紧张时同样会在 15 分钟时被 GitHub 以「job was not acquired by Runner」取消）。已完成 `HARMONY_*` 签名 Secrets 配置（p12/cer/p7b base64 + 别名/密码，p7b 内 distribution-cert 与 bd.cer 叶子证书一致），本地 hap-sign-tool 签名+verify-app 通过。`scripts/release.js` 已同步递增 `apps/hm/AppScope/app.json5` 版本。

## 约定 / 偏好
- 端到端测试报告归档在 `docs/test-reports/YYYY-MM-DD-<主题>/`（`REPORT.md` + `evidence/` 截图与日志 + `scripts/` 可复现脚本 + 可选单文件预览 HTML）。
- 远端仓库已从 `mmdctjj/BookDock` 迁移到 `NasDock/BookDock`（旧地址重定向仍可用）。
- 2026-12-09 删除了远程 feat/test 分支；`feat-test-release.yml` 触发分支仍写 feat/test，需改。
- release 用 `pnpm release`（统一版本号 + expo prebuild + tag）。
