# BookDock 本地环境搭建计划书

> 目标：在本机（macOS Apple Silicon）完整跑通 BookDock 各端，验证核心功能：书库管理、多格式阅读、TTS 听书、多端同步。
>
> 预计总耗时：首次约 1.5～2.5 小时（含下载依赖与模拟器/镜像）。

---

## 0. 前置条件检查

| 依赖 | 版本要求 | 检查命令 | 安装方式 |
| --- | --- | --- | --- |
| Node.js | 22 | `node -v` | `brew install node@22` 或 nvm |
| pnpm | 10 | `pnpm -v` | `npm i -g pnpm@10` 或 corepack |
| Rust 工具链 | stable + Cargo | `rustc -V && cargo -V` | `rustup default stable`（Tauri 桌面端需要） |
| Python | 3.10+ | `python3 --version` | 系统自带 / brew |
| Docker Desktop | 最新 | `docker -v` | brew（仅方案 B 需要） |
| Xcode + iOS 模拟器 | 任意近期版本 | `xcodebuild -version` | App Store（仅 iOS 端需要） |
| Android Studio + SDK | API 34+ | — | 官网（仅 Android 端需要） |
| Watchman（可选） | — | `watchman --version` | `brew install watchman`（RN 热更新更稳） |

> HarmonyOS 端（`apps/hm`）需要 Windows/macOS 上的 DevEco Studio + hvigor 工具链，且依赖真机或鸿蒙模拟器，**不在本次本地测试范围内**（无 CI、搭建成本高，建议后续单独验证）。

---

## 1. 总体策略

按"由简到繁"分四个阶段，每个阶段都可独立验证：

```
阶段 1：服务端 + Web（核心，必做）      → pnpm dev
阶段 2：TTS 听书服务（核心功能）        → tts-service (Python)
阶段 3：桌面端（Tauri）               → pnpm --filter @bookdock/desktop run tauri:dev
阶段 4：移动端（iOS 模拟器 / Android）  → expo
方案 B：Docker 一体化（接近生产形态）   → docker compose
```

**推荐路径**：先完成阶段 1 并导入几本书验证阅读，再按需做 2/3/4。阶段 1 跑通即覆盖了 80% 的功能面（阅读、书库、同步、用户体系）。

---

## 2. 阶段 1：服务端 + Web（预计 30 分钟）

### 2.1 安装依赖

```bash
cd /Users/yanshili/me/projects/BookDock
pnpm install
```

> 注意：`.npmrc` 已配置 npmmirror 镜像和 `shamefully-hoist`；`patches/expo-modules-core.patch` 会在 install 时自动应用，属正常现象。

### 2.2 配置环境变量

```bash
cp .env.example .env
```

最小改动项：

```ini
PORT=8088
JWT_SECRET=<随便生成一个随机字符串，如 openssl rand -hex 32>
NAS_EBOOK_PATH=./data/ebooks        # 本地测试直接用相对路径
NAS_AUDIO_PATH=./data/audio
NAS_SOURCE_PATH=./data/sources
NAS_DB_PATH=./data/db
DOUBAN_COOKIE=                       # 可选，不填则豆瓣元数据抓取不可用，Wikipedia 兜底仍可用
```

### 2.3 初始化数据库

```bash
mkdir -p data/ebooks data/audio data/sources data/db
pnpm --filter @bookdock/server run prisma:generate
pnpm --filter @bookdock/server run prisma:push
```

### 2.4 放入测试书籍

往 `data/ebooks/` 放几本测试书，建议覆盖全部格式：EPUB、PDF、MOBI/AZW3、TXT（含一本 **GBK 编码的 TXT** 以验证编码探测）。

### 2.5 启动

```bash
pnpm dev
```

同时拉起 server（:8088）和 Web 前端（Vite，默认 :5173）。

### 2.6 验证清单

- [ ] `curl http://localhost:8088/health` 返回正常
- [ ] 浏览器打开 Vite 地址，注册/登录本地账户
- [ ] 书库扫描出 `data/ebooks` 里的书，封面正常（sharp 生成）
- [ ] EPUB / PDF / TXT 都能打开阅读，GBK 编码 TXT 无乱码
- [ ] 添加书签/高亮/笔记，刷新后仍在（验证了同步 API）
- [ ] 切换主题（浅色/深色/护眼/Sepia）、调整字号行距

---

## 3. 阶段 2：TTS 听书服务（预计 20 分钟）

### 3.1 启动 tts-service

```bash
cd tts-service
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
./start.sh        # 或 TTS_PORT=5001 uvicorn app.main:app --port 5001
```

> 默认端口为 **5001**：macOS 的 AirPlay Receiver 默认占用 5000 且会对请求返回 403，避免踩坑。如需换端口，同时设置 `TTS_PORT` 与 server 的 `TTS_SERVICE_URL`。

Edge TTS **无需任何密钥**，开箱即用（需联网，语音合成走微软服务）。

### 3.2 验证

- [ ] `curl http://localhost:5001/health`（或文档 `/docs` 页面可访问）
- [ ] `curl http://localhost:8088/api/tts/health` 返回 `status: ok`（server 到 tts-service 联通性自检）
- [ ] 回到 Web 端打开一本书，使用朗读功能，能听到声音
- [ ] 听书进度记录后，换个页面/设备能恢复进度

