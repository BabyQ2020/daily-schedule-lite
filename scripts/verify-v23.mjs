/**
 * V2.3 验收：空日期折叠、每日任务所属项目、五页面快速滚动（真实 Chrome / file://）。
 *
 * 用法：
 *   node scripts/verify-v23.mjs --app=<Work_Lite_Offline/index.html> --profile=<dir>
 *     --out=<json> --shots=<dir> --port=9640
 *
 * 只使用专用的全新临时 profile 写入脚本自己的测试夹具，不接触任何既有用户数据。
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
const APP = args.app;
const PROFILE = args.profile;
const OUT = args.out || 'v23.json';
const SHOTS = args.shots || '';
const PORT = Number(args.port || 9640);
const EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

if (!APP || !PROFILE) {
  console.error('缺少 --app 或 --profile');
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const record = (id, name, ok, detail = '') => {
  const status = ok ? 'PASS' : 'FAIL';
  results.push({
    id: `main.${id}`,
    name,
    status,
    detail: detail == null ? '' : String(detail).slice(0, 1800),
  });
  console.log(`[${status}] ${id} ${name} :: ${String(detail ?? '').slice(0, 700)}`);
};
const sameList = (a, b) =>
  Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
const sorted = (values) => [...values].sort();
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
  const { child, client, version, url } = await launch();
  const payload = {
    browser: 'Chrome',
    browserVersion: version.Browser,
    userAgent: version['User-Agent'],
    phase: 'main',
    url,
    protocol: 'file:',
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
        await sleep(160);
      }
      throw new Error('等待超时：' + (label || expression));
    };
    const screenshot = async (name) => {
      if (!SHOTS) return;
      await sleep(300);
      const shot = await client.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: false,
      });
      fs.writeFileSync(path.join(SHOTS, name), Buffer.from(shot.data, 'base64'));
    };
    const typeText = (value) => client.send('Input.insertText', { text: value });
    const key = async (keyName) => {
      for (const type of ['keyDown', 'keyUp']) {
        await client.send('Input.dispatchKeyEvent', {
          type,
          key: keyName,
          code: keyName,
          windowsVirtualKeyCode: keyName === 'Enter' ? 13 : 0,
          nativeVirtualKeyCode: keyName === 'Enter' ? 13 : 0,
        });
      }
    };
    const idb = (script) =>
      evaluate(`new Promise((resolve) => { const req = indexedDB.open('daily-schedule-lite');
        req.onerror = () => resolve({ error: String(req.error) });
        req.onsuccess = () => { const db = req.result; try { ${script} } catch (e) { db.close(); resolve({ error: String(e) }); } };
      })`);
    const readStore = (store) =>
      idb(
        `const r = db.transaction(${JSON.stringify(store)},'readonly').objectStore(${JSON.stringify(store)}).getAll();
         r.onsuccess = () => { const rows = r.result; db.close(); resolve(rows); };
         r.onerror = () => { db.close(); resolve({ error: String(r.error) }); };`,
      );
    const readSchema = () =>
      idb(
        `const info = { version: db.version, stores: [...db.objectStoreNames] }; db.close(); resolve(info);`,
      );
    const readAllTasks = () => readStore('tasks');
    const waitTaskWhere = async (predicate, label) => {
      const end = Date.now() + 15000;
      let last = null;
      while (Date.now() < end) {
        last = await readAllTasks();
        if (Array.isArray(last)) {
          const hit = last.find(predicate);
          if (hit) return hit;
        }
        await sleep(180);
      }
      throw new Error('等待任务超时：' + label + ' :: ' + JSON.stringify(last)?.slice(0, 500));
    };
    const waitLongWhere = async (predicate, label) => {
      const end = Date.now() + 15000;
      let last = null;
      while (Date.now() < end) {
        last = await readStore('longTasks');
        if (Array.isArray(last)) {
          const hit = last.find(predicate);
          if (hit) return hit;
        }
        await sleep(180);
      }
      throw new Error('等待长期任务超时：' + label + ' :: ' + JSON.stringify(last)?.slice(0, 500));
    };
    const modalExpr = (title) =>
      `([...document.querySelectorAll('.ant-modal')].find((m) => m.querySelector('.ant-modal-title')?.textContent.trim() === ${JSON.stringify(title)} && m.getClientRects().length > 0) || null)`;
    const waitModalGone = (title) => waitFor(`!(${modalExpr(title)})`, 12000, `弹窗关闭：${title}`);
    const modalClickButton = (title, label) =>
      evaluate(`(() => {
        const modal = ${modalExpr(title)};
        if (!modal) return false;
        const btn = [...modal.querySelectorAll('button')].find((b) => b.textContent.replace(/\\s+/g, '') === ${JSON.stringify(label)});
        if (!btn) return false;
        btn.click();
        return true;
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
    const clickButtonByText = (label) =>
      evaluate(
        `(() => { const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.replace(/\\s+/g, '') === ${JSON.stringify(label)} && b.getClientRects().length > 0 && !b.disabled); if (!btn) return false; btn.click(); return true; })()`,
      );

    // ---------------- 夹具 ----------------
    await waitFor(
      `document.querySelector('h1')?.textContent.trim() === '每日日程' && document.querySelector('.schedule-left')`,
      30000,
      '每日日程首屏',
    );
    const bootInfo = await evaluate(`(() => ({
      title: document.title,
      protocol: location.protocol,
      hash: location.hash,
      h1: document.querySelector('h1')?.textContent.trim() ?? null,
      globalOverflow: document.documentElement.scrollHeight > window.innerHeight + 1,
    }))()`);
    record(
      'boot',
      '真实 Chrome 通过 file:// 打开正式离线包，主界面为每日日程',
      bootInfo.protocol === 'file:' &&
        bootInfo.title === 'Work and Task' &&
        bootInfo.h1 === '每日日程' &&
        !bootInfo.globalOverflow,
      JSON.stringify(bootInfo),
    );

    const stamp = Date.now().toString(36);
    const today = localIso(0);
    const yesterday = localIso(-1);
    const tomorrow = localIso(1);
    const baseMs = Date.now();
    const isoAt = (ms) => new Date(ms).toISOString();
    const longIds = {
      L0: `v23-${stamp}-lt0`,
      L1: `v23-${stamp}-lt1`,
    };
    const longTitles = {
      L0: `网站改版-${stamp}`,
      L1: `年度复盘-${stamp}`,
      L2: `客户回访-${stamp}`,
      L3: `数据报表优化-${stamp}`,
      L4: `季度培训计划-${stamp}`,
      L5: `团队知识库整理-${stamp}`,
      L6: `办公流程改进-${stamp}`,
      L7: `年度预算复核-${stamp}`,
    };
    const longKeys = Object.keys(longTitles);
    const longTasks = longKeys.map((key, index) => ({
      id: longIds[key] ?? `v23-${stamp}-lt${index}`,
      title: longTitles[key],
      description: `${key} 的项目说明`,
      note: '',
      priority: index % 3 === 0 ? 'high' : 'medium',
      startDate: shiftIso(today, -5),
      endDate: null,
      endCondition: { type: 'never' },
      tags: [],
      events: [
        {
          id: `v23-${stamp}-ev-${index}`,
          type: 'created',
          date: shiftIso(today, -5),
          note: null,
          createdAt: isoAt(baseMs - 100000 + index * 1000),
        },
      ],
      deletedAt: null,
      archivedAt: null,
      createdAt: isoAt(baseMs - 100000 + index * 1000),
      updatedAt: isoAt(baseMs - 100000 + index * 1000),
    }));
    const longVersions = longTasks.map((task) => ({
      id: `${task.id}-v1`,
      taskId: task.id,
      versionNo: 1,
      effectiveFrom: shiftIso(today, -5),
      spec: { kind: 'daily' },
      changeNote: null,
      createdAt: task.createdAt,
    }));

    let seq = 0;
    const fixture = (key, title, status, planDate, extra = {}) => {
      seq += 1;
      const createdAt = extra.createdAt ?? isoAt(baseMs - 500000 + seq * 1000);
      return {
        id: `v23-${stamp}-t${key}`,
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
        archivedAt: null,
        deletedAt: null,
        createdAt,
        updatedAt: extra.updatedAt ?? createdAt,
        ...(extra.longTaskId !== undefined ? { longTaskId: extra.longTaskId } : {}),
      };
    };
    const titles = {
      plus2: `有任务-后天-${stamp}`,
      linked: `已关联日程项目-${stamp}`,
      dailyNew: `空日期新建-${stamp}`,
      uiProject: `界面关联项目-${stamp}`,
      dynamic: `动态新增滚动-${stamp}`,
    };
    const doingDates = Array.from({ length: 12 }, (_, i) => shiftIso(today, i + 3));
    const linkedDate = shiftIso(today, 15);
    const tasks = [
      fixture('plus2', titles.plus2, 'todo', shiftIso(today, 2), {
        description: '用于显示有任务的日期区域',
      }),
      ...Array.from({ length: 12 }, (_, i) =>
        fixture(`todo${i}`, `待办清单-${String(i + 1).padStart(2, '0')}-${stamp}`, 'todo', null, {
          description: `待办任务 ${i + 1} 的段落`,
          priority: ['low', 'medium', 'high', 'urgent'][i % 4],
          note: i % 3 === 0 ? '这是备注' : '',
        }),
      ),
      ...doingDates.map((date, i) =>
        fixture(`doing${i}`, `进行中-${String(i + 1).padStart(2, '0')}-${stamp}`, 'doing', date, {
          description: '每日日程与状态页都会出现的进行中任务',
        }),
      ),
      fixture('linked', titles.linked, 'doing', linkedDate, {
        description: '通过脚本夹具直接写入关联 id，用于核对长期任务改名、删除、恢复时的显示',
        longTaskId: longIds.L1,
      }),
      ...Array.from({ length: 12 }, (_, i) =>
        fixture(`done${i}`, `已完成-${String(i + 1).padStart(2, '0')}-${stamp}`, 'done', null, {
          description: '已完成任务',
          completedAt: isoAt(baseMs - 600000 + i * 1000),
        }),
      ),
    ];
    const seeded = await evaluate(
      `new Promise((resolve) => { const req = indexedDB.open('daily-schedule-lite'); req.onerror = () => resolve({ ok: false, error: String(req.error) }); req.onsuccess = () => { const db = req.result; try { const tx = db.transaction(['tasks', 'longTasks', 'longTaskRuleVersions'], 'readwrite'); for (const t of ${JSON.stringify(tasks)}) tx.objectStore('tasks').put(t); for (const t of ${JSON.stringify(longTasks)}) tx.objectStore('longTasks').put(t); for (const v of ${JSON.stringify(longVersions)}) tx.objectStore('longTaskRuleVersions').put(v); tx.oncomplete = () => { db.close(); resolve({ ok: true, version: db.version }); }; tx.onerror = () => { const err = String(tx.error); db.close(); resolve({ ok: false, error: err }); }; tx.onabort = () => { const err = String(tx.error); db.close(); resolve({ ok: false, error: err }); }; } catch (e) { db.close(); resolve({ ok: false, error: String(e) }); } }; })`,
    );
    record(
      'fixture',
      '全新隔离 profile 中写入 V2.3 专属测试夹具（不含 longTaskId 的旧式任务 + 已关联任务 + 长期任务）',
      seeded?.ok === true,
      JSON.stringify({ seeded, tasks: tasks.length, longTasks: longTasks.length }),
    );
    await client.send('Page.reload', { ignoreCache: true });
    await waitFor(
      `location.hash.includes('/daily') && document.querySelector('h1')?.textContent.trim() === '每日日程' && document.querySelectorAll('.day-group').length > 3`,
      25000,
      '刷新后的每日日程',
    );

    // ---------------- 功能一：空日期折叠 ----------------
    const visibleDates = () =>
      evaluate(
        `[...document.querySelectorAll('.schedule-left .day-group')].map((g) => ({ date: g.dataset.date, cls: g.className, count: g.querySelector('.day-group__count')?.textContent.replace(/\\s+/g, ' ').trim() || '', ids: [...g.querySelectorAll('.task-row')].map((r) => r.dataset.taskId) }))`,
      );
    const weekDates = () =>
      evaluate(
        `[...document.querySelectorAll('.week-strip__day')].map((b) => b.getAttribute('aria-label').split(' ')[0])`,
      );
    const initialVisible = await visibleDates();
    const initialDates = initialVisible.map((g) => g.date);
    const expectedDates = sorted([today, shiftIso(today, 2), ...doingDates, linkedDate]);
    const firstWeek = await weekDates();
    const todayGroup = initialVisible.find((g) => g.date === today);
    record(
      'daily-hidden-empty',
      '默认仅显示有任务日期与当前日期；今天无任务仍显示，其他空日期隐藏',
      sameList(sorted(initialDates), expectedDates) &&
        initialDates.includes(today) &&
        !initialDates.includes(tomorrow) &&
        !initialDates.includes(yesterday) &&
        todayGroup?.cls.includes('day-group--empty') === true &&
        todayGroup?.ids.length === 0,
      JSON.stringify({
        today,
        tomorrow,
        count: initialDates.length,
        missing: expectedDates.filter((d) => !initialDates.includes(d)),
        unexpectedEmpty: [tomorrow, yesterday].filter((d) => initialDates.includes(d)),
        todayGroup,
      }),
    );
    const tomorrowStrip = await evaluate(
      `(() => { const b = [...document.querySelectorAll('.week-strip__day')].find((x) => x.getAttribute('aria-label')?.startsWith(${JSON.stringify(tomorrow + ' ')})); return b ? { label: b.getAttribute('aria-label'), count: b.querySelector('.week-strip__count')?.textContent.trim(), pressed: b.getAttribute('aria-pressed'), cls: b.className } : null; })()`,
    );
    record(
      'week-strip-kept',
      '顶部周历仍完整显示七天，包含默认隐藏的空日期，计数为占位符',
      firstWeek.length === 7 &&
        firstWeek.includes(today) &&
        firstWeek.includes(tomorrow) &&
        tomorrowStrip?.count === '·' &&
        tomorrowStrip?.pressed === 'false',
      JSON.stringify({ firstWeek, tomorrowStrip }),
    );
    await screenshot('v23-01-daily-default.png');

    const clickWeekDay = (date) =>
      evaluate(
        `(() => { const b = [...document.querySelectorAll('.week-strip__day')].find((x) => x.getAttribute('aria-label')?.startsWith(${JSON.stringify(date + ' ')})); if (!b) return false; b.click(); return true; })()`,
      );
    const selectedWeekDate = () =>
      evaluate(
        `(() => { const b = document.querySelector('.week-strip__day[aria-pressed="true"]'); return b ? b.getAttribute('aria-label').split(' ')[0] : null; })()`,
      );

    await clickWeekDay(tomorrow);
    await waitFor(
      `document.querySelector('.day-group[data-date="${tomorrow}"]')`,
      10000,
      '点击空日期后出现空白日期区域',
    );
    const tomorrowGroup = await evaluate(
      `(() => { const g = document.querySelector('.day-group[data-date="${tomorrow}"]'); return { cls: g.className, date: g.dataset.date, ids: [...g.querySelectorAll('.task-row')].map((r) => r.dataset.taskId), pressed: document.querySelector('.week-strip__day[aria-pressed="true"]')?.getAttribute('aria-label') }; })()`,
    );
    record(
      'select-empty-date',
      '用户主动选择空日期：周历显示选中，下方出现可添加任务的空白区域',
      tomorrowGroup.cls.includes('day-group--empty') &&
        tomorrowGroup.ids.length === 0 &&
        String(tomorrowGroup.pressed).startsWith(tomorrow) &&
        (await selectedWeekDate()) === tomorrow,
      JSON.stringify(tomorrowGroup),
    );
    await screenshot('v23-02-daily-selected-empty.png');

    await clickWeekDay(today);
    await waitFor(
      `!document.querySelector('.day-group[data-date="${tomorrow}"]') && document.querySelector('.day-group[data-date="${today}"]')`,
      10000,
      '切回今天后空日期重新隐藏',
    );
    record(
      'empty-date-reselect-hides',
      '从主动选择的空日期切回今天后，空日期重新隐藏，今天保留',
      !(await visibleDates()).some((g) => g.date === tomorrow) &&
        (await selectedWeekDate()) === today,
      JSON.stringify((await visibleDates()).map((g) => g.date)),
    );

    await clickWeekDay(tomorrow);
    await waitFor(
      `document.querySelector('.day-group[data-date="${tomorrow}"] .day-group__add')`,
      10000,
    );
    const focusedAdd = await evaluate(
      `(() => { const e = document.querySelector('.day-group[data-date="${tomorrow}"] .day-group__add'); e.focus(); return document.activeElement === e; })()`,
    );
    await sleep(250);
    await typeText(titles.dailyNew);
    await sleep(100);
    await key('Enter');
    const dailyNewTask = await waitTaskWhere(
      (task) => task.title === titles.dailyNew,
      '空日期新建任务',
    );
    await waitFor(
      `document.querySelector('.day-group[data-date="${tomorrow}"] .task-row[aria-label=${JSON.stringify('任务 ' + titles.dailyNew)}]')`,
      12000,
      '空日期新建的任务自动出现',
    );
    const afterCreate = await evaluate(
      `(() => { const g = document.querySelector('.day-group[data-date="${tomorrow}"]'); return { date: g?.dataset.date, cls: g?.className, cards: g ? [...g.querySelectorAll('.task-row')].map((r) => r.getAttribute('aria-label')) : [], count: g?.querySelector('.day-group__count')?.textContent.replace(/\\s+/g, ' ').trim() }; })()`,
    );
    record(
      'empty-date-create',
      '在选中的空日期区域直接回车新建：无需刷新自动出现任务，原日期保持不变',
      focusedAdd &&
        dailyNewTask.planDate === tomorrow &&
        dailyNewTask.title === titles.dailyNew &&
        afterCreate.date === tomorrow &&
        afterCreate.cards.includes(`任务 ${titles.dailyNew}`) &&
        !afterCreate.cls.includes('day-group--empty'),
      JSON.stringify({
        focusedAdd,
        saved: { id: dailyNewTask.id, planDate: dailyNewTask.planDate },
        afterCreate,
      }),
    );
    await screenshot('v23-03-daily-created.png');

    await clickWeekDay(today);
    await waitFor(
      `document.querySelector('.day-group[data-date="${tomorrow}"]')?.querySelector('.task-row') && document.querySelector('.day-group[data-date="${today}"]')`,
      10000,
      '有任务的日期切走后仍显示',
    );
    record(
      'created-date-stays',
      '新建任务后切回今天，已获得任务的日期继续显示（不再按空日期隐藏）',
      (await visibleDates()).some(
        (g) => g.date === tomorrow && g.ids.includes(dailyNewTask.id) && g.ids.length === 1,
      ),
      JSON.stringify((await visibleDates()).filter((g) => g.date === tomorrow)),
    );

    await evaluate(`document.querySelector('button[aria-label="下一周"]').click()`);
    const nextFirst = shiftIso(firstWeek[0], 7);
    const nextSelected = shiftIso(today, 7);
    await waitFor(
      `document.querySelector('.week-strip__day')?.getAttribute('aria-label').split(' ')[0] === ${JSON.stringify(nextFirst)} && document.querySelector('.day-group[data-date="${nextSelected}"]')`,
      12000,
      '下一周导航',
    );
    const nextWeek = await weekDates();
    record(
      'week-next',
      '点击下一周：顶部仍为完整七天，选中日期和下方日期区域正确联动',
      nextWeek.length === 7 &&
        nextWeek[0] === nextFirst &&
        (await selectedWeekDate()) === nextSelected &&
        nextWeek.includes(linkDateMaybe(nextSelected)),
      JSON.stringify({ nextWeek, selected: await selectedWeekDate() }),
    );
    function linkDateMaybe(value) {
      return value;
    }
    const returned = await clickButtonByText('回到本周');
    await waitFor(
      `document.querySelector('.week-strip__day[aria-pressed="true"]')?.getAttribute('aria-label').split(' ')[0] === ${JSON.stringify(today)} && [...document.querySelectorAll('.week-strip__day')].map((b) => b.getAttribute('aria-label').split(' ')[0]).join(',') === ${JSON.stringify(firstWeek.join(','))}`,
      12000,
      '回到本周',
    );
    record(
      'week-back',
      '点击回到本周恢复本周完整七天并把选中日期和下方区域滚回今天',
      returned === true &&
        sameList(await weekDates(), firstWeek) &&
        (await selectedWeekDate()) === today &&
        (await evaluate(`!!document.querySelector('.day-group[data-date="${today}"]')`)),
      JSON.stringify({ week: await weekDates(), selected: await selectedWeekDate() }),
    );

    await evaluate(`document.querySelector('button[aria-label="展开月历"]').click()`);
    await waitFor(`document.querySelector('.month-calendar')`, 8000, '展开月历');
    const calendar = await evaluate(
      `(() => { const visible = new Set(${JSON.stringify((await visibleDates()).map((g) => g.date))}); const cells = [...document.querySelectorAll('.month-calendar__cell')].map((c) => ({ label: c.getAttribute('aria-label'), date: (c.getAttribute('aria-label') || '').replace(/^选择 /, '').slice(0, 10) })); const chosen = cells.find((c) => !visible.has(c.date) && c.date !== ${JSON.stringify(today)}); if (!chosen) return { cells: cells.length, chosen: null }; const el = cells.findIndex((c) => c.date === chosen.date); document.querySelectorAll('.month-calendar__cell')[el].click(); return { cells: cells.length, chosen }; })()`,
    );
    await waitFor(
      `document.querySelector('.day-group[data-date="${calendar.chosen?.date}"]')`,
      10000,
      '月历选择空日期',
    );
    const calendarSelection = await evaluate(
      `(() => { const g = document.querySelector('.day-group[data-date="${calendar.chosen?.date}"]'); return { cls: g?.className, date: g?.dataset.date, pressed: document.querySelector('.week-strip__day[aria-pressed="true"]')?.getAttribute('aria-label'), monthOpen: Boolean(document.querySelector('.month-calendar')) }; })()`,
    );
    const collapseMonth = await evaluate(
      `(() => { const b = document.querySelector('button[aria-label="收起月历"]'); if (!b) return false; b.click(); return true; })()`,
    );
    await waitFor(`!document.querySelector('.month-calendar')`, 6000, '收起月历');
    await clickButtonByText('回到本周');
    await waitFor(
      `document.querySelector('.week-strip__day[aria-pressed="true"]')?.getAttribute('aria-label').split(' ')[0] === ${JSON.stringify(today)} && !document.querySelector('.day-group[data-date="${calendar.chosen?.date}"]')`,
      12000,
      '月历空日期切回今天后隐藏',
    );
    record(
      'month-calendar',
      '展开月历可选择原本隐藏的空日期；收起月历、回到本周正常，切回后该空日期再次隐藏',
      calendar.cells >= 28 &&
        calendar.chosen?.date &&
        Boolean(calendarSelection.cls?.includes('day-group--empty')) &&
        String(calendarSelection.pressed).startsWith(String(calendar.chosen?.date)) &&
        calendarSelection.monthOpen === true &&
        collapseMonth === true &&
        !(await visibleDates()).some((g) => g.date === calendar.chosen?.date),
      JSON.stringify({ cells: calendar.cells, chosen: calendar.chosen, calendarSelection }),
    );
    await evaluate(
      `(() => { const t = document.querySelector('.schedule-left'); t.scrollTop = 0; return true; })()`,
    );

    // ---------------- 功能二：所属项目关联长期任务 ----------------
    await clickNav('待办任务');
    await waitHeading('待办任务');
    await waitFor(
      `document.querySelectorAll('.status-task-card').length >= 13`,
      12000,
      '待办列表加载',
    );
    await evaluate(`document.querySelector('button[aria-label="快速新建任务"]').click()`);
    await waitFor(modalExpr('新建任务'), 10000, '新建任务弹窗');
    await waitFor(
      `(() => { const m = ${modalExpr('新建任务')}; const i = m?.querySelector('input#longTaskId'); return i && !i.disabled && m.querySelector('input#title'); })()`,
      10000,
      '任务表单加载长期任务选项',
    );
    const openProjectSelect = (title) =>
      evaluate(
        `(() => { const m = ${modalExpr(title)}; const input = m?.querySelector('input#longTaskId'); const sel = input?.closest('.ant-select')?.querySelector('.ant-select-selector'); if (!sel) return false; sel.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, button: 0 })); return true; })()`,
      );
    const optionTexts = () =>
      evaluate(
        `[...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')].map((x) => x.textContent.trim())`,
      );
    const selectedProject = (title) =>
      evaluate(
        `(() => { const m = ${modalExpr(title)}; const input = m?.querySelector('input#longTaskId'); return input?.closest('.ant-select')?.querySelector('.ant-select-selection-item')?.textContent.trim() ?? null; })()`,
      );
    const projectCard = (id) =>
      evaluate(
        `(() => { const c = document.querySelector('.status-task-card[data-task-id="${id}"]'); const p = c?.querySelector('.status-task-card__project'); return p ? { text: p.textContent.trim(), title: p.getAttribute('title'), cls: p.className } : null; })()`,
      );
    const openedProject = await openProjectSelect('新建任务');
    await waitFor(
      `document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option').length === 8`,
      8000,
      '长期任务可选',
    );
    const allOptions = await optionTexts();
    const projectPlaceholder = await evaluate(
      `(() => { const m = ${modalExpr('新建任务')}; const sel = m?.querySelector('input#longTaskId')?.closest('.ant-select'); return sel?.querySelector('.ant-select-selection-placeholder')?.textContent.trim() ?? null; })()`,
    );
    record(
      'project-options',
      '新建任务「所属项目」下拉读取现有 8 个长期任务，显示标题；没有关系前默认不选中',
      openedProject &&
        sameList(sorted(allOptions), sorted(Object.values(longTitles))) &&
        (await selectedProject('新建任务')) === null &&
        projectPlaceholder === '无所属项目',
      JSON.stringify({
        openedProject,
        allOptions,
        selected: await selectedProject('新建任务'),
        projectPlaceholder,
      }),
    );
    const focusedSearch = await evaluate(
      `(() => { const i = document.querySelector('.ant-modal input#longTaskId'); i.focus(); return document.activeElement === i; })()`,
    );
    await typeText('网站改版');
    await waitFor(
      `document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option').length === 1`,
      8000,
      '项目搜索过滤',
    );
    const filtered = await optionTexts();
    record(
      'project-search',
      '所属项目支持按标题输入搜索，关键词只保留匹配项',
      focusedSearch && sameList(filtered, [longTitles.L0]),
      JSON.stringify({ focusedSearch, filtered }),
    );
    await evaluate(
      `(() => { const item = [...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')].find((x) => x.textContent.trim() === ${JSON.stringify(longTitles.L0)}); item.click(); return true; })()`,
    );
    await waitFor(
      `(() => { const m = ${modalExpr('新建任务')}; const input = m?.querySelector('input#longTaskId'); return input?.closest('.ant-select')?.querySelector('.ant-select-selection-item')?.textContent.trim() === ${JSON.stringify(longTitles.L0)}; })()`,
      8000,
      '选择所属项目',
    );
    await modalSetValue('新建任务', 'input#title', titles.uiProject);
    await sleep(180);
    const saveNew = await modalClickButton('新建任务', '保存');
    await waitModalGone('新建任务');
    const created = await waitTaskWhere(
      (task) => task.title === titles.uiProject,
      '界面新建关联项目任务',
    );
    const longAfterCreate = await readStore('longTasks');
    await waitFor(
      `document.querySelector('.status-task-card[data-task-id="${created.id}"]')?.querySelector('.status-task-card__project')?.textContent.includes(${JSON.stringify(longTitles.L0)})`,
      10000,
      '新任务卡片项目标签',
    );
    const cardAfterCreate = await projectCard(created.id);
    record(
      'project-create',
      '新建时选择所属项目：任务只保存 longTaskId，卡片显示低强调度项目名称，不新增/修改长期任务',
      saveNew &&
        created.longTaskId === longIds.L0 &&
        created.projectId === null &&
        created.planDate === null &&
        Array.isArray(longAfterCreate) &&
        longAfterCreate.length === 8 &&
        cardAfterCreate?.text === `项目：${longTitles.L0}` &&
        cardAfterCreate?.title === longTitles.L0,
      JSON.stringify({
        created: {
          id: created.id,
          longTaskId: created.longTaskId,
          projectId: created.projectId,
          planDate: created.planDate,
        },
        card: cardAfterCreate,
        longCount: longAfterCreate.length,
      }),
    );
    await screenshot('v23-04-todo-project-card.png');

    const clickCardAction = (id, label) =>
      evaluate(
        `(() => { const c = document.querySelector('.status-task-card[data-task-id="${id}"]'); const b = c ? [...c.querySelectorAll('button')].find((x) => x.textContent.replace(/\\s+/g, '') === ${JSON.stringify(label)}) : null; if (!b) return false; b.click(); return true; })()`,
      );
    await clickCardAction(created.id, '编辑');
    await waitFor(modalExpr('编辑任务'), 10000, '编辑任务弹窗');
    await waitFor(
      `(() => { const m = ${modalExpr('编辑任务')}; const input = m?.querySelector('input#longTaskId'); return input?.closest('.ant-select')?.querySelector('.ant-select-selection-item')?.textContent.trim() === ${JSON.stringify(longTitles.L0)}; })()`,
      10000,
      '编辑回显已关联项目',
    );
    await openProjectSelect('编辑任务');
    await waitFor(
      `document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option').length === 8`,
      8000,
      '编辑时项目选项',
    );
    await evaluate(
      `(() => { const item = [...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')].find((x) => x.textContent.trim() === ${JSON.stringify(longTitles.L1)}); item.click(); return true; })()`,
    );
    await waitFor(
      `(() => { const m = ${modalExpr('编辑任务')}; const input = m?.querySelector('input#longTaskId'); return input?.closest('.ant-select')?.querySelector('.ant-select-selection-item')?.textContent.trim() === ${JSON.stringify(longTitles.L1)}; })()`,
      8000,
      '更换项目选择',
    );
    const saveChange = await modalClickButton('编辑任务', '保存');
    await waitModalGone('编辑任务');
    const changed = await waitTaskWhere(
      (task) => task.id === created.id && task.longTaskId === longIds.L1,
      '更换所属项目',
    );
    await waitFor(
      `document.querySelector('.status-task-card[data-task-id="${created.id}"]')?.querySelector('.status-task-card__project')?.textContent.includes(${JSON.stringify(longTitles.L1)})`,
      10000,
      '卡片更换项目显示',
    );
    record(
      'project-edit-change',
      '编辑任务自动回显当前项目，可更换为另一个长期任务；保存后数据库及其他卡片同步更新',
      saveChange && changed.longTaskId === longIds.L1 && changed.title === titles.uiProject,
      JSON.stringify({ longTaskId: changed.longTaskId, card: await projectCard(created.id) }),
    );
    await screenshot('v23-05-todo-project-changed.png');

    // 长期任务改名：卡片实时解析最新标题，不更新每日任务副本。
    const newLongTitle = `年度复盘-已更新-${stamp}`;
    await clickNav('长期任务');
    await waitHeading('长期任务');
    await waitFor(`document.querySelectorAll('.long-card').length === 8`, 12000, '长期任务列表');
    const openLongMenu = (title) =>
      evaluate(
        `(() => { const c = [...document.querySelectorAll('.long-card')].find((x) => x.querySelector('.long-card__title')?.textContent.trim() === ${JSON.stringify(title)}); const b = c?.querySelector('button[aria-label="更多操作"]'); if (!b) return false; b.click(); return true; })()`,
      );
    const clickVisibleMenuItem = (label) =>
      evaluate(
        `(() => { const item = [...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); if (!item) return false; item.click(); return true; })()`,
      );
    await openLongMenu(longTitles.L1);
    await waitFor(
      `[...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].some((x) => x.textContent.trim() === '编辑信息')`,
      8000,
      '长期任务操作菜单',
    );
    await clickVisibleMenuItem('编辑信息');
    await waitFor(modalExpr('编辑长期任务'), 10000, '编辑长期任务弹窗');
    await waitFor(`document.querySelector('.ant-modal input[aria-label="长期任务标题"]')`, 8000);
    const setLongTitle = await modalSetValue(
      '编辑长期任务',
      'input[aria-label="长期任务标题"]',
      newLongTitle,
    );
    await sleep(200);
    const saveLong = await modalClickButton('编辑长期任务', '保存');
    await waitModalGone('编辑长期任务');
    const renamed = await waitLongWhere(
      (task) => task.id === longIds.L1 && task.title === newLongTitle,
      '长期任务改名',
    );
    await waitFor(
      `[...document.querySelectorAll('.long-card__title')].some((x) => x.textContent.trim() === ${JSON.stringify(newLongTitle)})`,
      10000,
      '长期任务卡片显示新标题',
    );
    await clickNav('待办任务');
    await waitHeading('待办任务');
    await waitFor(
      `document.querySelector('.status-task-card[data-task-id="${created.id}"]')?.querySelector('.status-task-card__project')?.textContent.trim() === ${JSON.stringify('项目：' + newLongTitle)}`,
      12000,
      '待办卡片实时显示长期任务新名称',
    );
    const todoRenamedCard = await projectCard(created.id);
    const linkedBefore = await readAllTasks();
    const linkedTaskRow = linkedBefore.find((task) => task.id === `v23-${stamp}-tlinked`);
    await clickNav('每日日程');
    await waitHeading('每日日程');
    await waitFor(
      `document.querySelector('.task-row[aria-label=${JSON.stringify('任务 ' + titles.linked)}] .task-row__project')?.textContent.trim() === ${JSON.stringify('项目：' + newLongTitle)}`,
      12000,
      '每日日程卡片显示长期任务新名称',
    );
    const dailyRenamedProject = await evaluate(
      `(() => { const p = document.querySelector('.task-row[aria-label=${JSON.stringify('任务 ' + titles.linked)}] .task-row__project'); return p ? { text: p.textContent.trim(), title: p.getAttribute('title'), cls: p.className } : null; })()`,
    );
    record(
      'project-rename-live',
      '长期任务改名后，待办卡片与每日日程卡片都实时显示最新名称；每日任务只保留原关联 id，没有复制名称',
      setLongTitle === newLongTitle &&
        saveLong &&
        renamed.title === newLongTitle &&
        todoRenamedCard?.text === `项目：${newLongTitle}` &&
        dailyRenamedProject?.text === `项目：${newLongTitle}` &&
        dailyRenamedProject?.title === newLongTitle &&
        linkedTaskRow?.longTaskId === longIds.L1,
      JSON.stringify({
        setLongTitle,
        todoRenamedCard,
        dailyRenamedProject,
        linkedId: linkedTaskRow?.longTaskId,
      }),
    );
    await screenshot('v23-06-daily-project-renamed.png');

    // 软删除 → 不可用提示，不显示旧名称，每日任务仍保留关联 id；恢复 → 自动重新显示最新名称。
    await clickNav('长期任务');
    await waitHeading('长期任务');
    await waitFor(
      `document.querySelectorAll('.long-card').length === 8`,
      12000,
      '删除前长期任务列表',
    );
    await openLongMenu(newLongTitle);
    await waitFor(
      `[...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].some((x) => x.textContent.trim() === '移入回收站')`,
      8000,
      '长期任务删除菜单',
    );
    await clickVisibleMenuItem('移入回收站');
    const deletedLong = await waitLongWhere(
      (task) => task.id === longIds.L1 && task.deletedAt !== null,
      '长期任务软删除',
    );
    await waitFor(
      `![...document.querySelectorAll('.long-card__title')].some((x) => x.textContent.trim() === ${JSON.stringify(newLongTitle)})`,
      12000,
      '已删除长期任务退出列表',
    );
    await clickNav('待办任务');
    await waitHeading('待办任务');
    await waitFor(
      `document.querySelector('.status-task-card[data-task-id="${created.id}"] .status-task-card__project')?.textContent.trim() === '所属项目已删除'`,
      12000,
      '软删除后待办卡片不显示旧名称',
    );
    const todoDeletedProject = await projectCard(created.id);
    const afterDeleteTasks = await readAllTasks();
    const uiTaskAfterDelete = afterDeleteTasks.find((task) => task.id === created.id);
    const linkedAfterDelete = afterDeleteTasks.find((task) => task.id === linkedTaskRow.id);
    record(
      'project-soft-delete',
      '长期任务进入回收站后：相关每日任务保留 longTaskId，卡片显示「所属项目已删除」，不再显示过期名称',
      deletedLong.deletedAt !== null &&
        uiTaskAfterDelete?.longTaskId === longIds.L1 &&
        linkedAfterDelete?.longTaskId === longIds.L1 &&
        todoDeletedProject?.text === '所属项目已删除' &&
        todoDeletedProject?.cls.includes('is-unavailable') === true,
      JSON.stringify({
        deletedAt: deletedLong.deletedAt,
        todoDeletedProject,
        uiTaskLongTaskId: uiTaskAfterDelete?.longTaskId,
        linkedTaskLongTaskId: linkedAfterDelete?.longTaskId,
      }),
    );
    await screenshot('v23-07-todo-project-unavailable.png');

    await evaluate(`document.querySelector('button[aria-label="回收站"]').click()`);
    await waitFor(
      `document.querySelector('.ant-drawer .ant-drawer-content') && document.querySelector('.ant-drawer .ant-drawer-title')?.textContent.trim() === '回收站'`,
      10000,
      '回收站抽屉',
    );
    const openLongTab = await evaluate(
      `(() => { const tab = [...document.querySelectorAll('.ant-drawer .ant-tabs-tab')].find((x) => x.textContent.trim() === '长期任务'); if (!tab) return false; tab.click(); return true; })()`,
    );
    await waitFor(
      `[...document.querySelectorAll('.ant-drawer tbody tr')].some((tr) => tr.textContent.includes(${JSON.stringify(newLongTitle)}))`,
      10000,
      '回收站长期任务页签',
    );
    const restoreClicked = await evaluate(
      `(() => { const row = [...document.querySelectorAll('.ant-drawer tbody tr')].find((tr) => tr.textContent.includes(${JSON.stringify(newLongTitle)})); const btn = row ? [...row.querySelectorAll('button')].find((b) => b.textContent.replace(/\\s+/g, '') === '恢复') : null; if (!btn) return false; btn.click(); return true; })()`,
    );
    const restoredLong = await waitLongWhere(
      (task) => task.id === longIds.L1 && task.deletedAt === null,
      '长期任务恢复',
    );
    await sleep(500);
    await evaluate(`document.querySelector('.ant-drawer .ant-drawer-close')?.click()`);
    await waitFor(`!document.querySelector('.ant-drawer .ant-drawer-content')`, 8000, '关闭回收站');
    await waitFor(
      `document.querySelector('.status-task-card[data-task-id="${created.id}"] .status-task-card__project')?.textContent.trim() === ${JSON.stringify('项目：' + newLongTitle)}`,
      12000,
      '恢复后关联显示重新出现',
    );
    const todoRestoredProject = await projectCard(created.id);
    const tasksAfterRestore = await readAllTasks();
    record(
      'project-restore',
      '回收站恢复长期任务后：待办卡片自动恢复为最新项目名称，每日任务原有关联 id 未变',
      openLongTab &&
        restoreClicked &&
        restoredLong.deletedAt === null &&
        tasksAfterRestore.find((task) => task.id === created.id)?.longTaskId === longIds.L1 &&
        todoRestoredProject?.text === `项目：${newLongTitle}`,
      JSON.stringify({
        openLongTab,
        restoreClicked,
        restored: { title: restoredLong.title, deletedAt: restoredLong.deletedAt },
        todoRestoredProject,
      }),
    );

    await clickNav('每日日程');
    await waitHeading('每日日程');
    await waitFor(
      `document.querySelector('.task-row[aria-label=${JSON.stringify('任务 ' + titles.linked)}] .task-row__project')?.textContent.trim() === ${JSON.stringify('项目：' + newLongTitle)}`,
      12000,
      '每日日程卡片恢复项目显示',
    );
    const dailyRestoredProject = await evaluate(
      `(() => { const p = document.querySelector('.task-row[aria-label=${JSON.stringify('任务 ' + titles.linked)}] .task-row__project'); return p ? { text: p.textContent.trim(), title: p.getAttribute('title'), cls: p.className } : null; })()`,
    );
    record(
      'daily-project-restore',
      '恢复后每日日程卡片也自动显示最新名称，无需刷新或手工重设关联',
      dailyRestoredProject?.text === `项目：${newLongTitle}` &&
        dailyRestoredProject?.title === newLongTitle &&
        dailyRestoredProject?.cls.includes('is-unavailable') === false,
      JSON.stringify(dailyRestoredProject),
    );
    await screenshot('v23-08-daily-project-restored.png');

    // 浏览器刷新后关联仍存在。
    await client.send('Page.reload', { ignoreCache: true });
    await waitFor(
      `location.hash.includes('/daily') && document.querySelector('h1')?.textContent.trim() === '每日日程' && document.querySelectorAll('.day-group').length > 3`,
      25000,
      '刷新后的每日日程',
    );
    const persistedTask = (await readAllTasks()).find((task) => task.id === created.id);
    const persistedSeed = (await readAllTasks()).find((task) => task.id === linkedTaskRow.id);
    await waitFor(
      `document.querySelector('.task-row[aria-label=${JSON.stringify('任务 ' + titles.linked)}] .task-row__project')?.textContent.trim() === ${JSON.stringify('项目：' + newLongTitle)}`,
      12000,
      '刷新后每日任务关联仍显示',
    );
    await clickNav('待办任务');
    await waitHeading('待办任务');
    await waitFor(
      `document.querySelector('.status-task-card[data-task-id="${created.id}"] .status-task-card__project')?.textContent.trim() === ${JSON.stringify('项目：' + newLongTitle)}`,
      12000,
      '刷新后待办任务关联仍显示',
    );
    record(
      'project-reload-persist',
      'Page.reload 后每日任务与旧式任务的 longTaskId 均保留，卡片重新解析长期任务最新名称',
      persistedTask?.longTaskId === longIds.L1 &&
        persistedSeed?.longTaskId === longIds.L1 &&
        (await projectCard(created.id))?.text === `项目：${newLongTitle}`,
      JSON.stringify({
        persisted: { id: persistedTask?.id, longTaskId: persistedTask?.longTaskId },
        seed: persistedSeed?.longTaskId,
        card: await projectCard(created.id),
      }),
    );

    // 清除项目关联。
    await clickCardAction(created.id, '编辑');
    await waitFor(modalExpr('编辑任务'), 10000, '清除关联-编辑弹窗');
    await waitFor(
      `(() => { const m = ${modalExpr('编辑任务')}; const input = m?.querySelector('input#longTaskId'); return input?.closest('.ant-select')?.querySelector('.ant-select-selection-item')?.textContent.trim() === ${JSON.stringify(newLongTitle)}; })()`,
      10000,
      '清除关联前回显',
    );
    const cleared = await evaluate(
      `(() => { const m = ${modalExpr('编辑任务')}; const clear = m?.querySelector('input#longTaskId')?.closest('.ant-select')?.querySelector('.ant-select-clear'); if (!clear) return false; clear.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, button: 0 })); return true; })()`,
    );
    await waitFor(
      `(() => { const m = ${modalExpr('编辑任务')}; const input = m?.querySelector('input#longTaskId'); return !input?.closest('.ant-select')?.querySelector('.ant-select-selection-item'); })()`,
      8000,
      '清除所属项目选择',
    );
    const saveClear = await modalClickButton('编辑任务', '保存');
    await waitModalGone('编辑任务');
    const clearedTask = await waitTaskWhere(
      (task) => task.id === created.id && task.longTaskId === null,
      '清除所属项目保存',
    );
    await waitFor(
      `document.querySelector('.status-task-card[data-task-id="${created.id}"]') && !document.querySelector('.status-task-card[data-task-id="${created.id}"] .status-task-card__project')`,
      10000,
      '清除后卡片不显示空白标签',
    );
    const longAfterClear = await readStore('longTasks');
    record(
      'project-edit-clear',
      '编辑弹窗点击清除图标并保存：任务 longTaskId 变为 null，卡片不显示空项目标签，长期任务及其名称保持不受影响',
      cleared &&
        saveClear &&
        clearedTask.longTaskId === null &&
        clearedTask.title === titles.uiProject &&
        (await projectCard(created.id)) === null &&
        longAfterClear.length === 8 &&
        longAfterClear.find((task) => task.id === longIds.L1)?.title === newLongTitle &&
        longAfterClear.find((task) => task.id === longIds.L1)?.deletedAt === null,
      JSON.stringify({
        cleared,
        saved: { longTaskId: clearedTask.longTaskId, title: clearedTask.title },
        card: await projectCard(created.id),
        longKept: longAfterClear.length,
      }),
    );

    // 旧任务没有 longTaskId 字段也能编辑保存；首次保存时规范为 null。
    const legacyBefore = (await readAllTasks()).find((task) => task.id === `v23-${stamp}-ttodo0`);
    const legacyCardCount = await evaluate(`document.querySelectorAll('.status-task-card').length`);
    await clickCardAction(`v23-${stamp}-ttodo0`, '编辑');
    await waitFor(modalExpr('编辑任务'), 10000, '旧任务编辑弹窗');
    await waitFor(
      `(() => { const m = ${modalExpr('编辑任务')}; const title = m?.querySelector('input#title'); return title && title.value === ${JSON.stringify(`待办清单-01-${stamp}`)}; })()`,
      10000,
      '旧任务回显',
    );
    const legacySelected = await selectedProject('编辑任务');
    const legacyTitleField = await evaluate(
      `(() => { const m = ${modalExpr('编辑任务')}; return m?.querySelector('input#title')?.value ?? null; })()`,
    );
    const legacyNoteSet = await modalSetValue('编辑任务', 'textarea#note', '旧任务编辑后的备注');
    await sleep(150);
    await modalClickButton('编辑任务', '保存');
    await waitModalGone('编辑任务');
    const legacyAfter = await waitTaskWhere(
      (task) => task.id === legacyBefore.id && task.note === '旧任务编辑后的备注',
      '旧任务编辑保存',
    );
    record(
      'legacy-task-compatible',
      '没有 longTaskId 字段的旧任务可正常回显/编辑；无所属项目，首次保存只新增规范化的 longTaskId:null',
      !Object.prototype.hasOwnProperty.call(legacyBefore, 'longTaskId') &&
        legacySelected === null &&
        legacyTitleField === legacyBefore.title &&
        legacyAfter.longTaskId === null &&
        legacyAfter.title === legacyBefore.title &&
        legacyAfter.status === legacyBefore.status &&
        legacyAfter.planDate === legacyBefore.planDate &&
        legacyAfter.note === '旧任务编辑后的备注' &&
        legacyNoteSet === '旧任务编辑后的备注' &&
        (await evaluate(`document.querySelectorAll('.status-task-card').length`)) ===
          legacyCardCount,
      JSON.stringify({
        beforeHasField: Object.prototype.hasOwnProperty.call(legacyBefore, 'longTaskId'),
        legacySelected,
        after: {
          longTaskId: legacyAfter.longTaskId,
          status: legacyAfter.status,
          planDate: legacyAfter.planDate,
          note: legacyAfter.note,
        },
      }),
    );

    // ---------------- 功能三：五页面快速滚动 ----------------
    const scrollInfo = () =>
      evaluate(
        `(() => {
          const daily = document.querySelector('h1')?.textContent.trim() === '每日日程';
          const internal = daily ? document.querySelector('.schedule-left') : null;
          const preferredScrollable = internal && internal.scrollHeight > internal.clientHeight + 1;
          const target = preferredScrollable ? internal : (document.scrollingElement || document.documentElement);
          const max = Math.max(0, target.scrollHeight - target.clientHeight);
          const buttons = [...document.querySelectorAll('.quick-scroll button')].map((b) => b.getAttribute('aria-label'));
          const rect = document.querySelector('.quick-scroll')?.getBoundingClientRect();
          return { kind: preferredScrollable ? 'daily-internal' : 'document', scrollTop: target.scrollTop, clientHeight: target.clientHeight, scrollHeight: target.scrollHeight, max, atTop: target.scrollTop <= 1, atBottom: target.scrollTop >= max - 1, buttons, groupRect: rect ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height } : null, windowY: window.scrollY, dailyTop: internal?.scrollTop ?? null };
        })()`,
      );
    const setScrollFraction = (fraction) =>
      evaluate(
        `(() => {
          const daily = document.querySelector('h1')?.textContent.trim() === '每日日程';
          const internal = daily ? document.querySelector('.schedule-left') : null;
          const preferredScrollable = internal && internal.scrollHeight > internal.clientHeight + 1;
          const target = preferredScrollable ? internal : (document.scrollingElement || document.documentElement);
          const max = Math.max(0, target.scrollHeight - target.clientHeight);
          const top = Math.max(0, Math.min(max, Math.floor(max * ${Number(fraction)})));
          target.scrollTop = top;
          target.dispatchEvent(new Event('scroll', { bubbles: true }));
          return { top, max, kind: preferredScrollable ? 'internal' : 'document' };
        })()`,
      );
    const waitButtons = (expected, timeout = 8000, label = '') => {
      const target = sorted(expected);
      return waitFor(
        `(() => { const labels = [...document.querySelectorAll('.quick-scroll button')].map((b) => b.getAttribute('aria-label')).sort(); return JSON.stringify(labels) === ${JSON.stringify(JSON.stringify(target))}; })()`,
        timeout,
        label || `滚动按钮 ${expected.join('/')}`,
      );
    };
    const pages = [
      { nav: '每日日程', heading: '每日日程', kind: 'daily-internal' },
      { nav: '待办任务', heading: '待办任务', kind: 'document' },
      { nav: '进行中', heading: '进行中', kind: 'document' },
      { nav: '已完成任务', heading: '已完成任务', kind: 'document' },
      { nav: '长期任务', heading: '长期任务', kind: 'document' },
    ];
    for (const page of pages) {
      await clickNav(page.nav);
      await waitHeading(page.heading);
      await waitFor(
        `document.querySelector('.quick-scroll')`,
        10000,
        '快速滚动组件 ' + page.heading,
      );
      await sleep(300);
      await setScrollFraction(0);
      await waitButtons(['前往底部'], 8000, page.heading + ' 顶部按钮');
      const topInfo = await scrollInfo();
      await setScrollFraction(0.5);
      await waitButtons(['前往底部', '返回顶部'], 8000, page.heading + ' 中部按钮');
      const midInfo = await scrollInfo();
      const clickDir = (label) =>
        evaluate(
          `(() => {
            const daily = document.querySelector('h1')?.textContent.trim() === '每日日程';
            const internal = daily ? document.querySelector('.schedule-left') : null;
            const target = internal && internal.scrollHeight > internal.clientHeight + 1 ? internal : (document.scrollingElement || document.documentElement);
            if (!target.__v23OriginalScrollTo) {
              target.__v23OriginalScrollTo = target.scrollTo.bind(target);
              target.scrollTo = (options) => {
                window.__v23Behaviors = window.__v23Behaviors || [];
                window.__v23Behaviors.push(options && options.behavior ? options.behavior : 'auto');
                return target.__v23OriginalScrollTo(options);
              };
            }
            window.__v23Behaviors = [];
            const b = [...document.querySelectorAll('.quick-scroll button')].find((x) => x.getAttribute('aria-label') === ${JSON.stringify(label)});
            if (!b) return false;
            b.click();
            return true;
          })()`,
        );
      const clickBottom = await clickDir('前往底部');
      await waitFor(
        `(() => {
          const daily = document.querySelector('h1')?.textContent.trim() === '每日日程';
          const internal = daily ? document.querySelector('.schedule-left') : null;
          const target = internal && internal.scrollHeight > internal.clientHeight + 1 ? internal : (document.scrollingElement || document.documentElement);
          const max = Math.max(0, target.scrollHeight - target.clientHeight);
          const labels = [...document.querySelectorAll('.quick-scroll button')].map((b) => b.getAttribute('aria-label'));
          return target.scrollTop >= max - 2 && labels.length === 1 && labels[0] === '返回顶部' && (window.__v23Behaviors || []).length > 0;
        })()`,
        10000,
        page.heading + ' 平滑滚动到底部并隐藏前往底部',
      );
      const bottomInfo = await scrollInfo();
      const bottomBehaviors = await evaluate(`window.__v23Behaviors || []`);
      const clickTop = await clickDir('返回顶部');
      await sleep(1400);
      await waitFor(
        `(() => {
          const daily = document.querySelector('h1')?.textContent.trim() === '每日日程';
          const internal = daily ? document.querySelector('.schedule-left') : null;
          const target = internal && internal.scrollHeight > internal.clientHeight + 1 ? internal : (document.scrollingElement || document.documentElement);
          const labels = [...document.querySelectorAll('.quick-scroll button')].map((b) => b.getAttribute('aria-label'));
          return target.scrollTop <= 1 && labels.length === 1 && labels[0] === '前往底部' && (window.__v23Behaviors || []).length > 0;
        })()`,
        10000,
        page.heading + ' 平滑滚动到顶部并隐藏返回顶部',
      );
      const topBehaviors = await evaluate(`window.__v23Behaviors || []`);
      record(
        `scroll-${page.heading}`,
        `${page.heading}：滚动 ${topInfo.kind}；顶部只显示前往底部、中部显示两个、底部只显示返回顶部；点击平滑到达两端`,
        topInfo.kind === page.kind &&
          topInfo.max > 20 &&
          sameList(sorted(topInfo.buttons), ['前往底部']) &&
          sameList(sorted(midInfo.buttons), ['前往底部', '返回顶部']) &&
          midInfo.scrollTop > 1 &&
          bottomInfo.atBottom &&
          bottomInfo.atTop === false &&
          bottomInfo.scrollTop >= midInfo.scrollTop &&
          sameList(sorted(bottomInfo.buttons), ['返回顶部']) &&
          topBehaviors.length > 0 &&
          topBehaviors.every((behavior) => behavior === 'smooth') &&
          bottomBehaviors.length > 0 &&
          bottomBehaviors.every((behavior) => behavior === 'smooth') &&
          clickBottom &&
          clickTop,
        JSON.stringify({
          kind: topInfo.kind,
          max: topInfo.max,
          topButtons: topInfo.buttons,
          midButtons: midInfo.buttons,
          midTop: midInfo.scrollTop,
          bottomButtons: bottomInfo.buttons,
          bottomTop: bottomInfo.scrollTop,
          topBehaviors,
          bottomBehaviors,
        }),
      );
    }

    // 路由切换：先从待办滚动到底部，再点侧栏到每日日程；不能用旧的“到底”状态。
    await clickNav('待办任务');
    await waitHeading('待办任务');
    await setScrollFraction(1);
    await waitButtons(['返回顶部'], 8000, '待办底部');
    const beforeSwitch = await scrollInfo();
    await clickNav('每日日程');
    await waitHeading('每日日程');
    await waitFor(`document.querySelector('.schedule-left')`, 10000);
    await waitButtons(['前往底部'], 10000, '切换后每日日程顶部状态');
    const afterSwitch = await scrollInfo();
    record(
      'scroll-route-switch',
      '路由切换后重新读取实际滚动容器：待办滚到底后切到每日日程，按钮反映每日日程内部容器在顶部，而非沿用旧页面的到底状态',
      beforeSwitch.kind === 'document' &&
        beforeSwitch.atBottom &&
        sameList(sorted(beforeSwitch.buttons), ['返回顶部']) &&
        afterSwitch.kind === 'daily-internal' &&
        afterSwitch.atTop &&
        afterSwitch.max > 20 &&
        sameList(sorted(afterSwitch.buttons), ['前往底部']),
      JSON.stringify({ beforeSwitch, afterSwitch }),
    );
    await screenshot('v23-09-daily-scroll-top.png');

    // 内容动态增长：待办到底后才新增一张卡；滚动位置未动但高度变大，应立即重新出现“前往底部”。
    await clickNav('待办任务');
    await waitHeading('待办任务');
    await setScrollFraction(1);
    await waitButtons(['返回顶部'], 8000, '动态新增前待办底部');
    const beforeDynamic = await scrollInfo();
    await evaluate(`document.querySelector('button[aria-label="快速新建任务"]').click()`);
    await waitFor(modalExpr('新建任务'), 10000, '动态任务新建弹窗');
    await waitFor(
      `document.querySelector('.ant-modal input#title') && !document.querySelector('.ant-modal input#longTaskId')?.disabled`,
      10000,
    );
    await modalSetValue('新建任务', 'input#title', titles.dynamic);
    await sleep(180);
    const saveDynamic = await modalClickButton('新建任务', '保存');
    await waitModalGone('新建任务');
    const dynamicTask = await waitTaskWhere(
      (task) => task.title === titles.dynamic,
      '动态新增任务',
    );
    await waitFor(
      `document.querySelector('.status-task-card[data-task-id="${dynamicTask.id}"]')`,
      10000,
      '动态新增卡片出现',
    );
    await waitFor(
      `(() => { const labels = [...document.querySelectorAll('.quick-scroll button')].map((b) => b.getAttribute('aria-label')); return labels.length === 2 && labels.includes('返回顶部') && labels.includes('前往底部'); })()`,
      10000,
      '内容增长后出现前往底部',
    );
    const afterDynamic = await scrollInfo();
    record(
      'scroll-dynamic-content',
      '待办页停在原底部后新增任务，内容高度增长：不滚动也立即重新显示两个按钮，可再次前往新的底部',
      saveDynamic &&
        dynamicTask.longTaskId === null &&
        dynamicTask.planDate === null &&
        beforeDynamic.atBottom &&
        afterDynamic.scrollHeight > beforeDynamic.scrollHeight &&
        afterDynamic.scrollTop === beforeDynamic.scrollTop &&
        sameList(sorted(afterDynamic.buttons), sorted(['返回顶部', '前往底部'])),
      JSON.stringify({
        beforeDynamic,
        afterDynamic,
        dynamicTask: {
          id: dynamicTask.id,
          longTaskId: dynamicTask.longTaskId,
          planDate: dynamicTask.planDate,
        },
      }),
    );
    await screenshot('v23-10-todo-scroll-dynamic.png');

    // prefers-reduced-motion: reduce -> scrollTo 使用 auto，而非平滑动画。
    await client.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    const reducedQuery = await evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`);
    await setScrollFraction(0.5);
    await waitButtons(['前往底部', '返回顶部'], 8000, '减少动态效果中部');
    await evaluate(
      `(() => { const t = document.scrollingElement || document.documentElement; window.__v23Behaviors = []; const b = document.querySelector('.quick-scroll button[aria-label="前往底部"]'); b.click(); return true; })()`,
    );
    await waitFor(
      `(() => { const t = document.scrollingElement || document.documentElement; const max = Math.max(0, t.scrollHeight - t.clientHeight); const labels = [...document.querySelectorAll('.quick-scroll button')].map((b) => b.getAttribute('aria-label')); return t.scrollTop >= max - 2 && labels.length === 1 && labels[0] === '返回顶部'; })()`,
      6000,
      '减少动态效果滚动到底部',
    );
    const reducedBehaviors = await evaluate(`window.__v23Behaviors || []`);
    record(
      'scroll-reduced-motion',
      '系统开启 prefers-reduced-motion: reduce 时，点击按钮使用即时滚动（behavior:auto），仍能到达并更新按钮',
      reducedQuery === true &&
        reducedBehaviors.length > 0 &&
        reducedBehaviors.every((behavior) => behavior === 'auto'),
      JSON.stringify({ reducedQuery, reducedBehaviors }),
    );
    await client.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
    });

    // 480px 窄屏：五页中部均显示两个按钮，且不与卡片、按钮、输入框、页脚等关键内容相交。
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 480,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const narrow = [];
    for (const page of pages) {
      await clickNav(page.nav);
      await waitHeading(page.heading);
      await waitFor(`document.querySelector('.quick-scroll')`, 8000, '窄屏 ' + page.heading);
      const readySelector =
        page.heading === '每日日程'
          ? '.day-group'
          : page.heading === '长期任务'
            ? '.long-card'
            : '.status-task-card';
      await waitFor(
        `document.querySelector(${JSON.stringify(readySelector)})`,
        12000,
        '窄屏内容就绪 ' + page.heading,
      );
      await setScrollFraction(0.35);
      await waitButtons(['前往底部', '返回顶部'], 8000, '窄屏中部按钮 ' + page.heading);
      const geometry = await evaluate(
        `(() => {
          const g = document.querySelector('.quick-scroll')?.getBoundingClientRect();
          if (!g) return { error: 'no quick-scroll' };
          const intersects = (r) => r.width > 0 && r.height > 0 && r.right > g.left && r.left < g.right && r.bottom > g.top && r.top < g.bottom;
          const candidates = [...document.querySelectorAll('.app-content article, .app-content .task-row, .app-content .status-task-card, .app-content .long-card, .app-content .schedule-left, .app-content button, .app-content input, .app-content textarea, .app-content .ant-select-selector, .app-content a, .app-footer')].filter((el) => !el.closest('.quick-scroll') && !el.closest('.ant-select-dropdown'));
          const overlaps = candidates.filter((el) => { const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden') return false; return intersects(el.getBoundingClientRect()); }).map((el) => ({ tag: el.tagName, cls: String(el.className).slice(0, 80), text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 40), rect: el.getBoundingClientRect().toJSON() }));
          return { viewport: { w: innerWidth, h: innerHeight }, scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth, buttons: [...document.querySelectorAll('.quick-scroll button')].map((b) => b.getAttribute('aria-label')), groupRect: g.toJSON(), overlaps };
        })()`,
      );
      narrow.push({ page: page.heading, ...geometry });
      if (page.heading === '每日日程') await screenshot('v23-11-narrow-daily.png');
      if (page.heading === '待办任务') await screenshot('v23-12-narrow-todo.png');
    }
    record(
      'scroll-narrow-layout',
      '480×900 窄屏五个页面均显示两个快速滚动按钮，页面无横向溢出，按钮与卡片/编辑入口/输入框/页脚均不相交',
      narrow.length === 5 &&
        narrow.every(
          (row) =>
            row.buttons?.length === 2 &&
            row.overlaps?.length === 0 &&
            row.scrollWidth <= row.clientWidth + 1 &&
            row.groupRect?.right <= row.viewport?.w &&
            row.groupRect?.left >= 0,
        ),
      JSON.stringify(
        narrow.map((row) => ({
          page: row.page,
          buttons: row.buttons,
          overlapCount: row.overlaps?.length ?? -1,
          overlaps: row.overlaps?.slice(0, 3),
          groupRect: row.groupRect,
          scrollWidth: row.scrollWidth,
          clientWidth: row.clientWidth,
          viewport: row.viewport,
        })),
      ),
    );
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    await clickNav('每日日程');
    await waitHeading('每日日程');
    await setScrollFraction(0);
    await waitButtons(['前往底部'], 8000, '最终每日日程顶部');
    await screenshot('v23-13-daily-final.png');

    const schema = await readSchema();
    record(
      'schema',
      'Dexie 仍为 version 20 / 11 张表；V2.3 只新增非索引的可选 longTaskId 字段，没有重建或清空数据库',
      schema?.version === 20 &&
        Array.isArray(schema.stores) &&
        schema.stores.length === 11 &&
        (await readAllTasks()).every(
          (task) => typeof task.id === 'string' && typeof task.title === 'string',
        ),
      JSON.stringify(schema),
    );

    const externalRequests = client.requests.filter(
      (requestUrl) => !requestUrl.startsWith('file:') && requestUrl !== 'about:blank',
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
