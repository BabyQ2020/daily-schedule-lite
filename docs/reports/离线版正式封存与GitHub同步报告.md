# Work Lite 离线版正式封存与 GitHub 同步报告

> 任务：把阶段 1 已验收的离线版成果整理为正式版本，提交并推送到 `BabyQ2020/daily-schedule-lite`。
> 结论：**完成**。commit `c4febfe`、tag `offline-v1.0.0` 已推送；远程与本地逐项核验一致；原始项目与离线交付版均未被改动。

---

## 1. 本次封存版本名称

| 项 | 值 |
| --- | --- |
| 版本标识 | **`offline-v1.0.0`**（annotated tag） |
| 提交说明 | `release: preserve Work Lite offline v1.0.0` |
| 应用版本号 | 保持 `1.0.0`（未为迎合 tag 修改 `package.json`） |
| 数据库版本 | 保持 `DB_VERSION=2`、`SCHEMA_VERSION=2`（未改动） |

命名依据：检查时远程**没有任何 tag**（`git ls-remote --tags` 为空），仓库版本约定为 `1.0.0`，因此 `offline-v1.0.0` 无冲突、语义明确。

---

## 2. 最终仓库目录结构

仓库为原有项目结构 + 新增离线版资产，**未做任何目录搬迁**：

```text
daily-schedule-lite/                     ← 目标仓库工作树（新克隆）
├─ README.md                             ← 新增「离线版」章节与 3 条命令
├─ package.json                          ← 新增 build:offline / verify:offline-dist / package:offline
├─ vite.config.offline.ts                ← 新：独立离线构建配置（base './'、IIFE、无 PWA）
├─ offline/
│  ├─ classic-html.ts                    ← 新：HTML 改写插件（去 module/crossorigin、绝对→相对）
│  └─ pwa-register-stub.ts               ← 新：virtual:pwa-register 桩
├─ scripts/
│  ├─ build-offline.mjs                  ← 新：产出 dist-offline/
│  ├─ package-offline.mjs                ← 新：产出 Work_Lite_Offline/
│  ├─ verify-offline-dist.mjs            ← 新：产物静态校验 26 项
│  ├─ verify-offline-app.mjs             ← 新：浏览器应用级验收（本次 12 轮 114 项）
│  └─ …（原有 build/verify/isolation 脚本不变）
├─ src/                                  ← 156 个文件，逐字节未改
├─ packaging/ public/ docs/              ← 原有内容不变（docs/isolation 基线已刷新，见 §3）
├─ Work_Lite_Offline/                    ← 新：正式离线交付（9 个文件）
│  ├─ index.html
│  ├─ assets/app-dYLqv5tx.js + style-Bwef4o1l.css
│  ├─ icons/（3 个 PNG）、favicon.svg
│  ├─ tools/rescue-export.html
│  └─ 使用说明.md
├─ 使用说明.md                            ← 新：交付说明源文件（package-offline 从这里复制）
├─ Phase0_file协议探针实验报告.md          ← 新：Phase 0 探针报告
└─ 阶段1_离线运行改造验收报告.md            ← 新：阶段 1 验收报告
```

用户入口：打开仓库 → `Work_Lite_Offline/` → 双击 `index.html`；重新构建见 `README.md` 的「离线版」章节。

---

## 3. 新增、修改、移动的文件

### 3.1 新增（19 个）

| 文件 | 说明 |
| --- | --- |
| `vite.config.offline.ts` | 离线构建配置 |
| `offline/classic-html.ts`、`offline/pwa-register-stub.ts` | HTML 改写插件、PWA 桩 |
| `scripts/build-offline.mjs`、`package-offline.mjs`、`verify-offline-dist.mjs`、`verify-offline-app.mjs` | 构建与两类校验脚本 |
| `Work_Lite_Offline/` 9 个文件 | 正式离线交付（含 1.68 MB 单包 JS） |
| `使用说明.md`（仓库根） | 交付说明源文件 |
| `Phase0_file协议探针实验报告.md` | Phase 0 报告 |
| `阶段1_离线运行改造验收报告.md` | 阶段 1 报告 |

### 3.2 修改（6 个）

| 文件 | 改动 |
| --- | --- |
| `README.md` | 新增「离线版」章节 + 离线命令；原有内容保留 |
| `package.json` | 新增 3 个脚本；原有脚本与依赖不变 |
| `eslint.config.js` | ignores 增加 `dist-offline/`、`.verify/` |
| `.gitignore` | 增加 `dist-offline/`、`.verify/` |
| `.prettierignore` | 增加 `dist-offline/` |
| `docs/isolation/source-hashes.json` | 按项目自带流程重建基线（179 个文件）：记录本次 4 个新脚本与 2 个配置文件的预期变更，移除克隆中不存在的 `.npmrc`/`packaging/app.ico` 两条 |

