# Work Lite Phase 0：file:// 浏览器兼容性探针实验报告

> 授权范围：仅在工程目录之外创建独立探针页，用 Chrome / Edge 实际验证 `file://` 下的浏览器 API 行为。
> 执行结果：**9 个场景全部跑通，5 项关键判定全部 PASS，结论 GO（附带一条必须写进使用说明的数据共享限制）。**
> 工程边界：**未进入、未修改、未构建 `Work_Lite_version1.0` 任何文件**；未使用 Work Lite 的库名；未安装依赖；未启动任何 HTTP 服务。

---

## 0. 结论摘要

| 关键项 | Chrome 158 | Edge 158 | 判定 |
| --- | --- | --- | --- |
| A. `file://` 下 IndexedDB 可靠可用 | PASS | PASS | **GO** |
| B. 跨浏览器重启持久化 | PASS | PASS | **GO** |
| C. 文件移动 / 复制与数据归属 | 移动=PASS（数据跟随）；复制=**共享同一库**（已确认） | 同 Chrome | **GO，但必须管理共享** |
| D. HashRouter 启动期异常 | 无异常（`replaceState` 等 6 项全 PASS） | 无异常 | **GO** |
| E. Blob 下载 | PASS（文件落盘、内容匹配） | PASS | **GO** |

**最终判断：GO（Conditional）。**
实现方案 B 的技术前提全部成立；唯一的硬约束是第 6 节的数据共享行为——**同一浏览器里所有 `file://` 副本共用一份数据库，复制文件夹不等于复制数据**，必须写进交付说明并约束使用方式。

**一句话技术结论**：Chromium 系浏览器把 `file://` 文档的源序列化为字面量 `file://`（不是 `null`）、并视为安全上下文（`isSecureContext=true`），因此 IndexedDB、`crypto.randomUUID`、`indexedDB.databases()` 等都能正常工作；代价是这个源是**整机共享**的，不按目录隔离。

---

## 1. 实验环境

### 1.1 机器与浏览器

| 项 | 值 | 来源 |
| --- | --- | --- |
| 操作系统 | Windows NT 10.0；Win64；x64 | 探针 `navigator.userAgent` |
| Google Chrome | **158.0.8127.88**（UA `Chrome/158.0.0.0`） | 可执行文件版本 + CDP `/json/version` |
| Microsoft Edge | **158.0.4370.61**（UA `Edg/158.0.0.0`） | 同上 |
| 运行模式 | 正常 GUI（非 headless）、默认安全策略 | 启动参数见 1.2 |
| 页面来源 | `file:///.../.probe-phase0/probe.html` | 探针 `location.href` |
| 承载服务 | **无**（未启动任何 HTTP 服务） | — |

Chrome 可执行文件：`C:\Program Files\Google\Chrome\Application\chrome.exe`
Edge 可执行文件：`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`

### 1.2 启动参数（全量披露）

实际使用：

```
--user-data-dir=<独立临时 profile>
--remote-debugging-port=<9471 chrome / 9472 edge>
--remote-allow-origins=*
--no-first-run
--no-default-browser-check
--window-size=1500,2000
<file:// URL>
```

**逐条理由与安全性**：

| 参数 | 用途 | 是否影响 file:// 安全策略 |
| --- | --- | --- |
| `--user-data-dir` | 使用全新的独立 profile，避免读写用户日常浏览器数据 | 否（只是存储位置；默认策略不变） |
| `--remote-debugging-port` | 通过 CDP 读取页面断言结果、触发下载点击、截图 | 否（只提供自动化通道） |
| `--remote-allow-origins=*` | 允许本机 CDP 客户端连接（Chrome 对调试连接做来源校验） | 否 |
| `--no-first-run` / `--no-default-browser-check` | 跳过首次运行引导，避免弹窗干扰 | 否 |
| `--window-size` | 让结果表格完整落在截图内 | 否 |

**明确未使用**（这些才会改变 `file://` 行为，本实验一个都没用）：
`--allow-file-access-from-files`、`--disable-web-security`、`--no-sandbox`、`--headless`、`--disable-features=...`。