> 可选：在 `.env` 填入 `TTS_MIMO_API_TOKEN` 可测试小米 MiMo TTS 渠道。

---

## 4. 阶段 3：桌面端 Tauri（预计 15 分钟，首次编译 Rust 可能更久）

保持阶段 1 的 server 运行，另开终端：

```bash
pnpm --filter @bookdock/desktop run tauri:dev
```

Tauri CLI 会通过 `beforeDevCommand` 自动拉起桌面端 renderer（Vite，端口 1424）并打开桌面窗口。

验证清单：

- [ ] Tauri 窗口正常打开，能登录同一账户
- [ ] 书库与 Web 端数据一致（验证多端同步）
- [ ] 阅读进度与 Web 端互通（在 Web 端读到某处，桌面端打开同一本书位置一致）

> 如需打本地安装包：`pnpm --filter @bookdock/desktop run tauri:build`（macOS 产物为 `apps/desktop/src-tauri/target/release/bundle/dmg/*.dmg`，非必须）。

---

## 5. 阶段 4：移动端（预计 40 分钟，可选）

### 5.1 关键前置：API 地址

模拟器访问宿主机 server 的地址：

- **iOS 模拟器**：`http://localhost:8088/api` 直接可用
- **Android 模拟器**：必须用 `http://10.0.2.2:8088/api`
- **真机**：用电脑局域网 IP，如 `http://192.168.x.x:8088/api`

在 `.env` 或 mobile 的配置中设置 `VITE_API_BASE_URL`（按 `apps/mobile` 实际读取方式为准）。

### 5.2 iOS 模拟器

```bash
pnpm --filter @bookdock/mobile run ios
```

### 5.3 Android 模拟器

先启动一个 Android 模拟器（Android Studio → Device Manager），然后：

```bash
pnpm --filter @bookdock/mobile run android
```

### 5.4 验证清单

- [ ] 登录、书库列表、封面加载
- [ ] EPUB/TXT 阅读、进度同步
- [ ] **TTS 后台播放**（`react-native-track-player`，锁屏/切后台继续播放、通知栏控制）
- [ ] 听书进度恢复

---

## 6. 方案 B：Docker 一体化（接近生产，预计 30 分钟）

适合在验证完开发模式后，体验"部署到 NAS"的真实形态（单容器 = server + Web + tts-service + SQLite）：

```bash
docker compose up -d --build
```

- 访问 `http://localhost:8088`（Web 由 server 直接托管，无独立前端端口）
- 健康检查：`docker compose ps` 中 healthcheck 状态为 healthy
- 数据持久化在 `data/` 卷映射目录，删容器不丢书库

> 注意 `docker-compose.yml` 里 `NAS_EBOOK_PATH`（容器内路径列表）与 `NAS_EBOOK_PATHS_0/1`（主机目录绑定）顺序一一对应，改书库目录时两边要同步。

---

## 7. 常见问题预案

| 问题 | 排查 |
| --- | --- |
| `pnpm install` 后 server 报 Prisma 类型缺失 | 重跑 `pnpm --filter @bookdock/server run prisma:generate` |
| 豆瓣元数据/封面抓不到 | `.env` 未填 `DOUBAN_COOKIE`，属预期降级（Wikipedia 兜底），非 bug |
| 端口冲突 | 8088 / 5001 / 1424 被占用时改 `.env` 的 `PORT` / `TTS_PORT` 与 `TTS_SERVICE_URL`；桌面端 renderer 端口在 `apps/desktop/vite.config.desktop.ts` |
| Android 模拟器连不上 server | 确认用的是 `10.0.2.2` 而不是 `localhost` |
| TTS 无声 | 确认 tts-service 在 5001 端口运行、server 的 `TTS_SERVICE_URL` 指向它、`GET /api/tts/health` 为 ok、本机可访问外网（Edge TTS 依赖）；5000 可能被 macOS AirPlay 占用返回 403 |
| 改 `apps/server/prisma/schema.prisma` 后不生效 | 必须依次 `prisma:generate` → `prisma:push` |
| `pnpm lint` 改动了 server 文件 | server 的 lint 脚本带 `--fix`，属正常 |

---

## 8. 验收标准（DoD）

完成本计划后应达到：

1. Web 端完成注册 → 导入书籍 → 阅读 → 笔记 → 听书全流程
2. 桌面端与 Web 端登录同一账户，阅读/听书进度一致
3. 移动端（至少一个平台）完成登录、阅读、后台听书
4. （可选）Docker 单容器形态跑通，模拟 NAS 部署
5. 跑通唯一有测试的包：`pnpm --filter @bookdock/server run test`

---

## 9. 时间线建议

| 时段 | 内容 |
| --- | --- |
| 第 1 段（约 1h） | 阶段 1 + 2：server/Web/TTS，核心验证 |
| 第 2 段（约 0.5h） | 阶段 3：桌面端 + 同步验证 |
| 第 3 段（约 1h） | 阶段 4：移动端（按需选 iOS 或 Android） |
| 机动 | 方案 B Docker 验证 + 问题排查缓冲 |
