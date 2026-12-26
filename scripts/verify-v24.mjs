/**
 * V2.4 验收：状态立即应用、统一编辑/软删除、实际完成日期（真实 Chrome / file://）。
 *
 * 用法：
 *   node scripts/verify-v24.mjs --app=<Work_Lite_Offline/index.html> --profile=<dir>
 *     --out=<json> --shots=<dir> --port=9650
 *
 * 只使用专用的全新临时 profile 写入脚本自己的测试夹具，不接触既有用户数据。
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
const APP = args.app ? path.resolve(args.app) : '';
const PROFILE = args.profile ? path.resolve(args.profile) : '';
const OUT = args.out || 'v24-main.json';
const SHOTS = args.shots ? path.resolve(args.shots) : '';
const PORT = Number(args.port || 9650);
const EXE = args.exe || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

if (!APP || !PROFILE) {
  console.error('缺少 --app 或 --profile');
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const record = (id, name, ok, detail = '') => {
  results.push({
    id: `main.${id}`,
    name,
    status: ok ? 'PASS' : 'FAIL',
    detail: detail == null ? '' : String(detail).slice(0, 1800),
  });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${id} ${name} :: ${String(detail ?? '').slice(0, 700)}`);
};
const localIso = (offset = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const shiftIso = (iso, offset) => {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d + offset);
  const p = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
};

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
    if (!msg.method) return;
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
  return { ws, opened, send, consoleLines, exceptions, requests };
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
      '--window-size=1460,1040',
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
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await client.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
  });
  await client.send('Page.bringToFront');
  return { child, client, version, url };
}

async function run() {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  if (fs.existsSync(PROFILE)) fs.rmSync(PROFILE, { recursive: true, force: true });
  const { child, client, version, url } = await launch();
  const payload = {
    phase: 'main',
    url,
    protocol: 'file:',
    browserVersion: version.Browser,
    userAgent: version['User-Agent'],
  };
  let fatal = null;
  try {
    const evaluate = async (expression, opts = {}) => {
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
    const waitFor = async (expression, timeout = 15000, label = '') => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        try {
          if (await evaluate(`!!(${expression})`)) return true;
        } catch {
          /* navigation in progress */
        }
        await sleep(150);
      }
      throw new Error('等待超时：' + (label || expression));
    };
    const screenshot = async (name) => {
      if (!SHOTS) return;
      await sleep(350);
      const shot = await client.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: false,
      });
      fs.writeFileSync(path.join(SHOTS, name), Buffer.from(shot.data, 'base64'));
    };
    const readAllTasks = async () => {
      const rows = await evaluate(`new Promise((resolve) => {
        const req = indexedDB.open('daily-schedule-lite');
        req.onerror = () => resolve({ error: String(req.error) });
        req.onsuccess = () => {
          const db = req.result;
          try {
            const r = db.transaction('tasks', 'readonly').objectStore('tasks').getAll();
            r.onsuccess = () => { const rows = r.result; db.close(); resolve(rows); };
            r.onerror = () => { db.close(); resolve({ error: String(r.error) }); };
          } catch (e) { db.close(); resolve({ error: String(e) }); }
        };
      })`);
      if (!Array.isArray(rows)) throw new Error('读取 tasks 失败：' + JSON.stringify(rows));
      return rows;
    };
    const readSchema = () =>
      evaluate(`new Promise((resolve) => {
        const req = indexedDB.open('daily-schedule-lite');
        req.onsuccess = () => {
          const db = req.result;
          const info = { version: db.version, stores: [...db.objectStoreNames] };
          db.close(); resolve(info);
        };
        req.onerror = () => resolve({ error: String(req.error) });
      })`);
    const waitDb = async (id, predicate, label) => {
      const end = Date.now() + 15000;
      let last = null;
      while (Date.now() < end) {
        try {
          const rows = await readAllTasks();
          last = rows.find((row) => row.id === id) ?? null;
          if (last && predicate(last)) return last;
        } catch {
          /* navigation / retry */
        }
        await sleep(160);
      }
      throw new Error('等待数据库超时：' + label + ' :: ' + JSON.stringify(last)?.slice(0, 600));
    };
    const modalExpr = (title) =>
      `([...document.querySelectorAll('.ant-modal')].find((m) => m.querySelector('.ant-modal-title')?.textContent.trim() === ${JSON.stringify(title)} && m.getClientRects().length > 0) || null)`;
    const anyModalExpr = (title) =>
      `([...document.querySelectorAll('.ant-modal')].find((m) => m.getClientRects().length > 0 && m.textContent.includes(${JSON.stringify(title)})) || null)`;
    const waitModal = (title) =>
      waitFor(`${modalExpr(title)} !== null`, 12000, '弹窗出现：' + title);
    const waitModalGone = (title) =>
      waitFor(`${modalExpr(title)} === null`, 12000, '弹窗关闭：' + title);
    const waitAnyModal = (title) =>
      waitFor(`${anyModalExpr(title)} !== null`, 12000, '弹窗出现：' + title);
    const waitAnyModalGone = (title) =>
      waitFor(`${anyModalExpr(title)} === null`, 12000, '弹窗关闭：' + title);
    const clickAnyModalButton = (title, label) =>
      evaluate(`(() => {
        const modal = ${anyModalExpr(title)};
        if (!modal) return false;
        const btn = [...modal.querySelectorAll('button')].find((b) => b.textContent.replace(/\\s+/g, '') === ${JSON.stringify(label)} && b.getClientRects().length > 0 && !b.disabled);
        if (!btn) return false;
        btn.click(); return true;
      })()`);
    const clickModalButton = (title, label) => clickAnyModalButton(title, label);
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
    const clickNav = (label) =>
      evaluate(
        `(() => { const a = [...document.querySelectorAll('.app-nav a')].find((x) => x.querySelector('.app-nav__label')?.textContent.trim() === ${JSON.stringify(label)}); if (!a) return false; a.click(); return true; })()`,
      );
    const waitHeading = (heading) =>
      waitFor(
        `document.querySelector('h1')?.textContent.trim() === ${JSON.stringify(heading)}`,
        20000,
        '页面标题 ' + heading,
      );
    const selectorFor = (id) =>
      `article.task-row[data-task-id="${id}"], article.status-task-card[data-task-id="${id}"]`;
    const cardInfo = (id) =>
      evaluate(`(() => {
        const c = document.querySelector(${JSON.stringify(selectorFor(id))});
        if (!c) return null;
        const tx = (s) => c.querySelector(s)?.textContent.replace(/\\s+/g, ' ').trim() ?? null;
        return {
          pending: c.getAttribute('data-pending-status'),
          pendingDate: c.getAttribute('data-pending-completed-date'),
          title: tx('[aria-label="任务标题"]'),
          completion: tx('.status-task-card__completion'),
          missing: !!c.querySelector('.status-task-card__completion.is-missing'),
          rail: tx('.status-task-card__rail'),
          pendingDateText: tx('.status-task-card__pending-date'),
          apply: !!c.querySelector('.status-task-card__apply'),
          undo: !!c.querySelector('.status-task-card__undo'),
          text: c.textContent.replace(/\\s+/g, ' ').trim(),
        };
      })()`);
    const waitMenusClosed = () =>
      waitFor(
        `[...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].filter((i) => i.getClientRects().length > 0).length === 0`,
        5000,
        '下拉菜单关闭',
      );
    const openCardMenu = async (id) => {
      await waitMenusClosed();
      const ok = await evaluate(`(() => {
        const c = document.querySelector(${JSON.stringify(selectorFor(id))});
        const b = c && c.querySelector('button[aria-label="更多操作"]');
        if (!b) return false; b.click(); return true;
      })()`);
      if (!ok) {
        const html = await evaluate(
          `document.querySelector(${JSON.stringify(selectorFor(id))})?.outerHTML.slice(0, 1800) ?? 'NO CARD'`,
        );
        throw new Error('找不到更多操作按钮：' + id + ' :: ' + html);
      }
      await waitFor(
        `[...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].some((i) => i.getClientRects().length > 0)`,
        6000,
        '更多操作菜单打开',
      );
    };
    const menuLabels = () =>
      evaluate(
        `[...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].filter((i) => i.getClientRects().length > 0).map((i) => i.textContent.replace(/\\s+/g, '').trim())`,
      );
    const clickMenuLabel = async (label) => {
      const clicked = await evaluate(`(() => {
        const item = [...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].find((i) => i.getClientRects().length > 0 && i.textContent.replace(/\\s+/g, '').trim() === ${JSON.stringify(label)});
        if (!item) return false; item.click(); return true;
      })()`);
      if (clicked) await waitMenusClosed();
      return clicked;
    };
    const stageStatus = async (id, label) => {
      await waitMenusClosed();
      const opened = await evaluate(`(() => {
        const c = document.querySelector(${JSON.stringify(selectorFor(id))});
        const b = c && c.querySelector('button[aria-label="状态"]');
        if (!b) return false; b.click(); return true;
      })()`);
      if (!opened) throw new Error('找不到状态按钮：' + id);
      await waitFor(
        `[...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].some((i) => i.getClientRects().length > 0 && i.textContent.replace(/\\s+/g, '') === ${JSON.stringify(label)})`,
        6000,
        '状态菜单：' + label,
      );
      const clicked = await evaluate(`(() => {
        const item = [...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].find((i) => i.getClientRects().length > 0 && i.textContent.replace(/\\s+/g, '') === ${JSON.stringify(label)});
        if (!item) return false; item.click(); return true;
      })()`);
      if (!clicked) throw new Error('点击状态菜单失败：' + label);
      await waitMenusClosed();
    };
    const realClickExpr = async (expression, scrollIntoView = true) => {
      const point = await evaluate(`(() => {
        const el = ${expression};
        if (!el) return null;
        if (${scrollIntoView}) el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return null;
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      if (!point) return false;
      await client.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: point.x,
        y: point.y,
        button: 'left',
        clickCount: 1,
      });
      await client.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: point.x,
        y: point.y,
        button: 'left',
        clickCount: 1,
      });
      return true;
    };
    const chooseModalDate = async (title, selector, iso) => {
      const inputExpr = `(${modalExpr(title)})?.querySelector(${JSON.stringify(selector)})`;
      if (!(await realClickExpr(inputExpr))) throw new Error('无法点击日期输入框：' + selector);
      await waitFor(
        `[...document.querySelectorAll('.ant-picker-dropdown .ant-picker-cell[title="${iso}"] .ant-picker-cell-inner')].some((c) => c.getClientRects().length > 0)`,
        6000,
        '日期面板 ' + iso,
      );
      const cellExpr = `[...document.querySelectorAll('.ant-picker-dropdown .ant-picker-cell[title="${iso}"] .ant-picker-cell-inner')].find((c) => c.getClientRects().length > 0)`;
      const cellClicked = await evaluate(`(() => {
        const cell = ${cellExpr};
        if (!cell) return { ok: false, reason: 'missing' };
        const r = cell.getBoundingClientRect();
        cell.click();
        return { ok: true, rect: { x: r.x, y: r.y, width: r.width, height: r.height } };
      })()`);
      if (!cellClicked?.ok)
        throw new Error('无法点击日期格：' + iso + ' :: ' + JSON.stringify(cellClicked));
      await waitFor(`(${inputExpr})?.value === ${JSON.stringify(iso)}`, 6000, '日期回填 ' + iso);
    };
    const stamp = Date.now().toString(36).slice(-6);
    const today = localIso(0);
    const yesterday = localIso(-1);
    const chosenF = shiftIso(today, -2);
    const chosenA2 = shiftIso(today, -3);
    const ids = {
      A: `v24-${stamp}-a`,
      B: `v24-${stamp}-b`,
      C: `v24-${stamp}-c`,
      D: `v24-${stamp}-d`,
      E: `v24-${stamp}-e`,
      F: `v24-${stamp}-f`,
      G: `v24-${stamp}-g`,
      H: `v24-${stamp}-h`,
    };
    const titles = {
      A: `V24-A立即应用-${stamp}`,
      B: `V24-B待办-${stamp}`,
      C: `V24-C未排期待办-${stamp}`,
      D: `V24-D进行中编辑-${stamp}`,
      E: `V24-E历史完成-${stamp}`,
      F: `V24-F历史缺失日期-${stamp}`,
      G: `V24-G待办删除-${stamp}`,
      H: `V24-H日程编辑-${stamp}`,
      D2: `V24-D已编辑-${stamp}`,
      H2: `V24-H已编辑-${stamp}`,
    };
    const baseMs = Date.now();
    const isoAt = (ms) => new Date(ms).toISOString();
    let seq = 0;
    const fixture = (key, status, planDate, extra = {}) => {
      seq += 1;
      const createdAt = isoAt(baseMs - 500000 + seq * 1000);
      return {
        id: ids[key],
        title: titles[key],
        description: `${key} 的说明`,
        projectId: null,
        status,
        priority: 'medium',
        planDate,
        dueDate: null,
        completedAt: extra.completedAt ?? null,
        parentId: null,
        tags: [],
        note: `${key} 备注`,
        archivedAt: null,
        deletedAt: null,
        createdAt,
        updatedAt: createdAt,
      };
    };
    const tasks = [
      fixture('A', 'todo', today),
      fixture('B', 'todo', shiftIso(today, 1)),
      fixture('C', 'todo', null),
      fixture('G', 'todo', today),
      fixture('H', 'todo', today),
      fixture('D', 'doing', today),
      fixture('E', 'done', today, { completedAt: yesterday }),
      fixture('F', 'done', null, { completedAt: null }),
    ];

    await waitFor(
      `location.protocol === 'file:' && document.querySelector('h1')?.textContent.trim() === '每日日程'`,
      30000,
      '首次加载每日日程',
    );
    const seeded = await evaluate(`new Promise((resolve) => {
      const req = indexedDB.open('daily-schedule-lite');
      req.onerror = () => resolve({ ok: false, error: String(req.error) });
      req.onsuccess = () => {
        const db = req.result;
        try {
          const tx = db.transaction('tasks', 'readwrite');
          for (const t of ${JSON.stringify(tasks)}) tx.objectStore('tasks').put(t);
          tx.oncomplete = () => { const version = db.version; db.close(); resolve({ ok: true, version }); };
          tx.onerror = () => { const error = String(tx.error); db.close(); resolve({ ok: false, error }); };
        } catch (e) { db.close(); resolve({ ok: false, error: String(e) }); }
      };
    })`);
    record(
      'fixture',
      '全新隔离 profile 写入 V2.4 夹具（8 条每日任务，含历史缺失完成日期）',
      seeded?.ok === true,
      JSON.stringify(seeded),
    );
    await client.send('Page.reload', { ignoreCache: true });
    await waitFor(
      `document.querySelector('h1')?.textContent.trim() === '每日日程' && !!document.querySelector('.task-row[data-task-id="${ids.H}"]')`,
      25000,
      '刷新后的每日日程与测试夹具任务',
    );
    const schema = await readSchema();
    record(
      'schema',
      '仍为 IndexedDB version 20 / 11 张表；completedAt 为可选普通字段，未升级 schema、未清空数据',
      schema?.version === 20 && schema.stores?.length === 11,
      JSON.stringify(schema),
    );

    // 1. 每日日程：菜单、编辑、预填。
    await openCardMenu(ids.H);
    const dailyMenu = await menuLabels();
    await screenshot('v24-01-daily-menu.png');
    record(
      'daily-menu',
      '每日日程任务菜单只有「编辑事件 / 删除事件」',
      JSON.stringify(dailyMenu) === JSON.stringify(['编辑事件', '删除事件']),
      JSON.stringify(dailyMenu),
    );
    await clickMenuLabel('编辑事件');
    await waitModal('编辑任务');
    await waitFor(
      `(${modalExpr('编辑任务')})?.querySelector('#title')?.value === ${JSON.stringify(titles.H)} && (${modalExpr('编辑任务')})?.querySelector('#description')?.value === 'H 的说明'`,
      6000,
      '编辑弹窗加载预填值',
    );
    const prefilled = await evaluate(`(() => {
      const m = ${modalExpr('编辑任务')};
      return { title: m?.querySelector('#title')?.value, description: m?.querySelector('#description')?.value };
    })()`);
    record(
      'daily-edit-prefill',
      '菜单编辑打开原有居中编辑弹窗并预填原标题与说明',
      prefilled?.title === titles.H && prefilled?.description === 'H 的说明',
      JSON.stringify(prefilled),
    );
    await modalSetValue('编辑任务', '#title', titles.H2);
    await waitFor(
      `(${modalExpr('编辑任务')})?.querySelector('#title')?.value === ${JSON.stringify(titles.H2)}`,
      4000,
      '日程标题回填',
    );
    const dailyModal = `${modalExpr('编辑任务')}`;
    await evaluate(
      `(() => { const modal = ${dailyModal}; const btn=[...modal.querySelectorAll('button')].find(b=>b.textContent.replace(/\\s+/g,'')==='保存'); btn.click(); return true; })()`,
    );
    await waitModalGone('编辑任务');
    const hEdited = await waitDb(ids.H, (t) => t.title === titles.H2, '每日日程任务编辑保存');
    const afterDailyEdit = await readAllTasks();
    await waitFor(
      `document.querySelector('.task-row[data-task-id="${ids.H}"]')?.textContent.includes(${JSON.stringify(titles.H2)}) === true`,
      6000,
      '每日日程卡片刷新为编辑后标题',
    );
    record(
      'daily-edit-save',
      '每日日程编辑保存成功后原任务更新：同一 id、标题更新、总数不增加',
      hEdited.id === ids.H &&
        afterDailyEdit.length === 8 &&
        (await evaluate(
          `document.querySelector('.task-row[data-task-id="${ids.H}"]')?.textContent.includes(${JSON.stringify(titles.H2)}) === true`,
        )),
      JSON.stringify({ rows: afterDailyEdit.length, title: hEdited.title, id: hEdited.id }),
    );

    // 2. 待办页：立即应用只提交当前任务，其他待应用保持不变。
    await clickNav('待办任务');
    await waitHeading('待办任务');
    await waitFor(
      `document.querySelectorAll('.status-task-card').length === 5`,
      15000,
      '待办页 5 条（A/B/C/G/H）',
    );
    let a = await cardInfo(ids.A);
    record(
      'todo-initial',
      '待办页显示 A/B/C/G/H（H 为编辑后的标题）',
      a?.pending === null && a?.title === titles.A,
      JSON.stringify(a),
    );

    await stageStatus(ids.A, '已完成');
    await waitModal('确认任务完成');
    const prompt = await evaluate(`(() => {
      const m = ${modalExpr('确认任务完成')};
      return {
        title: m?.querySelector('.ant-modal-title')?.textContent.trim(),
        text: m?.textContent.replace(/\\s+/g, ' ').trim(),
        dateLabel: [...(m?.querySelectorAll('label') ?? [])].map((x) => x.textContent.trim()).find((x) => x.includes('完成日期')) ?? null,
        inputValue: m?.querySelector('#completion-date-input')?.value ?? null,
        inputCount: m?.querySelectorAll('#completion-date-input').length ?? 0,
      };
    })()`);
    record(
      'done-prompt',
      '状态改为已完成弹出「确认任务完成」：说明文字、完成日期标签、默认今天',
      prompt?.title === '确认任务完成' &&
        prompt?.text.includes('请选择该任务实际完成的日期。') &&
        prompt?.inputValue === today &&
        prompt?.dateLabel?.includes('完成日期'),
      JSON.stringify(prompt),
    );
    await screenshot('v24-02-done-prompt.png');
    await clickModalButton('确认任务完成', '取消');
    await waitModalGone('确认任务完成');
    a = await waitDb(
      ids.A,
      (t) => t.status === 'todo' && t.completedAt === null,
      '取消完成弹窗后数据库不变',
    );
    const aCancelCard = await cardInfo(ids.A);
    record(
      'done-cancel',
      '完成日期弹窗点取消：A 仍为待办，completedAt 未写入，卡片无待应用',
      aCancelCard?.pending === null &&
        aCancelCard?.title === titles.A &&
        a.status === 'todo' &&
        a.completedAt === null,
      JSON.stringify(aCancelCard),
    );

    await stageStatus(ids.A, '已完成');
    await waitModal('确认任务完成');
    await chooseModalDate('确认任务完成', '#completion-date-input', yesterday);
    await clickModalButton('确认任务完成', '确认');
    await waitModalGone('确认任务完成');
    await waitFor(
      `document.querySelector(${JSON.stringify(selectorFor(ids.A))})?.getAttribute('data-pending-status') === 'done' && document.querySelector(${JSON.stringify(selectorFor(ids.A))})?.getAttribute('data-pending-completed-date') === ${JSON.stringify(yesterday)}`,
      8000,
      'A 待应用完成日期',
    );
    a = await cardInfo(ids.A);
    let dbA = (await readAllTasks()).find((t) => t.id === ids.A);
    record(
      'done-prompt-stage',
      '选择过去日期确认后，A 仅在页面待应用「待办→已完成 / 完成日期=昨天」，数据库仍待办且 completedAt=null',
      a?.pending === 'done' &&
        a?.pendingDate === yesterday &&
        a?.pendingDateText?.includes(yesterday) &&
        dbA.status === 'todo' &&
        dbA.completedAt === null,
      JSON.stringify({ card: a, db: { status: dbA.status, completedAt: dbA.completedAt } }),
    );

    for (const [key, label] of [
      ['B', '进行中'],
      ['C', '进行中'],
      ['G', '进行中'],
    ]) {
      await stageStatus(ids[key], label);
      await waitFor(
        `document.querySelector(${JSON.stringify(selectorFor(ids[key]))})?.getAttribute('data-pending-status') === 'doing'`,
        6000,
        key + ' 待应用进行中',
      );
    }
    const pendingBeforeApply = {
      A: await cardInfo(ids.A),
      B: await cardInfo(ids.B),
      C: await cardInfo(ids.C),
      G: await cardInfo(ids.G),
    };
    record(
      'pending-multi',
      '同时暂存 A（待办→已完成+日期）、B/C/G（待办→进行中），页面显示立即应用/撤销且数据库尚未写入',
      pendingBeforeApply.A?.pending === 'done' &&
        ['B', 'C', 'G'].every(
          (key) => pendingBeforeApply[key]?.pending === 'doing' && pendingBeforeApply[key]?.apply,
        ) &&
        (await readAllTasks())
          .filter((t) => [ids.A, ids.B, ids.C, ids.G].includes(t.id))
          .every((t) => t.status === 'todo' && t.completedAt === null),
      JSON.stringify(
        Object.fromEntries(
          Object.entries(pendingBeforeApply).map(([k, v]) => [
            k,
            { pending: v.pending, pendingDate: v.pendingDate, apply: v.apply, undo: v.undo },
          ]),
        ),
      ),
    );
    await screenshot('v24-03-pending-multi.png');

    const clickedApply = await evaluate(
      `document.querySelector(${JSON.stringify(selectorFor(ids.A))})?.querySelector('.status-task-card__apply')?.click(); true`,
    );
    record(
      'apply-button',
      'A 卡片出现可点击的「立即应用」',
      clickedApply === true && pendingBeforeApply.A.apply,
      String(clickedApply),
    );
    const appliedA = await waitDb(
      ids.A,
      (t) => t.status === 'done' && t.completedAt === yesterday,
      'A 立即应用写入',
    );
    await waitFor(
      `!document.querySelector(${JSON.stringify(selectorFor(ids.A))})`,
      8000,
      'A 立即应用后离开待办页',
    );
    const afterApply = {
      B: await cardInfo(ids.B),
      C: await cardInfo(ids.C),
      G: await cardInfo(ids.G),
    };
    const dbAfterApply = await readAllTasks();
    record(
      'immediate-only-current',
      '点 A「立即应用」后只提交 A：A 已完成且完成日期=昨天；B/C/G 仍是待应用，数据库仍待办，G 未删除',
      appliedA.id === ids.A &&
        appliedA.completedAt === yesterday &&
        ['B', 'C', 'G'].every((key) => afterApply[key]?.pending === 'doing') &&
        dbAfterApply
          .filter((t) => [ids.B, ids.C, ids.G].includes(t.id))
          .every((t) => t.status === 'todo' && t.completedAt === null && t.deletedAt === null),
      JSON.stringify({
        A: { status: appliedA.status, completedAt: appliedA.completedAt },
        others: Object.fromEntries(
          Object.entries(afterApply).map(([k, v]) => [k, { pending: v.pending, title: v.title }]),
        ),
      }),
    );
    await screenshot('v24-04-todo-after-immediate.png');

    // 3. 撤销仅影响 C；随后删除带待应用状态的 G。
    await evaluate(
      `document.querySelector(${JSON.stringify(selectorFor(ids.C))})?.querySelector('.status-task-card__undo')?.click(); true`,
    );
    await waitFor(
      `document.querySelector(${JSON.stringify(selectorFor(ids.C))})?.getAttribute('data-pending-status') === null`,
      6000,
      '撤销 C 的待应用',
    );
    const cUndoDb = (await readAllTasks()).find((t) => t.id === ids.C);
    const afterUndoC = {
      B: await cardInfo(ids.B),
      C: await cardInfo(ids.C),
      G: await cardInfo(ids.G),
    };
    record(
      'undo-single',
      '撤销 C 只清 C 的待应用：C 数据库仍待办；B、G 待应用不受影响',
      afterUndoC.C?.pending === null &&
        cUndoDb.status === 'todo' &&
        afterUndoC.B?.pending === 'doing' &&
        afterUndoC.G?.pending === 'doing',
      JSON.stringify({
        C: afterUndoC.C?.pending,
        B: afterUndoC.B?.pending,
        G: afterUndoC.G?.pending,
      }),
    );
    await stageStatus(ids.C, '进行中');
    await waitFor(
      `document.querySelector(${JSON.stringify(selectorFor(ids.C))})?.getAttribute('data-pending-status') === 'doing'`,
      6000,
      'C 重新待应用进行中',
    );

    await openCardMenu(ids.G);
    const todoMenu = await menuLabels();
    record(
      'todo-menu',
      '待办页任务菜单统一为「编辑事件 / 删除事件」',
      JSON.stringify(todoMenu) === JSON.stringify(['编辑事件', '删除事件']),
      JSON.stringify(todoMenu),
    );
    await clickMenuLabel('删除事件');
    await waitAnyModal('删除事件？');
    const deleteDialog = await evaluate(
      `(() => { const m = ${anyModalExpr('删除事件？')}; return { text: m?.textContent.replace(/\\s+/g, ' ').trim(), buttons: [...(m?.querySelectorAll('button') ?? [])].map((b) => b.textContent.replace(/\\s+/g, '')).filter(Boolean) }; })()`,
    );
    record(
      'delete-confirm',
      '删除事件弹出确认：提示将任务移入回收站，可取消',
      deleteDialog?.text.includes('移入回收站') &&
        deleteDialog?.buttons.includes('取消') &&
        deleteDialog?.buttons.includes('删除'),
      JSON.stringify(deleteDialog),
    );
    await screenshot('v24-05-delete-confirm.png');
    await clickAnyModalButton('删除事件？', '取消');
    await waitAnyModalGone('删除事件？');
    const gAfterCancel = await cardInfo(ids.G);
    const gDbCancel = (await readAllTasks()).find((t) => t.id === ids.G);
    record(
      'delete-cancel',
      '删除确认点取消：G 未软删除、卡片和待应用都在，数据库仍待办',
      gAfterCancel?.pending === 'doing' &&
        gDbCancel.deletedAt === null &&
        gDbCancel.status === 'todo',
      JSON.stringify({
        card: { pending: gAfterCancel?.pending, title: gAfterCancel?.title },
        db: { deletedAt: gDbCancel.deletedAt, status: gDbCancel.status },
      }),
    );

    await openCardMenu(ids.G);
    await clickMenuLabel('删除事件');
    await waitAnyModal('删除事件？');
    await clickAnyModalButton('删除事件？', '删除');
    await waitAnyModalGone('删除事件？');
    const gDeleted = await waitDb(ids.G, (t) => t.deletedAt !== null, 'G 软删除');
    await waitFor(
      `!document.querySelector(${JSON.stringify(selectorFor(ids.G))})`,
      8000,
      'G 删除后离开待办页',
    );
    const afterDelete = { B: await cardInfo(ids.B), C: await cardInfo(ids.C) };
    record(
      'delete-soft',
      '确认删除带待应用状态的 G：仅软删除（记录仍在，deletedAt 非空、状态仍待办），G 的待应用随卡片清除，B/C 待应用保留',
      gDeleted.id === ids.G &&
        gDeleted.deletedAt !== null &&
        gDeleted.status === 'todo' &&
        afterDelete.B?.pending === 'doing' &&
        afterDelete.C?.pending === 'doing',
      JSON.stringify({
        G: { deletedAt: gDeleted.deletedAt, status: gDeleted.status },
        B: afterDelete.B?.pending,
        C: afterDelete.C?.pending,
      }),
    );
    await screenshot('v24-06-todo-after-delete.png');

    // 4. 离开页面统一确认；确认数必须为 2（已删除 G 不能留下悬空待应用）。
    await clickNav('进行中');
    await waitAnyModal('有尚未应用的状态修改');
    const blocker1 = await evaluate(
      `(() => { const m = ${anyModalExpr('有尚未应用的状态修改')}; return { text: m?.textContent.replace(/\\s+/g, ' ').trim(), buttons: [...(m?.querySelectorAll('button') ?? [])].map((b) => b.textContent.replace(/\\s+/g, '')).filter(Boolean) }; })()`,
    );
    record(
      'leave-blocker-count',
      '离页弹出未应用确认，数量为 2（B/C），已删除 G 不残留',
      blocker1?.text.includes('有 2 项任务状态修改尚未应用') &&
        blocker1?.buttons.includes('继续留在本页') &&
        blocker1?.buttons.includes('应用修改并离开'),
      JSON.stringify(blocker1),
    );
    await screenshot('v24-07-leave-confirm.png');
    await clickAnyModalButton('有尚未应用的状态修改', '继续留在本页');
    await waitAnyModalGone('有尚未应用的状态修改');
    const stayed = {
      heading: await evaluate(`document.querySelector('h1')?.textContent.trim()`),
      B: await cardInfo(ids.B),
      C: await cardInfo(ids.C),
    };
    const dbStayed = (await readAllTasks()).filter((t) => [ids.B, ids.C].includes(t.id));
    record(
      'leave-stay',
      '选择继续留在本页：仍待办，B/C 仍待应用，数据库未改',
      stayed.heading === '待办任务' &&
        stayed.B?.pending === 'doing' &&
        stayed.C?.pending === 'doing' &&
        dbStayed.every((t) => t.status === 'todo'),
      JSON.stringify(stayed),
    );

    await clickNav('进行中');
    await waitAnyModal('有尚未应用的状态修改');
    await clickAnyModalButton('有尚未应用的状态修改', '应用修改并离开');
    await waitAnyModalGone('有尚未应用的状态修改');
    await waitHeading('进行中');
    await waitFor(
      `document.querySelector(${JSON.stringify(selectorFor(ids.B))}) && document.querySelector(${JSON.stringify(selectorFor(ids.C))})`,
      15000,
      '批量应用后 B/C 出现在进行中',
    );
    const dbB = (await readAllTasks()).find((t) => t.id === ids.B);
    const dbC = (await readAllTasks()).find((t) => t.id === ids.C);
    const bDoing = await cardInfo(ids.B);
    const cDoing = await cardInfo(ids.C);
    record(
      'leave-apply-batch',
      '选应用修改并离开：B/C 一起改为进行中（completedAt=null），页面已到进行中且卡片无待应用',
      dbB.status === 'doing' &&
        dbB.completedAt === null &&
        dbC.status === 'doing' &&
        dbC.completedAt === null &&
        bDoing?.pending === null &&
        cDoing?.pending === null,
      JSON.stringify({
        B: { status: dbB.status, completedAt: dbB.completedAt },
        C: { status: dbC.status, completedAt: dbC.completedAt },
        cards: { B: bDoing?.pending, C: cDoing?.pending },
      }),
    );
    await screenshot('v24-08-doing-after-batch.png');

    // 5. 进行中页面同样使用统一编辑菜单。
    await openCardMenu(ids.D);
    const doingMenu = await menuLabels();
    record(
      'doing-menu',
      '进行中页任务菜单统一为「编辑事件 / 删除事件」',
      JSON.stringify(doingMenu) === JSON.stringify(['编辑事件', '删除事件']),
      JSON.stringify(doingMenu),
    );
    await clickMenuLabel('编辑事件');
    await waitModal('编辑任务');
    await modalSetValue('编辑任务', '#title', titles.D2);
    await waitFor(
      `(${modalExpr('编辑任务')})?.querySelector('#title')?.value === ${JSON.stringify(titles.D2)}`,
      4000,
      '进行中任务标题回填',
    );
    await screenshot('v24-09-doing-edit-modal.png');
    await evaluate(
      `(() => { const modal = ${modalExpr('编辑任务')}; const btn=[...modal.querySelectorAll('button')].find(b=>b.textContent.replace(/\\s+/g,'')==='保存'); btn.click(); return true; })()`,
    );
    await waitModalGone('编辑任务');
    const dEdited = await waitDb(ids.D, (t) => t.title === titles.D2, '进行中任务编辑保存');
    record(
      'doing-edit-save',
      '进行中页编辑保存：同一 id 更新标题，仍为进行中，任务总数仍为 8',
      dEdited.id === ids.D && dEdited.status === 'doing' && (await readAllTasks()).length === 8,
      JSON.stringify({ title: dEdited.title, status: dEdited.status }),
    );

    // 6. 已完成页：实际完成日期独立显示；历史缺失不补今天；编辑可补录。
    await clickNav('已完成任务');
    await waitHeading('已完成任务');
    await waitFor(
      `document.querySelectorAll('.status-task-card').length === 3`,
      15000,
      '已完成页 3 条 A/E/F',
    );
    const aDone = await cardInfo(ids.A);
    const eDone = await cardInfo(ids.E);
    const fDone = await cardInfo(ids.F);
    const dbFBefore = (await readAllTasks()).find((t) => t.id === ids.F);
    record(
      'done-show-actual',
      '已完成页实际完成日期独立展示：A/E 显示「完成日期：…」，与计划日期轨道分开；A=昨天，E=昨天、计划=今天',
      aDone?.completion === `完成日期：${yesterday}` &&
        eDone?.completion === `完成日期：${yesterday}` &&
        aDone?.pending === null,
      JSON.stringify({
        A: { completion: aDone?.completion, rail: aDone?.rail },
        E: { completion: eDone?.completion, rail: eDone?.rail },
      }),
    );
    record(
      'done-missing-no-fill',
      '历史已完成但缺失完成日期的 F：显示「完成日期未记录」和独立缺失样式，数据库 completedAt 仍为 null，不自动补今天',
      fDone?.missing === true &&
        fDone?.completion === '完成日期未记录' &&
        dbFBefore.completedAt === null &&
        fDone?.pending === null,
      JSON.stringify({
        F: { completion: fDone?.completion, missing: fDone?.missing, rail: fDone?.rail },
        dbCompletedAt: dbFBefore.completedAt,
      }),
    );
    await screenshot('v24-10-done-historical-missing.png');

    await openCardMenu(ids.F);
    const doneMenu = await menuLabels();
    record(
      'done-menu',
      '已完成页任务菜单统一为「编辑事件 / 删除事件」',
      JSON.stringify(doneMenu) === JSON.stringify(['编辑事件', '删除事件']),
      JSON.stringify(doneMenu),
    );
    await clickMenuLabel('编辑事件');
    await waitModal('编辑任务');
    const fPrefill = await evaluate(
      `(() => { const m=${modalExpr('编辑任务')}; return { title: m?.querySelector('#title')?.value, completedAt: m?.querySelector('#completedAt')?.value ?? null, hasDate: !!m?.querySelector('#completedAt') }; })()`,
    );
    record(
      'done-edit-prefill',
      '已完成任务编辑弹窗预填标题，完成日期为空可补录',
      fPrefill?.title === titles.F &&
        fPrefill?.hasDate === true &&
        (fPrefill?.completedAt === '' || fPrefill?.completedAt === null),
      JSON.stringify(fPrefill),
    );
    await chooseModalDate('编辑任务', '#completedAt', chosenF);
    await screenshot('v24-11-done-edit-date.png');
    await evaluate(
      `(() => { const modal = ${modalExpr('编辑任务')}; const btn=[...modal.querySelectorAll('button')].find(b=>b.textContent.replace(/\\s+/g,'')==='保存'); btn.click(); return true; })()`,
    );
    await waitModalGone('编辑任务');
    await waitFor(
      `document.querySelector(${JSON.stringify(selectorFor(ids.F))})?.getAttribute('data-pending-status') === 'done' && document.querySelector(${JSON.stringify(selectorFor(ids.F))})?.getAttribute('data-pending-completed-date') === ${JSON.stringify(chosenF)}`,
      8000,
      'F 补录完成日期进入待应用',
    );
    const fStagedCard = await cardInfo(ids.F);
    const fStagedDb = (await readAllTasks()).find((t) => t.id === ids.F);
    record(
      'done-edit-stage',
      '已完成任务经编辑弹窗补录完成日期：与状态修改一样先进入待应用（已完成→已完成，日期 未记录→所选日期），数据库仍为 null；保存没有新增任务',
      fStagedCard?.pending === 'done' &&
        fStagedCard?.pendingDate === chosenF &&
        fStagedDb.completedAt === null &&
        fStagedDb.status === 'done' &&
        (await readAllTasks()).length === 8,
      JSON.stringify({
        card: {
          pending: fStagedCard?.pending,
          pendingDate: fStagedCard?.pendingDate,
          completion: fStagedCard?.completion,
        },
        db: { status: fStagedDb.status, completedAt: fStagedDb.completedAt },
      }),
    );
    await screenshot('v24-12-done-edit-pending.png');
    await evaluate(
      `document.querySelector(${JSON.stringify(selectorFor(ids.F))})?.querySelector('.status-task-card__apply')?.click(); true`,
    );
    const fAfter = await waitDb(
      ids.F,
      (t) => t.completedAt === chosenF,
      '历史任务补录完成日期立即应用',
    );
    await waitFor(
      `document.querySelector(${JSON.stringify(selectorFor(ids.F))})?.getAttribute('data-pending-status') === null`,
      8000,
      'F 待应用清空',
    );
    await waitFor(
      `document.querySelector(${JSON.stringify(selectorFor(ids.F))})?.querySelector('.status-task-card__completion')?.textContent.includes(${JSON.stringify(chosenF)})`,
      8000,
      'F 卡片显示补录日期',
    );
    const fAfterCard = await cardInfo(ids.F);
    record(
      'done-edit-save',
      '编辑历史任务补录完成日期后点立即应用：数据库 completedAt=过去日期，任务仍已完成、计划日期 null 不变、卡片更新且待应用清空、没有新任务',
      fAfter.completedAt === chosenF &&
        fAfter.planDate === null &&
        fAfter.status === 'done' &&
        fAfterCard?.missing === false &&
        fAfterCard?.completion === `完成日期：${chosenF}` &&
        (await readAllTasks()).length === 8,
      JSON.stringify({
        db: { completedAt: fAfter.completedAt, planDate: fAfter.planDate, status: fAfter.status },
        card: fAfterCard?.completion,
      }),
    );
    await screenshot('v24-13-done-after-edit.png');

    // 7. 已完成→待办：撤销保留日期；真正应用后清日期。之后重新完成会再次询问并默认今天。
    await stageStatus(ids.A, '待办');
    await waitFor(
      `document.querySelector(${JSON.stringify(selectorFor(ids.A))})?.getAttribute('data-pending-status') === 'todo'`,
      6000,
      'A 待应用改回待办',
    );
    const aPendingTodo = await cardInfo(ids.A);
    const aDbDuring = (await readAllTasks()).find((t) => t.id === ids.A);
    record(
      'done-reopen-stage',
      '已完成 A 改回待办仅暂存：卡片待应用「已完成→待办」，数据库仍已完成且保留原完成日期',
      aPendingTodo?.pending === 'todo' &&
        aPendingTodo?.completion === `完成日期：${yesterday}` &&
        aDbDuring.status === 'done' &&
        aDbDuring.completedAt === yesterday,
      JSON.stringify({
        card: { pending: aPendingTodo?.pending, completion: aPendingTodo?.completion },
        db: { status: aDbDuring.status, completedAt: aDbDuring.completedAt },
      }),
    );
    await evaluate(
      `document.querySelector(${JSON.stringify(selectorFor(ids.A))})?.querySelector('.status-task-card__undo')?.click(); true`,
    );
    await waitFor(
      `document.querySelector(${JSON.stringify(selectorFor(ids.A))})?.getAttribute('data-pending-status') === null`,
      6000,
      '撤销 A 改回待办',
    );
    const aAfterUndo = await cardInfo(ids.A);
    const aDbAfterUndo = (await readAllTasks()).find((t) => t.id === ids.A);
    record(
      'done-reopen-undo',
      '撤销已完成→待办后 A 仍已完成且原完成日期保留',
      aAfterUndo?.pending === null &&
        aAfterUndo?.completion === `完成日期：${yesterday}` &&
        aDbAfterUndo.status === 'done' &&
        aDbAfterUndo.completedAt === yesterday,
      JSON.stringify({
        card: aAfterUndo?.completion,
        db: { status: aDbAfterUndo.status, completedAt: aDbAfterUndo.completedAt },
      }),
    );
    await stageStatus(ids.A, '待办');
    await waitFor(
      `document.querySelector(${JSON.stringify(selectorFor(ids.A))})?.getAttribute('data-pending-status') === 'todo'`,
      6000,
      'A 再次待应用待办',
    );
    await evaluate(
      `document.querySelector(${JSON.stringify(selectorFor(ids.A))})?.querySelector('.status-task-card__apply')?.click(); true`,
    );
    const aTodo = await waitDb(
      ids.A,
      (t) => t.status === 'todo' && t.completedAt === null,
      'A 立即应用改回待办并清完成日期',
    );
    await waitFor(
      `!document.querySelector(${JSON.stringify(selectorFor(ids.A))})`,
      8000,
      'A 离开已完成页',
    );
    record(
      'reopen-apply-clears-date',
      '已完成→待办点立即应用：状态写入待办，完成日期同时清空为 null，卡片离开已完成页',
      aTodo.status === 'todo' && aTodo.completedAt === null,
      JSON.stringify({ status: aTodo.status, completedAt: aTodo.completedAt }),
    );

    await clickNav('待办任务');
    await waitHeading('待办任务');
    await waitFor(
      `!!document.querySelector(${JSON.stringify(selectorFor(ids.A))})`,
      12000,
      'A 回到待办',
    );
    await stageStatus(ids.A, '已完成');
    await waitModal('确认任务完成');
    const rePrompt = await evaluate(
      `${modalExpr('确认任务完成')}?.querySelector('#completion-date-input')?.value ?? null`,
    );
    record(
      'done-reprompt-default',
      '清空日期后再次把 A 标为已完成：再次弹出完成日期确认，默认今天（不是旧完成日期）',
      rePrompt === today && rePrompt !== yesterday,
      JSON.stringify({ rePrompt, today, yesterday }),
    );
    await chooseModalDate('确认任务完成', '#completion-date-input', chosenA2);
    await clickModalButton('确认任务完成', '确认');
    await waitModalGone('确认任务完成');
    await waitFor(
      `document.querySelector(${JSON.stringify(selectorFor(ids.A))})?.getAttribute('data-pending-status') === 'done' && document.querySelector(${JSON.stringify(selectorFor(ids.A))})?.getAttribute('data-pending-completed-date') === ${JSON.stringify(chosenA2)}`,
      8000,
      'A 新完成日期待应用',
    );
    const aRepromptCard = await cardInfo(ids.A);
    const aDbReprompt = (await readAllTasks()).find((t) => t.id === ids.A);
    record(
      'done-reprompt-stage',
      '选择新的过去日期：A 待应用已完成并带新完成日期，数据库仍待办且 completedAt=null',
      aRepromptCard?.pending === 'done' &&
        aRepromptCard?.pendingDate === chosenA2 &&
        aDbReprompt.status === 'todo' &&
        aDbReprompt.completedAt === null,
      JSON.stringify({
        card: { pending: aRepromptCard?.pending, pendingDate: aRepromptCard?.pendingDate },
        db: { status: aDbReprompt.status, completedAt: aDbReprompt.completedAt },
      }),
    );
    await evaluate(
      `document.querySelector(${JSON.stringify(selectorFor(ids.A))})?.querySelector('.status-task-card__apply')?.click(); true`,
    );
    const aFinal = await waitDb(
      ids.A,
      (t) => t.status === 'done' && t.completedAt === chosenA2,
      'A 重新完成立即应用',
    );
    await waitFor(
      `!document.querySelector(${JSON.stringify(selectorFor(ids.A))})`,
      8000,
      'A 重新完成离开待办页',
    );
    record(
      'recomplete-apply',
      '再次完成 A 点立即应用：状态已完成且 completedAt=新的过去日期，旧日期未被沿用',
      aFinal.status === 'done' &&
        aFinal.completedAt === chosenA2 &&
        aFinal.completedAt !== yesterday,
      JSON.stringify({ status: aFinal.status, completedAt: aFinal.completedAt }),
    );

    await clickNav('每日日程');
    await waitHeading('每日日程');
    await waitFor(
      `!!document.querySelector('.task-row[data-task-id="${ids.H}"]')`,
      12000,
      'H 编辑后在每日日程仍显示',
    );
    const finalSchema = await readSchema();
    record(
      'schema-final',
      '全流程结束后 database version/store 数保持不变',
      finalSchema?.version === 20 && finalSchema?.stores?.length === 11,
      JSON.stringify(finalSchema),
    );
    const externalRequests = client.requests.filter(
      (u) => !u.startsWith('file:') && u !== 'about:blank',
    );
    const consoleErrors = client.consoleLines.filter((line) => line.type === 'error');
    record(
      'offline-clean',
      '全程仅为 file:// 离线资源：无外部网络请求、无 console.error、无未捕获异常',
      externalRequests.length === 0 && consoleErrors.length === 0 && client.exceptions.length === 0,
      JSON.stringify({
        externalRequests,
        consoleErrors: consoleErrors.slice(0, 4),
        exceptions: client.exceptions.slice(0, 4),
      }),
    );
    payload.evidence = { stamp, today, yesterday, chosenA2, chosenF, ids, titles };
    payload.finalTasks = (await readAllTasks()).map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      planDate: t.planDate,
      completedAt: t.completedAt,
      deletedAt: t.deletedAt,
    }));
  } catch (error) {
    fatal = error?.stack || String(error);
    console.error('FATAL:', fatal);
    try {
      if (SHOTS) {
        const shot = await client.send('Page.captureScreenshot', {
          format: 'png',
          captureBeyondViewport: false,
        });
        fs.writeFileSync(path.join(SHOTS, 'v24-FAILURE.png'), Buffer.from(shot.data, 'base64'));
      }
    } catch (shotError) {
      console.error('FAILURE-SHOT-ERROR:', shotError?.message || String(shotError));
    }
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
  process.exit(fatal || results.some((r) => r.status === 'FAIL') ? 1 : 0);
}

run().catch((error) => {
  console.error(error?.stack || String(error));
  process.exit(1);
});