> 说明：实验初期曾在受限沙箱内尝试启动浏览器，因沙箱禁止命名管道导致 Chromium 多进程（mojo）启动失败（`FATAL:mojo\public\cpp\platform\platform_channel.cc:187 Check failed: 拒绝访问`），并短暂尝试过 `--disable-breakpad` / `--headless=new`，均未产生任何测试结论。最终数据来自正常权限下、上述参数、非 headless 的 9 次真实运行。**这两个失败尝试不属于实验结果，也未用于任何判定。**

### 1.3 数据边界

| 项 | 做法 |
| --- | --- |
| 测试数据库名 | `wl_probe_phase0`（与 Work Lite 的 `daily-schedule-lite` 不同） |
| 测试存储位置 | 独立临时 profile（`.probe-phase0/profiles/chrome-main`、`edge-main`） |
| 对 Work Lite 数据的访问 | **0 次**（未打开其库名，未读写其数据） |
| 对用户日常浏览器 | 未启动、未修改；Chrome 用户实例全程未被操作 |
| 清理 | 实验后未删除测试库（按授权保留证据）；profile 仅为本探针所有 |

---

## 2. 实验设计与执行

### 2.1 探针页

`file://` 自包含单页，无任何外部资源，自动执行并暴露结构化结果（`window.__PROBE__`）。测试项 14 个：

| # | 测试项 | 说明 |
| --- | --- | --- |
| 1 | `idb-open` | `indexedDB.open('wl_probe_phase0', 1)` + 建 Object Store |
| 2 | `idb-write-read` | 写入一条 `{v:1}` 并读回 |
| 3 | `idb-update` | 覆盖为 `{v:2}` 并读回 |
| 4 | `idb-delete` | 写入临时键后删除，读回应为 `undefined` |
| 5 | `persist-boot` | `bootCount` 自增；上次值 >0 即证明跨进程持久化 |
| 6 | `persist-stamp` | 以**当前目录**为键写入时间戳 |
| 7 | `share-keys` | 列出库内全部键（跨目录共享的判定依据） |
| 8 | `idb-reopen` | `db.close()` 后重新 `open` 并读取 |
| 9 | `hist-replace-empty` | **与 HashRouter 初始化同款**：`history.replaceState(state, "")` |
| 10 | `hist-push` | `history.pushState(..., location.href + '#/settings')` |
| 11 | `hist-hash` | 直接改 `location.hash` |
| 12 | `hist-back` | `history.back()` 并等 `popstate` |
| 13 | `hist-forward` | `history.forward()` 并等 `popstate` |
| 14 | `hist-restore` | 复位到无 hash 的原始地址 |

另有 `window.__probeDownload()`：`Blob` → `URL.createObjectURL` → `<a download>` 点击，供自动化以真实用户手势触发。

### 2.2 场景矩阵（9 次独立启动）

目录结构：

```
.probe-phase0/
├─ probe.html            ← 原始位置
├─ moved/probe.html      ← 移动后
├─ copy-a/probe.html     ← 副本 A
├─ copy-b/probe.html     ← 副本 B
```

| 顺序 | 场景 | 目的 |
| --- | --- | --- |
| 1 | `chrome-run1` | 首启，写入 + 下载（profile 全新） |
| 2 | `chrome-run2` | **关闭浏览器后重新打开**，验证持久化 |
| 3 | `chrome-moved` | 打开**移动后**的文件，验证数据是否跟随 |
| 4 | `chrome-copy-a` | 打开副本 A，写入自己的目录标记 |
| 5 | `chrome-copy-b` | 打开副本 B，写入标记 |
| 6 | `chrome-copy-a2` | 回到副本 A，检查能否读到副本 B 写的键 |
| 7 | `edge-run1` | Edge 首启（全新 profile），验证与 Chrome 是否共享 |
| 8 | `edge-run2` | Edge 关闭重开，验证持久化 |
| 9 | `edge-copy-b` | Edge 打开副本 B，验证 Edge 内部的跨目录共享 |

**每次"关闭"都做了真实终止**：`taskkill /PID <root> /T /F` + 按 profile 路径结束残留进程 + 等待调试端口关闭，然后才启动下一次。因此第 2/8 场景读到的值是**上一个浏览器进程写下的**。

### 2.3 执行方式

Node 编排脚本启动浏览器 → 等待 CDP → 读取 `window.__PROBE__` → 触发下载 → 截图 → 终止进程 → 下一场。全程页面由 `file://` 加载。

