# Work Lite V2.0

单用户、本地优先、**完全离线**的日程与长期任务工具。整个应用是「`index.html` + 本地资源目录」，用 Chrome / Edge 直接打开即可使用：不需要 localhost、不需要 Node.js、不需要任何后台服务、不联网。

> 应用内部版本号仍为 `1.0.0`（备份元数据使用该值）；**V2.0 指第二代交付形态**：离线运行架构 + 每日日程/长期任务页面分离 + 任务详情多行编辑。数据库结构版本为 `schema v2`（11 张表），与上一代数据层一致。

## 核心功能

- **每日日程**：按天连续排布（默认前后各铺一段，滚到边缘自动接续）、周导航、可展开月历、逾期/当日到期高亮、行内编辑（标题/详情/优先级/状态/截止时间/备注）、快速新增、软删除进回收站。
- **长期任务**：每天 / 每周指定星期 / 每月指定日期三类重复规则，结束条件（不限 / 截止日 / 次数），「未来 5 次」预览，单次跳过、单次改标题，上下排序，暂停 / 恢复 / 结束 / 重新开启。
- **任务详情多行编辑**：详情默认最多两行、超出可展开/收起；编辑时 `Alt + Enter` 在光标处换行、`Enter` 保存、`Esc` 取消、失焦保存，中文输入法组合期不会误保存。
- **数据自管理**：完整备份导出/导入（11 表 + 校验和）、回收站、长期任务一致性诊断、CSV/Markdown 导出、只读救援页。
- **本地优先**：数据只写入浏览器 IndexedDB，无账号、无遥测、无远程资源。

## 页面结构

左侧边栏两个入口：

| 路由                                           | 页面     | 说明                                           |
| ---------------------------------------------- | -------- | ---------------------------------------------- |
| `#/daily`                                      | 每日日程 | 首页；`#/` 与旧 `#/tasks` 会重定向到这里       |
| `#/long-term`                                  | 长期任务 | 规则卡列表与全部长期任务操作                   |
| `#/settings`                                   | 系统设置 | 数据抽屉里的「打开系统设置」进入（不在侧边栏） |
| `#/today`、`#/projects`、`#/logs`、`#/reports` | 旧页面   | 仅保留地址可达，不在导航中露出                 |
| 其他                                           | 404      | —                                              |

顶栏保留：数据（备份/恢复/存储占用）、回收站、新建普通任务。

## 技术栈

| 层       | 选型                                                                                         |
| -------- | -------------------------------------------------------------------------------------------- |
| 框架     | React 18 + TypeScript                                                                        |
| 构建     | Vite 6（开发用 `vite.config.ts`；离线交付用 `vite.config.offline.ts`）                       |
| 路由     | React Router 6（HashRouter）                                                                 |
| UI       | Ant Design 5 + 自定义 CSS                                                                    |
| 状态     | Zustand（无持久化，仅查询条件与瞬时 UI 状态）                                                |
| 数据     | Dexie 4 / IndexedDB，库名 `daily-schedule-lite`，11 张表，`DB_VERSION=2`、`SCHEMA_VERSION=2` |
| 测试     | Vitest + Testing Library + fake-indexeddb（45 个文件 / 468 例）                              |
| 离线构建 | 单包 IIFE + 相对路径 + 无 Service Worker                                                     |

## 运行方式

### 作为用户（推荐）

1. 取整个 `Work_Lite_Offline/` 文件夹；
2. 双击其中的 `index.html`，用 **Chrome 或 Edge** 打开；
3. 首次打开是空库，数据保存在浏览器里。

不需要安装任何东西，不需要网络。

### 作为开发者

```bash
npm install
npm run dev          # 开发服务器 http://127.0.0.1:5180
npm run build:offline # 产出 dist-offline/
npm run verify:offline-dist # 静态校验离线产物
npm run package:offline     # 复制为 Work_Lite_Offline/
npm run check        # typecheck + lint + test
```

