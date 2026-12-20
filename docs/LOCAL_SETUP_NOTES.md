# BookDock 本地开发环境搭建笔记（Electron 桌面端）

> 本文档记录 2026-12-09 在 macOS Apple Silicon 上从零搭建 BookDock 本地开发环境（server + Electron 桌面端）的**实际操作过程**与踩坑记录。
> 总体规划见 [LOCAL_SETUP_PLAN.md](./LOCAL_SETUP_PLAN.md)，本文是实操版。

## 环境信息

| 项 | 版本 |
| --- | --- |
| macOS | darwin 27.2.0 arm64（Apple Silicon） |
| Node.js | v24.16.0（AGENTS.md 建议 22，实测 24 可跑） |
| pnpm | 10.33.4 |
| Electron | 42.0.1 |

## 一、安装依赖

```bash
cd /Users/yanshili/me/projects/BookDock
pnpm install        # 约 1.5 分钟
```

**坑 1：pnpm 10 默认拦截构建脚本。** 安装结束后会提示：

```
Ignored build scripts: @prisma/engines, prisma, sharp, esbuild, ...
```

prisma / sharp / esbuild 这些包**必须**执行 postinstall（下载引擎、编译原生模块），否则后面各种报错。补跑：

```bash
pnpm rebuild @prisma/client @prisma/engines prisma sharp esbuild @nestjs/core core-js
```

**坑 2：`@bookdock/ftp` / `@bookdock/smb` / `@bookdock/webdav` 是 tsc 构建到 dist 的包**（AGENTS.md 有写，但首次 `pnpm install` 不会自动构建）。server 启动时会报：

```
Error: Cannot find module '.../node_modules/@bookdock/smb/dist/index.js'
```

需要先手动构建这三个包：

```bash
pnpm --filter @bookdock/ftp --filter @bookdock/smb --filter @bookdock/webdav run build
```

> 以后如果 `pnpm install` 重新装过依赖，这两个步骤（rebuild + 构建三包）可能要重做。

## 二、配置环境变量

```bash
cp .env.example .env
```

**坑 3：`DATABASE_URL` 只在 Docker 里设置**（Dockerfile / docker-compose.yml 里是 `file:/data/db/bookdock.db`），`.env.example` 里它是注释掉的。本地必须补上，否则 `prisma db push` 报 `P1012 Environment variable not found: DATABASE_URL`。

另外 server 运行时的 cwd 是 `apps/server/`，`ConfigModule` 只会加载 `apps/server/.env.local` 和 `apps/server/.env`（见 `apps/server/src/app.module.ts`），**读不到仓库根目录的 `.env`**。所以：

```bash
# 1. 根目录 .env：NAS_* 路径改为绝对路径（避免相对路径歧义），并追加 DATABASE_URL
ROOT=$PWD
sed -i '' \
  -e "s|^NAS_EBOOK_PATH=.*|NAS_EBOOK_PATH=$ROOT/data/ebooks|" \
  -e "s|^NAS_AUDIO_PATH=.*|NAS_AUDIO_PATH=$ROOT/data/audio|" \
  -e "s|^NAS_SOURCE_PATH=.*|NAS_SOURCE_PATH=$ROOT/data/sources|" \
  -e "s|^NAS_DB_PATH=.*|NAS_DB_PATH=$ROOT/data/db|" \
  -e "s|^TTS_AUDIO_CACHE_DIR=.*|TTS_AUDIO_CACHE_DIR=$ROOT/data/audio|" \
  .env
echo "DATABASE_URL=file:$ROOT/data/db/bookdock.db" >> .env

# 2. JWT_SECRET 换成随机串（必须改，否则用默认值有安全隐患）
sed -i '' "s/^JWT_SECRET=.*/JWT_SECRET=$(openssl rand -hex 32)/" .env

# 3. 复制一份到 apps/server/，server 进程从这里读
cp .env apps/server/.env
```

最小可用 `.env` 关键项：

```ini
PORT=8088
JWT_SECRET=<openssl rand -hex 32 生成>
NAS_EBOOK_PATH=/abs/path/to/BookDock/data/ebooks   # 绝对路径
NAS_AUDIO_PATH=/abs/path/to/BookDock/data/audio
NAS_SOURCE_PATH=/abs/path/to/BookDock/data/sources
NAS_DB_PATH=/abs/path/to/BookDock/data/db
DATABASE_URL=file:/abs/path/to/BookDock/data/db/bookdock.db
VITE_API_BASE_URL=http://localhost:8088/api
TTS_SERVICE_URL=http://localhost:5001
TTS_PORT=5001   # 避开 macOS AirPlay 占用的 5000
```

> `DOUBAN_COOKIE` 不填不影响启动，只是豆瓣元数据抓取降级为 Wikipedia 兜底。

## 三、初始化数据库

```bash
mkdir -p data/ebooks data/audio data/sources data/db
pnpm --filter @bookdock/server run prisma:generate
pnpm --filter @bookdock/server run prisma:push   # 会创建 data/db/bookdock.db
```

改 `schema.prisma` 后必须重新执行 generate → push（详见 AGENTS.md）。

## 四、启动服务端

