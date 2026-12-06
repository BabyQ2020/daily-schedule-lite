# Work Lite V2.0 · GitHub 最终发布清单

> 生成时间：2026-12-06（Asia/Shanghai）
> 仓库：`<workspace>\Work_Lite_version2.0`（分支 `main`，HEAD `c4febfe`，remote 指向 `https://github.com/BabyQ2020/daily-schedule-lite.git`）
> 本阶段只做文档修正与只读检查；**未执行任何 Git 写操作，未重建离线交付版**。

---

## 1. 产品版本

| 项           | 值                                                                  |
| ------------ | ------------------------------------------------------------------- |
| 产品         | **Work Lite V2.0**                                                  |
| 交付形态     | HTML + 本地资源目录，`file://` 双击即用                             |
| 应用内部版本 | `1.0.0`（`package.json` 与备份元数据，未改）                        |
| 数据库       | `daily-schedule-lite`，`DB_VERSION=2` / `SCHEMA_VERSION=2`，11 张表 |
| 离线交付目录 | `Work_Lite_Offline/`（9 个文件，1,707.4 KB）                        |
| 目标仓库     | `https://github.com/BabyQ2020/daily-schedule-lite`                  |

---

## 2. 推荐 Git Tag

| 项       | 建议                                             |
| -------- | ------------------------------------------------ |
| Tag 名称 | **`offline-v2.0.0`**                             |
| 类型     | annotated tag                                    |
| Tag 说明 | `Work Lite V2.0 离线版：页面分离 + 详情多行编辑` |
| 备选     | `v2.0.0`（纯语义化版本号）                       |

与既有 `offline-v1.0.0`（指向 `c4febfe`）命名保持一致；**尚未创建**。

---

## 3. 推荐 Commit Message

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

---

## 4. 本次预计提交的文件范围

### 4.1 修改（32）

| 分组            | 文件                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 配置/根（5）    | `.gitignore`、`.prettierignore`、`eslint.config.js`、`index.html`、`package.json`                                                                                                                                                                                                                                                                                                                                                    |
| 构建（3）       | `vite.config.ts`、`vite.config.offline.ts`、`offline/classic-html.ts`                                                                                                                                                                                                                                                                                                                                                                |
| 脚本（3）       | `scripts/build-offline.mjs`、`scripts/package-offline.mjs`、`scripts/verify-offline-dist.mjs`                                                                                                                                                                                                                                                                                                                                        |
| 源码/测试（10） | `src/app/nav.tsx`、`src/app/router.tsx`、`src/app/router.test.tsx`、`src/components/layout/AppLayout.tsx`、`src/features/long-tasks/LongTasksPanel.tsx`、`src/features/schedule/ScheduleBoard.tsx`、`src/pages/SchedulePage.tsx`、`src/pages/SchedulePage.test.tsx`、`src/services/backup.ts`、`src/styles/global.css`                                                                                                               |
| 交付版（2）     | `Work_Lite_Offline/index.html`、`Work_Lite_Offline/使用说明.md`                                                                                                                                                                                                                                                                                                                                                                      |
| 文档（9）       | `README.md`、`使用说明.md`，以及本轮脱敏的 7 份历史文档：`docs/architecture/P3.1_data_layer_v2_final_design.md`、`docs/architecture/P3.2_preflight_report.md`、`docs/architecture/P3.2_S1_schema_v2_implementation_report.md`、`docs/architecture/P3.2_S1.1_closure_report.md`、`docs/reports/P3.2_S2.0_Closure_Fix_report.md`、`docs/reports/P3.2_S2.0_implementation_report.md`、`docs/reports/P3.2_S2.1_implementation_report.md` |

### 4.2 新增（24，untracked）