详见 [docs/开发与构建指南.md](docs/开发与构建指南.md)。

## 离线运行特点

- 产物只有一个 JS（约 1.68 MB）+ 一个 CSS，全部相对路径；HTML 里没有 `type="module"`、`crossorigin`、`modulepreload` 或远程资源。
- 不使用 Service Worker / PWA 安装：`file://` 下无法注册 SW，离线版由本地文件天然离线。
- 代码分层：`pages/features → services → repositories → db`，页面不允许直接访问 Dexie（ESLint 约束）。

## 数据保存、备份与恢复

- 数据存在**浏览器**的 IndexedDB 中，**不在文件夹里**。
- 换浏览器、换浏览器用户配置、换 `file://` 之外的来源都会看到另一份数据。
- 备份：顶栏「数据 → 导出备份 JSON」；导入会覆盖当前数据，导入前建议先备份。
- 同一浏览器下，所有 `file://` 页面共享同一份 IndexedDB：**复制文件夹不等于复制数据**，也不要把复制文件夹当作备份。

## 支持的浏览器

- Google Chrome（Chromium 120+；本版本验收使用 Chrome 158）
- Microsoft Edge（Chromium 120+；本版本验收使用 Edge 158）
- 不支持 Firefox / Safari / IE：它们对 `file://` 的存储与安全策略不同。

## 项目目录

```text
Work_Lite_version2.0/
├─ index.html                 # 开发入口（构建时作为模板）
├─ src/                       # 源码（pages / features / services / repositories / db / domain / lib）
├─ public/                    # favicon、图标、只读救援页
├─ offline/                   # 离线构建专用：HTML 改写插件、PWA 注册桩
├─ scripts/                   # 离线构建、打包、产物校验、UI 验收
├─ vite.config.ts             # 开发/测试配置
├─ vite.config.offline.ts     # 离线交付构建配置
├─ Work_Lite_Offline/         # 正式离线交付版（9 个文件，双击 index.html）
├─ 使用说明.md                 # 面向使用者的说明（会复制进交付目录）
├─ docs/                      # 交接、架构、构建、版本、验收与整理报告
├─ package.json / package-lock.json
└─ tsconfig*.json / eslint.config.js / .prettierrc.json
```

## 当前状态

- 已验收：Phase 0（file:// 兼容性探针）、阶段 1（离线运行改造）、阶段 2（页面分离）、阶段 2.1（详情显示与多行编辑）。
- Chrome / Edge 验收全部通过（阶段 1：114 项；阶段 2：108 项；阶段 2.1：52 项）。
- 测试：45 个文件 / 468 例；typecheck、eslint 均通过。

## 已知限制

- `file://` 是整机单一源：不同目录的离线副本共享 IndexedDB；两个版本同时使用会互相影响。
- 无 Service Worker，因此没有「新版本可用」提示，也没有 PWA 安装；升级需要替换文件夹并刷新。
- 离线包为单文件 bundle，首屏需解析约 1.68 MB（本地读取，无网络）。
- 旧 `#/today`、`#/projects`、`#/logs`、`#/reports` 页面仍存在但不在导航中。
- 任务详情展开状态只在当前行内有效，刷新后回到两行；备注列仍为单行输入。
- 真实中文输入法的 IME 会话语义仅用单测模拟（`keyCode 229` + `isComposing`），建议人工复验。

## 文档

- [使用说明（用户）](使用说明.md)
- [项目交接文档](docs/项目交接文档.md)
- [技术架构说明](docs/技术架构说明.md)
- [开发与构建指南](docs/开发与构建指南.md)
- [版本变更记录](docs/版本变更记录.md)
- [测试与验收记录](docs/测试与验收记录.md)
- [项目整理与 GitHub 发布准备报告](docs/项目整理与GitHub发布准备报告.md)
- 原始 V1.0 保留在同级 `Work_Lite_version1.0/`（含数据层设计与历史报告）。
