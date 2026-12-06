# Work Lite V1.0 方案 B：HTML + 本地资源目录离线运行技术可行性报告

> 分析对象：`<workspace>\Work_Lite_version1.0`
> 阶段：Phase 1（只读技术适配分析）
> 边界：**未修改任何工程文件；未执行构建、测试、打包、迁移；未安装依赖；未启动服务；未打开浏览器；未访问真实 IndexedDB。**
> 标注约定：
> ［代码事实］= 本次直接读取源码/配置/构建产物确认；
> ［产物事实］= 读取 `dist/`、`release/` 实际产物确认；
> ［原理判断］= 依据浏览器/打包器规范与实现得出的判断（附依据）；
> ［待实测］= 只能通过真实浏览器运行确认，本报告不臆断通过或失败。

---

## 1. 总体可行性结论

**结论：CONDITIONAL PASS（有条件可行）。**

三条判断：

1. **"双击 index.html 直接运行"在技术上可行**，但**不能使用当前构建产物**。当前 `dist/` 是 ES Module + 绝对路径 + 路由级代码分割，在 `file://` 下必然失败（第 5 节会给出三条独立的失败原因，全部有代码/产物依据）。必须新增一套独立的"离线构建"：单入口 IIFE、相对路径、内联动态 import、剥离 PWA 与 `crossorigin`。
2. **业务代码与数据层几乎不需要改动**（理想情况 0 个源码文件改动）。11 张表、`DB_VERSION=2`、`SCHEMA_VERSION=2`、迁移、守卫、备份/恢复/诊断全部可原样保留；`HashRouter` 也是正确选择。
3. **真正的 go/no-go 只有一个：`file://` 下 IndexedDB 是否可用**。依据 Chromium 的实现与测试数据，**高置信度可用**（且数据按浏览器 profile 内的单一 `file://` 源桶存放），但本阶段按要求未做实验，必须先用一个 20 行的探针页在目标 Chrome/Edge 上实测（第 13 节给出探针与判定标准）。若实测失败，方案 B 在"Chrome/Edge + 完整数据功能"前提下即为 **FAIL**，且没有既满足"零服务、零启动参数"又保留 IndexedDB 的替代路径。

**四条硬性前提（不满足即不可交付）**：

| 编号 | 前提 | 性质 |
| --- | --- | --- |
| P1 | `file://` 下 IndexedDB 可打开、可持久化（Chrome 与 Edge 各一次） | ［待实测］，决定 PASS/FAIL |
| P2 | 离线构建产物为 **classic script**（无 `type="module"`、无 `crossorigin`、无外部 chunk） | ［原理判断＋代码事实］ |
| P3 | 接受 `file://` 的"单一源桶"数据作用域：**复制文件夹 = 同一份数据，不是独立副本** | ［原理判断］，需写入使用说明 |
| P4 | 旧 `http://127.0.0.1:4180` 数据 **不会自动迁移**，必须导出 JSON → 导入 | ［原理判断］，需写入使用说明 |

> 明确一点：**"只加 `base: './'` 就能跑"是错的。** 见第 5.1 节的三条独立原因。

---

## 2. 当前架构与目标架构对比

| 维度 | 当前（V1.0 便携版） | 方案 B 目标 | 差异性质 |
| --- | --- | --- | --- |
| 入口 | `日程轻量版.exe` → `ScheduleServer.exe`（只监听 `127.0.0.1:4180`）→ 浏览器 | 双击 `index.html`（`file://`） | 运行宿主改变 |
| 源 / Origin | `http://127.0.0.1:4180` | `file://`（Chromium 内部源 = `file://` 单一桶） | **数据作用域改变** |
| 资源加载 | 绝对路径 `/assets/*`，ES Module，按路由分 36 个 chunk | 相对路径 `./assets/*`，单文件 classic script | **必须重建** |
| Service Worker | 有（预缓存 44 条，prompt 更新） | 无（`file://` 不支持 SW） | 需从运行路径剥离 |
| Manifest / PWA 安装 | 有（`manifest.webmanifest`、standalone） | 无 | 需剥离 |
| 更新方式 | 换包 + 浏览器提示刷新 | 覆盖文件夹 + 刷新（无提示） | 能力下降，可接受 |
| 数据存储 | IndexedDB（Dexie 4，11 表，DB v2） | 不变 | **不变** |
| 数据位置 | 按"浏览器 + 源（含端口）"隔离 | 按"浏览器 profile + `file://`"隔离 | **作用域更粗** |
| 备份/恢复 | JSON 导入导出（`backup.ts`） | 不变 | **不变** |
| 离线能力 | SW 缓存（断网可用） | 本地文件天然离线 | 机制简化 |
| 后端依赖 | 无（静态文件服务） | 无 | 一致 |
| 启动依赖 | .NET Framework 4.x | 仅浏览器 | 降低 |

---

## 3. Vite 配置调整方案

### 3.1 当前配置逐项分析（`vite.config.ts`）

| 项 | 当前值 | 位置 | 对 file:// 的影响 |
| --- | --- | --- | --- |
| `base` | **未设置**（默认 `'/'`） | 全文件无 `base` | 产物全部绝对路径，`file:///assets/...` → 404 |
| 入口 | `index.html` → `/src/main.tsx`（`type="module"`） | `index.html:17` | module 脚本在 file:// 被 CORS 拦截 |
| `build.target` | `es2022` | `vite.config.ts:73` | 无影响（Chrome/Edge 均支持） |
| `manualChunks` | `react`、`antd` 两个 vendor chunk | `:78-81` | 与 IIFE 单文件互斥（iife 不支持 code splitting） |
| 路由级代码分割 | 7 个页面 + 3 个抽屉 + PWA 懒加载 | `src/app/router.tsx:11-31`、`src/components/layout/AppLayout.tsx:14-26`、`src/main.tsx:33` | 动态 `import()` 在 file:// 下同样被 CORS 拦截 |
| `VitePWA` | `registerType:'prompt'`、`injectRegister:false`、`generateSW`、`navigateFallback` | `:15-52` | 生成 `sw.js`/`manifest`/`workbox`；`file://` 无法注册 SW |
| `preview`/`server` 端口 | 4180 / 5180，`strictPort` | `:59-71` | 与 file:// 无关（离线版不使用） |
| `test` 段 | jsdom + fake-indexeddb | `:85-96` | 无影响 |

### 3.2 离线构建必须的配置（建议新建独立配置文件，不改现有配置）

