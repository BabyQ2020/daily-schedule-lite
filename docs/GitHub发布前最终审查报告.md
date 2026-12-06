# Work Lite V2.0 · GitHub 发布前最终审查报告

> 审查时间：2026-12-06（Asia/Shanghai）
> 审查对象：`<workspace>\Work_Lite_version2.0`（本地仓库，分支 `main`，HEAD `c4febfe`）
> 审查性质：**只读**（审查阶段）。后续修正阶段仅改文档：两处事实错误已修正、绝对路径已脱敏；未改源码/交付版，未执行任何 Git 写操作。
> 结论：**具备提交条件**，但建议先修正 2 处文档描述（见第 8 节），并确保交付版两个新哈希资源与 `index.html` 同一提交。

---

## 1. 仓库状态

| 项                 | 值                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| 仓库根目录         | `Work_Lite_version2.0/`                                                                                                   |
| 分支               | `main`（`## main...origin/main`，无 ahead/behind 标记）                                                                   |
| HEAD               | `c4febfe5dd853214d6fe10b82af3c10b25ec9226`（release: preserve Work Lite offline v1.0.0）                                  |
| 提交历史           | 5 个提交（`3e16fec` 初版 → `001eb56` .NET 服务 → `fdaec22` 启动器修复 → `f888309` 打包/交接 → `c4febfe` 阶段 1 离线发布） |
| remote             | `origin` = `https://github.com/BabyQ2020/daily-schedule-lite.git`（fetch/push 同址）                                      |
| 跟踪文件数         | `git ls-files` = 229                                                                                                      |
| 工作区变更         | **27 deleted / 25 modified / 22 untracked**（未暂存、未提交）                                                             |
| 忽略文件           | 仅 `.npmrc`、`node_modules/`（`git status --ignored` 确认）                                                               |
| diff 总量          | 52 个文件（27 删 + 25 改），905 insertions / 5,808 deletions                                                              |
| `git diff --check` | 0 whitespace error                                                                                                        |
| 行尾               | 抽查 `package.json`、`README.md`、`InlineEditableText.tsx`、docs、交付版 `index.html`：均为 LF                            |

> 说明：正文数字为**审查时基线**（27 D / 25 M / 22 ??）。最终修正阶段脱敏了 7 份已被跟踪的历史文档（+7 M），并新增本报告与 `GitHub最终发布清单.md`（+2 ??）；最终预计为 **27 D / 32 M / 24 ??**。

---

## 2. 完整 Git 变更清单

### 2.1 修改（25）

#### 配置 / 根文件（5）

| 文件               | 变更要点                                                                                                                                                                   | 与 V2.0 架构一致性                        |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `.gitignore`       | 新增 `dist-offline/`、`.verify/`；移除 V1.0 的 `release/`、`packaging/app.ico`                                                                                             | ✅ 与单包离线构建一致                     |
| `.prettierignore`  | 改为忽略 `docs/reports/`、`docs/architecture/`、`docs/screenshots/`、`Work_Lite_Offline/`                                                                                  | ✅ 冻结证据/交付产物不重排                |
| `eslint.config.js` | ignores 增加 `Work_Lite_Offline/`                                                                                                                                          | ✅ 避免 lint 构建产物（否则 3,700+ 误报） |
| `index.html`       | 标题改 `Work and Task`、description 更新                                                                                                                                   | ✅ 与侧边栏品牌一致                       |
| `package.json`     | description 改 V2.0；移除 V1.0 专用脚本（便携打包、verify-dist、offline-check、isolation 等）；保留 dev/build/build:offline/verify/package/typecheck/lint/test/check/icons | ✅ 脚本均指向现存文件                     |

#### 构建配置 / 离线插件（3）

| 文件                      | 变更要点                          |
| ------------------------- | --------------------------------- |
| `vite.config.ts`          | `APP_NAME`/`APP_DESCRIPTION` 改名 |
| `vite.config.offline.ts`  | 仅 Prettier 换行，无逻辑变化      |
| `offline/classic-html.ts` | 仅 Prettier 换行，无逻辑变化      |

#### 脚本（3）

| 文件                              | 变更要点                                                                                  |
| --------------------------------- | ----------------------------------------------------------------------------------------- |
| `scripts/build-offline.mjs`       | 仅 Prettier 换行，无逻辑变化                                                              |
| `scripts/package-offline.mjs`     | 默认输出改为仓库内 `Work_Lite_Offline/`；支持 `--out=`；新增“输出不能是 dist-offline”保护 |
| `scripts/verify-offline-dist.mjs` | 仅 Prettier 换行，检查项未变                                                              |

