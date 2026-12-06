# Work Lite V2.0 · 项目整理与 GitHub 发布准备报告

> 执行时间：2026-12-06（Asia/Shanghai）
> 范围：工作区文件整理、文档重建、构建复验、GitHub 发布准备。
> 结果：**整理完成**；V2.0 源码/交付版/文档已统一到 `Work_Lite_version2.0/`；未执行任何 Git 提交、推送或 tag 操作。

---

## 1. 整理前后的目录结构

### 整理前（工作区根目录）

```text
DefaultWorkplace/
├─ Work_Lite_version1.0/                 原始 V1.0（.git、node_modules、packaging、docs、release…）
├─ Work_Lite_Offline_Dev/                阶段 2.1 开发副本（源码 + node_modules + .verify + docs + packaging）
├─ Work_Lite_Offline/                    阶段 1 离线交付版（旧 UI）
├─ Work_Lite_Offline_Stage2_Preview/     阶段 2 预览版（旧 UI）
├─ Work_Lite_Offline_Stage2_1_Preview/   阶段 2.1 预览版（最新 UI）
├─ daily-schedule-lite/                  GitHub 仓库克隆（.git，HEAD=c4febfe，含阶段 1 内容）
├─ .probe-phase0/                        Phase 0 探针临时目录（浏览器 profile、截图、结果）
├─ Imgs/                                 与本项目无关的图片资料（2026-11-27）
└─ 7 个根目录报告（Phase0、方案B、阶段1、阶段2、阶段2.1、封存、项目接手 V1.0）
```

### 整理后

```text
DefaultWorkplace/
├─ Work_Lite_version1.0/     原始 V1.0（未改动）
├─ Work_Lite_version2.0/     当前 V2.0（源码 + 离线交付版 + 文档 + .git 历史）
└─ Imgs/                     与本项目无关，保留（见第 5 节）
```

`Work_Lite_version2.0/` 结构：

```text
Work_Lite_version2.0/
├─ .git/                     原 daily-schedule-lite 仓库历史与 remote
├─ .gitignore  .prettierignore  .prettierrc.json  .npmrc
├─ index.html
├─ package.json  package-lock.json
├─ tsconfig.json  tsconfig.node.json  eslint.config.js
├─ vite.config.ts  vite.config.offline.ts
├─ offline/                  classic-html.ts、pwa-register-stub.ts
├─ public/                   favicon.svg、icons/、tools/rescue-export.html
├─ scripts/                  build-offline、package-offline、verify-offline-dist、verify-stage2-1、generate-icons
├─ src/                      159 个源码/测试文件
├─ Work_Lite_Offline/        正式离线交付版（9 个文件）
├─ README.md
├─ 使用说明.md
└─ docs/
   ├─ 项目交接文档.md
   ├─ 技术架构说明.md
   ├─ 开发与构建指南.md
   ├─ 版本变更记录.md
   ├─ 测试与验收记录.md
   ├─ 项目整理与GitHub发布准备报告.md（本文件）
   ├─ architecture/          P3.1 数据层设计 + P3.2 预检/实施报告（历史，恢复自 V1.0）
   ├─ reports/               V2 各阶段报告 + P3.2 数据层实施报告（历史）
   └─ screenshots/           当前 V2 截图 3 张
```

---

## 2. 保留的文件和目录

| 项目                                      | 说明                                                |
| ----------------------------------------- | --------------------------------------------------- |
| `Work_Lite_version1.0/`                   | 原始项目，逐字节未动（36,752 个文件，整理前后一致） |
| `Work_Lite_version2.0/src/`               | 阶段 2.1 完整源码（159 个文件），与已验收版本一致   |
| `Work_Lite_version2.0/public/`            | 图标、favicon、只读救援页                           |
| `Work_Lite_version2.0/offline/`           | 离线构建插件与 PWA 桩                               |
| `Work_Lite_version2.0/scripts/`           | 离线构建、打包、静态校验、UI 验收、图标生成         |
| `Work_Lite_version2.0/Work_Lite_Offline/` | 当前正式离线交付版（9 个文件，1,707.4 KB）          |
| `Work_Lite_version2.0/docs/`              | 新建文档 + 历史报告 + 当前截图                      |
| `Work_Lite_version2.0/.git/`              | 原仓库历史（5 个提交）、remote、当前分支 main       |
| `Imgs/`                                   | 与本项目无关的图片资料，保留                        |

---

## 3. 移动的文件和目录

