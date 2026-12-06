# 项目接手报告 · 日程轻量版（Daily Schedule Lite）V1.0

> 报告对象：`<workspace>\Work_Lite_version1.0`
> 报告性质：只读分析。**未修改、未删除、未移动项目内任何文件；未安装依赖；未执行构建/打包/测试/迁移/清库；未启动服务或浏览器。**
> 结论依据：实际读取源码、配置、构建产物清单、Git 元数据与全部项目文档（18 个 Markdown）。
> 标注约定：**【已核实】**= 本次直接读代码/文件确认；**【文档声明】**= 文档声称、本次未复跑；**【推断】**= 由时间戳/残留代码推断，无文档直接证据；**【待确认】**= 现有资料无法确定。

---

## 0. 结论摘要

1. **它是什么**：单用户、本地优先、离线可用的网页端日程工具（纯前端 SPA + IndexedDB，无后端、无账号、无遥测），左侧按天排普通任务，右侧维护"长期任务"（重复规则）。可打包成 Windows 便携版，双击即用。【已核实】
2. **完成度**：数据层（11 表、迁移、事务、守卫、备份 v2、回收站、诊断、救援工具）与交付形态（PWA、便携包、使用说明）相当完整；双栏主界面可用。按文档口径 `npm run check` 通过、44 个测试文件 / 462 例。【文档声明】
3. **最重要的落差**：**界面阶段（双栏 UI、长期任务面板、回收站/数据抽屉）没有任何设计或实施报告**，只有 README/HANDOFF 和 4 个被 squash 的提交。界面阶段实际改动了数据层契约——`replaceLongTaskRuleVersion` 就地覆盖规则版本（`src/repositories/long-tasks.ts:900-952`），违反设计冻结的"规则版本只追加、不可变"（`docs/architecture/P3.1_data_layer_v2_final_design.md` §8.2/§4.10；`src/domain/long-task.ts:56` 注释）。这属于**已实现但未记录/未裁决**的架构偏移。
4. **可直接复现的缺陷**（非文档问题）：清空数据不清长期任务（`src/services/diagnostics.ts:144-170`）；删除标签不清 `longTasks.tags` 会让"导出→再导入"被拒（`src/repositories/tags.ts` vs `src/services/backup.ts` 引用校验）；`moveLongTaskOrder` 把 `updatedAt` 推进到被挤走的记录（`src/repositories/long-tasks.ts:987-995`）。
5. **工程资产已部分失真**：`scripts/offline-check.mjs:232,241` 仍在断言"综合仪表盘/全部任务"，与当前路由（首页=`SchedulePage`，`/tasks` 重定向）不符，该验收脚本预期必失败；`docs/screenshots/dashboard.png`、`tasks.png`、`schedule-rows.png` 与当前界面不一致（已当图核实）。
6. **成熟度判断**：可以"交付自用"的 V1.0，不是可长期无痛演进的产品工程。数据核心强、界面与文档/脚本治理弱。建议顺序：**先建立可信基线（跑通并修好校验资产）→ 再裁决规则版本不可变这一架构分歧 → 再修数据一致性缺陷 → 最后谈功能扩展。**

---

## 1. 项目基本信息

| 项目 | 内容 | 依据 |
| --- | --- | --- |
| 产品名 | 日程轻量版 / Daily Schedule Lite | `README.md:1` |
| 包名 / 版本 | `daily-schedule-lite` / `1.0.0` | `package.json:2-4` |
| 工程路径 | `<workspace>\Work_Lite_version1.0` | — |
| 形态 | 纯前端 SPA；无后端服务（便携版仅内置只读静态文件服务） | `README.md:9-21`、`packaging/README.md` |
| 数据存储 | 浏览器 IndexedDB（Dexie 4），库名 `daily-schedule-lite` | `src/db/db.ts:17` |
| 数据库版本 | `DB_VERSION = 2`、`SCHEMA_VERSION = 2`，11 张表 | `src/db/db.ts:20-23,98-105` |
| 访问地址 | 开发 `127.0.0.1:5180`；预览/便携版 `127.0.0.1:4180`（固定端口） | `vite.config.ts:59-71`、`docs/HANDOFF.md:18` |
| 交付物 | `release/日程轻量版便携版.zip`（638,487 B / 0.609 MB，51 个条目）+ 同名目录（1.75 MB） | 实测 |
| 源码规模 | `src` 156 文件：89 `.ts` + 66 `.tsx` + 1 `.css`；44 个测试文件 | 实测统计 |
| 文档规模 | 18 个 `.md`（设计 4 + 实施/验收报告 11 + README + HANDOFF）、7 张截图、1 个隔离基线 | 实测统计 |
| 版本控制 | Git，分支 `main`，HEAD `f888309`（2026-11-21 10:58），远端 `github.com:BabyQ2020/daily-schedule-lite`，工作树干净；**仅 4 个提交**（历史被压缩） | 本次 `git log`/`git status`（只读） |
| 声明状态 | "V1.0 可交付（2026-11-21）" | `README.md:5` |
| 环境线索 | Node v26.13.0 / npm 11.20.0 / Windows 10 22H2（`node_modules` 已安装 240 MB） | `.npm-cache/_logs/*`、`node_modules` 存在性 |

---

## 2. 项目目录结构与文件盘点

### 2.1 文件统计

| 范围 | 文件数 | 说明 |
| --- | --- | --- |
| 全部（含依赖与产物） | 36,752 | `node_modules` 33,988、`.tmp` 2,131、`.git` 310 |
| 项目自身（排除上述三项） | **312** | 含 `dist` 46、`release` 54 |

类型分布（项目自身 312）：`.js` 77（全部在 `dist`/`release`，为构建产物）、`.ts` 90、`.tsx` 66、`.md` 18、`.png` 16（图标 + 截图）、`.mjs` 10、`.json` 7、`.html` 6、`.css` 3、`.cs` 3、`.exe` 3、`.zip` 1。

### 2.2 目录树（要点）

```text
Work_Lite_version1.0/
├─ README.md                  产品说明 + 技术栈 + 数据模型 + 已知限制（167 行）
├─ package.json               脚本、依赖、版本
├─ vite.config.ts             dev/preview 端口、PWA、拆包、vitest 配置
├─ eslint.config.js           分层依赖铁律（机器强制）
├─ tsconfig*.json / .prettierrc.json / .prettierignore / .npmrc / .gitignore
├─ index.html
├─ src/                       156 文件
│  ├─ app/                    路由(Hash)、导航标题、PWA 注册与状态
│  ├─ components/             外壳、状态面板、ErrorBoundary、TagSelect、StagePlaceholder(死代码)
│  ├─ db/                     db.ts（11 表 + v1→v2 升级）、migrations.ts（空迁移表）、3 个库测试
│  ├─ domain/                 types.ts、long-task.ts、guards.ts、labels.ts（纯类型/纯函数）
│  ├─ features/               schedule / long-tasks / tasks / logs / reports / projects /
│  │                          today / dashboard / system / shell
│  ├─ lib/                    period.ts、iso-date.ts、id.ts、checksum.ts、clock.ts…
│  ├─ pages/                  9 个页面模块（其中 DashboardPage、TasksPage 未注册路由）
│  ├─ repositories/           数据访问层（唯一可直接 import db 的层）+ 10 个测试
│  ├─ services/               业务层：long-tasks(引擎/守卫/服务/诊断)、stats、backup、
│  │                          exporters、reports、tasks、today、settings、tagging…
│  ├─ styles/global.css       双栏布局、周条、表格行、月历、抽屉、响应式（约 1422 行）
│  └─ test/                   setup(fake-indexeddb)、db、app、perf、rescue-export 测试
├─ scripts/                   build / verify-dist / offline-check / verify-rescue /
│                             screenshot / generate-icons / check-isolation
├─ packaging/                 便携版：build-portable.mjs、server.mjs、
│                             server/StaticServer.cs、launcher/Launcher.cs、stopper/Stopper.cs
├─ public/                    favicon、3 个图标、tools/rescue-export.html（只读救援页）
├─ docs/
│  ├─ HANDOFF.md              交接手册（332 行，接手第一入口）
│  ├─ architecture/           P3.1 数据层 v2 冻结设计(1300 行)、P3.2 预检(410)、
│  │                          S1 实施(244)、S1.1 收尾(304)
│  ├─ reports/                S2.0(+Closure Fix)、S2.1、S2.2、S3、S4、S5、S6、S7、
│  │                          S8、S8.1 共 11 篇实施/验收报告
│  ├─ screenshots/            7 张界面基线（部分已失真，见 C-2）
│  └─ isolation/source-hashes.json   177 条源码哈希基线
├─ dist/                      构建产物 46 文件（与 release/runtime/web 逐字节一致）
├─ release/                   便携版目录 + zip（含残留 state/，zip 内不含 state）
├─ .tmp/                      169.79 MB 临时物：构建临时目录、6 个试打包、浏览器 profile、MinGit
└─ .npm-cache/                仅 _logs（11 条 npm debug 日志），无包缓存
```

### 2.3 资料完备性判断（Phase 1 的关键结论）