#### 源码 / 测试（10）

| 文件                                         | 变更要点                                                                                                     | 业务逻辑                  |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------- |
| `src/app/nav.tsx`                            | 导航项改为 `/daily` 每日日程、`/long-term` 长期任务；移除 `findNavItem`                                      | 无                        |
| `src/app/router.tsx`                         | 新增 `index → /daily`、`/daily`、`/long-term`；`/tasks → /daily`                                             | 路由层                    |
| `src/app/router.test.tsx`                    | 路由断言更新，新增根路径重定向与侧边栏切换用例                                                               | 测试                      |
| `src/components/layout/AppLayout.tsx`        | 顶部单栏改为左侧品牌 + 两项 `NavLink` + 主区域；数据/回收站/新建任务逻辑不变                                 | 无                        |
| `src/features/long-tasks/LongTasksPanel.tsx` | 新增 `variant?: 'panel' \| 'page'`；page 模式只留“新建”工具条，隐藏重复标题；内部状态/服务调用不变           | 无                        |
| `src/features/schedule/ScheduleBoard.tsx`    | 标题/详情改用 `InlineEditableText`；单元格增加 `--title/--detail/--priority/--status/--due/--note` 类名      | 保存路径仍走 `updateTask` |
| `src/pages/SchedulePage.tsx`                 | 移除右栏长期任务、移动端抽屉与按钮；h1 改“每日日程”                                                          | 无                        |
| `src/pages/SchedulePage.test.tsx`            | 长期任务用例迁出；新增详情展开、Alt+Enter、IME、失焦、空详情 6 例                                            | 测试                      |
| `src/services/backup.ts`                     | 错误文案改为 Work and Task（唯一改动）                                                                       | 无                        |
| `src/styles/global.css`                      | 侧边栏/导航、任务行百分比列宽、`.task-inline*`、≤1024px 卡片布局；Tailwind 扫描范围限定 `src` + `index.html` | 无                        |

#### 离线交付版（2）

| 文件                            | 变更要点                                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------- |
| `Work_Lite_Offline/index.html`  | 标题/描述更新；引用新哈希 `app-e6CdgMx-.js`、`style-DRyjknbP.css`；均为 `./` 相对路径 |
| `Work_Lite_Offline/使用说明.md` | 重写为 V2.0 用户说明（与根目录版本逐字节一致）                                        |

#### 文档（2）

| 文件          | 变更要点                                                                         |
| ------------- | -------------------------------------------------------------------------------- |
| `README.md`   | 重写为 V2.0（定位、功能、页面、技术栈、运行、数据、目录、状态、限制）            |
| `使用说明.md` | 重写为 V2.0 用户说明（启动、两页、多行编辑、数据隔离、备份、升级、V1 迁移、FAQ） |

### 2.2 删除（27）

| 分组                      | 文件                                                                                                                                                                          | 删除理由                                                                                         | 是否仍有副本                                                                     |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| V1.0 便携打包（7）        | `packaging/README.md`、`build-portable.mjs`、`launcher/Launcher.cs`、`make-ico.mjs`、`server.mjs`、`server/StaticServer.cs`、`stopper/Stopper.cs`                             | V2.0 用 `file://` 纯静态交付，不再有 .NET/Node 便携服务与启动器                                  | ✅ V1.0 目录                                                                     |
| 旧交接与隔离（2）         | `docs/HANDOFF.md`、`docs/isolation/source-hashes.json`                                                                                                                        | HANDOFF 被 `docs/项目交接文档.md` 取代；isolation 基线随 `check-isolation.mjs` 移除（V1.0 专用） | ✅ HANDOFF 在 V1.0；基线在 Git 历史                                              |
| 旧界面截图（7）           | `docs/screenshots/dashboard.png`、`schedule-alerts.png`、`schedule-continuous.png`、`schedule-month-alerts.png`、`schedule-month-order.png`、`schedule-rows.png`、`tasks.png` | 对应 V1.0 七页 UI，与当前两页界面不符；已用 `docs/screenshots/v2-daily-*.png` 替代               | ✅ V1.0 目录                                                                     |
| V1.0/PWA/阶段 1 脚本（7） | `scripts/build.mjs`、`check-isolation.mjs`、`offline-check.mjs`、`screenshot.mjs`、`verify-dist.mjs`、`verify-offline-app.mjs`、`verify-rescue.mjs`                           | 均不被当前 `package.json` 引用：build 为 PWA `vite build`，其余面向 4180/便携包/阶段 1 旧 UI/SW  | ⚠️ 6 个在 V1.0；`verify-offline-app.mjs` 仅在 Git 历史（`git show c4febfe:...`） |
| 根目录阶段报告（2）       | `Phase0_file协议探针实验报告.md`、`阶段1_离线运行改造验收报告.md`                                                                                                             | 移入 `docs/reports/` 统一归档（内容不变）                                                        | ✅ `docs/reports/`                                                               |
| 旧交付资源（2）           | `Work_Lite_Offline/assets/app-dYLqv5tx.js`、`style-Bwef4o1l.css`                                                                                                              | 被阶段 2.1 新构建的 `app-e6CdgMx-.js`、`style-DRyjknbP.css` 取代                                 | ✅ Git HEAD 可恢复                                                               |