| 来源                                                                                                           | 去向                                      | 说明                                                          |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------- |
| `daily-schedule-lite/`（整个仓库）                                                                             | `Work_Lite_version2.0/`                   | 重命名保留 `.git`、remote、分支与历史；工作树替换为 V2.0 内容 |
| `Work_Lite_Offline_Dev/src`、`public`、`offline`、`scripts`、`node_modules`                                    | `Work_Lite_version2.0/` 对应目录          | 移动（非复制），无重复开发副本                                |
| `Work_Lite_Offline_Dev/` 根配置文件（package*.json、tsconfig*、vite*、eslint、prettier、index.html、使用说明） | `Work_Lite_version2.0/`                   | 移动后按 V2.0 整理需要精简                                    |
| `Work_Lite_Offline_Stage2_1_Preview/`                                                                          | `Work_Lite_version2.0/Work_Lite_Offline/` | 复制后按新源码重新构建覆盖，作为正式交付版                    |
| 根目录 7 份报告                                                                                                | `Work_Lite_version2.0/docs/reports/`      | Phase0、方案B、阶段1、阶段2、阶段2.1、封存、V1.0 接手报告     |
| `Work_Lite_Offline_Dev/.verify/stage2_1-*.png`                                                                 | `Work_Lite_version2.0/docs/screenshots/`  | 三张当前 UI 截图（收起/展开/窄屏）                            |
| `Work_Lite_version1.0/docs/architecture/P3.1…`、`P3.2…` 与 `docs/reports/P3.2_*.md`                            | `Work_Lite_version2.0/docs/` 原路径       | 只读复制；数据层设计仍适用，保留在仓库内                      |

> 说明：P3.1/P3.2 文档属于 V1.0 时期的数据层设计与实施记录，V2.0 未改数据层，因此保留为历史技术资产（`docs/architecture/`、`docs/reports/P3.2_*.md`），未做内容改写。

---

## 4. 删除的临时文件及原因

| 删除项                                 | 大小/规模                                                                               | 原因                                                                                 |
| -------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `Work_Lite_Offline_Dev/`（移动后剩余） | 剩余 .tmp、.verify、dist-offline、docs、packaging、旧 README                            | 重复开发副本；源码/脚本/依赖已迁入 V2.0，旧 docs 与 packaging 属 V1.0                |
| `Work_Lite_Offline/`（根目录）         | 9 个文件                                                                                | 阶段 1 旧 UI 交付版，已被阶段 2.1 交付版取代；内容保留在 Git 历史与 V1.0             |
| `Work_Lite_Offline_Stage2_Preview/`    | 9 个文件                                                                                | 阶段 2 预览版，与阶段 2.1 重复；报告与截图已归档                                     |
| `Work_Lite_Offline_Stage2_1_Preview/`  | 9 个文件                                                                                | 内容已复制进 V2.0 并以新源码重建，避免两份并行                                       |
| `.probe-phase0/`                       | 76 MB / 1,042 文件                                                                      | Phase 0 探针临时 profile、截图与结果；结论已在报告                                   |
| 根目录 7 份报告                        | 7 个文件                                                                                | 已移入 `docs/reports/`，不再散落根目录                                               |
| V2.0 内 V1.0 专用文件（工作树级）      | packaging 7 个、docs/HANDOFF、docs/isolation、docs 旧截图 7 张、根报告 2 份、7 个旧脚本 | 已被离线架构与 V2 文档取代；原始文件仍完整保留在 `Work_Lite_version1.0/` 与 Git 历史 |
| 构建/测试缓存                          | `.verify/`、`dist-offline/`、`.tmp/`、`.npm-cache/`                                     | 可重新生成；验收证据已汇总进报告与截图                                               |

**未删除**：`Work_Lite_version1.0/`、V2.0 源码/配置/锁文件/交付版/文档、Git 历史、`Imgs/`。

---

## 5. 保留但未删除的待确认文件

| 项                               | 原因                                                                 |
| -------------------------------- | -------------------------------------------------------------------- |
| `Imgs/`（约 550 MB，2026-11-27） | 与本项目无关的用户图片资料，无法确认用途；未移动、未删除，保持原样。 |

除此之外，工作区根目录只剩两个项目主目录与 `Imgs/`，没有其它临时文件。

---

## 6. 新建和替换的文档