| 应有资料 | 是否存在 | 说明 |
| --- | --- | --- |
| README / 项目说明 | ✅ | `README.md`、`docs/HANDOFF.md`、`packaging/README.md`、`release/…/使用说明.txt` |
| 需求文档 / PRD | ❌ | 无独立需求文档；目标用户、场景、优先级只能从 README 与界面反推 |
| 产品 / 交互设计文档 | ❌ | 无页面结构图、交互规格；只有 7 张截图（部分失真） |
| 技术架构文档 | ✅（部分） | `P3.1` 设计 + `HANDOFF` §5；但**只覆盖数据层**，不含 UI 架构 |
| 数据库设计文档 | ✅ | `P3.1` §4/§5 + S1 报告（逐表逐索引） |
| 开发计划 | ⚠️ | 只有 `P3.1` §18 的 S1–S8 数据层计划；界面阶段无计划文档 |
| 阶段报告 | ⚠️ | 数据层 11 篇齐全；**界面阶段 0 篇** |
| 测试文档 | ❌ | 无测试计划/用例文档；测试即代码（44 文件） |
| 历史版本 / 变更记录 | ⚠️ | 无 CHANGELOG；Git 仅 4 个 squash 提交 |
| 源代码 / 配置 | ✅ | 完整，可构建 |
| 影响理解的重要"非显眼"文件 | ✅ | `docs/isolation/source-hashes.json`（基线，含 177 条）、`public/tools/rescue-export.html`（救援页）、`release/…/state/*.log`（真实试跑痕迹）、`.tmp/long-tasks.mojibake.ts`（编码事故残骸） |

---

## 3. 产品定位与核心功能

### 3.1 解决什么问题

把"今天/这周要做的事"和"会重复出现的事"放在同一屏：左边按天写普通任务（一行一件事，行内直接改标题/优先级/状态/截止日），右边维护重复规则（每天 / 每周几 / 每月几号），规则自动展开成"未来 5 次"预览。数据全在本机，断网可用，不注册不联网。【已核实：`README.md:3`、`src/pages/SchedulePage.tsx`、`src/features/long-tasks/LongTasksPanel.tsx`】

### 3.2 目标用户与场景

- 单用户、单机、单浏览器；偏"个人工作台账"而非团队协作。【已核实：`README.md:3`、`docs/HANDOFF.md:13`】
- 从截图与测试数据看，实际使用者是工程/研发个人（任务示例为"EA电路设计""代码Review""testbench 代码审查"）。【已核实：`docs/screenshots/schedule-rows.png`、`schedule-month-order.png`】
- 典型场景：每天排事 → 勾状态 → 到期/逾期提醒（颜色）→ 每周翻看 → 周期性事项（站立会、周复盘、月度报告）用规则维护 → 定期导出备份/换机迁移。

### 3.3 已实现的核心功能（按代码）

| 功能 | 状态 | 依据 |
| --- | --- | --- |
| 普通任务 CRUD（含行内失焦即存、点选即存、改日期、移入回收站） | ✅ | `src/features/schedule/ScheduleBoard.tsx:87-280` |
| 按天分组 + 连续日程（初始 -30/+60 天，滚到边缘每次 ±30 天，最多渲染 370 天） | ✅ | `ScheduleBoard.tsx:40-43,53-62,472-530` |
| 周导航（‹ ›、回到本周、展开月历、跳转日期）+ 周条计数 | ✅ | `ScheduleBoard.tsx:538-664` |
| 逾期 / 当日到期 双层提醒（行、日期头、周条、月历格子） | ✅ | `ScheduleBoard.tsx:75-81`、`global.css` 相关类 |
| 长期任务：创建（每天/每周/每月 + 结束条件）、编辑信息、调整规则、暂停/恢复/结束/重新启用、上下排序、归档、删除 | ✅ | `LongTasksPanel.tsx:509-681` |
| 长期任务"未来 5 次"预览 + 单次跳过/单次改标题 | ✅ | `LongTasksPanel.tsx:95-119,762-795` |
| 回收站（普通任务 / 长期任务两个页签，恢复 / 彻底删除） | ✅ | `src/features/shell/RecycleBinDrawer.tsx` |
| 数据抽屉：完整备份导出、导入前只读校验 + 摘要 + 二次确认、存储占用、最近备份 | ✅ | `src/features/shell/DataDrawer.tsx` |
| 设置页：备份提醒、备份/恢复、导出 CSV、偏好（周起始日/外观）、标签管理、报告模板、长期任务诊断、存储与清空 | ✅ | `src/pages/SettingsPage.tsx:12-31` |
| 工作日志 / 项目 / 报告 / 每日工作台（旧页面，仍可手输地址访问） | ⚠️ 存在但导航不可达 | `src/app/router.tsx:59-90`、`src/app/nav.tsx:24-34` |
| PWA 离线 + 新版本提示（不静默刷新） | ✅ | `src/app/pwa.ts`、`src/components/PwaPrompt.tsx` |
| Windows 便携版（内置 .NET 静态服务，双击启动/停止） | ✅ | `packaging/`、`release/` |

### 3.4 功能之间的关系（重要）

- **两条主线**：普通任务（单日、左栏、勾选完成）与长期任务（规则、右栏、按"本次"修改）。二者**不互相进入对方视图**：长期任务不出现在左栏日程，普通日程也不进入右栏规则。
- **交叉点极少**：长期任务不进入今日看板、不进入统计/报告、不进入 CSV 导出；只有"备份/回收站/诊断"同时覆盖两者。【已核实：`src/services/stats/*` 仅查询 `tasks`/`workLogs`；`src/services/exporters.ts:86-121` 只读 `tasks`】
- 这一点决定了接手的第一个产品问题：**长期任务目前是"提醒用的第二套清单"，还是应当成为"真正的日程来源"？** 现有代码没有把两者合并的设计痕迹，属【待确认】。

---

## 4. 页面与交互结构

### 4.1 路由表（实际注册）

Hash 路由（`src/App.tsx:7-15`），因此地址形如 `#/xxx`，静态服务无需 SPA 回退。

| 路由 | 页面 | 导航入口 | 依据 |
| --- | --- | --- | --- |
| `#/` | `SchedulePage`（日程，首页） | 品牌名点击回首页 | `src/app/router.tsx:42-49` |
| `#/tasks` | **重定向到 `/`** | 无 | `router.tsx:50` |
| `#/settings` | `SettingsPage` | 仅"数据抽屉 → 打开系统设置" | `router.tsx:51-58`、`DataDrawer.tsx:148` |
| `#/today` | `TodayPage`（旧，标"每日工作台（旧）"） | 无，只能手输 | `router.tsx:59-66`、`nav.tsx:28-34` |
| `#/projects` | `ProjectsPage`（旧） | 无 | 同上 |
| `#/logs` | `LogsPage`（旧） | 无 | 同上 |
| `#/reports` | `ReportsPage`（旧） | 无 | 同上 |
| `#/*` | `NotFoundPage` | — | `router.tsx:91-98` |

**未注册路由但仍存在的页面**：`src/pages/DashboardPage.tsx`（综合仪表盘，7 个测试）、`src/pages/TasksPage.tsx`（全部任务，3 个测试）。二者只被自己的测试引用，`dist` 中也没有对应 chunk → 属功能已在、入口已下线。【已核实】

### 4.2 页面职责与跳转关系

- 顶栏（全局外壳）：品牌、面包屑（非首页）、"数据仅存本地"标签、"数据"、"回收站"、"新建任务"；页脚为隐私声明。【`src/components/layout/AppLayout.tsx:40-87`】
- 页面间**几乎不互相跳转**：可达跳转只有 品牌→`/`、数据抽屉→`#/settings`、404→`/`、项目详情→`/tasks`（被重定向回首页）。旧四页之间没有任何可达链接；唯一的"入口页"（仪表盘）本身已不可达。【已核实】
- 因此当前产品实际上是**单页应用 + 一个隐藏设置页**，其余页面是历史资产。

### 4.3 主界面结构（`#/`）

```text
顶栏：[日 日程轻量版] [面包屑] [数据仅存本地] [数据] [回收站] [+ 新建任务]
┌───────────────────────────── 左栏 ~70% ─────────────────────────────┬────── 右栏 ~30% ──────┐
│ 周导航：‹ 2026-11-16 ~ 11-22 本周 › | 回到本周 | 展开月历 | 跳日期   │ 长期任务      [新建]  │
│ 周条：7 个日期格（星期 / 日 / 任务数，逾期变红）                      │ 规则卡：标题+状态     │
│ 月历（可展开，42 格，计数 + 逾期/今日到期着色）                       │ ↑ ↓ ⋯                │
│ 表头：标题 | 详情 | 优先级 | 状态 | 截止时间 | 备注 | 操作            │ 规则一句话            │
│ 11-20 周五 [今天] [逾期 N] …… 3 项                                   │ 详情 / 备注           │
│   行：行内编辑，标题/详情/备注失焦即存，优先级/状态点选即存           │ 未来 5 次：chip 可点  │
│   ＋ 添加一件事，回车保存                                             │ 「两者有什么区别？」  │
│ 11-21 周六 …（连续滚动，滚到边缘自动接续）                            │                       │
└──────────────────────────────────────────────────────────────────────┴───────────────────────┘
页脚：离线可用 · 数据保存在本机 IndexedDB · 无遥测、无外传
```