删除判定：**全部合理**。无唯一有效资产丢失；`verify-offline-app.mjs` 是唯一不在 V1.0 的删除项，但完整保留在 Git 历史且其结论已归档。

### 2.3 新增（22，未跟踪）

| 分组          | 文件                                                                                                                                                                                              | 用途 / 完整性                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 源码（3）     | `src/features/schedule/InlineEditableText.tsx`、`src/pages/LongTermPage.tsx`、`src/pages/LongTermPage.test.tsx`                                                                                   | 行内多行编辑组件、长期任务独立页、8 个页面测试；均被路由/任务行引用 |
| 脚本（1）     | `scripts/verify-stage2-1.mjs`                                                                                                                                                                     | 阶段 2.1 浏览器验收（26 项），无本机绝对路径                        |
| 交付资源（2） | `Work_Lite_Offline/assets/app-e6CdgMx-.js`、`style-DRyjknbP.css`                                                                                                                                  | 由 `index.html` 直接引用，必须与 `index.html` 同批提交              |
| 文档（16）    | `docs/项目交接文档.md`、`技术架构说明.md`、`开发与构建指南.md`、`版本变更记录.md`、`测试与验收记录.md`、`项目整理与GitHub发布准备报告.md`；`docs/reports/` 7 份报告；`docs/screenshots/` 3 张截图 | 文档互链检查 31 个 md 全部可解析                                    |

> `docs/architecture/P3.1…` 与 11 份 `docs/reports/P3.2_*` 为从 V1.0 只读恢复的历史资产，与 HEAD 内容一致，因此**不显示为新增**。

---

## 3. 删除文件合理性检查

| 检查点                   | 结果                                                                      |
| ------------------------ | ------------------------------------------------------------------------- |
| 删除是否都有替代/归档    | ✅ 代码类在 V1.0 或 Git 历史；报告类在 `docs/reports/`；旧交付资源在 HEAD |
| 是否误删当前构建所需文件 | ❌ 无：`package.json` 所有脚本只引用现存文件（已逐一核对）                |
| 是否误删历史资产         | ❌ 无：V1.0 完整保留 packaging、旧脚本、旧截图、P3.x 文档                 |
| 是否删除唯一源码         | ❌ 无                                                                     |
| 是否删除 Git 仓库/历史   | ❌ 无；`.git` 保留 5 个提交与 tag `offline-v1.0.0`                        |
| 旧交付资源是否可恢复     | ✅ `git cat-file -e HEAD:Work_Lite_Offline/assets/app-dYLqv5tx.js` = 0    |

---

## 4. 新增文件完整性检查

| 检查点                     | 结果                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------ |
| 新增源码是否被引用         | ✅ `InlineEditableText` ← `ScheduleBoard`；`LongTermPage` ← `router.tsx`；测试随页面       |
| 新增脚本是否可执行         | ✅ `node --check` 语法通过；参数化运行方式见开发指南                                       |
| 新增交付资源是否被引用     | ✅ `index.html` 的 `src`/`href` 均指向这两个文件，且文件存在                               |
| 新增文档是否齐全           | ✅ README、使用说明、交接、架构、构建、版本、测试、整理报告 8 份；历史报告 7 份；截图 3 张 |
| 文档链接                   | ✅ 31 个 md 相对链接全部可解析                                                             |
| 是否有必要文件仍未跟踪     | ❌ 无；22 项均属预期产物                                                                   |
| 是否有意外未跟踪的临时文件 | ❌ 无                                                                                      |

**关键发布注意**：`Work_Lite_Offline/index.html` 已修改指向新哈希资源，但两个资源是 untracked；提交时必须一起 `git add`，否则克隆后页面空白。