| 文档                                         | 状态     | 说明                                                                                            |
| -------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------- |
| `README.md`                                  | **新建** | 项目定位、功能、页面结构、技术栈、运行方式、数据与备份、目录、状态、限制                        |
| `使用说明.md`                                | **重写** | 面向用户：启动、两页操作、Alt+Enter、数据隔离、备份恢复、升级、V1.0 迁移、FAQ；已同步进交付目录 |
| `docs/项目交接文档.md`                       | **新建** | 背景、V1/V2 关系、架构、模块职责、路由、数据层、边界、离线机制、构建、限制、后续注意事项        |
| `docs/技术架构说明.md`                       | **新建** | React/TS、HashRouter、页面组件、Zustand、Dexie、分层、离线构建、Vite 配置、PWA 处理、加载方式   |
| `docs/开发与构建指南.md`                     | **新建** | 环境、安装、开发、离线构建、产物、检查、浏览器验收、常见问题、开发/交付区别                     |
| `docs/版本变更记录.md`                       | **新建** | V1.0、Phase 0、阶段 1/2/2.1、本次整理；只记录有依据的变更                                       |
| `docs/测试与验收记录.md`                     | **新建** | 四阶段实测数字、环境、已知限制；不补写 PASS                                                     |
| `docs/项目整理与GitHub发布准备报告.md`       | **新建** | 本文件                                                                                          |
| `docs/reports/*`                             | 归档     | 7 份 V2 报告原文；修正了个别失效的临时路径引用（见第 10 节）                                    |
| `docs/architecture/*`、`docs/reports/P3.2_*` | 恢复     | 数据层设计/实施历史，只读复制，未改写                                                           |

旧 `docs/HANDOFF.md`、旧截图、`docs/isolation/` 与 `packaging/README.md` 未迁入 V2.0（保留在 V1.0）。

---

## 7. V1.0 完整性验证

| 检查                    | 结果                                               |
| ----------------------- | -------------------------------------------------- |
| 文件总数（整理前 → 后） | 36,752 → 36,752                                    |
| Git 工作区              | `git status --porcelain` 为空（干净）              |
| 写入检查                | 整理期间未对 V1.0 执行任何写操作                   |
| 文件是否混入 V2.0       | 无；V2.0 仅在 `docs/` 中以只读方式复制了数据层文档 |

---

## 8. V2.0 源码及构建验证

| 检查         | 结果                                                                                                 |
| ------------ | ---------------------------------------------------------------------------------------------------- |
| 源码完整性   | `src/` 159 个文件；阶段 2.1 的 `InlineEditableText`、`LongTermPage`、`InlineEditableText` 测试等均在 |
| 依赖与锁文件 | `package.json` + `package-lock.json` 完整；依赖版本未变                                              |
| 类型检查     | `tsc`（src + node 配置）0 error                                                                      |
| ESLint       | 0 error / 0 warning                                                                                  |
| Prettier     | `--check .` 全部通过（含新文档；历史报告/架构文档按约定忽略）                                        |
| 测试         | **45 个文件 / 468 例全部通过**                                                                       |
| 离线构建     | `build:offline` 成功；静态校验 **26/26 PASS**                                                        |
| 构建可复现   | 连续 3 次构建 `index.html` SHA-256 一致                                                              |
| 交付版       | 9 个文件、1,707.4 KB；`使用说明.md` 与根目录版本一致                                                 |
| 真实浏览器   | Chrome 158：26/26 PASS；Edge 158：26/26 PASS（`file://`，独立 profile，0 外部请求、0 控制台错误）    |

交付物校验和：

```text
index.html              6BE8C12ACB27DDAE06A7A9547DD9D5143F28E591C3A63512E4CB6443D4A2BBA5
assets/app-e6CdgMx-.js  D27118422F5C64408B9053D3BE937D7BD39281C0AB8180F84AABEE4E9904AB55
assets/style-DRyjknbP.css  848C1264A285E7E6060ACD51CD21DB51321CCF9538D9D7AABA89D26C2E10D7E7
```

整理过程中为修复构建/路径做的必要改动（不涉及业务逻辑）：

1. `scripts/package-offline.mjs` 默认输出目录改为仓库内 `Work_Lite_Offline/`（原为上一级），并加“输出不能是 dist-offline”保护。
2. `package.json` 脚本精简：移除已删除的 V1.0 专用脚本（build/package 便携版、verify-dist、offline-check、isolation 等），保留当前构建/校验/测试脚本。
3. `src/styles/global.css` 将 Tailwind 扫描范围显式限定为 `src` + `index.html`（`source(none)` + `@source`），避免扫描 `docs/`、交付产物导致产物不可复现。
4. `.gitignore`、`.prettierignore`、`eslint.config.js` 更新：忽略构建/测试缓存与 `Work_Lite_Offline/` 的 lint；保留交付目录可提交。
5. 统一 Prettier 格式（含 `index.html`、脚本、测试），未改变任何业务逻辑。