交互要点（均已在源码定位）：

| 交互 | 行为 | 依据 |
| --- | --- | --- |
| 翻周 | `‹`/`›` 把选中日 ±7 天并滚到顶部 | `ScheduleBoard.tsx:438-446,539-560` |
| 跳日期 / 展开月历 | 先确保区间包含目标日，再滚到顶部；月历改变吸顶高度后重新对齐 | `ScheduleBoard.tsx:428-458,564-586,617-664` |
| 连续滚动 | 距顶/底 <120px 时补 30 天；向上补时按 `scrollHeight` 差值修正 `scrollTop` | `ScheduleBoard.tsx:472-530` |
| 行内保存 | 标题/详情/备注失焦保存（标题空则回滚）；优先级、状态点选即存；截止日选中即存 | `ScheduleBoard.tsx:106-115,143-151,178,195,213,225-227` |
| 改到其他日期 | 行尾 `⋯ → 改到其他日期`，弹日期选择 | `ScheduleBoard.tsx:233-277` |
| 单条删除 | 二次确认后软删除进回收站 | `ScheduleBoard.tsx:117-125` |
| 长期任务卡 | `↑/↓` 调整顺序（越界静默无反应）；`⋯` 菜单按状态禁用项 | `LongTasksPanel.tsx:556-646` |
| 单次例外 | 点"未来 5 次"任一 chip → 改这一次标题 或 勾"跳过这一次（仍然计入总次数）" | `LongTasksPanel.tsx:717-721,762-795,871-898` |
| 响应式 | `≤1024px` 右栏 `display:none`，改由顶部"长期任务"按钮打开抽屉（宽 `min(92vw,420px)`） | `global.css:1080-1101`、`SchedulePage.tsx:32-34,52-63` |

### 4.4 UI/UX 设计特点（客观描述）

- 信息密度高、以表格行承载编辑：无"编辑弹窗"环节，多数修改在行内完成（低摩擦，但无撤销）。
- 颜色承担状态语义：优先级 L1 红 / L2 橙 / L3 蓝；状态四色；逾期红条 + 浅红底；当日到期橙条 + 浅黄底；已完成灰化加删除线。【`ScheduleBoard.tsx:19-32,128-134`、`global.css`】
- 中文界面、桌面优先、窄屏降级为抽屉；空白天分组自动压缩高度。
- 明确的"本地优先"叙事：顶栏常驻"数据仅存本地"、页脚隐私声明、备份提醒条。
- 视觉基线（截图）显示界面为浅色 + 蓝色主色（`#2563eb`），无深色主题实现（设置里"外观"只有 跟随系统 / 浅色）。

> ⚠️ 截图基线已失真：`docs/screenshots/schedule-rows.png` 显示 7 列（含"标签"），当前代码为 6 列 + 操作列（`ScheduleBoard.tsx:666-674`）；`dashboard.png` / `tasks.png` 现在截到的都是日程页（h1 = "日程"）。见 C-2。

---

## 5. 技术栈与系统架构

### 5.1 技术栈（实际安装版本）

| 层 | 选型 | 说明 |
| --- | --- | --- |
| 框架 | React 18.3.1 + TypeScript 5.9（`package.json` 声明 ^5.7） | 纯前端 SPA |
| 构建 | Vite 6.4.6 | dev 5180 / preview 4180，均 `strictPort` |
| 路由 | react-router-dom 6（**HashRouter**） | 静态服务无需回退；刷新不 404 |
| UI | antd 5.29.3 + 自写 CSS（约 1422 行）+ Tailwind v4 主题引入 | 中文、桌面优先 |
| 状态 | Zustand 5（4 个 store，**均未持久化**） | 只放查询条件与瞬时 UI 状态 |
| 数据 | Dexie 4.4.7（IndexedDB）+ dexie-react-hooks | 主数据唯一存储，`useLiveQuery` 驱动刷新 |
| 离线 | vite-plugin-pwa 2 + Workbox（generateSW） | `registerType: 'prompt'`，预缓存 44 条 |
| 日期 | dayjs + 自研 `period.ts` / `iso-date.ts` | 日期串 `YYYY-MM-DD`，UTC 口径计算，避免时区漂移 |
| 校验 | zod 3（仅备份信封） | 导入结构校验 |
| 测试 | Vitest 3 + Testing Library + fake-indexeddb | 44 文件 / 462 例（声明） |
| 打包 | Node 脚本 + .NET Framework `csc.exe` 编译 C# 静态服务/启动器 | 目标机只需 .NET Framework 4.x |

### 5.2 分层架构（机器强制）

```text
pages / features / components        ← 只能 import services（ESLint 禁止 @/db、@/repositories）
        │
services（业务编排、默认值、时钟注入）
        │
repositories（事务、守卫、乐观锁、唯一索引兜底）
        │
db（Dexie，11 表）
```

- ESLint 规则：`eslint.config.js:46-79`（`no-restricted-imports` + `no-restricted-syntax`），测试文件豁免（`:80-93`）。
- 纯函数域层：`src/domain/*` 无 IO；展开引擎 `services/long-tasks/schedule.ts` 与守卫 `guards.ts` 也是纯函数。
- 现状：pages/features 对 `@/db`、`@/repositories` 的 import 数 = 0（S7 报告结论 + 本次 ESLint 配置核对）。**但 `services/long-tasks/service.ts:50-51` 直接 re-export 了仓储查询函数**，属"形式合规、语义偏薄"的边界（S7 报告 D2 已自述）。

### 5.3 运行时与部署形态

- 开发：`npm run dev`（5180）；数据与正式环境隔离（不同端口=不同源=不同 IndexedDB）。
- 预览：`npm run preview`（4180），与便携版服务同端口（互斥）。
- 便携版（方案 A，默认）：`日程轻量版.exe`（启动器，C# WinForms）→ 启动 `ScheduleServer.exe`（`TcpListener` 只监听 `127.0.0.1:4180`，手写 HTTP，GET/HEAD，`/__health`，403 越界拦截，405 非 GET/HEAD）→ 打开默认浏览器。`停止服务.exe` 按 `state/server.json` 的 pid 结束进程。
- 方案 B（兜底）：`--server node`，内置 `node.exe` + `server.mjs`，约 97 MB；**当前 `release/` 里的包是方案 A**（zip 内无 `node.exe`/`start.cmd`）。
- 状态与日志：程序目录 `state/`，不可写时退到 `%LOCALAPPDATA%\DailyScheduleLite`，再退 `%TEMP%`。

---

## 6. 数据模型与存储机制

### 6.1 11 张表（v2）

声明源码：`src/db/db.ts:44-105`（`V1_STORES` / `V2_STORES`）。

| 表 | 主键 | 索引（含唯一） | 说明 |
| --- | --- | --- | --- |
| `tasks` | `id` | `projectId, status, priority, planDate, dueDate, completedAt, createdAt, updatedAt, parentId, *tags, [status+dueDate], [status+planDate], [projectId+status], [projectId+completedAt], deletedAt` | 普通任务；v2 新增 `deletedAt` 软删除 |
| `projects` | `id` | `status, startDate, endDate, updatedAt, *tags` | 里程碑/风险内嵌，无独立表；V1 界面已无入口 |
| `dailyPlans` | `date` | `updatedAt` | 一天一条；`taskIds[]` + `extras[]` + `note` |
| `workLogs` | `id` | `date, projectId, taskId, createdAt, updatedAt, *tags, [projectId+date]` | 含 `searchText` 检索字段与标题/项目快照 |
| `reports` | `id` | `kind, periodStart, periodEnd, generatedAt, isSnapshot, [kind+periodStart], [kind+periodStart+version]` | `version` **无唯一索引**，靠事务内 max+1 |
| `tags` | `id` | `name, kind, [name+kind]` | **无唯一约束**，重名靠应用层查重 |
| `settings` | `key` | — | 单条 `app-settings`（weekStart/theme/backupReminderDays/reportTemplates） |
| `meta` | `key` | — | `lastBackupAt` / `lastImportedAt` / `lastOpenedAt` / `installedAt` |
| `longTasks` | `id` | `startDate, updatedAt, priority, deletedAt, *tags` | 聚合根；`events[]` 生命周期内嵌；`sortOrder?` 手动排序 |
| `longTaskRuleVersions` | `id` | `taskId, effectiveFrom, &[taskId+effectiveFrom], &[taskId+versionNo]` | 两个唯一索引同时生效 |
| `longTaskExceptions` | `id` | `taskId, occurrenceDate, [taskId+occurrenceDate], &[taskId+occurrenceDate+revision]` | 只追加修订链 |

### 6.2 迁移机制

