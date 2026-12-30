# BookDock 年度报告功能测试报告

- **日期**：2026-12-29
- **被测提交**：`731a414 feat: 新增年度阅读/听书报告`（分支 `feat/annual-report`，54 个文件 / +7606 行）
- **测试对象**：服务端 `play-events` 埋点上报与 `annual-report` 聚合接口、`@bookdock/annual-report` 共享包、desktop 年度报告页（`/annual-report`）与 Canvas 导出
- **测试人**：WorkBuddy（自动化 + 假数据端到端）
- **结论**：发现并修复 **1 个 P0 阻断缺陷**（服务端因 Nest 模块漏导入 `DatabaseModule` 无法启动）；修复后全部自动化验证通过：
  - 单测 **71/71**（server 53 + `@bookdock/annual-report` 8 + desktop 10）
  - 接口端到端 **46/46**
  - desktop 真实页面 UI 自动化 **21/21**（11 页全部渲染并截图）
  - desktop `tsc && vite build` 通过

> 预览入口：[`annual-report-preview.html`](./annual-report-preview.html)（单文件翻页预览，内嵌真实页面截图与长图导出，可直接双击打开）

---

## 1. P0 缺陷：服务端启动即崩溃（已修复）

### 现象

按提交内容启动服务端（`node dist/main.js`）立即退出：

```
ERROR [ExceptionHandler] Nest can't resolve dependencies of the PlayEventService (?).
Please make sure that the argument "PRISMA_CLIENT" at index [0] is available in the PlayEventModule context.
```

### 根因

- 新增的 `PlayEventModule`、`AnnualReportModule` 的 `@Module()` 里没有 `imports: [DatabaseModule]`。
- `apps/server/src/config/database.module.ts` 的 `DatabaseModule` **不是 `@Global()`**，`PRISMA_CLIENT` provider 只对显式导入它的模块可见；其余业务模块（favorite、author 等）均按 `imports: [DatabaseModule, AuthModule]` 的约定编写。
- 原有 51 项单测直接 `require('../dist/...')` 调 builder / service 纯函数，**没有覆盖 Nest 模块装配**，所以单测全绿但服务起不来。

### 修复

`apps/server/src/modules/play-event/play-event.module.ts`、`apps/server/src/modules/annual-report/annual-report.module.ts` 各补 2 行：

```ts
imports: [DatabaseModule, AuthModule],
```

并新增回归测试 `apps/server/test/annual-report-di.test.cjs`（2 项）：断言两个模块的 `imports` 元数据都包含 `DatabaseModule`。修复后服务端正常启动，`GET /api/health` 返回 200。

### 影响评估

该提交若直接发布，**整个服务端无法启动**（不仅是年度报告不可用），属发布阻断级。目前修复仅在工作区，尚未提交 git。

---

## 2. 测试环境与方法

| 项 | 值 |
| --- | --- |
| 系统 / 运行时 | macOS (darwin arm64)，Node v22.23.4，pnpm 10.33.4 |
| 测试数据库 | 独立临时 SQLite `/tmp/bookdock-e2e/test.db`（`prisma db push` 全新建库，未触碰 `data/db/bookdock.db` 真实库） |
| 测试服务端 | `PORT=18088`，`NODE_ENV=test`，独立 `JWT_SECRET`，封面目录指向临时目录 |
| 前端 | desktop Vite dev server `:1424`，`VITE_API_BASE_URL=http://localhost:18088/api` |
| 浏览器 | Playwright（playwright-core 1.66.1）驱动本机缓存 Chromium，1440×900 @2x，zh-CN，headless |
| 假数据 | 2026 全年（UTC+8），262 条 `PlayEvent`、14 本书、12 位作者、5 个书单、3 台设备、154 个活跃日（详见 `scripts/generate-fake-data.mjs`） |

假数据刻意覆盖所有 11 页维度：峰值月 10 月、峰值时段 22 点、峰值星期周日、阅读 + 听书两种 `trackType`、3 台设备、以及 3 个手工极值（01-01 00:35 首段、03-15 01:23 深夜、05-20 06:12 清晨）。封面与头像为临时生成的 SVG（`/covers/*.svg`）。

---

## 3. 自动化测试结果

### 3.1 单元测试与构建

| 套件 | 结果 | 日志 |
| --- | --- | --- |
| `@bookdock/server`（含 `nest build`） | **53/53 通过**（原 51 + 新增 DI 回归 2） | [`evidence/test-server.log`](./evidence/test-server.log) |
| `@bookdock/annual-report` | **8/8 通过** | [`evidence/test-annual-report.log`](./evidence/test-annual-report.log) |
| `@bookdock/desktop` | **10/10 通过** | [`evidence/test-desktop.log`](./evidence/test-desktop.log) |
| desktop `tsc && vite build` | **通过**（4.4s，仅有 chunk >500KB 等既有提示） | [`evidence/desktop-build.log`](./evidence/desktop-build.log) |

### 3.2 接口端到端（46/46）