> 基线刷新说明：该项目每次有意改动源码后都用 `npm run isolation:baseline` 定点/整体重建，否则 `isolation:check` 会报 CHANGED。本次属于预期变更，重建后 `isolation:check` 通过（179 文件一致、身份检查 11 项全 ok、旧标识 0 处）。仅影响开发期完整性工具，不影响运行产物。

### 3.3 移动 / 重命名

**无。** 未搬迁任何原有文件，`src/`、`docs/`、`packaging/`、`public/` 结构保持不变。

---

## 4. 未上传文件及排除原因

| 排除对象 | 原因 |
| --- | --- |
| `node_modules/` | 依赖，体积大且可重建；原有 `.gitignore` 已排除 |
| `.tmp/` | 构建临时文件、Chromium profile、MinGit；原有忽略规则 |
| `dist-offline/` | 离线构建中间产物，可由 `npm run build:offline` 重建；已加入忽略 |
| `.verify/` | 本次验收的浏览器 profile、截图与结果 JSON（含测试数据库）；本地证据，不入库 |
| `dist/`、`release/` | 4180 便携版产物，原有忽略规则，本次未涉及 |
| `.npmrc` | 含本机绝对路径，原有忽略规则 |
| `packaging/app.ico` | 打包生成物，原有忽略规则 |
| 用户真实日程数据 / 备份 JSON / 浏览器 IndexedDB 文件 | 从未进入仓库目录；验收全部使用独立临时 profile 与虚构标题（`阶段1验收任务-*`） |
| `.env` / Token / 私钥 / SSH 密钥 | 仓库目录内不存在；提交前已做模式扫描（见 §9） |
| 本封存报告 | 记录 commit SHA，属会话交付文档，未放入仓库（如需可后续补一次文档提交） |

---

## 5. Git commit SHA

```
commit c4febfe5dd853214d6fe10b82af3c10b25ec9226
Author: BabyQ2020 <BabyQ2020@users.noreply.github.com>
Message: release: preserve Work Lite offline v1.0.0
变更：25 files changed, 2771 insertions(+), 5 deletions(-)
```

父提交：`f888309e231cad5ed108cceadf02fe5763656653`（原 `main` HEAD，快进合并，无历史改写）。

---

## 6. Git tag

| 项 | 值 |
| --- | --- |
| 名称 | `offline-v1.0.0` |
| 类型 | annotated tag |
| tag 对象 SHA | `9622fc36ddea2818da00ae61ef78ba9b4d7e1217` |
| 指向 | commit `c4febfe5dd853214d6fe10b82af3c10b25ec9226` |
| 说明 | `Work Lite 离线版 v1.0.0（file:// 直接打开，Chrome/Edge 114 项检查通过）` |

远程已核实：`refs/tags/offline-v1.0.0` → tag 对象，`^{}` 解引用 → 上述 commit。

---

## 7. 推送分支

- 分支：**`main`**（远程默认分支），推送类型：fast-forward `f888309..c4febfe`
- Tag：`offline-v1.0.0`（新 tag，未覆盖任何已有 tag）
- 未推送其他分支；未强推；未删除任何分支或 tag。

---

## 8. GitHub 仓库链接

- 仓库：https://github.com/BabyQ2020/daily-schedule-lite （public，默认分支 `main`）
- 本次提交：https://github.com/BabyQ2020/daily-schedule-lite/commit/c4febfe5dd853214d6fe10b82af3c10b25ec9226
- Tag：https://github.com/BabyQ2020/daily-schedule-lite/releases/tag/offline-v1.0.0
- 离线版入口：https://github.com/BabyQ2020/daily-schedule-lite/blob/main/Work_Lite_Offline/index.html
- 使用说明：https://github.com/BabyQ2020/daily-schedule-lite/blob/main/Work_Lite_Offline/%E4%BD%BF%E7%94%A8%E8%AF%B4%E6%98%8E.md

---

## 9. 远程同步验证结果

用与推送不同的手段（`git ls-remote` + GitHub API）回读：