建议新增 `vite.config.offline.mts`（或 `.mjs`），**不修改** `vite.config.ts`，从而保留现有 4180 便携版与 `npm run dev/test` 全部行为：

```ts
// 关键项（Phase 2 落地时验证）
export default defineConfig({
  base: './',                       // 相对路径
  plugins: [react(), tailwindcss(), classicHtmlPlugin()],  // 不装 VitePWA
  resolve: {
    alias: {
      '@': ...,
      // 因为移除了 VitePWA，需要给 virtual:pwa-register 一个桩
      'virtual:pwa-register': fileURLToPath(new URL('./offline/pwa-register-stub.ts', import.meta.url)),
    },
  },
  build: {
    outDir: 'release-offline',
    target: 'es2022',
    modulePreload: false,           // 去掉 modulepreload（它带 crossorigin，且无意义）
    cssCodeSplit: false,            // 单 CSS
    rollupOptions: {
      output: {
        format: 'iife',             // 关键：classic script
        // manualChunks 必须移除：iife 不支持代码分割
        entryFileNames: 'assets/app-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
```

**为什么 `format: 'iife'` 能解决动态 import**（［代码事实］）：
Vite 6.4.6 内部在计算 Rollup 输出时写明
`inlineDynamicImports: output.format === "umd" || output.format === "iife" || ...`
（`node_modules/vite/dist/node/chunks/dep-Cohbwjf9.js:46495`）。
即选定 `iife` 后，Vite 会自动把全部动态 import 内联进单文件，`router.tsx` 的 7 个 `lazy()` 与 `AppLayout` 的 3 个 `lazy()` 不再是网络请求。

**为什么必须去掉 `manualChunks`**（［代码事实］）：同文件 `:40351` 对 `format === "iife"` 有专门分支，Rollup 对 iife/umd 不允许 code splitting；保留 `manualChunks` 会直接构建失败。

### 3.3 Vite 会强制输出 `type="module"`——这是必须处理的硬点

［代码事实］Vite 6.4.6 的 HTML 脚本注入函数 `toScriptTag` 写死：

```js
tag: "script",
attrs: {
  ...isAsync ? { async: true } : {},
  type: "module",          // ← 无任何配置项可关闭
  crossorigin: true,       // ← 无任何配置项可关闭
  src: ...
}
```
（`node_modules/vite/dist/node/chunks/dep-Cohbwjf9.js:1076015` 附近）

也就是说：**即使设置了 `format:'iife'`，Vite 生成的 `index.html` 仍然会是 `<script type="module" crossorigin src="./assets/app-xxx.js">`**。浏览器只要看到 `type="module"`，就按模块处理并从 `file://` 拉取 → 被 CORS 拦截。因此必须增加一个 `transformIndexHtml` 小插件（或构建后改写脚本），把该标签改成：

```html
<script defer src="./assets/app-xxxx.js"></script>
```

同时处理：
- `<link rel="stylesheet" crossorigin href="./assets/index-xxx.css">` → 去掉 `crossorigin`（否则样式表按 CORS 模式请求，`file://` 无响应头 → 可能被拦）；
- `<link rel="modulepreload" ...>` → 删除（`modulePreload:false` 已可不生成）；
- `<link rel="manifest">`、`sw.js`、`workbox-*.js` → 不生成/不复制。

［产物事实］当前 `dist/index.html` 三条都命中：

```html
<script type="module" crossorigin src="/assets/index-DUa0cc3Z.js"></script>
<link rel="modulepreload" crossorigin href="/assets/antd-MWJZo3Fj.js">
<link rel="stylesheet" crossorigin href="/assets/index-Bwef4o1l.css">
<link rel="manifest" href="/manifest.webmanifest">
```

### 3.4 `public/` 与资源引用

- `public/` 只有 4 个图标 + `favicon.svg` + `tools/rescue-export.html`，全部无外部依赖。
- `index.html` 里 `href="/favicon.svg"`、`href="/icons/icon-192.png"` 是绝对路径；设置 `base:'./'` 后 Vite 会把 HTML 中的绝对资源引用改写为相对（这是 Vite 的 HTML 资源处理，［原理判断］，Phase 2 用产物 grep 复核）。
- 若担心改写不彻底，可在同一 `transformIndexHtml` 插件里把剩余的 `href="/` 统一改为 `href="./`，构建后用脚本断言"产物中不存在 `src="/` 或 `href="/`"。

### 3.5 产物体积影响（［产物事实］实测当前 dist）

| 项 | 当前 | 单 IIFE 后（估算） |
| --- | --- | --- |
| JS | 36 个文件，合计 **1,689,512 B（1.61 MB）**，最大 `antd` 1.26 MB | 1 个文件，约 1.6–1.7 MB（未压缩，无重复代码） |
| CSS | 1 个，20,070 B | 1 个，约 20 KB |
| 首屏 | 需先加载 index + react + antd 三个 chunk | 一次加载 1.6 MB（本地磁盘，无网络，可接受） |
| 缓存 | 按 chunk 缓存，改业务代码不动 antd | 整文件换 hash，改一行也要重载 1.6 MB（本地读取，影响小） |

结论：体积不构成阻碍，但**构建配置必须是独立的**，不能把 `format:'iife'` 塞进现有配置——那会破坏 4180 便携版的按路由拆包与 PWA 预缓存（预缓存清单会变成 1 个巨型文件，且 `manualChunks` 冲突）。

---

## 4. 资源路径调整方案

| 类别 | 当前 | 目标 | 手段 |
| --- | --- | --- | --- |
| JS 入口 | `/assets/index-*.js` | `./assets/app-*.js` | `base:'./'` + `transformIndexHtml` 去 `type/module/crossorigin` |
| CSS | `/assets/index-*.css`（带 `crossorigin`） | `./assets/app-*.css`（无 `crossorigin`） | 同上 |
| favicon | `/favicon.svg` | `./favicon.svg` | `base:'./'`（Vite 改写 HTML） |
| 图标 | `/icons/icon-192.png` | `./icons/icon-192.png` | 同上 + `public/` 原样复制 |
| 字体 | 无（`global.css` 无 `@font-face`、无 `url()`；构建后 CSS 实测 `url()` 0 处） | 无 | 无需处理 |
| 远程字体/CDN | 无 | 无 | 见第 6 节远程引用审计 |
| 救援页 | `/tools/rescue-export.html` | `./tools/rescue-export.html` | `public/` 原样复制，页面内部无外链 |
| manifest / sw | `/manifest.webmanifest`、`/sw.js` | **不产出** | 离线构建不装 VitePWA |
| 路由地址 | `http://127.0.0.1:4180/#/settings` | `file:///.../index.html#/settings` | `HashRouter` 已就位，无需改 |

