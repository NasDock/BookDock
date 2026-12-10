# BookDock Issue 分析与待优化问题清单

_分析时间：2026-12-09_
_数据来源：GitHub Issues（NasDock/BookDock）、`VERIFICATION.md`（2026-03-31 验收报告）、`AGENTS.md` 已知坑、源码中 TODO/FIXME 标记、当前代码现状核对_

---

## 一、GitHub Issues 概况

仓库目前仅有 **1 个 Issue**，且已关闭：

| # | 标题 | 状态 | 结论 |
| --- | --- | --- | --- |
| 4 | 页面上传报错：上传失败： Request failed with status code 500 | ✅ 已关闭 | **已修复** |

### Issue #4 详情（EXDEV 跨设备上传 bug）

- **现象**：Docker 容器内上传书籍报 500，错误为 `EXDEV: cross-device link not permitted, rename 'uploads/xxx' -> '/data/ebooks/test.txt'`。
- **根因**：`fs.rename` 不能跨文件系统/挂载点工作。容器内 `uploads/` 与 `/data/ebooks`（NAS 卷映射）位于不同挂载点。
- **修复现状**：`apps/server/src/modules/books/books.service.ts:208-210` 已加入 EXDEV 回退逻辑（`copyFile` + `unlink`）。**无需再处理**，但该模式值得检查是否存在于其他文件移动路径（见下）。

---

## 二、待优化问题清单（按优先级）

### P1 — 功能缺陷（影响真实用户使用）

#### 1. 桌面端阅读器书签未真正同步服务端 🔴

- 位置：`apps/desktop/src/pages/Reader.tsx:1446`
- 现状：`saveBookmarksToServer` 是空实现，仅 `console.log`：

  ```ts
  // TODO: implement server-side bookmark saving
  console.log("Saving bookmarks:", bookmarksToSave);
  ```

- 而服务端 `apps/server/src/modules/bookmark/bookmark.controller.ts:41` 已有完整的 `POST /bookmarks`、`GET /bookmarks/:bookId` 等 API，api-client 应有对应方法。
- **影响**：桌面端书签只存在本地，换设备/清缓存即丢失，与"多端同步"核心定位冲突。
- **建议**：在 Reader.tsx 中通过 `@bookdock/api-client` 调用现有书签接口，处理并发保存（防抖/批量）。

#### 2. 短信验证码是 Mock，会员登录链路未真正打通 🟠

- 位置：`apps/server/src/modules/auth/auth.service.ts:206,215,230`
- 现状：三处 TODO —— 发送验证码未接 SMS 服务商（阿里云/ Twilio）、两处验证码校验为占位逻辑。
- **影响**：`plusSendCode` / `plusLogin`（手机+验证码会员登录）在生产环境不可用，会员体系的登录入口形同虚设。当前会员全链路靠管理员设置等级（见提交 `20f0774`）。
- **建议**：接入真实 SMS 服务商（加配置项如 `SMS_PROVIDER`、`SMS_ACCESS_KEY`），或明确降级为仅管理员/账号密码登录并隐藏手机号入口。

#### 3. EXDEV 回退模式可能遗漏其他文件移动路径 🟡

- Issue #4 修了 `BooksService.createFromUpload` 一处。建议排查 server 内所有 `fs.rename` 调用（如书源同步 `source/sync`、TTS 音频缓存移动等），统一封装为 `moveFile` 工具函数自带 EXDEV 回退，避免同类 bug 复发。

### P2 — 技术债 / 仓库卫生

#### 4. Tauri / socket.io 残留依赖与实际 Electron 基座并存

- 位置：`apps/desktop/package.json`（`@tauri-apps/*` 一批依赖、`tauri` script、`socket.io-client`）
- `AGENTS.md` 明确：server 无 WebSocket 网关，同步走 REST，实际打包用 electron-builder。
- **注意**：git 历史中存在一条 Tauri 迁移分支（`75f487f refactor(desktop): 迁移 Electron 基座到 Tauri 2`），说明团队可能正在评估迁移。**不要直接删**，需要先与维护者确认方向：要么删除残留依赖，要么正式合并 Tauri 分支并更新 AGENTS.md。

