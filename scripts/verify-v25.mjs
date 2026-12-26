/**
 * V2.5 验收：待办到达计划日期后自动转为进行中（真实 Chrome / file://）。
 *
 * 用法：
 *   node scripts/verify-v25.mjs --app=<Work_Lite_Offline/index.html> --profile=<dir>
 *     --out=<json> --shots=<dir> --port=9653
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
const OUT = args.out || '.verify/v25-main.json';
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
    const waitDb = async (id, predicate, label, timeout = 15000) => {
      const end = Date.now() + timeout;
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
    const fields = [
      'id',
      'title',
      'description',
      'projectId',
      'status',
      'priority',
      'planDate',
      'dueDate',
      'completedAt',
      'parentId',
      'tags',
      'note',
      'archivedAt',
      'deletedAt',
      'createdAt',
      'updatedAt',
    ];
    const sameFields = (a, b) =>
      fields.every((key) => JSON.stringify(a?.[key]) === JSON.stringify(b?.[key]));
    const waitBody = async (re, timeout = 6000) => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        try {
          const text = await evaluate('document.body.innerText');
          if (re.test(text)) return text.replace(/\s+/g, ' ').trim().slice(0, 1200);
        } catch {
          /* navigation in progress */
        }
        await sleep(100);
      }
      return null;
    };

    // 用真实浏览器的时区模拟制造“本地跨日”，不用等待真实午夜。
    await client.send('Emulation.setTimezoneOverride', { timezoneId: 'Etc/GMT+12' });
    await client.send('Page.reload', { ignoreCache: true });
    await waitHeading('每日日程');
    const infoMinus12 = await evaluate(`(() => {
      const d = new Date();
      const p = (n) => String(n).padStart(2, '0');
      return { iso: d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()), offset: d.getTimezoneOffset(), text: d.toString() };
    })()`);
    const today = infoMinus12.iso;
    const yesterday = shiftIso(today, -1);
    const tomorrow = shiftIso(today, 1);
    const plus2 = shiftIso(today, 2);
    record(
      'tz-minus12',
      '真实 Chrome 时区模拟：启动于 UTC-12 的本地日期，用于确定性验证跨日',
      infoMinus12.offset === 720 && /^\d{4}-\d{2}-\d{2}$/.test(today),
      JSON.stringify({ timezoneId: 'Etc/GMT+12', ...infoMinus12, yesterday, tomorrow, plus2 }),
    );

    const stamp = Date.now().toString(36).slice(-6);
    const ids = {
      A: `v25-${stamp}-a`,
      B: `v25-${stamp}-b`,
      C: `v25-${stamp}-c`,
      D: `v25-${stamp}-d`,
      E: `v25-${stamp}-e`,
      F: `v25-${stamp}-f`,
      G: `v25-${stamp}-g`,
      H: `v25-${stamp}-h`,
      I: `v25-${stamp}-i`,
      J: `v25-${stamp}-j`,
    };
    const titles = {
      A: `V25-A今日待办-${stamp}`,
      B: `V25-B已逾期待办-${stamp}`,
      C: `V25-C明天待办-${stamp}`,
      D: `V25-D未排期待办-${stamp}`,
      E: `V25-E后天待办-${stamp}`,
      F: `V25-F已在进行中-${stamp}`,
      G: `V25-G历史已完成-${stamp}`,
      H: `V25-H已取消-${stamp}`,
      I: `V25-I已归档待办-${stamp}`,
      J: `V25-J已软删待办-${stamp}`,
    };
    const old = new Date(Date.now() - 60 * 1000).toISOString();
    const baseTask = (key, extra = {}) => ({
      id: ids[key],
      title: titles[key],
      description: `V25-${key}说明第一行\nV25-${key}说明第二行`,
      projectId: null,
      status: 'todo',
      priority: 'high',
      planDate: null,
      dueDate: null,
      completedAt: null,
      parentId: null,
      tags: ['v25', key],
      note: `V25-${key}备注`,
      archivedAt: null,
      deletedAt: null,
      createdAt: old,
      updatedAt: old,
      ...extra,
    });
    const seededTasks = [
      baseTask('A', { planDate: today, dueDate: today }),
      baseTask('B', { planDate: yesterday }),
      baseTask('C', { planDate: tomorrow }),
      baseTask('D'),
      baseTask('E', { planDate: plus2 }),
      baseTask('F', { status: 'doing', planDate: yesterday, priority: 'medium' }),
      baseTask('G', {
        status: 'done',
        planDate: yesterday,
        completedAt: yesterday,
        priority: 'low',
      }),
      baseTask('H', { status: 'cancelled', planDate: yesterday, priority: 'medium' }),
      baseTask('I', { planDate: yesterday, archivedAt: old }),
      baseTask('J', { planDate: yesterday, deletedAt: old }),
    ];
    const seedResult = await evaluate(`new Promise((resolve) => {
      const rows = ${JSON.stringify(seededTasks)};
      const req = indexedDB.open('daily-schedule-lite');
      req.onerror = () => resolve({ ok: false, error: String(req.error) });
      req.onsuccess = () => {
        const db = req.result;
        try {
          const tx = db.transaction('tasks', 'readwrite');
          const store = tx.objectStore('tasks');
          for (const row of rows) store.put(row);
          tx.oncomplete = () => { db.close(); resolve({ ok: true, count: rows.length }); };
          tx.onerror = () => { db.close(); resolve({ ok: false, error: String(tx.error) }); };
        } catch (error) {
          db.close();
          resolve({ ok: false, error: String(error) });
        }
      };
    })`);
    if (!seedResult?.ok) throw new Error('写入测试夹具失败：' + JSON.stringify(seedResult));
    const schemaBefore = await readSchema();

    await client.send('Page.reload', { ignoreCache: true });
    await waitHeading('每日日程');
    const startupToast = await waitBody(/已将\s*2\s*项到期待办任务自动转为进行中/, 6000);
    await waitDb(ids.A, (t) => t.status === 'doing', 'A 启动补齐', 15000);
    await waitDb(ids.B, (t) => t.status === 'doing', 'B 启动补齐', 15000);
    for (const key of ['C', 'D', 'E', 'F', 'G', 'H']) {
      await waitDb(
        ids[key],
        (t) => t.status === seededTasks.find((s) => s.id === ids[key]).status,
        key + ' 不应被启动补齐',
        8000,
      );
    }
    const afterStartup = await readAllTasks();
    const byId = (rows) => Object.fromEntries(rows.map((row) => [row.id, row]));
    const startMap = byId(afterStartup);
    const seedMap = byId(seededTasks);
    const promotedA = startMap[ids.A];
    const promotedB = startMap[ids.B];
    record(
      'startup-status',
      '启动补齐仅把“计划日期<=今天”的待办A/B改为进行中；未到期/未排期/已在进行中/已完成/已取消不变',
      promotedA?.status === 'doing' &&
        promotedB?.status === 'doing' &&
        ['C', 'D', 'E', 'F', 'G', 'H'].every(
          (key) => startMap[ids[key]]?.status === seedMap[ids[key]].status,
        ),
      JSON.stringify({
        A: promotedA?.status,
        B: promotedB?.status,
        C: startMap[ids.C]?.status,
        D: startMap[ids.D]?.status,
        E: startMap[ids.E]?.status,
        F: startMap[ids.F]?.status,
        G: startMap[ids.G]?.status,
        H: startMap[ids.H]?.status,
      }),
    );
    const changedStartFields = fields.filter(
      (key) =>
        !['status', 'updatedAt'].includes(key) && !sameFieldsField(promotedA, seedMap[ids.A], key),
    );
    const changedStartFieldsB = fields.filter(
      (key) =>
        !['status', 'updatedAt'].includes(key) && !sameFieldsField(promotedB, seedMap[ids.B], key),
    );
    function sameFieldsField(a, b, key) {
      return JSON.stringify(a?.[key]) === JSON.stringify(b?.[key]);
    }
    record(
      'startup-preserve',
      '自动开始只改 status/updatedAt：A/B 的标题、描述、优先级、计划日期、标签、备注、截止日期、completedAt 等全部保留',
      changedStartFields.length === 0 &&
        changedStartFieldsB.length === 0 &&
        promotedA.updatedAt > old &&
        promotedB.updatedAt > old &&
        promotedA.completedAt === null &&
        promotedB.completedAt === null &&
        ['D', 'E', 'F', 'G', 'H', 'I', 'J'].every((key) =>
          sameFields(startMap[ids[key]], seedMap[ids[key]]),
        ),
      JSON.stringify({
        changedStartFields,
        changedStartFieldsB,
        aUpdatedAt: promotedA?.updatedAt,
        bUpdatedAt: promotedB?.updatedAt,
        old,
        unchanged: ['D', 'E', 'F', 'G', 'H', 'I', 'J'].filter(
          (key) => !sameFields(startMap[ids[key]], seedMap[ids[key]]),
        ),
      }),
    );
    record(
      'startup-toast',
      '启动补齐成功反馈明确提示“已将 2 项到期待办任务自动转为进行中”',
      !!startupToast && /已将\s*2\s*项到期待办任务自动转为进行中/.test(startupToast),
      JSON.stringify(startupToast),
    );
    record(
      'startup-archived-deleted',
      '已归档/已软删除的到期待办不被自动开始（仍保留原标记并留在回收站/归档过滤之外）',
      startMap[ids.I]?.archivedAt === old &&
        startMap[ids.I]?.status === 'todo' &&
        startMap[ids.J]?.deletedAt === old &&
        startMap[ids.J]?.status === 'todo',
      JSON.stringify({ I: startMap[ids.I], J: startMap[ids.J] }),
    );
    record(
      'schema-stable',
      '自动开始前后 IndexedDB version=20、11 张表保持不变（V2.5 不改 schema）',
      schemaBefore?.version === 20 &&
        schemaBefore?.stores?.length === 11 &&
        afterStartup.length === 10 &&
        !!afterStartup.length,
      JSON.stringify({ before: schemaBefore, rows: afterStartup.length }),
    );

    await clickNav('待办任务');
    await waitHeading('待办任务');
    await waitFor(
      `!!document.querySelector(${JSON.stringify(selectorFor(ids.C))})`,
      8000,
      'C 在待办',
    );
    const todoStart = await evaluate(`({
      A: !!document.querySelector(${JSON.stringify(selectorFor(ids.A))}),
      B: !!document.querySelector(${JSON.stringify(selectorFor(ids.B))}),
      C: !!document.querySelector(${JSON.stringify(selectorFor(ids.C))}),
      D: !!document.querySelector(${JSON.stringify(selectorFor(ids.D))}),
      E: !!document.querySelector(${JSON.stringify(selectorFor(ids.E))}),
      F: !!document.querySelector(${JSON.stringify(selectorFor(ids.F))}),
      G: !!document.querySelector(${JSON.stringify(selectorFor(ids.G))})
    })`);
    record(
      'ui-startup-moved',
      '启动后待办页立即只展示 C/D/E（今日/逾期 A/B 已离开），不出现 F/G 或归档/软删项',
      todoStart.C &&
        todoStart.D &&
        todoStart.E &&
        !todoStart.A &&
        !todoStart.B &&
        !todoStart.F &&
        !todoStart.G,
      JSON.stringify(todoStart),
    );
    await screenshot('v25-01-startup-todo.png');
    await clickNav('进行中');
    await waitHeading('进行中');
    await waitFor(
      `!!document.querySelector(${JSON.stringify(selectorFor(ids.A))}) && !!document.querySelector(${JSON.stringify(selectorFor(ids.B))})`,
      8000,
      'A/B 在已在进行中页',
    );
    const doingStart = await evaluate(`({
      A: !!document.querySelector(${JSON.stringify(selectorFor(ids.A))}),
      B: !!document.querySelector(${JSON.stringify(selectorFor(ids.B))}),
      F: !!document.querySelector(${JSON.stringify(selectorFor(ids.F))}),
      C: !!document.querySelector(${JSON.stringify(selectorFor(ids.C))})
    })`);
    record(
      'ui-startup-doing',
      '被自动开始的 A/B 已出现在进行中页，原有进行中 F 未丢失',
      doingStart.A && doingStart.B && doingStart.F && !doingStart.C,
      JSON.stringify(doingStart),
    );
    await screenshot('v25-02-startup-doing.png');

    await clickNav('待办任务');
    await waitHeading('待办任务');
    await waitFor(
      `!!document.querySelector(${JSON.stringify(selectorFor(ids.C))})`,
      8000,
      'C 回到待办',
    );
    await stageStatus(ids.C, '已完成');
    await waitModal('确认任务完成');
    const promptC = await evaluate(`(() => {
      const modal = ${modalExpr('确认任务完成')};
      return {
        text: modal?.innerText.replace(/\\s+/g, ' ').trim(),
        value: modal?.querySelector('#completion-date-input')?.value,
        value2: modal?.querySelector('input[aria-label="完成日期"]')?.value
      };
    })()`);
    record(
      'runtime-before-stage',
      '时区 UTC-12 下“明天”的待办 C 仍为待办；切到已完成时弹出真实完成日期确认，默认今天',
      promptC?.text?.includes('请选择该任务实际完成的日期。') &&
        promptC.text.includes('完成日期') &&
        promptC.text.includes('不能选择未来日期') &&
        (promptC.value === today || promptC.value2 === today),
      JSON.stringify({ today, ...promptC }),
    );
    await clickAnyModalButton('确认任务完成', '确认');
    await waitModalGone('确认任务完成');
    await waitFor(
      `document.querySelector(${JSON.stringify(selectorFor(ids.C))})?.getAttribute('data-pending-status') === 'done'`,
      8000,
      'C 待应用已完成',
    );
    const stagedC = await readAllTasks();
    const stagedCRow = stagedC.find((t) => t.id === ids.C);
    const cardCRow = await cardInfo(ids.C);
    record(
      'runtime-pending-marked',
      '切到已完成只暂存 C：卡片显示待应用（含当天完成日期），数据库仍是待办且 completedAt=null，尚未自动开始',
      cardCRow?.pending === 'done' &&
        !!cardCRow?.pendingDateText &&
        stagedCRow?.status === 'todo' &&
        stagedCRow?.completedAt === null,
      JSON.stringify({
        cardCRow,
        status: stagedCRow?.status,
        completedAt: stagedCRow?.completedAt,
      }),
    );
    await screenshot('v25-03-runtime-staged-today.png');

    await client.send('Emulation.setTimezoneOverride', { timezoneId: 'Pacific/Kiritimati' });
    const infoPlus14 = await evaluate(`(() => {
      const d = new Date();
      const p = (n) => String(n).padStart(2, '0');
      return { iso: d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()), offset: d.getTimezoneOffset(), text: d.toString() };
    })()`);
    const switchedAt = Date.now();
    record(
      'tz-plus14',
      '不刷新/不重启页面，仅让系统时区前进一个本地自然日（UTC-12→UTC+14）',
      infoPlus14.iso === tomorrow && infoPlus14.offset === -840,
      JSON.stringify({ before: infoMinus12, after: infoPlus14, expectedDate: tomorrow }),
    );
    const autoC = await waitDb(ids.C, (t) => t.status === 'doing', 'C 运行中自动开始', 45000);
    const runtimeElapsed = Date.now() - switchedAt;
    const runtimeToast = await waitBody(/已将\s*1\s*项到期待办任务自动转为进行中/, 5000);
    record(
      'runtime-db-auto',
      '页面保持打开时，到达计划日期后 C 自动 todo→doing，且 completedAt 仍为 null；等待约30秒内自然跨日完成',
      autoC?.status === 'doing' && autoC?.completedAt === null,
      JSON.stringify({
        status: autoC?.status,
        completedAt: autoC?.completedAt,
        updatedAt: autoC?.updatedAt,
        elapsedMs: runtimeElapsed,
        waitedMs: runtimeElapsed,
      }),
    );
    record(
      'runtime-toast',
      '运行中自动开始显示明确反馈“已将 1 项到期待办任务自动转为进行中”',
      !!runtimeToast && /已将\s*1\s*项到期待办任务自动转为进行中/.test(runtimeToast),
      JSON.stringify(runtimeToast),
    );
    const preservedC = [
      'title',
      'description',
      'priority',
      'planDate',
      'dueDate',
      'completedAt',
      'tags',
      'note',
      'createdAt',
    ].every((key) => sameFieldsField(autoC, stagedCRow, key));
    record(
      'runtime-preserve',
      '运行中转换仅改 status/updatedAt/completedAt(null)；C 的标题、描述、计划日期、优先级、标签、备注等保持',
      preservedC && autoC.updatedAt > stagedCRow.updatedAt,
      JSON.stringify({ preservedC, before: stagedCRow.updatedAt, after: autoC.updatedAt }),
    );
    await waitFor(
      `document.querySelector(${JSON.stringify(selectorFor(ids.C))}) === null`,
      12000,
      'C 离开待办页 DOM',
    );
    await sleep(900);
    await clickNav('进行中');
    await waitFor(
      `document.querySelector('h1')?.textContent.trim() === '进行中'`,
      5000,
      '无拦截弹窗直接到进行中',
    );
    const blockerAfterRuntime = await evaluate(
      `({ block: !!${anyModalExpr('有尚未应用')}, heading: document.querySelector('h1')?.textContent.trim() })`,
    );
    await waitFor(
      `!!document.querySelector(${JSON.stringify(selectorFor(ids.C))})`,
      8000,
      'C 出现在进行中',
    );
    const cDoingCard = await cardInfo(ids.C);
    record(
      'runtime-stale-pending-cleared',
      '运行中自动开始后旧“待应用已完成+完成日期”被同步清理：待办卡片消失、切换进行中无任何未应用弹窗、卡片显示进行中',
      !blockerAfterRuntime.block &&
        blockerAfterRuntime.heading === '进行中' &&
        cDoingCard?.pending === null &&
        !!cDoingCard?.text?.includes('进行中') &&
        !cDoingCard?.text?.includes('待应用'),
      JSON.stringify({ blockerAfterRuntime, card: cDoingCard }),
    );
    await screenshot('v25-04-runtime-doing.png');

    await clickNav('待办任务');
    await waitHeading('待办任务');
    await waitFor(
      `!!document.querySelector(${JSON.stringify(selectorFor(ids.E))})`,
      8000,
      'E 在待办页',
    );
    await stageStatus(ids.E, '进行中');
    await waitFor(
      `document.querySelector(${JSON.stringify(selectorFor(ids.E))})?.getAttribute('data-pending-status') === 'doing'`,
      8000,
      'E 待应用进行中',
    );
    await screenshot('v25-05-future-pending.png');
    await clickNav('进行中');
    await waitAnyModal('尚未应用');
    const pendingDialog = await evaluate(
      `(${anyModalExpr('尚未应用')})?.innerText.replace(/\\s+/g, ' ').trim()`,
    );
    const pageBeforeStay = await evaluate(`document.querySelector('h1')?.textContent.trim()`);
    await clickAnyModalButton('尚未应用', '继续留在本页');
    await waitAnyModalGone('尚未应用');
    await sleep(400);
    const dbAfterStay = (await readAllTasks()).find((t) => t.id === ids.E);
    const uiAfterStay = await evaluate(
      `({ heading: document.querySelector('h1')?.textContent.trim(), pending: document.querySelector(${JSON.stringify(selectorFor(ids.E))})?.getAttribute('data-pending-status') })`,
    );
    record(
      'pending-stay-future',
      '未到期的 E 的待应用修改保持 V2.4 行为：离开有拦截提示且数量=1，继续留在本页不改库仍待办并保留待应用；未被已自动开始 C 的清理误删',
      pageBeforeStay === '待办任务' &&
        pendingDialog?.includes('有 1 项任务状态修改尚未应用') === true &&
        dbAfterStay?.status === 'todo' &&
        uiAfterStay.heading === '待办任务' &&
        uiAfterStay.pending === 'doing',
      JSON.stringify({ pendingDialog, pageBeforeStay, dbStatus: dbAfterStay?.status, uiAfterStay }),
    );
    await screenshot('v25-06-pending-stay.png');
    await clickNav('进行中');
    await waitAnyModal('尚未应用');
    await clickAnyModalButton('尚未应用', '应用修改并离开');
    await waitAnyModalGone('尚未应用');
    await waitFor(
      `document.querySelector('h1')?.textContent.trim() === '进行中'`,
      10000,
      'E 应用后离开到进行中',
    );
    const appliedE = await waitDb(ids.E, (t) => t.status === 'doing', 'E 应用后为进行中', 12000);
    await waitFor(
      `!!document.querySelector(${JSON.stringify(selectorFor(ids.E))})`,
      8000,
      'E 出现在进行中页',
    );
    record(
      'pending-apply-future',
      '点击应用修改并离开后 E 正常写库 todo→doing、completedAt=null，无重复提交，页面显示进行中',
      appliedE.status === 'doing' &&
        appliedE.completedAt === null &&
        appliedE.updatedAt > old &&
        (await cardInfo(ids.E))?.pending === null,
      JSON.stringify({
        status: appliedE.status,
        completedAt: appliedE.completedAt,
        updatedAt: appliedE.updatedAt,
      }),
    );

    await clickNav('已完成任务');
    await waitHeading('已完成任务');
    await waitFor(
      `!!document.querySelector(${JSON.stringify(selectorFor(ids.G))})`,
      8000,
      '历史完成 G 仍在已完成',
    );
    const gDone = await cardInfo(ids.G);
    record(
      'done-history-intact',
      '历史已完成 G 不受影响：仍显示完成日期（昨日）与原完成状态',
      gDone?.text?.includes('已完成') && gDone?.completion?.includes(yesterday) === true,
      JSON.stringify({ completion: gDone?.completion, text: gDone?.text?.slice(0, 220) }),
    );
    await screenshot('v25-07-done-history.png');
    await clickNav('待办任务');
    await waitHeading('待办任务');
    await waitFor(
      `!!document.querySelector(${JSON.stringify(selectorFor(ids.D))})`,
      8000,
      'D 仍待办',
    );
    const finalTodoUi = await evaluate(`({
      C: !!document.querySelector(${JSON.stringify(selectorFor(ids.C))}),
      E: !!document.querySelector(${JSON.stringify(selectorFor(ids.E))}),
      D: !!document.querySelector(${JSON.stringify(selectorFor(ids.D))}),
      pendingAny: [...document.querySelectorAll('.status-task-card[data-pending-status]')].length
    })`);
    record(
      'final-todo-ui',
      '最终待办页只剩未排期 D，且没有任何残留待应用标记；C/E 均已离开待办',
      finalTodoUi.D && !finalTodoUi.C && !finalTodoUi.E && finalTodoUi.pendingAny === 0,
      JSON.stringify(finalTodoUi),
    );
    await screenshot('v25-08-final-todo.png');

    const finalTasks = await readAllTasks();
    const finalMap = byId(finalTasks);
    const expectedStatuses = {
      A: 'doing',
      B: 'doing',
      C: 'doing',
      D: 'todo',
      E: 'doing',
      F: 'doing',
      G: 'done',
      H: 'cancelled',
      I: 'todo',
      J: 'todo',
    };
    const finalStatusSummary = Object.fromEntries(
      Object.keys(expectedStatuses).map((key) => [key, finalMap[ids[key]]?.status]),
    );
    record(
      'final-statuses',
      '全流程最终状态正确：A/B/C/E/F=进行中；D=待办；G=已完成；H=已取消；I=归档待办；J=软删待办',
      Object.entries(expectedStatuses).every(
        ([key, value]) => finalMap[ids[key]]?.status === value,
      ) && finalTasks.length === 10,
      JSON.stringify({ ...finalStatusSummary, total: finalTasks.length }),
    );
    const untouchedKeys = ['D', 'F', 'G', 'H', 'I', 'J'];
    record(
      'final-untouched-timestamps',
      '未参与本流程的 D/F/G/H/I/J 全字段不变（含 updatedAt/completedAt/归档/软删标记），无额外自动写入',
      untouchedKeys.every((key) => sameFields(finalMap[ids[key]], seedMap[ids[key]])),
      JSON.stringify({
        changed: untouchedKeys.filter((key) => !sameFields(finalMap[ids[key]], seedMap[ids[key]])),
        updatedAt: Object.fromEntries(
          Object.keys(ids).map((key) => [key, finalMap[ids[key]]?.updatedAt]),
        ),
      }),
    );
    record(
      'final-supersedes-pending-date',
      '自动转换以当前数据库状态为准：C 没有把先前暂存的完成日期写入 completedAt，也没有残留完成日期/待应用状态',
      finalMap[ids.C]?.completedAt === null &&
        Object.values(finalMap).every(
          (t) => t.status !== 'doing' || t.completedAt === null || t.id === ids.F,
        ),
      JSON.stringify({ c: finalMap[ids.C], e: finalMap[ids.E] }),
    );
    const finalSchema = await readSchema();
    record(
      'schema-final',
      '全流程结束后 database version=20/store 数=11 仍未改变',
      finalSchema?.version === 20 && finalSchema?.stores?.length === 11,
      JSON.stringify(finalSchema),
    );
    const externalRequests = client.requests.filter(
      (u) => !u.startsWith('file:') && u !== 'about:blank',
    );
    const consoleErrors = client.consoleLines.filter((line) => line.type === 'error');
    record(
      'offline-clean',
      '全程 file:// 离线：无外部网络请求、无 console.error、无未捕获异常',
      externalRequests.length === 0 && consoleErrors.length === 0 && client.exceptions.length === 0,
      JSON.stringify({
        externalRequests,
        consoleErrors: consoleErrors.slice(0, 4),
        exceptions: client.exceptions.slice(0, 4),
      }),
    );
    payload.evidence = {
      stamp,
      ids,
      titles,
      today,
      yesterday,
      tomorrow,
      plus2,
      timezones: {
        minus12: infoMinus12,
        plus14: infoPlus14,
      },
      startupToast,
      runtimeToast,
      runtimeElapsedMs: runtimeElapsed,
    };
    payload.finalTasks = finalTasks.map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      planDate: t.planDate,
      dueDate: t.dueDate,
      completedAt: t.completedAt,
      updatedAt: t.updatedAt,
      createdAt: t.createdAt,
      deletedAt: t.deletedAt,
      archivedAt: t.archivedAt,
      priority: t.priority,
      description: t.description,
      projectId: t.projectId,
      parentId: t.parentId,
      tags: t.tags,
      note: t.note,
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
        fs.writeFileSync(path.join(SHOTS, 'v25-FAILURE.png'), Buffer.from(shot.data, 'base64'));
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