**整体可移动性**：所有引用改为 `./` 相对路径后，整个文件夹复制到任意目录（含中文/空格路径）仍可解析。`file://` 下相对路径由浏览器按当前文档 URL 解析，与服务器无关。［原理判断］

---

## 5. `file://` 兼容性分析

### 5.1 为什么"只改 base"一定失败（三条独立原因，均已确认）

| # | 原因 | 证据 | 后果 |
| --- | --- | --- | --- |
| 1 | **Module 脚本被 CORS 拦截**：`file://` 文档的 origin 序列化为 `null`，模块脚本按 CORS 模式抓取，仅允许 http/https/data 等协议 | ［产物事实］`dist/index.html` 的 `<script type="module" crossorigin>`；［原理判断］Chrome/Edge 对 file:// 模块加载报 `Access to script at 'file:///...' from origin 'null' has been blocked by CORS policy` | 页面白屏，控制台一条 CORS 错误 |
| 2 | **绝对路径**：`/assets/...` 在 `file://` 下解析为 `file:///assets/...`（盘符根） | ［产物事实］`dist/index.html:11-18`、`dist/manifest.webmanifest` 的 `start_url:"/"` | 资源 404 |
| 3 | **代码分割 + 动态 import**：7 个页面懒加载 + 3 个抽屉 + PWA 懒加载共 11 处 `import()` | ［代码事实］`src/app/router.tsx:11-31`、`AppLayout.tsx:14-26`、`main.tsx:33` | 首次进入即需抓取 chunk → 同样被 CORS 拦截 |

补充：`crossorigin` 属性本身在 file:// 下也会让样式表按 CORS 抓取（`dist/index.html` 的 stylesheet 带 `crossorigin`），即使 JS 改成 classic script，CSS 也可能加载失败。必须一并剥离。

### 5.2 逐项兼容性判定

| 能力 | 判定 | 依据 / 处理 |
| --- | --- | --- |
| HTML 直接通过 file:// 打开 | **可以直接支持** | 浏览器原生能力，无需任何服务 |
| CSS 通过相对路径加载 | **可以直接支持**（前提：去掉 `crossorigin`） | `<link rel=stylesheet>` 非同源 CORS 请求；带 `crossorigin` 时变为 CORS 模式，file:// 无响应头 → 风险，必须剥离 |
| JS 静态资源（classic script）相对路径 | **可以直接支持** | `<script src="./app.js">` 不受模块 CORS 约束 |
| 当前 ES Module 构建 | **存在浏览器限制** | 必须改为 IIFE 单文件（第 3.2） |
| 动态 `import()` | **需要调整构建** | `format:'iife'` 自动 `inlineDynamicImports`（Vite 源码已确认） |
| Web Worker | **不适用** | 全工程 grep 无 `new Worker` |
| 跨文件 `fetch` / XHR | **不适用** | 全工程 grep 无 `fetch(`、无 `XMLHttpRequest`（PWA 的 SW 除外，已剥离） |
| Service Worker | **存在浏览器限制** | file:// 不支持注册；必须从离线版剥离（第 7 节） |
| 页面内 `history.pushState` | **需要实测** | `@remix-run/router` 的 Hash 历史在**初始化时会调用 `history.replaceState(state, "")`**（`node_modules/@remix-run/router/dist/router.js` 中 `getUrlBasedHistory`），若该调用在 file:// 抛 SecurityError，应用会在挂载前崩溃；`push` 有 try/catch 降级为 `location.assign(url)`（整页跳转，功能可用但会刷新） |
| `location.hash` 路由 | **可以直接支持** | Hash 变化不触发网络请求 |
| 页面刷新 / 前进后退 | **可以直接支持** | HashRouter 同源 URL 内切换 |
| Blob + `URL.createObjectURL` + `a.download` | **需要实测** | `src/lib/download.ts`；file:// 下 Chrome 一般允许用户手势触发的 blob 下载，但可能弹出"另存为"或受企业策略限制 |
| `<input type=file>` + `File.text()` | **可以直接支持** | 备份导入路径（`DataDrawer.tsx` 的 `Upload.beforeUpload`） |
| `navigator.storage.estimate()` | **可以直接支持（有降级）** | `src/services/diagnostics.ts:23` 有 `navigator.storage?.estimate` 能力检测与 try/catch，失败返回 null，UI 显示"—" |
| `crypto.randomUUID` | **可以直接支持（有回退）** | `src/lib/id.ts:3-7`；Chromium 将 file:// 视为 SecureContext，若缺失则退化为时间戳+随机串 |
| `navigator.clipboard.writeText` | **需要实测（非核心）** | 仅 `src/features/today/DailyDraftCard.tsx:15`（旧页面，当前无路由入口） |
| Notification API | **不适用** | 全工程未使用 |
| WebSocket | **不适用** | 未使用 |
| 文件访问权限（读本地任意文件） | **不需要** | 应用不读取工程内其他文件；只读写 IndexedDB + 用户主动选择的备份文件 |

### 5.3 必须实测的 `history.replaceState`

这是本次分析中新发现的、**容易被忽略的启动期风险**：

- ［代码事实］`node_modules/@remix-run/router/dist/router.js` 的 `getUrlBasedHistory` 在 `index == null` 时执行
  `globalHistory.replaceState({...}, "")`。
- 在 `file://` 下，若 Chromium 拒绝 `replaceState`（历史上 Firefox 对 file:// 的 `pushState` 有明确限制，`createURL` 里也有针对 Firefox `origin === "null"` 的专门注释），则 `HashRouter` 构造即抛错 → 整个应用白屏。
- ［原理判断］Chromium 中 file:// 文档的内部 SecurityOrigin 序列化为 `file://`（非 opaque），`replaceState` 到同一文档 URL 应被允许，因此**大概率正常**；但这属于"必须在目标浏览器实测"的项，因为一旦失败，方案 B 还需要额外改动路由实现（属源码改动，须单独授权）。

---

## 6. 远程依赖与资源独立性审计

### 6.1 源码层

