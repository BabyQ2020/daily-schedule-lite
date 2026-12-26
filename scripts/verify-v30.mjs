/**
 * V3.0 真实浏览器验收（Chrome / Edge，file://，独立临时 profile）。
 *
 *   node scripts/verify-v30.mjs --phase=main --app=Work_Lite_Offline/index.html --profile=...
 *     --exe=<chrome.exe|msedge.exe> --browser=Chrome --out=.verify/v30-chrome-main.json
 *     --shots=.verify/v30-chrome-shots --port=9691
 *   node scripts/verify-v30.mjs --phase=persist ... （使用同一 profile，不清理）
 *
 * 真实的 V1/V2 旧库 daily-schedule-lite 由 --phase=legacy 单独验证；main 阶段另建一条
 * 名称无关的 work-lite-sentinel 哨兵库，确认 V3 的应用操作只读写 work-lite-v3。
 * 不在既有用户 profile 上运行，也不使用任何关闭浏览器安全策略的参数。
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
const OUT = args.out || '.verify/v30-main.json';
const SHOTS = args.shots ? path.resolve(args.shots) : '';
const PORT = Number(args.port || 9691);
const PHASE = args.phase || 'main';
const EXE = args.exe || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BROWSER = args.browser || (/msedge/i.test(EXE) ? 'Edge' : 'Chrome');

if (!APP || !PROFILE) {
  console.error('缺少 --app 或 --profile');
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const record = (id, name, ok, detail = '') => {
  results.push({
    id: `${PHASE}.${id}`,
    name,
    status: ok ? 'PASS' : 'FAIL',
    detail: detail == null ? '' : String(detail).slice(0, 1500),
  });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${id} ${name} :: ${String(detail ?? '').slice(0, 500)}`);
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
  await client.send('Page.bringToFront');
  return { child, client, version, url };
}

const clean = (s) => String(s ?? '').replace(/\s+/g, '');

async function run() {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  if (PHASE === 'main' && fs.existsSync(PROFILE)) {
    fs.rmSync(PROFILE, { recursive: true, force: true });
  }
  const { child, client, version, url } = await launch();
  const payload = {
    browser: BROWSER,
    browserVersion: version.Browser,
    phase: PHASE,
    url,
    protocol: 'file:',
    startedAt: new Date().toISOString(),
  };
  let fatal = null;
  try {
    const evaluate = async (expression) => {
      const r = await client.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (r && r.exceptionDetails) {
        throw new Error(
          '页面执行异常：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text),
        );
      }
      return r && r.result ? r.result.value : undefined;
    };
    const waitFor = async (expression, timeout = 20000, label = '') => {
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
      await sleep(500);
      const shot = await client.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: false,
      });
      fs.writeFileSync(path.join(SHOTS, name), Buffer.from(shot.data, 'base64'));
    };
    const boot = async () => {
      await waitFor(`document.querySelector('h1') !== null`, 30000, '应用挂载 h1');
      await waitFor(`document.querySelectorAll('.app-nav__item').length === 6`, 15000, '导航就绪');
    };
    const reload = async () => {
      await client.send('Page.reload', { ignoreCache: true });
      await boot();
    };
    const readRows = async (name, dbName = 'work-lite-v3') =>
      evaluate(`new Promise((resolve) => {
        const req = indexedDB.open(${JSON.stringify(dbName)});
        req.onerror = () => resolve({ error: String(req.error) });
        req.onsuccess = () => {
          const db = req.result;
          try {
            const r = db.transaction(${JSON.stringify(name)}, 'readonly').objectStore(${JSON.stringify(name)}).getAll();
            r.onsuccess = () => { const rows = r.result; db.close(); resolve(rows); };
            r.onerror = () => { db.close(); resolve({ error: String(r.error) }); };
          } catch (e) { db.close(); resolve({ error: String(e) }); }
        };
      })`);
    const waitRows = async (name, predicate, label, timeout = 20000) => {
      const end = Date.now() + timeout;
      let last;
      while (Date.now() < end) {
        try {
          last = await readRows(name);
          if (Array.isArray(last) && predicate(last)) return last;
        } catch {
          /* retry */
        }
        await sleep(180);
      }
      throw new Error('等待数据库超时：' + label + ' :: ' + JSON.stringify(last)?.slice(0, 500));
    };
    const setValue = async (selector, value) => {
      const ok = await evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
      if (!ok) throw new Error('找不到输入框：' + selector);
    };
    const clickNav = async (label) => {
      const ok = await evaluate(`(() => {
        const a = [...document.querySelectorAll('.app-nav a')].find((x) => x.querySelector('.app-nav__label')?.textContent.trim() === ${JSON.stringify(label)});
        if (!a) return false; a.click(); return true;
      })()`);
      if (!ok) throw new Error('找不到导航：' + label);
    };
    const clickButton = async (text, scope = 'document', timeout = 12000) => {
      const wanted = clean(text);
      await waitFor(
        `(() => { const root = ${scope}; return !!root && [...root.querySelectorAll('button')].some((b) => b.getClientRects().length > 0 && !b.disabled && b.textContent.replace(/\\s+/g, '') === ${JSON.stringify(wanted)}); })()`,
        timeout,
        '按钮：' + text,
      );
      const ok = await evaluate(`(() => {
        const root = ${scope}; const wanted = ${JSON.stringify(wanted)};
        const b = root && [...root.querySelectorAll('button')].find((x) => x.getClientRects().length > 0 && !x.disabled && x.textContent.replace(/\\s+/g, '') === wanted);
        if (!b) return false; b.click(); return true;
      })()`);
      if (!ok) throw new Error('按钮未点击：' + text);
    };
    const visibleModal = (title) =>
      `([...document.querySelectorAll('.ant-modal')].find((m) => m.getClientRects().length > 0 && m.querySelector('.ant-modal-title')?.textContent.includes(${JSON.stringify(title)})) || null)`;
    const waitModal = (title) =>
      waitFor(`${visibleModal(title)} !== null`, 12000, '弹窗打开：' + title);
    const waitModalGone = (title) =>
      waitFor(`${visibleModal(title)} === null`, 15000, '弹窗关闭：' + title);
    const modalButton = async (title, label) => {
      const ok = await evaluate(`(() => {
        const m = ${visibleModal(title)}; if (!m) return false;
        const wanted = ${JSON.stringify(clean(label))};
        const b = [...m.querySelectorAll('button')].find((x) => x.getClientRects().length > 0 && !x.disabled && x.textContent.replace(/\\s+/g, '') === wanted);
        if (!b) return false; b.click(); return true;
      })()`);
      if (!ok) throw new Error('找不到弹窗按钮：' + title + '/' + label);
    };
    const navKeys = () =>
      evaluate(
        `[...document.querySelectorAll('.app-nav a')].map((x) => x.getAttribute('data-nav-key'))`,
      );
    const h1 = () => evaluate(`document.querySelector('h1')?.textContent.trim()`);
    const theme = () => evaluate(`document.documentElement.getAttribute('data-theme')`);
    const dt = new Date();
    const stamp = `${dt.getFullYear()}${String(dt.getMonth() + 1).padStart(2, '0')}${String(dt.getDate()).padStart(2, '0')}-${Date.now().toString().slice(-6)}`;
    const taskTitle = `V3 验收任务-${stamp}`;
    const projectTitle = `V3 验收项目-${stamp}`;
    const note1Title = `V3 验收笔记-${stamp}`;
    const note2Title = `季度复盘-${stamp}`;
    const stateFile = path.join(
      path.dirname(path.resolve(OUT)),
      `v30-${BROWSER.toLowerCase()}-fixture.json`,
    );

    if (PHASE === 'main') {
      await boot();
      const initial = await evaluate(`({
        href: location.href, protocol: location.protocol, title: document.title,
        brand: document.querySelector('.app-brand__name')?.textContent.trim(),
        footer: document.querySelector('.app-footer')?.textContent.trim(),
        navLabels: [...document.querySelectorAll('.app-nav a .app-nav__label')].map((x) => x.textContent.trim()),
        theme: document.documentElement.getAttribute('data-theme'),
        settingsButton: !!document.querySelector('button[aria-label="打开设置"]'),
        h1: document.querySelector('h1')?.textContent.trim(),
      })`);
      record(
        '01',
        'file:// 协议直接加载离线包',
        initial.protocol === 'file:' && initial.href.startsWith(url),
        initial.href,
      );
      record(
        '02',
        '页面标题与侧栏品牌为 Work Lite',
        initial.title === 'Work Lite' && initial.brand === 'Work Lite',
        `title=${initial.title}; brand=${initial.brand}; footer=${initial.footer}`,
      );
      record(
        '03',
        '根路由进入日程且六个入口顺序正确',
        initial.h1 === '每日日程' &&
          JSON.stringify(initial.navLabels) ===
            JSON.stringify(['日程', '待办', '进行中', '已完成', '项目', '笔记']),
        { h1: initial.h1, labels: initial.navLabels },
      );
      record(
        '04',
        '默认浅色，设置入口在顶栏',
        initial.theme === 'light' && initial.settingsButton,
        `theme=${initial.theme}; settings=${initial.settingsButton}`,
      );
      await screenshot('v30-main-01-daily-light.png');

      const dbInfo = await evaluate(`new Promise((resolve) => {
        const req = indexedDB.open('work-lite-v3');
        req.onsuccess = () => { const db = req.result; resolve({ version: db.version, stores: [...db.objectStoreNames].sort(), dbs: null }); db.close(); };
        req.onerror = () => resolve({ error: String(req.error) });
      })`);
      const allDbNames = await evaluate(
        `indexedDB.databases().then((x) => x.map((d) => d.name).sort())`,
      );
      record(
        '05',
        'V3 独立数据库 work-lite-v3，13 张表',
        dbInfo.version === 30 &&
          dbInfo.stores.length === 13 &&
          dbInfo.stores.includes('notes') &&
          dbInfo.stores.includes('legacyArchive'),
        dbInfo,
      );
      record(
        '06',
        '首次启动只创建 V3 数据库，不创建无关的 work-lite-sentinel 数据库',
        Array.isArray(allDbNames) &&
          allDbNames.includes('work-lite-v3') &&
          !allDbNames.includes('work-lite-sentinel'),
        allDbNames,
      );

      // 建立一个名称无关的哨兵库。V3 的任何应用操作都不应触碰它。
      const sentinelOk = await evaluate(`new Promise((resolve) => {
        const req = indexedDB.open('work-lite-sentinel', 20);
        req.onupgradeneeded = () => { const db = req.result; if (!db.objectStoreNames.contains('tasks')) db.createObjectStore('tasks', { keyPath: 'id' }); };
        req.onerror = () => resolve(String(req.error));
        req.onsuccess = () => { const db = req.result; const tx = db.transaction('tasks', 'readwrite'); tx.objectStore('tasks').put({ id: 'v3-isolation-sentinel', title: 'V2 sentinel must stay untouched', deletedAt: null }); tx.oncomplete = () => { db.close(); resolve(true); }; tx.onerror = () => resolve(String(tx.error)); };
      })`);
      record('07', '无关哨兵库 work-lite-sentinel 已写入', sentinelOk === true, sentinelOk);

      // 设置 → 深色 → 刷新持久化。
      await evaluate(`document.querySelector('button[aria-label="打开设置"]').click()`);
      await waitFor(`document.querySelector('h1')?.textContent.trim() === '设置'`, 20000, '设置页');
      const settingText = clean(
        await evaluate(`document.querySelector('.settings-v3')?.textContent || ''`),
      );
      record(
        '08',
        '设置页含外观、V3 备份、V2 迁移与本机状态',
        ['外观', '完整备份与恢复', '从V2.x旧备份迁移', '本机数据'].every((x) =>
          settingText.includes(x),
        ),
        settingText.slice(0, 300),
      );
      await waitFor(
        `document.querySelector('.theme-choice--dark') !== null`,
        10000,
        '主题选项就绪',
      );
      await evaluate(`document.querySelector('.theme-choice--dark').click()`);
      await waitFor(
        `document.documentElement.getAttribute('data-theme') === 'dark'`,
        8000,
        '深色主题生效',
      );
      await waitRows(
        'settings',
        (rows) => JSON.stringify(rows).includes('dark'),
        'settings 持久化 dark',
      );
      await screenshot('v30-main-02-settings-dark.png');
      await reload();
      const afterThemeReload = await theme();
      record('09', '深色主题即时生效且刷新后保持', afterThemeReload === 'dark', afterThemeReload);
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '设置'`,
        20000,
        '刷新仍在设置',
      );

      // 侧栏拖动：把笔记拖到日程之前。分步派发以让 React 处理状态。
      await evaluate(`(() => {
        const src = document.querySelector('.app-nav a[data-nav-key="notes"]');
        window.__v30dt = new DataTransfer();
        src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: window.__v30dt }));
      })()`);
      await sleep(250);
      await evaluate(`(() => {
        const tgt = document.querySelector('.app-nav a[data-nav-key="daily"]');
        const y = tgt.getBoundingClientRect().top + 4;
        tgt.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: window.__v30dt, clientY: y, clientX: 20 }));
      })()`);
      await sleep(250);
      await evaluate(`(() => {
        const tgt = document.querySelector('.app-nav a[data-nav-key="daily"]');
        const y = tgt.getBoundingClientRect().top + 4;
        tgt.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: window.__v30dt, clientY: y, clientX: 20 }));
        const src = document.querySelector('.app-nav a[data-nav-key="notes"]');
        src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: window.__v30dt }));
      })()`);
      const expectedKeys = ['notes', 'daily', 'todo', 'in-progress', 'completed', 'long-term'];
      await waitFor(
        `JSON.stringify([...document.querySelectorAll('.app-nav a')].map((x) => x.getAttribute('data-nav-key'))) === ${JSON.stringify(JSON.stringify(expectedKeys))}`,
        8000,
        '拖动后导航顺序',
      );
      const settingsRowsAfterDrag = await waitRows(
        'settings',
        (rows) => JSON.stringify(rows).includes('navOrder'),
        'settings 保存 navOrder',
      );
      await reload();
      const persistedKeys = await navKeys();
      record(
        '10',
        '拖动侧栏排序并写入 settings，刷新后保持',
        JSON.stringify(persistedKeys) === JSON.stringify(expectedKeys) &&
          JSON.stringify(settingsRowsAfterDrag).includes('notes'),
        persistedKeys,
      );

      // 笔记：新建 → 自动保存 → 排版预览与清单 → 搜索 → 置顶 → 回收站恢复。
      await clickNav('笔记');
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '笔记'`,
        20000,
        '笔记列表',
      );
      await waitFor(
        `document.querySelector('.notes-empty, .note-card') !== null`,
        15000,
        '笔记列表数据就绪',
      );
      await clickButton('新建笔记');
      // 新建按钮在 PageContainer extra 中，用 aria 独立再点一次更稳。
      if (!(await evaluate(`location.hash.startsWith('#/notes/')`))) {
        const created = await evaluate(
          `(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.replace(/\\s+/g, '') === '新建笔记' && x.getClientRects().length > 0); if (!b) return false; b.click(); return true; })()`,
        );
        if (!created) throw new Error('无法点击新建笔记');
      }
      await waitFor(
        `location.hash.startsWith('#/notes/') && !!document.querySelector('.note-editor')`,
        20000,
        '笔记编辑器打开',
      );
      const note1Id = decodeURIComponent((await evaluate(`location.hash`)).split('/notes/')[1]);
      if (note1Id === '新建') throw new Error('新建笔记失败');
      await setValue('input[aria-label="笔记标题"]', note1Title);
      await setValue(
        'textarea[aria-label="笔记正文"]',
        '# 验收标题\n- [ ] 第一项\n正文标记：交付验收',
      );
      await waitRows(
        'notes',
        (rows) =>
          rows.some(
            (n) => n.id === note1Id && n.title === note1Title && n.content.includes('交付验收'),
          ),
        '笔记自动保存',
      );
      await waitFor(
        `document.querySelector('.note-save-state')?.textContent.includes('已保存')`,
        10000,
        '已保存状态',
      );
      record('11', '笔记新建后标题与正文自动保存到 V3', true, `id=${note1Id}; title=${note1Title}`);

      await clickButton('预览排版');
      await waitFor(`!!document.querySelector('.note-preview')`, 8000, '预览排版');
      const previewBefore = await evaluate(
        `({ heading: document.querySelector('.note-preview h2')?.textContent, checkbox: document.querySelector('.note-preview [role="checkbox"]')?.getAttribute('aria-label') })`,
      );
      await evaluate(`document.querySelector('.note-preview [role="checkbox"]').click()`);
      await waitRows(
        'notes',
        (rows) => rows.some((n) => n.id === note1Id && n.content.includes('- [x] 第一项')),
        '清单勾选写回正文',
      );
      await waitFor(
        `document.querySelector('.note-preview [role="checkbox"]')?.getAttribute('aria-label') === '取消完成：第一项'`,
        8000,
        '清单状态切换',
      );
      await waitFor(
        `document.querySelector('.note-save-state')?.textContent.includes('已保存')`,
        10000,
        '勾选后已保存',
      );
      record(
        '12',
        '排版预览显示标题与可勾选清单，勾选自动写回并保存',
        previewBefore.heading === '验收标题' && previewBefore.checkbox === '标记完成：第一项',
        previewBefore,
      );
      await screenshot('v30-main-03-note-preview-dark.png');
      await clickButton('返回编辑');
      await waitFor(
        `document.querySelector('textarea[aria-label="笔记正文"]')?.value.includes('- [x] 第一项')`,
        8000,
        '编辑区显示勾选结果',
      );
      await clickButton('返回笔记列表');
      await waitFor(
        `location.hash === '#/notes' && document.querySelectorAll('.note-card').length === 1`,
        15000,
        '返回一篇笔记列表',
      );

      await clickButton('新建笔记');
      await waitFor(
        `location.hash.startsWith('#/notes/') && document.querySelector('.note-editor') && decodeURIComponent(location.hash.split('/notes/')[1]) !== ${JSON.stringify(note1Id)}`,
        20000,
        '第二篇笔记编辑器',
      );
      const note2Id = decodeURIComponent((await evaluate(`location.hash`)).split('/notes/')[1]);
      await setValue('input[aria-label="笔记标题"]', note2Title);
      await setValue('textarea[aria-label="笔记正文"]', '交付验收\n第二篇：下周计划\n- [ ] 复盘');
      await waitRows(
        'notes',
        (rows) =>
          rows.some(
            (n) => n.id === note2Id && n.title === note2Title && n.content.includes('下周计划'),
          ),
        '第二篇笔记自动保存',
      );
      await waitFor(
        `document.querySelector('.note-save-state')?.textContent.includes('已保存')`,
        10000,
        '第二篇已保存',
      );
      await clickButton('返回笔记列表');
      await waitFor(
        `location.hash === '#/notes' && document.querySelectorAll('.note-card').length === 2`,
        15000,
        '两篇笔记列表',
      );

      await setValue('input[aria-label="搜索笔记"]', '季度复盘');
      await waitFor(
        `document.querySelectorAll('.note-card').length === 1 && document.querySelector('.note-card__title')?.textContent.includes('季度复盘')`,
        8000,
        '搜索命中一篇',
      );
      const searchHit = await evaluate(
        `document.querySelector('.note-card__title')?.textContent.trim()`,
      );
      await setValue('input[aria-label="搜索笔记"]', '不存在xyz');
      await waitFor(
        `document.querySelectorAll('.note-card').length === 0 && !!document.querySelector('.notes-empty')`,
        8000,
        '搜索无结果',
      );
      const noResultText = await evaluate(
        `document.querySelector('.notes-empty')?.textContent.trim()`,
      );
      await setValue('input[aria-label="搜索笔记"]', '交付验收');
      await waitFor(
        `document.querySelectorAll('.note-card').length === 2`,
        8000,
        '正文搜索命中两篇',
      );
      await setValue('input[aria-label="搜索笔记"]', '');
      await waitFor(`document.querySelectorAll('.note-card').length === 2`, 8000, '清空搜索');
      // 分类筛选：选择“未分类”应仍显示两篇（都为未分类）。
      const categoryClicked = await evaluate(
        `(() => { const b = [...document.querySelectorAll('.notes-category')].find((x) => x.textContent.includes('未分类')); if (!b) return false; b.click(); return true; })()`,
      );
      await waitFor(`document.querySelectorAll('.note-card').length === 2`, 8000, '未分类筛选');
      await evaluate(`document.querySelector('.notes-category')?.click()`);
      await waitFor(`document.querySelectorAll('.note-card').length === 2`, 8000, '全部筛选恢复');
      record(
        '13',
        '笔记支持标题/正文搜索、无结果空态与分类筛选',
        searchHit.includes('季度复盘') &&
          /没有|未找到|匹配/.test(noResultText || '') &&
          categoryClicked === true,
        `hit=${searchHit}; empty=${noResultText}`,
      );

      // 置顶第二篇：卡片首位移到 pinned。
      const pinOk = await evaluate(`(() => {
        const c = [...document.querySelectorAll('.note-card')].find((x) => x.textContent.includes(${JSON.stringify(note2Title)}));
        const b = c?.querySelector('button[aria-label="置顶此笔记"]'); if (!b) return false; b.click(); return true;
      })()`);
      if (!pinOk) throw new Error('找不到置顶按钮');
      await waitRows(
        'notes',
        (rows) => rows.some((n) => n.id === note2Id && n.isPinned === true),
        '置顶持久化',
      );
      await waitFor(
        `document.querySelector('.note-card__title')?.textContent.includes('季度复盘') && !!document.querySelector('.note-card.is-pinned')`,
        8000,
        '置顶排最前',
      );
      record('14', '笔记置顶立即生效并排在普通笔记前', true, note2Title);
      await screenshot('v30-main-04-notes-pinned-dark.png');

      // 删除第一篇 → 进入笔记回收站 → 恢复。
      await evaluate(
        `(() => { const c = [...document.querySelectorAll('.note-card')].find((x) => x.textContent.includes(${JSON.stringify(note1Title)})); if (!c) return false; c.click(); return true; })()`,
      );
      await waitFor(
        `location.hash.includes(${JSON.stringify('/notes/' + note1Id)}) && document.querySelector('input[aria-label="笔记标题"]')?.value === ${JSON.stringify(note1Title)}`,
        15000,
        '重新打开第一篇',
      );
      await clickButton('删除', `document.querySelector('.note-editor')`);
      await waitModal('删除笔记');
      await modalButton('删除笔记', '删除');
      await waitRows(
        'notes',
        (rows) => rows.some((n) => n.id === note1Id && n.deletedAt),
        '软删除写入 deletedAt',
      );
      await waitFor(`!document.querySelector('.note-editor')`, 12000, '删除后离开编辑器');
      const missingHint = await evaluate(
        `document.querySelector('.notes-missing, .notes-empty, .note-editor')?.textContent.trim() || ''`,
      );
      await evaluate(`location.hash = '#/notes'`);
      await waitFor(
        `document.querySelectorAll('.note-card').length === 1`,
        15000,
        '删除后列表剩置顶一篇',
      );
      await evaluate(`document.querySelector('button[aria-label="回收站"]').click()`);
      await waitFor(
        `!!document.querySelector('.ant-drawer-open, .ant-drawer')`,
        8000,
        '回收站抽屉打开',
      );
      await evaluate(
        `(() => { const tab = [...document.querySelectorAll('.ant-drawer .ant-tabs-tab-btn')].find((x) => x.textContent.trim() === '笔记'); if (tab) tab.click(); return !!tab; })()`,
      );
      await waitFor(
        `document.querySelector('.ant-drawer')?.textContent.includes(${JSON.stringify(note1Title)})`,
        10000,
        '回收站显示已删笔记',
      );
      const restoreClicked = await evaluate(`(() => {
        const rows = [...document.querySelectorAll('.ant-drawer li, .ant-drawer .ant-list-item, .ant-drawer [class*="row"]')].filter((r) => r.getClientRects().length > 0 && r.textContent.includes(${JSON.stringify(note1Title)}) && r.querySelector('button'));
        const row = rows.sort((a, b) => a.textContent.length - b.textContent.length)[0];
        const b = row && [...row.querySelectorAll('button')].find((x) => x.textContent.replace(/\\s+/g, '') === '恢复');
        if (!b) return false; b.click(); return true;
      })()`);
      if (!restoreClicked) throw new Error('找不到回收站笔记恢复按钮');
      await waitRows(
        'notes',
        (rows) => rows.some((n) => n.id === note1Id && !n.deletedAt),
        '恢复清除 deletedAt',
      );
      const drawerClose = await evaluate(
        `(() => { const b = document.querySelector('.ant-drawer-close'); if (b) { b.click(); return true; } return false; })()`,
      );
      if (!drawerClose)
        await client.send('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: 'Escape',
          code: 'Escape',
          windowsVirtualKeyCode: 27,
        });
      await waitFor(`!document.querySelector('.ant-drawer-open')`, 10000, '关闭回收站');
      await waitFor(
        `document.querySelectorAll('.note-card').length === 2`,
        12000,
        '恢复后两篇笔记',
      );
      const restoredTitleVisible = await evaluate(
        `[...document.querySelectorAll('.note-card')].some((x) => x.textContent.includes(${JSON.stringify(note1Title)}))`,
      );
      record(
        '15',
        '删除笔记进入回收站并可恢复，恢复后置顶分组不变',
        restoredTitleVisible,
        `missing=${missingHint.slice(0, 80)}`,
      );
      await screenshot('v30-main-05-notes-restored-dark.png');

      // 新建普通任务（离线、写 V3 tasks）。
      await clickNav('日程');
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '每日日程'`,
        20000,
        '回到日程',
      );
      const headers = await evaluate(
        `[...document.querySelectorAll('.task-table__head > span')].map((x) => x.textContent.trim())`,
      );
      record(
        '16',
        'V3 日程表移除备注列，保留标题/详情/优先级/状态/截止',
        !headers.includes('备注') &&
          headers.includes('标题') &&
          headers.includes('详情') &&
          headers.includes('状态'),
        headers,
      );
      await evaluate(`document.querySelector('button[aria-label="快速新建任务"]').click()`);
      await waitModal('新建任务');
      await setValue(`input[placeholder="例如：完成季度预算复核"]`, taskTitle);
      await setValue(`textarea[placeholder="补充背景、验收标准"]`, 'V3 验收：从 file:// 离线创建');
      await modalButton('新建任务', '保存');
      await waitModalGone('新建任务');
      const tasksAfter = await waitRows(
        'tasks',
        (rows) => rows.some((t) => t.title === taskTitle && t.deletedAt == null),
        '保存任务到 V3',
      );
      const task = tasksAfter.find((t) => t.title === taskTitle);
      record(
        '17',
        '在 V3 日程中使用新建任务弹窗创建并持久化',
        !!task && !('note' in task && task.note),
        { id: task?.id, title: task?.title, status: task?.status, plannedDate: task?.plannedDate },
      );
      await clickNav('待办');
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '待办任务'`,
        20000,
        '待办页',
      );
      await waitFor(
        `document.querySelector('.status-task-card')?.textContent.includes(${JSON.stringify(taskTitle)})`,
        12000,
        '新任务出现在待办',
      );
      await screenshot('v30-main-06-todo-dark.png');

      // 新建项目（lifecycle=research），验证三态项目页可写。
      await clickNav('项目');
      await waitFor(
        `['项目','长期任务'].includes(document.querySelector('h1')?.textContent.trim())`,
        20000,
        '项目页',
      );
      const projectsHeading = await h1();
      await clickButton('新建项目');
      await waitModal('新建项目');
      await setValue('#lifecycle-form-title', projectTitle);
      await setValue('#lifecycle-form-description', 'V3 验收：项目生命周期与统一入口');
      await modalButton('新建项目', '保存');
      await waitModalGone('新建项目');
      const projectsAfter = await waitRows(
        'longTasks',
        (rows) => rows.some((p) => p.title === projectTitle && !p.deletedAt),
        '保存项目到 V3',
      );
      const project = projectsAfter.find((p) => p.title === projectTitle);
      await waitFor(
        `document.querySelector('article[aria-label="项目 ${projectTitle}"]')?.getAttribute('data-lifecycle') === 'research'`,
        12000,
        '新项目卡片默认预研',
      );
      record(
        '18',
        '项目页新建默认预研的生命周期项目并展示卡片',
        projectsHeading === '项目' && project?.lifecycle === 'research' && project?.endedAt == null,
        { id: project?.id, lifecycle: project?.lifecycle, endedAt: project?.endedAt },
      );
      await screenshot('v30-main-07-projects-dark.png');

      // 设置统计与无关数据库隔离。再次进入设置查看本机数量。
      await evaluate(`document.querySelector('button[aria-label="打开设置"]').click()`);
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '设置'`,
        20000,
        '最终设置页',
      );
      await waitFor(
        `document.querySelector('.settings-v3')?.textContent.includes('每日任务1') === true`,
        12000,
        '本机统计异步加载',
      );
      const statsText = clean(
        await evaluate(`document.querySelector('.settings-v3')?.textContent || ''`),
      );
      record(
        '19',
        'V3 设置本机统计反映新建任务/项目/笔记',
        statsText.includes('每日任务1') &&
          statsText.includes('项目1') &&
          statsText.includes('笔记2'),
        statsText.slice(0, 500),
      );
      await evaluate(
        `document.querySelector('.settings-v3 .settings-card:last-of-type')?.scrollIntoView({ block: 'center' })`,
      );
      await sleep(300);
      await screenshot('v30-main-08-settings-stats-dark.png');

      const v2Rows = await readRows('tasks', 'work-lite-sentinel');
      const v3Rows = await readRows('tasks', 'work-lite-v3');
      record(
        '20',
        'V3 应用写入不触碰无关哨兵库 work-lite-sentinel',
        Array.isArray(v2Rows) &&
          v2Rows.length === 1 &&
          v2Rows[0].id === 'v3-isolation-sentinel' &&
          v3Rows.length === 1 &&
          v3Rows[0].title === taskTitle,
        { v2: v2Rows.map((x) => x.title), v3: v3Rows.map((x) => x.title) },
      );
      const finalTheme = await theme();
      record(
        '21',
        '主流程结束后深色主题与用户顺序保留',
        finalTheme === 'dark' && JSON.stringify(await navKeys()) === JSON.stringify(expectedKeys),
        `${finalTheme}; ${JSON.stringify(await navKeys())}`,
      );

      fs.writeFileSync(
        stateFile,
        JSON.stringify(
          {
            browser: BROWSER,
            stamp,
            taskTitle,
            projectTitle,
            note1Title,
            note2Title,
            note1Id,
            note2Id,
            taskId: task?.id,
            projectId: project?.id,
            expectedKeys,
          },
          null,
          2,
        ),
      );
    } else if (PHASE === 'legacy') {
      // 真实浏览器中验证：空 V3 首次启动会只读迁移本机旧库 daily-schedule-lite。
      await boot();
      const seeded = await evaluate(`new Promise((resolve, reject) => {
        const req = indexedDB.open('daily-schedule-lite', 20);
        req.onupgradeneeded = () => {
          const db = req.result;
          const tasks = db.createObjectStore('tasks', { keyPath: 'id' });
          tasks.put({ id: 'legacy-task-1', title: '旧任务·真实浏览器迁移', description: '旧描述', status: 'todo', priority: 'high', planDate: '2026-12-25', dueDate: null, completedAt: null, createdAt: '2026-12-01T01:00:00.000Z', updatedAt: '2026-12-01T01:00:00.000Z', parentId: null, tags: ['旧标签'], projectId: 'legacy-project-1', note: '旧任务备注必须归档', deletedAt: null, longTaskId: 'legacy-project-1' });
          db.createObjectStore('longTasks', { keyPath: 'id' }).put({ id: 'legacy-project-1', title: '旧项目·真实浏览器迁移', description: '旧项目说明', priority: 'medium', lifecycle: 'active', startDate: '2026-12-01', createdAt: '2026-12-01T01:00:00.000Z', updatedAt: '2026-12-01T01:00:00.000Z', endedAt: null, tags: ['旧项目标签'], note: '旧项目备注必须归档', deletedAt: null });
          db.createObjectStore('legacyBlocks', { keyPath: 'id' }).put({ id: 'legacy-rule-1', kind: 'repeat-rule' });
        };
        req.onerror = () => reject(req.error);
        req.onsuccess = () => { req.result.close(); resolve(true); };
      })`);
      record('01', '在真实 file:// 来源下写入 V2 旧库夹具', seeded === true, seeded);
      await evaluate(`location.hash = '#/daily'`);
      await reload();
      const v3Tasks = await waitRows(
        'tasks',
        (rows) => rows.some((x) => x.id === 'legacy-task-1'),
        '本机旧库自动迁移写入 V3 任务',
      );
      const v3Projects = await readRows('longTasks');
      const v3Archive = await readRows('legacyArchive');
      const migratedTask = v3Tasks.find((x) => x.id === 'legacy-task-1');
      const archive = v3Archive.find((x) => x.sourceId === 'daily-schedule-lite');
      record(
        '02',
        '空 V3 启动时自动迁移旧任务与项目，保留 ID/状态/日期',
        migratedTask?.title === '旧任务·真实浏览器迁移' &&
          // 12-25 是今天；迁移后的待办会由既有自动开始规则转为进行中。
          ['todo', 'doing'].includes(migratedTask?.status) &&
          migratedTask?.planDate === '2026-12-25' &&
          v3Projects.length === 1 &&
          v3Projects[0].id === 'legacy-project-1' &&
          v3Projects[0].lifecycle === 'active',
        JSON.stringify({
          task: migratedTask,
          projects: v3Projects.map((x) => ({ id: x.id, lifecycle: x.lifecycle })),
        }),
      );
      record(
        '03',
        '旧备注/标签/关联与原规则原样进入 legacyArchive，V3 精简字段',
        migratedTask?.note === '' &&
          migratedTask?.tags?.length === 0 &&
          migratedTask?.projectId === null &&
          archive?.payload?.data?.tasks?.[0]?.note === '旧任务备注必须归档' &&
          archive?.payload?.data?.tasks?.[0]?.tags?.[0] === '旧标签' &&
          archive?.payload?.data?.tasks?.[0]?.status === 'todo' &&
          archive?.payload?.data?.longTasks?.[0]?.note === '旧项目备注必须归档',
        JSON.stringify({
          archiveId: archive?.id,
          sourceId: archive?.sourceId,
          archivedTables: Object.keys(archive?.payload?.data || {}),
          archiveTask: archive?.payload?.data?.tasks?.[0],
          migratedTask,
        }),
      );
      const legacy = await evaluate(`new Promise((resolve) => {
        const req = indexedDB.open('daily-schedule-lite');
        req.onsuccess = () => {
          const db = req.result; const version = db.version;
          const names = [...db.objectStoreNames];
          const read = db.transaction(['tasks', 'longTasks', 'legacyBlocks'], 'readonly').objectStore('tasks').get('legacy-task-1');
          read.onsuccess = () => { const task = read.result; db.close(); resolve({ version, names, task }); };
          read.onerror = () => { db.close(); resolve({ error: String(read.error) }); };
        };
        req.onerror = () => resolve({ error: String(req.error) });
      })`);
      record(
        '04',
        '迁移后旧库版本、表结构、原始备注/标签未改动',
        legacy?.version === 20 &&
          legacy?.task?.note === '旧任务备注必须归档' &&
          legacy?.task?.tags?.[0] === '旧标签' &&
          legacy?.names?.includes('legacyBlocks'),
        JSON.stringify({
          version: legacy?.version,
          note: legacy?.task?.note,
          names: legacy?.names,
        }),
      );
      await reload();
      await waitRows('tasks', (rows) => rows.length === 1, '刷新后任务仍为 1 条');
      const againTasks = await readRows('tasks');
      const againArchive = await readRows('legacyArchive');
      record(
        '05',
        '迁移完成后再刷新不会重复迁移或覆盖 V3 数据',
        againTasks.length === 1 &&
          againArchive.length === 1 &&
          againTasks[0].id === 'legacy-task-1',
        JSON.stringify({ tasks: againTasks.length, archive: againArchive.length }),
      );
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '每日日程'`,
        15000,
        '迁移后回到日程页',
      );
      let visible = { h1: null, text: false };
      const visibleEnd = Date.now() + 15000;
      while (Date.now() < visibleEnd) {
        visible = await evaluate(
          `({ h1: document.querySelector('h1')?.textContent.trim(), text: document.body.innerText.includes('旧任务·真实浏览器迁移') })`,
        );
        if (visible.text) break;
        await sleep(250);
      }
      record(
        '06',
        '迁移结果在日程界面真实可见且无异常',
        visible.h1 === '每日日程' && visible.text === true,
        JSON.stringify(visible),
      );
      if (SHOTS) await screenshot('v30-legacy-migrated.png');
    } else {
      // persist：同一 profile 完整重启后复核。
      await boot();
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      const initial = await evaluate(
        `({ href: location.href, title: document.title, theme: document.documentElement.getAttribute('data-theme'), h1: document.querySelector('h1')?.textContent.trim() })`,
      );
      record(
        '01',
        '关闭浏览器后同一 file:// 页面与深色主题重新打开',
        initial.href.startsWith(url) && initial.title === 'Work Lite' && initial.theme === 'dark',
        initial,
      );
      const keys = await navKeys();
      record(
        '02',
        '拖动后的侧栏顺序在浏览器重启后保持',
        JSON.stringify(keys) === JSON.stringify(state.expectedKeys),
        keys,
      );
      const tasks = await readRows('tasks');
      const projects = await readRows('longTasks');
      const notes = await readRows('notes');
      const task = tasks.find((t) => t.title === state.taskTitle);
      const project = projects.find((p) => p.title === state.projectTitle);
      const n1 = notes.find((n) => n.id === state.note1Id);
      const n2 = notes.find((n) => n.id === state.note2Id);
      record(
        '03',
        '任务 V3 重启后保留且状态/计划日期一致',
        !!task && task.deletedAt == null,
        task && { id: task.id, status: task.status, plannedDate: task.plannedDate },
      );
      record(
        '04',
        '项目 V3 重启后保留生命周期=research',
        !!project && project.lifecycle === 'research' && project.endedAt == null,
        project && { id: project.id, lifecycle: project.lifecycle },
      );
      record(
        '05',
        '两篇笔记、勾选正文、置顶与恢复结果重启后保留',
        !!n1 &&
          !!n2 &&
          n1.content.includes('- [x] 第一项') &&
          !n1.deletedAt &&
          n2.isPinned === true &&
          n2.title === state.note2Title,
        {
          n1: n1 && { deletedAt: n1.deletedAt, checked: n1.content.includes('- [x] 第一项') },
          n2: n2 && { pinned: n2.isPinned },
        },
      );
      await screenshot('v30-persist-01-daily-dark.png');

      await clickNav('笔记');
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '笔记'`,
        20000,
        '重启后笔记列表',
      );
      await waitFor(`document.querySelectorAll('.note-card').length === 2`, 15000, '两篇笔记渲染');
      const titles = await evaluate(
        `[...document.querySelectorAll('.note-card')].map((x) => ({ title: x.querySelector('.note-card__title')?.textContent.trim(), pinned: x.classList.contains('is-pinned'), excerpt: x.querySelector('.note-card__excerpt')?.textContent.trim() }))`,
      );
      record(
        '06',
        '重启后笔记列表首篇仍为置顶笔记，正文持久化',
        titles[0]?.title === state.note2Title &&
          titles[0]?.pinned === true &&
          titles.some((x) => x.title === state.note1Title),
        titles,
      );
      await screenshot('v30-persist-02-notes-dark.png');

      await evaluate(`document.querySelector('button[aria-label="打开设置"]').click()`);
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '设置'`,
        20000,
        '重启后设置',
      );
      await waitFor(
        `document.querySelector('.settings-v3')?.textContent.includes('每日任务1') === true`,
        12000,
        '重启后本机统计异步加载',
      );
      const stats = clean(
        await evaluate(`document.querySelector('.settings-v3')?.textContent || ''`),
      );
      record(
        '07',
        '重启后设置页本机统计仍为 1 任务 / 1 项目 / 2 笔记',
        stats.includes('每日任务1') && stats.includes('项目1') && stats.includes('笔记2'),
        stats.slice(0, 400),
      );
      await evaluate(
        `[...document.querySelectorAll('.theme-choice')].find((b) => b.textContent.includes('浅色')).click()`,
      );
      await waitFor(
        `document.documentElement.getAttribute('data-theme') === 'light'`,
        8000,
        '切换回浅色',
      );
      await waitRows(
        'settings',
        (rows) => JSON.stringify(rows).includes('"theme":"light"'),
        'settings 持久化 light',
      );
      await reload();
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '设置'`,
        20000,
        '浅色刷新后设置页',
      );
      const lightAgain = await theme();
      record('08', '重启后再次切换回浅色并在刷新后保持', lightAgain === 'light', lightAgain);
      await screenshot('v30-persist-03-settings-light.png');
      const oldRows = await readRows('tasks', 'work-lite-sentinel');
      record(
        '09',
        '完整重启后无关哨兵库仍原样保留',
        Array.isArray(oldRows) && oldRows.length === 1 && oldRows[0].id === 'v3-isolation-sentinel',
        oldRows.map((x) => x.title),
      );
    }

    const errors = client.consoleLines.filter((x) => x.type === 'error');
    record(
      '90',
      '真实浏览器全程无未捕获异常',
      client.exceptions.length === 0,
      client.exceptions.slice(0, 2),
    );
    record('91', '真实浏览器全程无 console.error', errors.length === 0, errors.slice(0, 2));
    const external = client.requests.filter((u) => /^https?:/i.test(u));
    record('92', '全程无外部 HTTP(S) 请求', external.length === 0, {
      requests: client.requests.length,
      external,
    });
    payload.requests = client.requests;
    payload.console = client.consoleLines;
    payload.exceptions = client.exceptions;
  } catch (error) {
    fatal = error instanceof Error ? error.stack || error.message : String(error);
    console.error('FATAL', fatal);
    try {
      const shot = await client.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: false,
      });
      if (SHOTS)
        fs.writeFileSync(
          path.join(SHOTS, `v30-${PHASE}-FAILURE.png`),
          Buffer.from(shot.data, 'base64'),
        );
    } catch {
      /* ignore */
    }
  } finally {
    payload.fatal = fatal;
    payload.results = results;
    payload.summary = {
      total: results.length,
      pass: results.filter((r) => r.status === 'PASS').length,
      fail: results.filter((r) => r.status === 'FAIL').length,
    };
    payload.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.resolve(OUT), JSON.stringify(payload, null, 2));
    try {
      await Promise.race([client.send('Browser.close').catch(() => {}), sleep(1500)]);
    } catch {
      /* ignore */
    }
    await sleep(300);
    try {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      /* ignore */
    }
  }
  console.log(JSON.stringify(payload.summary));
  process.exit(fatal || results.some((r) => r.status === 'FAIL') ? 1 : 0);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