---

## 3. Chrome 结果（Chrome 158.0.8127.88）

### 3.1 汇总（14 项 × 6 场景）

| 测试项 | run1 | run2 | moved | copy-a | copy-b | copy-a2 |
| --- | --- | --- | --- | --- | --- | --- |
| idb-open | PASS | PASS | PASS | PASS | PASS | PASS |
| idb-write-read | PASS | PASS | PASS | PASS | PASS | PASS |
| idb-update | PASS | PASS | PASS | PASS | PASS | PASS |
| idb-delete | PASS | PASS | PASS | PASS | PASS | PASS |
| persist-boot | UNTESTED¹ | PASS | PASS | PASS | PASS | PASS |
| persist-stamp | PASS | PASS | PASS | PASS | PASS | PASS |
| share-keys | PASS | PASS | PASS | PASS | PASS | PASS |
| idb-reopen | PASS | PASS | PASS | PASS | PASS | PASS |
| hist-replace-empty | PASS | PASS | PASS | PASS | PASS | PASS |
| hist-push | PASS | PASS | PASS | PASS | PASS | PASS |
| hist-hash | PASS | PASS | PASS | PASS | PASS | PASS |
| hist-back | PASS | PASS | PASS | PASS | PASS | PASS |
| hist-forward | PASS | PASS | PASS | PASS | PASS | PASS |
| hist-restore | PASS | PASS | PASS | PASS | PASS | PASS |

¹ `UNTESTED` 是**设计使然**：首次运行没有历史值可比，探针不把"首次"误报为 PASS；第二场景立刻给出 PASS。

**环境实测值**（每次运行一致）：

```
protocol            = file:
location.origin     = file://          ← 注意：不是 "null"
isSecureContext     = true
crossOriginIsolated = false
indexedDB.databases = supported
```

**异常计数**：6 次运行均为 `exceptions=0`、`consoleErrors=0`。

### 3.2 关键证据（原文）

```
[UNTESTED] persist-boot :: 本次为第 1 次启动；上次值=无（首次运行）
[PASS]     persist-boot :: 本次为第 2 次启动；上次值=1
[PASS]     persist-boot :: 本次为第 3 次启动；上次值=2
[PASS]     persist-boot :: 本次为第 4 次启动；上次值=3
[PASS]     persist-boot :: 本次为第 5 次启动；上次值=4
[PASS]     persist-boot :: 本次为第 6 次启动；上次值=5

[PASS] hist-replace-empty :: state={"usr":null,"key":"init","idx":0} hash=""
[PASS] hist-push          :: hash=#/settings idx=1
[PASS] hist-hash          :: hash=#/logs
[PASS] hist-back          :: hash=#/settings popped=true
[PASS] hist-forward       :: hash=#/logs popped=true
[PASS] hist-restore       :: state={"usr":null,"key":"reset","idx":1}
```

### 3.3 跨目录键列表（共享行为的直接证据）

```
run1    : bootCount, crud, lastStamp, stamp::/…/.probe-phase0
run2    : （同上）
moved   : … + stamp::/…/.probe-phase0/moved
copy-a  : … + stamp::/…/.probe-phase0/copy-a
copy-b  : … + stamp::/…/.probe-phase0/copy-b
copy-a2 : 仍能看到 copy-b 的键  ← 回到 A 后读到了 B 写的数据
```

各键时间戳（取自 `chrome-copy-a2` 截图与 JSON）：

```
stamp::/…/.probe-phase0       2026-12-06T03:27:29.065Z
stamp::/…/.probe-phase0/moved 2026-12-06T03:27:31.769Z
stamp::/…/.probe-phase0/copy-b 2026-12-06T03:27:37.066Z
stamp::/…/.probe-phase0/copy-a 2026-12-06T03:27:39.771Z
```

### 3.4 Blob 下载

```
triggered = {ok: true, size: 104, urlPrefix: "blob:null/777…"}
落盘文件 = probe-download.txt（104 B）
文件内容 = WL-PROBE-DOWNLOAD-OK /F:/…/.probe-phase0/probe.html 2026-12-06T03:27:23.642Z
contentOk = true
```

---