| 检查 | 结果 | 依据 |
| --- | --- | --- |
| `fetch(` / `XMLHttpRequest` | 0 处 | 全 `src` grep |
| `localStorage` / `sessionStorage` | 0 处 | 同上（Zustand 未使用 `persist`） |
| `new Worker` / `importScripts` | 0 处 | 同上 |
| `Notification` / `WebSocket` / `caches.` | 0 处 | 同上 |
| `crypto.subtle` | 0 处 | 同上（`checksum` 为纯 JS FNV-1a） |
| `@font-face` / `url()` / 远程 `@import` | 0 处 | `src/styles/global.css` 仅 `@import 'tailwindcss/theme.css'`、`utilities.css`（构建期由 Tailwind 插件解析，不进运行时） |
| 外部 URL（CDN/字体/图片） | 0 处 | 源码 grep 无 http(s) 资源地址 |

### 6.2 构建产物层（［产物事实］）

- `dist/assets/*.css` 20,070 B：`url(` **0 处**、`@font-face` **0 处**、`@import` **0 处**、`http` **1 处**（Tailwind 许可证注释里的链接，不是请求）。
- `dist/index.html` + `manifest` + 36 个 JS：出现的 `http://`/`https://` 共 21 处，全部是 **XML 命名空间**（`http://www.w3.org/2000/svg` 等）、React 报错文档链接、classnames/Babel 许可证链接——均为字符串常量，**不会发起请求**。
- 结论：**当前产物已经不存在远程资源依赖**；离线版只需解决"协议和路径"，不需要做资源本地化改造。

### 6.3 Vite 产物中"必须通过 HTTP 服务"的部分

| 内容 | 是否必须 HTTP | 处理 |
| --- | --- | --- |
| ES Module 入口与其 chunk | 是（CORS） | 改 IIFE 单文件 |
| modulepreload | 是（模块预载） | `modulePreload:false` |
| Service Worker 注册 | 是（仅 http/https 可注册） | 剥离 PWA |
| `navigateFallback`（SPA 回退） | 是 | HashRouter 不需要，剥离 |
| 静态资源（CSS/图标/字体） | 否 | 相对路径即可 |
| `fetch` 数据 | 否（无） | — |

---

## 7. PWA 处理方案

### 7.1 现状的事实判断

| 问题 | 结论 | 依据 |
| --- | --- | --- |
| Service Worker 是否为核心业务所必需 | **否** | 主数据在 IndexedDB；SW 只做静态资源预缓存与更新提示 |
| 是否存在依赖 SW 的资源加载 | **否** | 入口 JS 由 `index.html` 直接引用；SW 只在 `PROD` 且 `'serviceWorker' in navigator` 时注册（`src/main.tsx:32-34`、`src/app/pwa.ts:8-11`） |
| 是否有 PWA 安装提示 | **否**（代码里没有安装 UI） | 全工程无 `beforeinstallprompt` |
| 是否有缓存/更新机制 | **是**（预缓存 44 条、`prompt` 更新、每小时检查） | `vite.config.ts:15-52`、`src/app/pwa.ts:15-40` |
| 是否依赖 HTTP/HTTPS | **是**（`navigator.serviceWorker` 在 file:// 不可用） | ［原理判断］SW 仅注册于 secure context 且 scheme 必须 http/https |

### 7.2 关闭范围（建议：离线版完全不生成 PWA 产物）

| 关闭项 | 影响 | 是否可接受 |
| --- | --- | --- |
| `VitePWA` 插件（`generateSW`） | 不再生成 `sw.js`、`workbox-*.js`、`manifest.webmanifest` | 可接受：file:// 本来就用不了 |
| 自动注入的 `<link rel="manifest">` | 无 PWA 安装能力 | 可接受：用户是双击打开，不是安装 |
| 预缓存与更新提示 | 无"有新版本"横幅、"已缓存到本机"吐司 | 可接受：本地文件不需要 SW 缓存；换版本=覆盖文件夹 |
| 每小时 `registration.update()` | 不再有 | 无影响 |
| 离线兜底 | file:// 天然离线，无网络请求 | 更好 |

**运行时影响**：`PwaPrompt` 只有在 store 标志位为真时才渲染，标志位只由 `onNeedRefresh`/`onOfflineReady` 设置；不注册 SW ⇒ 两者永不触发 ⇒ **UI 行为与现在完全一致，不需要改 UI**。［代码事实］`src/components/PwaPrompt.tsx:12-33`、`src/app/pwa-state.ts`

**实现方式（不改源码）**：离线配置不引入 `VitePWA`，因此 `src/app/pwa.ts:1` 的 `import { registerSW } from 'virtual:pwa-register'` 会解析失败。用 `resolve.alias` 把 `virtual:pwa-register` 指向一个桩文件：

```ts
// offline/pwa-register-stub.ts
export const registerSW = () => () => {};
```

`main.tsx` 的动态 import 会被 iife 内联，执行 `registerAppServiceWorker()`；在 file:// 下 `'serviceWorker' in navigator` 为假则直接 return（即使为真，桩函数也不做任何事）。**源码 0 改动。**

### 7.3 是否保留 `sw.js` 文件

建议**不产出**。若为了"万一将来又回到 HTTP 部署"而保留，会让用户误以为双击后仍会自动更新，且 `sw.js` 在 file:// 下是死文件。两种形态分开构建、分开交付更清晰。

---

## 8. 浏览器 API 兼容性清单（完整）

| API | 代码位置 | 用途 | file:// 判定 | 处理 |
| --- | --- | --- | --- | --- |
| IndexedDB | `src/db/db.ts`（Dexie 4） | 主数据（11 表） | **高置信度可用，必须实测** | 无代码改动 |
| `indexedDB.databases()` | `public/tools/rescue-export.html:230` | 救援页探测库是否存在 | **高置信度可用**（Chrome 71+） | 实测 |
| `navigator.storage.estimate()` | `src/services/diagnostics.ts:23-35` | 存储占用 | 可用/可降级 | 无需改 |
| `crypto.randomUUID` | `src/lib/id.ts:3-7` | 生成 id | 可用（file:// = SecureContext）或自动回退 | 无需改 |
| `Blob` + `URL.createObjectURL` | `src/lib/download.ts:7-17`；`rescue-export.html:346` | 导出备份/CSV/Markdown/救援快照 | **需实测下载是否被拦/弹窗** | 实测 |
| `<a download>` | 同上 | 触发下载 | 需实测 | 实测 |
| File API + `File.text()` | `src/features/shell/DataDrawer.tsx:57-95`、`BackupCard` | 导入备份 | **可以直接支持** | 实测 |
| `<input type=file>`（antd Upload） | 同上 | 选文件 | 可以直接支持 | — |
| `history.replaceState` / `pushState` | `@remix-run/router`（HashRouter） | 路由 | **需实测**（见 5.3） | 实测；失败则需授权改路由 |
| `location.hash` | 同上 | 路由 | 可以直接支持 | — |
| Service Worker | `src/app/pwa.ts` | 离线缓存 | **不可用** | 离线版剥离 |
| Clipboard (`navigator.clipboard`) | `src/features/today/DailyDraftCard.tsx:15` | 复制日报草稿 | 需实测（旧页，无路由） | 非核心，可保持 |
| `matchMedia` | antd 响应式 + `src/test/setup.ts` | 布局断点 | 可以直接支持 | — |
| `Blob`/`TextEncoder` | checksum/CSV | 编码 | 可以直接支持 | — |
| Notification / WebSocket / Worker / `fetch` | — | — | 未使用 | — |