脚本先在独立库上注册用户、写入作者头像数据，再按端上真实协议分批上报 262 条事件，并逐项核对报告数值与原始事件集合的数学关系。完整结果见 [`evidence/api-e2e-results.json`](./evidence/api-e2e-results.json)，接口原始响应见 [`evidence/annual-report-2026-api.json`](./evidence/annual-report-2026-api.json)。

| 分组 | 覆盖点 | 结果 |
| --- | --- | --- |
| 鉴权 | 注册/登录、首个用户自动 admin、无 token 访问报告与上报均 401 | 4/4 |
| 埋点上报 | 200+62 分批入库（31ms）、重复 50 条全部判重且不改写原数据、批内去重、缺 `eventUuid`/非对象拒收、`playedMs` 截断 24h、`progressStart` 负值归零、`completed` 按 95% 重算、单批 >200 截断并提示、请求体非法 400 | 8/8 |
| 自检统计 | `GET /play-events/stats?days=365` 的 totalEvents、totalPlayedMs、distinctTracks、completedCount、byClient(3)、byDevice(3)、byDay 与造数一致 | 4/4 |
| 报告聚合 | `dataSource=playEvent`；`listenMs=559,320,000`（155.4h）与原始求和一致；`segments=262`；`activeDays=154`；书籍 14 / 作者 12 / 书单 5；月/时/周分布各自求和等于总时长；峰值月=10 月、峰值时段=22 点、峰值星期=周日；top1=三体 / 刘慈欣 / 文学经典；作者头像关联成功；三个极值精确命中预期时间；`byType` / `byDevice` 求和一致；`coverage.from/to` 正确；notes 含数据来源说明 | 15/15 |
| 缓存与参数 | 同参数二次请求 `generatedAt` 相同（命中缓存）；`tzOffset=0` 重新计算并把跨年边界的 1 条事件切出（segments=261）；`topLimit=3` 截断榜单不改总量；`excludeDeviceNames` 在 playEvent 模式不生效（按设计仅 legacy）；年份 1999→2000 空报告、年份非数字回退 2026、`tzOffset` 越界 clamp 840 | 7/7 |
| 隔离 | 另一用户看不到 `reader2026` 的 262 条数据 | 1/1 |
| legacy 降级 | 仅 `ReadingSession` 用户：`dataSource=legacy`；同书 ≤30s 间隔合并，4 段 / 600s / 3 个活跃日；书单=旧日书单、作者=沈从文、书籍=边城；`tracksUnordered=false`（BookDock 用真实时长，可排名）且 notes 说明阅读会话口径 | 4/4 |
| mixed 合并 | legacy（10min）+ 埋点（30min，另一天）→ `dataSource=mixed`，总时长 40min、活跃日 2 | 2/2 |
| 测试库准备 | 写入 12 位作者（含头像 `avatarUrl`）供作者榜关联 | 1/1 |

关键数值（可直接对照预览截图）：

- 总时长 **155 小时 22 分钟**（相当于连续 6.5 天），活跃 **154 天**，**14 本书**，**262 个阅读片段**
- 阅读 102 小时 41 分钟（174 段）/ 听书 52 小时 41 分钟（88 段）
- 设备：Desktop 148 条、Mobile 89 条、Harmony 25 条
- 书单榜：文学经典 3374 分 > 科幻星空 2242 分 > 温柔治愈 1802 分 > 思想与历史 1371 分 > 悬疑推理 533 分
- 作者榜：刘慈欣 33h45m（54 段）> 东野圭吾 18h15m > 余华 16h50m

### 3.3 桌面端 UI 自动化（21/21）

用真实 `apps/desktop` 页面 + 测试后端完成，结果见 [`evidence/ui-e2e-results.json`](./evidence/ui-e2e-results.json)。

| 用例 | 结果 |
| --- | --- |
| 直接访问 `/annual-report` 恢复登录态并渲染；11 个 `section` 全渲染 | 通过（1.07s） |
| 顶部悬浮栏「返回 / 2026 · 1 / 11 / 保存当前页 / 保存长图」 | 通过 |
| 11 页逐页标题与页码断言（总量→月度→时段→星期→书单榜→作者榜→书籍榜→构成→年度之最→数据说明） | 11/11 通过 |
| 榜单封面 / 作者头像 17 张图片全部加载成功（无破图） | 通过 |
| 键盘翻页 Home→1、ArrowDown→2、ArrowUp→1、End→11 | 通过 |
| 右侧页码圆点从第 11 页跳到第 3 页 | 通过 |
| 「保存当前页」导出 PNG：`bookdock-annual-2026-1.png`，720×1080，614 KB | 通过 |
| 「保存长图」导出 PNG：`bookdock-annual-2026-long.png`，720×11880（11 页拼接），7.26 MB，约 1.1s | 通过 |
| 接口返回 500 时展示错误态与「返回 / 重试」按钮 | 通过 |
| 无 JS 运行时异常 / 无 pageerror / 无失败网络请求 / 无 console.error | 通过 |

截图与导出物（`evidence/`）：

- 逐页截图（1440×900 @2x）：`page-01-cover.png` … `page-11-notes.png`
- Canvas 导出：`export-current-page.png`、`bookdock-annual-2026-long.png`

