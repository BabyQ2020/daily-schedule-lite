/**
 * V2.6 验收：待办到达计划日期后自动转为进行中（真实 Chrome / file://）。
 *
 * 用法：
 *   node scripts/verify-v25.mjs --app=<Work_Lite_Offline/index.html> --profile=<dir>
 *     --out=<json> --shots=<dir> --port=9655
 *
 * 只使用专用全新临时 profile 写入脚本自己的测试夹具，不接触既有用户数据。
 * 通过 CDP 的时区模拟让真实浏览器经历一次本地自然日前进，不改系统时间。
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
const OUT = args.out || '.verify/v26-main.json';
const SHOTS = args.shots ? path.resolve(args.shots) : '';
const PORT = Number(args.port || 9653);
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
      await sleep(400);
      const shot = await client.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: false,
      });
      fs.writeFileSync(path.join(SHOTS, name), Buffer.from(shot.data, 'base64'));
    };
    const readStore = async (name) => {
      const rows = await evaluate(`new Promise((resolve) => {
        const req = indexedDB.open('daily-schedule-lite');
        req.onerror = () => resolve({ error: String(req.error) });
        req.onsuccess = () => {
          const db = req.result;
          try {
            const r = db.transaction(${JSON.stringify(name)}, 'readonly').objectStore(${JSON.stringify(name)}).getAll();
            r.onsuccess = () => { const rows = r.result; db.close(); resolve(rows); };
            r.onerror = () => { db.close(); resolve({ error: String(r.error) }); };
          } catch (e) { db.close(); resolve({ error: String(e) }); }
        }
      })`);
      if (!Array.isArray(rows)) throw new Error('读取 ' + name + ' 失败：' + JSON.stringify(rows));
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
    const waitRow = async (store, id, predicate, label, timeout = 15000) => {
      const end = Date.now() + timeout;
      let last = null;
      while (Date.now() < end) {
        try {
          const rows = await readStore(store);
          last = rows.find((row) => row.id === id) ?? null;
          if (last && predicate(last)) return last;
        } catch {
          /* navigation in progress */
        }
        await sleep(160);
      }
      throw new Error('等待数据库超时：' + label + ' :: ' + JSON.stringify(last)?.slice(0, 800));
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
    const closeOpenMenus = async () => {
      for (let i = 0; i < 2; i += 1) {
        await client.send('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: 'Escape',
          code: 'Escape',
          windowsVirtualKeyCode: 27,
          nativeVirtualKeyCode: 27,
        });
        await client.send('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: 'Escape',
          code: 'Escape',
          windowsVirtualKeyCode: 27,
          nativeVirtualKeyCode: 27,
        });
        await sleep(150);
      }
      await waitMenusClosed();
    };
    const openCardMenu = async (id) => {
      await waitMenusClosed();
      const ok = await evaluate(`(() => {
        const c = document.querySelector(${JSON.stringify(selectorFor(id))});
        const b = c && c.querySelector('button[aria-label="更多操作"]');
        if (!b) return false; b.click(); return true;
      })()`);
      if (!ok) throw new Error('找不到更多操作按钮：' + id);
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
      if (!clicked) throw new Error('找不到菜单项：' + label);
      await waitMenusClosed();
    };
    const chooseLongStatus = async (id, label) => {
      await waitMenusClosed();
      const opened = await evaluate(`(() => {
        const c = document.querySelector('article.lifecycle-card[data-project-id="${id}"]');
        const b = c && c.querySelector('button[aria-label="项目状态"]');
        if (!b) return false; b.click(); return true;
      })()`);
      if (!opened) throw new Error('找不到项目状态按钮：' + id);
      await waitFor(
        `[...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].some((i) => i.getClientRects().length > 0 && i.textContent.replace(/\\s+/g, '').trim().startsWith(${JSON.stringify(label)}))`,
        6000,
        '项目状态菜单：' + label,
      );
      const clicked = await evaluate(`(() => {
        const item = [...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].find((i) => i.getClientRects().length > 0 && i.textContent.replace(/\\s+/g, '').trim().startsWith(${JSON.stringify(label)}));
        if (!item) return false; item.click(); return true;
      })()`);
      if (!clicked) throw new Error('点击项目状态菜单失败：' + label);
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
      const clicked = await evaluate(`(() => {
        const cell = [...document.querySelectorAll('.ant-picker-dropdown .ant-picker-cell[title="${iso}"] .ant-picker-cell-inner')].find((c) => c.getClientRects().length > 0);
        if (!cell) return false; cell.click(); return true;
      })()`);
      if (!clicked) throw new Error('无法点击日期格：' + iso);
      await waitFor(`(${inputExpr})?.value === ${JSON.stringify(iso)}`, 6000, '日期回填 ' + iso);
    };
    const localDateOf = (iso) =>
      evaluate(
        `(() => { const d = new Date(${JSON.stringify(iso)}); const p = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); })()`,
      );
    const localClockOf = (iso) =>
      evaluate(
        `(() => { const d = new Date(${JSON.stringify(iso)}); const p = (n) => String(n).padStart(2, '0'); return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()); })()`,
      );
    const stamp = Date.now().toString(36).slice(-6);
    const info = await evaluate(
      `(() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return { today: d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()), tz: Intl.DateTimeFormat().resolvedOptions().timeZone, nowMs: d.getTime() }; })()`,
    );
    const today = info.today;
    const yesterday = shiftIso(today, -1);
    const tomorrow = shiftIso(today, 1);
    const dayAfter = shiftIso(today, 2);
    const createdA = shiftIso(today, -6);
    const endedB = shiftIso(today, -3);
    const chosenB = shiftIso(today, -2);
    const createdChanged = shiftIso(today, -4);
    const chosenF = shiftIso(today, -5);
    const base = info.nowMs;
    const atLocal = (date, hms = '09:30:45') => new Date(`${date}T${hms}+08:00`).toISOString();
    const ids = {
      T1: `v26-${stamp}-t1`,
      T2: `v26-${stamp}-t2`,
      T3: `v26-${stamp}-t3`,
      T4: `v26-${stamp}-t4`,
      T5: `v26-${stamp}-t5`,
      T6: `v26-${stamp}-t6`,
      T7: `v26-${stamp}-t7`,
      T8: `v26-${stamp}-t8`,
      T9: `v26-${stamp}-t9`,
    };
    const tTitles = {
      T1: `V26-T1进行中-${stamp}`,
      T2: `V26-T2进行中-${stamp}`,
      T3: `V26-T3已完成有日期-${stamp}`,
      T4: `V26-T4历史完成缺日期-${stamp}`,
      T5: `V26-T5移动计划-${stamp}`,
      T6: `V26-T6取消编辑-${stamp}`,
      T7: `V26-T7删除任务-${stamp}`,
      T8: `V26-T8关联项目-${stamp}`,
      T9: `V26-T9状态回归-${stamp}`,
    };
    const pids = {
      P1: `v26-${stamp}-p1`,
      P2: `v26-${stamp}-p2`,
      P3: `v26-${stamp}-p3`,
      P4: `v26-${stamp}-p4`,
      P5: `v26-${stamp}-p5`,
    };
    const pTitles = {
      P1: `V26-A启用项目-${stamp}`,
      P2: `V26-B预研项目-${stamp}`,
      P3: `V26-C结束项目-${stamp}`,
      P4: `V26-D旧数据项目-${stamp}`,
      P5: `V26-G待删除项目-${stamp}`,
    };
    let seq = 0;
    const task = (key, status, planDate, extra = {}) => {
      seq += 1;
      const createdAt = new Date(base - 600000 + seq * 1000).toISOString();
      return {
        id: ids[key],
        title: tTitles[key],
        description: `${key} 的原始说明`,
        projectId: null,
        longTaskId: null,
        status,
        priority: 'medium',
        planDate,
        dueDate: null,
        completedAt: null,
        parentId: null,
        tags: [],
        note: `${key} 的原始备注`,
        archivedAt: null,
        deletedAt: null,
        createdAt,
        updatedAt: createdAt,
        ...extra,
      };
    };
    const tasks = [
      task('T1', 'doing', today),
      task('T2', 'doing', today),
      task('T3', 'done', today, { completedAt: yesterday }),
      task('T4', 'done', null, { completedAt: null }),
      task('T5', 'todo', tomorrow),
      task('T6', 'todo', tomorrow),
      task('T7', 'todo', tomorrow),
      task('T8', 'todo', null, { longTaskId: pids.P5 }),
      task('T9', 'todo', tomorrow),
    ];
    const createdTs = atLocal(createdA);
    const baseLong = (id, title, lifecycle, createdAt, updatedAt, extra = {}) => ({
      id,
      title,
      description: `${title} 的原始描述`,
      note: `${title} 的原始备注`,
      priority: 'medium',
      startDate: createdA,
      endDate: null,
      endCondition: { type: 'never' },
      tags: [],
      events: [],
      deletedAt: null,
      archivedAt: null,
      createdAt,
      updatedAt,
      lifecycle,
      endedAt: null,
      ...extra,
    });
    const longTasks = [
      baseLong(pids.P1, pTitles.P1, 'active', createdTs, new Date(base - 500000).toISOString(), {
        priority: 'low',
      }),
      baseLong(
        pids.P2,
        pTitles.P2,
        'research',
        atLocal(shiftIso(today, -2)),
        new Date(base - 520000).toISOString(),
      ),
      baseLong(
        pids.P3,
        pTitles.P3,
        'ended',
        atLocal(shiftIso(today, -7)),
        new Date(base - 540000).toISOString(),
        { endedAt: endedB },
      ),
      {
        id: pids.P4,
        title: pTitles.P4,
        description: '旧模型描述',
        note: '旧模型备注',
        priority: 'medium',
        startDate: '2026-01-02',
        endDate: null,
        endCondition: { type: 'never' },
        tags: [],
        events: [
          {
            id: `legacy-paused-${stamp}`,
            type: 'paused',
            date: '2026-01-02',
            note: null,
            createdAt: '2026-01-02T00:00:00.000Z',
          },
        ],
        deletedAt: null,
        archivedAt: null,
        createdAt: atLocal(shiftIso(today, -12)),
        updatedAt: new Date(base - 560000).toISOString(),
        // 故意不写 lifecycle/endedAt，模拟 V2.5 旧记录
      },
      baseLong(
        pids.P5,
        pTitles.P5,
        'research',
        new Date(base - 700000).toISOString(),
        new Date(base - 510000).toISOString(),
      ),
    ];
    const ruleId = `legacy-rule-${stamp}`;
    const rule = {
      id: ruleId,
      taskId: pids.P4,
      versionNo: 1,
      effectiveFrom: '2026-01-02',
      spec: { kind: 'daily' },
      changeNote: null,
      createdAt: '2026-01-02T00:00:00.000Z',
    };

    // 1. 新导航（初始空库，不依赖夹具）
    await waitFor(
      `location.protocol === 'file:' && document.querySelector('h1')?.textContent.trim() === '每日日程'`,
      30000,
      '首次加载每日日程',
    );
    const nav = await evaluate(
      `[...document.querySelectorAll('.app-nav a')].map((a) => ({ label: a.querySelector('.app-nav__label')?.textContent.trim(), href: a.getAttribute('href') }))`,
    );
    record(
      'nav-labels',
      '左侧主导航为 日程 / 待办 / 进行中 / 已完成 / 项目，五条入口指向独立路由',
      JSON.stringify(nav.map((x) => x.label)) ===
        JSON.stringify(['日程', '待办', '进行中', '已完成', '项目']) &&
        JSON.stringify(nav.map((x) => x.href)) ===
          JSON.stringify(['#/daily', '#/todo', '#/in-progress', '#/completed', '#/long-term']),
      JSON.stringify(nav),
    );
    const headings = [];
    for (const [label, heading] of [
      ['待办', '待办任务'],
      ['进行中', '进行中'],
      ['已完成', '已完成任务'],
      ['项目', '项目'],
      ['日程', '每日日程'],
    ]) {
      await clickNav(label);
      await waitHeading(heading);
      headings.push(`${label}→${heading}`);
      if (label === '项目') {
        await waitFor(
          `!document.querySelector('.lifecycle-panel.is-loading') && !!document.querySelector('.lifecycle-panel .ant-empty')`,
          15000,
          '项目空态加载完成',
        );
        const empty = await evaluate(
          `({projectEmpty: !!document.querySelector('.lifecycle-panel .ant-empty'), oldPanel: !!document.querySelector('.long-panel'), oldDrawer: !!document.querySelector('.long-drawer')})`,
        );
        record(
          'project-empty-shell',
          '项目独立页：唯一一级标题 + 生命周期空态；旧重复长期任务面板/抽屉不再出现',
          empty.projectEmpty === true && empty.oldPanel === false && empty.oldDrawer === false,
          JSON.stringify(empty),
        );
      }
    }
    record(
      'nav-headings',
      '逐一点击五个主导航均到达对应页面',
      headings.length === 5,
      JSON.stringify(headings),
    );
    await screenshot('v26-00-daily-initial.png');

    // 2. 写入隔离夹具
    const seeded = await evaluate(`new Promise((resolve) => {
      const req = indexedDB.open('daily-schedule-lite');
      req.onerror = () => resolve({ ok: false, error: String(req.error) });
      req.onsuccess = () => {
        const db = req.result;
        try {
          const tx = db.transaction(['tasks', 'longTasks', 'longTaskRuleVersions'], 'readwrite');
          for (const t of ${JSON.stringify(tasks)}) tx.objectStore('tasks').put(t);
          for (const p of ${JSON.stringify(longTasks)}) tx.objectStore('longTasks').put(p);
          tx.objectStore('longTaskRuleVersions').put(${JSON.stringify(rule)});
          tx.oncomplete = () => { const version = db.version; db.close(); resolve({ ok: true, version }); };
          tx.onerror = () => { const error = String(tx.error); db.close(); resolve({ ok: false, error }); };
        } catch (e) { db.close(); resolve({ ok: false, error: String(e) }); }
      };
    })`);
    record(
      'fixture',
      '全新临时 profile 写入隔离夹具：9 条普通任务 + 5 项目（含旧模型 paused 记录）+ 1 条旧规则',
      seeded?.ok === true,
      JSON.stringify(seeded),
    );
    await client.send('Page.reload', { ignoreCache: true });
    await waitFor(
      `document.querySelector('h1')?.textContent.trim() === '每日日程' && !!document.querySelector('.task-row[data-task-id="${ids.T1}"]')`,
      25000,
      '刷新后的夹具页面',
    );
    const schema = await readSchema();
    record(
      'schema',
      '仍为 IndexedDB version 20 / 11 张表；V2.6 lifecycle/endedAt 为可选普通字段，无数据库版本升级',
      schema?.version === 20 &&
        schema?.stores?.length === 11 &&
        schema.stores.includes('longTaskRuleVersions'),
      JSON.stringify(schema),
    );

    // 3. 项目页：创建、统计、筛选
    await clickNav('项目');
    await waitHeading('项目');
    await waitFor(
      `document.querySelectorAll('article.lifecycle-card').length === 5`,
      15000,
      '项目夹具 5 条',
    );
    const filterTexts = () =>
      evaluate(
        `[...document.querySelectorAll('.lifecycle-filter .ant-segmented-item-label')].map((x) => x.textContent.replace(/\\s+/g, ' ').trim())`,
      );
    const listIds = () =>
      evaluate(
        `[...document.querySelectorAll('article.lifecycle-card')].map((x) => x.getAttribute('data-project-id'))`,
      );
    record(
      'project-counts',
      '三态统计正确（旧 paused 记录映射为预研）；默认顺序为启用→预研→结束',
      JSON.stringify(await filterTexts()) ===
        JSON.stringify(['全部 5', '预研 3', '启用 1', '结束 1']) &&
        JSON.stringify(await listIds()) ===
          JSON.stringify([pids.P1, pids.P5, pids.P2, pids.P4, pids.P3]),
      JSON.stringify({ filters: await filterTexts(), order: await listIds() }),
    );
    const setFilter = async (label) => {
      await evaluate(
        `(() => { const l = [...document.querySelectorAll('.lifecycle-filter .ant-segmented-item-label')].find((x) => x.textContent.replace(/\\s+/g, ' ').trim().startsWith(${JSON.stringify(label)})); if (!l) return false; l.closest('label')?.click(); return true; })()`,
      );
      await sleep(220);
    };
    await setFilter('结束');
    const endedList = await listIds();
    await setFilter('预研');
    const researchList = await listIds();
    await setFilter('启用');
    const activeList = await listIds();
    await setFilter('全部');
    const allList = await listIds();
    record(
      'project-filters',
      '点击结束/预研/启用/全部均即时过滤卡片且保留正确计数',
      JSON.stringify(endedList) === JSON.stringify([pids.P3]) &&
        researchList.length === 3 &&
        researchList.includes(pids.P2) &&
        researchList.includes(pids.P4) &&
        researchList.includes(pids.P5) &&
        JSON.stringify(activeList) === JSON.stringify([pids.P1]) &&
        allList.length === 5,
      JSON.stringify({ endedList, researchList, activeList, allList }),
    );
    const oldUi = await evaluate(
      `({ rule: !!document.querySelector('.long-card__rule'), chip: !!document.querySelector('.long-card__chip'), newLongButton: [...document.querySelectorAll('button')].some((b) => b.textContent.includes('新建长期任务')), headings: [...document.querySelectorAll('h1')].map((x) => x.textContent.trim()) })`,
    );
    record(
      'old-rules-hidden',
      '项目页只展示生命周期卡片：无规则行、未来重复小标签、旧的「新建长期任务」按钮，唯一 h1=项目',
      oldUi.rule === false &&
        oldUi.chip === false &&
        oldUi.newLongButton === false &&
        JSON.stringify(oldUi.headings) === JSON.stringify(['项目']),
      JSON.stringify(oldUi),
    );
    const beforeRuleCount = (await readStore('longTaskRuleVersions')).length;
    const beforeTaskCount = (await readStore('tasks')).length;
    const beforePCount = (await readStore('longTasks')).length;
    await evaluate(
      `[...document.querySelectorAll('.lifecycle-toolbar button')].find((b) => b.textContent.replace(/\\s+/g, '') === '新建项目')?.click()`,
    );
    await waitModal('新建项目');
    const newTitle = `V26-E新建预研项目-${stamp}`;
    const formShape = await evaluate(
      `(() => { const m = ${modalExpr('新建项目')}; return { descRows: m.querySelector('#lifecycle-form-description')?.rows, titleLabel: m.querySelector('label[for="lifecycle-form-title"]')?.textContent, statusText: m.querySelector('#lifecycle-form-status')?.closest('.ant-select')?.textContent.replace(/\\s+/g, ' ').trim(), created: m.querySelector('#lifecycle-form-created')?.value }; })()`,
    );
    await modalSetValue('新建项目', '#lifecycle-form-title', newTitle);
    await modalSetValue('新建项目', '#lifecycle-form-description', '第一行目标\n第二行范围');
    await modalSetValue('新建项目', '#lifecycle-form-note', '新建预研备注');
    await screenshot('v26-01-new-project-modal.png');
    await clickAnyModalButton('新建项目', '保存');
    await waitModalGone('新建项目');
    let longRows = await readStore('longTasks');
    const newP = longRows.find((x) => x.title === newTitle);
    record(
      'project-create',
      '新建项目默认预研：只保存项目字段；描述 rows=4、状态默认预研、备注/创建日期保存，无规则及重复任务',
      !!newP &&
        newP.lifecycle === 'research' &&
        newP.endedAt === null &&
        newP.description === '第一行目标\n第二行范围' &&
        newP.note === '新建预研备注' &&
        formShape?.descRows === 4 &&
        (await localDateOf(newP.createdAt)) === today &&
        (await localDateOf(newP.startDate ?? newP.createdAt)) === today &&
        longRows.length === beforePCount + 1 &&
        (await readStore('longTaskRuleVersions')).length === beforeRuleCount &&
        (await readStore('tasks')).length === beforeTaskCount,
      JSON.stringify({
        newP: newP && {
          id: newP.id,
          lifecycle: newP.lifecycle,
          endedAt: newP.endedAt,
          desc: newP.description,
          startDate: newP.startDate,
          createdAt: newP.createdAt,
        },
        formShape,
        counts: { beforePCount, beforeRuleCount, beforeTaskCount },
      }),
    );
    record(
      'project-create-filter',
      '新建后预研计数+1、卡片出现并处于预研；数据库没有创建任何规则版本或重复任务',
      JSON.stringify(await filterTexts()) ===
        JSON.stringify(['全部 6', '预研 4', '启用 1', '结束 1']) &&
        (await evaluate(
          `!!document.querySelector('article.lifecycle-card[aria-label=${JSON.stringify('项目 ' + newTitle)}][data-lifecycle="research"]')`,
        )),
      JSON.stringify(await filterTexts()),
    );
    await screenshot('v26-02-projects-initial.png');

    // 4. 项目状态：轻量切换、结束日期、取消、重新启用
    await chooseLongStatus(pids.P2, '启用');
    const p2Active = await waitRow(
      'longTasks',
      pids.P2,
      (r) => r.lifecycle === 'active' && r.endedAt === null,
      'B 启用',
    );
    record(
      'project-status-active',
      '预研→启用轻点状态菜单即保存：lifecycle=active、endedAt=null，卡片状态即时更新',
      p2Active.lifecycle === 'active' &&
        p2Active.endedAt === null &&
        (await evaluate(
          `document.querySelector('article[data-project-id="${pids.P2}"]')?.getAttribute('data-lifecycle') === 'active'`,
        )),
      JSON.stringify({ lifecycle: p2Active.lifecycle, endedAt: p2Active.endedAt }),
    );
    const p2BeforeEnd = JSON.stringify(
      (await readStore('longTasks')).find((x) => x.id === pids.P2),
    );
    await chooseLongStatus(pids.P2, '结束');
    await waitModal('确认结束项目');
    const endDefault = await evaluate(
      `(${modalExpr('确认结束项目')})?.querySelector('#lifecycle-date-input')?.value`,
    );
    record(
      'end-modal-default',
      '点击「结束」弹出确认结束项目，完成日期输入默认今天，提示可选过去日期、不能选未来',
      endDefault === today &&
        (await evaluate(
          `(${modalExpr('确认结束项目')})?.textContent.includes('可选过去日期，不能选择未来日期')`,
        )),
      JSON.stringify({ endDefault }),
    );
    await screenshot('v26-03-end-project-modal.png');
    await clickAnyModalButton('确认结束项目', '取消');
    await waitModalGone('确认结束项目');
    const p2AfterCancel = JSON.stringify(
      (await readStore('longTasks')).find((x) => x.id === pids.P2),
    );
    record(
      'end-modal-cancel',
      '取消结束确认不改任何数据，状态仍为启用',
      p2AfterCancel === p2BeforeEnd,
      JSON.stringify({ before: JSON.parse(p2BeforeEnd).lifecycle }),
    );
    await chooseLongStatus(pids.P2, '结束');
    await waitModal('确认结束项目');
    await chooseModalDate('确认结束项目', '#lifecycle-date-input', yesterday);
    await clickAnyModalButton('确认结束项目', '确认');
    await waitModalGone('确认结束项目');
    const p2Ended = await waitRow(
      'longTasks',
      pids.P2,
      (r) => r.lifecycle === 'ended' && r.endedAt === yesterday,
      'B 结束于昨天',
    );
    record(
      'project-end-date',
      '选择过去日期并确认：B 改为结束且 endedAt=所选过去日期；卡片显示已结束和结束日期入口',
      p2Ended.endedAt === yesterday &&
        p2Ended.lifecycle === 'ended' &&
        (await evaluate(
          `(() => { const c = document.querySelector('article[data-project-id="${pids.P2}"]'); return c?.getAttribute('data-lifecycle') === 'ended' && c?.textContent.includes(${JSON.stringify(yesterday)}) && !!c?.querySelector('button[aria-label="修改结束日期"]'); })()`,
        )),
      JSON.stringify({ lifecycle: p2Ended.lifecycle, endedAt: p2Ended.endedAt }),
    );
    await evaluate(
      `document.querySelector('article[data-project-id="${pids.P2}"] button[aria-label="修改结束日期"]')?.click()`,
    );
    await waitModal('修改结束日期');
    const editEndValue = await evaluate(
      `(${modalExpr('修改结束日期')})?.querySelector('#lifecycle-date-input')?.value`,
    );
    await chooseModalDate('修改结束日期', '#lifecycle-date-input', chosenB);
    await clickAnyModalButton('修改结束日期', '确认');
    await waitModalGone('修改结束日期');
    const p2DateChanged = await waitRow(
      'longTasks',
      pids.P2,
      (r) => r.lifecycle === 'ended' && r.endedAt === chosenB,
      'B 结束日期已修改',
    );
    record(
      'project-edit-ended-date',
      '已结束项目可通过「修改结束日期」轻量选择新日期：仅 endedAt 变化，lifecycle 仍 ended，createdAt/描述/备注保留',
      editEndValue === yesterday &&
        p2DateChanged.endedAt === chosenB &&
        JSON.stringify(p2DateChanged.events) === JSON.stringify(JSON.parse(p2BeforeEnd).events) &&
        p2DateChanged.title === pTitles.P2,
      JSON.stringify({
        editEndValue,
        endedAt: p2DateChanged.endedAt,
        lifecycle: p2DateChanged.lifecycle,
      }),
    );
    await chooseLongStatus(pids.P2, '启用');
    const p2Reopened = await waitRow(
      'longTasks',
      pids.P2,
      (r) => r.lifecycle === 'active' && r.endedAt === null,
      'B 重新启用',
    );
    record(
      'project-reopen-clears-end',
      '已结束→重新启用：lifecycle=active，endedAt 自动清空为 null；卡片不再显示修改结束日期入口',
      p2Reopened.endedAt === null &&
        p2Reopened.lifecycle === 'active' &&
        (await evaluate(
          `(() => { const c = document.querySelector('article[data-project-id="${pids.P2}"]'); return c?.getAttribute('data-lifecycle') === 'active' && !c?.querySelector('button[aria-label="修改结束日期"]') && c?.textContent.includes('未结束'); })()`,
        )),
      JSON.stringify({ lifecycle: p2Reopened.lifecycle, endedAt: p2Reopened.endedAt }),
    );

    // 5. 旧记录：映射预研、只读不批量迁移、仍可编辑
    const legacyCard = await evaluate(
      `(() => { const c = document.querySelector('article[data-project-id="${pids.P4}"]'); return c ? { lifecycle: c.getAttribute('data-lifecycle'), legacy: c.getAttribute('data-legacy-lifecycle'), text: c.textContent.replace(/\\s+/g, ' ').trim() } : null; })()`,
    );
    const legacyBefore = JSON.parse(
      JSON.stringify((await readStore('longTasks')).find((x) => x.id === pids.P4)),
    );
    record(
      'legacy-readonly-map',
      '旧记录（没有 lifecycle、最后历史事件 paused）仅展示映射为预研并带旧数据标记；原记录未被批量写入 lifecycle，旧规则/字段原样保留',
      !!legacyCard &&
        legacyCard.lifecycle === 'research' &&
        legacyCard.legacy === 'true' &&
        legacyBefore.lifecycle === undefined &&
        legacyCard.text.includes('预研') &&
        !legacyCard.text.includes('每日') &&
        (await readStore('longTaskRuleVersions')).some((r) => r.id === ruleId),
      JSON.stringify({
        card: legacyCard && { lifecycle: legacyCard.lifecycle, legacy: legacyCard.legacy },
        dbLifecycle: legacyBefore.lifecycle,
        ruleExists: true,
      }),
    );
    await chooseLongStatus(pids.P4, '启用');
    const legacyEdited = await waitRow(
      'longTasks',
      pids.P4,
      (r) => r.lifecycle === 'active',
      '旧记录可编辑',
    );
    record(
      'legacy-editable',
      '旧记录可通过新生命周期操作编辑为启用；事件历史、旧 startDate、description、createdAt 与旧规则表保持原样',
      JSON.stringify(legacyEdited.events) === JSON.stringify(legacyBefore.events) &&
        legacyEdited.startDate === legacyBefore.startDate &&
        legacyEdited.description === legacyBefore.description &&
        legacyEdited.createdAt === legacyBefore.createdAt &&
        legacyEdited.endedAt === null &&
        (await readStore('longTaskRuleVersions')).some((r) => r.id === ruleId),
      JSON.stringify({
        lifecycle: legacyEdited.lifecycle,
        events: legacyEdited.events.length,
        startDate: legacyEdited.startDate,
      }),
    );

    // 6. 项目完整编辑弹窗：回显、保存全部字段、保留创建日期
    const p1Before = (await readStore('longTasks')).find((x) => x.id === pids.P1);
    await waitMenusClosed();
    await evaluate(
      `document.querySelector('article[data-project-id="${pids.P1}"] button[aria-label="更多操作"]')?.click()`,
    );
    await waitFor(
      `[...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].some((i) => i.getClientRects().length > 0)`,
      6000,
      'P1 更多操作打开',
    );
    const pMenu = await menuLabels();
    await screenshot('v26-04-project-menu.png');
    record(
      'project-menu',
      '项目卡片更多操作菜单只有「编辑事件 / 删除事件」，无上移/下移/旧规则操作',
      JSON.stringify(pMenu) === JSON.stringify(['编辑事件', '删除事件']),
      JSON.stringify(pMenu),
    );
    await clickMenuLabel('编辑事件');
    await waitModal('编辑项目');
    const pForm = await evaluate(
      `(() => { const m = ${modalExpr('编辑项目')}; const r = m.getBoundingClientRect(); return { title: m.querySelector('#lifecycle-form-title')?.value, description: m.querySelector('#lifecycle-form-description')?.value, note: m.querySelector('#lifecycle-form-note')?.value, created: m.querySelector('#lifecycle-form-created')?.value, status: m.querySelector('#lifecycle-form-status')?.closest('.ant-select')?.textContent.replace(/\\s+/g, ' ').trim(), priority: m.querySelector('#lifecycle-form-priority')?.closest('.ant-select')?.textContent.replace(/\\s+/g, ' ').trim(), centerDelta: Math.round(Math.abs(r.left + r.width / 2 - innerWidth / 2)), isModal: m.classList.contains('ant-modal') }; })()`,
    );
    await screenshot('v26-05-project-edit-modal.png');
    record(
      'project-edit-prefill',
      '编辑事件弹出居中完整 Modal「编辑项目」，回显标题/描述/备注/状态/优先级/创建日期',
      pForm.title === pTitles.P1 &&
        pForm.description === `${pTitles.P1} 的原始描述` &&
        pForm.note === `${pTitles.P1} 的原始备注` &&
        pForm.created === createdA &&
        pForm.status.includes('启用') &&
        pForm.priority.includes('L3') &&
        pForm.centerDelta < 3 &&
        pForm.isModal === true,
      JSON.stringify(pForm),
    );
    const p1EditedTitle = `V26-A启用项目已编辑-${stamp}`;
    await modalSetValue('编辑项目', '#lifecycle-form-title', p1EditedTitle);
    await modalSetValue(
      '编辑项目',
      '#lifecycle-form-description',
      '编辑后的第一行\n编辑后的第二行',
    );
    await modalSetValue('编辑项目', '#lifecycle-form-note', '编辑后的项目备注');
    const priorityOpened = await realClickExpr(
      `(${modalExpr('编辑项目')})?.querySelector('#lifecycle-form-priority')?.closest('.ant-select')?.querySelector('.ant-select-selector')`,
    );
    if (!priorityOpened) throw new Error('无法点击优先级选择器');
    await waitFor(
      `!!document.querySelector('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option[title="L2 中"]')`,
      6000,
      '优先级选项 L2 中',
    );
    await evaluate(
      `document.querySelector('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option[title="L2 中"]')?.click()`,
    );
    await sleep(250);
    const pModalBeforeSave = await evaluate(
      `({ title: (${modalExpr('编辑项目')})?.querySelector('#lifecycle-form-title')?.value, created: (${modalExpr('编辑项目')})?.querySelector('#lifecycle-form-created')?.value })`,
    );
    await clickAnyModalButton('编辑项目', '保存');
    await waitModalGone('编辑项目');
    const p1After = await waitRow(
      'longTasks',
      pids.P1,
      (r) => r.title === p1EditedTitle && r.priority === 'medium',
      'P1 编辑保存',
    );
    record(
      'project-edit-save',
      '完整编辑保存：标题/描述/备注/优先级已改，lifecycle、endedAt、createdAt、startDate、id 原值保留；未新增记录',
      p1After.title === p1EditedTitle &&
        p1After.description === '编辑后的第一行\n编辑后的第二行' &&
        p1After.note === '编辑后的项目备注' &&
        p1After.priority === 'medium' &&
        p1After.lifecycle === 'active' &&
        p1After.endedAt === null &&
        p1After.createdAt === p1Before.createdAt &&
        p1After.startDate === p1Before.startDate &&
        p1After.id === p1Before.id &&
        p1After.updatedAt !== p1Before.updatedAt &&
        pModalBeforeSave.created === createdA &&
        (await readStore('longTasks')).length === 6 &&
        (await readStore('tasks')).length === 9 &&
        (await readStore('longTaskRuleVersions')).length === 1,
      JSON.stringify({
        title: p1After.title,
        priority: p1After.priority,
        created: p1After.createdAt,
        lifecycle: p1After.lifecycle,
        endedAt: p1After.endedAt,
        updatedChanged: p1After.updatedAt !== p1Before.updatedAt,
      }),
    );
    pTitles.P1 = p1EditedTitle;
    record(
      'project-edit-card-refresh',
      '保存后卡片即时显示新标题、新描述和 L2 中优先级，无需刷新或重新进入',
      await evaluate(
        `(() => { const c = document.querySelector('article[data-project-id="${pids.P1}"]'); return c?.getAttribute('aria-label') === ${JSON.stringify('项目 ' + p1EditedTitle)} && c?.textContent.includes('编辑后的第一行') && c?.textContent.includes('L2 中'); })()`,
      ),
    );

    // 7. 创建日期轻量入口 + 快速优先级
    await evaluate(
      `document.querySelector('article[data-project-id="${pids.P1}"] button[aria-label="修改创建日期"]')?.click()`,
    );
    await waitModal('修改创建日期');
    const createdModal = await evaluate(
      `({ value: (${modalExpr('修改创建日期')})?.querySelector('#lifecycle-date-input')?.value, text: (${modalExpr('修改创建日期')})?.textContent.replace(/\\s+/g, ' ').trim().slice(0, 160) })`,
    );
    await screenshot('v26-06-created-date-modal.png');
    await chooseModalDate('修改创建日期', '#lifecycle-date-input', createdChanged);
    await clickAnyModalButton('修改创建日期', '确认');
    await waitModalGone('修改创建日期');
    const p1CreatedChanged = await waitRow(
      'longTasks',
      pids.P1,
      (r) => r.createdAt !== p1Before.createdAt,
      'P1 创建日期修改',
    );
    record(
      'project-created-date',
      '点击卡片创建日期轻量修改：弹窗回显原创建日期，选择新过去日期后 createdAt 的本地日期更新且时分秒保持09:30:45；startDate 同步、其他字段保留',
      createdModal.value === createdA &&
        (await localDateOf(p1CreatedChanged.createdAt)) === createdChanged &&
        (await localClockOf(p1CreatedChanged.createdAt)) === '09:30:45' &&
        p1CreatedChanged.startDate === createdChanged &&
        p1CreatedChanged.title === p1EditedTitle &&
        p1CreatedChanged.description === '编辑后的第一行\n编辑后的第二行' &&
        p1CreatedChanged.lifecycle === 'active',
      JSON.stringify({
        before: createdModal.value,
        after: p1CreatedChanged.createdAt,
        localDate: await localDateOf(p1CreatedChanged.createdAt),
        localClock: await localClockOf(p1CreatedChanged.createdAt),
        startDate: p1CreatedChanged.startDate,
      }),
    );
    await evaluate(
      `document.querySelector('article[data-project-id="${pids.P1}"] button[aria-label="项目优先级"]')?.click()`,
    );
    await waitFor(
      `[...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].some((i) => i.getClientRects().length > 0 && i.textContent.replace(/\\s+/g, '').trim() === 'L1高')`,
      6000,
      '优先级菜单 L1 高',
    );
    await evaluate(
      `([...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].find((i) => i.getClientRects().length > 0 && i.textContent.replace(/\\s+/g, '').trim() === 'L1高'))?.click()`,
    );
    await waitMenusClosed();
    const p1Priority = await waitRow(
      'longTasks',
      pids.P1,
      (r) => r.priority === 'urgent',
      'P1 优先级轻盈修改',
    );
    record(
      'project-quick-priority',
      '优先级继续通过轻量菜单修改（L2 中→L1 高）：只改 priority，其他字段与创建日期不变',
      p1Priority.priority === 'urgent' &&
        p1Priority.createdAt === p1CreatedChanged.createdAt &&
        p1Priority.title === p1EditedTitle &&
        p1Priority.note === '编辑后的项目备注' &&
        (await evaluate(
          `document.querySelector('article[data-project-id="${pids.P1}"] button[aria-label="项目优先级"]')?.textContent.includes('L1')`,
        )),
      JSON.stringify({ priority: p1Priority.priority }),
    );

    // 8. 取消/确认删除 + 回收站恢复
    await waitMenusClosed();
    await evaluate(
      `document.querySelector('article[data-project-id="${pids.P5}"] button[aria-label="更多操作"]')?.click()`,
    );
    await waitFor(
      `[...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].some((i) => i.getClientRects().length > 0)`,
      6000,
      'P5 更多操作打开',
    );
    await clickMenuLabel('删除事件');
    await waitAnyModal('删除事件？');
    const deleteText = await evaluate(
      `${anyModalExpr('删除事件？')}?.textContent.replace(/\\s+/g, ' ').trim()`,
    );
    await screenshot('v26-07-project-delete-confirm.png');
    record(
      'project-delete-confirm',
      '删除事件弹出确认，明确提示移入回收站、可在顶栏回收站恢复，并展示要删除的项目标题',
      deleteText.includes(pTitles.P5) &&
        deleteText.includes('移入回收站') &&
        deleteText.includes('回收站'),
      deleteText,
    );
    await clickAnyModalButton('删除事件？', '取消');
    await waitAnyModalGone('删除事件？');
    const p5Before = (await readStore('longTasks')).find((x) => x.id === pids.P5);
    record(
      'project-delete-cancel',
      '取消删除不改数据：项目仍存在、deletedAt=null、关联普通任务 longTaskId 不变',
      p5Before.deletedAt === null &&
        (await readStore('longTasks')).some((x) => x.id === pids.P5) &&
        (await readStore('tasks')).find((x) => x.id === ids.T8)?.longTaskId === pids.P5,
      JSON.stringify({ deletedAt: p5Before.deletedAt }),
    );
    await evaluate(
      `document.querySelector('article[data-project-id="${pids.P5}"] button[aria-label="更多操作"]')?.click()`,
    );
    await waitFor(
      `[...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].some((i) => i.getClientRects().length > 0)`,
      6000,
      'P5 再次打开更多操作',
    );
    await clickMenuLabel('删除事件');
    await waitAnyModal('删除事件？');
    await clickAnyModalButton('删除事件？', '删除');
    const p5Deleted = await waitRow(
      'longTasks',
      pids.P5,
      (r) => typeof r.deletedAt === 'string' && r.deletedAt.length > 0,
      'P5 软删除',
    );
    await waitFor(
      `!document.querySelector('article[data-project-id="${pids.P5}"]')`,
      8000,
      'P5 卡片消失',
    );
    const afterDeleteRows = await readStore('tasks');
    const p5Physical = (await readStore('longTasks')).find((x) => x.id === pids.P5);
    record(
      'project-delete-soft',
      '确认删除仅软删除：longTasks 记录仍在且 deletedAt 非空，生命周期/日期保留；普通任务未删除且 longTaskId 不变',
      !!p5Physical &&
        typeof p5Physical.deletedAt === 'string' &&
        p5Physical.lifecycle === 'research' &&
        afterDeleteRows.length === 9 &&
        afterDeleteRows.find((x) => x.id === ids.T8)?.longTaskId === pids.P5 &&
        afterDeleteRows.find((x) => x.id === ids.T8)?.deletedAt === null,
      JSON.stringify({
        deletedAt: p5Deleted.deletedAt,
        lifecycle: p5Deleted.lifecycle,
        taskStill: afterDeleteRows.find((x) => x.id === ids.T8)?.longTaskId,
      }),
    );
    await evaluate(`document.querySelector('button[aria-label="回收站"]')?.click()`);
    await waitFor(
      `document.querySelector('.ant-drawer .ant-drawer-title')?.textContent.trim() === '回收站'`,
      8000,
      '回收站抽屉打开',
    );
    await evaluate(
      `([...document.querySelectorAll('.ant-drawer .ant-tabs-tab')].find((t) => t.textContent.replace(/\\s+/g, '').includes('项目')))?.click()`,
    );
    await waitFor(
      `[...document.querySelectorAll('.ant-drawer .ant-table-tbody tr')].some((r) => r.textContent.includes(${JSON.stringify(pTitles.P5)}))`,
      8000,
      '回收站项目页签列出 P5',
    );
    await screenshot('v26-08-recycle-project.png');
    const recycledRestored = await evaluate(
      `(() => { const row = [...document.querySelectorAll('.ant-drawer .ant-table-tbody tr')].find((r) => r.textContent.includes(${JSON.stringify(pTitles.P5)})); const btn = row ? [...row.querySelectorAll('button')].find((b) => b.textContent.replace(/\\s+/g, '') === '恢复') : null; if (!btn) return false; btn.click(); return true; })()`,
    );
    if (!recycledRestored) throw new Error('找不到回收站项目恢复按钮');
    const p5Restored = await waitRow(
      'longTasks',
      pids.P5,
      (r) => r.deletedAt === null,
      'P5 从回收站恢复',
    );
    record(
      'project-recycle-restore',
      '回收站「项目」页签列出已删除项目，点击恢复后 deletedAt=null；恢复仍为预研、结束日期为空，不自动启用，关联普通任务保留',
      p5Restored.lifecycle === 'research' &&
        p5Restored.endedAt === null &&
        p5Restored.title === pTitles.P5 &&
        (await readStore('tasks')).find((x) => x.id === ids.T8)?.longTaskId === pids.P5,
      JSON.stringify({
        lifecycle: p5Restored.lifecycle,
        endedAt: p5Restored.endedAt,
        deletedAt: p5Restored.deletedAt,
      }),
    );
    await evaluate(`document.querySelector('.ant-drawer .ant-drawer-close')?.click()`);
    await waitFor(
      `!document.querySelector('.ant-drawer .ant-drawer-content') || document.querySelector('.ant-drawer .ant-drawer-content').getClientRects().length === 0`,
      8000,
      '回收站关闭',
    );
    await waitFor(
      `!!document.querySelector('article[data-project-id="${pids.P5}"]')`,
      8000,
      'P5 恢复后卡片',
    );
    record(
      'project-restore-card',
      '关闭回收站后项目卡片重新出现，标题与状态正确，数据仍在同一条记录',
      await evaluate(
        `(() => { const c = document.querySelector('article[data-project-id="${pids.P5}"]'); return c?.getAttribute('aria-label') === ${JSON.stringify('项目 ' + pTitles.P5)} && c?.getAttribute('data-lifecycle') === 'research'; })()`,
      ),
    );
    await screenshot('v26-09-projects-after-restore.png');

    // 9. 每日日程：统一菜单、居中编辑弹窗、取消、移动计划日期、软删除
    await clickNav('日程');
    await waitHeading('每日日程');
    await waitFor(
      `!!document.querySelector('.task-row[data-task-id="${ids.T5}"]')`,
      15000,
      '日程夹具 T5',
    );
    await openCardMenu(ids.T5);
    const dailyMenu = await menuLabels();
    await screenshot('v26-10-daily-menu.png');
    record(
      'task-daily-menu',
      '每日日程三点菜单统一为「编辑事件 / 删除事件」，不再有旧的移入回收站等多项操作',
      JSON.stringify(dailyMenu) === JSON.stringify(['编辑事件', '删除事件']),
      JSON.stringify(dailyMenu),
    );
    await clickMenuLabel('编辑事件');
    await waitModal('编辑任务');
    const editShape = await evaluate(
      `(() => { const m = ${modalExpr('编辑任务')}; const r = m.getBoundingClientRect(); return { isModal: m.classList.contains('ant-modal'), centerDelta: Math.round(Math.abs(r.left + r.width / 2 - innerWidth / 2)), title: m.querySelector('#title')?.value, desc: m.querySelector('#description')?.value, note: m.querySelector('#note')?.value, planDate: m.querySelector('#planDate')?.value, createdAt: m.querySelector('#createdAt')?.value ?? null, hasDue: !!m.querySelector('#dueDate'), hasStatus: !!m.querySelector('#status'), hasPriority: !!m.querySelector('#priority') }; })()`,
    );
    record(
      'task-edit-modal',
      '「编辑事件」打开既有居中编辑弹窗（非抽屉），回显标题/描述/备注/计划日期，并保留状态、优先级、截止日期等全部字段',
      editShape.isModal === true &&
        editShape.centerDelta < 3 &&
        editShape.title === tTitles.T5 &&
        editShape.desc === 'T5 的原始说明' &&
        editShape.note === 'T5 的原始备注' &&
        editShape.planDate === tomorrow &&
        editShape.hasDue &&
        editShape.hasStatus &&
        editShape.hasPriority,
      JSON.stringify(editShape),
    );

    const t6Before = JSON.stringify((await readStore('tasks')).find((x) => x.id === ids.T6));
    await openCardMenu(ids.T6);
    await clickMenuLabel('编辑事件');
    await waitModal('编辑任务');
    await modalSetValue('编辑任务', '#title', '不应保存的取消标题');
    await modalSetValue('编辑任务', '#note', '不应保存的取消备注');
    await clickAnyModalButton('编辑任务', '取消');
    await waitModalGone('编辑任务');
    const t6After = JSON.stringify((await readStore('tasks')).find((x) => x.id === ids.T6));
    record(
      'task-edit-cancel',
      '在编辑弹窗输入后取消：记录完全不变、无新任务',
      t6After === t6Before && (await readStore('tasks')).length === 9,
      JSON.stringify({ title: JSON.parse(t6After).title }),
    );

    const t5Before = (await readStore('tasks')).find((x) => x.id === ids.T5);
    await openCardMenu(ids.T5);
    await clickMenuLabel('编辑事件');
    await waitModal('编辑任务');
    const t5EditedTitle = `V26-T5已移动计划-${stamp}`;
    await modalSetValue('编辑任务', '#title', t5EditedTitle);
    await chooseModalDate('编辑任务', '#planDate', dayAfter);
    await screenshot('v26-11-task-edit-plan-date.png');
    await clickAnyModalButton('编辑任务', '保存');
    await waitModalGone('编辑任务');
    const t5After = await waitRow(
      'tasks',
      ids.T5,
      (r) => r.title === t5EditedTitle && r.planDate === dayAfter,
      'T5 标题与计划日期保存',
    );
    record(
      'task-edit-save',
      '弹窗内可修改标题并在计划日期字段选择新日期（明天→后天）：保存更新原记录同 id，不新增任务，描述/备注/状态/优先级保留',
      t5After.id === ids.T5 &&
        t5After.title === t5EditedTitle &&
        t5After.planDate === dayAfter &&
        t5After.description === t5Before.description &&
        t5After.note === t5Before.note &&
        t5After.status === 'todo' &&
        t5After.priority === t5Before.priority &&
        t5After.createdAt === t5Before.createdAt &&
        (await readStore('tasks')).length === 9 &&
        (await evaluate(
          `document.querySelector('.task-row[data-task-id="${ids.T5}"]')?.textContent.includes('V26-T5已移动计划') === true`,
        )),
      JSON.stringify({ title: t5After.title, planDate: t5After.planDate, id: t5After.id }),
    );

    const t7Before = JSON.stringify((await readStore('tasks')).find((x) => x.id === ids.T7));
    await openCardMenu(ids.T7);
    await clickMenuLabel('删除事件');
    await waitAnyModal('删除事件？');
    const taskDeleteText = await evaluate(
      `${anyModalExpr('删除事件？')}?.textContent.replace(/\\s+/g, ' ').trim()`,
    );
    await screenshot('v26-12-task-delete-confirm.png');
    await clickAnyModalButton('删除事件？', '取消');
    await waitAnyModalGone('删除事件？');
    const t7Cancel = JSON.stringify((await readStore('tasks')).find((x) => x.id === ids.T7));
    record(
      'task-delete-cancel',
      '普通任务删除确认提示移入回收站；取消后任务完全不变，仍显示在日程且不是物理删除',
      t7Cancel === t7Before &&
        taskDeleteText.includes(tTitles.T7) &&
        taskDeleteText.includes('回收站') &&
        (await evaluate(`!!document.querySelector('.task-row[data-task-id="${ids.T7}"]')`)),
      taskDeleteText,
    );
    await openCardMenu(ids.T7);
    await clickMenuLabel('删除事件');
    await waitAnyModal('删除事件？');
    await clickAnyModalButton('删除事件？', '删除');
    const t7Deleted = await waitRow(
      'tasks',
      ids.T7,
      (r) => typeof r.deletedAt === 'string' && r.deletedAt.length > 0,
      'T7 软删除',
    );
    await waitFor(
      `!document.querySelector('.task-row[data-task-id="${ids.T7}"]')`,
      8000,
      'T7 从日程消失',
    );
    record(
      'task-delete-soft',
      '确认删除仅将现有任务置软删除：同 id 记录仍在 tasks（未物理删除），deletedAt 非空，日程卡片即时消失',
      t7Deleted.id === ids.T7 &&
        typeof t7Deleted.deletedAt === 'string' &&
        (await readStore('tasks')).length === 9,
      JSON.stringify({
        id: t7Deleted.id,
        deletedAt: t7Deleted.deletedAt,
        total: (await readStore('tasks')).length,
      }),
    );

    // 10. 三个状态页：同一菜单；已完成页实际完成日期/缺失不回填/编辑补录
    await clickNav('待办');
    await waitHeading('待办任务');
    await waitFor(
      `!!document.querySelector('.status-task-card[data-task-id="${ids.T5}"]')`,
      15000,
      '待办页 T5',
    );
    await openCardMenu(ids.T5);
    const todoMenu = await menuLabels();
    await screenshot('v26-13-todo-menu.png');
    record(
      'task-todo-menu',
      '待办页任务三点菜单同样只有「编辑事件 / 删除事件」',
      JSON.stringify(todoMenu) === JSON.stringify(['编辑事件', '删除事件']),
      JSON.stringify(todoMenu),
    );
    await closeOpenMenus();
    // 不离开页面，用 V2.4 的待应用流程做一次回归：完成→取消；再完成→撤销。
    const t9Before = JSON.stringify((await readStore('tasks')).find((x) => x.id === ids.T9));
    const stageStatus = async (id, label) => {
      await waitMenusClosed();
      const opened = await evaluate(
        `(() => { const c = document.querySelector(${JSON.stringify(selectorFor(id))}); const b = c && c.querySelector('button[aria-label="状态"]'); if (!b) return false; b.click(); return true; })()`,
      );
      if (!opened) throw new Error('找不到状态按钮：' + id);
      await waitFor(
        `[...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].some((i) => i.getClientRects().length > 0 && i.textContent.replace(/\\s+/g, '') === ${JSON.stringify(label)})`,
        6000,
        '状态菜单：' + label,
      );
      const clicked = await evaluate(
        `(() => { const item = [...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].find((i) => i.getClientRects().length > 0 && i.textContent.replace(/\\s+/g, '') === ${JSON.stringify(label)}); if (!item) return false; item.click(); return true; })()`,
      );
      if (!clicked) throw new Error('点击状态菜单失败：' + label);
      await waitMenusClosed();
    };
    await stageStatus(ids.T9, '已完成');
    await waitModal('确认任务完成');
    const promptTitle = await evaluate(
      `${modalExpr('确认任务完成')}?.querySelector('.completion-date-modal')?.textContent.replace(/\\s+/g, ' ').trim()`,
    );
    await clickAnyModalButton('确认任务完成', '取消');
    await waitModalGone('确认任务完成');
    const t9AfterPromptCancel = (await readStore('tasks')).find((x) => x.id === ids.T9);
    record(
      'v24-completion-prompt-cancel',
      '待办改已完成仍弹出确认任务完成与完成日期；取消后状态/日期/记录完全不变',
      promptTitle.includes('请选择该任务实际完成的日期。') &&
        promptTitle.includes('完成日期') &&
        JSON.stringify(t9AfterPromptCancel) === t9Before &&
        (await cardInfo(ids.T9))?.pending === null,
      JSON.stringify(promptTitle),
    );
    await stageStatus(ids.T9, '已完成');
    await waitModal('确认任务完成');
    await clickAnyModalButton('确认任务完成', '确认');
    await waitModalGone('确认任务完成');
    await waitFor(
      `document.querySelector(${JSON.stringify(selectorFor(ids.T9))})?.getAttribute('data-pending-status') === 'done'`,
      8000,
      'T9 暂存待应用已完成',
    );
    const t9Pending = await cardInfo(ids.T9);
    const t9DbPending = (await readStore('tasks')).find((x) => x.id === ids.T9);
    record(
      'v24-pending-entry',
      'V2.4 回归：确认完成仅进入待应用（今日默认日期），数据库状态仍待办、completedAt 仍空，仍提供立即应用/撤销入口',
      t9Pending?.pending === 'done' &&
        t9Pending?.apply === true &&
        t9Pending?.undo === true &&
        t9DbPending.status === 'todo' &&
        t9DbPending.completedAt === null,
      JSON.stringify({
        pending: t9Pending?.pending,
        apply: t9Pending?.apply,
        undo: t9Pending?.undo,
        dbStatus: t9DbPending.status,
      }),
    );
    await evaluate(
      `document.querySelector(${JSON.stringify(selectorFor(ids.T9))})?.querySelector('.status-task-card__undo')?.click(); true`,
    );
    await waitFor(
      `document.querySelector(${JSON.stringify(selectorFor(ids.T9))})?.getAttribute('data-pending-status') === null`,
      8000,
      'T9 撤销待应用',
    );
    record(
      'v24-pending-undo',
      'V2.4 回归：撤销后待应用清空，数据库仍为待办/无完成日期；未误触发离开确认',
      JSON.stringify((await readStore('tasks')).find((x) => x.id === ids.T9)) === t9Before,
      JSON.stringify(await cardInfo(ids.T9)),
    );

    await clickNav('进行中');
    await waitHeading('进行中');
    await waitFor(
      `!!document.querySelector('.status-task-card[data-task-id="${ids.T1}"]')`,
      15000,
      '进行中页 T1',
    );
    await openCardMenu(ids.T1);
    const doingMenu = await menuLabels();
    await screenshot('v26-14-doing-menu.png');
    record(
      'task-doing-menu',
      '进行中页任务三点菜单同样只有「编辑事件 / 删除事件」',
      JSON.stringify(doingMenu) === JSON.stringify(['编辑事件', '删除事件']),
      JSON.stringify(doingMenu),
    );
    await closeOpenMenus();

    await clickNav('已完成');
    await waitHeading('已完成任务');
    await waitFor(
      `document.querySelectorAll('.status-task-card').length === 2`,
      15000,
      '已完成页 T3/T4',
    );
    await openCardMenu(ids.T3);
    const doneMenu = await menuLabels();
    await screenshot('v26-15-done-menu.png');
    record(
      'task-done-menu',
      '已完成页任务三点菜单同样只有「编辑事件 / 删除事件」',
      JSON.stringify(doneMenu) === JSON.stringify(['编辑事件', '删除事件']),
      JSON.stringify(doneMenu),
    );
    await closeOpenMenus();
    const t3Card = await cardInfo(ids.T3);
    const t4Card = await cardInfo(ids.T4);
    const doneDateUi = await evaluate(
      `(() => { const c = document.querySelector('.status-task-card[data-task-id="${ids.T3}"]'); return { modification: !!c?.querySelector('.status-task-card__completion')?.closest('.status-task-card__meta')?.querySelector('button'), buttons: [...c.querySelectorAll('button')].map((b) => b.textContent.replace(/\\s+/g, ' ').trim()).filter(Boolean), completion: c?.querySelector('.status-task-card__completion')?.textContent.trim() }; })()`,
    );
    record(
      'done-date-display',
      '已完成页独立显示实际完成日期：T3 有日期，T4 历史缺失显示「完成日期未记录」且数据库仍 null；不再渲染旧的「修改完成日期」链接，改由菜单编辑事件维护',
      t3Card?.completion === `完成日期：${yesterday}` &&
        t4Card?.completion === '完成日期未记录' &&
        t4Card?.missing === true &&
        t3Card?.pending === null &&
        (await readStore('tasks')).find((x) => x.id === ids.T4)?.completedAt === null &&
        doneDateUi.buttons.every((x) => !x.includes('修改完成日期')) &&
        doneDateUi.completion === `完成日期：${yesterday}`,
      JSON.stringify({
        t3: { completion: t3Card?.completion, buttons: doneDateUi.buttons },
        t4: { completion: t4Card?.completion, missing: t4Card?.missing },
        dbF: (await readStore('tasks')).find((x) => x.id === ids.T4)?.completedAt,
      }),
    );
    // 完整编辑入口仍可维护完成日期：历史缺失 T4 补录 → 待应用 → 立即应用
    await openCardMenu(ids.T4);
    await clickMenuLabel('编辑事件');
    await waitModal('编辑任务');
    const t4Prefill = await evaluate(
      `({ title: (${modalExpr('编辑任务')})?.querySelector('#title')?.value, completedAt: (${modalExpr('编辑任务')})?.querySelector('#completedAt')?.value ?? null, hasDate: !!( ${modalExpr('编辑任务')})?.querySelector('#completedAt') })`,
    );
    await chooseModalDate('编辑任务', '#completedAt', chosenF);
    await screenshot('v26-16-done-edit-date.png');
    await clickAnyModalButton('编辑任务', '保存');
    await waitModalGone('编辑任务');
    await waitFor(
      `document.querySelector(${JSON.stringify(selectorFor(ids.T4))})?.getAttribute('data-pending-status') === 'done' && document.querySelector(${JSON.stringify(selectorFor(ids.T4))})?.getAttribute('data-pending-completed-date') === ${JSON.stringify(chosenF)}`,
      8000,
      'T4 完成日期进入待应用',
    );
    const t4Staged = await cardInfo(ids.T4);
    const t4DbStaged = (await readStore('tasks')).find((x) => x.id === ids.T4);
    record(
      'done-edit-stage',
      '历史缺失日期任务经菜单编辑事件补录日期：弹窗回显完成日期为空，保存后与 V2.4 一样先进入待应用，数据库 completedAt 仍 null、仍已完成、计划日期 null',
      t4Prefill.title === tTitles.T4 &&
        (t4Prefill.completedAt === '' || t4Prefill.completedAt === null) &&
        t4Prefill.hasDate === true &&
        t4Staged?.pending === 'done' &&
        t4Staged?.pendingDate === chosenF &&
        t4DbStaged.status === 'done' &&
        t4DbStaged.completedAt === null &&
        t4DbStaged.planDate === null,
      JSON.stringify({
        prefill: t4Prefill,
        staged: { pending: t4Staged?.pending, pendingDate: t4Staged?.pendingDate },
        db: { status: t4DbStaged.status, completedAt: t4DbStaged.completedAt },
      }),
    );
    await evaluate(
      `document.querySelector(${JSON.stringify(selectorFor(ids.T4))})?.querySelector('.status-task-card__apply')?.click(); true`,
    );
    const t4After = await waitRow(
      'tasks',
      ids.T4,
      (r) => r.completedAt === chosenF,
      'T4 完成日期立即应用',
    );
    await waitFor(
      `document.querySelector(${JSON.stringify(selectorFor(ids.T4))})?.getAttribute('data-pending-status') === null && document.querySelector(${JSON.stringify(selectorFor(ids.T4))})?.querySelector('.status-task-card__completion')?.textContent.includes(${JSON.stringify(chosenF)})`,
      8000,
      'T4 卡片显示补录日期',
    );
    record(
      'done-edit-apply',
      '立即应用后 T4 completedAt=所选过去日期，仍 done、planDate 仍 null、卡片从缺失变为显示日期、待应用清空；tasks 仍 9 条且无新增 id',
      t4After.status === 'done' &&
        t4After.planDate === null &&
        t4After.completedAt === chosenF &&
        (await cardInfo(ids.T4))?.missing === false &&
        (await readStore('tasks')).length === 9,
      JSON.stringify({
        status: t4After.status,
        planDate: t4After.planDate,
        completedAt: t4After.completedAt,
        card: (await cardInfo(ids.T4))?.completion,
      }),
    );
    await screenshot('v26-17-done-after-apply.png');

    // 11. 收尾：数据库版本/网络/控制台
    await sleep(1200);
    const finalSchema = await readSchema();
    record(
      'final-schema',
      '全流程结束仍是 IndexedDB version 20 / 11 张表',
      finalSchema?.version === 20 && finalSchema?.stores?.length === 11,
      JSON.stringify(finalSchema),
    );
    const external = client.requests.filter(
      (u) => !u.startsWith('file://') && !u.startsWith('data:') && !u.startsWith('blob:'),
    );
    record(
      'no-external-requests',
      '全程 file://，无任何 http/https 外部请求',
      external.length === 0,
      JSON.stringify(external),
    );
    const consoleErrors = client.consoleLines.filter(
      (x) => x.type === 'error' || x.type === 'assert',
    );
    record(
      'no-console-errors',
      '全程无 console.error/assert 与未捕获异常',
      consoleErrors.length === 0 && client.exceptions.length === 0,
      JSON.stringify({
        errors: consoleErrors.slice(0, 3),
        exceptions: client.exceptions.slice(0, 3),
      }),
    );
    payload.final = {
      counts: {
        longTasks: (await readStore('longTasks')).length,
        tasks: (await readStore('tasks')).length,
        ruleVersions: (await readStore('longTaskRuleVersions')).length,
      },
      completedAt: t4After.completedAt,
      longProjectId: pids.P1,
    };
  } catch (error) {
    fatal = error?.stack || String(error);
    console.error('FATAL:', fatal);
    if (SHOTS) {
      try {
        const shot = await client.send('Page.captureScreenshot', {
          format: 'png',
          captureBeyondViewport: false,
        });
        fs.writeFileSync(path.join(SHOTS, 'v26-FAILURE.png'), Buffer.from(shot.data, 'base64'));
      } catch (shotError) {
        console.error('FAILURE-SHOT-ERROR:', shotError?.message || String(shotError));
      }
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