- `version(1).stores(V1_STORES)` 保留 → `version(2).stores(V2_STORES).upgrade()`，升级事务内**逐行回填** `tasks.deletedAt = null`（仅 `undefined` 时写），已有值保留。【`src/db/db.ts:120-137`】
- 失败 → 整个 `versionchange` 事务回滚，库停留 v1，可重试。测试覆盖：空表/单条/批量 400 行/失败回滚/表结构逐项比对（`src/db/schema-v2.test.ts` 10 例、`src/db/upgrade-drill.test.ts` 4 例）。
- `src/db/migrations.ts` 的 `MIGRATIONS = {}` / `migrateData` **未被备份导入使用**（备份 v1→v2 由 `normalizeBackupData` 完成），只在 `migrations.test.ts` 中被使用/断言。

### 6.3 备份与恢复

- 信封：`format='daily-schedule-lite/backup'`、`formatVersion=1`、`schemaVersion=2`、`appVersion='1.0.0'`、`exportedAt`、`counts`（11 键）、`checksum`、`data`（11 数组）。文件名 `daily-schedule-lite-backup-YYYYMMDD-HHmm.json`（本地时间）。
- checksum：对 `data` 做**键排序稳定序列化**后取 FNV-1a 双种子拼接（16 位十六进制）。导出时 `payload` 会临时注入 `meta.lastBackupAt=exportedAt`（不落库）；落库由 UI 另行 `markBackupCompleted`。
- 导入校验顺序（`src/services/backup.ts:659-766`）：非空 → JSON → 顶层对象 → `format` → `formatVersion` → `schemaVersion`（≤2，仅 1/2） → zod → v2 缺数组 → **checksum（对原始 data）** → 归一化 → `counts` 比对 → 引用完整性/修订链 → 返回 inspection。任一步失败**零写入**。
- 写入：单事务 `clear()` 11 表 → `bulkAdd`（settings/meta 用 `bulkPut`）→ 写 `lastImportedAt`；失败整体回滚。**不按 `deletedAt` 过滤**（回收站数据也进备份，也会被还原）。
- 兼容：v1（8 表、无 `deletedAt`）备份可导入，`migratedFrom=1`；`schemaVersion=3+` 拒绝；旧产品 `personal-workbench` 格式拒绝。
- 救援页 `public/tools/rescue-export.html`：完全独立于主应用的只读快照工具（`readonly` 事务、显式原始 IDB 版本、`onupgradeneeded` 立即 abort、三段超时、信封 `format='daily-schedule-lite/rescue-snapshot'`，与可导入备份明确区分）。

### 6.4 数据安全与删除语义

优先级：`deletedAt`（回收站） > `archivedAt`（归档） > 生命周期（暂停/结束）。

| 操作 | 范围 | 依据 |
| --- | --- | --- |
| 普通任务软删除 | 只写 `deletedAt` + 严格递增 `updatedAt`；不动计划、日志、归档 | `src/repositories/tasks.ts`（softDeleteTasks） |
| 恢复 | 只清 `deletedAt`，保留 `archivedAt` | 同上 |
| 彻底删除 | 同事务：删任务 → 摘 `dailyPlans.taskIds` → 日志 `taskId=null` + 标题快照 | 同上（deleteTasks/purgeTasks） |
| 长期任务软删除/恢复 | 只动聚合根 `deletedAt`，不动版本/例外/事件；恢复 ≠ 重新启用 | `src/repositories/long-tasks.ts`、`src/services/long-tasks/service.ts` |
| 长期任务彻底删除 | 同事务删三表并核对残留，非 0 抛错回滚 | `src/repositories/long-tasks.ts`（purgeLongTask） |

---

## 7. 核心业务逻辑

### 7.1 普通任务

- 创建只校验标题非空；`status=todo`、`priority=medium`、`deletedAt=null`；`completedAt` 由状态推导（进入 done 补时间、离开 done 清空）。**不校验 planDate/dueDate 是否为真实日期**（长期任务有 `isRealIsoDate`）。
- 更新在单 `rw` 事务内"读-算-写"，`updatedAt` 走 `nextUpdatedAt(prev, now)=max(now, prev+1ms)`；**无 `expectedUpdatedAt` 乐观锁**（长期任务才有）。
- 查询：`deletion`（active/deleted/all）与 `archived`（active/archived/all）两个独立维度；关键字检索 title+description+note；排序与分页在内存完成；**`pageSize` 被夹到 200**（`src/repositories/shared.ts:2,29`）。
- 归档：`archiveTasks`/`restoreTasks` 不排除回收站任务，且对"已是目标状态"的记录仍重写并推进 `updatedAt`（非幂等）。

### 7.2 长期任务展开引擎（`src/services/long-tasks/schedule.ts`）

固定 7 步（设计 §8.4，实现一致）：

1. `hardStop = min(endDate, until, ended-1)`（ended 当日即停，故 -1）；
2. `upper = min(dateUpper, hardStop)`；`upper < startDate` → 空；
3. 按版本分段 `[effectiveFrom, 下一版-1]`，与 `startDate`/`upper` 取交；
4. 逐日跳过暂停区间（半开）与 ended 缺口（半开 `[ended, reopened)`）；
5. 匹配规则（daily/weekly 周几/monthly 当月天数收敛、`-1`=月末）；
6. 入槽前判 `count` 是否已满（`count` 从系列起点累计，跨版本连续；暂停不计次，`skip` 计次）；
7. 查询窗口最后过滤（`slotsInRange` 先算到 `to` 再切 `from`），**不影响 count**。

补充实现事实：`activeVersionOf` 只按日期选版（不按 versionNo）→ 天然实现 `reopened` 与下一版生效日之间的"间隔段沿用上一版"（DECISION-1）；`resolveOccurrence` 对 `skip` 返回 `null`（不显示但占位）；`override` 逐字段回退到 `baseOccurrence`；`baseOccurrence.dueDate` 恒为 `null`（系列 `endDate` 不复制到单次）。

### 7.3 守卫体系（写入口的唯一闸门）

| 组 | 规则 | 说明 |
| --- | --- | --- |
| L0–L5 | 生命周期 | created 唯一且=startDate；转换严格递增且同日最多一条；不得早于 created；新转换日期不得早于 today；状态机顺序；既有事件不可删改 |
| R0–R5（+R6–R8 仓储就地） | 规则版本 | spec 合法、`effectiveFrom ≥ today`、必须晚于上一版、不得晚于 hardStop、日期真实、不得早于 startDate；已结束不可追加/覆盖（R6/R7）、无生效版本不可覆盖（R8） |
| E1,E3–E16 | 单次例外 | 原因必填、必须是执行日、日期真实、已有例外不得再 initial、无例外不得 correction/revocation、过去日期不得 initial、revocation 结果必须是 rule、非 revocation 不得改回 rule、override 至少改一个字段、revision/前序必须接链尾、override 的 dueDate 必须真实（**E2 在代码中不存在**） |
| A1–A11 | 聚合 | 起点/截止真实、endDate 与 until 互斥、count 为正整数、必须有版本、版本生效日不早于起点、spec 合法、版本顺序与版本号递增、版本号从 1 连续（A11，S6 新增） |

- 写入口统一：7 个写函数在事务内调用 `assertAggregateHealthy`（坏聚合拒绝写入），**但归档/软删/恢复/彻底删除刻意不阻断**（"坏数据必须能被移走"）。
- `canPauseOn/canResumeOn/canEndOn/canReopenOn` 被写入路径使用；`canChangeRuleOn`、`canExceptionOn` **仅被测试使用**。

### 7.4 例外链与规则版本（设计 vs 实现）

- 例外：只追加；`revision` 从 1 连续；`previousRevisionId` 指向上一条；有效状态=最大 revision 的 `after`；`baseOccurrence` 记录写入时的原始安排（剔除该日例外后重新展开得到）。
- 规则版本：设计为"只追加、不可变"（`docs/architecture/…final_design.md` §8.2、§4.10；`src/domain/long-task.ts:56`）。
- **实现新增了就地覆盖路径**：`replaceLongTaskRuleVersion` 对当前生效版本 `put` 覆盖 `spec`/`changeNote`（`src/repositories/long-tasks.ts:900-952`），UI"调整规则"走的正是它（`LongTasksPanel.tsx:744-760`），而"追加新版本"的 `appendRuleVersion` **没有任何 UI 调用方**（只有测试）。
- 后果：版本号/生效日/创建时间不变但规则内容变了 → ①无变更审计；②历史日期按新规则重新解释（与设计 §8.5"新版本不回溯"相悖）；③未来若做"规则版本历史/对比"会读到被篡改的"历史"。
- 这是**本次接手最重要的架构分歧点**，必须在动手前裁决（见 11.3 / 12）。

### 7.5 提醒、统计与报告

- 提醒：只按 `dueDate`；`dueDate < today` 且未完成/未取消 = 逾期；`= today` = 当日到期；两者同时以逾期为准；同日多任务在日期头汇总计数。
- 统计口径（`src/services/stats/*`，均已排除软删除）：
  - 项目进度：分母=关联任务−删除−归档−取消，分子=其中 done；
  - 逾期：未删除未归档、截止日非空、状态非 done/cancelled、`dueDate < today`；
  - 健康度：逾期>0 或高风险未解决=红；低进度(<30%)且 14 天内到期、或中风险未解决=黄；否则绿；
  - 周期统计：计划数/完成数/逾期/待结转/新建数/日志数（完成日期用**本地**日期换算）；
  - 今日看板：计划、今日到期、逾期、待结转、今日完成、当天日志（日志前 50 条）。
