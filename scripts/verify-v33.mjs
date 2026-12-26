/**
 * V3.0 自定义笔记分类补充验收（Chrome / Edge，file://，独立临时 profile）。
 *
 *   node scripts/verify-v33.mjs --phase=main --app=Work_Lite_Offline/index.html
 *     --profile=.verify/v33-chrome-profile --out=.verify/v33-chrome-main.json
 *     --shots=.verify/v33-chrome-shots --port=9733
 *   node scripts/verify-v33.mjs --phase=persist ... （使用同一 profile，不清理）
 *
 * 不访问既有用户 profile，不使用任何关闭浏览器安全策略的参数。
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
const OUT = args.out || '.verify/v33-main.json';
const SHOTS = args.shots ? path.resolve(args.shots) : '';
const PORT = Number(args.port || 9733);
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
    detail: detail == null ? '' : typeof detail === 'string' ? detail.slice(0, 1500) : detail,
  });
  console.log(
    `[${ok ? 'PASS' : 'FAIL'}] ${id} ${name} :: ${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 700)}`,
  );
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
const labels = (items) => items.map((item) => item.label).join(',');
const counts = (items) => items.map((item) => item.count).join(',');

async function run() {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  if (PHASE === 'main' && fs.existsSync(PROFILE)) {
    fs.rmSync(PROFILE, { recursive: true, force: true });
  }
  if (PHASE === 'main' && SHOTS && fs.existsSync(SHOTS)) {
    fs.rmSync(SHOTS, { recursive: true, force: true });
    fs.mkdirSync(SHOTS, { recursive: true });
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
      let lastError = '';
      while (Date.now() < end) {
        try {
          if (await evaluate(`!!(${expression})`)) return true;
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
        }
        await sleep(150);
      }
      throw new Error('等待超时：' + (label || expression) + (lastError ? `；${lastError}` : ''));
    };
    const screenshot = async (name) => {
      if (!SHOTS) return;
      await sleep(550);
      const shot = await client.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: false,
      });
      fs.writeFileSync(path.join(SHOTS, name), Buffer.from(shot.data, 'base64'));
    };
    const boot = async () => {
      await waitFor(`document.querySelector('h1') !== null`, 30000, '应用挂载 h1');
      await waitFor(`document.querySelectorAll('.app-nav a').length === 6`, 15000, '导航就绪');
    };
    await boot();
    payload.database = await evaluate(`new Promise((resolve) => {
      const req = indexedDB.databases();
      req.then((rows) => resolve(rows.map((item) => item.name + '@' + item.version))).catch((error) => resolve(String(error)));
    })`);
    record(
      '01',
      '离线入口为 file:// 且挂载 V3.0 导航、数据库 work-lite-v3',
      url.startsWith('file:///') &&
        (await evaluate(`location.protocol`)) === 'file:' &&
        payload.database.some((item) => item.startsWith('work-lite-v3@')),
      { url: await evaluate(`location.href`), databases: payload.database },
    );

    const readRows = async (name) =>
      evaluate(`new Promise((resolve) => {
        const req = indexedDB.open('work-lite-v3');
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
      throw new Error('等待数据库超时：' + label + ' :: ' + JSON.stringify(last)?.slice(0, 900));
    };
    const categories = async () => {
      const rows = await readRows('settings');
      const row = rows.find((item) => item.key === 'note-categories');
      return row?.value ?? [];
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
    const clickByAria = async (label) => {
      const ok = await evaluate(`(() => {
        const b = [...document.querySelectorAll('button[aria-label]')].find((x) => x.getClientRects().length > 0 && x.getAttribute('aria-label') === ${JSON.stringify(label)});
        if (!b) return false; b.click(); return true;
      })()`);
      if (!ok) throw new Error('找不到 aria 按钮：' + label);
    };
    const visibleModal = (title) =>
      `([...document.querySelectorAll('.ant-modal')].find((m) => m.getClientRects().length > 0 && (m.querySelector('.ant-modal-title')?.textContent.includes(${JSON.stringify(title)}) || m.querySelector('.ant-modal-confirm-title')?.textContent.includes(${JSON.stringify(title)}))) || null)`;
    const waitModal = (title, timeout = 12000) =>
      waitFor(`${visibleModal(title)} !== null`, timeout, '弹窗打开：' + title);
    const waitModalGone = (title, timeout = 15000) =>
      waitFor(`${visibleModal(title)} === null`, timeout, '弹窗关闭：' + title);
    const snapshot = () =>
      evaluate(`(() => ({
        route: location.hash,
        title: document.querySelector('h1')?.textContent.trim(),
        filters: [...document.querySelectorAll('.notes-category')].map((b) => ({
          label: b.querySelector('span')?.textContent.trim(),
          count: Number(b.querySelector('.notes-category__count')?.textContent),
          active: b.getAttribute('aria-pressed') === 'true',
        })),
        cards: [...document.querySelectorAll('.note-card')].map((card) => ({
          title: card.querySelector('.note-card__title')?.textContent.trim(),
          label: card.querySelector('.note-tag')?.textContent.trim(),
        })),
        modals: [...document.querySelectorAll('.ant-modal')].filter((m) => m.getClientRects().length > 0).map((m) => m.querySelector('.ant-modal-title')?.textContent.trim() || m.querySelector('.ant-modal-confirm-title')?.textContent.trim()),
      }))()`);
    const waitListCounts = (expectedCounts, cardCount) =>
      waitFor(
        `(() => {
          const f = [...document.querySelectorAll('.notes-category')];
          return f.length > 0
            && f.map((b) => b.querySelector('.notes-category__count')?.textContent.trim()).join(',') === ${JSON.stringify(expectedCounts)}
            && document.querySelectorAll('.note-card').length === ${cardCount};
        })()`,
        15000,
        '列表计数 ' + expectedCounts,
      );
    const openCategoryPicker = async () => {
      const ok = await evaluate(`(() => {
        const s = document.querySelector('.note-editor__category .ant-select-selector');
        if (!s) return false;
        s.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, button: 0 }));
        return true;
      })()`);
      if (!ok) throw new Error('找不到笔记分类下拉框');
    };
    const chooseCategory = async (label) => {
      const wanted = clean(label);
      await waitFor(
        `[...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')].some((o) => o.getClientRects().length > 0 && o.textContent.trim() === ${JSON.stringify(label)})`,
        8000,
        '分类选项：' + label,
      );
      const ok = await evaluate(`(() => {
        const o = [...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')].find((x) => x.getClientRects().length > 0 && x.textContent.trim() === ${JSON.stringify(label)});
        if (!o) return false;
        o.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, button: 0 }));
        o.click();
        return true;
      })()`);
      if (!ok) throw new Error('分类选项未点击：' + wanted);
      await sleep(250);
    };
    const addCategory = async (name) => {
      await setValue('input[aria-label="新分类名称"]', name);
      await clickButton('新增分类', visibleModal('管理分类'));
    };
    const titleInput = 'input[aria-label="笔记标题"]';
    const bodyInput = 'textarea[aria-label="笔记正文"]';
    const createNote = async (title, body, categoryLabel) => {
      await clickButton('新建笔记');
      await waitFor(
        `document.querySelector(${JSON.stringify(titleInput)}) !== null`,
        12000,
        '笔记编辑器打开',
      );
      await waitFor(
        `document.querySelector('[role="status"]')?.textContent.includes('已保存')`,
        12000,
        '新笔记已保存',
      );
      await openCategoryPicker();
      await chooseCategory(categoryLabel);
      await setValue(titleInput, title);
      await setValue(bodyInput, body);
    };
    const openNote = async (title) => {
      const ok = await evaluate(`(() => {
        const card = [...document.querySelectorAll('.note-card')].find((c) => c.querySelector('.note-card__title')?.textContent.trim() === ${JSON.stringify(title)});
        if (!card) return false; card.click(); return true;
      })()`);
      if (!ok) throw new Error('找不到笔记卡片：' + title);
      await waitFor(
        `document.querySelector(${JSON.stringify(titleInput)})?.value === ${JSON.stringify(title)}`,
        12000,
        '笔记详情加载：' + title,
      );
    };
    const managerRows = () =>
      evaluate(`(() => {
        const m = ${visibleModal('管理分类')};
        return m ? [...m.querySelectorAll('.note-category-manager__row')].map((row) => ({
          text: row.textContent.replace(/\\s+/g, ' ').trim(),
          builtin: row.classList.contains('is-builtin'),
          buttons: [...row.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') || b.textContent.trim()),
        })) : [];
      })()`);

    if (PHASE === 'main') {
      const stamp = `${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Date.now().toString().slice(-6)}`;
      const firstTitle = `分类验收-摘抄篇-${stamp}`;
      const secondTitle = `分类验收-行车篇-${stamp}`;
      const firstBody = '第一篇正文：慢慢来，比较快。\n保留原始内容与可编辑性。';
      const secondBody = '第二篇正文：今天检查了轮胎。';
      const updatedBody = firstBody + '\n删除分类后仍可编辑。';
      const excerptName = '摘抄';
      const vehicleName = '车辆保养';
      const renamedName = '爱车养护';

      await clickNav('笔记');
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '笔记'`,
        15000,
        '笔记列表标题',
      );
      await waitFor(`document.querySelector('.notes-category') !== null`, 15000, '分类筛选出现');
      let ui = await snapshot();
      record(
        '02',
        '初始笔记首页保留四个内置分类并默认选中全部',
        labels(ui.filters) === '全部,工作,学习,生活,未分类' &&
          counts(ui.filters) === '0,0,0,0,0' &&
          ui.filters[0].active === true,
        ui.filters,
      );

      await clickButton('管理分类');
      await waitModal('管理分类');
      let rows = await managerRows();
      record(
        '03',
        '分类管理弹窗区分四个内置分类并受保护，不显示修改/删除操作',
        rows.length === 4 &&
          rows.every(
            (row) =>
              row.builtin &&
              row.text.includes('内置') &&
              row.text.includes('受保护') &&
              row.buttons.length === 0,
          ),
        rows,
      );
      await screenshot('v33-main-01-manager-builtin.png');

      await clickButton('新增分类', visibleModal('管理分类'));
      await waitFor(
        `${visibleModal('管理分类')}?.querySelector('[role="alert"]')?.textContent.includes('分类名称不能为空')`,
        8000,
        '空名校验',
      );
      record(
        '04',
        '新增分类输入为空时显示行内错误且不写入数据库',
        (await categories()).length === 0,
        await evaluate(`${visibleModal('管理分类')}?.querySelector('[role="alert"]')?.textContent`),
      );

      await addCategory(`  ${excerptName}  `);
      await waitFor(
        `${visibleModal('管理分类')}?.textContent.includes(${JSON.stringify(excerptName)}) && !${visibleModal('管理分类')}?.querySelector('[role="alert"]')`,
        10000,
        '新增摘抄成功',
      );
      let cats = await categories();
      record(
        '05',
        '可从首页新增自定义分类，首尾空白被整理并即时列在管理弹窗',
        cats.length === 1 && cats[0].name === excerptName && (await managerRows()).length === 5,
        cats,
      );

      await addCategory(excerptName);
      await waitFor(
        `${visibleModal('管理分类')}?.querySelector('[role="alert"]')?.textContent.includes('分类名称已存在')`,
        8000,
        '重名校验',
      );
      record(
        '06',
        '新增同名自定义分类被拒绝并提示重名',
        (await categories()).length === 1,
        await evaluate(`${visibleModal('管理分类')}?.querySelector('[role="alert"]')?.textContent`),
      );
      await addCategory('工作');
      await waitFor(
        `${visibleModal('管理分类')}?.querySelector('[role="alert"]')?.textContent.includes('内置分类重复')`,
        8000,
        '内置重名校验',
      );
      record(
        '07',
        '新增名称与内置分类重复时被拒绝',
        (await categories()).length === 1,
        await evaluate(`${visibleModal('管理分类')}?.querySelector('[role="alert"]')?.textContent`),
      );

      await addCategory(vehicleName);
      await waitFor(
        `${visibleModal('管理分类')}?.textContent.includes(${JSON.stringify(vehicleName)}) && !${visibleModal('管理分类')}?.querySelector('[role="alert"]')`,
        10000,
        '新增车辆保养成功',
      );
      cats = await categories();
      record(
        '08',
        '两个自定义分类按创建顺序保存',
        cats.map((item) => item.name).join(',') === `${excerptName},${vehicleName}`,
        cats.map((item) => ({ id: item.id, name: item.name })),
      );
      await screenshot('v33-main-02-manager-custom.png');

      await clickButton('完成', visibleModal('管理分类'));
      await waitModalGone('管理分类');
      ui = await snapshot();
      record(
        '09',
        '关闭管理弹窗后自定义分类立即出现在首页筛选区，排在内置分类之后并显示数量 0',
        labels(ui.filters) === `全部,工作,学习,生活,未分类,${excerptName},${vehicleName}` &&
          counts(ui.filters) === '0,0,0,0,0,0,0',
        ui.filters,
      );
      await screenshot('v33-main-03-filters-added.png');

      await createNote(firstTitle, firstBody, excerptName);
      let notes = await waitRows(
        'notes',
        (list) =>
          list.length === 1 &&
          list[0].title === firstTitle &&
          list[0].content === firstBody &&
          list[0].category === cats[0].id,
        '新建笔记保存标题正文和自定义分类',
        8000,
      );
      const firstId = notes[0].id;
      record(
        '10',
        '新建笔记时可选择刚创建的自定义分类，自动保存标题、正文和分类 ID',
        notes[0].category === cats[0].id &&
          notes[0].title === firstTitle &&
          notes[0].content === firstBody,
        notes.map((note) => ({ id: note.id, title: note.title, category: note.category })),
      );
      await waitFor(
        `document.querySelector('[role="status"]')?.textContent.includes('已保存')`,
        10000,
        '笔记已保存状态',
      );
      await screenshot('v33-main-04-editor-custom.png');

      await clickButton('返回笔记列表');
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '笔记'`,
        12000,
        '返回笔记列表',
      );
      await waitListCounts('1,0,0,0,0,1,0', 1);
      ui = await snapshot();
      record(
        '11',
        '保存后列表计数更新为全部 1、摘抄 1，卡片显示自定义分类标签',
        counts(ui.filters) === '1,0,0,0,0,1,0' &&
          ui.cards.some((card) => card.title === firstTitle && card.label === excerptName),
        ui,
      );

      await createNote(secondTitle, secondBody, excerptName);
      notes = await waitRows(
        'notes',
        (list) =>
          list.length === 2 &&
          list.some(
            (note) =>
              note.title === secondTitle &&
              note.content === secondBody &&
              note.category === cats[0].id,
          ),
        '第二篇摘抄笔记保存',
        8000,
      );
      const secondId = notes.find((note) => note.title === secondTitle).id;
      record(
        '12',
        '第二篇笔记同样可归入自定义分类',
        notes.length === 2,
        notes.map((note) => ({ title: note.title, category: note.category })),
      );
      await clickButton('返回笔记列表');
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '笔记'`,
        12000,
        '再次返回笔记列表',
      );
      await waitListCounts('2,0,0,0,0,2,0', 2);
      ui = await snapshot();
      record(
        '13',
        '分类计数随第二篇笔记增加：全部 2、摘抄 2',
        counts(ui.filters) === '2,0,0,0,0,2,0' && ui.cards.length === 2,
        ui.filters,
      );

      await openNote(firstTitle);
      await waitFor(
        `document.querySelector('.note-editor__category .ant-select-selection-item')?.textContent.trim() === ${JSON.stringify(excerptName)}`,
        8000,
        '编辑器显示原分类摘抄',
      );
      const beforeEdit = (await readRows('notes')).find((note) => note.id === firstId);
      await openCategoryPicker();
      await chooseCategory(vehicleName);
      notes = await waitRows(
        'notes',
        (list) => list.some((note) => note.id === firstId && note.category === cats[1].id),
        '编辑笔记改为车辆保养',
      );
      const afterEdit = notes.find((note) => note.id === firstId);
      record(
        '14',
        '编辑已有笔记可改选另一个自定义分类，笔记 ID、标题、正文和另一篇笔记不受影响',
        afterEdit.id === firstId &&
          afterEdit.title === firstTitle &&
          afterEdit.content === beforeEdit.content &&
          notes.find((note) => note.id === secondId)?.category === cats[0].id,
        {
          before: { id: beforeEdit.id, category: beforeEdit.category },
          after: { id: afterEdit.id, category: afterEdit.category },
        },
      );
      await screenshot('v33-main-05-editor-recategorized.png');
      await clickButton('返回笔记列表');
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '笔记'`,
        12000,
        '改分类后返回列表',
      );
      await waitListCounts('2,0,0,0,0,1,1', 2);
      ui = await snapshot();
      record(
        '15',
        '改分类后筛选计数同步：全部 2、摘抄 1、车辆保养 1，卡片标签随分类显示',
        counts(ui.filters) === '2,0,0,0,0,1,1' &&
          ui.cards.find((card) => card.title === firstTitle)?.label === vehicleName &&
          ui.cards.find((card) => card.title === secondTitle)?.label === excerptName,
        ui,
      );
      await screenshot('v33-main-06-counts-after-edit.png');

      await clickButton('管理分类');
      await waitModal('管理分类');
      await clickByAria(`修改分类 ${vehicleName}`);
      await waitFor(
        `document.querySelector('input[aria-label=${JSON.stringify(`修改分类名称 ${vehicleName}`)}]')?.value === ${JSON.stringify(vehicleName)}`,
        8000,
        '改名输入框',
      );
      await setValue(
        `input[aria-label=${JSON.stringify(`修改分类名称 ${vehicleName}`)}]`,
        renamedName,
      );
      await clickButton('保存', visibleModal('管理分类'));
      cats = await waitRows(
        'settings',
        (rows) => {
          const list = rows.find((item) => item.key === 'note-categories')?.value ?? [];
          return list.length === 2 && list[1].name === renamedName;
        },
        '改名写库',
      ).then((rows) => rows.find((item) => item.key === 'note-categories').value);
      notes = await readRows('notes');
      record(
        '16',
        '修改自定义分类名称后 ID 不变，原笔记仍关联同一分类 ID 且改名即时显示在管理弹窗',
        cats[1].id === afterEdit.category &&
          cats[1].name === renamedName &&
          notes.find((note) => note.id === firstId)?.category === afterEdit.category &&
          (await evaluate(
            `${visibleModal('管理分类')}?.textContent.includes(${JSON.stringify(renamedName)})`,
          )) === true,
        {
          categories: cats.map((item) => ({ id: item.id, name: item.name })),
          noteCategory: notes.find((note) => note.id === firstId)?.category,
        },
      );
      await screenshot('v33-main-07-manager-renamed.png');
      await clickButton('完成', visibleModal('管理分类'));
      await waitModalGone('管理分类');
      ui = await snapshot();
      record(
        '17',
        '改名后首页筛选按钮与笔记卡片即时显示新名称，计数保持全部 2、摘抄 1、爱车养护 1',
        counts(ui.filters) === '2,0,0,0,0,1,1' &&
          ui.filters.some((item) => item.label === renamedName) &&
          !ui.filters.some((item) => item.label === vehicleName) &&
          ui.cards.find((card) => card.title === firstTitle)?.label === renamedName,
        ui,
      );
      await screenshot('v33-main-08-renamed-list.png');

      await clickButton('管理分类');
      await waitModal('管理分类');
      await clickByAria(`删除分类 ${renamedName}`);
      await waitModal(`删除分类「${renamedName}」？`);
      const confirmText = await evaluate(
        `${visibleModal(`删除分类「${renamedName}」？`)}?.textContent.replace(/\\s+/g, ' ').trim()`,
      );
      record(
        '18',
        '删除自定义分类前显示二次确认，明确说明笔记不会被删除将归入未分类',
        confirmText.includes('删除分类') &&
          confirmText.includes(`删除分类「${renamedName}」？`) &&
          confirmText.includes('不会被删除') &&
          confirmText.includes('未分类'),
        confirmText,
      );
      await screenshot('v33-main-09-delete-confirm.png');
      await clickButton('取消', visibleModal(`删除分类「${renamedName}」？`));
      await waitModalGone(`删除分类「${renamedName}」？`);
      cats = await categories();
      notes = await readRows('notes');
      record(
        '19',
        '删除确认点取消不产生任何数据变更，分类和原笔记关联仍保留',
        cats.some((item) => item.id === afterEdit.category && item.name === renamedName) &&
          notes.find((note) => note.id === firstId)?.category === afterEdit.category,
        { categories: cats, noteCategory: notes.find((note) => note.id === firstId)?.category },
      );
      await clickByAria(`删除分类 ${renamedName}`);
      await waitModal(`删除分类「${renamedName}」？`);
      await clickButton('删除分类', visibleModal(`删除分类「${renamedName}」？`));
      cats = await waitRows(
        'settings',
        (rows) => {
          const list = rows.find((item) => item.key === 'note-categories')?.value ?? [];
          return list.length === 1 && list[0].id === cats[0].id;
        },
        '删除自定义分类写库',
      ).then((rows) => rows.find((item) => item.key === 'note-categories').value);
      notes = await waitRows(
        'notes',
        (list) =>
          list.length === 2 &&
          list.find((note) => note.id === firstId)?.category === 'uncategorized',
        '删除分类后原笔记归入未分类',
      );
      record(
        '20',
        '确认删除后只移除分类定义；两篇笔记均未删除，原归入该分类的笔记变为未分类，另一篇仍属于摘抄',
        notes.length === 2 &&
          notes.find((note) => note.id === firstId)?.category === 'uncategorized' &&
          notes.find((note) => note.id === secondId)?.category === cats[0].id &&
          cats.length === 1 &&
          cats[0].name === excerptName &&
          (await managerRows()).length === 5 &&
          !(await evaluate(
            `${visibleModal('管理分类')}?.textContent.includes(${JSON.stringify(renamedName)})`,
          )),
        {
          categories: cats.map((item) => ({ id: item.id, name: item.name })),
          notes: notes.map((note) => ({ id: note.id, title: note.title, category: note.category })),
        },
      );
      await screenshot('v33-main-10-manager-after-delete.png');
      await clickButton('完成', visibleModal('管理分类'));
      await waitModalGone('管理分类');
      ui = await snapshot();
      record(
        '21',
        '删除后首页筛选区即时移除该分类，保留全部/内置/摘抄，计数变为全部 2、未分类 1、摘抄 1',
        labels(ui.filters) === `全部,工作,学习,生活,未分类,${excerptName}` &&
          counts(ui.filters) === '2,0,0,0,1,1' &&
          ui.cards.find((card) => card.title === firstTitle)?.label === '未分类' &&
          ui.cards.find((card) => card.title === secondTitle)?.label === excerptName,
        ui,
      );
      await screenshot('v33-main-11-after-delete-list.png');

      const clickFilter = async (label) => {
        const ok = await evaluate(`(() => {
          const b = [...document.querySelectorAll('.notes-category')].find((x) => x.querySelector('span')?.textContent.trim() === ${JSON.stringify(label)});
          if (!b) return false; b.click(); return true;
        })()`);
        if (!ok) throw new Error('分类筛选未找到：' + label);
        await sleep(250);
      };
      await clickFilter('未分类');
      ui = await snapshot();
      record(
        '22',
        '筛选「未分类」只显示删除分类后归入的笔记，原摘抄笔记不显示',
        ui.filters.find((item) => item.label === '未分类')?.active === true &&
          ui.cards.length === 1 &&
          ui.cards[0].title === firstTitle &&
          ui.cards[0].label === '未分类',
        ui,
      );
      await clickFilter(excerptName);
      ui = await snapshot();
      record(
        '23',
        '自定义分类「摘抄」筛选仍正确显示剩余笔记与数量 1',
        ui.filters.find((item) => item.label === excerptName)?.count === 1 &&
          ui.filters.find((item) => item.label === excerptName)?.active === true &&
          ui.cards.length === 1 &&
          ui.cards[0].title === secondTitle,
        ui,
      );
      await clickFilter('未分类');
      await openNote(firstTitle);
      await waitFor(
        `document.querySelector(${JSON.stringify(bodyInput)})?.value === ${JSON.stringify(firstBody)}`,
        12000,
        '归入未分类后的原正文',
      );
      const selectedAfterDelete = await evaluate(
        `document.querySelector('.note-editor__category .ant-select-selection-item')?.textContent.trim()`,
      );
      await clickButton('返回笔记列表');
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '笔记'`,
        12000,
        '查看后返回列表',
      );
      await clickFilter('未分类');
      await openNote(firstTitle);
      await setValue(bodyInput, updatedBody);
      notes = await waitRows(
        'notes',
        (list) => list.find((note) => note.id === firstId)?.content === updatedBody,
        '删除分类后仍可编辑并自动保存',
        8000,
      );
      record(
        '24',
        '删除分类后原笔记仍可查看，编辑器显示未分类，正文可修改且自动保存不会写回失效分类 ID',
        selectedAfterDelete === '未分类' &&
          notes.find((note) => note.id === firstId)?.category === 'uncategorized' &&
          notes.find((note) => note.id === firstId)?.title === firstTitle &&
          notes.find((note) => note.id === firstId)?.content === updatedBody,
        {
          selectedAfterDelete,
          note: notes.find((note) => note.id === firstId) && {
            title: notes.find((note) => note.id === firstId).title,
            category: notes.find((note) => note.id === firstId).category,
            content: notes.find((note) => note.id === firstId).content,
          },
        },
      );
      await waitFor(
        `document.querySelector('[role="status"]')?.textContent.includes('已保存')`,
        10000,
        '修改后已保存',
      );
      await screenshot('v33-main-12-edit-after-delete.png');
      await clickButton('返回笔记列表');
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '笔记'`,
        12000,
        '最终返回笔记列表',
      );
      await waitListCounts('2,0,0,0,1,1', 2);
      ui = await snapshot();
      record(
        '25',
        '最终列表状态：全部2/未分类1/摘抄1，两篇笔记及分类计数均正确',
        counts(ui.filters) === '2,0,0,0,1,1' && ui.cards.length === 2,
        ui,
      );
    } else {
      await clickNav('笔记');
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '笔记'`,
        15000,
        '重启后笔记列表',
      );
      await waitFor(
        `document.querySelectorAll('.note-card').length === 2 && document.querySelectorAll('.notes-category').length === 6`,
        15000,
        '重启后两篇笔记与六个筛选',
      );
      const cats = await categories();
      const notes = await readRows('notes');
      const ui = await snapshot();
      record(
        'p01',
        '关闭 Chrome 并以同一 profile 重新打开 file:// 后，自定义分类定义仍持久保存',
        cats.length === 1 && cats[0].name === '摘抄',
        cats,
      );
      record(
        'p02',
        '重启后两篇笔记仍存在，原分类关联与删除迁移后的未分类状态保持',
        notes.length === 2 &&
          notes.some(
            (note) =>
              note.title.startsWith('分类验收-摘抄篇-') && note.category === 'uncategorized',
          ) &&
          notes.some(
            (note) => note.title.startsWith('分类验收-行车篇-') && note.category === cats[0].id,
          ),
        notes.map((note) => ({
          id: note.id,
          title: note.title,
          category: note.category,
          contentTail: note.content?.slice(-30),
        })),
      );
      record(
        'p03',
        '重启后首页筛选与卡片显示一致：全部2、未分类1、摘抄1，标签正确',
        labels(ui.filters) === '全部,工作,学习,生活,未分类,摘抄' &&
          counts(ui.filters) === '2,0,0,0,1,1' &&
          ui.cards.some(
            (card) => card.title.startsWith('分类验收-摘抄篇-') && card.label === '未分类',
          ) &&
          ui.cards.some(
            (card) => card.title.startsWith('分类验收-行车篇-') && card.label === '摘抄',
          ),
        ui,
      );
      await screenshot('v33-persist-01-after-restart.png');
    }

    await sleep(350);
    const errors = client.consoleLines.filter((line) => line.type === 'error');
    record('90', '全程无 console.error', errors.length === 0, errors.slice(0, 3));
    record(
      '91',
      '全程无未捕获的页面异常',
      client.exceptions.length === 0,
      client.exceptions.slice(0, 3),
    );
    const external = client.requests.filter((item) => /^https?:/i.test(item));
    record('92', '全程无外部 HTTP(S) 请求', external.length === 0, {
      requests: client.requests.length,
      external,
    });
    record(
      '93',
      '本阶段所有页面/资源请求均为本地 file 或本地资源',
      client.requests.every((item) => !/^https?:/i.test(item)),
      client.requests.filter((item) => /^https?:/i.test(item)),
    );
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
          path.join(SHOTS, `v33-${PHASE}-FAILURE.png`),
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
