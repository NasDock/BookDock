# AGENTS.md — BookDock（书仓）

**项目定位**：面向 NAS 用户的自托管电子书管理 & 阅读平台。服务端部署在 NAS/Docker 上管理书库，Web/PWA、桌面、移动、鸿蒙四端通过同一套 REST API 读写书库与进度。提交信息与文档以中文为主。

**核心功能**：

- 多格式阅读：EPUB（epub.js）、PDF（pdf.js）、MOBI/AZW3、TXT（含 jschardet/gbk 编码探测）
- TTS 听书：服务端 TTS 生成音频并缓存，移动端 `react-native-track-player` 后台播放；听书进度可恢复
- 书源与元数据：`source`/`public-data` 模块管理书源；`book-metadata` 模块从豆瓣 + Wikipedia 聚合图书元数据/封面
- 多端同步：阅读进度、书签、高亮、笔记、收藏/集合，经 REST API 同步
- 用户体系：本地账户、JWT + API Token 鉴权、VIP/会员模块、阅读统计

## 目录结构

pnpm workspace（**没有 Turborepo**）。Node 22 + pnpm 10。

| 路径 | 说明 |
| --- | --- |
| `apps/server` | NestJS API，全局前缀 `/api`，默认端口 8088（`PORT`）。Prisma + **SQLite**（`apps/server/prisma/schema.prisma`） |
| `apps/desktop` | React + Vite + antd 6 + Tailwind + zustand。**双目标**：Web/PWA（`vite.config.ts`）与 Tauri 2 桌面端（`src-tauri/` Rust 后端；前端经 `src/desktop/tauriBridge.ts` 注入的 `window.desktopBridge` 调用 Tauri 命令，`vite.config.desktop.ts` 只构建前端静态资源到 `dist/`） |
| `apps/mobile` | Expo SDK 52 / RN 0.76.9，听书用 `react-native-track-player`；编码探测用 `jschardet`/`gbk.js` |
| `apps/hm` | **HarmonyOS ArkTS** 应用（hvigor / `oh-package.json5`），不是 pnpm 包，TS 工具链不覆盖它 |
| `packages/*` | 共享包，均为 `@bookdock/*` |
| `tts-service` | 独立 Python FastAPI 服务（edge-tts 等），默认端口 5001（避开 macOS AirPlay 占用的 5000），由 `TTS_SERVICE_URL` 接入 |
| `docs/`、`nginx/`、`Dockerfile`、`docker-compose.yml` | 文档与部署 |

### packages 的两种形态