- 报告：日/周/月三个模板（`DEFAULT_REPORT_TEMPLATES`），占位符 `{{period}} {{summary}} {{tasks}} {{logs}} {{projects}} {{next}}`；段落上限 任务 20 / 日志 15 / 项目 10，超出显示"另有 N 项"；版本策略：无历史→v1，最新为未编辑草稿→就地更新，否则→新建版本；快照不可再编辑。导出 Markdown。
- 日报草稿：`computeDailyDraft` 纯函数生成，**不写库**。

---

## 8. 历史开发进度

> Git 只有 4 个 squash 提交，无法得到逐文件历史。以下时间线由 `docs/reports`、文档修订记录、文件 mtime 拼合；带【推断】处为时间戳证据。

| 阶段 | 时间 | 内容 | 证据 |
| --- | --- | --- | --- |
| 一代原型（7 页） | 2026-11-15 ~ 11-16【推断】 | 仪表盘 + 全部任务 + 今日 + 项目 + 日志 + 报告 + 设置的完整 7 页应用；`StagePlaceholder`/`PendingAction` 用于"阶段接入后可用"占位 | `StagePlaceholder.tsx` 残留、`DashboardPage.tsx`/`TasksPage.tsx` 完整但无路由、`nav.tsx` 的"（旧）"标题、相关文件 mtime |
| P3.1 数据层 v2 设计 | 2026-11-18 | 冻结设计 v1.3：11 表、聚合/事务/备份/升级/测试矩阵、Q1–Q4 + DECISION-1；结论 PASS，等待授权 | `docs/architecture/P3.1_data_layer_v2_final_design.md`（1300 行，修订记录 §23） |
| P3.2 Preflight | 2026-11-18 | 只读审查，确认 7 项历史问题已修、备份校验顺序缺陷、11 文件直连仓储、DECISION-1 待确认 | `P3.2_preflight_report.md`（410 行） |
| P3.2 S1 | 2026-11-18 | Dexie v2（11 表）+ `tasks.deletedAt` 回填；C1–C6 通过；CONDITIONAL PASS（隔离脚本仍断言 v1） | `P3.2_S1_schema_v2_implementation_report.md` |
| P3.2 S1.1 | 2026-11-18 | 修 ReportsPage 测试定位、隔离脚本断言改 v2、哈希基线定点更新（146→147） | `P3.2_S1.1_closure_report.md` |
| P3.2 S2.0 / Closure-Fix | 2026-11-18 | 普通任务仓储：软删除/恢复/彻底删除、`nextUpdatedAt`、5 个写入入口事务化；300 例 | `docs/reports/P3.2_S2.0_*.md` |
| P3.2 S2.1 / S2.2 | 2026-11-18 | 长期任务聚合读取（44 例）+ 写入层 11 个接口（42 例，含失败注入与并发） | `P3.2_S2.1_*`、`P3.2_S2.2_*` |
| P3.2 S3 / S4 | 2026-11-18 | 应用服务层（7 写 2 查）；软删除与回收站 + 5 个统计模块统一排除已删除 | `P3.2_S3_*`、`P3.2_S4_*` |
| P3.2 S5 | 2026-11-18 | 备份 v2：11 数组、v1/v2 双 schema、10 步校验、链完整性、11 表覆盖恢复 | `P3.2_S5_*` |
| P3.2 S6 | 2026-11-18 | 一致性诊断 `diagnoseLongTasks` + 写入口 `assertAggregateHealthy` + 设置页诊断卡片 | `P3.2_S6_*` |
| P3.2 S7 | 2026-11-18 | 12 个页面/特性改用 Service，ESLint 固化分层（`no-restricted-imports`） | `P3.2_S7_*` |
| P3.2 S8 / S8.1 | 2026-11-18 | 全量回归 + 升级/回滚演练 A–D；T12 手工演练未做 → 追加 S8.1 只读救援页（8 例 + 真实浏览器 V1–V6） | `P3.2_S8_*`、`P3.2_S8.1_*` |
| **界面 v2（双栏）** | **2026-11-19 ~ 11-20**【推断】 | 双栏日程 + 周条/月历/连续滚动 + 长期任务面板 + 回收站抽屉 + 数据抽屉 + 提醒高亮 + 设置页整合；**无任何设计或实施报告** | `src/features/schedule`、`long-tasks`、`shell` 的 mtime（最新 11-20 22:43）；README §9 |
| 便携版（方案 A） | 2026-11-20 23:29 ~ 11-21 00:04 | 备份存档提交 → 内置 .NET 静态服务替代 Node → 启动器改用默认浏览器并校验新窗口 | Git `3e16fec`、`001eb56`、`fdaec22` |
| 收尾发布 | 2026-11-21 10:47~10:58 | dist 构建（10:52）→ 打包（10:53）→ 手工试跑（11:07，`state/launcher.log`）→ 文档与基线更新（10:58） | 文件 mtime、`release/…/state/launcher.log` |

**已确定的设计决策（保留原背景，不要擅自推翻）**：Q1 ended 当天起停止；Q2 双唯一索引；Q3 长期任务软删除进回收站、恢复≠重新启用；Q4 备份保留已删除与全部历史；DECISION-1 间隔段沿用上一有效版本；端口固定 4180；Hash 路由；软删除优先级 `deletedAt > archivedAt > 生命周期`；备份 checksum 先于归一化；页面禁止直连 db/仓储。详见 `docs/HANDOFF.md:308-319` 与设计 §21/§25。

---

## 9. A. 已完成内容（有依据）

### 9.1 数据与业务

- 11 表结构、索引、唯一约束与设计逐项一致，并有直读 IDB 结构的测试（`src/db/schema-v2.test.ts` 10 例）。
- v1→v2 升级 + `deletedAt` 回填 + 失败回滚，含 400 行压测（`schema-v2.test.ts`、`upgrade-drill.test.ts`）。
- 普通任务仓储：软删除/恢复/彻底删除、归档、严格递增 `updatedAt`、5 个写入口事务化、失败注入回滚（`tasks-deletion.test.ts` 20 例、`tasks-concurrency.test.ts` 5 例）。
- 长期任务：聚合读取（44 例）、写入层 11 接口（42 例）、应用服务（21 例）、守卫（37 例）、展开引擎（31 例）、诊断（7 例）、回收站（8 例）。
- 备份 v2 + v1 兼容导入 + 引用/链校验 + 零写入保证（`backup.test.ts` 17 例）。
- 救援导出页（只读）+ 8 例行为测试 + 真实浏览器 V1–V6 验收（S8.1 报告）。
- 统计 5 个模块统一排除已删除；报告生成与版本策略；CSV 导出（含公式注入防护）。

### 9.2 界面

- 双栏主界面、周导航/周条/月历、连续滚动与日期联动、行内编辑、逾期/当日提醒、长期任务卡片与"未来 5 次"、单次跳过/改标题、回收站双页签、数据抽屉、设置页 8 张卡片、PWA 更新提示、`≤1024px` 折叠。（均有源码依据，见第 4 节）

### 9.3 工程与交付

- 分层 ESLint 强制；`tsc`+`eslint`+`vitest` 的 `npm run check`；Prettier；隔离检查（身份 11 项 + 旧标识扫描 + 177 条源码哈希）。
- PWA（44 条预缓存、prompt 更新）；`verify-dist` 静态校验；无头浏览器离线/救援验收脚本。
- 便携版打包（方案 A 1.75 MB / zip 0.61 MB），三种状态目录回退，日志与 pid 文件，`使用说明.txt`（含维护者章节）。
- `dist`、`release/runtime/web`、zip 三者内容一致（46 文件逐字节相同，本次实测）；构建时间晚于全部源码改动。

### 9.4 测试（**文档声明，本次未复跑**）

44 个测试文件、462 例（静态核算：456 处 `it(`/`test(` + `it.each` 6 条展开；`HANDOFF.md:234` 写 462，吻合）。`HANDOFF.md:173` 另写"571 例"，与代码不符。

---

## 10. B. 未完成内容

### 10.1 已规划但未实现（有文档/代码依据）