| 检查 | 结果 |
| --- | --- |
| 远程 `refs/heads/main` | `c4febfe5dd853214d6fe10b82af3c10b25ec9226` = 本地 HEAD ✅ |
| 远程 tag 解引用 | `c4febfe5…` = commit ✅ |
| GitHub API `commits/main` | `c4febfe…`，message 一致 ✅ |
| 远程目录 `Work_Lite_Offline/` | assets/images/tools 目录 + `index.html`(695 B) + `使用说明.md`(5,480 B) ✅ |
| `index.html` 字节比对 | 远程 base64 解码 SHA-256 = 本地 `954C8705…39359CE0` ✅ |
| `app-dYLqv5tx.js` 字节比对 | git blob 内容解码 SHA-256 = 本地 `39DE8257…01EB3D85`；1,680,621 B；blob SHA `8ee1907c…` ✅ |
| 报告与脚本可见性 | `Phase0…报告`(21,962 B)、`阶段1…报告`(12,337 B)、`build-offline.mjs`、`verify-offline-app.mjs`、`vite.config.offline.ts`、`offline/classic-html.ts` 全部 200 ✅ |
| 远程树健康检查 | 280 个条目；无 `node_modules`/`.tmp`/`release`/`dist`/`dist-offline`/`.verify`/`.env`/备份 JSON ✅ |

**安全扫描**（提交前，对 25 个 staged 文件）：
- 凭据模式（`ghp_`/`gho_`/`github_pat_`/`PRIVATE KEY`/`AKIA…`/`api_key=`）：0 命中；
- 唯一疑似命中是构建产物里的 `fr.Password=TY`（antd `Input.Password` 组件赋值，大小写导致的误报），**不是凭据**；
- 无 `.env`、无用户数据、无备份文件。

---

## 10. 原始项目保护验证结果

| 检查 | 结果 |
| --- | --- |
| `Work_Lite_version1.0` 工作树 | `git status --porcelain` 为空 ✅ |
| 本次任务期间被修改的文件数 | **0**（mtime > 11:58 的文件计数为 0）✅ |
| HEAD | 仍为 `f888309`（未提交、未改写）✅ |
| 远程地址 | 仍为 `git@github.com:BabyQ2020/daily-schedule-lite.git` ✅ |

说明：由于原始项目目录必须保持不变，本次**没有**在该目录提交，而是**克隆目标仓库**到 `<workspace>\daily-schedule-lite` 作为发布工作树（保留原有 4 条提交历史），在其中完成整理与提交。这不是新建仓库，也未覆盖任何内容。

离线交付版同样未被破坏：`Work_Lite_Offline/` 仍为 9 个文件、`index.html` SHA-256 与封存前一致。

---

## 11. 最终工作区状态

| 位置 | 状态 |
| --- | --- |
| `daily-schedule-lite`（发布工作树） | `## main...origin/main`（无 ahead/behind），工作区干净 |
| 本地 HEAD / `origin/main` | 均为 `c4febfe5dd853214d6fe10b82af3c10b25ec9226` |
| `Work_Lite_version1.0` | 未修改，git 干净 |
| `Work_Lite_Offline_Dev` | 未参与提交，保持阶段 1 状态 |
| `Work_Lite_Offline` | 未修改，9 个文件 |
| 本地 tag | `offline-v1.0.0`（与远程一致） |

---

## 12. 明确未执行的操作

- 未强推、未 `--force-with-lease`；
- 未删除/移动任何远程分支或 tag；
- 未修改仓库可见性（仍为 public）、未改协作者与分支保护；
- 未重写历史（快进提交）；
- 未重新构建、未重新跑浏览器验收（复用阶段 1 结果）；
- 未修改任何业务源码、数据库结构、UI 或应用版本号；
- 未上传封存报告本身（如需要可再提交一次文档）。

---

## 13. 过程说明（两处需要记录的技术处理）

1. **CRLF 规范化**：克隆时 Git 默认 `core.autocrlf=true`，把 210 个跟踪文件转成 CRLF，导致项目自带的源码哈希基线全部不匹配。已在仓库内设 `core.autocrlf=false` 并强制按 blob 重写工作树，使 175 个基线文件恢复逐字节一致，然后才叠加本次改动。仓库因此与原始项目保持同一换行风格（LF）。
2. **隔离基线刷新**：见 §3.2 说明。刷新后 `node scripts/check-isolation.mjs` 通过（179 文件一致）。

---

## 14. 结论

- 版本封存：**完成**（commit `c4febfe`，tag `offline-v1.0.0`）
- GitHub 同步：**完成**（main 快进推送 + tag 推送，远程与本地 SHA 一致，文件字节级一致）
- 原始项目：**未修改**（0 文件变更，git 干净）
- 离线交付版：**完整**（9 文件，哈希未变）
- 敏感信息：**未上传**（扫描 0 真实命中）

**无未完成项。**
