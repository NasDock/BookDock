# BookDock 项目长期记忆

## 架构事实
- **Monorepo**：pnpm workspace，apps/{desktop,server,mobile,hm} + packages/*。
- **desktop 基座**：Tauri 2（Rust `apps/desktop/src-tauri/`），2026-12-09 从 Electron 迁回。
  - 前端通过 `apps/desktop/src/desktop/tauriBridge.ts` 注入 `window.desktopBridge` 桥调用 Tauri 命令；业务代码（useDesktopCommands/WindowTitleBar/App）无需区分基座。改通信前先看这个桥。
  - 新增 Rust command 时：在 `src-tauri/src/lib.rs` 加 `#[tauri::command]` 并注册到 generate_handler；前端参数 camelCase 会自动转 snake_case。
  - 桌面启动：`pnpm --filter @bookdock/desktop run tauri:dev`；原生包 `tauri:build`。`pnpm build` 只构建前端静态资源。
  - Rust 端 tauri 2.13，JS @tauri-apps/* 2.10.x，2.x IPC 向后兼容。
- **mobile**：Expo ~52 + RN 0.76.9，包名 com.bookdock.app。Hermes + R8 + shrinkResources + ABI 仅 arm 已启用。
- **hm**：HarmonyOS 子项目，bundleName com.bookdock.app。测试包 CI 见 `feat-test-release.yml` 的 `build-desktop` mac 腿末尾（与桌面端同一 macOS runner，避免第二个 macOS job 排队超时）：公共工具链镜像 `monster-echo/harmonyos-cli`（26.0.0.105-4，actions/cache 缓存），以 `DEVECO_SDK_HOME` + `node hvigor.js assembleHap` 构建；已完成 `HARMONY_*` 签名 Secrets 配置（p12/cer/p7b base64 + 别名/密码，p7b 内 distribution-cert 与 bd.cer 叶子证书一致），本地 hap-sign-tool 签名+verify-app 通过。`scripts/release.js` 已同步递增 `apps/hm/AppScope/app.json5` 版本。

## 约定 / 偏好
- 远端仓库已从 `mmdctjj/BookDock` 迁移到 `NasDock/BookDock`（旧地址重定向仍可用）。
- 2026-12-09 删除了远程 feat/test 分支；`feat-test-release.yml` 触发分支仍写 feat/test，需改。
- release 用 `pnpm release`（统一版本号 + expo prebuild + tag）。