| 分组          | 文件                                                                                                                                                                                                                                                                       |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 源码（3）     | `src/features/schedule/InlineEditableText.tsx`、`src/pages/LongTermPage.tsx`、`src/pages/LongTermPage.test.tsx`                                                                                                                                                            |
| 脚本（1）     | `scripts/verify-stage2-1.mjs`                                                                                                                                                                                                                                              |
| 交付资源（2） | `Work_Lite_Offline/assets/app-e6CdgMx-.js`、`Work_Lite_Offline/assets/style-DRyjknbP.css`                                                                                                                                                                                  |
| 文档（18）    | `docs/项目交接文档.md`、`docs/技术架构说明.md`、`docs/开发与构建指南.md`、`docs/版本变更记录.md`、`docs/测试与验收记录.md`、`docs/项目整理与GitHub发布准备报告.md`、`docs/GitHub发布前最终审查报告.md`、本清单；`docs/reports/` 7 份阶段报告；`docs/screenshots/` 3 张截图 |

### 4.3 合计

**27 deleted / 32 modified / 24 untracked**（含本清单；清单写入前为 23）。

> 提交时建议 `git add -A`（由用户执行），确保 `Work_Lite_Offline/index.html` 与两个新哈希资源在同一提交。

---

## 5. 预计删除的旧版文件范围（27）

| 分组                | 文件                                                                                                                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V1.0 便携打包（7）  | `packaging/README.md`、`packaging/build-portable.mjs`、`packaging/launcher/Launcher.cs`、`packaging/make-ico.mjs`、`packaging/server.mjs`、`packaging/server/StaticServer.cs`、`packaging/stopper/Stopper.cs` |
| 旧交接/隔离（2）    | `docs/HANDOFF.md`、`docs/isolation/source-hashes.json`                                                                                                                                                        |
| 旧界面截图（7）     | `docs/screenshots/dashboard.png`、`schedule-alerts.png`、`schedule-continuous.png`、`schedule-month-alerts.png`、`schedule-month-order.png`、`schedule-rows.png`、`tasks.png`                                 |
| 旧脚本（7）         | `scripts/build.mjs`、`check-isolation.mjs`、`offline-check.mjs`、`screenshot.mjs`、`verify-dist.mjs`、`verify-offline-app.mjs`、`verify-rescue.mjs`                                                           |
| 根目录阶段报告（2） | `Phase0_file协议探针实验报告.md`、`阶段1_离线运行改造验收报告.md`（已移入 `docs/reports/`）                                                                                                                   |
| 旧交付资源（2）     | `Work_Lite_Offline/assets/app-dYLqv5tx.js`、`Work_Lite_Offline/assets/style-Bwef4o1l.css`                                                                                                                     |

删除均有替代或归档；`verify-offline-app.mjs` 仅存于 Git 历史（`git show c4febfe:scripts/verify-offline-app.mjs` 可取回）。

---

## 6. 离线交付版完整性

| 文件                                                     | 大小        | SHA-256              | Git 状态                         |
| -------------------------------------------------------- | ----------- | -------------------- | -------------------------------- |
| `Work_Lite_Offline/index.html`                           | 665 B       | `6BE8C12A…D4A2BBA5`  | 已跟踪，modified                 |
| `Work_Lite_Offline/assets/app-e6CdgMx-.js`               | 1,684,039 B | `D2711842…E9904AB55` | untracked，未被忽略              |
| `Work_Lite_Offline/assets/style-DRyjknbP.css`            | 22,299 B    | `848C1264…2E10D7E7`  | untracked，未被忽略              |
| `Work_Lite_Offline/使用说明.md`                          | 7,636 B     | `38F9AC0D…D36E04F7F` | 已跟踪，modified（与根目录一致） |
| `favicon.svg`、`icons/`（3）、`tools/rescue-export.html` | —           | —                    | 已跟踪，未变                     |

检查结果：

1. `index.html` 仅引用 `./favicon.svg`、`./icons/icon-192.png`、`./assets/app-e6CdgMx-.js`、`./assets/style-DRyjknbP.css`，全部存在。
2. 三个文件 `git check-ignore` 均返回 **1（未被忽略）**。
3. `index.html` 可跟踪（modified）；两个资源为 untracked 但可正常 `git add`。
4. 三者属于同一份构建：`index.html` 内的文件名与资源实际文件名一致，哈希与阶段 2.1 最终验收构建一致；**本阶段未重新构建**。
5. 无 `type="module"`、无 `crossorigin`、无 Service Worker/manifest、无外部 CDN。