---

## 9. 需要修改的文件清单

### 9.1 业务源码：**0 个**

理由逐条（均为本次核实）：

| 可能被认为要改的点 | 为什么不用改 |
| --- | --- |
| `src/app/router.tsx` 的 7 处 `lazy()` | `format:'iife'` 时 Vite 自动 `inlineDynamicImports`，动态 import 变同步内联 |
| `src/components/layout/AppLayout.tsx` 的 3 处 `lazy()` | 同上 |
| `src/main.tsx:32-34` 的 PWA 动态 import | 内联后执行到 `registerAppServiceWorker()`，file:// 下自然短路 |
| `src/app/pwa.ts` 的 `virtual:pwa-register` | 用构建期 alias 指向桩，不改源码 |
| `src/db/db.ts`（库名、版本、11 表） | **保持不动**（数据兼容前提） |
| `src/App.tsx`（HashRouter） | 已是最适合 file:// 的路由模式 |
| 所有业务逻辑 / 守卫 / 备份 / 导出 / UI | 与运行协议无关 |

### 9.2 若出现"必须改源码"的情形（需单独授权，不在本次批准范围）

| 触发条件 | 需要的改动 | 影响 |
| --- | --- | --- |
| 实测 `history.replaceState` 在 file:// 抛错 | 换 `MemoryRouter` 或自定义 hash 路由（`src/App.tsx`，可能还有 `src/app/router.test.tsx`） | 路由行为改变，需回归 5 个路由测试 |
| 实测 blob 下载被拦 | 改用 `data:` URL 或引导用户用救援页 | 备份导出路径变化，风险高 |
| 产品要求"离线版与 HTTP 版数据互通" | 需要导出/导入桥接或改存储，**不建议** | 违反"不改数据模型/逻辑"约束 |

---

## 10. 需要新增的文件清单

| # | 文件 | 作用 | 是否必需 | 新增依赖 |
| --- | --- | --- | --- | --- |
| 1 | `vite.config.offline.mts` | 独立离线构建配置（`base:'./'`、iife、无 PWA、无 code splitting） | 必需 | 无（用现有 vite/rollup） |
| 2 | `offline/classic-html-plugin.mjs`（或写在配置内联） | `transformIndexHtml`：去 `type="module"`/`crossorigin`、加 `defer`、删 manifest、去 `modulepreload` | 必需 | 无 |
| 3 | `offline/pwa-register-stub.ts` | 顶替 `virtual:pwa-register` | 必需（因移除 VitePWA） | 无 |
| 4 | `scripts/build-offline.mjs` | 调用 `vite build -c vite.config.offline.mts`，清理 `sw.js`/`workbox`/manifest，复制 `使用说明.md`，做产物断言 | 必需 | 无 |
| 5 | `scripts/verify-offline-dist.mjs` | 只读断言：无 `type="module"`、无 `crossorigin`、无 `src="/`、无 `http(s)://` 资源引用、无 `sw.js`、存在 `index.html`/`assets/*.js`/`*.css`/图标 | 强烈建议 | 无 |
| 6 | `使用说明.md`（模板或成品） | 双击打开、数据在哪、移动/复制的含义、旧数据迁移、备份、已知限制 | 必需（交付物） | 无 |
| 7 | `package.json`（修改） | 新增 `build:offline`、`verify:offline-dist` 脚本 | 必需 | 无 |
| 8 | `.gitignore`（修改） | 忽略 `release-offline/` | 建议 | 无 |

**不新增任何 npm 依赖**：无需 `vite-plugin-singlefile`（它的目标是把所有东西内联进一个 HTML，与本方案的"assets 目录"交付形态不符，且会引入第三方插件锁定）；用 Vite 自带的 `format:'iife'` + 20 行 `transformIndexHtml` 即可。若 Phase 2 实测发现 Vite 6 对 `format:'iife'` 有额外限制，再评估插件方案（备选：`vite-plugin-singlefile`，会退回单文件形态）。

---

## 11. 数据兼容与迁移方案

### 11.1 会保留什么

| 项 | 是否保留 | 说明 |
| --- | --- | --- |
| 11 张表 | ✅ | `db.ts` 不变；`version(1)`/`version(2)` 声明不变 |
| `DB_VERSION=2` / `SCHEMA_VERSION=2` | ✅ | 不升不降 |
| v1→v2 迁移与 `deletedAt` 回填 | ✅ | 空库直接建 v2；已有 v2 库不触发升级 |
| 双击后自动建库 | ✅ | Dexie 首次 `open()` 时按 v2 建 11 表 |
| 日程 / 长期任务 / 守卫 / 统计 / 报告 | ✅ | 与协议无关 |
| 备份 / 恢复 / 导入 / 导出 / 救援 / 诊断 | ✅ | 逻辑不变；仅"下载/选文件"需实测 |

### 11.2 数据作用域的变化（最重要）

［原理判断，需实测确认］Chromium 对 `file://` 使用**单一源桶**：IndexedDB 落在浏览器 profile 的 `file://` 源下（Chromium 自带测试数据即以此命名：`content/test/data/indexeddb/.../file__0.indexeddb.leveldb`，见第 14 节引用）。这意味着：

