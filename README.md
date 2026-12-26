# Work Lite V3.0

本地优先的日程、待办/任务状态看板、项目生命周期与笔记应用。技术栈为 React 18、
TypeScript、Vite 6、React Router、Ant Design 5、Zustand、Dexie/IndexedDB；不依赖服务端。

## 快速使用

双击交付目录的 `index.html` 即可（Chrome / Edge `file://`）。不需要启动服务。详细操作、
数据迁移、备份与限制见 [使用说明.md](./使用说明.md)。

## V3.0 主要能力

- **独立数据库**：`work-lite-v3`，DB 版本 3，13 张表；空 V3 启动时会只读迁移本机旧库
  `daily-schedule-lite` 一次，旧库不升级、不修改、不删除。
- **统一导航**：左侧为日程 / 待办 / 进行中 / 已完成 / 项目 / 笔记；顶栏有设置、回收站
  与新建入口。侧栏顺序可拖动并持久化，窄屏折叠为图标。
- **深浅主题**：默认浅色，显式选择浅/深并记住；不使用系统偏好自动覆盖用户选择。
- **笔记模块**：自动保存、标题/正文搜索、内置与自定义分类管理、置顶、手工排序、回收站、纯文本预览与可勾选清单；
  编辑区提供标题、列表、待办/已完成和加粗的轻量排版工具栏，支持多行选区、重复点击取消、
  折叠光标加粗、撤销/重做和安全预览。笔记详情采用固定工作区：标题和工具栏留在屏内，
  长文只在编辑区内部滚动，进入/返回预览时同样保留独立的内部滚动区。
- **数据保护**：本机旧库只读自动迁移、V3 完整备份/恢复（含自定义分类）、带事务的 V2.x 备份迁移、原始
  数据历史归档、损坏/篡改校验。
- **精简信息架构**：V3 的日程/任务不展示旧备注字段；项目页移除旧规则界面和备注字段，但旧字段、
  旧规则表与旧备份仍可兼容读取和迁移，不丢数据。

## 开发命令

```powershell
npm run typecheck
npm run lint
npm run format:check
npm run test
npm run build:offline
npm run verify:offline-dist
npm run package:offline
```

`npm run build:offline` 在 `dist-offline/` 生成单脚本离线产物；`npm run package:offline`
复制到 `Work_Lite_Offline/` 并附使用说明。离线构建为 IIFE 单 JS、单 CSS、相对路径、无
Service Worker/远程资源/动态 import。`vite.config.ts` 是开发与离线共用的基础配置，
`vite.config.offline.ts` 为离线补充配置。

## 目录

- `src/db/`：Dexie 数据库、V3 结构、旧版只读适配与升级。
- `src/domain/`、`src/repositories/`、`src/services/`：纯类型/规则、数据访问与业务服务。
- `src/pages/`、`src/features/`、`src/components/`：页面与复用组件。
- `src/app/`：路由、导航。
- `scripts/`：离线构建、打包校验及各版本 Playwright-less CDP 验收脚本。
- `docs/reports/`、`docs/screenshots/`：验收报告与截图。
- `.verify/`：最终浏览器验收 JSON 证据。

## 验收

全量自动化、离线构建及 Chrome/Edge `file://` 真实浏览器证据见
[V3.0 验收报告](./docs/reports/V3.0_独立数据库_主题_侧栏_笔记_验收报告.md)。
自定义分类管理的补充范围、测试和离线验证见
[V3.0 笔记自定义分类管理补充验收报告](./docs/reports/V3.0_笔记自定义分类管理补充验收报告.md)。

V3.0 采用独立工作目录；未修改原始 V1.0 或 V2.x 交付包。V3.0 已正式发布：
[Work Lite V3.0.0 – Personal Work Organizer](https://github.com/BabyQ2020/daily-schedule-lite/releases/tag/offline-v3.0.0)。
发布记录见 [V3.0 GitHub 正式发布报告](./docs/reports/V3.0_GitHub正式发布报告.md)。