#### 5. 构建产物被 git 跟踪

- `apps/desktop/dist-electron/main.js`、`preload.mjs` 在版本库中且当前有未提交修改。
- **建议**：将 `dist-electron/` 加入 `.gitignore` 并从索引移除（`git rm -r --cached`），避免构建噪音污染 diff。

#### 6. `docs/ARCHITECTURE.md` 严重过时

- 内容仍写 apps/web、Tauri、PostgreSQL、Turborepo，与现状（desktop Electron、SQLite、纯 pnpm workspace）完全不符。
- **建议**：重写或直接删除，以 AGENTS.md + `docs/API.md` + `docs/DEPLOY.md` 为准，避免误导新贡献者。

#### 7. 过程性文件未纳入版本管理

- `AGENTS.md`、`docs/LOCAL_SETUP_NOTES.md`、`docs/LOCAL_SETUP_PLAN.md` 均为未跟踪文件。AGENTS.md 对协作者价值很高，建议提交入库；两个 LOCAL_SETUP 文件按需要决定入库或删除。

### P3 — 功能完善（VERIFICATION.md 遗留项的当前状态核对）

2026-03-31 验收报告中的"待完善项"，经核对当前代码，多数**已完成或部分完成**，可从清单中关闭：

| 原待办项 | 当前状态 | 说明 |
| --- | --- | --- |
| 会员模块从 membership 合并到 vip，schema 需确认 | ✅ 已完成 | schema 仅有 `VipMember`/`VipOrder`，无 membership 残留 |
| 用户管理前端 | ✅ 已完成 | desktop `AdminUsers.tsx`、mobile `AdminUsersScreen.tsx` 均存在 |
| NAS 书源 Desktop/Mobile 前端 UI | ✅ 基本完成 | mobile 有 `SourceManageScreen.tsx`；desktop 书源管理在 `Admin.tsx` 内 |
| 书签笔记功能 | ✅ 页面已建 | desktop `Notes.tsx`、mobile `NotesScreen.tsx` 存在；但桌面端 Reader 书签同步仍是 P1-1 的空实现 |
| 阅读统计 | ✅ 已有 | desktop `Stats.tsx`、mobile `StatsScreen.tsx` 存在 |
| NAS 本地账户模式 | ⚠️ 未实现 | 自托管 NAS 场景下强制在线账户+JWT 仍有门槛，可作为后续规划 |
| 社交分享（书摘分享） | ⚠️ 未实现 | 优先级低 |
| Web 端 TTS 后台播放受限 | ⚠️ 浏览器限制 | 浏览器后台标签页限制属平台约束，可考虑 Media Session API / PWA 层面缓解，收益有限 |
| README 和用户文档 | ⚠️ 部分补充 | docs 下已有 USER_GUIDE / QUICK_START / DEPLOY 等，建议核对与现状一致性 |

---

## 三、处理建议汇总

| 优先级 | 事项 | 类型 |
| --- | --- | --- |
| P1 | 桌面端 Reader 书签接入服务端 API（`Reader.tsx:1446`） | 功能缺陷 |
| P1 | SMS 验证码接入真实服务商或明确降级方案 | 功能缺陷 |
| P1 | 排查所有 `fs.rename`，统一 EXDEV 安全移动工具 | 健壮性 |
| P2 | 确认 Tauri 迁移方向后清理/落地残留依赖 | 技术债 |
| P2 | `dist-electron/` 移出版本库 | 仓库卫生 |
| P2 | 重写或删除过时的 `docs/ARCHITECTURE.md` | 文档 |
| P2 | 提交 `AGENTS.md` 等未跟踪文档 | 仓库卫生 |
| P3 | 更新/归档 `VERIFICATION.md` 中已完成项，剩余项转入正式 issue 跟踪 | 流程 |
| P3 | NAS 本地账户模式、社交分享 → 建 GitHub issue 排期 | 产品规划 |

**备注**：GitHub 仓库 issue 流量极低（仅 1 条且已关闭），建议把上表 P1/P2 项正式建为 GitHub issue，方便跟踪与外部贡献者参与；P3 产品项进入里程碑规划。