| 项 | 依据 | 说明 |
| --- | --- | --- |
| 长期任务"规则版本历史"查看/对比界面 | `HANDOFF.md:303`（P1 候选） | 数据已按版本保存（但见 7.4 的覆盖路径），界面没有 |
| 拖拽排序 | `README.md:153`、`HANDOFF.md:298` | 目前只有 ↑/↓ |
| 跨任务搜索 | 同上 | 只有日志页有关键词搜索，任务无法全局搜 |
| 批量编辑（可达入口） | `README.md:153` | `TaskBatchBar` 功能存在，但所在 `TasksPage` 无路由 → 实际不可用 |
| 备份加密 | `README.md:155` | 明文 JSON，列为 P1 |
| E2E 自动化测试 | `README.md:156`、`HANDOFF.md:300` | 只有手写 CDP 脚本 + 手工清单 |
| 报告自定义字段/模板占位符 | `HANDOFF.md:304` | 模板可编辑，但占位符固定 6 个 |
| 深色主题 | `GeneralSettingsCard` 文案"深色属 P1" | `theme` 只有 `light`/`system` |
| 长期任务单次例外的 correction / revocation 界面 | `guards.ts` E9–E13、`service.ts:200-214` 已实现；UI 只发 `initial` | 仓储/服务/守卫齐全，界面缺入口 |
| 长期任务标签 | `LongTask.tags` 存在，创建/编辑表单无标签控件 | 标签管理也不统计长期任务 |
| 归档长期任务的"取消归档"入口 | 菜单只有"归档"，列表固定 `archived:'active'` | 归档后从界面消失，无法找回（数据仍在） |
| 旧页面收口（today/projects/logs/reports/tasks/dashboard） | 路由保留、导航标"（旧）"、两个页面无路由 | 去留未定，属历史资产 |
| T12 手工删库→导入演练 | S8 标"未执行"，S8.1 只提供工具与前置条件 | 无完成记录 |

### 10.2 已开始但未完成 / 半成品

- `src/components/StagePlaceholder.tsx` + `PendingAction.tsx`：**零业务引用**的"阶段占位"组件（死代码）。
- `src/pages/DashboardPage.tsx`、`src/pages/TasksPage.tsx`：完整实现但无路由、无 chunk、仅测试引用。
- `src/db/migrations.ts`：迁移框架完整但 `MIGRATIONS = {}`，与应用实际的备份归一化路径并行且未被使用。
- `scripts/offline-check.mjs`：脚本仍在断言旧页面标题（"综合仪表盘"/"全部任务"），与当前路由冲突。
- `docs/screenshots/`：截图与当前界面不一致（见 C-2）。
- `docs/isolation/source-hashes.json`：`generatedAt` 停在 2026-11-18（手工定点更新，未整体重建），文件 mtime 却是 11-21。

---

## 11. C. 已知问题与潜在风险

> 分三类：C-1 可确认的代码缺陷/逻辑问题；C-2 工程与验证资产问题；C-3 架构性风险。全部有代码或实测依据；"影响"为我的判断，供后续裁决。

### C-1 代码缺陷 / 逻辑问题

| # | 问题 | 证据 | 影响 |
| --- | --- | --- | --- |
| 1 | **清空数据不清长期任务**：`clearAllData` 事务只含 8 张表，长期任务三表不在其中；UI 却提示"删除全部 8 张表/本机数据已全部清空" | `src/services/diagnostics.ts:144-170`；`src/features/system/StorageCard.tsx:80,143,167` | 用户以为清空了，实际长期任务仍在；若随后导入旧备份，会出现"备份里没有、库里还有"的残留 |
| 2 | **删除标签不清理 `longTasks.tags`**：`deleteTag` 事务仅 tags/tasks/projects/workLogs；备份引用校验要求 `longTasks.tags ⊆ tags` | `src/repositories/tags.ts`（deleteTag 事务）与 `src/services/backup.ts`（validateReferences） | "删标签 → 导出 → 再导入"会被判悬空引用而拒绝恢复；长期任务里的标签显示为失效 id |
| 3 | **`moveLongTaskOrder` 把 `updatedAt` 推进到被挤走的记录**：交换后对 `updated[index]`（另一条）写 `nextUpdatedAt(moved.updatedAt)` | `src/repositories/long-tasks.ts:987-995` | 乐观锁语义错位：被移动的记录 `updatedAt` 未推进，另一条被无故推进；后续用旧 `updatedAt` 提交可能误判冲突 |
| 4 | **日程页任务被静默截断在 200 条**：`ScheduleBoard` 请求 `pageSize: 1000`，仓储把 `pageSize` 夹到 `MAX_PAGE_SIZE=200` | `src/features/schedule/ScheduleBoard.tsx:381-390`；`src/repositories/shared.ts:2,29` | 90 天窗口内任务超过 200 条时，后面的任务不显示且无任何提示 |
| 5 | **单次例外无法二次修改**：UI 恒发 `changeKind:'initial'`；同日已有例外 → E9 拒绝；过去日期 → E11 拒绝；UI 无 correction 入口 | `LongTasksPanel.tsx:773,781`；`guards.ts` E9/E10/E11 | 同一天改第二次必失败；过去日期的单次调整完全做不到（数据能力有，界面没有） |
| 6 | **单次覆盖只支持标题**：`patch:{title}`；`ExceptionOverride` 还支持描述/备注/优先级/截止日/标签 | `LongTasksPanel.tsx:778-789`；`domain/long-task.ts:69-77` | 界面上"只改这一次"的表达力远低于数据模型 |
| 7 | **快速新增无错误处理**：`DayGroup.submit` 只 `try/finally`，无 `catch` | `ScheduleBoard.tsx:291-301` | 创建失败时无提示、输入不清空，用户看到"没反应" |
| 8 | **`high` 优先级从下拉中消失**：`PRIORITY_META` 把 `high` 映射为 L1，但 `PRIORITY_ORDER = ['urgent','medium','low']` | `ScheduleBoard.tsx:19-24,34` | 历史 `high` 任务一旦改成别的优先级，就无法再选回 `high` |
| 9 | **长期任务列表固定 50 条、无分页/加载更多** | `LongTasksPanel.tsx:694-703` | 第 51 条起不可见 |
| 10 | **长期任务归档后无任何找回入口** | 菜单只有"归档"（`:564`），查询固定 `archived:'active'`（`:697`），服务有 `setArchived(false)` 但 UI 不调用 | 误点归档 => 任务从界面消失（数据仍在，需要改地址/手工恢复） |
| 11 | **归档/移入回收站无二次确认**（普通任务删除有确认） | `LongTasksPanel.tsx:628-637` vs `ScheduleBoard.tsx:117-125` | 交互强度不一致，易误操作 |
| 12 | **窄屏同时挂载两份长期任务面板**（CSS 隐藏的 `aside` 仍在 DOM 内并执行查询） | `SchedulePage.tsx:47-49,52-63` | 重复查询、可访问性重复控件（测试用单例 `getByRole` 会冲突） |
| 13 | **今日完成统计的时间口径与周期统计不一致**：今日看板用 `completedAt`（UTC ISO）前缀匹配本地日期；周期统计用本地日期换算 | `src/services/stats/today.ts:79` vs `src/services/stats/period-stats.ts:65-72` | 东八区 00:00–07:59 完成的任务会被算到前一天 |
| 14 | **计划内顺序不保证**：`bulkGet(plan.taskIds)` 的顺序由 IndexedDB 决定，未按 `taskIds` 重排 | `src/services/stats/today.ts:57-63` | 今日工作台计划顺序可能与用户排序不一致 |
| 15 | **`reports` / `tags` 无唯一约束**，`createTag`/`saveSettings`/`ensurePlan` 的读-改-写无事务 | `src/repositories/reports.ts`、`src/repositories/tags.ts`、`src/services/settings.ts:104-113` | 并发/多标签页下可能重复标签、版本号竞争、设置丢失 |
| 16 | **`countTagUsage` 不含长期任务**，删除标签也不处理长期任务 | `src/repositories/tags.ts:181-188` | 标签使用量偏低 |
| 17 | **CSV 导出包含已软删除任务，且无"删除时间"列** | `src/services/exporters.ts:86-121` | 导出的"全部任务"与界面"活动任务"口径不一致，用户难以分辨 |
| 18 | **备份卡/存储卡的表标签只有 8 项**，长期任务三表回落成英文表名；`StorageCard` 文案写"8 张表" | `BackupCard.tsx:20-29,157`；`StorageCard.tsx:27-36,143` | 设置页信息与 11 表实际不符 |
| 19 | **404 页文案过时**："从左侧导航进入功能页面"（左侧导航已删除）、按钮"返回仪表盘"（仪表盘不可达） | `src/pages/NotFoundPage.tsx:10-18` | 导航指引错误 |
| 20 | **`statusOf` 只看事件类型、不看日期** | `LongTasksPanel.tsx:60-68` | 目前界面只写"今天"的事件，暂无影响；一旦支持未来日期就会误判 |
| 21 | **优先级/状态颜色有两套体系**：日程页用 L1/L2/L3 + 十六进制色；`domain/labels.ts` 用 antd 色名 + "低/中/高/紧急" | `ScheduleBoard.tsx:19-32` vs `domain/labels.ts:19-31` | 旧页面/导出与主界面语义不完全一致 |
| 22 | **死代码**：`StagePlaceholder`、`PendingAction`、`DashboardPage`、`TasksPage`、`.app-sider`/`.week-day*` 等无引用样式、`weekDates`/`createDateContext` 等未使用导出 | 见 10.2 与 `global.css` | 增加阅读与维护成本，误以为功能存在 |

### C-2 工程 / 验证资产问题（都可用只读方式复现）