---

## 9. GitHub 发布准备检查结果

| 检查              | 结果                                                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 仓库根目录        | `Work_Lite_version2.0/`（`.git` 为原 `daily-schedule-lite` 克隆）                                                              |
| remote            | `https://github.com/BabyQ2020/daily-schedule-lite.git`（fetch/push 均指向目标仓库）                                            |
| 分支              | `main`，HEAD `c4febfe`（阶段 1 发布提交），本地未领先/落后于 origin 的已提交部分                                               |
| `.gitignore`      | 忽略 `node_modules/`、`dist/`、`dist-offline/`、`coverage/`、`.npm-cache/`、`.npmrc`、`.tmp/`、`.vite/`、`.verify/`、`*.local` |
| 交付版是否被忽略  | **否**（`git check-ignore Work_Lite_Offline/index.html` 返回 1）                                                               |
| node_modules/缓存 | 已忽略，不会进入提交                                                                                                           |
| 真实用户数据      | 无：无 `.verify`、无浏览器 profile、无备份 JSON、无 IndexedDB 文件                                                             |
| 敏感信息          | 未发现密钥/令牌；扫描命中的 `password` 字样来自 antd 依赖错误文案与封存报告中“误报扫描”的描述                                  |
| 发布内容          | 源码、配置、锁文件、脚本、文档、`Work_Lite_Offline/`（含 JS/CSS/图标/救援页/使用说明）均可纳入                                 |
| 当前 Git 变更     | 27 deleted / 25 modified / 22 untracked（未暂存、未提交）                                                                      |

建议的提交范围（待用户确认后执行）：

- 删除 27 项：`packaging/`、`docs/HANDOFF.md`、`docs/isolation/`、旧截图、根目录阶段报告、7 个 V1.0 专用脚本、旧交付版哈希资源（`app-dYLqv5tx.js`、`style-Bwef4o1l.css`）。
- 修改 25 项：`.gitignore`、`.prettierignore`、`eslint.config.js`、`index.html`、`package.json`、`README.md`、`使用说明.md`、配置、离线插件、阶段 1–2.1 涉及的页面/样式/服务文案、交付版 `index.html` 与 `使用说明.md`。
- 新增 22 项：`docs/` 新文档与历史报告、当前截图、`InlineEditableText.tsx`、`LongTermPage.tsx` 及其测试、`verify-stage2-1.mjs`、交付版新哈希资源。

> 未执行 `git add` / `commit` / `push` / `tag`，也未修改远端或仓库设置。

---

## 10. 尚未解决的问题

1. **未提交**：所有变更仍在工作区；是否提交、提交信息与 tag 名称待确认（建议 `v2.0.0`，但未创建）。
2. **远端仍是阶段 1 内容**：GitHub 上 `main` 仍为 `c4febfe`；本地工作区领先，但未推送。
3. **`Imgs/` 未处置**：与本项目无关，保留在根目录，需用户确认是否移走。
4. **应用版本号**：`package.json` 与备份元数据仍为 `1.0.0`；产品线称 V2.0，未改版本号以避免备份字段/快照语义变化，待确认是否要在下次发布时升级。
5. **真实中文输入法**：仍为单测模拟（`keyCode 229` + `isComposing`），建议人工复验一次。
6. **旧页面**：`#/today`、`#/projects`、`#/logs`、`#/reports` 仍保留但不在导航，是否清理属后续产品决策。
7. **历史报告中的原截图**：Phase 0 与阶段 2 的临时截图随目录清理，仅保留文字说明；阶段 2.1 截图已归档。
8. **性能**：单包约 1.68 MB，未做代码分割；大数据量导入/诊断未压测（沿用阶段 2.1 结论）。

---

## 附：本次改动未触及的边界

- 未修改 `Work_Lite_version1.0/`。
- 未修改业务逻辑、数据库结构/版本、备份格式、长期任务规则。
- 未新增功能或 UI 改造（除文档要求的路径/构建修复）。
- 未删除 Git 仓库或历史；未执行任何 Git 写操作。