---

## 5. 离线交付版检查（`Work_Lite_Offline/`）

| 检查项                    | 结果                                                                                                           |
| ------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `index.html` 存在         | ✅ 665 B                                                                                                       |
| JS 单包                   | ✅ `assets/app-e6CdgMx-.js` 1,684,039 B                                                                        |
| CSS 单份                  | ✅ `assets/style-DRyjknbP.css` 22,299 B                                                                        |
| 图标/资源                 | ✅ `favicon.svg`、`icons/icon-192/512/maskable-512.png`、`tools/rescue-export.html`                            |
| 使用说明                  | ✅ 7,636 B，与根目录 `使用说明.md` SHA-256 相同（`38F9AC0D…`）                                                 |
| 外部 CDN/远程引用         | ✅ 无：`index.html` 内 0 个 `http(s)://`；bundle 内无 `cdn.`/`unpkg`/`jsdelivr`/`googleapis`                   |
| 本地引用可解析            | ✅ `./favicon.svg`、`./icons/icon-192.png`、`./assets/app-e6CdgMx-.js`、`./assets/style-DRyjknbP.css` 全部存在 |
| module / crossorigin / SW | ✅ 无 `type="module"`、无 `crossorigin`、无 Service Worker/manifest                                            |
| 是否被 `.gitignore` 忽略  | ✅ 否（`git check-ignore` exit 1）                                                                             |
| 可提交状态                | ✅ 已跟踪的 `index.html`/`使用说明.md` 为 modified；两个哈希资源为 untracked，需一并加入                       |
| 校验和                    | `index.html` `6BE8C12A…D4A2BBA5`；JS `D2711842…`；CSS `848C1264…`                                              |

---

## 6. 敏感信息与仓库内容检查

| 检查项                       | 结果                                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `node_modules`               | ✅ 本地存在但已忽略，不在变更清单                                                                                              |
| 构建缓存                     | ✅ 无 `dist-offline/`、`.verify/`、`.tmp/`、`.npm-cache/`                                                                      |
| 临时测试文件                 | ✅ 无                                                                                                                          |
| 测试数据库 / IndexedDB 文件  | ✅ 无 `.ldb/.sqlite/.db`                                                                                                       |
| JSON 备份                    | ✅ 无 `*backup*.json`；仅 `package*.json`、`tsconfig*.json`、`.prettierrc.json`                                                |
| 日志                         | ✅ 无 `.log`                                                                                                                   |
| 真实日程数据                 | ✅ 无浏览器 profile/备份/导出文件                                                                                              |
| DSH 私有配置                 | ✅ 无                                                                                                                          |
| 凭据                         | ✅ 0 命中（`ghp_`/`github_pat_`/`PRIVATE KEY`/`AKIA`/带凭据 remote）                                                           |
| 历史报告中的 `password` 字样 | 误报：antd `Input.Password` 文案与封存报告对“误报扫描”的描述，非凭据                                                           |
| 本机绝对路径                 | ✅ 已在最终修正阶段脱敏：原本机绝对路径前缀统一替换为 `<workspace>`（12 份历史报告 + 本报告）；`.npmrc` 未被跟踪，保留本地路径 |
| `.npmrc`                     | ✅ 未跟踪（`git status --ignored` 显示 `!! .npmrc`）                                                                           |

---

## 7. 远端同步状态（只读）

| 检查                                   | 结果                                                               |
| -------------------------------------- | ------------------------------------------------------------------ |
| `git ls-remote origin refs/heads/main` | `c4febfe5dd853214d6fe10b82af3c10b25ec9226`                         |
| 本地 `HEAD`                            | `c4febfe5dd853214d6fe10b82af3c10b25ec9226`                         |
| 本地 `origin/main`                     | 同上                                                               |
| ahead/behind                           | `0 0`                                                              |
| 远端其它 refs                          | `refs/tags/offline-v1.0.0` → `9622fc3`（附注标签），指向 `c4febfe` |
| 远端是否有新提交                       | ❌ 无；main 与本地完全一致                                         |
| 是否执行 fetch                         | ❌ 未执行（仅 `ls-remote` 只读查询）                               |

---

## 8. 发现的问题与建议（未修改）

