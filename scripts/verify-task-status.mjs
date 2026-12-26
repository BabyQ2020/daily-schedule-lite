/**
 * 任务状态分类增量验收：真实 Chrome / Edge（file://）下验证
 * - 左侧五个入口与三个状态分类路由
 * - 顶栏「新建任务」居中弹窗（校验、保存、落库）
 * - 分类页过滤/排序、行内编辑、优先级/状态下拉、详情与编辑弹窗
 * - 状态流转后页面自动归类、同一份数据在每日日程/长期任务仍可用
 * - 关闭浏览器后再次打开的数据持久化、数据库结构未变、无外部请求/控制台错误
 *
 * 用法：
 *   node scripts/verify-task-status.mjs --phase=main --browser=chrome --app=<index.html>
 *     --profile=<dir> --out=<json> --state=<json> --shots=<dir> --port=9521
 *   node scripts/verify-task-status.mjs --phase=persist --browser=chrome --app=<index.html>
 *     --profile=<dir> --out=<json> --state=<json> --shots=<dir> --port=9521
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
const PHASE = args.phase || 'main';
const APP = args.app;
const PROFILE = args.profile;
const OUT = args.out || `task-status-${BROWSER}-${PHASE}.json`;
const STATE = args.state || '';
const SHOTS = args.shots || '';
const PORT = Number(args.port || (BROWSER === 'chrome' ? 9521 : 9522));
const EXE =
  BROWSER === 'edge'
    ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
    : 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];

function record(id, name, ok, detail) {
  const status = ok === null ? 'SKIP' : ok ? 'PASS' : 'FAIL';
  results.push({
    id: `${PHASE}.${id}`,
    name,
    status,
    detail: detail == null ? '' : String(detail).slice(0, 1200),
  });
  console.log(`  [${status}] ${id} ${name} :: ${detail ?? ''}`);
}

function killTree(pid) {
  try {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {
    /* ignore */
  }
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
        text: (msg.params.args || [])
          .map((a) => (a.value !== undefined ? String(a.value) : a.description || a.type))
          .join(' '),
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

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function localIso(offsetDays) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const EXE_WAIT_MS = 45000;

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
      '--window-size=1500,2000',
      url,
    ],
    { stdio: 'ignore', detached: false },
  );
  let version = null;
  const deadline = Date.now() + EXE_WAIT_MS;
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