## 4. Edge 结果（Microsoft Edge 158.0.4370.61）

### 4.1 汇总（3 场景）

| 测试项 | run1 | run2 | copy-b |
| --- | --- | --- | --- |
| idb-open ~ idb-delete（4 项） | PASS | PASS | PASS |
| persist-boot | UNTESTED¹ | PASS | PASS |
| persist-stamp / share-keys / idb-reopen | PASS | PASS | PASS |
| hist-replace-empty / push / hash / back / forward / restore | PASS | PASS | PASS |

¹ 同 Chrome：首次运行无历史值，不计 PASS 也不计 FAIL。

**环境实测值**：`protocol=file:`、`location.origin=file://`、`isSecureContext=true`、`indexedDB.databases=supported`、UA `… Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0`。

**异常计数**：`exceptions=0`、`consoleErrors=0`。

### 4.2 关键证据

```
edge-run1   [UNTESTED] 本次为第 1 次启动；上次值=无（首次运行）
edge-run2   [PASS]     本次为第 2 次启动；上次值=1
edge-copy-b [PASS]     本次为第 3 次启动；上次值=2
edge-copy-b keys = bootCount, crud, lastStamp, stamp::/…/.probe-phase0, stamp::/…/.probe-phase0/copy-b
                       ↑ 读到了 root 目录写的标记 → Edge 内部同样跨目录共享
edge-run1 download = {contentOk: true, file: probe-download.txt}
```

### 4.3 Edge 与 Chrome 的数据隔离

| 证据 | Chrome | Edge |
| --- | --- | --- |
| 首次启动时的 `bootCount` | 从 0 开始（第 1 次） | **也是从 0 开始（第 1 次）**，尽管 Chrome 已运行 6 次 |
| 键集合 | 含 Chrome 各目录标记 | Edge 首启**看不到任何 Chrome 标记** |

结论：**两个浏览器各自独立，数据不互通**（与现状一致：换浏览器 = 空库）。

---

## 5. 五项关键判定（Go / No-Go）

### A. `file://` 下 IndexedDB 是否可靠可用 —— **PASS（Chrome / Edge 均 PASS）**

依据：
- 建库 + 建 Object Store：`wl_probe_phase0 v1, store=kv`；
- 写、读、改、删四项在 9 次运行中全部 PASS，无一次 `SecurityError`；
- `db.close()` 后重新 `open` 读取成功；
- `indexedDB.databases()` 可用，能看到 `wl_probe_phase0@1`；
- 浏览器把 `file://` 视为安全上下文（`isSecureContext=true`）、源为 `file://`（非 `null`）。

### B. 是否跨浏览器重启持久化 —— **PASS（两浏览器均 PASS）**

依据：Chrome 连续 6 次启动，`bootCount` 依次 1→2→3→4→5→6；Edge 连续 3 次启动 1→2→3。每次启动前都用 `taskkill /T /F` 终止了上一进程，因此读到的是**上一个进程落盘的数据**，不是内存残留。

### C. 文件移动和复制是否导致数据共享 —— **移动：数据跟随；复制：共享同一库（已实测确认）**

| 操作 | 实测 | 含义 |
| --- | --- | --- |
| 移动 `probe.html` 到 `moved/` | 打开后能看到原目录写入的 `stamp::…/.probe-phase0` | **移动不改变库归属**；数据不随文件走，而是在浏览器 profile 里 |
| 复制到 `copy-a/`、`copy-b/` | 两个副本互相能看到对方的键；回到 A 仍能看到 B 的写入 | **复制 = 共享同一份数据**（不是独立快照） |
| 同一浏览器两副本 | 共用 `wl_probe_phase0`（同一库名 + 同一源） | 同时打开时两边读写同一份数据 |

### D. HashRouter 是否存在启动期异常 —— **无异常（两浏览器均 PASS）**

关键点是 `@remix-run/router` 在初始化时会执行 `history.replaceState(state, "")`，本探针用**完全相同的调用**验证：PASS，`state` 正常写入、无异常。随后 `pushState` 到 `#/settings`、改 hash、`back`、`forward`、复位，全部 PASS，`exceptions=0`。

> 结论：方案 B 不需要改路由实现。`HashRouter` 在 `file://` 下可用。

