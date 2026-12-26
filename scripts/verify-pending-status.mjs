/**
 * V2.2 验收：状态页紧凑布局 + 页面级延迟状态提交（真实 Chrome / file://）。
 *
 * 用法：
 *   node scripts/verify-pending-status.mjs --phase=main --app=<Work_Lite_Offline/index.html>
 *     --profile=<dir> --out=<json> --state=<json> --shots=<dir> --port=9531
 *   node scripts/verify-pending-status.mjs --phase=persist --app=<...> --profile=<dir>
 *     --out=<json> --state=<json> --shots=<dir> --port=9531
 *
 * main 使用全新临时 profile 写入本脚本自己的测试任务，不接触任何既有用户数据。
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
const PHASE = args.phase || 'main';
const APP = args.app;
const PROFILE = args.profile;
const OUT = args.out || `pending-status-${PHASE}.json`;
const STATE = args.state || '';
const SHOTS = args.shots || '';
const PORT = Number(args.port || 9531);
const EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const record = (id, name, ok, detail = '') => {
  const status = ok ? 'PASS' : 'FAIL';
  results.push({
    id: `${PHASE}.${id}`,
    name,
    status,
    detail: detail == null ? '' : String(detail).slice(0, 1600),
  });
  console.log(`[${status}] ${PHASE}.${id} ${name} :: ${String(detail ?? '').slice(0, 500)}`);
};
const stable = (value) => {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, stable(value[key])]),
    );
  }
  return value;
};
const sameJson = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
const without = (obj, keys) =>
  Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k)));
const localIso = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const dateLabel = (iso, todayIso) => {
  const [y, m, d] = iso.split('-').map(Number);
  const [ty, tm, td] = todayIso.split('-').map(Number);
  const diff = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ty, tm - 1, td)) / 86_400_000);
  const suffix =
    diff === 0
      ? '今天'
      : diff === 1
        ? '明天'
        : diff === -1
          ? '昨天'
          : WEEKDAYS[new Date(y, m - 1, d).getDay()];
  return `${y}年${m}月${d}日 · ${suffix}`;
};

function createClient(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let nextId = 1;
  const pending = new Map();
  const consoleLines = [];
  const exceptions = [];
  const requests = [];
  const events = [];
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
      else resolve(msg.result);
      return;
    }
    if (!msg.method) return;
    events.push(msg);
    if (msg.method === 'Runtime.consoleAPICalled') {
      consoleLines.push({
        type: msg.params.type,
        text: (msg.params.args || [])
          .map((a) => (a.value !== undefined ? String(a.value) : a.description || a.type))
          .join(' '),
      });
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      exceptions.push({ text: d.text, description: d.exception?.description });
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
  return { ws, opened, send, consoleLines, exceptions, requests, events };
}

async function launch() {
  fs.mkdirSync(PROFILE, { recursive: true });
  const url = 'file:///' + APP.replace(/\\/g, '/').replace(/^\//, '');
  const child = spawn(
    EXE,
    [
      `--user-data-dir=${PROFILE}`,
      `--remote-debugging-port=${PORT}`,
      '--remote-allow-origins=*',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1500,1200',
      url,
    ],
    { stdio: 'ignore' },
  );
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
  const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!page) throw new Error('没有 page target');
  const client = createClient(page.webSocketDebuggerUrl);
  await client.opened;
  await client.send('Page.enable');
  await client.send('Runtime.enable');
  await client.send('Network.enable');
  return { child, client, version, url };
}

async function run() {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const state = PHASE === 'persist' ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : null;
  const { child, client, version, url } = await launch();
  const payload = {
    browser: 'Chrome',
    browserVersion: version.Browser,
    userAgent: version['User-Agent'],
    phase: PHASE,
    url,
    protocol: 'file:',
  };
  let fatal = null;
  let evaluate;
  let waitFor;
  let screenshot;
  let idb;
  let readTask;
  let readAllTasks;
  let readSchema;
  let cardExpr;
  let cardInfo;
  let cardIds;
  let groupInfo;
  let countText;
  let clickNav;
  let activeLabel;

  try {
    evaluate = async (expression, opts = {}) => {
      const r = await client.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
        ...opts,
      });
      if (r && r.exceptionDetails) {
        throw new Error(
          '页面执行异常：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text),
        );
      }
      return r && r.result ? r.result.value : undefined;
    };
    waitFor = async (expression, timeout = 15000, label = '') => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        try {
          if (await evaluate(`!!(${expression})`)) return true;
        } catch {
          /* navigation in progress */
        }
        await sleep(200);
      }
      throw new Error('等待超时：' + (label || expression));
    };
    screenshot = async (name) => {
      if (!SHOTS) return;
      await client.send('Page.bringToFront');
      await sleep(350);
      const shot = await client.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: false,
      });
      fs.writeFileSync(path.join(SHOTS, name), Buffer.from(shot.data, 'base64'));
    };

    idb = (script) =>
      evaluate(`new Promise((resolve) => { const req = indexedDB.open('daily-schedule-lite');
        req.onerror = () => resolve({ error: String(req.error) });
        req.onsuccess = () => { const db = req.result; try { ${script} } catch (e) { db.close(); resolve({ error: String(e) }); } };
      })`);
    readTask = (id) =>
      idb(
        `const r = db.transaction('tasks','readonly').objectStore('tasks').get(${JSON.stringify(id)});
         r.onsuccess = () => { const t = r.result; db.close(); resolve(t || null); };
         r.onerror = () => { db.close(); resolve({ error: String(r.error) }); };`,
      );
    readAllTasks = () =>
      idb(
        `const r = db.transaction('tasks','readonly').objectStore('tasks').getAll();
         r.onsuccess = () => { const rows = r.result; db.close(); resolve(rows); };
         r.onerror = () => { db.close(); resolve({ error: String(r.error) }); };`,
      );
    readSchema = () =>
      idb(
        `const info = { version: db.version, stores: [...db.objectStoreNames] }; db.close(); resolve(info);`,
      );
    const waitTask = async (id, predicate, label) => {
      let last = null;
      const end = Date.now() + 15000;
      while (Date.now() < end) {
        last = await readTask(id);
        if (last && !last.error && predicate(last)) return last;
        await sleep(200);
      }
      throw new Error('等待任务条件超时：' + label + ' :: ' + JSON.stringify(last));
    };
    const putRecord = (task) =>
      idb(
        `const tx = db.transaction('tasks','readwrite'); tx.objectStore('tasks').put(${JSON.stringify(task)});
         tx.oncomplete = () => { db.close(); resolve({ ok: true }); };
         tx.onerror = () => { db.close(); resolve({ error: String(tx.error) }); };
         tx.onabort = () => { db.close(); resolve({ error: String(tx.error) }); };`,
      );
    const deleteRecord = (id) =>
      idb(
        `const tx = db.transaction('tasks','readwrite'); tx.objectStore('tasks').delete(${JSON.stringify(id)});
         tx.oncomplete = () => { db.close(); resolve({ ok: true }); };
         tx.onerror = () => { db.close(); resolve({ error: String(tx.error) }); };
         tx.onabort = () => { db.close(); resolve({ error: String(tx.error) }); };`,
      );

    cardExpr = (id) => `document.querySelector('.status-task-card[data-task-id="${id}"]')`;
    cardIds = () =>
      evaluate(`[...document.querySelectorAll('.status-task-card')].map((c) => c.dataset.taskId)`);
    groupInfo = () =>
      evaluate(`[...document.querySelectorAll('.status-day-group')].map((g) => ({
      label: g.querySelector('.status-day-group__title')?.textContent.trim() ?? '',
      count: g.querySelector('.status-day-group__count')?.textContent.replace(/\\s+/g, ' ').trim() ?? '',
      ids: [...g.querySelectorAll('.status-task-card')].map((c) => c.dataset.taskId),
      cls: g.className,
    }))`);
    countText = () =>
      evaluate(
        `document.querySelector('.status-view__count')?.textContent.replace(/\\s+/g, ' ').trim() ?? null`,
      );
    cardInfo = (id) =>
      evaluate(`(() => {
        const card = ${cardExpr(id)};
        if (!card) return null;
        const cs = getComputedStyle(card);
        const title = card.querySelector('.status-task-card__title-text');
        const pending = card.querySelector('.status-task-card__pending');
        const actions = card.querySelector('.status-task-card__actions');
        const r = card.getBoundingClientRect();
        return {
          label: card.getAttribute('aria-label'),
          cls: card.className,
          pendingAttr: card.getAttribute('data-pending-status'),
          pendingNodes: card.querySelectorAll('.status-task-card__pending').length,
          pendingBadge: pending?.querySelector('.status-task-card__pending-badge')?.textContent.trim() ?? null,
          transition: pending?.querySelector('.status-task-card__pending-transition')?.textContent.replace(/\\s+/g, ' ').trim() ?? null,
          pendingHint: pending?.querySelector('.status-task-card__pending-hint')?.textContent.trim() ?? null,
          pendingLabel: pending?.getAttribute('aria-label') ?? null,
          undo: [...card.querySelectorAll('button')].some((b) => b.textContent.replace(/\\s+/g, '') === '撤销'),
          status: card.querySelector('button[aria-label="状态"]')?.textContent.replace(/\\s+/g, '') ?? '',
          priority: card.querySelector('button[aria-label="优先级"]')?.textContent.replace(/\\s+/g, '') ?? '',
          title: title?.textContent ?? null,
          desc: card.querySelector('[aria-label="任务详情"]')?.textContent ?? null,
          note: card.querySelector('.status-task-card__note')?.textContent ?? null,
          due: card.querySelector('.status-task-card__due')?.textContent.replace(/\\s+/g, ' ').trim() ?? null,
          actions: actions ? [...actions.querySelectorAll('button')].map((b) => b.textContent.replace(/\\s+/g, '')) : [],
          bg: cs.backgroundColor,
          borderColor: cs.borderTopColor,
          borderWidth: cs.borderTopWidth,
          radius: cs.borderTopRightRadius,
          padding: cs.padding,
          titleDecoration: title ? getComputedStyle(title).textDecorationLine : null,
          titleColor: title ? getComputedStyle(title).color : null,
          titleRect: title ? title.getBoundingClientRect().toJSON() : null,
          titleClientWidth: title?.clientWidth ?? null,
          titleScrollWidth: title?.scrollWidth ?? null,
          height: Math.round(r.height * 10) / 10,
          width: Math.round(r.width * 10) / 10,
          right: r.right,
          actionsRight: actions?.getBoundingClientRect().right ?? null,
          actionsLeft: actions?.getBoundingClientRect().left ?? null,
          bodyRight: card.querySelector('.status-task-card__body')?.getBoundingClientRect().right ?? null,
        };
      })()`);

    const modalExpr = (title) =>
      `([...document.querySelectorAll('.ant-modal')].find((m) => m.querySelector('.ant-modal-title')?.textContent.trim() === ${JSON.stringify(title)} && m.getClientRects().length > 0) || null)`;
    const modalVisible = (title) => evaluate(`!!(${modalExpr(title)})`);
    const modalText = (title) =>
      evaluate(
        `(() => { const m = ${modalExpr(title)}; return m ? m.querySelector('.ant-modal-content')?.innerText.replace(/\\s+/g, ' ').trim() ?? '' : null; })()`,
      );
    const modalClickButton = (title, label) =>
      evaluate(`(() => {
        const modal = ${modalExpr(title)};
        if (!modal) return false;
        const btn = [...modal.querySelectorAll('button')].find((b) => b.textContent.replace(/\\s+/g, '') === ${JSON.stringify(label)});
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
    const waitModalGone = (title) => waitFor(`!(${modalExpr(title)})`, 10000, `弹窗关闭：${title}`);
    const modalSetValue = (title, selector, value) =>
      evaluate(`(() => {
        const modal = ${modalExpr(title)};
        const el = modal && modal.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return el.value;
      })()`);
    const modalFieldValue = (title, selector) =>
      evaluate(
        `(() => { const m = ${modalExpr(title)}; const el = m && m.querySelector(${JSON.stringify(selector)}); return el ? el.value : null; })()`,
      );
    const selectedFormStatus = (title) =>
      evaluate(
        `(() => { const m = ${modalExpr(title)}; const input = m && m.querySelector('input#status'); return input?.closest('.ant-select')?.querySelector('.ant-select-selection-item')?.textContent.replace(/\\s+/g, '') ?? null; })()`,
      );
    const chooseFormStatus = async (title, label) => {
      const opened = await evaluate(
        `(() => { const m = ${modalExpr(title)}; const selector = m?.querySelector('input#status')?.closest('.ant-select')?.querySelector('.ant-select-selector'); if (!selector) return false; selector.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, button: 0 })); return true; })()`,
      );
      if (!opened) throw new Error('无法打开编辑弹窗里的状态下拉');
      const itemExpr = `[...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')].find((li) => li.textContent.replace(/\\s+/g, '') === ${JSON.stringify(label)})`;
      await waitFor(itemExpr, 8000, '编辑弹窗状态选项 ' + label);
      await evaluate(`(() => { const item = ${itemExpr}; item.click(); return true; })()`);
      await sleep(250);
    };
    const clickCardButton = (id, label) =>
      evaluate(
        `(() => { const card = ${cardExpr(id)}; if (!card) return false; const btn = [...card.querySelectorAll('button')].find((b) => b.textContent.replace(/\\s+/g, '') === ${JSON.stringify(label)}); if (!btn) return false; btn.click(); return true; })()`,
      );
    const chooseCardStatus = async (id, label) => {
      const opened = await evaluate(
        `(() => { const c = ${cardExpr(id)}; const b = c?.querySelector('button[aria-label="状态"]'); if (!b) return false; b.click(); return true; })()`,
      );
      if (!opened) throw new Error('无法打开卡片状态菜单：' + id);
      const itemExpr = `[...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].find((li) => li.textContent.replace(/\\s+/g, '') === ${JSON.stringify(label)})`;
      await waitFor(itemExpr, 8000, '卡片状态选项 ' + label);
      await evaluate(`(() => { const item = ${itemExpr}; item.click(); return true; })()`);
      // 等上一个任务的菜单关闭动画结束，避免下一次点击命中残留的旧菜单。
      await waitFor(
        `document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden)').length === 0`,
        6000,
        '卡片状态菜单关闭',
      );
      await sleep(120);
    };
    clickNav = (label) =>
      evaluate(
        `(() => { const a = [...document.querySelectorAll('.app-nav a')].find((x) => x.querySelector('.app-nav__label')?.textContent.trim() === ${JSON.stringify(label)}); if (!a) return false; a.click(); return true; })()`,
      );
    activeLabel = () =>
      evaluate(
        `document.querySelector('.app-nav a[aria-current="page"] .app-nav__label')?.textContent.trim() ?? null`,
      );

    const waitForDialog = async (fromIndex, timeout = 8000) => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        // fromIndex 是「此前已经出现过的 dialog 条数」，不是全量 CDP 事件的
        // 下标；必须在过滤后的 dialog 列表上切片，否则第二次会误取旧弹窗事件。
        const hit = client.events
          .filter((e) => e.method === 'Page.javascriptDialogOpening')
          .slice(fromIndex)
          .at(-1);
        if (hit) return hit.params;
        await sleep(100);
      }
      return null;
    };
    const dialogEvents = () =>
      client.events.filter((e) => e.method === 'Page.javascriptDialogOpening');

    // ------------------------------------------------------------------
    // main：写入本次脚本专属夹具并完成全部交互验收
    // ------------------------------------------------------------------
    if (PHASE === 'main') {
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '每日日程' && document.querySelector('.schedule-board')`,
        30000,
        '每日日程首屏',
      );
      await waitFor(`indexedDB.databases`, 5000, 'IndexedDB API').catch(() => {});
      const bootInfo = await evaluate(`(() => ({
        title: document.title,
        protocol: location.protocol,
        origin: location.origin,
        hash: location.hash,
        h1: document.querySelector('h1')?.textContent.trim() ?? null,
        brand: document.querySelector('.app-brand')?.textContent.replace(/\\s+/g, ' ').trim() ?? null,
      }))()`);
      record(
        'boot',
        '真实 Chrome 通过 file:// 打开正式离线包',
        bootInfo.protocol === 'file:' &&
          bootInfo.title === 'Work and Task' &&
          bootInfo.h1 === '每日日程',
        JSON.stringify(bootInfo),
      );

      const stamp = Date.now().toString(36);
      const today = localIso(0);
      const tomorrow = localIso(1);
      const dayAfter = localIso(2);
      const yesterday = localIso(-1);
      const baseMs = Date.now();
      const isoAt = (ms) => new Date(ms).toISOString();
      let seq = 0;
      const fixture = (suffix, title, status, planDate, extra = {}) => {
        seq += 1;
        const createdAt = extra.createdAt ?? isoAt(baseMs - 600000 + seq * 1000);
        return {
          id: `v22-${stamp}-${suffix}`,
          title,
          description: extra.description ?? '',
          projectId: null,
          status,
          priority: extra.priority ?? 'medium',
          planDate,
          dueDate: extra.dueDate ?? null,
          completedAt: extra.completedAt ?? null,
          parentId: null,
          tags: [],
          note: extra.note ?? '',
          archivedAt: extra.archivedAt ?? null,
          deletedAt: extra.deletedAt ?? null,
          createdAt,
          updatedAt: extra.updatedAt ?? createdAt,
        };
      };
      const longTitle = `T1-长标题换行验证-${stamp}-` + '这是一段很长的任务标题'.repeat(8);
      const longDesc = [
        '第一段：需求确认与验收口径',
        '第二段：实现与自测',
        '第三段：离线构建与浏览器验证',
        '第四段：整理证据与交付报告',
        '第五段：人工验收与确认',
        '第六段：需求确认与验收口径',
        '第七段：实现与自测',
        '第八段：归档收尾',
      ].join('\n');
      const tasks = {
        A: fixture('A', `A-核心任务-${stamp}`, 'doing', today, {
          priority: 'low',
          description: '原始描述：A 的详细信息。\n第二行原始内容。',
          dueDate: today,
          note: 'A 的原始备注',
        }),
        B: fixture('B', `B-昨日进行中-${stamp}`, 'doing', yesterday, {
          description: 'B 的简短描述',
          priority: 'medium',
        }),
        C: fixture('C', `C-未排期进行中-${stamp}`, 'doing', null, {
          description: 'C 未安排日期',
        }),
        T1: fixture('T1', longTitle, 'todo', tomorrow, {
          description: longDesc,
          priority: 'high',
          // 合法日期：截止不早于计划日期，保证这张长文本卡片可以走真实编辑保存流程。
          dueDate: dayAfter,
          note: 'T1 原始备注',
        }),
        T2: fixture('T2', `T2-昨天待办-${stamp}`, 'todo', yesterday, {
          description: '短描述',
          priority: 'low',
          dueDate: tomorrow,
        }),
        T3: fixture('T3', `T3-未排期待办-${stamp}`, 'todo', null, {
          description: 'T3 短描述',
        }),
        T4: fixture('T4', `T4-截止昨天但计划今天-${stamp}`, 'todo', today, {
          description: 'T4 用截止日期验证分组只依据计划日期',
          priority: 'urgent',
          dueDate: yesterday,
          note: 'T4 逾期提示备注',
        }),
        E: fixture('E', `E-昨天已完成-${stamp}`, 'done', yesterday, {
          description: 'E 已完成描述',
          completedAt: isoAt(baseMs - 450000),
        }),
        F: fixture('F', `F-今天已完成-${stamp}`, 'done', today, {
          description: 'F 已完成描述',
          completedAt: isoAt(baseMs - 440000),
        }),
        G: fixture('G', `G-已取消-${stamp}`, 'cancelled', today, {
          description: '已取消任务不应出现在三个状态页',
        }),
        F1: fixture('F1', `F1-失败回滚甲-${stamp}`, 'todo', dayAfter, {
          description: '用于验证整批回滚与重试的甲任务',
          priority: 'low',
        }),
        F2: fixture('F2', `F2-失败回滚乙-${stamp}`, 'todo', dayAfter, {
          description: '用于验证整批回滚与重试的乙任务',
          priority: 'medium',
        }),
        M: fixture('M', `M-每日日程即时状态-${stamp}`, 'todo', today, {
          description: '每日日程页面的状态修改应立即写库',
          priority: 'high',
        }),
      };
      const ids = Object.fromEntries(Object.entries(tasks).map(([key, task]) => [key, task.id]));
      const seeded = await evaluate(
        `new Promise((resolve) => { const req = indexedDB.open('daily-schedule-lite'); req.onerror = () => resolve({ ok: false, error: String(req.error) }); req.onsuccess = () => { const db = req.result; try { const tx = db.transaction('tasks', 'readwrite'); const store = tx.objectStore('tasks'); for (const t of ${JSON.stringify(Object.values(tasks))}) store.put(t); tx.oncomplete = () => { db.close(); resolve({ ok: true }); }; tx.onerror = () => { const err = String(tx.error); db.close(); resolve({ ok: false, error: err }); }; tx.onabort = () => { const err = String(tx.error); db.close(); resolve({ ok: false, error: err }); }; } catch (e) { db.close(); resolve({ ok: false, error: String(e) }); } }; })`,
      );
      const seededTasks = (await readAllTasks()).sort((a, b) => a.id.localeCompare(b.id));
      record(
        'fixture',
        '仅在全新测试 profile 写入 13 条脚本专属夹具（含取消/未排期/长文本）',
        seeded?.ok === true && seededTasks.length === Object.keys(tasks).length,
        JSON.stringify({ seeded, count: seededTasks.length }),
      );
      const schemaBefore = await readSchema();

      await evaluate(`location.hash = '#/todo'`);
      await sleep(250);
      await client.send('Page.reload', { ignoreCache: true });
      await waitFor(
        `location.hash === '#/todo' && document.querySelector('h1')?.textContent.trim() === '待办任务' && document.querySelectorAll('.status-task-card').length === 7`,
        25000,
        '待办页首屏',
      );
      record(
        'todo-route',
        '侧栏进入「待办任务」：七个待办、正确高亮，无待应用确认',
        (await activeLabel()) === '待办任务' &&
          (await countText()) === '共 7 项' &&
          !(await modalVisible('有尚未应用的状态修改')),
        JSON.stringify({
          active: await activeLabel(),
          count: await countText(),
          groups: await groupInfo(),
        }),
      );

      // ---------------- 视觉：待办页 / 日期分组 / 长文本 ----------------
      const todoGroups = await groupInfo();
      const expectedTodoGroups = [
        { date: yesterday, ids: [ids.T2] },
        { date: today, ids: [ids.T4, ids.M] },
        { date: tomorrow, ids: [ids.T1] },
        { date: dayAfter, ids: [ids.F1, ids.F2] },
        { date: null, ids: [ids.T3] },
      ].map((g) => ({ label: g.date ? dateLabel(g.date, today) : '未安排日期', ids: g.ids }));
      record(
        'todo-groups',
        '待办按计划日期升序分组；昨天/今天/明天标题清晰；未安排日期最后；取消任务不进入',
        sameJson(
          todoGroups.map((g) => ({ label: g.label, ids: g.ids })),
          expectedTodoGroups,
        ) && !(await cardIds()).includes(ids.G),
        JSON.stringify(todoGroups),
      );
      record(
        'group-by-plan-date',
        '分组依据计划日期而非截止日期（T4 截止昨天仍在今天组，T1 截止后天仍在明天组）',
        todoGroups.find((g) => g.label === dateLabel(today, today))?.ids.includes(ids.T4) ===
          true &&
          todoGroups.find((g) => g.label === dateLabel(tomorrow, today))?.ids.includes(ids.T1) ===
            true,
        JSON.stringify({ today: dateLabel(today, today), tomorrow: dateLabel(tomorrow, today) }),
      );
      const layoutWide = await evaluate(`(() => {
        const page = document.querySelector('.status-page').getBoundingClientRect();
        const main = document.querySelector('.app-main').getBoundingClientRect();
        const cards = [...document.querySelectorAll('.status-task-card')].map((c) => c.getBoundingClientRect());
        return {
          innerWidth: window.innerWidth,
          pageWidth: page.width, pageLeft: page.left, pageRight: page.right,
          mainLeft: main.left, mainRight: main.right,
          cardWidths: cards.map((r) => Math.round(r.width)),
          radius: [...new Set([...document.querySelectorAll('.status-task-card')].map((c) => getComputedStyle(c).borderRadius))],
          paddings: [...new Set([...document.querySelectorAll('.status-task-card')].map((c) => getComputedStyle(c).padding))],
          listGap: getComputedStyle(document.querySelector('.status-task-list')).gap,
          groupsGap: getComputedStyle(document.querySelector('.status-day-groups')).gap,
          pageMargin: getComputedStyle(document.querySelector('.status-page')).marginLeft,
        };
      })()`);
      record(
        'layout-wide',
        '大屏内容最大宽度 1080px 且居中，卡片宽度统一，不被无限拉伸',
        layoutWide.pageWidth <= 1081 &&
          layoutWide.pageWidth >= 1000 &&
          Math.abs(
            (layoutWide.pageLeft + layoutWide.pageRight) / 2 -
              (layoutWide.mainLeft + layoutWide.mainRight) / 2,
          ) <= 2 &&
          new Set(layoutWide.cardWidths).size === 1,
        JSON.stringify(layoutWide),
      );
      record(
        'layout-compact-rhythm',
        '紧凑统一视觉：10px 圆角、12px 14px 内边距、卡片间距 8px、日期组间距 18px',
        sameJson(layoutWide.radius, ['10px']) &&
          sameJson(layoutWide.paddings, ['12px 14px']) &&
          layoutWide.listGap === '8px' &&
          layoutWide.groupsGap === '18px',
        JSON.stringify(layoutWide),
      );
      const todoT1 = await cardInfo(ids.T1);
      const todoT2 = await cardInfo(ids.T2);
      const todoT4 = await cardInfo(ids.T4);
      record(
        'cards-info-actions',
        '中间保留标题/描述/优先级/状态/截止，右侧只有「详情」「编辑」；备注可见；逾期标注保留',
        todoT1.actions.join('/') === '详情/编辑' &&
          todoT4.actions.join('/') === '详情/编辑' &&
          todoT4.priority === 'L1' &&
          todoT4.status === '待办' &&
          todoT4.due === `截止 ${yesterday}（已逾期）` &&
          todoT4.note?.includes('T4 逾期提示备注') === true &&
          todoT1.due === `截止 ${dayAfter}` &&
          todoT2.actions.join('/') === '详情/编辑',
        JSON.stringify({
          T1: { actions: todoT1.actions, due: todoT1.due },
          T4: {
            priority: todoT4.priority,
            status: todoT4.status,
            due: todoT4.due,
            note: todoT4.note,
          },
        }),
      );
      record(
        'actions-right-aligned',
        '宽屏操作区统一贴右：位于正文右侧且与卡片右边缘保持统一间距',
        todoT1.actionsLeft !== null &&
          todoT1.actionsLeft >= todoT1.bodyRight - 2 &&
          Math.abs(todoT1.right - todoT1.actionsRight) <= 16 &&
          todoT2.height <= 120,
        JSON.stringify({
          T1: {
            bodyRight: todoT1.bodyRight,
            actionsLeft: todoT1.actionsLeft,
            cardRight: todoT1.right,
            actionsRight: todoT1.actionsRight,
          },
          T2height: todoT2.height,
          T1height: todoT1.height,
        }),
      );
      record(
        'long-title-wraps',
        '超长标题在紧凑卡片内正常换行，无横向溢出（标题高于单行且 scrollWidth 不超宽）',
        todoT1.title === longTitle &&
          todoT1.titleRect.height >= 30 &&
          todoT1.titleScrollWidth <= todoT1.titleClientWidth + 1,
        JSON.stringify({
          height: todoT1.titleRect.height,
          scrollWidth: todoT1.titleScrollWidth,
          clientWidth: todoT1.titleClientWidth,
          chars: longTitle.length,
        }),
      );
      await screenshot('v22-01-todo-wide.png');
      const longDescBefore = await evaluate(
        `(() => { const card = ${cardExpr(ids.T1)}; const el = card.querySelector('.status-task-card__desc-text'); const btn = card.querySelector('.task-inline__toggle'); return { text: el.textContent, cls: el.className, height: el.clientHeight, scrollHeight: el.scrollHeight, toggle: btn?.textContent.trim() ?? null }; })()`,
      );
      const expandClicked = await evaluate(
        `(() => { const b = ${cardExpr(ids.T1)}?.querySelector('.task-inline__toggle'); if (!b) return false; b.click(); return true; })()`,
      );
      await waitFor(
        `${cardExpr(ids.T1)}?.querySelector('.task-inline__toggle')?.textContent.trim() === '收起详情'`,
        5000,
        '展开详情',
      );
      const longDescExpanded = await evaluate(
        `(() => { const card = ${cardExpr(ids.T1)}; const el = card.querySelector('.status-task-card__desc-text'); return { cls: el.className, height: el.clientHeight, scrollHeight: el.scrollHeight, toggle: card.querySelector('.task-inline__toggle')?.textContent.trim() }; })()`,
      );
      await screenshot('v22-01b-todo-expanded.png');
      const collapseClicked = await evaluate(
        `(() => { const b = ${cardExpr(ids.T1)}?.querySelector('.task-inline__toggle'); if (!b) return false; b.click(); return true; })()`,
      );
      await waitFor(
        `${cardExpr(ids.T1)}?.querySelector('.task-inline__toggle')?.textContent.trim() === '展开详情'`,
        5000,
        '收起详情',
      );
      const longDescAfter = await evaluate(
        `(() => { const card = ${cardExpr(ids.T1)}; const el = card.querySelector('.status-task-card__desc-text'); return { height: el.clientHeight, toggle: card.querySelector('.task-inline__toggle')?.textContent.trim() }; })()`,
      );
      record(
        'long-desc-collapse',
        '长描述默认折叠为两行并显示「展开详情」；展开后显示全文可「收起详情」；收起恢复；不写库',
        longDescBefore.toggle === '展开详情' &&
          longDescBefore.scrollHeight > longDescBefore.height &&
          longDescBefore.text === longDesc &&
          expandClicked &&
          longDescExpanded.toggle === '收起详情' &&
          longDescExpanded.cls.includes('task-inline--expanded') &&
          longDescExpanded.height > longDescBefore.height &&
          collapseClicked &&
          longDescAfter.toggle === '展开详情' &&
          longDescAfter.height === longDescBefore.height &&
          sameJson(await readTask(ids.T1), tasks.T1),
        JSON.stringify({
          before: longDescBefore,
          expanded: longDescExpanded,
          after: longDescAfter,
        }),
      );

      // ---------------- 视觉：进行中页（有暂存） ----------------
      await clickNav('进行中');
      await waitFor(
        `location.hash === '#/in-progress' && document.querySelector('h1')?.textContent.trim() === '进行中' && document.querySelectorAll('.status-task-card').length === 3`,
        15000,
        '进行中页首屏',
      );
      const doingGroups = await groupInfo();
      const doingT2 = await cardInfo(ids.B);
      record(
        'doing-groups',
        '进行中按计划日期分组：昨天 B → 今天 A → 未安排 C 最后，共 3 项',
        (await countText()) === '共 3 项' &&
          sameJson(
            doingGroups.map((g) => ({ label: g.label, ids: g.ids })),
            [
              { label: dateLabel(yesterday, today), ids: [ids.B] },
              { label: dateLabel(today, today), ids: [ids.A] },
              { label: '未安排日期', ids: [ids.C] },
            ],
          ) &&
          doingT2.radius === todoT2.radius &&
          doingT2.padding === todoT2.padding &&
          doingT2.borderWidth === todoT2.borderWidth,
        JSON.stringify({
          groups: doingGroups,
          style: {
            radius: doingT2.radius,
            padding: doingT2.padding,
            borderWidth: doingT2.borderWidth,
          },
        }),
      );
      await screenshot('v22-02-doing-wide.png');

      const originalA = await readTask(ids.A);
      const originalB = await readTask(ids.B);
      const originalC = await readTask(ids.C);
      const normalB = await cardInfo(ids.B);
      await chooseCardStatus(ids.A, '已完成');
      await waitFor(
        `${cardExpr(ids.A)}?.classList.contains('is-pending') && ${cardExpr(ids.A)}?.dataset.pendingStatus === 'done'`,
        6000,
        'A 暂存为已完成',
      );
      const pendingA = await cardInfo(ids.A);
      const dbAfterStageA = await readTask(ids.A);
      record(
        'pending-stays-visible',
        '进行中→已完成：任务 A 仍留在进行中列表且计数不变，IndexedDB 完全未修改',
        (await cardIds()).includes(ids.A) &&
          (await countText()) === '共 3 项' &&
          pendingA.status === '进行中' &&
          pendingA.pendingAttr === 'done' &&
          pendingA.pendingNodes === 1 &&
          sameJson(dbAfterStageA, originalA),
        JSON.stringify({
          statusText: pendingA.status,
          pendingAttr: pendingA.pendingAttr,
          bg: pendingA.bg,
        }),
      );
      record(
        'pending-visual',
        '待应用提示：灰色卡片/边框（与普通卡片不同）、「待应用」、进行中 → 已完成、未写入提示、撤销按钮；无删除线不误示完成',
        pendingA.bg !== normalB.bg &&
          pendingA.borderColor !== normalB.borderColor &&
          pendingA.pendingBadge === '待应用' &&
          pendingA.transition === '进行中 → 已完成' &&
          pendingA.pendingHint === '尚未写入，离开本页时确认' &&
          pendingA.undo === true &&
          pendingA.titleDecoration === 'none' &&
          !pendingA.cls.includes('is-done') &&
          pendingA.pendingLabel === '待应用状态：进行中 → 已完成',
        JSON.stringify({
          pending: {
            bg: pendingA.bg,
            border: pendingA.borderColor,
            badge: pendingA.pendingBadge,
            transition: pendingA.transition,
            hint: pendingA.pendingHint,
            decoration: pendingA.titleDecoration,
          },
          normal: { bg: normalB.bg, border: normalB.borderColor },
        }),
      );
      await screenshot('v22-03-doing-pending.png');

      await chooseCardStatus(ids.A, '待办');
      await waitFor(`${cardExpr(ids.A)}?.dataset.pendingStatus === 'todo'`, 6000, 'A 改暂存为待办');
      const pendingAgain = await cardInfo(ids.A);
      record(
        'pending-multiple-last-wins',
        '同一任务连续修改状态：进行中→已完成→待办，仅保留最终目标「进行中 → 待办」，只有一条待应用提示',
        pendingAgain.pendingNodes === 1 &&
          pendingAgain.transition === '进行中 → 待办' &&
          pendingAgain.pendingAttr === 'todo' &&
          sameJson(await readTask(ids.A), originalA),
        JSON.stringify({
          nodes: pendingAgain.pendingNodes,
          transition: pendingAgain.transition,
          pendingAttr: pendingAgain.pendingAttr,
        }),
      );
      await chooseCardStatus(ids.A, '进行中');
      await waitFor(
        `!${cardExpr(ids.A)}?.classList.contains('is-pending') && !${cardExpr(ids.A)}?.hasAttribute('data-pending-status')`,
        6000,
        'A 恢复原状态清除待应用',
      );
      const revertedA = await cardInfo(ids.A);
      record(
        'pending-revert-clears',
        '最终目标恢复原始状态「进行中」：待应用标记/节点/按钮消失，数据库不变',
        !revertedA.cls.includes('is-pending') &&
          revertedA.pendingNodes === 0 &&
          revertedA.undo === false &&
          revertedA.actions.join('/') === '详情/编辑' &&
          sameJson(await readTask(ids.A), originalA),
        JSON.stringify({ cls: revertedA.cls, pendingNodes: revertedA.pendingNodes }),
      );
      await clickNav('待办任务');
      await waitFor(
        `location.hash === '#/todo' && document.querySelector('h1')?.textContent.trim() === '待办任务'`,
        15000,
        '无暂存离开进行中',
      );
      record(
        'no-pending-no-confirm',
        '待应用队列清空后点击导航直接切换，不出现确认弹窗',
        !(await modalVisible('有尚未应用的状态修改')),
        'hash=' + (await evaluate('location.hash')),
      );
      await clickNav('进行中');
      await waitFor(
        `location.hash === '#/in-progress' && document.querySelectorAll('.status-task-card').length === 3 && ${cardExpr(ids.A)}`,
        15000,
        '返回进行中',
      );

      // ---------------- 撤销只影响该任务 ----------------
      await chooseCardStatus(ids.A, '已完成');
      await chooseCardStatus(ids.B, '待办');
      await waitFor(
        `${cardExpr(ids.A)}?.classList.contains('is-pending') && ${cardExpr(ids.B)}?.classList.contains('is-pending')`,
        6000,
        'A/B 同时待应用',
      );
      const undoAClicked = await clickCardButton(ids.A, '撤销');
      await waitFor(`!${cardExpr(ids.A)}?.classList.contains('is-pending')`, 6000, '撤销 A');
      const afterUndoA = await cardInfo(ids.A);
      const afterUndoB = await cardInfo(ids.B);
      record(
        'undo-single',
        'A、B 各自待应用时点 A「撤销」：只清除 A 并恢复原样，B 的待办暂存仍在，数据库不变',
        undoAClicked &&
          !afterUndoA.cls.includes('is-pending') &&
          afterUndoA.pendingNodes === 0 &&
          afterUndoA.status === '进行中' &&
          afterUndoB.pendingNodes === 1 &&
          afterUndoB.transition === '进行中 → 待办' &&
          sameJson(await readTask(ids.A), originalA) &&
          sameJson(await readTask(ids.B), originalB),
        JSON.stringify({ A: afterUndoA.cls, B: afterUndoB.transition }),
      );
      const undoBClicked = await clickCardButton(ids.B, '撤销');
      await waitFor(
        `!${cardExpr(ids.B)}?.classList.contains('is-pending') && document.querySelectorAll('.status-task-card.is-pending').length === 0`,
        6000,
        '撤销 B',
      );
      record(
        'undo-restores',
        '撤销 B 后两项均恢复普通卡片，原始状态与 DB 均未改变',
        undoBClicked &&
          (await cardInfo(ids.B)).status === '进行中' &&
          sameJson(await readTask(ids.B), originalB),
        JSON.stringify({
          pendingCount: await evaluate(
            `document.querySelectorAll('.status-task-card.is-pending').length`,
          ),
        }),
      );

      // ---------------- 多项暂存：留页 / 应用并离开 ----------------
      await chooseCardStatus(ids.A, '已完成');
      await chooseCardStatus(ids.B, '已完成');
      await waitFor(
        `document.querySelectorAll('.status-task-card.is-pending').length === 2`,
        6000,
        'A/B 同时暂存已完成',
      );
      await clickNav('已完成任务');
      await waitFor(modalExpr('有尚未应用的状态修改'), 8000, '离开确认弹窗');
      const leaveText = await modalText('有尚未应用的状态修改');
      record(
        'leave-confirm',
        '多项待应用点侧栏：出现确认弹窗，告知有 2 项未应用；弹窗期间仍在本页、DB 未写入',
        leaveText.includes('有 2 项任务状态修改尚未应用') &&
          leaveText.includes('继续留在本页') &&
          leaveText.includes('应用修改并离开') &&
          (await evaluate('location.hash')) === '#/in-progress' &&
          sameJson(await readTask(ids.A), originalA) &&
          sameJson(await readTask(ids.B), originalB),
        leaveText,
      );
      await screenshot('v22-04-leave-confirm.png');
      const stayClicked = await modalClickButton('有尚未应用的状态修改', '继续留在本页');
      await waitFor(`!( ${modalExpr('有尚未应用的状态修改')} )`, 8000, '继续留在本页');
      await sleep(250);
      record(
        'stay-cancels-navigation',
        '「继续留在本页」：取消导航、不提交任何修改，两项待应用标记完整保留',
        stayClicked &&
          (await evaluate('location.hash')) === '#/in-progress' &&
          (await cardInfo(ids.A)).transition === '进行中 → 已完成' &&
          (await cardInfo(ids.B)).transition === '进行中 → 已完成' &&
          sameJson(await readTask(ids.A), originalA) &&
          sameJson(await readTask(ids.B), originalB),
        JSON.stringify({
          hash: await evaluate('location.hash'),
          pending: await evaluate(
            `document.querySelectorAll('.status-task-card.is-pending').length`,
          ),
        }),
      );
      await clickNav('已完成任务');
      await waitFor(modalExpr('有尚未应用的状态修改'), 8000, '再次离开确认');
      const applied = await modalClickButton('有尚未应用的状态修改', '应用修改并离开');
      await waitFor(
        `location.hash === '#/completed' && document.querySelector('h1')?.textContent.trim() === '已完成任务' && document.querySelectorAll('.status-task-card').length === 4`,
        15000,
        '应用后进入已完成任务',
      );
      await waitFor(
        `document.body.innerText.includes('已应用 2 项状态修改')`,
        5000,
        '应用成功提示',
      ).catch(() => {});
      const afterApplyA = await readTask(ids.A);
      const afterApplyB = await readTask(ids.B);
      const completedGroups = await groupInfo();
      const infoDoneA = await cardInfo(ids.A);
      record(
        'apply-success-toast-and-route',
        '「应用修改并离开」：成功提示 2 项、切换至已完成任务、任务 A/B 离开进行中并进入已完成',
        applied &&
          (await evaluate(`document.body.innerText.includes('已应用 2 项状态修改')`)) &&
          (await activeLabel()) === '已完成任务' &&
          sameJson(
            completedGroups.map((g) => g.ids),
            [
              [ids.B, ids.E],
              [ids.A, ids.F],
            ],
          ) &&
          completedGroups.map((g) => g.label).join('|') ===
            [dateLabel(yesterday, today), dateLabel(today, today)].join('|') &&
          infoDoneA.status === '已完成',
        JSON.stringify({
          groups: completedGroups,
          toast: await evaluate(`document.body.innerText.includes('已应用 2 项状态修改')`),
        }),
      );
      record(
        'apply-only-status-fields',
        '批量应用只改状态相关字段：A/B 的 status 为 done、completedAt 已填、updatedAt 变化；旧任务首次写入仅补全 longTaskId:null，其余字段完全一致',
        afterApplyA.status === 'done' &&
          afterApplyB.status === 'done' &&
          typeof afterApplyA.completedAt === 'string' &&
          typeof afterApplyB.completedAt === 'string' &&
          afterApplyA.updatedAt !== originalA.updatedAt &&
          afterApplyB.updatedAt !== originalB.updatedAt &&
          afterApplyA.longTaskId === null &&
          afterApplyB.longTaskId === null &&
          sameJson(
            without(afterApplyA, ['status', 'completedAt', 'updatedAt', 'longTaskId']),
            without(originalA, ['status', 'completedAt', 'updatedAt', 'longTaskId']),
          ) &&
          sameJson(
            without(afterApplyB, ['status', 'completedAt', 'updatedAt', 'longTaskId']),
            without(originalB, ['status', 'completedAt', 'updatedAt', 'longTaskId']),
          ),
        JSON.stringify({
          A: { status: afterApplyA.status, completedAt: afterApplyA.completedAt },
          B: { status: afterApplyB.status, completedAt: afterApplyB.completedAt },
        }),
      );
      record(
        'done-layout-same',
        '已完成页沿用同一紧凑卡片组件与日期分组；已完成标题删除线语义保留',
        infoDoneA.radius === todoT2.radius &&
          infoDoneA.padding === todoT2.padding &&
          infoDoneA.titleDecoration.includes('line-through') &&
          todoT2.titleDecoration === 'none',
        JSON.stringify({
          doneRadius: infoDoneA.radius,
          donePadding: infoDoneA.padding,
          doneDecoration: infoDoneA.titleDecoration,
          todoDecoration: todoT2.titleDecoration,
        }),
      );
      await screenshot('v22-06-done-wide.png');
      await clickNav('进行中');
      await waitFor(
        `location.hash === '#/in-progress' && document.querySelectorAll('.status-task-card').length === 1 && ${cardExpr(ids.C)}`,
        15000,
        '应用后进入进行中只剩 C',
      );
      const allAfterApplied = await readAllTasks();
      record(
        'apply-leaves-source-and-no-duplicates',
        '应用后原「进行中」不再含 A/B（只剩 C）；tasks 共 13 条 ID 不变、无重复记录',
        sameJson(allAfterApplied.map((t) => t.id).sort(), Object.values(ids).sort()),
        JSON.stringify({ doingIds: await cardIds(), tasks: allAfterApplied.length }),
      );

      // ---------------- 提交失败：整批回滚、保留队列、留在本页、重试成功 ----------------
      await clickNav('待办任务');
      await waitFor(
        `location.hash === '#/todo' && document.querySelectorAll('.status-task-card').length === 7`,
        15000,
        '进待办做失败恢复实验',
      );
      const originalF1 = await readTask(ids.F1);
      const originalF2 = await readTask(ids.F2);
      await chooseCardStatus(ids.F1, '进行中');
      await chooseCardStatus(ids.F2, '进行中');
      await waitFor(
        `document.querySelectorAll('.status-task-card.is-pending').length === 2`,
        6000,
        'F1/F2 暂存进行中',
      );
      await clickNav('进行中');
      await waitFor(modalExpr('有尚未应用的状态修改'), 8000, '失败实验离开确认');
      const removedForTest = await deleteRecord(ids.F2);
      const failedOkClick = await modalClickButton('有尚未应用的状态修改', '应用修改并离开');
      await waitFor(
        `document.body.innerText.includes('状态修改未能保存，已保留 2 项待应用修改')`,
        10000,
        '提交失败提示',
      );
      await sleep(300);
      const failureText = await modalText('有尚未应用的状态修改');
      const afterFailF1 = await readTask(ids.F1);
      const afterFailF2 = await readTask(ids.F2);
      const failHash = await evaluate('location.hash');
      const failInfo = await cardInfo(ids.F1);
      record(
        'apply-failure-keeps-queue-and-page',
        '提交失败（F2 已被移除）：提示保留 2 项；不切页、确认框仍在、F1 的待应用标记仍在；事务已回滚 F1 原样',
        removedForTest?.ok === true &&
          failedOkClick &&
          failHash === '#/todo' &&
          failureText !== null &&
          failInfo.cls.includes('is-pending') &&
          failInfo.transition === '待办 → 进行中' &&
          afterFailF2 === null &&
          sameJson(afterFailF1, originalF1),
        JSON.stringify({
          hash: failHash,
          failInfo: { cls: failInfo.cls, transition: failInfo.transition },
          F1Status: afterFailF1?.status,
          F2: afterFailF2,
        }),
      );
      await screenshot('v22-07-apply-failed.png');
      const restored = await putRecord(originalF2);
      await waitFor(`!!${cardExpr(ids.F2)}`, 10000, 'F2 恢复后卡片回显');
      const retryClick = await modalClickButton('有尚未应用的状态修改', '应用修改并离开');
      await waitFor(
        `location.hash === '#/in-progress' && document.querySelectorAll('.status-task-card').length === 3 && ${cardExpr(ids.F1)} && ${cardExpr(ids.F2)}`,
        15000,
        '恢复后重试成功进入进行中',
      );
      const retryF1 = await waitTask(ids.F1, (t) => t.status === 'doing', 'F1 重试落库');
      const retryF2 = await waitTask(ids.F2, (t) => t.status === 'doing', 'F2 重试落库');
      record(
        'retry-after-restore-succeeds',
        '恢复缺失任务后不重新选择，同一暂存队列再次确认即全部提交成功并切到进行中；F1/F2 仅状态相关字段变化',
        restored?.ok === true &&
          retryClick &&
          retryF1.longTaskId === null &&
          retryF2.longTaskId === null &&
          sameJson(
            without(retryF1, ['status', 'updatedAt', 'longTaskId']),
            without(originalF1, ['status', 'updatedAt', 'longTaskId']),
          ) &&
          retryF1.completedAt === null &&
          sameJson(
            without(retryF2, ['status', 'updatedAt', 'longTaskId']),
            without(originalF2, ['status', 'updatedAt', 'longTaskId']),
          ) &&
          retryF2.completedAt === null,
        JSON.stringify({
          hash: await evaluate('location.hash'),
          F1: retryF1.status,
          F2: retryF2.status,
          cards: await cardIds(),
        }),
      );

      // ---------------- 编辑普通字段与编辑弹窗改状态：统一待应用队列 ----------------
      await clickNav('待办任务');
      await waitFor(
        `location.hash === '#/todo' && document.querySelectorAll('.status-task-card').length === 5 && ${cardExpr(ids.T1)}`,
        15000,
        '编辑兼容实验：待办四项',
      );
      await chooseCardStatus(ids.T1, '进行中');
      await waitFor(
        `${cardExpr(ids.T1)}?.dataset.pendingStatus === 'doing'`,
        6000,
        'T1 暂存进行中',
      );
      await clickCardButton(ids.T1, '详情');
      await waitFor(modalExpr('任务详情'), 8000, '暂存任务的详情弹窗');
      const detailPending = await evaluate(
        `(() => { const m = ${modalExpr('任务详情')}; const dl = m.querySelector('dl.task-detail'); const vals = {}; for (const dt of dl.querySelectorAll('dt')) vals[dt.textContent.trim()] = dt.nextElementSibling.textContent.replace(/\\s+/g, ' ').trim(); return { vals, pending: dl.querySelector('.task-detail__pending')?.textContent.replace(/\\s+/g, ' ').trim() ?? null, fullDesc: vals['描述'] }; })()`,
      );
      record(
        'detail-while-pending',
        '暂存中打开「详情」：仍显示原状态并明确标注「待应用：待办 → 进行中（尚未写入）」，完整描述可读，DB 未变',
        detailPending.pending === '待应用：待办 → 进行中（尚未写入）' &&
          detailPending.vals['标题'] === longTitle &&
          detailPending.fullDesc === longDesc.replace(/\s+/g, ' ').trim() &&
          sameJson(await readTask(ids.T1), tasks.T1),
        JSON.stringify({ pending: detailPending.pending, status: detailPending.vals['状态'] }),
      );
      await modalClickButton('任务详情', '关闭');
      await waitModalGone('任务详情');
      await clickCardButton(ids.T1, '编辑');
      await waitFor(modalExpr('编辑任务'), 8000, '编辑任务弹窗');
      await waitFor(
        `(() => { const m = ${modalExpr('编辑任务')}; return m?.querySelector('input#title')?.value === ${JSON.stringify(longTitle)} && m?.querySelector('input#status')?.closest('.ant-select')?.querySelector('.ant-select-selection-item')?.textContent.replace(/\\s+/g, '') === '进行中'; })()`,
        8000,
        '编辑弹窗按待应用目标回填完成',
      );
      const formBefore = {
        status: await selectedFormStatus('编辑任务'),
        title: await modalFieldValue('编辑任务', 'input#title'),
        desc: await modalFieldValue('编辑任务', 'textarea#description'),
      };
      record(
        'edit-form-shows-pending-target',
        '已有待应用状态时打开编辑弹窗：状态控件回显待应用目标「进行中」，普通字段回显当前已保存值',
        formBefore.status === '进行中' &&
          formBefore.title === longTitle &&
          formBefore.desc === longDesc,
        JSON.stringify({ status: formBefore.status, title: formBefore.title.slice(0, 40) }),
      );
      const newTitle = `T1-已编辑标题-${stamp}`;
      const newDesc = '普通字段编辑后的描述\n第二行普通字段';
      const newNote = '普通字段编辑后的备注';
      await modalSetValue('编辑任务', 'input#title', newTitle);
      await modalSetValue('编辑任务', 'textarea#description', newDesc);
      await modalSetValue('编辑任务', 'textarea#note', newNote);
      await sleep(200);
      await screenshot('v22-05-edit-pending.png');
      const saveClicked = await modalClickButton('编辑任务', '保存');
      await sleep(1200);
      const saveDebug = await evaluate(
        `(() => { const m = ${modalExpr('编辑任务')}; return { saveClicked: ${JSON.stringify(saveClicked)}, stillOpen: !!m, errors: [...document.querySelectorAll('.ant-form-item-explain-error')].map((n) => n.textContent), toasts: [...document.querySelectorAll('.ant-message-notice-content')].map((n) => n.textContent.replace(/\\s+/g, ' ').trim()), modalText: m?.querySelector('.ant-modal-content')?.innerText.replace(/\\s+/g, ' ').trim().slice(-500) ?? null }; })()`,
      );
      if (saveDebug.stillOpen) {
        await screenshot('v22-05c-edit-save-debug.png');
        throw new Error('保存后编辑弹窗仍未关闭：' + JSON.stringify(saveDebug));
      }
      await waitModalGone('编辑任务');
      const afterEditTitle = await waitTask(
        ids.T1,
        (t) => t.title === newTitle && t.description === newDesc && t.note === newNote,
        '编辑普通字段保存',
      );
      await waitFor(
        `${cardExpr(ids.T1)}?.getAttribute('aria-label') === ${JSON.stringify('任务 ' + newTitle)}`,
        10000,
        '编辑后卡片回显新标题',
      );
      const afterEditCard = await cardInfo(ids.T1);
      record(
        'edit-normal-fields-keeps-pending',
        '有待应用时编辑标题/描述/备注并保存：普通字段立即写库回显，status 仍为 todo、completedAt 未变；待应用标记与「待办 → 进行中」保留',
        afterEditTitle.status === 'todo' &&
          afterEditTitle.completedAt === tasks.T1.completedAt &&
          afterEditCard.title === newTitle &&
          afterEditCard.desc === newDesc &&
          afterEditCard.note?.includes(newNote) === true &&
          afterEditCard.pendingAttr === 'doing' &&
          afterEditCard.pendingNodes === 1 &&
          afterEditCard.transition === '待办 → 进行中' &&
          afterEditCard.status === '待办',
        JSON.stringify({
          dbStatus: afterEditTitle.status,
          dbTitle: afterEditTitle.title,
          pending: afterEditCard.transition,
          cardClass: afterEditCard.cls,
        }),
      );
      await clickCardButton(ids.T1, '编辑');
      await waitFor(modalExpr('编辑任务'), 8000, '再次打开编辑');
      await waitFor(
        `(() => { const m = ${modalExpr('编辑任务')}; return m?.querySelector('input#title')?.value === ${JSON.stringify(newTitle)} && m?.querySelector('input#status')?.closest('.ant-select')?.querySelector('.ant-select-selection-item')?.textContent.replace(/\\s+/g, '') === '进行中'; })()`,
        8000,
        '再次编辑时回填已保存字段与待应用目标',
      );
      const formSecond = await selectedFormStatus('编辑任务');
      await chooseFormStatus('编辑任务', '已完成');
      const formAfterChoose = await selectedFormStatus('编辑任务');
      await screenshot('v22-05b-edit-status-target.png');
      await modalClickButton('编辑任务', '保存');
      await waitModalGone('编辑任务');
      await waitFor(
        `${cardExpr(ids.T1)}?.dataset.pendingStatus === 'done'`,
        10000,
        '编辑弹窗改状态进入同一队列',
      );
      const editedPending = await cardInfo(ids.T1);
      const dbAfterModalStatus = await readTask(ids.T1);
      record(
        'edit-modal-status-enters-same-queue',
        '编辑弹窗内把状态从待应用目标进行中改为已完成：只更新同一条待应用记录（待办 → 已完成），任务仍在待办页且 DB status 仍 todo',
        formSecond === '进行中' &&
          formAfterChoose === '已完成' &&
          editedPending.pendingNodes === 1 &&
          editedPending.pendingAttr === 'done' &&
          editedPending.transition === '待办 → 已完成' &&
          editedPending.status === '待办' &&
          (await cardIds()).includes(ids.T1) &&
          dbAfterModalStatus.status === 'todo' &&
          dbAfterModalStatus.title === newTitle,
        JSON.stringify({
          formSecond,
          formAfterChoose,
          pending: editedPending.transition,
          dbStatus: dbAfterModalStatus.status,
        }),
      );
      const undoTitle = await clickCardButton(ids.T1, '撤销');
      await waitFor(`!${cardExpr(ids.T1)}?.classList.contains('is-pending')`, 6000, 'T1 撤销清空');
      const afterUndoTitle = await readTask(ids.T1);
      record(
        'edit-then-undo',
        '编辑兼容流程结束点「撤销」：清除待应用；数据库保持 todo 且保留已保存的新标题/描述/备注',
        undoTitle &&
          afterUndoTitle.status === 'todo' &&
          afterUndoTitle.title === newTitle &&
          afterUndoTitle.description === newDesc &&
          afterUndoTitle.note === newNote &&
          afterUndoTitle.longTaskId === null &&
          sameJson(
            without(afterUndoTitle, ['updatedAt', 'longTaskId']),
            without({ ...tasks.T1, title: newTitle, description: newDesc, note: newNote }, [
              'updatedAt',
              'longTaskId',
            ]),
          ),
        JSON.stringify({ status: afterUndoTitle.status, title: afterUndoTitle.title }),
      );

      // ---------------- 每日日程/长期任务原有行为 ----------------
      await clickNav('每日日程');
      await waitFor(
        `location.hash === '#/daily' && document.querySelector('h1')?.textContent.trim() === '每日日程' && document.querySelector('.schedule-board')`,
        15000,
        '回每日日程',
      );
      await waitFor(
        `!!${`[...document.querySelectorAll('article.task-row')].find((r) => r.getAttribute('aria-label') === ${JSON.stringify('任务 ' + tasks.M.title)})`}`,
        12000,
        '每日日程显示 M',
      );
      const dailyCheck = await evaluate(
        `(() => ({ daily: document.querySelector('h1').textContent.trim(), hasA: !!document.querySelector('article.task-row[aria-label=${JSON.stringify('任务 ' + tasks.A.title)}]'), hasM: [...document.querySelectorAll('article.task-row')].some((r) => r.getAttribute('aria-label') === ${JSON.stringify('任务 ' + tasks.M.title)}), hasLong: [...document.querySelectorAll('.app-nav__label')].some((x) => x.textContent.trim() === '长期任务') }))()`,
      );
      record(
        'daily-route-regression',
        '每日日程保持原布局/标题且可读同一 tasks：A（已完成）与 M、T4 等今天任务仍在按天列表；长期任务入口存在',
        dailyCheck.daily === '每日日程' && dailyCheck.hasA && dailyCheck.hasM && dailyCheck.hasLong,
        JSON.stringify(dailyCheck),
      );
      const originalM = await readTask(ids.M);
      const openedDailyStatus = await evaluate(
        `(() => { const row = [...document.querySelectorAll('article.task-row')].find((r) => r.getAttribute('aria-label') === ${JSON.stringify('任务 ' + tasks.M.title)}); const btn = row?.querySelector('button[aria-label="状态"]'); if (!btn) return false; btn.click(); return true; })()`,
      );
      if (!openedDailyStatus) throw new Error('每日日程中未找到 M 的状态按钮');
      const dailyItemExpr = `[...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].find((li) => li.textContent.replace(/\\s+/g, '') === '进行中')`;
      await waitFor(dailyItemExpr, 8000, '每日日程状态下拉');
      await evaluate(`(() => { const item = ${dailyItemExpr}; item.click(); return true; })()`);
      const mAfterDaily = await waitTask(ids.M, (t) => t.status === 'doing', '每日日程立即写库');
      record(
        'daily-status-immediate',
        '每日日程原有状态修改保持即时：将 M 改为进行中后立即写库（不弹暂存确认），其他字段不变',
        mAfterDaily.status === 'doing' &&
          mAfterDaily.completedAt === null &&
          mAfterDaily.longTaskId === null &&
          sameJson(
            without(mAfterDaily, ['status', 'updatedAt', 'longTaskId']),
            without(originalM, ['status', 'updatedAt', 'longTaskId']),
          ) &&
          !(await evaluate(`!!document.querySelector('.status-page')`)),
        JSON.stringify({
          status: mAfterDaily.status,
          updatedAtChanged: mAfterDaily.updatedAt !== originalM.updatedAt,
        }),
      );
      await clickNav('长期任务');
      await waitFor(
        `location.hash === '#/long-term' && document.querySelector('h1')?.textContent.trim() === '长期任务'`,
        15000,
        '长期任务页面',
      );
      record(
        'long-term-regression',
        '长期任务页面仍可正常进入（h1 长期任务、.long-panel 存在），无状态暂存 UI/确认弹窗，任务未被暂存逻辑触碰',
        (await evaluate(`!!document.querySelector('.long-panel')`)) &&
          !(await modalVisible('有尚未应用的状态修改')) &&
          sameJson(await readTask(ids.M), mAfterDaily),
        JSON.stringify({ active: await activeLabel(), hash: await evaluate('location.hash') }),
      );
      await clickNav('进行中');
      await waitFor(
        `location.hash === '#/in-progress' && document.querySelectorAll('.status-task-card').length === 4 && ${cardExpr(ids.M)} && ${cardExpr(ids.C)} && ${cardExpr(ids.F1)} && ${cardExpr(ids.F2)}`,
        15000,
        '每日日程改为进行中后分类页同步出现 M',
      );
      record(
        'daily-change-reflected',
        '每日日程改为进行中的 M 立即出现在「进行中」；此时该页有四张卡（C/F1/F2/M）',
        sameJson(
          (await groupInfo()).flatMap((g) => g.ids).sort(),
          [ids.C, ids.F1, ids.F2, ids.M].sort(),
        ),
        JSON.stringify(await groupInfo()),
      );

      // ---------------- beforeunload 保护 + 窄屏 ----------------
      await chooseCardStatus(ids.C, '待办');
      await waitFor(`${cardExpr(ids.C)}?.dataset.pendingStatus === 'todo'`, 6000, 'C 暂存待办');
      const originalFinalC = await readTask(ids.C);
      const syntheticBeforeUnload = await evaluate(
        `(() => { const e = new Event('beforeunload', { cancelable: true }); const dispatched = window.dispatchEvent(e); return { dispatched, defaultPrevented: e.defaultPrevented, returnValue: e.returnValue }; })()`,
      );
      record(
        'beforeunload-guard-enabled',
        '存在待应用修改时 beforeunload 被取消（preventDefault），提示尚未写入且 DB 的 C 仍为 doing',
        syntheticBeforeUnload.defaultPrevented === true &&
          sameJson(await readTask(ids.C), originalFinalC) &&
          sameJson(originalFinalC, originalC),
        JSON.stringify(syntheticBeforeUnload),
      );

      await client.send('Emulation.setDeviceMetricsOverride', {
        width: 480,
        height: 1100,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await sleep(500);
      const narrow = await evaluate(`(() => {
        const cards = [...document.querySelectorAll('.status-task-card')];
        const rect = (el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) }; };
        const items = cards.map((card) => {
          const rail = rect(card.querySelector('.status-task-card__rail'));
          const body = rect(card.querySelector('.status-task-card__body'));
          const actions = rect(card.querySelector('.status-task-card__actions'));
          const pending = card.querySelector('.status-task-card__pending');
          return { id: card.dataset.taskId, card: rect(card), rail, body, actions, pending: pending ? rect(pending) : null, actionsButtons: [...card.querySelectorAll('.status-task-card__actions button')].map((b) => ({ text: b.textContent.replace(/\\s+/g, ''), r: rect(b) })) };
        });
        return {
          innerWidth: window.innerWidth, docScrollWidth: document.documentElement.scrollWidth, bodyScrollWidth: document.body.scrollWidth,
          page: rect(document.querySelector('.status-page')),
          items,
          overflowEls: [...document.querySelectorAll('.status-page *')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > window.innerWidth + 2 || r.left < -2); }).slice(0, 8).map((el) => el.className || el.tagName),
        };
      })()`);
      const narrowOk =
        narrow.items.length === 4 &&
        narrow.items.every((item) => {
          const inside = item.card.right <= narrow.innerWidth + 1 && item.card.left >= 0;
          const noOverlap = item.actions.top >= Math.max(item.body.bottom, item.rail.bottom) - 1;
          const room =
            item.actions.right <= item.card.right + 1 && item.rail.right <= item.body.left + 1;
          const buttonsVisible =
            item.actionsButtons.length === 2 &&
            item.actionsButtons.every((b) => b.r.width > 0 && b.r.height > 0);
          const pendingVisible =
            item.pending === null ||
            (item.pending.width > 0 &&
              item.pending.right <= item.card.right + 1 &&
              item.pending.left >= item.card.left - 1);
          return inside && noOverlap && room && buttonsVisible && pendingVisible;
        });
      record(
        'narrow-layout-480',
        '480px 窄屏：无横向溢出；操作区换行到卡片底部且不与日期/正文重叠，详情/编辑/撤销和待应用提示均可见',
        narrow.innerWidth === 480 &&
          narrow.docScrollWidth <= 481 &&
          narrow.overflowEls.length === 0 &&
          narrowOk,
        JSON.stringify(narrow),
      );
      await screenshot('v22-08-doing-narrow-pending.png');
      await client.send('Emulation.clearDeviceMetricsOverride');
      await sleep(500);

      // 真实刷新触发 Chrome 原生 beforeunload 确认：第一次取消留在本页，第二次接受刷新（未提交的状态不写库）
      const dialogCountBefore = dialogEvents().length;
      let reloadError = null;
      const firstReload = client.send('Page.reload', { ignoreCache: true }).catch((e) => {
        reloadError = String(e);
      });
      const firstDialog = await waitForDialog(0, 10000);
      let dismissed = null;
      if (firstDialog) {
        await client.send('Page.handleJavaScriptDialog', { accept: false });
        dismissed = true;
      }
      await Promise.race([firstReload, sleep(2000)]);
      await sleep(700);
      const afterDismiss = await evaluate(
        `(() => ({ hash: location.hash, ready: document.readyState, pending: ${cardExpr(ids.C)}?.classList.contains('is-pending') ?? null, transition: ${cardExpr(ids.C)}?.querySelector('.status-task-card__pending-transition')?.textContent.replace(/\\s+/g, ' ').trim() ?? null }))()`,
      );
      record(
        'native-beforeunload-real-refresh',
        '真实 Chrome 刷新触发原生 beforeunload 确认（Page.javascriptDialogOpening type=beforeunload）；取消后仍在原页、C 的待应用提示保留、DB 未写入',
        firstDialog?.type === 'beforeunload' &&
          dismissed === true &&
          afterDismiss.hash === '#/in-progress' &&
          afterDismiss.pending === true &&
          afterDismiss.transition === '进行中 → 待办' &&
          sameJson(await readTask(ids.C), originalC),
        JSON.stringify({
          dialog: firstDialog,
          reloadError,
          afterDismiss,
          dialogs: dialogEvents().length - dialogCountBefore,
        }),
      );
      const beforeSecond = dialogEvents().length;
      let secondReloadError = null;
      const secondReload = client.send('Page.reload', { ignoreCache: true }).catch((e) => {
        secondReloadError = String(e);
      });
      const secondDialog = await waitForDialog(beforeSecond, 10000);
      let accepted = null;
      if (secondDialog) {
        await client.send('Page.handleJavaScriptDialog', { accept: true });
        accepted = true;
      }
      await Promise.race([secondReload, sleep(1500)]);
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '进行中' && document.querySelectorAll('.status-task-card').length === 4 && ${cardExpr(ids.C)}`,
        20000,
        '接受刷新后重载页面',
      );
      await sleep(500);
      const afterAcceptReload = await cardInfo(ids.C);
      record(
        'refresh-does-not-autosave-pending',
        '确认刷新后页面重载：待应用 React 队列丢弃，C 仍为原状态「进行中」且无 pending 标记；刷新前未写库，C 最终仍 doing（不会伪称自动保存）',
        accepted === true &&
          secondDialog?.type === 'beforeunload' &&
          afterAcceptReload !== null &&
          afterAcceptReload.status === '进行中' &&
          afterAcceptReload.pendingNodes === 0 &&
          sameJson(await readTask(ids.C), originalC),
        JSON.stringify({
          dialog: secondDialog,
          reloadError: secondReloadError,
          card: afterAcceptReload && {
            status: afterAcceptReload.status,
            pendingNodes: afterAcceptReload.pendingNodes,
            cls: afterAcceptReload.cls,
          },
        }),
      );

      const dialogsAfterPendingGone = dialogEvents().length;
      await client.send('Page.reload', { ignoreCache: true });
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '进行中' && document.querySelectorAll('.status-task-card').length === 4`,
        20000,
        '无暂存正常刷新',
      );
      await sleep(400);
      record(
        'no-pending-refresh-unaffected',
        '没有待应用修改时刷新直接完成：无原生确认弹窗，页面正常重载，数据不变',
        dialogEvents().length === dialogsAfterPendingGone &&
          (await evaluate('location.hash')) === '#/in-progress' &&
          sameJson(await readTask(ids.C), originalC),
        JSON.stringify({ dialogs: dialogEvents().length, hash: await evaluate('location.hash') }),
      );

      const schemaAfter = await readSchema();
      record(
        'schema-unchanged',
        'IndexedDB Schema 未改：version 20、11 张表，未新增待应用存储/字段；全部仍只在 tasks 临时 React state',
        schemaAfter.version === schemaBefore.version &&
          schemaAfter.version === 20 &&
          schemaAfter.stores.length === 11 &&
          sameJson([...schemaAfter.stores].sort(), [...schemaBefore.stores].sort()),
        JSON.stringify(schemaAfter),
      );
      const finalTasks = (await readAllTasks()).sort((a, b) => a.id.localeCompare(b.id));
      record(
        'task-count-and-ids',
        '全部流程后 tasks 仍为事先写入的 13 条、ID 不变、无复制或额外任务记录',
        finalTasks.length === 13 &&
          sameJson(
            finalTasks.map((t) => t.id),
            Object.keys(ids)
              .map((k) => ids[k])
              .sort(),
          ),
        JSON.stringify({ count: finalTasks.length }),
      );
      const externalRequests = client.requests.filter(
        (u) => !u.startsWith('file:') && u !== 'about:blank',
      );
      const consoleErrors = client.consoleLines.filter((l) => l.type === 'error');
      record(
        'offline-no-external-requests',
        '全程仅 file:// 资源请求，0 条 http(s)/远程请求',
        externalRequests.length === 0,
        JSON.stringify(externalRequests.slice(0, 5)),
      );
      record(
        'console-clean',
        '全程无 console.error、无未捕获异常',
        consoleErrors.length === 0 && client.exceptions.length === 0,
        JSON.stringify({
          consoleErrors: consoleErrors.slice(0, 3),
          exceptions: client.exceptions.slice(0, 3),
        }),
      );

      fs.writeFileSync(
        STATE,
        JSON.stringify({
          stamp,
          today,
          tomorrow,
          yesterday,
          dayAfter,
          ids,
          titles: Object.fromEntries(Object.entries(tasks).map(([k, t]) => [k, t.title])),
          finalTasks,
          schema: schemaAfter,
          labels: { todo: await countText() },
        }),
      );
      payload.finalStatuses = Object.fromEntries(finalTasks.map((t) => [t.id, t.status]));
      payload.schema = schemaAfter;
    } else {
      // ------------------------------------------------------------------
      // persist：关闭并重开 Chrome 进程后读取持久化状态，并核对分类页
      // ------------------------------------------------------------------
      const { ids, titles } = state;
      const expectedById = Object.fromEntries(state.finalTasks.map((t) => [t.id, t]));
      await waitFor(
        `document.querySelector('h1') && document.querySelector('.app-shell')`,
        30000,
        '重开后应用首屏',
      );
      record(
        'reopen-file',
        '关闭 Chrome 后用同一 profile 重新启动，file:// 离线应用正常加载',
        (await evaluate('location.protocol')) === 'file:' &&
          (await evaluate('document.title')) === 'Work and Task',
        JSON.stringify(
          await evaluate(
            `({ hash: location.hash, h1: document.querySelector('h1')?.textContent.trim(), protocol: location.protocol, title: document.title })`,
          ),
        ),
      );
      const actual = (await readAllTasks()).sort((a, b) => a.id.localeCompare(b.id));
      record(
        'persisted-after-restart',
        '关闭重开后：13 条任务逐字段与关闭前一致，状态修改（A/B→done、F1/F2/M→doing）、普通字段编辑（T1）全部持久化，C 仍 doing',
        actual.length === 13 && sameJson(actual, state.finalTasks),
        JSON.stringify(
          actual.map((t) => ({ id: t.id.replace(`v22-${state.stamp}-`, ''), status: t.status })),
        ),
      );
      record(
        'schema-after-restart',
        '重开后 Schema 仍 version 20 / 11 张表',
        (await readSchema()).version === 20 && (await readSchema()).stores.length === 11,
        JSON.stringify(await readSchema()),
      );

      await evaluate(`location.hash = '#/todo'`);
      await waitFor(
        `location.hash === '#/todo' && document.querySelector('h1')?.textContent.trim() === '待办任务' && document.querySelectorAll('.status-task-card').length === 4`,
        15000,
        '重开后的待办页',
      );
      const todoGroups = await groupInfo();
      record(
        'todo-after-restart',
        '重开后待办页：仅余 T1–T4，T1 显示编辑后的新标题；分组仍按计划日期且无待应用标记或确认',
        sameJson(
          todoGroups.map((g) => g.ids),
          [[ids.T2], [ids.T4], [ids.T1], [ids.T3]],
        ) &&
          (await cardInfo(ids.T1)).title === expectedById[ids.T1].title &&
          expectedById[ids.T1].title === `T1-已编辑标题-${state.stamp}` &&
          titles.T1.startsWith('T1-长标题换行验证-') &&
          (await evaluate(`document.querySelectorAll('.status-task-card.is-pending').length`)) ===
            0 &&
          !(await modalVisible('有尚未应用的状态修改')),
        JSON.stringify(todoGroups),
      );

      await evaluate(`location.hash = '#/completed'`);
      await waitFor(
        `location.hash === '#/completed' && document.querySelector('h1')?.textContent.trim() === '已完成任务' && document.querySelectorAll('.status-task-card').length === 4`,
        15000,
        '重开后的已完成页',
      );
      const completedGroups = await groupInfo();
      record(
        'completed-after-restart',
        '重开后已完成页包含 A/B/E/F（B→E 为昨天、A→F 为今天）；暂存后确认应用的 A/B 出现在正确目标分类',
        sameJson(
          completedGroups.map((g) => g.ids),
          [
            [ids.B, ids.E],
            [ids.A, ids.F],
          ],
        ) &&
          (await cardInfo(ids.A)).status === '已完成' &&
          (await cardInfo(ids.B)).status === '已完成',
        JSON.stringify(completedGroups),
      );
      await screenshot('v22-09-completed-after-restart.png');
      await evaluate(`location.hash = '#/in-progress'`);
      await waitFor(
        `location.hash === '#/in-progress' && document.querySelector('h1')?.textContent.trim() === '进行中' && document.querySelectorAll('.status-task-card').length === 4`,
        15000,
        '重开后的进行中页',
      );
      const doingGroups = await groupInfo();
      record(
        'doing-after-restart',
        '重开后进行中为 C/F1/F2/M 四项，不再包含 A/B；按计划日期分组的顺序与样式正常',
        sameJson(
          doingGroups.map((g) => g.ids),
          [[ids.M], [ids.F1, ids.F2], [ids.C]],
        ) &&
          (await activeLabel()) === '进行中' &&
          !(await modalVisible('有尚未应用的状态修改')),
        JSON.stringify(doingGroups),
      );
      await screenshot('v22-10-doing-after-restart.png');
      const externalRequests = client.requests.filter(
        (u) => !u.startsWith('file:') && u !== 'about:blank',
      );
      const consoleErrors = client.consoleLines.filter((l) => l.type === 'error');
      record(
        'persist-offline-clean',
        '重开后的全部页面仍无外部请求、无 console.error、无未捕获异常',
        externalRequests.length === 0 &&
          consoleErrors.length === 0 &&
          client.exceptions.length === 0,
        JSON.stringify({
          externalRequests,
          consoleErrors: consoleErrors.slice(0, 3),
          exceptions: client.exceptions.slice(0, 3),
        }),
      );
    }
  } catch (error) {
    fatal = error?.stack || String(error);
    console.error('FATAL:', fatal);
  } finally {
    try {
      await Promise.race([client.send('Browser.close').catch(() => {}), sleep(1500)]);
    } catch {
      /* ignore */
    }
    client.ws.close();
    await sleep(700);
    try {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      /* ignore */
    }
  }

  payload.checks = results;
  payload.summary = {
    total: results.length,
    pass: results.filter((r) => r.status === 'PASS').length,
    fail: results.filter((r) => r.status === 'FAIL').length,
  };
  payload.fatal = fatal;
  fs.writeFileSync(OUT, JSON.stringify(payload, null, 2));
  console.log(JSON.stringify(payload.summary));
  if (fatal) console.error(fatal);
  process.exit(fatal || results.some((r) => r.status === 'FAIL') ? 1 : 0);
}

run().catch((error) => {
  console.error(error?.stack || String(error));
  process.exit(1);
});