| 编号 | 严重度             | 问题                                                                                                                                                                  | 建议                                                                                       |
| ---- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 1    | 中（文档准确性）   | `docs/项目整理与GitHub发布准备报告.md` 的目录树把 `offline/emit-manifest.mjs` 列为存在，但该文件实际不存在（`offline/` 仅 `classic-html.ts`、`pwa-register-stub.ts`） | 提交前删除该条或改为实际两个文件                                                           |
| 2    | 中（文档准确性）   | 同报告第 77 行写“原仓库历史（**3 个提交**）”，实际 `git rev-list --count HEAD` = **5**                                                                                | 改为“5 个提交”或删去数量                                                                   |
| 3    | 高（流程）         | 交付版 `index.html` 引用的两个新哈希资源为 untracked；若只提交 `index.html` 会得到空页面                                                                              | 提交时将 `Work_Lite_Offline/index.html`、两个 `assets/*`、`使用说明.md` 作为一组加入并验证 |
| 4    | 低（格式）         | `.gitignore`、`.prettierignore` 文件末尾缺少换行（diff 显示 `\ No newline at end of file`）                                                                           | 追加换行即可；不影响功能                                                                   |
| 5    | 低（可读性）       | `package.json` 中 `check`/`typecheck` 的 `&&` 被写成 JSON 转义 `\u0026\u0026`（解析后仍是 `&&`，可正常运行）                                                          | 可选：改为字面 `&&`，减少阅读困惑                                                          |
| 6    | 低（隐私，已处理） | 历史报告中的本机绝对路径                                                                                                                                              | 已统一替换为 `<workspace>` 占位，未改技术结论                                              |
| 7    | 低（历史完整性）   | `scripts/verify-offline-app.mjs` 删除后，本地仅在 Git 历史中（V1.0 目录没有）                                                                                         | 如需本地留档，可在 V1.0 或 `docs/reports` 旁保存一份；否则保持现状即可                     |

> 未发现阻断提交的代码、构建、数据或安全问题。

---

## 9. 是否具备提交条件

**具备提交条件（Conditional GO）**：

1. 源码、配置、脚本、锁文件、交付版、文档完整，且 `npm run check` 的同类检查此前已全部通过（typecheck 0、eslint 0、prettier 全过、468 例测试通过、离线产物 26/26、Chrome/Edge 各 26/26）。
2. 27 项删除均合理且有归档/历史；22 项新增均属预期。
3. 无敏感信息、无用户数据、无缓存/临时文件进入提交范围。
4. 远端 main 未变化（`c4febfe`），无冲突风险。
5. 建议先修正第 8 节问题 1、2（纯文档），并在同一次提交中包含交付版两个新哈希资源。

---

## 10. 推荐的提交说明与 Tag

### 提交信息（建议）

```text
release: Work Lite V2.0（离线架构 + 页面分离 + 详情多行编辑）

- 离线运行：HTML + 本地资源目录，file:// 直接打开；无 SW、无服务、无网络
- 页面分离：#/daily 每日日程 与 #/long-term 长期任务，左侧导航；旧 #/ 与 #/tasks 重定向
- 任务详情：两行省略 + 展开/收起；Alt+Enter 换行、Enter 保存、Esc 取消、IME 防误触
- 列宽与窄屏：18/40/6/7/13 比例，≤1024px 纵向卡片
- 文档重建：README、使用说明、交接/架构/构建/版本/验收记录
- 交付版重新构建：Work_Lite_Offline/（9 文件，1,707.4 KB）
- 清理 V1.0 专用 packaging、旧脚本、旧截图与旧交付资源
```

### Tag（建议）

| 项   | 建议                                                     |
| ---- | -------------------------------------------------------- |
| 名称 | **`offline-v2.0.0`**（与既有 `offline-v1.0.0` 命名一致） |
| 类型 | annotated tag                                            |
| 说明 | `Work Lite V2.0 离线版：页面分离 + 详情多行编辑`         |
| 备选 | `v2.0.0`（若希望改用纯语义化版本号）                     |

> 未创建 tag；未执行任何 Git 写操作。

---

## 附：本次审查执行的只读命令

`git status -sb`、`git status --porcelain --untracked-files=all`、`git status --porcelain --ignored`、`git diff --stat`、`git diff --name-status`、`git diff`（按配置/脚本/源码/交付版分组，源码用 `-w` 复核）、`git diff --check`、`git ls-files`、`git ls-files --others --exclude-standard`、`git ls-remote origin`、`git rev-parse`、`git rev-list --count`、`git cat-file -e`、`git check-ignore`、`git log --oneline`、`git remote -v`。

未执行：`git add`、`git commit`、`git push`、`git tag`、`git reset`、`git clean`、`git rebase`、`git merge`、`git fetch`，未修改远端。