| # | 问题 | 证据 |
| --- | --- | --- |
| 23 | **`npm run verify:offline` 预期必失败**：断言首屏 h1 含"综合仪表盘"、`#/tasks` 后 h1 含"全部任务"；实际首页 h1="日程"，`/tasks` 重定向回首页 | `scripts/offline-check.mjs:232,241` vs `src/app/router.tsx:42-50`、`SchedulePage.tsx:29` |
| 24 | **截图脚本与截图基线失真**：`screenshot.mjs` 仍截 `/#/` 与 `/#/tasks`（都落在日程页）；`dashboard.png`/`tasks.png` 已是日程页；`schedule-rows.png` 还带"标签"列，当前界面没有 | `scripts/screenshot.mjs:99-111`；本次实际查看 3 张图 |
| 25 | **干净检出首次 dotnet 打包会失败**：`compile()` 恒传 `/win32icon:packaging/app.ico`，但 dotnet 分支在第 4b 步先编译 `ScheduleServer.exe`，app.ico 在第 5 步才生成；且 app.ico 被 `.gitignore` 忽略 | `packaging/build-portable.mjs:91-100,125-133,136-143`、`.gitignore:9` |
| 26 | **干净克隆的隔离检查会报 2 个 REMOVED**：基线含 `.npmrc` 与 `packaging/app.ico`，两者都被 `.gitignore` 忽略 | `docs/isolation/source-hashes.json`、`.gitignore:5,9`、`scripts/check-isolation.mjs` |
| 27 | **`.npmrc` 写死绝对路径 cache**（`<workspace>\...\.npm-cache`），换目录/换机即失效 | `.npmrc:1` |
| 28 | **无 CI**：无 `.github/`、无根 yml；`npm run check` 不含 prettier / isolation / verify:*；发布靠手工清单 | 目录扫描、`package.json:17`、`HANDOFF.md:322-332` |
| 29 | **`package` 不 build**：直接打包现有 `dist`，陈旧产物会被静默打进包（只检查 `dist/index.html` 存在） | `package.json:24-26`、`build-portable.mjs:68-70` |
| 30 | **PWA 预缓存有 4 条重复条目**（`includeAssets` 与 `globPatterns` 重叠），`verify-dist` 用 Set 去重看不到 | `dist/sw.js`、`scripts/verify-dist.mjs:47-53` |
| 31 | **依赖树元数据仍是旧包名**：`node_modules/.package-lock.json` 根 name/version = `personal-workbench/0.1.0` | 只读检查 |
| 32 | **`.tmp` 残留 169.79 MB**（构建临时目录、6 个试打包、浏览器 profile、MinGit）；`release/…/state/` 留有试跑日志与旧 pid（12684） | 实测 |
| 33 | **文档数字漂移**：`HANDOFF.md:173` 写 571 例，与代码（462 例）不符；`README.md` 与 `HANDOFF.md` 对"七个路由页面"、启动器体积（20 KB vs 27,136 B）等表述不一 | 本次静态核算 |
| 34 | **测试固定桌面布局**（`matchMedia` 让 min-width 恒命中、max-width 恒不命中），`css:false` → 响应式与样式分支无断言；无覆盖率阈值 | `src/test/setup.ts:16-31`、`vite.config.ts:85-96` |
| 35 | **启动器"自动打开浏览器"在本机实测三路全失败**（新窗口判定 4s 超时 → ShellExecute → explorer 均失败 → 弹地址提示窗） | `release/…/state/launcher.log`（2026-11-21 11:07） |

### C-3 架构性风险

| # | 风险 | 说明 |
| --- | --- | --- |
| 36 | **规则版本"只追加不可变"被实现绕过** | `replaceLongTaskRuleVersion` + UI"调整规则"。影响未来所有"版本历史/审计/历史解释"需求；必须先裁决（改回追加 vs 正式承认覆盖并改设计/类型注释/备份校验） |
| 37 | **长期任务与普通任务两套体系不互通** | 长期任务不进左栏、不进今日看板、不进统计/报告/CSV。若产品期望"规则展开成真正的日程"，这是最大缺口；若有意为之，需在文档里写清 |
| 38 | **备份只校验结构与引用，不校验聚合语义** | 损坏的聚合可被导入，之后写入被 `assertAggregateHealthy` 拒绝 → "能导入但不能编辑" |
| 39 | **导入覆盖不自动先备份** | 设计 §11.4 建议"导入前自动生成当前库备份（可取消）"，实际只弹二次确认 |
| 40 | **真实浏览器并发/升级未验证** | 所有事务/冲突测试都在 fake-indexeddb；报告已自述该限制。多标签页、`blocked`/`versionchange` 未处理 |
| 41 | **数据与源站强绑定** | 换端口/换浏览器 = 空数据，只能靠 JSON 备份迁移；设计已确认，属"已知代价"而非缺陷，但用户支持成本高 |
| 42 | **界面层无设计文档** | 后续任何 UI 改版都缺少"为什么这样做"的依据，只能从代码逆推（本次已付出该成本） |

---

## 12. D. 待确认事项

按"影响后续决策的程度"排序：

1. **规则版本是否允许就地覆盖？** 设计冻结为只追加、代码与界面为就地覆盖。二选一：①改回追加（+ 修正 UI 文案、历史解释）；②承认覆盖为正式决策（+ 补决策记录、改类型注释"只追加"、考虑给 `replaceLongTaskRuleVersion` 补 `validateRuleVersion` 与审计字段）。**这是接手第一裁决项。**
2. **旧页面去留**：`today/projects/logs/reports` 保留路由但无入口；`DashboardPage`/`TasksPage` 完全无路由但仍被测试覆盖（共 10 例）。是待删、待恢复，还是"隐藏入口的备用功能"？
3. **长期任务是否应进入日程/统计/报告**？还是永远只做右栏规则卡片？
4. **correction / revocation / 长期任务标签**：是"漏接"还是"后续版本再做"？
5. **归档长期任务如何找回**：需要"已归档"筛选/视图，还是归档仅等于软删除前的中间态？
6. **T12 手工演练（rescue 导出 → 删库 → 导入）是否已实际做过**：S8 说未做，S8.1 只提供工具与清单；无完成记录。
7. **当前测试是否真的全绿**：本次按只读约束未运行 `npm run check`；文档一致声称通过。接管后应在干净环境复跑并记录。
8. **`571` 例的出处**（`HANDOFF.md:173`）：历史数字、笔误，还是含其他统计？
9. **截图基线是否重拍**：3 张以上与当前界面不符，是否作为"改版前基线"仍有价值？
10. **`schedule-rows.png` 中的"标签"列**是曾经存在后被移除，还是从未进入当前版本？（当前代码无该列，截图有）
11. **首次计划日可早于今天（补录历史系列）**：S2.2 明确记录"首版校验基准取 `min(today, startDate)`"作为与设计的差异，是否为产品有意决策？
12. **`sortOrder` 未写入冻结设计**（设计 §4.9 的 `LongTaskRecord` 无该字段），实现新增 → 是否补设计文档？
13. **`clearAllData` 只清 8 表**是刻意（保护长期任务）还是遗漏？（文案说"全部清空"，行为不符）
14. **PWA 预缓存 44 条里含 `antd` 1.23 MiB**：首屏/离线体积是否可接受？是否需要进一步拆包？（`README` 已列为限制）

---

## 13. 当前项目整体成熟度判断

| 维度 | 评分（1–5） | 依据 |
| --- | --- | --- |
| 功能完整度（自用） | 4 | 主流程闭环：排事 → 勾状态 → 规则 → 提醒 → 备份/恢复 → 便携包 |
| 数据可靠性与一致性 | 4.5 | 事务、守卫、唯一索引、回滚测试、备份校验、诊断、救援页；扣分项：清空/标签/排序三处缺陷与聚合语义未校验 |
| 代码质量与分层 | 4 | ESLint 强制分层、纯函数域层、命名与注释清晰；扣分项：死代码、两套颜色体系、Service 层偏薄 |
| 测试强度 | 3.5 | 44 文件 462 例、失败注入、并发、性能冒烟；扣分项：无 E2E、无 CI、固定桌面布局、测试覆盖含 2 个不可达页面 |
| 文档与可维护性 | 2.5 | 数据层文档优秀（设计+11 篇报告）；界面阶段 0 文档；README/HANDOFF 有数字漂移与表述矛盾 |
| 工程化/发布 | 3 | 便携包完整、隔离基线、验收脚本；扣分项：无 CI、干净检出打包会失败、校验脚本失效、`.tmp` 169 MB 残留 |
| UI/UX 成熟度 | 3.5 | 信息密度与行内编辑是亮点，提醒体系完整；扣分项：无撤销、无批量/搜索入口、截断静默、归档无回头路 |

**结论：V1.0 是"可交付自用、数据层扎实、界面快速迭代"的个人工具；不是"可长期无痛演进的产品工程"。**
成熟度约 **3.5 / 5**。真正的风险不在功能多少，而在：**界面阶段没有留下设计记录，且已实际改动了数据层契约（规则版本不可变）**。接手后的第一要务不是加功能，而是把"当前事实"固化成可信基线。

---

## 14. 后续改进建议（仅建议，未实施）

> 原则：先让"现状可信"，再修正"数据契约"，再谈体验与功能；不要在不了解覆盖路径的情况下继续叠加规则相关功能。