| 场景 | 结果 | 对用户的话术 |
| --- | --- | --- |
| 旧 HTTP 便携版（4180）的存量数据 | **看不到**（不同源） | "新版是空库，请先导出旧版 JSON 再导入" |
| 把整个离线文件夹移动到另一个盘/目录 | **数据仍在**（源桶与路径无关） | "移动文件夹不会丢数据" |
| 把文件夹**复制**一份（A 与 B 两处） | **两处共用同一份数据**（同一 `file://` 源） | **"复制文件夹 ≠ 复制数据"**；改 A 会改 B |
| 用 Chrome 与 Edge 分别打开 | **两份独立数据** | "换浏览器看不到数据" |
| 同一浏览器换 Windows 用户 | 另一份（不同 profile） | 同上 |
| 把文件发给别人（U 盘） | 对方打开是**空库**（数据不在文件夹里） | "数据不在文件里，要备份请用导出 JSON" |

**这是与现有"4180 便携版"最大的认知差异**：现在"换端口/换浏览器 = 空数据"，但"文件夹"本身不承载数据这一点不变；变化的是**所有本地 HTML 共用一个 file:// 源**。因此必须：
1. 使用说明中明确"数据在浏览器里，不在文件夹里；复制文件夹不复制数据"；
2. 建议"只保留一份离线目录"，不要同时放多个版本（两个版本的 Work Lite 会操作同一个库）；
3. 若未来离线版要升 schema，必须先在旧版导出备份（因为两个离线版本共用库，降级会触发 `VersionError`）。

### 11.3 旧数据迁移（三步，不自动）

```
① 旧版（http://127.0.0.1:4180 或 便携版）打开 → 顶栏「数据」→「导出备份 JSON」→ 保存文件
② 双击新离线版 index.html → 顶栏「数据」→「导入备份」→ 选择该 JSON → 确认覆盖
③ 在「设置 → 存储与数据」核对记录总数与「长期任务一致性诊断」
```

- 技术上**不可能**自动迁移：file:// 页面无法读取 http 源的 IndexedDB（跨源隔离），这是浏览器安全边界，不是实现问题。
- 风险提示必须写进使用说明与交付对话：**"新版首次打开是空库，不是数据丢了"**。
- 防混淆建议（Phase 2 可选，属 UI 改动，需授权）：
  - 启动时若 `location.protocol === 'file:'` 且库为空，弹一次说明"检测到离线版空库，如从旧版迁移请导入备份"；
  - 或在顶栏"数据仅存本地"旁加一个"离线版"角标。
  - 若不做，也必须在 `使用说明.md` 首屏写清。

### 11.4 新旧版并行规则（写入说明）

- 旧 HTTP 版与离线版是**两套独立数据**，不要期望同步；
- 同一台机器上**不要同时开两个离线副本**（共用一份库）；
- 唯一可信的跨版本/跨机器迁移手段是 JSON 备份；
- 离线版没有 SW 自动更新提示，升级 = 关闭所有标签页 → 覆盖文件夹 → 重新双击（数据不丢，因为数据在浏览器里）。

---

## 12. Chrome / Edge 验收计划

### 12.1 阶段 0：探针实验（**先做这个，再动构建**）

在工程外临时目录放一个自包含 `probe.html`（约 20 行，无任何依赖），用 Chrome 与 Edge 各双击打开一次，验证 5 件事：

| 探针项 | 期望 | 记录 |
| --- | --- | --- |
| `indexedDB.open('probe-db', 1)` 建库建表并写入一条 | 成功，无 `SecurityError` | 控制台输出 |
| 关闭浏览器 → 重开 → 读回该条 | 数据仍在 | 输出值 |
| 把 `probe.html` 复制到另一个目录再打开 | **能读到同一条**（验证单一源桶） | 输出值 |
| `history.replaceState({x:1}, '')` | 不抛错 | 捕获异常 |
| `new Blob` + `a.download` 下载一个 txt | 文件下载成功 | 下载目录 |

判定：
- 前 3 项任一失败 → **方案 B 在当前 Chromium 版本上 FAIL**（IndexedDB 不可用/不可持久化/按路径隔离），需回头评估；
- `replaceState` 失败 → 方案 B 需要额外路由改动（升级为 CONDITIONAL PASS + 源码改动授权）；
- 下载失败 → 备份导出路径需重新设计（可用救援页/复制文本兜底）。

### 12.2 阶段 4：完整验收矩阵（构建完成后）

| # | 检查 | 判定标准 | 记录方式 |
| --- | --- | --- | --- |
| 1 | 双击 `index.html` | 页面渲染出"日程"，无白屏 | 截图 |
| 2 | DevTools Console | **0 个错误**；允许无 PWA 相关 warn | 复制 console |
| 3 | DevTools Network | 全部请求为 `file://`，**无 http/https 请求**（除 devtools 自身） | 截图 |
| 4 | 顶部周条/月历/连续滚动 | 与 4180 版一致 | 手工 |
| 5 | 新建/编辑/删除普通任务 | 正常，刷新后仍在 | 手工 |
| 6 | 长期任务：新建、改规则、暂停/恢复/结束/重开、未来 5 次、单次跳过 | 正常 | 手工 |
| 7 | 回收站：恢复/彻底删除 | 正常 | 手工 |
| 8 | 备份导出 JSON | 下载成功，文件可打开，含 11 表 counts | 打开 JSON 检查 |
| 9 | 导入该备份 | 摘要正确、覆盖成功、记录数一致 | 手工 |
| 10 | CSV / Markdown 导出 | 下载成功，Excel/编辑器打开中文不乱码 | 打开文件 |
| 11 | 设置页：诊断扫描、存储占用、写入回读自检 | 正常（`storage.estimate` 失败时显示"—"可接受） | 手工 |
| 12 | 救援页 `tools/rescue-export.html` | 能探测到底层 IDB 版本并导出快照 | 手工 |
| 13 | 关闭浏览器 → 重开 | 数据仍在 | 手工 |
| 14 | 移动整个文件夹到另一盘 | 数据仍在，资源正常 | 手工 |
| 15 | 复制文件夹到另一目录并打开 | **能读到同一份数据**（预期行为，确认即可） | 手工 |
| 16 | `#/settings` 直达 + 刷新 + 前进后退 | 正常（验证 `replaceState`/`pushState`） | 手工 |
| 17 | 断网（关 Wi-Fi / 拔网线）后全流程 | 全部正常（本就无网络请求） | 手工 |
| 18 | Chrome 与 Edge 各跑一遍 1–17 | 均通过 | 双份记录 |
| 19 | 路径含中文/空格（如 `D:\我的工具\Work Lite\`） | 正常 | 手工 |
| 20 | 用旧版 4180 导出的 JSON 导入离线版 | 成功，`migratedFrom` 提示正确 | 手工 |

**记录要求**：每台机器记录 Chrome/Edge 版本号（`chrome://version`）、Windows 版本、是否企业策略/杀软干预。