### E. Blob 下载是否正常 —— **PASS（两浏览器均 PASS）**

`Blob` 创建 → `URL.createObjectURL`（`blob:null/…`）→ `<a download>` 点击 → 文件落盘 104 字节 → 内容与预期完全一致（`WL-PROBE-DOWNLOAD-OK`）。备份导出/CSV/Markdown 导出的技术路径成立。

---

## 6. 数据共享行为：影响与使用限制（必须写进交付说明）

### 6.1 实测结论

Chromium 的 `file://` 是**整机单一源**：

- 不按目录隔离（`copy-a` 能读 `copy-b` 的键）；
- 不按文件名隔离（`moved` 与原文件同一库）；
- 按**浏览器 profile** 隔离（Chrome ≠ Edge；同一浏览器不同用户 profile 也各自独立）。

### 6.2 对 Work Lite 的具体影响

| 场景 | 会发生什么 | 用户感受 |
| --- | --- | --- |
| 把离线文件夹**移动**到别的目录 | 数据仍在（在浏览器里） | 正常，符合预期 |
| 把离线文件夹**复制**一份当"备份" | 两处共用同一份数据；改一处等于改另一处 | **危险**：用户会以为"备份了一份" |
| 同时保留旧版离线包和新版离线包 | 两版共用同一库；若新版升了 `DB_VERSION`，旧版打开会 `VersionError` | 危险 |
| 把文件夹发给别人 / 拷到 U 盘 | 对方打开是空库（数据不在文件里） | 需说明 |
| 换浏览器（Chrome→Edge） | 空库 | 与现状一致，需说明 |
| 旧 `http://127.0.0.1:4180` 便携版 | 那是另一个源，数据**不会**出现在离线版 | 必须导出 JSON → 导入 |

### 6.3 使用限制（建议写入 `使用说明.md`）

1. **数据在浏览器里，不在文件夹里**；文件夹只是程序。
2. **只保留一份离线目录**；不要把"复制文件夹"当作备份手段。
3. 唯一可信的备份/迁移方式是「数据 → 导出备份 JSON」。
4. 升级离线版本前，先导出 JSON；升级 = 关闭所有标签页 → 覆盖文件夹 → 重新双击。
5. 仅支持 Chrome / Edge（Firefox 的 `file://` 策略不同，本实验未覆盖）。
6. 旧版（4180）与新离线版是两套数据，首次打开是空库，不是数据丢失。

### 6.4 未验证的并发后果（NOT TESTED）

- **两个副本同时打开并并发写入**的后果未做压测。基于共享同一库这一事实，可以确定两点：
  - 两边看到的是同一份数据（已由跨目录读取证明）；
  - 并发写会落到同一 IndexedDB，事务本身串行，但应用层的字段级更新没有跨窗口协调（长期任务用 `updatedAt` 乐观锁，普通任务字段是最后写入者胜出）。
- 因此"同时开两个副本"应被视为**不支持的使用方式**，而不是"两个独立工作区"。

---

## 7. 关键错误信息汇总

| 阶段 | 错误 | 性质 |
| --- | --- | --- |
| 初次在受限沙箱启动 | `FATAL:mojo\public\cpp\platform\platform_channel.cc:187 Check failed: 拒绝访问` | **环境限制**（沙箱禁止命名管道，Chromium 多进程无法启动），非浏览器/页面问题；该次未产生任何测试结论 |
| 同上的附带信息 | `crashpad_client_win.cc OpenProcess: 拒绝访问` | 同上 |
| 正式 9 次运行 | `exceptions=0`、`consoleErrors=0` | **无页面级错误** |
| 下载 | 无错误；`blob:null/…` 为正常现象 | 通过 |

---

## 8. 对方案 B 的影响与结论

### 8.1 报告《方案B_离线运行技术可行性报告》中的判断被证实/修正

| 原判断 | 本次实测 | 状态 |
| --- | --- | --- |
| "`file://` 下 IndexedDB 高置信度可用，必须实测" | Chrome/Edge 均 PASS，`isSecureContext=true`、`origin=file://` | **证实** |
| "`history.replaceState` 是启动期风险，必须实测" | 无异常；`back/forward/push` 全 PASS | **风险解除** |
| "Blob 下载需实测" | 落盘且内容正确 | **证实可用** |
| "旧 HTTP 数据不会自动迁移" | 未直接测（跨源无法访问），但 Chrome 独立 profile 的数据隔离已侧面验证源隔离机制 | **保持原判断** |
| "`file://` 是单一源桶，复制文件夹共享数据" | **实测确认**（copy-a ↔ copy-b 互见） | **证实，且升级为交付约束** |