**P0 · 建立可信基线（不改产品行为）**
1. 在干净环境复跑 `npm run check`、`npm run build`、`npm run verify:dist`，记录真实结果与耗时（当前测试"全绿"仅为文档声明）。
2. 修/废失效的验证资产：`scripts/offline-check.mjs` 的页面断言、`scripts/screenshot.mjs` 与 `docs/screenshots/` 基线；否则每次"验收通过"都不可信。
3. 修干净检出的打包链路：`app.ico` 生成时序（先产图标再编译）、`app.ico`/`.npmrc` 是否入库或从基线中移除、`.npmrc` 去掉绝对路径。
4. 补一份"界面阶段设计记录"（哪怕是事后追认）：双栏结构、长期任务交互、单次例外为何只有 initial、规则"调整"为何是覆盖。这是后续所有 UI 讨论的地基。

**P1 · 裁决并收敛数据契约**
5. 决策"规则版本是否只追加"（见 12.1）。若改回追加：新增版本而非 `put`，UI 文案改为"从某日起生效"，历史解释保持按日期选版；若保留覆盖：更新设计文档/类型注释/冻结说明，并补 `validateRuleVersion` 与变更审计（`changeNote`/时间）。
6. 修三处数据一致性缺陷：清空是否含长期任务、删标签与 `longTasks.tags`、`moveLongTaskOrder` 的 `updatedAt` 归属。
7. 收敛死代码与不可达页面：决定 6 个旧页面/2 个死组件的去留，删除或恢复入口；删除无引用样式与导出。

**P2 · 体验一致性（不改数据模型）**
8. 长期任务：归档后可找回、删除/归档加二次确认、列表分页、单次例外支持 correction（复用现成守卫）、`high` 优先级补回下拉。
9. 日程页：任务上限从"静默 200"改为分页/加载更多或明确提示；快速新增补错误提示。
10. 设置页：备份/存储卡的表标签补到 11 项，文案与"清空"行为对齐；导入前提供"先导出当前库"的一键选项。
11. 统计口径统一（今日完成 vs 周期统计的本地/UTC 差异）。

**P3 · 功能扩展（需先有产品决策）**
12. 长期任务是否进入左栏/今日看板/报告（若进入，需要新的"规则展开 → 日程行"渲染与去重策略，属新设计）。
13. 规则版本历史查看/对比（依赖 P1 的裁决结果）。
14. 拖拽排序、跨任务搜索、批量操作入口恢复。
15. 备份加密、E2E、CI。

---

## 15. 建议的下一步工作顺序

| 顺序 | 动作 | 产出 | 前置 |
| --- | --- | --- | --- |
| 1 | 只读复跑基线（`check`/`build`/`verify:dist`），记录真实结果 | 一份"当前真实状态"记录（是否全绿、耗时、失败项） | 无 |
| 2 | 与你逐条确认 12.1–12.14，尤其 12.1（规则版本）与 12.2（旧页面去留） | 决策清单（写回 docs） | 1 |
| 3 | 修 P0 的验证资产（offline-check / screenshot / 打包图标时序 / .npmrc） | 可信的验收链路 | 2 |
| 4 | 修 P1 的三处数据一致性缺陷 | 小步提交 + 回归 | 2 |
| 5 | 补"界面阶段设计记录"与文档校正（571、七个页面、截图说明） | 文档与代码一致 | 2 |
| 6 | 按裁决结果收敛规则版本实现（追加或正式覆盖） | 数据契约与代码一致 | 2 |
| 7 | 进入体验改进（P2）与功能扩展（P3） | 新版本 | 3–6 |

> 不建议的顺序：先做 UI 改版或新增规则功能。原因：规则版本的语义仍在两套说法之间，任何新 UI 都会二次返工。

---

## 附录 A · 本次读取与核实清单

- **文档（18 篇全部通读）**：`README.md`、`docs/HANDOFF.md`、`docs/architecture/*`（4 篇，含 1300 行冻结设计）、`docs/reports/*`（11 篇）、`packaging/README.md`、`release/…/使用说明.txt`。
- **配置/脚本**：`package.json`、`vite.config.ts`、`tsconfig*.json`、`eslint.config.js`、`.prettierrc.json`、`.prettierignore`、`.npmrc`、`.gitignore`、`packaging/build-portable.mjs`（关键段）、`scripts/offline-check.mjs`（断言段）。
- **源码（重点通读）**：`src/db/db.ts`、`src/domain/long-task.ts`、`src/repositories/shared.ts`、`src/repositories/long-tasks.ts`（读/写/排序/覆盖路径）、`src/services/long-tasks/service.ts`、`src/services/diagnostics.ts`（清空段）、`src/services/settings.ts`、`src/services/exporters.ts`、`src/features/schedule/ScheduleBoard.tsx`（全文 717 行）、`src/features/long-tasks/LongTasksPanel.tsx`（全文 916 行）、`src/features/shell/*`、`src/pages/SchedulePage.tsx`、`src/pages/SettingsPage.tsx`、`src/app/router.tsx`、`src/app/nav.tsx`、`src/components/layout/AppLayout.tsx`。
- **只读元数据**：`git log --oneline`、`git status --porcelain`、`git branch -a`、文件 mtime、`dist` 与 `release/runtime/web` 46 文件逐字节比对、`release/*.zip` 51 个条目清单、`docs/isolation/source-hashes.json` 条目数（177）。
- **图片**：实际查看 `docs/screenshots/dashboard.png`、`schedule-rows.png`、`schedule-month-order.png` 三张。
- **并行审计**：另派 3 个只读子代理分别审计"UI/页面/交互""数据层/业务逻辑""构建/打包/测试/隔离"，其结论中的关键项（清空 8 表、`MAX_PAGE_SIZE=200`、`offline-check` 旧断言、`StorageCard` 文案、`BackupCard` 表标签、`app.ico` 时序）已由本人在源码中逐条复核后写入本报告。
- **明确未做**：未运行 npm/npx/node/vitest/vite/csc；未启动服务或浏览器；未读写真实 IndexedDB；未修改、创建、删除 `Work_Lite_version1.0` 内任何文件（本报告写在工程外的会话工作区根目录）。

## 附录 B · 文档 vs 代码差异速查

| 文档说法 | 代码事实 | 依据 |
| --- | --- | --- |
| "规则版本只追加、不可变"（README/HANDOFF/设计 §8.2/§4.10/domain 注释） | 存在就地覆盖接口，UI 正走该路径 | `repositories/long-tasks.ts:900-952`、`LongTasksPanel.tsx:744-760` |
| "44 文件 / 462 例"（HANDOFF §10） | 静态核算 462（456 + `it.each` 6） | 本次统计 |
| "571 例单测"（HANDOFF §7.1） | 无对应计数 | 本次统计 |
| "七个路由页面"（README 目录结构） | 6 个页面路由 + `/tasks` 重定向 + 404；2 个页面模块未注册 | `router.tsx`、`src/pages/` |
| "清空全部数据 / 8 张表"（StorageCard） | 只清 8 表，11 表体系中的长期任务三表保留 | `diagnostics.ts:144-170` |
| 备份卡"包含任务、项目、每日计划、日志、报告、标签与设置" | 实际含 11 表（长期任务三表也有），但卡片表标签只有 8 项 | `backup.ts:28-33`、`BackupCard.tsx:20-29` |
| `verify:offline` 是验收手段 | 断言"综合仪表盘/全部任务"，与当前路由不符 | `offline-check.mjs:232,241` |
| 截图 = 当前界面基线 | 至少 3 张与当前界面不一致 | 本次看图 + `ScheduleBoard.tsx:666-674` |
| 设计 §4.9 的 `LongTaskRecord` 字段 | 实现多了 `sortOrder?` | `domain/long-task.ts:137-138` |
| 设计 §11.3 "导入前自动生成当前库备份（建议）" | 仅二次确认，不自动备份 | `DataDrawer.tsx:62-88` |
| 设计 §2（现状：DB v1 / 8 表 / 无长期任务表） | 历史章节，当前已是 v2 / 11 表 | `db.ts:20-23`，设计文档为冻结时点快照 |

## 附录 C · 关键数字

| 项 | 值 |
| --- | --- |
| 项目自身文件 | 312（源码 156 + dist 46 + release 54 + docs 24 + scripts 7 + packaging 8 + public 5 + 根配置 12） |
| 测试 | 44 文件；声明 462 例（静态核算 456 + 6） |
| 数据库 | `daily-schedule-lite`，DB v2 / schema v2，11 表，3 个唯一索引 |
| 备份 | 11 数组，checksum 16 位十六进制，文件名 `daily-schedule-lite-backup-YYYYMMDD-HHmm.json` |
| 便携包 | 目录 1.75 MB；zip 0.609 MB / 51 条目；`dist` 46 文件与包内 web 逐字节一致 |
| 预缓存 | 44 条（含 4 条重复登记），约 1703.93 KiB |
| 隔离基线 | 177 条源码哈希（`generatedAt` 停留 2026-11-18） |
| Git | `main`，4 个提交，HEAD `f888309`，工作树干净 |