```bash
pnpm --filter @bookdock/server run dev    # NestJS，--watch 热重载，端口 8088
```

验证（注意健康检查**带 /api 前缀**，不带前缀会 404）：

```bash
curl http://localhost:8088/api/health
# {"success":true,"data":{"status":"ok",...},"message":"OK",...}
```

Swagger 文档：`http://localhost:8088/api/docs`

## 五、启动 Electron 桌面端

保持 server 运行，另开终端：

```bash
pnpm dev:desktop    # = pnpm --filter @bookdock/desktop dev:desktop
```

原理：`apps/desktop/vite.config.desktop.ts` 用 `vite-plugin-electron`，Vite 起 renderer（默认端口 **1424**，不是 5173）并自动编译 + 拉起 `electron/main.ts` 主进程。

### 坑 4：Electron 二进制没下载（最大的坑）

`pnpm install` 被拦截的构建脚本里包括 **electron 自身的 postinstall**，它负责下载 ~100MB 的 Electron 二进制。缺了它会报：

```
Error: Cannot find module '.../electron/path.txt'
...随后 esbuild 出现 "fatal error: all goroutines are asleep - deadlock!"（表象，根因是 electron 没装好）
```

手动修复（二进制会缓存到 `~/Library/Caches/electron/`）：

```bash
cd node_modules/.pnpm/electron@42.0.1/node_modules/electron

# 方式 A：官方 install 脚本（有时静默失败，见坑 5）
node install.js

# 方式 B：手动下载 + 解压（方式 A 失败时用）
node -e "
const { downloadArtifact } = require('@electron/get');
downloadArtifact({ version: '42.0.1', artifactName: 'electron', platform: 'darwin', arch: 'arm64' })
  .then(p => console.log('ZIP:', p));
"
# 用打印出的 zip 路径解压：
unzip -q -o <zip路径> -d dist
```

### 坑 5：`path.txt` 不能有换行

electron 的 `index.js` 读 `path.txt` 得到可执行文件路径，**结尾的换行符不会被 trim**，会导致：

```
ENOENT ... spawn '.../Electron.app/Contents/MacOS/Electron\n'
```

写入时必须不带换行：

```bash
printf '%s' 'Electron.app/Contents/MacOS/Electron' > path.txt   # ✅
echo  'Electron.app/Contents/MacOS/Electron' > path.txt         # ❌ 会带 \n
```

验证二进制可用：

```bash
./dist/Electron.app/Contents/MacOS/Electron --version   # 应输出 v42.0.1
```

## 六、验证启动成功

```bash
pgrep -fl "MacOS/Electron" | grep -v crashpad   # Electron 进程在跑
curl -s -o /dev/null -w "%{http_code}" http://localhost:1424/   # renderer 返回 200
```

桌面端默认连 `http://localhost:8088/api`（来自根 `.env` 的 `VITE_API_BASE_URL`，Vite 会注入）。打开 Electron 窗口注册/登录即可，数据存在 SQLite 里。

## 七、常用命令速查

```bash
pnpm install                                   # 装依赖
pnpm rebuild @prisma/engines prisma sharp esbuild   # 补跑被拦截的构建脚本（坑 1）
pnpm --filter @bookdock/ftp --filter @bookdock/smb --filter @bookdock/webdav run build  # 构建三包（坑 2）
pnpm --filter @bookdock/server run dev         # 服务端（8088，热重载）
pnpm dev:desktop                               # Electron 桌面端（renderer 1424）
pnpm dev                                       # server + Web 浏览器端一起（5173）
pnpm --filter @bookdock/server run test        # 唯一有测试的包
```

## 八、本次未覆盖 / 后续可选

- **TTS 听书**：需另起 `tts-service`（Python FastAPI，端口 5001；5000 在 macOS 被 AirPlay 占用会返回 403），见 LOCAL_SETUP_PLAN.md 阶段 2（Edge TTS 免密钥，需联网）。健康检查：`GET http://localhost:8088/api/tts/health`。
- **Web 端**：`pnpm dev`（server + Vite 5173）。
- **移动端**：Expo，见计划书阶段 4（注意 Android 模拟器用 `10.0.2.2` 访问宿主机）。
- **Docker 一体化**：`docker compose up -d --build`，见计划书方案 B。

## 九、故障速查表

| 现象 | 原因 → 解决 |
| --- | --- |
| server 启动报 `Cannot find module '@bookdock/smb/dist/index.js'` | 三包未构建 → 跑坑 2 的命令 |
| `prisma db push` 报 `P1012 DATABASE_URL` | 环境变量缺失 → 按坑 3 配置 |
| `curl /health` 404 | 路径不对，应为 `/api/health` |
| 桌面端启动报 `electron/path.txt` 找不到 / esbuild deadlock | Electron 二进制未下载 → 坑 4 |
| spawn Electron 报 `ENOENT ... Electron\n` | `path.txt` 带换行 → 坑 5 |
| 改 schema 后接口报类型错误 | 重跑 `prisma:generate` → `prisma:push` |
| 豆瓣封面/元数据抓不到 | `.env` 未填 `DOUBAN_COOKIE`，预期降级，非 bug |