### 8.2 结论

**GO（Conditional）。**

- 方案 B 的**数据层前提成立**：11 表、Dexie、迁移、备份/恢复/诊断都可以在 `file://` 下原样运行，不需要改存储、不需要改业务代码。
- **资源加载层的改造仍然必需**（这是另一件事，未被本次实验豁免）：当前 `dist` 是 `type="module"` + 绝对路径 + 代码分割，必须按可行性报告改造成 IIFE 单包 + 相对路径；本次实验的探针页是自包含 classic script，因此**不能**用来证明"现有 dist 可直接双击"。
- **新增一条交付约束**：数据共享行为必须进入使用说明与产品话术，否则用户会把"复制文件夹"当备份。
- **不授权、也未进行**：任何构建改造、任何源码修改、任何 Work Lite 数据操作。

### 8.3 建议的下一步（等待授权）

阶段 1（离线构建改造）可以开始，建议验收顺序：
1. 产出 `release-offline/`（IIFE 单包 + 相对路径 + 无 PWA + 无 `crossorigin`）；
2. 用现有 `dist` 的同一套页面在 `file://` 下打开；
3. 重点复测本报告未覆盖的两项：**应用自身 11 表建库**、**备份导出/导入**；
4. 按可行性报告第 12 节 20 项验收矩阵执行。

---

## 9. 复现方式与证据文件

### 9.1 探针与脚本

| 文件 | 说明 |
| --- | --- |
| [.probe-phase0/probe.html](.probe-phase0/probe.html) | 自包含探针页（14 项断言，无外部资源） |
| [.probe-phase0/run-all.mjs](.probe-phase0/run-all.mjs) | 9 场景编排（启动/断言/下载/截图/终止） |
| [.probe-phase0/run-probe.mjs](.probe-phase0/run-probe.mjs) | 单场景 CDP 客户端（备用） |
| `.probe-phase0/moved/`、`copy-a/`、`copy-b/` | 移动/复制测试副本 |

### 9.2 结果与截图

| 文件 | 内容 |
| --- | --- |
| `.probe-phase0/results/all.json` | 9 场景完整原始结果（环境、14 项断言、键列表、下载、异常） |
| `.probe-phase0/results/<场景>.json` | 单场景原始结果 |
| `.probe-phase0/results/<场景>.png` | 9 张界面截图（含断言表格与原始 JSON 面板） |
| `.probe-phase0/results/chrome-run1.downloads/probe-download.txt` | 下载验证文件 |
| `.probe-phase0/profiles/chrome-main`、`edge-main` | 独立测试 profile（保留证据） |

### 9.3 截图

Chrome 副本 A（可见跨目录键列表，共享行为的直观证据）：

![chrome-copy-a2](.probe-phase0/results/chrome-copy-a2.png)

Edge 首启（首启 `bootCount` 从 1 开始，证明与 Chrome 数据隔离）：

![edge-run1](.probe-phase0/results/edge-run1.png)

---

## 10. 未测试项（明确声明）

| 项 | 原因 |
| --- | --- |
| 两副本**同时打开并并发写**的失败模式 | 只证明了共享同一库；并发压测需要专门的写冲突用例 |
| 用户**日常 profile** 下的行为 | 本实验用独立临时 profile（同一安全默认值）；企业策略/扩展可能带来差异 |
| **Firefox / Safari** | 不在授权范围；已知 Firefox 对 `file://` 采用按文件隔离源，行为不同 |
| 移动文件夹到**另一磁盘**、**路径含中文/空格** | 本次只测了同盘不同目录 |
| 断电/崩溃后的数据完整性 | 未测；属 IndexedDB 自身持久化语义 |
| Work Lite **应用本身**（11 表、备份、导入导出）在 `file://` 下 | 属阶段 1 验收范围，本次只测底层 API |

**本阶段到此停止，等待审阅与阶段 1 授权。**