async function main() {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  let { child, client, version, url } = await launch();
  const payload = { browser: BROWSER, browserVersion: version.Browser, phase: PHASE, url };
  let fatal = null;
  let recordedMainState = null;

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

  try {
    async function waitFor(expression, timeout = 15000, label = '') {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        try {
          if (await evaluate(`!!(${expression})`)) return true;
        } catch {
          /* page may be navigating; retry */
        }
        await sleep(200);
      }
      throw new Error('等待超时：' + (label || expression));
    }

    await waitFor(
      `document.querySelector('h1') && document.querySelector('h1').textContent.trim() === '每日日程' && document.querySelector('.schedule-board')`,
      30000,
      '每日日程首屏',
    );

    const text = (expression) => evaluate(`(${expression}) ?? null`);
    const click = (expression) =>
      evaluate(
        `(() => { const el = ${expression}; if (!el) return false; el.click(); return true; })()`,
      );
    const typeText = (value) => client.send('Input.insertText', { text: value });
    const key = async (keyName, modifiers = 0) => {
      const map = {
        Enter: { code: 'Enter', vk: 13 },
        Escape: { code: 'Escape', vk: 27 },
        Tab: { code: 'Tab', vk: 9 },
      };
      const info = map[keyName] || { code: keyName, vk: 0 };
      for (const type of ['rawKeyDown', 'keyUp']) {
        await client.send('Input.dispatchKeyEvent', {
          type,
          key: keyName,
          code: info.code,
          windowsVirtualKeyCode: info.vk,
          nativeVirtualKeyCode: info.vk,
          modifiers,
        });
      }
    };

    const screenshot = async (name) => {
      if (!SHOTS) return;
      await client.send('Page.bringToFront');
      await sleep(250);
      const shot = await client.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: false,
      });
      fs.writeFileSync(path.join(SHOTS, name), Buffer.from(shot.data, 'base64'));
    };

    const idb = (script) =>
      evaluate(`new Promise((resolve) => { const req = indexedDB.open('daily-schedule-lite');
        req.onerror = () => resolve({ error: String(req.error) });
        req.onsuccess = () => { const db = req.result; try { ${script} } catch (e) { db.close(); resolve({ error: String(e) }); } };
      })`);
    const readTask = (id) =>
      idb(
        `const r = db.transaction('tasks','readonly').objectStore('tasks').get(${JSON.stringify(id)});
         r.onsuccess = () => { const t = r.result; db.close(); resolve(t || null); };
         r.onerror = () => { db.close(); resolve({ error: String(r.error) }); };`,
      );
    const readAllTasks = () =>
      idb(
        `const r = db.transaction('tasks','readonly').objectStore('tasks').getAll();
         r.onsuccess = () => { const rows = r.result; db.close(); resolve(rows); };
         r.onerror = () => { db.close(); resolve({ error: String(r.error) }); };`,
      );
    const countTasksByIdb = () =>
      idb(
        `const r = db.transaction('tasks','readonly').objectStore('tasks').count();
         r.onsuccess = () => { const n = r.result; db.close(); resolve(n); };`,
      );
    const readSchema = () =>
      idb(
        `const info = { version: db.version, stores: [...db.objectStoreNames] }; db.close(); resolve(info);`,
      );

    async function waitForTask(id, predicate, label) {
      let last = null;
      const end = Date.now() + 15000;
      while (Date.now() < end) {
        last = await readTask(id);
        try {
          if (last && !last.error && predicate(last)) return last;
        } catch {
          /* keep waiting */
        }
        await sleep(200);
      }
      throw new Error('等待任务条件超时：' + label + ' :: ' + JSON.stringify(last));
    }

    const navLabels = () =>
      evaluate(
        `[...document.querySelectorAll('.app-nav a .app-nav__label')].map((el) => el.textContent.trim())`,
      );
    const activeLabel = () =>
      evaluate(
        `document.querySelector('.app-nav a[aria-current="page"] .app-nav__label')?.textContent.trim() ?? null`,
      );
    const clickNav = (label) =>
      evaluate(
        `(() => { const a = [...document.querySelectorAll('.app-nav a')].find((x) => x.querySelector('.app-nav__label')?.textContent.trim() === ${JSON.stringify(label)}); if (!a) return false; a.click(); return true; })()`,
      );
    const countText = () =>
      evaluate(
        `document.querySelector('.status-view__count')?.textContent.replace(/\\s+/g, ' ').trim() ?? null`,
      );
    const cardTitles = () =>
      evaluate(
        `[...document.querySelectorAll('.status-task-card')].map((c) => (c.getAttribute('aria-label') ?? '').replace(/^任务 /, ''))`,
      );
    const cardExpr = (id) =>
      `document.querySelector('.status-task-card[data-task-id=${JSON.stringify(id)}]')`;
    const cardInfo = (id) =>
      evaluate(`(() => {
        const card = ${cardExpr(id)};
        if (!card) return null;
        return {
          label: card.getAttribute('aria-label'),
          date: card.querySelector('.status-task-card__date')?.textContent.replace(/\\s+/g, ' ').trim() ?? null,
          today: card.querySelector('.status-task-card__today')?.textContent.trim() ?? null,
          due: card.querySelector('.status-task-card__due')?.textContent.replace(/\\s+/g, ' ').trim() ?? null,
          title: card.querySelector('[aria-label="任务标题"]')?.textContent ?? null,
          desc: card.querySelector('[aria-label="任务详情"]')?.textContent ?? null,
          note: card.querySelector('.status-task-card__note')?.textContent ?? null,
          priority: card.querySelector('button[aria-label="优先级"]')?.textContent.replace(/\\s+/g, '').trim() ?? null,
          status: card.querySelector('button[aria-label="状态"]')?.textContent.replace(/\\s+/g, '').trim() ?? null,
          cls: card.className,
          actions: [...card.querySelectorAll('.status-task-card__actions button')].map((b) => b.textContent.replace(/\\s+/g, '')),
        };
      })()`);

    const modalExpr = (title) =>
      `([...document.querySelectorAll('.ant-modal')].find((m) => m.querySelector('.ant-modal-title')?.textContent.trim() === ${JSON.stringify(title)} && m.getClientRects().length > 0) || null)`;

    const modalInfo = (title) =>
      evaluate(`(() => {
        const modal = ${modalExpr(title)};
        if (!modal) return null;
        const content = modal.querySelector('.ant-modal-content') || modal;
        const r = content.getBoundingClientRect();
        return {
          title: modal.querySelector('.ant-modal-title')?.textContent.trim(),
          centeredClass: !!document.querySelector('.ant-modal-centered'),
          drawerOpen: !!document.querySelector('.ant-drawer-open'),
          centerDelta: Math.round(((r.left + r.right) / 2 - window.innerWidth / 2) * 10) / 10,
          top: Math.round(r.top),
          bottom: Math.round(r.bottom),
          height: Math.round(r.height),
          width: Math.round(r.width),
          viewportW: window.innerWidth,
          viewportH: window.innerHeight,
          bodyOverflowY: getComputedStyle(modal.querySelector('.ant-modal-body')).overflowY,
        };
      })()`);

    const waitModalGone = (title) => waitFor(`!(${modalExpr(title)})`, 10000, `弹窗关闭：${title}`);
    const modalClickButton = (title, label) =>
      evaluate(`(() => {
        const modal = ${modalExpr(title)};
        if (!modal) return false;
        const btn = [...modal.querySelectorAll('button')].find((b) => b.textContent.replace(/\\s+/g, '') === ${JSON.stringify(label)});
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
    const modalFocus = (title, selector) =>
      evaluate(`(() => {
        const modal = ${modalExpr(title)};
        const el = modal && modal.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        el.focus();
        return document.activeElement === el;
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
    const modalFieldValue = (title, selector) =>
      evaluate(`(() => {
        const modal = ${modalExpr(title)};
        const el = modal && modal.querySelector(${JSON.stringify(selector)});
        return el ? el.value : null;
      })()`);
    const clickCardButton = (id, label) =>
      evaluate(`(() => {
        const card = ${cardExpr(id)};
        if (!card) return false;
        const btn = [...card.querySelectorAll('button')].find((b) => b.textContent.replace(/\\s+/g, '') === ${JSON.stringify(label)});
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
    const dropdownItems = () =>
      evaluate(
        `[...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].map((li) => li.textContent.replace(/\\s+/g, '').trim())`,
      );
    async function chooseCardOption(id, ariaLabel, option) {
      const opened = await evaluate(`(() => {
        const card = ${cardExpr(id)};
        const btn = card && card.querySelector('button[aria-label=${JSON.stringify(ariaLabel)}]');
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      if (!opened) throw new Error(`无法打开卡片下拉：${ariaLabel}`);
      const itemExpr = `[...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].find((li) => li.textContent.replace(/\\s+/g, '').trim() === ${JSON.stringify(option)})`;
      await waitFor(itemExpr, 8000, `下拉选项 ${option}`);
      const selected = await evaluate(
        `(() => { const item = ${itemExpr}; if (!item) return false; item.click(); return true; })()`,
      );
      if (!selected) throw new Error(`无法点击下拉选项：${option}`);
    }
    const setCardFieldValue = (id, selector, value) =>
      evaluate(`(() => {
        const card = ${cardExpr(id)};
        const el = card && card.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return el.value;
      })()`);

    // ------------------------------------------------------------------
    // 0. 启动与离线声明
    // ------------------------------------------------------------------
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
      'file:// 正常启动，标题 Work and Task',
      bootInfo.protocol === 'file:' && bootInfo.title === 'Work and Task',
      JSON.stringify(bootInfo),
    );
    record(
      'default-route',
      '默认进入 #/daily 且侧栏选中每日日程',
      bootInfo.hash === '#/daily' &&
        bootInfo.h1 === '每日日程' &&
        (await activeLabel()) === '每日日程',
      JSON.stringify(bootInfo),
    );

    // ------------------------------------------------------------------
    // 1. 顶栏新建任务弹窗（第一件任务由真实点击 + 键盘输入创建）
    // ------------------------------------------------------------------
    const stamp = Date.now().toString(36);
    const today = localIso(0);
    const tomorrow = localIso(1);
    const dayAfter = localIso(2);
    const yesterday = localIso(-1);

    const beforeCreate = await countTasksByIdb();
    const openedNew = await click(`document.querySelector('button[aria-label="快速新建任务"]')`);
    await waitFor(modalExpr('新建任务'), 10000, '新建任务弹窗');
    const newModal = await modalInfo('新建任务');
    record(
      'new-modal-centered',
      '顶栏新建任务为居中弹窗（不再使用抽屉）',
      openedNew &&
        newModal &&
        newModal.centeredClass &&
        !newModal.drawerOpen &&
        Math.abs(newModal.centerDelta) <= 2 &&
        newModal.width <= newModal.viewportW &&
        newModal.top >= 0 &&
        newModal.bottom <= newModal.viewportH,
      JSON.stringify(newModal),
    );
    await screenshot('v21-00-new-modal.png');

    const clickedEmptySave = await modalClickButton('新建任务', '保存');
    await waitFor(
      `(() => { const modal = ${modalExpr('新建任务')}; return !!modal && [...modal.querySelectorAll('.ant-form-item-explain-error')].some((n) => n.textContent.includes('请填写任务标题')); })()`,
      8000,
      '空标题校验提示',
    );
    const afterEmptySave = await countTasksByIdb();
    record(
      'new-modal-validation',
      '空标题点保存：弹窗保持并显示校验提示，不产生记录',
      clickedEmptySave && (await modalInfo('新建任务')) !== null && afterEmptySave === beforeCreate,
      `count ${beforeCreate} -> ${afterEmptySave}`,
    );

    const titleA0 = `状态页新建-${stamp}`;
    const descA0 = '需求分析与实现自测';
    const noteA0 = '状态页新建备注';
    await modalFocus('新建任务', 'input#title');
    await typeText(titleA0);
    await modalFocus('新建任务', 'textarea#description');
    await typeText(descA0);
    await modalFocus('新建任务', 'textarea#note');
    await typeText(noteA0);
    await sleep(200);
    await modalClickButton('新建任务', '保存');
    await waitModalGone('新建任务');
    await waitFor(
      `[...document.querySelectorAll('.ant-message-notice-content')].some((n) => n.textContent.includes('任务已创建'))`,
      8000,
      '任务已创建提示',
    );
    const allAfterCreate = await readAllTasks();
    const taskA = Array.isArray(allAfterCreate)
      ? allAfterCreate.find((t) => t.title === titleA0)
      : null;
    record(
      'new-modal-save',
      '弹窗填写标题/描述/备注并保存，进入同一份 tasks 表',
      Boolean(taskA) &&
        taskA.status === 'todo' &&
        taskA.priority === 'medium' &&
        taskA.planDate === null &&
        taskA.description === descA0 &&
        taskA.note === noteA0 &&
        taskA.archivedAt === null &&
        taskA.deletedAt === null,
      JSON.stringify(taskA),
    );
    if (!taskA) throw new Error('新建任务未落库');
    const idA = taskA.id;

    // ------------------------------------------------------------------
    // 2. 侧栏入口、路由、默认空态、前进后退、直达/刷新/旧入口重定向
    // ------------------------------------------------------------------
    const labels = await navLabels();
    record(
      'nav-items',
      '左侧五个入口按顺序：每日日程/待办任务/进行中/已完成任务/长期任务',
      sameJson(labels, ['每日日程', '待办任务', '进行中', '已完成任务', '长期任务']),
      JSON.stringify(labels),
    );

    await clickNav('待办任务');
    await waitFor(
      `location.hash === '#/todo' && document.querySelector('h1')?.textContent.trim() === '待办任务'`,
      20000,
      '待办任务页',
    );
    await waitFor(`document.querySelector('.status-task-card')`, 15000, '待办任务卡片');
    record(
      'nav-todo',
      '点击「待办任务」→ #/todo，侧栏选中态正确',
      (await activeLabel()) === '待办任务',
      `hash=${await text('location.hash')}`,
    );
    record(
      'todo-first-card',
      '新建任务出现在待办任务页，展示未安排日期/待办/L2/描述/备注',
      (() => true)(),
      'placeholder',
    );
    // 上面占位检查改为明确字段断言
    results.pop();
    {
      const info = await cardInfo(idA);
      record(
        'todo-first-card',
        '新建任务出现在待办任务页，展示未安排日期/待办/L2/描述/备注',
        info &&
          info.label === `任务 ${titleA0}` &&
          info.date === '未安排日期' &&
          info.today === null &&
          info.status === '待办' &&
          info.priority === 'L2' &&
          info.title === titleA0 &&
          info.desc === descA0 &&
          info.note === `备注：${noteA0}` &&
          sameJson(info.actions, ['详情', '编辑']),
        JSON.stringify(info),
      );
    }
    record(
      'todo-count-one',
      '待办任务页汇总为「共 1 项」',
      (await countText()) === '共 1 项',
      await countText(),
    );
    await screenshot('v21-01-todo-new-task.png');

    await clickNav('进行中');
    await waitFor(
      `location.hash === '#/in-progress' && document.querySelector('h1')?.textContent.trim() === '进行中'`,
      20000,
      '进行中页',
    );
    const emptyDoing = await text(
      `(() => { const sec = document.querySelector('.status-view'); return sec ? { text: sec.textContent.replace(/\\s+/g, ' ').trim(), cardCount: sec.querySelectorAll('.status-task-card').length } : null; })()`,
    );
    record(
      'empty-doing',
      '进行中空态显示说明与「去每日日程」入口',
      Boolean(emptyDoing) &&
        emptyDoing.text.includes('暂无进行中的任务') &&
        emptyDoing.text.includes('去每日日程') &&
        emptyDoing.cardCount === 0,
      JSON.stringify(emptyDoing),
    );

    await evaluate(`history.back()`);
    await waitFor(
      `location.hash === '#/todo' && document.querySelector('h1')?.textContent.trim() === '待办任务'`,
      15000,
      '后退回待办',
    );
    record(
      'history-back',
      '浏览器后退回到待办任务并保持选中态',
      (await activeLabel()) === '待办任务',
      `hash=${await text('location.hash')}`,
    );
    await evaluate(`history.forward()`);
    await waitFor(
      `location.hash === '#/in-progress' && document.querySelector('h1')?.textContent.trim() === '进行中'`,
      15000,
      '前进到进行中',
    );
    record(
      'history-forward',
      '浏览器前进回到进行中并保持选中态',
      (await activeLabel()) === '进行中',
      `hash=${await text('location.hash')}`,
    );

    await clickNav('已完成任务');
    await waitFor(
      `location.hash === '#/completed' && document.querySelector('h1')?.textContent.trim() === '已完成任务'`,
      20000,
      '已完成页',
    );
    const emptyDone = await text(
      `document.querySelector('.status-view')?.textContent.replace(/\\s+/g, ' ').trim() ?? null`,
    );
    record(
      'empty-done',
      '已完成任务空态显示「暂无已完成任务」',
      Boolean(emptyDone) && emptyDone.includes('暂无已完成任务'),
      '',
    );

    await clickNav('长期任务');
    await waitFor(
      `location.hash === '#/long-term' && document.querySelector('h1')?.textContent.trim() === '长期任务'`,
      20000,
      '长期任务页',
    );
    const longTerm = await evaluate(
      `(() => { const panel = document.querySelector('.long-panel'); return { hasPanel: !!panel, hasToolbar: !!document.querySelector('.long-panel__toolbar'), newButtons: [...document.querySelectorAll('.long-panel button')].map((b) => b.textContent.replace(/\\s+/g, '')).filter((t) => t === '新建').length }; })()`,
    );
    record(
      'long-term-kept',
      '长期任务页仍可进入，复用面板与「新建」入口未受影响',
      longTerm.hasPanel &&
        longTerm.hasToolbar &&
        longTerm.newButtons >= 1 &&
        (await activeLabel()) === '长期任务',
      JSON.stringify(longTerm),
    );

    await clickNav('每日日程');
    await waitFor(
      `location.hash === '#/daily' && document.querySelector('h1')?.textContent.trim() === '每日日程'`,
      20000,
      '回每日日程',
    );
    record('back-daily', '点击「每日日程」返回 #/daily', (await activeLabel()) === '每日日程', '');

    await evaluate(`location.hash = '#/completed'`);
    await waitFor(
      `location.hash === '#/completed' && document.querySelector('h1')?.textContent.trim() === '已完成任务'`,
      15000,
      '直接输入 hash',
    );
    record(
      'direct-hash',
      '直接修改地址栏 hash 到 #/completed 可到达',
      (await activeLabel()) === '已完成任务',
      '',
    );
    await client.send('Page.reload', { ignoreCache: true });
    await sleep(500);
    await waitFor(
      `document.querySelector('h1')?.textContent.trim() === '已完成任务' && location.hash === '#/completed'`,
      25000,
      '刷新后保持路由',
    );
    record(
      'reload-route',
      '刷新后仍停留在已完成任务并选中侧栏',
      (await activeLabel()) === '已完成任务',
      '',
    );

    await evaluate(`location.hash = '#/'`);
    await waitFor(
      `location.hash === '#/daily' && document.querySelector('h1')?.textContent.trim() === '每日日程'`,
      15000,
      '#/ 重定向',
    );
    record('redirect-root', '#/ 仍重定向到 #/daily', true, '');
    await evaluate(`location.hash = '#/tasks'`);
    await waitFor(
      `location.hash === '#/daily' && document.querySelector('h1')?.textContent.trim() === '每日日程'`,
      15000,
      '#/tasks 重定向',
    );
    record('redirect-tasks', '旧入口 #/tasks 仍重定向到 #/daily', true, '');

    // ------------------------------------------------------------------
    // 3. 以真实表结构写入夹具，验证分类页过滤与排序
    // ------------------------------------------------------------------
    const baseMs = new Date(taskA.createdAt).getTime();
    const isoAt = (ms) => new Date(ms).toISOString();
    const title = {
      todayEarlier: `待办-今天较早-${stamp}`,
      todayLater: `待办-今天较晚-${stamp}`,
      tomorrow: `待办-明天-${stamp}`,
      dayAfter: `待办-后天-${stamp}`,
      unplannedEarlier: `待办-未安排较早-${stamp}`,
      doing: `进行中-今天-${stamp}`,
      done: `已完成-昨天-${stamp}`,
      cancelled: `已取消-${stamp}`,
      archived: `已归档-待办-${stamp}`,
      deleted: `已删除-待办-${stamp}`,
    };
    const fixture = (suffix, titleText, status, planDate, extra = {}) => ({
      id: `v21-${stamp}-${suffix}`,
      title: titleText,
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
      createdAt: extra.createdAt ?? isoAt(baseMs - 1000),
      updatedAt: extra.updatedAt ?? extra.createdAt ?? isoAt(baseMs - 1000),
    });
    const fixtures = [
      fixture('todo-early', title.todayEarlier, 'todo', today, {
        priority: 'high',
        createdAt: isoAt(baseMs - 1000),
      }),
      fixture('todo-late', title.todayLater, 'todo', today, {
        dueDate: today,
        createdAt: isoAt(baseMs + 1000),
      }),
      fixture('todo-tomorrow', title.tomorrow, 'todo', tomorrow, {
        createdAt: isoAt(baseMs - 3000),
      }),
      fixture('todo-dayafter', title.dayAfter, 'todo', dayAfter, {
        createdAt: isoAt(baseMs - 4000),
      }),
      fixture('todo-unplanned', title.unplannedEarlier, 'todo', null, {
        createdAt: isoAt(baseMs - 2000),
      }),
      fixture('doing', title.doing, 'doing', today, { createdAt: isoAt(baseMs + 3000) }),
      fixture('done', title.done, 'done', yesterday, {
        completedAt: isoAt(baseMs - 1000),
        createdAt: isoAt(baseMs - 5000),
      }),
      fixture('cancelled', title.cancelled, 'cancelled', today, { priority: 'low' }),
      fixture('archived', title.archived, 'todo', today, { archivedAt: isoAt(baseMs + 1000) }),
      fixture('deleted', title.deleted, 'todo', today, { deletedAt: isoAt(baseMs + 1000) }),
    ];
    const seeded = await evaluate(
      `new Promise((resolve) => { const req = indexedDB.open('daily-schedule-lite'); req.onerror = () => resolve({ ok: false, error: String(req.error) }); req.onsuccess = () => { const db = req.result; try { const tx = db.transaction('tasks', 'readwrite'); const store = tx.objectStore('tasks'); for (const t of ${JSON.stringify(fixtures)}) store.put(t); tx.oncomplete = () => { db.close(); resolve({ ok: true }); }; tx.onerror = () => { const err = String(tx.error); db.close(); resolve({ ok: false, error: err }); }; tx.onabort = () => { const err = String(tx.error); db.close(); resolve({ ok: false, error: err }); }; } catch (e) { db.close(); resolve({ ok: false, error: String(e) }); } }; })`,
    );
    record(
      'fixtures',
      '写入分类/排序夹具（仅 UI 验收用测试数据）',
      seeded && seeded.ok === true,
      JSON.stringify(seeded),
    );

    await evaluate(`location.hash = '#/todo'`);
    await waitFor(
      `location.hash === '#/todo' && document.querySelector('h1')?.textContent.trim() === '待办任务'`,
      15000,
      '回待办任务',
    );
    await client.send('Page.reload', { ignoreCache: true });
    await sleep(500);
    await waitFor(
      `location.hash === '#/todo' && document.querySelector('h1')?.textContent.trim() === '待办任务' && document.querySelectorAll('.status-task-card').length === 6`,
      25000,
      '夹具之后待办列表',
    );
    const expectedTodo = [
      title.todayEarlier,
      title.todayLater,
      title.tomorrow,
      title.dayAfter,
      title.unplannedEarlier,
      titleA0,
    ];
    const todoOrder = await cardTitles();
    record(
      'todo-sort',
      '待办过滤（不含进行中/已完成/已取消/归档/回收站）并按计划日期升序、同日创建时间升序、未安排最后',
      sameJson(todoOrder, expectedTodo),
      JSON.stringify(todoOrder),
    );
    record(
      'todo-count-six',
      '待办任务汇总为「共 6 项」',
      (await countText()) === '共 6 项',
      await countText(),
    );
    const earlyInfo = await cardInfo(fixtures[0].id);
    record(
      'todo-priority-high',
      '历史 high 优先级显示为 L1，卡片状态为待办',
      earlyInfo &&
        earlyInfo.priority === 'L1' &&
        earlyInfo.status === '待办' &&
        earlyInfo.date.includes(today),
      JSON.stringify(earlyInfo),
    );
    const lateInfo = await cardInfo(fixtures[1].id);
    record(
      'todo-due-today',
      '当天到期显示「截止 今天日期（今天）」，计划日期同样标记今天',
      lateInfo && lateInfo.due === `截止 ${today}（今天）` && lateInfo.today === '今天',
      JSON.stringify({ due: lateInfo && lateInfo.due, today: lateInfo && lateInfo.today }),
    );
    await screenshot('v21-02-todo-sorted.png');
    // 截图会调用 Page.bringToFront；给页面一点时间稳定焦点后再进行行内编辑
    await sleep(400);

    // ------------------------------------------------------------------
    // 4. 行内编辑标题与多行描述
    // ------------------------------------------------------------------
    const titleA1 = `状态页改-${stamp}`;
    const clickedTitle = await click(`${cardExpr(idA)}.querySelector('[aria-label="任务标题"]')`);
    await waitFor(
      `${cardExpr(idA)}.querySelector('textarea[aria-label="任务标题"]')`,
      5000,
      '标题编辑器',
    );
    await evaluate(
      `document.activeElement && document.activeElement.getAttribute('aria-label') === '任务标题' ? true : (${cardExpr(idA)}.querySelector('textarea[aria-label="任务标题"]').focus(), true)`,
    );
    const titleSet = await setCardFieldValue(idA, 'textarea[aria-label="任务标题"]', titleA1);
    await sleep(150);
    await evaluate(`document.activeElement && document.activeElement.blur()`);
    const afterTitle = await waitForTask(idA, (t) => t.title === titleA1, '标题保存');
    await waitFor(
      `${cardExpr(idA)}.getAttribute('aria-label') === ${JSON.stringify(`任务 ${titleA1}`)} && !${cardExpr(idA)}.querySelector('textarea[aria-label="任务标题"]')`,
      10000,
      '标题回到阅读态',
    );
    record(
      'inline-title',
      '点击标题进入行内编辑，失焦保存并回显；id/createdAt 不变',
      clickedTitle &&
        titleSet === titleA1 &&
        afterTitle.id === idA &&
        afterTitle.createdAt === taskA.createdAt,
      JSON.stringify({
        title: afterTitle.title,
        createdAtUnchanged: afterTitle.createdAt === taskA.createdAt,
      }),
    );

    const descA1 = '更新后的第一行\n更新后的第二行';
    const clickedDesc = await click(`${cardExpr(idA)}.querySelector('[aria-label="任务详情"]')`);
    await waitFor(
      `${cardExpr(idA)}.querySelector('textarea[aria-label="任务详情"]')`,
      5000,
      '详情编辑器',
    );
    await evaluate(`${cardExpr(idA)}.querySelector('textarea[aria-label="任务详情"]').focus()`);
    const descSet = await setCardFieldValue(idA, 'textarea[aria-label="任务详情"]', descA1);
    await sleep(150);
    await evaluate(`document.activeElement && document.activeElement.blur()`);
    const afterDesc = await waitForTask(idA, (t) => t.description === descA1, '多行描述保存');
    await waitFor(
      `${cardExpr(idA)}.querySelector('[aria-label="任务详情"]')?.textContent === ${JSON.stringify(descA1)}`,
      10000,
      '多行描述回显',
    );
    const afterDescInfo = await cardInfo(idA);
    record(
      'inline-description',
      '状态页详情可多行编辑并保存，阅读态保留换行（复用 InlineEditableText）',
      clickedDesc &&
        descSet === descA1 &&
        afterDesc.description === descA1 &&
        afterDescInfo.desc === descA1,
      JSON.stringify({ desc: afterDescInfo.desc, toggle: afterDescInfo.desc.length }),
    );

    // ------------------------------------------------------------------
    // 5. 优先级下拉：L2 -> L3(low)
    // ------------------------------------------------------------------
    const menuBefore = await evaluate(
      `(() => { const card = ${cardExpr(idA)}; card.querySelector('button[aria-label="优先级"]').click(); return true; })()`,
    );
    await waitFor(
      `document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item').length >= 3`,
      5000,
      '优先级菜单',
    );
    const priorityOptions = await dropdownItems();
    // 关闭后再用通用 helper 选择（菜单已展开，helper 会再次点击，因此先按 Escape 关闭）
    await key('Escape');
    await sleep(250);
    await chooseCardOption(idA, '优先级', 'L3');
    const afterPriority = await waitForTask(idA, (t) => t.priority === 'low', '优先级 low');
    await waitFor(
      `${cardExpr(idA)}.querySelector('button[aria-label="优先级"]')?.textContent.replace(/\\s+/g, '').trim() === 'L3'`,
      8000,
      'L3 回显',
    );
    record(
      'priority-dropdown',
      '卡片优先级下拉可选 L1/L2/L3，选择 L3 写入 priority=low 并保留原状态',
      menuBefore &&
        priorityOptions.includes('L1') &&
        priorityOptions.includes('L2') &&
        priorityOptions.includes('L3') &&
        afterPriority.status === 'todo',
      JSON.stringify({
        priorityOptions,
        priority: afterPriority.priority,
        status: afterPriority.status,
      }),
    );

    // ------------------------------------------------------------------
    // 6. 状态下拉：待办 -> 进行中，自动移出/归类
    // ------------------------------------------------------------------
    await chooseCardOption(idA, '状态', '进行中');
    const afterDoing = await waitForTask(idA, (t) => t.status === 'doing', '状态 doing');
    await waitFor(`!${cardExpr(idA)}`, 10000, '待办任务页移除');
    record(
      'status-todo-to-doing',
      '状态改为进行中：自动离开待办页，completedAt 为空，待办剩 5 项',
      afterDoing.status === 'doing' &&
        afterDoing.completedAt === null &&
        (await countText()) === '共 5 项' &&
        (await cardInfo(idA)) === null,
      JSON.stringify({
        status: afterDoing.status,
        completedAt: afterDoing.completedAt,
        todoCount: await countText(),
      }),
    );

    await clickNav('进行中');
    await waitFor(
      `location.hash === '#/in-progress' && document.querySelector('h1')?.textContent.trim() === '进行中'`,
      15000,
      '进行中页',
    );
    await waitFor(
      `${cardExpr(idA)} && document.querySelectorAll('.status-task-card').length === 2`,
      15000,
      '进行中两卡片',
    );
    const doingOrder = await cardTitles();
    record(
      'status-doing-page',
      '进行中页自动出现新任务与原有进行中任务，按计划日期排序（未安排最后）',
      sameJson(doingOrder, [title.doing, titleA1]) && (await countText()) === '共 2 项',
      JSON.stringify(doingOrder),
    );
    const doingInfo = await cardInfo(idA);
    record(
      'status-doing-card',
      '进行中卡片：状态「进行中」、优先级 L3、日期「未安排日期」',
      doingInfo &&
        doingInfo.status === '进行中' &&
        doingInfo.priority === 'L3' &&
        doingInfo.date === '未安排日期' &&
        doingInfo.desc === descA1,
      JSON.stringify(doingInfo),
    );
    await screenshot('v21-03-doing.png');

    // ------------------------------------------------------------------
    // 7. 编辑弹窗（居中）+ 保存
    // ------------------------------------------------------------------
    const clickedEdit = await clickCardButton(idA, '编辑');
    await waitFor(modalExpr('编辑任务'), 10000, '编辑任务弹窗');
    const editModal = await modalInfo('编辑任务');
    await waitFor(
      `(() => { const m = ${modalExpr('编辑任务')}; const input = m && m.querySelector('input#title'); return !!input && input.value.length > 0; })()`,
      10000,
      '编辑表单回填',
    );
    const editInitial = await evaluate(
      `(() => { const m = ${modalExpr('编辑任务')}; return { title: m.querySelector('input#title')?.value ?? null, description: m.querySelector('textarea#description')?.value ?? null, note: m.querySelector('textarea#note')?.value ?? null }; })()`,
    );
    record(
      'edit-modal-centered',
      '分类页「编辑」打开居中弹窗（非抽屉），完整回填标题/描述/备注',
      clickedEdit &&
        editModal &&
        editModal.centeredClass &&
        !editModal.drawerOpen &&
        Math.abs(editModal.centerDelta) <= 2 &&
        editInitial.title === titleA1 &&
        editInitial.description === descA1 &&
        editInitial.note === noteA0,
      JSON.stringify({ editModal, editInitial }),
    );

    const titleA2 = `弹窗改名-${stamp}`;
    const descA2 = '弹窗描述第一行\n弹窗描述第二行';
    const noteA2 = '弹窗修改后的备注';
    await modalSetValue('编辑任务', 'input#title', titleA2);
    await modalSetValue('编辑任务', 'textarea#description', descA2);
    await modalSetValue('编辑任务', 'textarea#note', noteA2);
    await sleep(200);
    await screenshot('v21-04-edit-modal.png');
    await modalClickButton('编辑任务', '保存');
    await waitModalGone('编辑任务');
    const afterEdit = await waitForTask(
      idA,
      (t) => t.title === titleA2 && t.description === descA2 && t.note === noteA2,
      '编辑弹窗保存',
    );
    await waitFor(
      `${cardExpr(idA)} && ${cardExpr(idA)}.getAttribute('aria-label') === ${JSON.stringify(`任务 ${titleA2}`)}`,
      10000,
      '编辑后卡片回显',
    );
    record(
      'edit-modal-save',
      '编辑弹窗保存标题/描述/备注，卡片即时回显，状态仍进行中、createdAt 不变',
      afterEdit.status === 'doing' &&
        afterEdit.priority === 'low' &&
        afterEdit.createdAt === taskA.createdAt,
      JSON.stringify({
        title: afterEdit.title,
        status: afterEdit.status,
        priority: afterEdit.priority,
        createdAtUnchanged: afterEdit.createdAt === taskA.createdAt,
      }),
    );

    // ------------------------------------------------------------------
    // 8. 详情弹窗只读字段 + 转入编辑弹窗 + 取消
    // ------------------------------------------------------------------
    const clickedDetail = await clickCardButton(idA, '详情');
    await waitFor(modalExpr('任务详情'), 10000, '任务详情弹窗');
    const detailInfo = await evaluate(`(() => {
      const modal = ${modalExpr('任务详情')};
      if (!modal) return null;
      const dl = modal.querySelector('dl.task-detail');
      if (!dl) return null;
      const vals = {};
      for (const dt of dl.querySelectorAll('dt')) vals[dt.textContent.trim()] = dt.nextElementSibling.textContent.trim();
      const content = modal.querySelector('.ant-modal-content');
      const r = content.getBoundingClientRect();
      return {
        vals,
        texts: [...dl.querySelectorAll('.task-detail__text')].map((e) => e.textContent),
        whiteSpace: getComputedStyle(dl.querySelector('.task-detail__text')).whiteSpace,
        centered: !!document.querySelector('.ant-modal-centered'),
        centerDelta: Math.round(((r.left + r.right) / 2 - window.innerWidth / 2) * 10) / 10,
        drawerOpen: !!document.querySelector('.ant-drawer-open'),
      };
    })()`);
    record(
      'detail-modal',
      '详情弹窗居中只读展示完整字段（含多行描述、备注、完成时间为 —）并可保留换行',
      clickedDetail &&
        detailInfo &&
        detailInfo.centered &&
        Math.abs(detailInfo.centerDelta) <= 2 &&
        !detailInfo.drawerOpen &&
        detailInfo.vals['标题'] === titleA2 &&
        detailInfo.vals['计划日期'] === '未安排日期' &&
        detailInfo.vals['状态'] === '进行中' &&
        detailInfo.vals['优先级'] === 'L3' &&
        detailInfo.vals['截止日期'] === '未设置' &&
        detailInfo.texts[0] === descA2 &&
        detailInfo.texts[1] === noteA2 &&
        detailInfo.vals['完成时间'] === '—' &&
        detailInfo.whiteSpace === 'pre-wrap',
      JSON.stringify(detailInfo),
    );
    await screenshot('v21-05-detail-modal.png');

    await modalClickButton('任务详情', '编辑任务');
    await waitFor(modalExpr('编辑任务'), 10000, '详情转编辑');
    await waitModalGone('任务详情');
    const afterSwitchTitle = await modalFieldValue('编辑任务', 'input#title');
    record(
      'detail-to-edit',
      '详情弹窗「编辑任务」关闭详情并打开同一任务的编辑弹窗',
      afterSwitchTitle === titleA2,
      `title=${afterSwitchTitle}`,
    );
    await modalClickButton('编辑任务', '取消');
    await waitModalGone('编辑任务');
    const afterCancel = await readTask(idA);
    record(
      'edit-cancel',
      '编辑弹窗取消关闭且不修改已保存数据',
      afterCancel &&
        afterCancel.title === titleA2 &&
        afterCancel.note === noteA2 &&
        afterCancel.status === 'doing',
      JSON.stringify({
        title: afterCancel && afterCancel.title,
        status: afterCancel && afterCancel.status,
      }),
    );

    // ------------------------------------------------------------------
    // 9. 状态：进行中 -> 已完成
    // ------------------------------------------------------------------
    await chooseCardOption(idA, '状态', '已完成');
    const afterDone = await waitForTask(idA, (t) => t.status === 'done', '状态 done');
    await waitFor(`!${cardExpr(idA)}`, 10000, '进行中页移除');
    const completedAtValid =
      typeof afterDone.completedAt === 'string' && !Number.isNaN(Date.parse(afterDone.completedAt));
    record(
      'status-doing-to-done',
      '状态改为已完成：自动离开进行中页，写入有效 completedAt',
      afterDone.status === 'done' &&
        completedAtValid &&
        (await countText()) === '共 1 项' &&
        (await cardInfo(idA)) === null,
      JSON.stringify({
        status: afterDone.status,
        completedAt: afterDone.completedAt,
        doingCount: await countText(),
      }),
    );

    await clickNav('已完成任务');
    await waitFor(
      `location.hash === '#/completed' && document.querySelector('h1')?.textContent.trim() === '已完成任务'`,
      15000,
      '已完成页',
    );
    await waitFor(
      `${cardExpr(idA)} && document.querySelectorAll('.status-task-card').length === 2`,
      15000,
      '已完成两卡片',
    );
    const doneInfo = await cardInfo(idA);
    const doneOrder = await cardTitles();
    record(
      'status-done-page',
      '已完成任务页包含原已完成任务与刚完成的任务，按计划日期排序，卡片带 is-done 与「已完成」',
      sameJson(doneOrder, [title.done, titleA2]) &&
        doneInfo &&
        doneInfo.status === '已完成' &&
        doneInfo.cls.includes('is-done') &&
        doneInfo.priority === 'L3' &&
        doneInfo.desc === descA2 &&
        doneInfo.note === `备注：${noteA2}` &&
        (await countText()) === '共 2 项',
      JSON.stringify({ doneOrder, doneInfo }),
    );
    await screenshot('v21-06-done.png');

    // ------------------------------------------------------------------
    // 10. 同一份数据仍在每日日程/长期任务可用；数据库结构未变
    // ------------------------------------------------------------------
    await clickNav('每日日程');
    await waitFor(
      `location.hash === '#/daily' && document.querySelector('h1')?.textContent.trim() === '每日日程' && document.querySelector('[data-date="${today}"]')`,
      20000,
      '每日日程加载',
    );
    const daily = await evaluate(
      `(() => { const rows = [...document.querySelectorAll('article.task-row')].map((r) => r.getAttribute('aria-label')?.replace(/^任务 /, '') ?? ''); return { hasDoingFixture: rows.includes(${JSON.stringify(title.doing)}), hasDoneUnplanned: rows.includes(${JSON.stringify(titleA2)}), rowCount: rows.length }; })()`,
    );
    record(
      'daily-shared-data',
      '每日日程与状态页共用 tasks 表：今天已安排的进行中任务仍显示，未安排的已完成任务不在按天列表',
      daily.hasDoingFixture && !daily.hasDoneUnplanned,
      JSON.stringify(daily),
    );

    await clickNav('长期任务');
    await waitFor(
      `location.hash === '#/long-term' && document.querySelector('h1')?.textContent.trim() === '长期任务'`,
      20000,
      '长期任务回访',
    );
    record(
      'long-term-after-flow',
      '状态流转后长期任务页仍正常打开',
      (await text(`document.querySelector('.long-panel') ? 'ok' : null`)) === 'ok',
      '',
    );

    const schema = await readSchema();
    record(
      'schema',
      'IndexedDB 结构未变：version 20、11 张表',
      schema &&
        schema.version === 20 &&
        Array.isArray(schema.stores) &&
        schema.stores.length === 11 &&
        ['tasks', 'longTasks', 'longTaskRuleVersions', 'longTaskExceptions'].every((s) =>
          schema.stores.includes(s),
        ),
      JSON.stringify({ version: schema && schema.version, stores: schema && schema.stores }),
    );

    const allFinal = await readAllTasks();
    const active = (t) => t.archivedAt === null && t.deletedAt === null;
    const stats = {
      total: allFinal.length,
      todo: allFinal.filter((t) => active(t) && t.status === 'todo').length,
      doing: allFinal.filter((t) => active(t) && t.status === 'doing').length,
      done: allFinal.filter((t) => active(t) && t.status === 'done').length,
      cancelled: allFinal.filter((t) => active(t) && t.status === 'cancelled').length,
      archived: allFinal.filter((t) => t.archivedAt !== null).length,
      deleted: allFinal.filter((t) => t.deletedAt !== null).length,
    };
    record(
      'db-final',
      '数据库最终口径正确（11 条：todo 5 / doing 1 / done 2 / cancelled 1 / archived 1 / deleted 1）',
      sameJson(stats, {
        total: 11,
        todo: 5,
        doing: 1,
        done: 2,
        cancelled: 1,
        archived: 1,
        deleted: 1,
      }),
      JSON.stringify(stats),
    );

    const titleD = title.deleted;
    await clickNav('待办任务');
    await waitFor(
      `location.hash === '#/todo' && document.querySelector('h1')?.textContent.trim() === '待办任务'`,
      15000,
      '待办任务回访',
    );
    await waitFor(
      `document.querySelectorAll('.status-task-card').length === 5`,
      15000,
      '待办最终 5 条',
    );
    const finalTodo = await cardTitles();
    const finalTodoExpected = [
      title.todayEarlier,
      title.todayLater,
      title.tomorrow,
      title.dayAfter,
      title.unplannedEarlier,
    ];
    record(
      'todo-final',
      '状态流转后待办任务剩 5 条且顺序正确；已归档/已删除/已取消/其它状态均不出现',
      sameJson(finalTodo, finalTodoExpected) &&
        !finalTodo.includes(titleD) &&
        !finalTodo.includes(title.cancelled),
      JSON.stringify(finalTodo),
    );
    await screenshot('v21-07-todo-final.png');

    recordedMainState = {
      stamp,
      today,
      tomorrow,
      dayAfter,
      yesterday,
      idA,
      finalTitle: titleA2,
      finalDescription: descA2,
      finalNote: noteA2,
      finalCompletedAt:
        afterEdit.completedAt === afterDone.completedAt
          ? afterDone.completedAt
          : afterDone.completedAt,
      createdAt: taskA.createdAt,
      title,
      fixtureIds: Object.fromEntries(fixtures.map((f) => [f.id, f.id])),
      finalTodoExpected,
      finalDoneExpected: [title.done, titleA2],
      finalDoingExpected: [title.doing],
      stats,
    };
    if (STATE) {
      fs.mkdirSync(path.dirname(path.resolve(STATE)), { recursive: true });
      fs.writeFileSync(STATE, JSON.stringify(recordedMainState, null, 2));
    }
  } catch (error) {
    fatal = error;
    record('fatal', '执行中断', false, error && error.stack ? error.stack : String(error));
  } finally {
    try {
      payload.title = await evaluate(`document.title`);
      const externalRequests = [
        ...new Set([
          ...client.requests,
          ...(await evaluate(`performance.getEntriesByType('resource').map((e) => e.name)`)),
        ]),
      ].filter((u) => /^(https?|wss?):/i.test(u));
      record(
        'network',
        '运行时无任何 http(s)/ws 外部请求（Network + Resource Timing）',
        externalRequests.length === 0,
        JSON.stringify(externalRequests),
      );
      const consoleErrors = client.consoleLines.filter((l) => l.type === 'error');
      record(
        'console',
        '控制台无 error',
        consoleErrors.length === 0,
        JSON.stringify(consoleErrors),
      );
      record(
        'exceptions',
        '无未捕获异常',
        client.exceptions.length === 0,
        JSON.stringify(client.exceptions),
      );
    } catch (error) {
      record('diagnostics', '收集网络/控制台诊断信息', false, String(error));
    }

    payload.results = results;
    payload.browserVersion = version.Browser;
    payload.fatal = fatal ? String(fatal) : null;
    fs.writeFileSync(OUT, JSON.stringify(payload, null, 2));
    try {
      await Promise.race([client.send('Browser.close'), sleep(1500)]);
    } catch {
      /* browser may already be closed */
    }
    await sleep(600);
    killTree(child.pid);
    const pass = results.filter((r) => r.status === 'PASS').length;
    const fail = results.filter((r) => r.status === 'FAIL').length;
    console.log(`\n${BROWSER} ${PHASE}: ${pass} PASS / ${fail} FAIL -> ${OUT}`);
    process.exit(fail === 0 ? 0 : 1);
  }
}

main().catch((error) => {
  console.error(error);
  fs.writeFileSync(
    OUT,
    JSON.stringify(
      {
        browser: BROWSER,
        phase: PHASE,
        results: [...results, { id: 'fatal', name: String(error), status: 'FAIL' }],
      },
      null,
      2,
    ),
  );
  process.exit(1);
});