### 12.3 若验收发现"页面白屏"

按此顺序定位（本报告已排除大部分可能）：
1. Console 若报 `CORS policy ... script` → `type="module"` 未剥离；
2. 若报 `Failed to load resource: file:///assets/...` → 绝对路径未改相对；
3. 若报 `SecurityError: IDBFactory` → IndexedDB 在 file:// 被拒（决定性问题）；
4. 若报 `pushState/replaceState` → 路由需改；
5. 若样式缺失 → `crossorigin` 未剥离或 CSS 路径错。

---

## 13. 风险与限制

| # | 风险 | 等级 | 影响 | 缓解 / 验证 |
| --- | --- | --- | --- | --- |
| R1 | `file://` 下 IndexedDB 被拒（版本/策略差异） | **高** | 方案根本不可行 | 阶段 0 探针；若失败则重新评估方案（改存储违反约束、本地服务违反约束） |
| R2 | `file://` 单一源桶：复制/多版本共用一份数据 | **高** | 用户误以为复制=备份；两版本互相改数据 | 使用说明强制声明；建议单目录；备份只认 JSON |
| R3 | 旧数据不会自动迁移 | 中 | 用户以为数据丢了 | 首屏说明 + 迁移三步 + 启动空库提示（可选） |
| R4 | Vite 强制 `type="module"`/`crossorigin` | 中 | 不改 HTML 必白屏 | `transformIndexHtml` 插件 + `verify-offline-dist` 断言 |
| R5 | `format:'iife'` 构建可能受限（Vite 版本行为） | 中 | 构建失败 | Phase 2 首件验证；备选 `vite-plugin-singlefile` |
| R6 | 依赖含 top-level await 会破坏 iife | 低 | 构建报错 | 构建即暴露；现有依赖经 es2022 构建正常 |
| R7 | `history.replaceState` 在 file:// 抛错 | 中 | 应用启动崩溃 | 阶段 0 探针；失败则授权改路由 |
| R8 | blob 下载被策略/杀软拦截 | 中 | 备份导出不可用 | 阶段 0 探针；兜底：救援页导出/复制到剪贴板 |
| R9 | 无 SW：无更新提示、无缓存兜底 | 低 | 升级靠手动覆盖 | 使用说明写明；版本号可在设置页看 schema |
| R10 | 单包 1.6 MB 首屏解析 | 低 | 首次打开略慢（本地磁盘） | 可接受；不改 UI |
| R11 | 企业策略/杀软阻止本地 HTML 运行 JS | 中 | 个别环境不可用 | 验收清单记录；说明"如被拦截请换浏览器/放行" |
| R12 | 路径含中文/空格 | 低 | 资源 404 | 验收项 19；建议交付目录用 ASCII 名 |
| R13 | Chrome/Edge 升级改变 file:// 策略 | 低 | 未来可能失效 | 锁版本说明 + 保留 HTTP 便携版作为兜底交付 |
| R14 | 用户双击后由默认浏览器（可能是 Firefox）打开 | 中 | Firefox 对 file:// 的存储策略更严（`privacy.file_unique_origin` 默认按文件隔离，IndexedDB/本地存储可能不可用或按文件路径隔离） | 使用说明写明"仅支持 Chrome/Edge"，并给"打开方式"步骤 |
| R15 | 与现有 4180 版并存造成混淆 | 中 | 两套数据 | 明确交付话术；可选增加"离线版"标识（需授权改 UI） |

**明确的能力损失**（相对 4180 便携版）：
- 失去 Service Worker 预缓存与"新版本可用"提示；
- 失去 PWA 安装（standalone 窗口）；
- 失去"固定 origin 即固定数据"的直觉（file:// 源更粗）；
- 无法使用浏览器"应用"模式（除非用户自己创建快捷方式加 `--app=file://...`，但那要命令行，属可选技巧）。

---

## 14. 建议实施阶段

| 阶段 | 内容 | 产出 | 前置 | 是否需要改源码 |
| --- | --- | --- | --- | --- |
| **0（先做）** | 探针实验：`file://` 下 IDB/持久化/源桶/`replaceState`/下载 | 5 项结果（Chrome + Edge 各一份） | 授权运行浏览器 | 否（探针在工程外） |
| 1 | 新增 `vite.config.offline.mts` + `classic-html-plugin` + `pwa-register-stub` | 能产出 `release-offline/`（单 JS + 单 CSS + 图标） | 阶段 0 通过 | 否 |
| 2 | `scripts/build-offline.mjs` + `verify-offline-dist.mjs` + `package.json` 脚本 | 一键构建 + 只读产物断言（无 module/crossorigin/绝对路径/sw） | 阶段 1 | 否 |
| 3 | 写 `使用说明.md`（数据位置、复制/移动语义、迁移三步、浏览器限制、备份） | 交付文档 | 阶段 1 | 否 |
| 4 | 验收矩阵 20 项（Chrome + Edge，含断网、移动、复制、旧数据导入） | 验收记录 + 截图 | 阶段 2/3 | 否 |
| 5 | 发布 `Work_Lite_Offline/`（index.html + assets + tools + 使用说明.md），保留 `release/` HTTP 版作为兜底 | 交付包 | 阶段 4 | 否 |

**阶段 1 的验收口径**（建议）：
- `release-offline/index.html` 中不出现 `type="module"`、`crossorigin`、`src="/`、`href="/`、`manifest`、`sw.js`；
- `release-offline/assets/` 只有 1 个 `.js` + 1 个 `.css`（图标在根/icons）；
- 文件总数 ≤ 15；
- 全目录 grep 无 `http://`/`https://` 资源引用（许可证注释除外）。

**不建议做的事**：
- 不建议在现有 `vite.config.ts` 上直接改 `base/format`（会同时改变 4180 便携版与 PWA 行为，且 iife 与 `manualChunks` 冲突）；
- 不建议为了"省事"引入单文件插件后再拆（先确定交付形态，再一次成型）；
- 不建议在阶段 0 之前写任何构建代码（唯一的 go/no-go 尚未验证）。

---

## 15. 最终结论

### PASS / CONDITIONAL PASS / FAIL