---

## 4. 观察项与已知限制（不阻断，建议后续处理）

1. **书单榜副标题语义不准**（P3）：第 6 页每行显示「书单名 / 某人名」，如「文学经典 / 余华」。该副标题取的是该书单首条事件的作者名（`album.artist`），对"书单"实体没有意义，建议改为书单内书籍数或直接隐藏。
2. **`excludeDeviceNames` 实际为 no-op**（P3）：接口接收该参数并计入缓存键，但 `buildFromLegacy` 未做任何设备过滤；BookDock 的 `ReadingSession` 表本身也没有设备字段。建议要么在接口文档注明仅对旧数据模型有效，要么移除该参数。
3. **错误提示未本地化**（P3）：接口 500 时错误态直接显示 axios 文案 `Request failed with status code 500`，建议改为统一中文提示（如「年度报告加载失败，请稍后重试」）。
4. **跨页平滑滚动耗时较长**（P3）：`goToPage` 使用 `behavior: 'smooth'`，从第 11 页回第 1 页/或 End 跳末页动画约 2~3 秒；动画期间连续按方向键会基于动画中途的 `index` 计算目标页，快速连按可能少翻一页。可考虑跨多页时改用 `auto`。
5. **未覆盖端**：本次未对 mobile（Expo）与 hm（ArkTS）页面做真机/模拟器验证；mobile 仓库本身存在既有 `tsc` 类型错误，hm 缺少 hvigor 工具链未能编译。两端仅通过共享包单测间接覆盖页面描述符逻辑。
6. **测试盲区**：提交自带的 51 项服务端单测全部直接调用 builder/service，未做 Nest 模块装配冒烟测试，导致本次 P0 漏网。已补 `annual-report-di.test.cjs` 作为最小护栏，建议后续关键模块增加 `Test.createTestingModule` 级别冒烟。

---

## 5. 本次工作区改动

| 文件 | 说明 |
| --- | --- |
| `apps/server/src/modules/play-event/play-event.module.ts` | 补 `imports: [DatabaseModule, AuthModule]`（P0 修复） |
| `apps/server/src/modules/annual-report/annual-report.module.ts` | 同上（P0 修复） |
| `apps/server/test/annual-report-di.test.cjs` | 新增 2 项 DI 回归测试 |
| `docs/test-reports/2026-12-29-annual-report/**` | 本报告、预览 HTML、脚本与证据（未提交 git） |

> 未执行 git commit；如需我提交或合并到 `feat/test` 请告知。

---

## 6. 产物清单与复现

```
docs/test-reports/2026-12-29-annual-report/
├── REPORT.md                       # 本报告
├── annual-report-preview.html      # 单文件翻页预览（内嵌 11 页截图 + 长图，0.56MB）
├── evidence/
│   ├── page-01-cover.png … page-11-notes.png   # 1440×900 @2x 真实页面截图
│   ├── export-current-page.png     # Canvas 单页导出 720×1080
│   ├── bookdock-annual-2026-long.png  # Canvas 长图导出 720×11880
│   ├── annual-report-2026-api.json # 接口原始响应
│   ├── api-e2e-results.json        # 46 项接口断言明细
│   ├── ui-e2e-results.json         # 21 项 UI 断言与 11 页文本快照
│   ├── test-server.log / test-annual-report.log / test-desktop.log / desktop-build.log
└── scripts/
    ├── generate-fake-data.mjs      # 生成 262 条假事件 + SVG 封面/头像
    └── build-preview.mjs           # 由截图生成单文件预览 HTML
```

复现步骤（在仓库根目录）：

```bash
# 1) 生成假数据与封面（写入临时目录，不污染仓库）
node docs/test-reports/2026-12-29-annual-report/scripts/generate-fake-data.mjs \
  --covers /tmp/bookdock-e2e/ebooks/covers --out /tmp/bookdock-e2e/events.json

# 2) 建临时库并启动测试服务端（需先 pnpm --filter @bookdock/server run build）
DATABASE_URL="file:/tmp/bookdock-e2e/test.db" pnpm --filter @bookdock/server exec prisma db push --skip-generate
cd apps/server && PORT=18088 DATABASE_URL="file:/tmp/bookdock-e2e/test.db" \
  JWT_SECRET="bookdock-e2e-test-secret" NAS_EBOOK_PATH="/tmp/bookdock-e2e/ebooks" \
  NODE_ENV=test node dist/main.js

# 3) 启动桌面端 Vite 指向测试后端
VITE_API_BASE_URL="http://localhost:18088/api" pnpm --filter @bookdock/desktop exec vite --config vite.config.desktop.ts

# 4) 单测 / 构建
pnpm --filter @bookdock/server run test
pnpm --filter @bookdock/annual-report run test
pnpm --filter @bookdock/desktop run test
pnpm --filter @bookdock/desktop run build

# 5) 重新生成预览 HTML（截图就绪后）
node docs/test-reports/2026-12-29-annual-report/scripts/build-preview.mjs
```