---

## 7. 文档修正结果

| 修正项                                                                        | 结果                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/项目整理与GitHub发布准备报告.md` 目录树中的 `offline/emit-manifest.mjs` | ✅ 已删除；现为 `classic-html.ts、pwa-register-stub.ts`（与实际 `offline/` 一致）                                                                                                                           |
| 同报告“原仓库历史（3 个提交）”                                                | ✅ 已改为“5 个提交”（`git rev-list --count HEAD` = 5）                                                                                                                                                      |
| 历史报告本机绝对路径脱敏                                                      | ✅ 共 **13 个文件 / 21 处**：12 份历史报告 + `docs/GitHub发布前最终审查报告.md`；原本机绝对路径前缀统一替换为 `<workspace>\…`，另一同级工程绝对路径替换为 `<本地工程>\DshEDA`，保留原相对结构与全部技术结论 |
| 复查                                                                          | ✅ 候选文件中本机绝对路径前缀命中为 0（`.npmrc` 例外，见下）                                                                                                                                                |
| `.npmrc`                                                                      | 保留本地缓存路径，但该文件被 `.gitignore` 忽略，**不会进入提交**                                                                                                                                            |

被脱敏的 12 份历史报告：`P3.1`、`P3.2_preflight`、`P3.2_S1`、`P3.2_S1.1`、`P3.2_S2.0_Closure`、`P3.2_S2.0_impl`、`P3.2_S2.1_impl`、`方案B`、`离线版封存`、`阶段2`、`阶段2.1`、`项目接手`。

> 路径仅替换为占位，未改任何结论、数据、日期或复现步骤。

---

## 8. 敏感信息检查结果

| 检查项                                    | 结果                                                              |
| ----------------------------------------- | ----------------------------------------------------------------- |
| 令牌/私钥/`AKIA`/带凭据 remote            | ✅ 0 命中                                                         |
| 真实日程数据 / IndexedDB / 浏览器 profile | ✅ 无                                                             |
| JSON 备份 / 日志 / 测试库                 | ✅ 无                                                             |
| `node_modules` / 构建缓存 / 临时文件      | ✅ 未跟踪（`node_modules`、`.npmrc` 为仅有的 ignored 项）         |
| 文档绝对路径                              | ✅ 已脱敏（`.npmrc` 除外且不提交）                                |
| `password` 字面命中                       | 仅 antd `Input.Password` 文案与封存报告对“误报扫描”的描述，非凭据 |

---

## 9. 最终发布条件检查

| 条件                              | 状态                                                         |
| --------------------------------- | ------------------------------------------------------------ |
| 源码/配置/脚本完整                | ✅                                                           |
| `package.json` 脚本均指向现存文件 | ✅                                                           |
| 业务源码本阶段未改                | ✅（本阶段仅改文档）                                         |
| 数据库结构未改                    | ✅                                                           |
| 离线交付版未被重建                | ✅（哈希与验收构建一致）                                     |
| 交付版 3 个关键文件存在且未被忽略 | ✅                                                           |
| `git diff --check`                | ✅ 0 问题                                                    |
| 远端 main 与本地 HEAD 一致        | ✅ `c4febfe`                                                 |
| 无意外新增/遗漏文件               | ✅（27 / 32 / 24）                                           |
| 文档错误已修正                    | ✅ 2 处                                                      |
| 敏感信息/用户数据                 | ✅ 无                                                        |
| Git 写操作                        | ✅ 未执行（无 add/commit/push/tag/reset/clean/rebase/merge） |

**结论：GO，等待用户最终授权提交与打 Tag。**

---

## 10. 用户授权后建议执行顺序（不自动执行）

```powershell
cd <workspace>\Work_Lite_version2.0
git add -A
git status --short          # 复核 27 D / 32 M / 24 A
git commit -F -             # 粘贴第 3 节提交信息
git tag -a offline-v2.0.0 -m "Work Lite V2.0 离线版：页面分离 + 详情多行编辑"
git push origin main
git push origin offline-v2.0.0
```

> 以上命令仅作建议，本阶段未执行任何一条。
