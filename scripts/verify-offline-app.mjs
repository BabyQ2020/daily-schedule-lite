/**
 * 离线版应用级验收（真实浏览器，file://）。
 *
 * 三个阶段：
 *   main      首启 → 11 表 → 新建/修改/删除任务 → 新建长期任务 → 导出备份
 *   import    全新浏览器配置 → 导入备份 → 逐表比对
 *   persist   重新打开同一配置 → 数据仍在
 *
 * 用法：
 *   node scripts/verify-offline-app.mjs --browser=chrome --app=<index.html>
 *        --profile=<dir> --phase=main --out=<json> --shot=<png> --downloads=<dir>
 *
 * 约束：不启动任何 HTTP 服务；页面始终由 file:// 加载；不改浏览器安全设置。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const args = Object.fromEntries(
  process.argv.slice(2).map((item) => {
    const [k, ...rest] = item.replace(/^--/, '').split('=');
    return [k, rest.join('=') || '1'];
  }),
);

const BROWSER = args.browser || 'chrome';
const APP = args.app;
const PROFILE = args.profile;
const PHASE = args.phase || 'main';
const OUT = args.out || 'verify-result.json';
const SHOT = args.shot || '';
const DOWNLOADS = args.downloads || '';
const BACKUP_IN = args['backup-in'] || '';
const BACKUP_OUT = args['backup-out'] || '';
const PORT = Number(args.port || (BROWSER === 'chrome' ? 9481 : 9482));

const EXE =
  BROWSER === 'edge'
    ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
    : 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function record(id, name, ok, detail) {
  results.push({ id, name, status: ok === null ? 'NOT TESTED' : ok ? 'PASS' : 'FAIL', detail: detail == null ? '' : String(detail) });
  console.log(`  [${ok === null ? 'SKIP' : ok ? 'PASS' : 'FAIL'}] ${id} ${name} :: ${detail ?? ''}`);
}

function killTree(pid) {
  try {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {
    /* ignore */
  }
}
function killProfile() {
  // 只结束浏览器进程；绝不能匹配到调用方（pwsh / 本脚本）自身的命令行
  const ps = `Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'chrome.exe' -or $_.Name -eq 'msedge.exe') -and $_.CommandLine -and $_.CommandLine.Contains('${PROFILE.replace(/'/g, "''")}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'ignore' });
}

function createClient(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let nextId = 1;
  const pending = new Map();
  const consoleLines = [];
  const exceptions = [];
  const requests = [];
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
      else resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled') {
      consoleLines.push({
        type: msg.params.type,
        text: (msg.params.args || []).map((a) => (a.value !== undefined ? String(a.value) : a.description || a.type)).join(' '),
      });
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      exceptions.push({ text: d.text, description: d.exception && d.exception.description });
    }
    if (msg.method === 'Network.requestWillBeSent') requests.push(msg.params.request.url);
  });
  const opened = new Promise((resolve, reject) => {
    ws.addEventListener('open', () => resolve());
    ws.addEventListener('error', (e) => reject(new Error('WebSocket error: ' + (e.message || ''))));
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return { ws, opened, send, consoleLines, exceptions, requests };
}

async function main() {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.mkdirSync(PROFILE, { recursive: true });
  if (DOWNLOADS) fs.mkdirSync(DOWNLOADS, { recursive: true });

  const url = 'file:///' + APP.replace(/\\/g, '/').replace(/^\//, '');
  const child = spawn(
    EXE,
    [
      `--user-data-dir=${PROFILE}`,
      `--remote-debugging-port=${PORT}`,
      '--remote-allow-origins=*',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1500,2000',
      url,
    ],
    { stdio: 'ignore', detached: false },
  );

  const payload = { browser: BROWSER, phase: PHASE, url, results };
  try {
    // 等 CDP
    let version = null;
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
        if (res.ok) {
          version = await res.json();
          break;
        }
      } catch {
        /* not ready */
      }
      await sleep(250);
    }
    if (!version) throw new Error('CDP 未就绪');
    payload.browserVersion = version.Browser;

    const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!page) throw new Error('没有 page target');
    const client = createClient(page.webSocketDebuggerUrl);
    await client.opened;
    await client.send('Page.enable');
    await client.send('Runtime.enable');
    await client.send('Network.enable');
    if (DOWNLOADS) {
      for (const m of ['Page.setDownloadBehavior', 'Browser.setDownloadBehavior']) {
        try {
          await client.send(m, { behavior: 'allow', downloadPath: path.resolve(DOWNLOADS) });
        } catch {
          /* ignore */
        }
      }
    }

    const evaluate = async (expression, opts = {}) => {
      const r = await client.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
        ...opts,
      });
      if (r && r.exceptionDetails) {
        throw new Error('页面执行异常：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      }
      return r && r.result ? r.result.value : undefined;
    };
    const waitFor = async (expression, timeout = 15000, label = '') => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        try {
          if (await evaluate(`!!(${expression})`)) return true;
        } catch {
          /* retry */
        }
        await sleep(200);
      }
      throw new Error('等待超时：' + (label || expression));
    };
    const text = async (expression) => evaluate(`(${expression}) ?? null`);
    const click = async (expression) => evaluate(`(() => { const el = ${expression}; if (!el) return false; el.click(); return true; })()`);
    const focusEl = async (selector) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.focus(); return true; })()`);
    const typeText = async (value) => {
      await client.send('Input.insertText', { text: value });
    };
    const pressEnter = async () => {
      for (const type of ['keyDown', 'keyUp']) {
        await client.send('Input.dispatchKeyEvent', {
          type,
          key: 'Enter',
          code: 'Enter',
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
        });
      }
    };
    const idb = async (script) =>
      evaluate(`new Promise((resolve) => { const req = indexedDB.open('daily-schedule-lite');
        req.onerror = () => resolve({ error: String(req.error) });
        req.onsuccess = () => { const db = req.result; try { ${script} } catch (e) { db.close(); resolve({ error: String(e) }); } };
      })`);

    // 可选：断网模拟——屏蔽全部 http(s) 请求（file:// 不受影响），证明"完全离线可用"。
    // 不使用 Network.emulateNetworkConditions(offline) 的原因：Edge 在 offline 模式下会连带影响
    // 页面重载（与 file:// 是否可用无关），会掩盖真实结论。
    if (args.offline === '1') {
      await client.send('Network.setBlockedURLs', { urls: ['http://*', 'https://*'] });
      await client.send('Page.reload', { ignoreCache: false });
      await sleep(600);
    }

    // antd 会在两个汉字之间插入空格（如「移 入」「数 据」），文本匹配统一去空白
    await evaluate(`window.__norm = (s) => String(s || '').replace(/\\s+/g, ''); true`);

    // ---------- 通用：启动 ----------
    await waitFor(
      `document.querySelector('h1') && document.querySelector('h1').textContent.trim() === '日程' && document.querySelector('.schedule-board')`,
      20000,
      '应用首页渲染',
    );
    record('boot', '双击 index.html 启动（首页渲染）', true, 'h1=日程，.schedule-board 存在');
    if (args.offline === '1') {
      record('offline', '屏蔽全部 http(s) 请求后仍正常启动', true, 'CDP Network.setBlockedURLs http://* https://* 后刷新');
    }

    const protocol = await text(`location.protocol`);
    record('protocol', '页面来源为 file://', protocol === 'file:', `location.protocol=${protocol}`);

    // ---------- 11 张表 ----------
    const tableInfo = await idb(`const names = [...db.objectStoreNames];
        const out = { version: db.version, names: names.sort() };
        const tx = db.transaction(names, 'readonly'); const counts = {}; let left = names.length;
        names.forEach((n) => { const r = tx.objectStore(n).count(); r.onsuccess = () => { counts[n] = r.result; if (--left === 0) { db.close(); out.counts = counts; resolve(out); } }; r.onerror = () => { counts[n] = 'ERR'; if (--left === 0) { db.close(); out.counts = counts; resolve(out); } }; });
        if (names.length === 0) { db.close(); resolve(out); }`);
    const EXPECTED = [
      'dailyPlans',
      'longTaskExceptions',
      'longTaskRuleVersions',
      'longTasks',
      'meta',
      'projects',
      'reports',
      'settings',
      'tags',
      'tasks',
      'workLogs',
    ];
    const tablesOk =
      tableInfo &&
      !tableInfo.error &&
      tableInfo.names.length === 11 &&
      EXPECTED.every((n) => tableInfo.names.includes(n));
    record('tables', 'IndexedDB 11 张表初始化', Boolean(tablesOk), JSON.stringify(tableInfo));
    payload.tableInfo = tableInfo;

    // ---------- 阶段 boot：仅启动 + 11 表（用于"文件夹移动后"验证） ----------
    if (PHASE === 'boot') {
      // 无额外动作
    }

    // ---------- 阶段 ui：路由跳转 / 抽屉 / 刷新 ----------
    if (PHASE === 'ui') {
      await evaluate(`location.hash = '#/settings'`);
      await waitFor(
        `document.querySelector('h1') && document.querySelector('h1').textContent.trim() === '系统设置'`,
        15000,
        '设置页渲染',
      );
      record('route-settings', 'HashRouter 跳转 #/settings', true, 'h1=系统设置');

      await evaluate(`location.hash = '#/reports'`);
      await waitFor(
        `document.querySelector('h1') && document.querySelector('h1').textContent.trim() === '统计与报告'`,
        15000,
        '报告页渲染',
      );
      record('route-reports', 'HashRouter 跳转 #/reports', true, 'h1=统计与报告');

      await evaluate(`location.hash = '#/'`);
      await waitFor(
        `document.querySelector('h1') && document.querySelector('h1').textContent.trim() === '日程'`,
        15000,
        '回到日程',
      );
      record('route-home', 'HashRouter 回到 #/', true, 'h1=日程');

      await client.send('Runtime.evaluate', {
        expression: `[...document.querySelectorAll('header.app-header button')].find((b) => window.__norm(b.textContent).includes('数据') && !window.__norm(b.textContent).includes('仅存'))?.click()`,
        userGesture: true,
      });
      await waitFor(
        `document.querySelector('.ant-drawer') && window.__norm(document.querySelector('.ant-drawer').textContent).includes('完整备份')`,
        10000,
        '数据抽屉内容',
      );
      record('drawer', '数据抽屉打开且内容渲染', true, '包含「完整备份」');
      await evaluate(`(() => { const b = document.querySelector('.ant-drawer-close'); if (b) b.click(); return true; })()`);
      await sleep(500);

      await client.send('Page.reload', { ignoreCache: false });
      await waitFor(
        `document.querySelector('h1') && document.querySelector('h1').textContent.trim() === '日程' && document.querySelector('.schedule-board')`,
        30000,
        '刷新后重新渲染',
      );
      record('reload', '浏览器刷新后仍正常启动', true, '刷新后 h1=日程，白屏未出现');
    }

    // ---------- 阶段 main ----------
    if (PHASE === 'main') {
      const stamp = Date.now().toString(36);
      const title1 = `阶段1验收任务-${stamp}`;
      const title2 = `阶段1验收任务-改-${stamp}`;
      const longTitle = `阶段1长期任务-${stamp}`;
      payload.markers = { title1, title2, longTitle };

      const today = await text(`(() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); })()`);

      // 新建任务
      const addSelector = `[data-date="${today}"] .day-group__add`;
      const focused = await focusEl(addSelector);
      if (!focused) throw new Error('找不到当天的快速新增输入框：' + addSelector);
      await typeText(title1);
      await pressEnter();
      await waitFor(
        `[...document.querySelectorAll('article.task-row input[aria-label="任务标题"]')].some((i) => i.value === ${JSON.stringify(title1)})`,
        10000,
        '任务行出现',
      );
      const rowInfo = await text(`(() => { const input = [...document.querySelectorAll('article.task-row input[aria-label="任务标题"]')].find((i) => i.value === ${JSON.stringify(title1)}); const row = input && input.closest('article.task-row'); return row ? { id: row.dataset.taskId } : null; })()`);
      record('task-create', '新建普通任务（UI）', true, `id=${rowInfo && rowInfo.id}`);
      payload.taskId = rowInfo && rowInfo.id;

      const taskRow = await idb(`const r = db.transaction('tasks', 'readonly').objectStore('tasks').getAll(); r.onsuccess = () => { const t = r.result.find((x) => x.title === ${JSON.stringify(title1)}); db.close(); resolve(t ? { id: t.id, title: t.title, status: t.status, planDate: t.planDate, deletedAt: t.deletedAt, updatedAt: t.updatedAt } : null); };`);
      record('task-read', '读取任务（IndexedDB 校验）', Boolean(taskRow && taskRow.id), JSON.stringify(taskRow));

      // 修改标题
      const editSelector = `article.task-row[data-task-id="${payload.taskId}"] input[aria-label="任务标题"]`;
      const okFocus = await focusEl(editSelector);
      if (!okFocus) throw new Error('找不到任务标题输入框');
      await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(editSelector)}); el.setSelectionRange(0, el.value.length); return true; })()`);
      await typeText(title2);
      await evaluate(`(() => { document.querySelector(${JSON.stringify(editSelector)}).blur(); return true; })()`);
      await waitFor(
        `(() => { const el = document.querySelector(${JSON.stringify(editSelector)}); return el && el.value === ${JSON.stringify(title2)}; })()`,
        10000,
        '标题修改生效',
      );
      const afterEdit = await idb(`const r = db.transaction('tasks', 'readonly').objectStore('tasks').get(${JSON.stringify(payload.taskId)}); r.onsuccess = () => { const t = r.result; db.close(); resolve(t ? { title: t.title, updatedAt: t.updatedAt } : null); };`);
      record(
        'task-update',
        '修改任务（UI 失焦保存）',
        Boolean(afterEdit && afterEdit.title === title2 && afterEdit.updatedAt >= taskRow.updatedAt),
        JSON.stringify(afterEdit),
      );

      // 删除（软删除进回收站）
      const moreBtn = `article.task-row[data-task-id="${payload.taskId}"] [aria-label="更多操作"]`;
      await click(`document.querySelector(${JSON.stringify(moreBtn)})`);
      await waitFor(`[...document.querySelectorAll('.ant-dropdown-menu-item')].some((el) => window.__norm(el.textContent).includes('移入回收站'))`, 8000, '下拉菜单出现');
      await click(`[...document.querySelectorAll('.ant-dropdown-menu-item')].find((el) => window.__norm(el.textContent).includes('移入回收站'))`);
      await waitFor(`document.querySelector('.ant-modal-confirm-btns')`, 8000, '确认弹窗出现');
      await click(`[...document.querySelectorAll('.ant-modal-confirm-btns button')].find((b) => window.__norm(b.textContent).includes('移入'))`);
      await waitFor(`!document.querySelector('article.task-row[data-task-id="${payload.taskId}"]')`, 10000, '任务行消失');
      const afterDelete = await idb(`const r = db.transaction('tasks', 'readonly').objectStore('tasks').get(${JSON.stringify(payload.taskId)}); r.onsuccess = () => { const t = r.result; db.close(); resolve(t ? { title: t.title, deletedAt: t.deletedAt } : null); };`);
      record(
        'task-delete',
        '删除任务（软删除进回收站）',
        Boolean(afterDelete && afterDelete.deletedAt),
        JSON.stringify(afterDelete),
      );

      // 长期任务
      await click(`document.querySelector('[aria-label="新建长期任务"]')`);
      await waitFor(`document.querySelector('.ant-modal input[aria-label="长期任务标题"]')`, 8000, '长期任务弹窗');
      await focusEl('.ant-modal input[aria-label="长期任务标题"]');
      await typeText(longTitle);
      await click(`document.querySelector('.ant-modal-footer .ant-btn-primary')`);
      await waitFor(`[...document.querySelectorAll('article.long-card')].some((c) => c.textContent.includes(${JSON.stringify(longTitle)}))`, 15000, '长期任务卡片出现');
      const longInfo = await idb(`const t = db.transaction(['longTasks', 'longTaskRuleVersions', 'longTaskExceptions'], 'readonly');
        const req = t.objectStore('longTasks').getAll();
        req.onsuccess = () => { const task = req.result.find((x) => x.title === ${JSON.stringify(longTitle)}); if (!task) { db.close(); resolve(null); return; }
          const vr = t.objectStore('longTaskRuleVersions').getAll(); vr.onsuccess = () => { const versions = vr.result.filter((v) => v.taskId === task.id);
            const er = t.objectStore('longTaskExceptions').getAll(); er.onsuccess = () => { const exceptions = er.result.filter((e) => e.taskId === task.id);
              db.close(); resolve({ id: task.id, events: task.events.length, versions: versions.length, versionNo: versions[0] && versions[0].versionNo, exceptions: exceptions.length, startDate: task.startDate }); }; }; };`);
      record(
        'longtask-create',
        '新建长期任务（含规则版本）',
        Boolean(longInfo && longInfo.id && longInfo.versions >= 1),
        JSON.stringify(longInfo),
      );
      payload.longTask = longInfo;

      const chips = await evaluate(`(() => { const card = [...document.querySelectorAll('article.long-card')].find((c) => c.textContent.includes(${JSON.stringify(longTitle)})); return card ? card.querySelectorAll('.occurrence-chip').length : 0; })()`);
      record('longtask-occurrences', '长期任务「未来 5 次」渲染', Number(chips) > 0, `chips=${chips}`);

      // 暂停（生命周期写入）
      await click(`(() => { const card = [...document.querySelectorAll('article.long-card')].find((c) => c.textContent.includes(${JSON.stringify(longTitle)})); return card && card.querySelector('[aria-label="更多操作"]'); })()`);
      await waitFor(`[...document.querySelectorAll('.ant-dropdown-menu-item')].some((el) => window.__norm(el.textContent).includes('暂停'))`, 8000, '长期任务菜单');
      await click(`[...document.querySelectorAll('.ant-dropdown-menu-item')].find((el) => window.__norm(el.textContent).includes('暂停'))`);
      await waitFor(`(() => { const card = [...document.querySelectorAll('article.long-card')].find((c) => c.textContent.includes(${JSON.stringify(longTitle)})); return card && card.textContent.includes('已暂停'); })()`, 10000, '状态变为已暂停');
      const paused = await idb(`const r = db.transaction('longTasks', 'readonly').objectStore('longTasks').get(${JSON.stringify(longInfo.id)}); r.onsuccess = () => { const t = r.result; db.close(); resolve(t ? t.events.map((e) => e.type) : null); };`);
      record('longtask-lifecycle', '长期任务生命周期写入（暂停）', Boolean(paused && paused.includes('paused')), JSON.stringify(paused));

      // 导出备份
      await client.send('Runtime.evaluate', {
        expression: `[...document.querySelectorAll('header.app-header button')].find((b) => window.__norm(b.textContent).includes('数据') && !window.__norm(b.textContent).includes('仅存'))?.click()`,
        userGesture: true,
      });
      await waitFor(`[...document.querySelectorAll('.ant-drawer button')].some((b) => window.__norm(b.textContent).includes('导出备份JSON'))`, 8000, '数据抽屉');
      await click(`[...document.querySelectorAll('.ant-drawer button')].find((b) => window.__norm(b.textContent).includes('导出备份JSON'))`);

      let backupPath = null;
      for (let i = 0; i < 60; i += 1) {
        const files = fs.existsSync(DOWNLOADS) ? fs.readdirSync(DOWNLOADS).filter((f) => f.endsWith('.json')) : [];
        if (files.length) {
          backupPath = path.join(DOWNLOADS, files[0]);
          break;
        }
        await sleep(250);
      }
      if (!backupPath || !fs.existsSync(backupPath)) throw new Error('备份文件未下载');
      if (BACKUP_OUT) fs.copyFileSync(backupPath, BACKUP_OUT);
      const backup = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
      const countKeys = Object.keys(backup.counts || {});
      const backupOk =
        backup.format === 'daily-schedule-lite/backup' &&
        backup.schemaVersion === 2 &&
        countKeys.length === 11 &&
        backup.counts.tasks >= 1 &&
        backup.counts.longTasks >= 1 &&
        backup.counts.longTaskRuleVersions >= 1 &&
        typeof backup.checksum === 'string' &&
        backup.data &&
        Array.isArray(backup.data.tasks);
      record(
        'backup-export',
        '导出完整备份（11 表 + 校验和）',
        backupOk,
        `file=${path.basename(backupPath)} size=${fs.statSync(backupPath).size} schema=${backup.schemaVersion} tables=${countKeys.length} counts=${JSON.stringify(backup.counts)}`,
      );
      payload.backup = { path: backupPath, counts: backup.counts, checksum: backup.checksum, schemaVersion: backup.schemaVersion };
    }

    // ---------- 阶段 import ----------
    if (PHASE === 'import') {
      if (!BACKUP_IN || !fs.existsSync(BACKUP_IN)) throw new Error('缺少 --backup-in');
      const backupText = fs.readFileSync(BACKUP_IN, 'utf8');
      const backup = JSON.parse(backupText);
      const before = await idb(`const r = db.transaction('tasks', 'readonly').objectStore('tasks').count(); r.onsuccess = () => { const c = r.result; db.close(); resolve(c); };`);
      record('import-empty', '全新浏览器配置为空库', before === 0, `tasks=${before}`);

      await client.send('Runtime.evaluate', {
        expression: `[...document.querySelectorAll('header.app-header button')].find((b) => window.__norm(b.textContent).includes('数据') && !window.__norm(b.textContent).includes('仅存'))?.click()`,
        userGesture: true,
      });
      await waitFor(`document.querySelector('.ant-drawer input[type=file]')`, 8000, '数据抽屉文件输入');
      const setFile = await evaluate(`(() => {
        const text = ${JSON.stringify(backupText)};
        const input = document.querySelector('.ant-drawer input[type=file]');
        if (!input) return 'no-input';
        const dt = new DataTransfer();
        dt.items.add(new File([text], 'backup.json', { type: 'application/json' }));
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return 'ok';
      })()`);
      record('import-select', '选择备份文件（File API）', setFile === 'ok', String(setFile));

      await waitFor(`document.querySelector('.ant-modal-confirm-btns')`, 15000, '导入确认弹窗');
      await click(`[...document.querySelectorAll('.ant-modal-confirm-btns button')].find((b) => window.__norm(b.textContent).includes('覆盖导入'))`);
      await waitFor(
        `(() => { const m = document.querySelector('.ant-message'); return m && window.__norm(m.textContent).includes('备份已恢复'); })()`,
        30000,
        '导入完成提示',
      );

      const after = await idb(`const names = [...db.objectStoreNames]; const tx = db.transaction(names, 'readonly'); const out = {}; let left = names.length;
        names.forEach((n) => { const r = tx.objectStore(n).count(); r.onsuccess = () => { out[n] = r.result; if (--left === 0) { db.close(); resolve(out); } }; r.onerror = () => { out[n] = 'ERR'; if (--left === 0) { db.close(); resolve(out); } }; });`);
      const mismatched = Object.entries(backup.counts).filter(([table, count]) => (after[table] ?? -1) !== count && table !== 'meta');
      record(
        'import-counts',
        '导入后逐表条数与备份一致',
        mismatched.length === 0,
        `mismatched=${JSON.stringify(mismatched)} imported=${JSON.stringify(after)}`,
      );
      const taskExists = await idb(`const r = db.transaction('tasks', 'readonly').objectStore('tasks').getAll(); r.onsuccess = () => { const t = r.result.find((x) => x.title && x.title.includes('阶段1验收任务')); db.close(); resolve(t ? { title: t.title, deletedAt: t.deletedAt } : null); };`);
      record('import-content', '导入后关键数据存在（任务标题）', Boolean(taskExists), JSON.stringify(taskExists));
      payload.import = { counts: after, backupCounts: backup.counts, taskExists };
    }

    // ---------- 阶段 persist ----------
    if (PHASE === 'persist') {
      const longInfo = await idb(`const r = db.transaction('longTasks', 'readonly').objectStore('longTasks').getAll(); r.onsuccess = () => { const t = r.result.find((x) => x.title && x.title.includes('阶段1长期任务')); db.close(); resolve(t ? { id: t.id, title: t.title, events: t.events.map((e) => e.type) } : null); };`);
      record('persist-longtask', '关闭浏览器后重开：长期任务仍在', Boolean(longInfo && longInfo.id), JSON.stringify(longInfo));
      const cardVisible = await evaluate(`[...document.querySelectorAll('article.long-card')].some((c) => c.textContent.includes('阶段1长期任务'))`);
      record('persist-ui', '重开后长期任务卡片可见', Boolean(cardVisible));
      const deleted = await idb(`const r = db.transaction('tasks', 'readonly').objectStore('tasks').getAll(); r.onsuccess = () => { const t = r.result.find((x) => x.title && x.title.includes('阶段1验收任务')); db.close(); resolve(t ? { title: t.title, deletedAt: t.deletedAt } : null); };`);
      record('persist-deleted', '重开后软删除记录仍在回收站（deletedAt 保留）', Boolean(deleted && deleted.deletedAt), JSON.stringify(deleted));
    }

    // ---------- 网络与错误 ----------
    const external = client.requests.filter((u) => !/^(file:|blob:|data:)/.test(u));
    record('network', '无任何 HTTP(S) 网络请求', external.length === 0, `requests=${client.requests.length} external=${external.length}${external.length ? ' -> ' + external.slice(0, 3).join(',') : ''}`);
    const errors = client.consoleLines.filter((c) => c.type === 'error');
    record('console', '控制台无 error', errors.length === 0, errors.slice(0, 3).map((e) => e.text).join(' | '));
    record('exceptions', '无未捕获异常', client.exceptions.length === 0, client.exceptions.slice(0, 2).map((e) => e.description || e.text).join(' | '));

    payload.network = { total: client.requests.length, external };
    payload.consoleErrors = errors.slice(0, 10);
    payload.exceptions = client.exceptions.slice(0, 5);

    if (SHOT) {
      try {
        const shot = await client.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
        fs.writeFileSync(SHOT, Buffer.from(shot.data, 'base64'));
        payload.screenshot = SHOT;
      } catch (e) {
        payload.screenshotError = String(e.message || e);
      }
    }
    client.ws.close();
  } catch (error) {
    record('fatal', '验收流程异常', false, String((error && error.message) || error));
    payload.error = String((error && error.stack) || error);
  } finally {
    killTree(child.pid);
    killProfile();
    await sleep(600);
  }

  payload.finishedAt = new Date().toISOString();
  payload.pass = results.every((r) => r.status !== 'FAIL');
  fs.writeFileSync(OUT, JSON.stringify(payload, null, 2), 'utf8');
  console.log(JSON.stringify({ phase: PHASE, browser: BROWSER, pass: payload.pass, out: OUT, fails: results.filter((r) => r.status === 'FAIL').map((r) => r.id) }));
  process.exit(payload.pass ? 0 : 2);
}

main().catch((error) => {
  console.error('FATAL ' + ((error && error.stack) || error));
  process.exit(3);
});