- **源码直出**（`main: ./src/index.ts`，无需构建，客户端直接引用源码）：`ui`、`api-client`、`ebook-reader`、`tts`、`auth`
- **tsc 构建到 dist/**（仅 server 使用）：`ftp`、`smb`、`webdav`

## 外部依赖

### 运行时外部服务（联网调用，测试时注意）

| 服务 | 用途 | 位置/开关 |
| --- | --- | --- |
| 豆瓣 | 图书元数据、评分、封面、作者简介 | `apps/server/src/modules/book-metadata/services/douban-scraper.service.ts`，需 `DOUBAN_COOKIE` |
| Wikipedia | 元数据兜底来源 | 同目录 `wikipedia.service.ts` |
| Edge TTS | 免费 TTS 语音合成 | `tts-service/app/providers/edge_tts.py` |
| 小米 MiMo TTS | OpenAI 兼容 TTS（`https://api.xiaomimimo.com/v1/audio/speech`） | 需 `TTS_MIMO_API_TOKEN` |
| 小米 Mi TTS | 实验性，endpoint 未定稿 | `MI_TTS_ENDPOINT` 环境变量 |

### 存储协议

server 通过 `packages/ftp`、`packages/smb`、`packages/webdav` 连接 NAS 共享（FTP/SMB/WebDAV 三协议各一个包）。

### 关键三方库

- **server**：NestJS 10、Prisma 5（SQLite）、`epub`、`@lingo-reader/mobi-parser`、`cheerio`、`sharp`（封面图）、`iconv-lite`、Passport/JWT、`@nestjs/serve-static`（生产环境托管 Web 静态资源）
- **desktop/web**：React 18、antd 6、Tailwind、zustand、react-router 6、epub.js（封装在 `packages/ebook-reader`）、pdfjs-dist；桌面壳为 Tauri 2（`apps/desktop/src-tauri/`，Rust）
- **mobile**：Expo SDK 52、react-navigation、react-native-track-player、react-native-webview、jschardet + gbk.js
- **tts-service**：FastAPI、uvicorn、edge-tts、httpx

### 构建工具链

pnpm 10 / Node 22 + Rust 工具链、Tauri 2（桌面三平台）、Expo + Gradle（Android）、hvigor（鸿蒙）、Docker buildx 多架构。

## 常用命令

```bash
pnpm install
pnpm --filter @bookdock/server run prisma:generate   # 改 schema.prisma 后必须
pnpm --filter @bookdock/server run prisma:push       # 同步表结构（日常用 push，需迁移文件时才用 prisma:migrate）

pnpm dev            # server + Web 前端（推荐）
pnpm dev:desktop    # 仅启动桌面端 renderer（Vite :1424）
pnpm --filter @bookdock/desktop run tauri:dev    # Tauri 桌面端开发（自动拉起 renderer）
pnpm build          # pnpm -r build
pnpm lint           # pnpm -r lint（注意 server 的 lint 带 --fix，会改文件）
pnpm --filter @bookdock/server run test        # server 单测（jest）
pnpm --filter @bookdock/desktop run test       # desktop 网络/平台判定单测（node --test）

# 桌面端打包：pnpm --filter @bookdock/desktop run tauri:build（macOS 额外生成 dmg；Windows NSIS / Linux AppImage+deb）
# 移动端：pnpm --filter @bookdock/mobile run start / android / ios
```

## 架构边界

- 所有客户端（desktop/mobile/hm）通过 `@bookdock/api-client` 调 API：新增/修改接口时，先改 server module（`apps/server/src/modules/`：auth、books、bookmark、reading-progress、source、tts、api-key、vip 等），再在 api-client 补对应方法，不要在客户端里手写 fetch/axios。
- 跨端复用的逻辑放 `packages/`，不要复制到多个 app。
- server 端 NAS 存储/FTP/SMB/WebDAV 访问统一走 `@bookdock/ftp`、`@bookdock/smb`、`@bookdock/webdav`。
- Prisma schema 变更流程：改 `schema.prisma` → `prisma:generate` → `prisma:push`，并同步检查三端用到该模型的地方。

## 配置与环境

- `.env` 由 `.env.example` 复制；关键项：`PORT`、`JWT_SECRET`、`NAS_EBOOK_PATH/NAS_AUDIO_PATH/NAS_SOURCE_PATH/NAS_DB_PATH`、`TTS_SERVICE_URL`、`DOUBAN_COOKIE`（书源抓取豆瓣元数据）。
- `.npmrc` 使用 npmmirror 镜像 + `shamefully-hoist`；`patches/expo-modules-core.patch` 通过 `pnpm-workspace.yaml` 的 `patchedDependencies` 生效，改动依赖行为时注意。
- TS 路径别名按 app 各自配置（根 `tsconfig.json` 的 `paths` 不覆盖 apps，根配置 exclude 了所有 apps）。mobile 内 `@/*` → `src/*`。

## 坑与注意事项

- **`docs/ARCHITECTURE.md` 是早期规划稿，与实际代码不符**（它写的是 apps/web、PostgreSQL、Turborepo——这些实际不存在/不是；桌面壳为 Tauri 2 与现状一致）。以代码为准；desktop package.json 里的 `socket.io-client` 为残留依赖（server 端没有 WebSocket 网关，同步走 REST）。
- `apps/hm` 用 ArkTS，改动它需要 hvigor 工具链，不能当 TS monorepo 包处理。
- TTS 听书逻辑近期持续重构（见最近提交），改 TTS/播放相关代码前先读 `packages/tts` 与各端的播放 service 现状。
- 根目录的 `WORKFLOW_BOOKDOCK.md`、`BOOKDOCK_NOTES_TASKS.json`、`VERIFICATION.md` 是任务过程记录，非长期文档。

## 发布与 CI

- 测试包：推送 `feat/test` 分支或手动触发 **Test Build (feat/test)** workflow（`feat-test-release.yml`），含桌面端、Android APK、鸿蒙 HAP 与服务端 Docker 镜像。同一分支连续推送时 `concurrency` 只保留最新一次运行。
  - 鸿蒙 HAP 复用复合 Action `.github/actions/harmony-build`，在桌面端 macOS job 内顺序构建（`mode=test`）——**不要拆成独立 macOS job**：实测托管 macOS arm64 runner 容量紧张，两个 macOS job 同时排队 15 分钟会被 GitHub 以「job was not acquired by Runner」取消，并连带桌面端 mac 失败。
  - 工具链来自公共镜像 `monster-echo/harmonyos-cli`（按版本缓存并校验 SHA256）。
  - 鸿蒙签名通过仓库 Secrets 注入：`HARMONY_SIGNING_P12` / `HARMONY_SIGNING_CER` / `HARMONY_SIGNING_P7B`（文件 base64）、`HARMONY_KEY_ALIAS` / `HARMONY_KEY_PASSWORD` / `HARMONY_STORE_PASSWORD`；未配置时产出并上传 `BookDock-{version}-harmony-unsigned.hap`（未签名不可直接安装），配置后产出 `BookDock-{version}-harmony.hap`。
- 正式包：`pnpm release patch|minor|major|x.y.z`（`scripts/release.js` 会统一改所有包版本 + `expo prebuild` 并打 `vX.Y.Z` tag），推送 tag 后触发 desktop / android / docker 三个 release workflow；`desktop-release.yml` 的 macOS job 同样通过 `.github/actions/harmony-build`（`mode=release`）构建鸿蒙 HAP，签名后随正式 Release 发布并同步 Minio。

## 部署平台

| 端 | 平台/产物 | 构建方式 |
| --- | --- | --- |
| 服务端 + Web（主形态） | Docker 镜像，**linux/amd64 + linux/arm64 双架构**，端口 8088 | 根 `Dockerfile` 多阶段构建：NestJS server + Web 静态资源 + Python tts-service 打进**同一个容器**；SQLite 数据卷持久化；healthcheck `GET /health` |
| NAS | Synology DSM / QNAP / Unraid / 通用 Linux | docker-compose（见 README 与 `docker-compose.yml`） |
| Web 前端 | PWA，可安装、Service Worker 离线缓存 | 由 server 的 `ServeStaticModule` 从容器内 `web/` 目录托管，无独立静态部署 |
| 桌面端 | Windows exe / macOS dmg / Linux AppImage + deb | Tauri 2（`tauri build`），tag 或 `feat/test` 触发 CI |
| 移动端 Android | `BookDock-{version}.apk` | Gradle，CI 构建 |
| 移动端 iOS | 无 CI 产物 | 仅本地 `expo run:ios` |
| HarmonyOS | HAP | 复合 Action `.github/actions/harmony-build` 在桌面端 macOS job 内用 hvigor 顺序构建（测试包 `feat-test-release.yml` mode=test / 正式包 `desktop-release.yml` mode=release 共用；未配置签名 Secrets 时为 unsigned），也可本地用 DevEco/hvigor 构建 |

镜像发布到 ghcr.io / Docker Hub（`mmdctjj/bookdock`）/ Harbor（见 `docker-publish.yml`）。

**Docker 卷映射坑**：`NAS_EBOOK_PATH` 是**容器内路径列表**（逗号分隔，如 `/data/ebooks,/data/ebooks2`），每个容器路径需要单独的主机目录绑定 `NAS_EBOOK_PATHS_0` / `NAS_EBOOK_PATHS_1`（host→container bind），两者顺序一一对应——见 `docker-compose.yml` 内注释。

## 进一步阅读

改对应区域前先看：`docs/API.md`（接口约定）、`docs/DEPLOY.md`（部署）、`apps/server/prisma/schema.prisma`（数据模型，含大量中文注释）。