**CONDITIONAL PASS。**

- **可行**：交付形态（`index.html` + `assets/` + `使用说明.md`）、相对路径、无服务、无网络、可整体移动——全部可达成；业务代码与数据层原则上 0 改动；资源侧无远程依赖，不需要做本地化改造。
- **不可直接用现有产物**：`base:'./'` 是必要但不充分条件（三处独立失败原因，见 5.1），必须新建 IIFE 离线构建并改写 `index.html` 的脚本/样式标签。
- **条件**：
  1. 阶段 0 探针证明 Chrome 与 Edge 在 `file://` 下 IndexedDB 可用且持久（**决定性**）；
  2. 探针证明 `history.replaceState` 不抛错（否则需授权改路由）；
  3. 探针证明 blob 下载可用（否则需改备份导出路径）；
  4. 接受并书面告知"`file://` 单一源桶 = 复制文件夹不复制数据、旧 HTTP 数据需导出导入"；
  5. 仅承诺 Chrome / Edge（Firefox 默认对 file:// 采用按文件隔离源，不在支持范围）。
- **若条件 1 不成立**：在"零服务、零启动参数、Chrome/Edge、完整数据功能"四项约束同时成立的前提下，方案 B 判定为 **FAIL**，且没有合规替代路径（改存储=改数据模型；本地服务=违反核心要求；启动参数=违背双击即用）。

**本阶段到此停止，等待审阅与授权。未修改任何工程文件。**

---

## 附录 A · 本次核实清单

**读取的文件**：`vite.config.ts`（全文）、`index.html`（源码与 `dist` 两版）、`src/main.tsx`、`src/App.tsx`、`src/app/pwa.ts`、`src/app/pwa-state.ts`、`src/components/PwaPrompt.tsx`、`src/lib/id.ts`、`src/lib/download.ts`、`src/styles/global.css`（头部）、`public/tools/rescue-export.html`（头部与关键 API）、`dist/index.html`、`dist/assets/index-*.css`、`dist` 目录清单与体积。

**只读元数据/依赖**：`@remix-run/router@1.23.4` 的 `createHashHistory`/`getUrlBasedHistory` 实现；`react-router-dom@6.30.6`；`vite@6.4.6` 的 `toScriptTag` 与 `inlineDynamicImports` 计算逻辑。

**grep 覆盖**：`fetch(`、`XMLHttpRequest`、`localStorage`、`sessionStorage`、`Notification`、`clipboard`、`new Worker`、`serviceWorker`、`navigator.storage`、`crypto.subtle`、`FileReader`、`WebSocket`、`caches.`、`import(`、`URL.createObjectURL`、`@font-face`、`url(`、`http(s)://`。

**外部资料（仅作旁证，非本项目事实）**：

- Chromium 源码中的 IndexedDB 测试数据目录以 `file__0.indexeddb.leveldb` 命名，说明 Chromium 对 `file://` 源有独立的 IndexedDB 存储桶：[chromium/src content/test/data/indexeddb](https://chromium.googlesource.com/chromium/src/+/884a9b662680278cc4c75e792fd038f155e3cce2/content/test/data/indexeddb/crbug899446/file__0.indexeddb.leveldb/LOG)
- Chromium 变更说明记录 "file:// is always treated as SecureContext. file:// is not a unique origin. The origin string is 'file://'"：[chromium/src CL 4de1175](https://chromium.googlesource.com/chromium/src/+/4de117544debac896ba8205f8835ba9ed484a4d3)
- IndexedDB 规范讨论指出：`IDBFactory` 的 `open`/`deleteDatabase` 在 **opaque origin** 上抛 `SecurityError`（这解释了为什么 Firefox 默认按文件隔离源时不可用，也解释了部分报错案例）：[w3c/IndexedDB issue #240](https://lists.w3.org/Archives/Public/public-webapps-github/2018Nov/0541.html)
- 典型报错案例（多为 Service Worker 场景，SW 在 file:// 不可注册，与 IndexedDB 本身无关）：[Stack Overflow 42805775](https://stackoverflow.com/questions/42805775/access-to-the-indexed-database-api-is-denied-in-this-context)
- ES Module 在 file:// 下被 CORS 拦截（与本次 `dist` 现象一致）：[MDN 安全上下文](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts) 及同类问题记录

> 上述外部资料只用于解释机制；**Chrome/Edge 在目标机器上的真实行为必须以阶段 0 探针结果为准**，本报告不把外部资料当作本项目已验证事实。

## 附录 B · 阶段 0 探针页建议内容（供授权后使用，当前未创建）

```html
<!doctype html><meta charset="utf-8"><title>file:// 探针</title>
<pre id="out">running…</pre>
<script>
const log = (s) => { document.getElementById('out').textContent += '\n' + s; };
(async () => {
  log('protocol=' + location.protocol + ' origin=' + location.origin);
  // 1) IndexedDB 建库/写/读
  const req = indexedDB.open('wl-probe', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('kv');
  req.onerror = () => log('IDB ERROR: ' + (req.error && req.error.name) + ' ' + (req.error && req.error.message));
  req.onsuccess = () => {
    const db = req.result;
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(new Date().toISOString(), 'stamp');
    tx.oncomplete = () => {
      const r = db.transaction('kv').objectStore('kv').get('stamp');
      r.onsuccess = () => log('IDB OK, stamp=' + r.result);
    };
  };
  // 2) history
  try { history.replaceState({ p: 1 }, ''); log('replaceState OK'); }
  catch (e) { log('replaceState FAIL: ' + e.name + ' ' + e.message); }
  try { history.pushState({ p: 2 }, '', location.href + '#/x'); log('pushState OK'); }
  catch (e) { log('pushState FAIL: ' + e.name + ' ' + e.message); }
  // 3) 下载
  try {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['probe'], { type: 'text/plain' }));
    a.download = 'probe.txt'; document.body.appendChild(a); a.click(); a.remove();
    log('download triggered');
  } catch (e) { log('download FAIL: ' + e.name); }
  // 4) 数据库列表
  if (indexedDB.databases) {
    const dbs = await indexedDB.databases();
    log('databases: ' + dbs.map((d) => d.name + '@' + d.version).join(', '));
  }
})();
</script>
```

判定：`IDB OK` + 关闭重开仍 `IDB OK` + 复制到另一目录仍 `IDB OK` → 通过；任何 `IDB ERROR: SecurityError` → 不通过。
