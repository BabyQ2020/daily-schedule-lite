/**
 * V3.0 笔记排版工具栏：Chrome / Edge 真实离线（file://）验收。
 *
 * 用独立临时 profile，不使用关闭浏览器安全机制的参数。
 * --phase=main     新建笔记，用真实鼠标/键盘事件走完排版、撤销重做、预览、自动保存
 * --phase=persist  同一 profile 完整关闭重开后，核对笔记、排版结果与深色主题仍在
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
const OUT = args.out || '.verify/v31-main.json';
const SHOTS = args.shots ? path.resolve(args.shots) : '';
const PORT = Number(args.port || 9791);
const PHASE = args.phase || 'main';
const EXE = args.exe || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BROWSER = args.browser || (/msedge/i.test(EXE) ? 'Edge' : 'Chrome');
const FIXTURE = path.join(
  path.dirname(path.resolve(OUT)),
  `v31-${BROWSER.toLowerCase()}-fixture.json`,
);

if (!APP || !PROFILE) {
  console.error('缺少 --app 或 --profile');
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clean = (s) => String(s ?? '').replace(/\s+/g, '');
const results = [];
const record = (id, name, ok, detail = '') => {
  const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
  results.push({
    id: `${PHASE}.${id}`,
    name,
    status: ok ? 'PASS' : 'FAIL',
    detail: text.slice(0, 6000),
  });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${id} ${name} :: ${text.slice(0, 450)}`);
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
    userAgent: version['User-Agent'],
    phase: PHASE,
    app: APP,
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
    const waitFor = async (expression, timeout = 15000, label = '') => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        try {
          if (await evaluate(`!!(${expression})`)) return true;
        } catch {
          /* navigation in progress */
        }
        await sleep(120);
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
    const boot = async () => {
      await waitFor(`document.querySelector('h1') !== null`, 30000, '应用挂载 h1');
      await waitFor(`document.querySelectorAll('.app-nav__item').length === 6`, 15000, '导航就绪');
    };
    const editorReady = () =>
      waitFor(
        `location.hash.startsWith('#/notes/') && !!document.querySelector('.note-editor textarea[aria-label="笔记正文"]')`,
        20000,
        '笔记编辑器就绪',
      );
    const reload = async (needEditor = true) => {
      await client.send('Page.reload', { ignoreCache: true });
      await boot();
      if (needEditor) await editorReady();
    };
    const readNotes = async () =>
      evaluate(`new Promise((resolve) => {
        const req = indexedDB.open('work-lite-v3');
        req.onerror = () => resolve({ error: String(req.error) });
        req.onsuccess = () => {
          const db = req.result;
          try {
            const r = db.transaction('notes', 'readonly').objectStore('notes').getAll();
            r.onsuccess = () => { const rows = r.result; db.close(); resolve(rows); };
            r.onerror = () => { db.close(); resolve({ error: String(r.error) }); };
          } catch (e) { db.close(); resolve({ error: String(e) }); }
        };
      })`);
    const waitNote = async (predicate, label, timeout = 18000) => {
      const end = Date.now() + timeout;
      let last;
      while (Date.now() < end) {
        try {
          last = await readNotes();
          if (Array.isArray(last) && predicate(last)) return last;
        } catch {
          /* retry */
        }
        await sleep(160);
      }
      throw new Error('等待笔记落盘超时：' + label + ' :: ' + JSON.stringify(last)?.slice(0, 600));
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
      await sleep(80);
    };
    const focusSelect = async (start, end = start) => {
      const value = await evaluate(`(() => {
        const el = document.querySelector('textarea[aria-label="笔记正文"]');
        if (!el) return null;
        el.focus();
        el.setSelectionRange(${start}, ${end});
        el.dispatchEvent(new Event('select', { bubbles: true }));
        // 浏览器在真实鼠标/方向键改变选区后会派发 document 级 selectionchange；
        // 这里程序化设置范围，需要补发这个原生通知才能等价于用户操作。
        document.dispatchEvent(new Event('selectionchange'));
        return { value: el.value, start: el.selectionStart, end: el.selectionEnd };
      })()`);
      if (!value) throw new Error('找不到笔记正文');
      await sleep(120);
    };
    const state = () =>
      evaluate(`(() => {
        const el = document.querySelector('textarea[aria-label="笔记正文"]');
        const buttons = [...document.querySelectorAll('.note-format-toolbar [data-format]')];
        return {
          value: el ? el.value : null,
          start: el ? el.selectionStart : null,
          end: el ? el.selectionEnd : null,
          activeElementIsEditor: !!el && document.activeElement === el,
          focusedLabel: document.activeElement?.getAttribute?.('aria-label') || document.activeElement?.tagName || null,
          pressed: buttons.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.format),
          save: document.querySelector('.note-save-state')?.textContent || '',
          toolbar: !!document.querySelector('.note-format-toolbar'),
          preview: !!document.querySelector('.note-preview'),
        };
      })()`);
    const waitValue = async (expected, label, timeout = 7000) => {
      await waitFor(
        `(() => { const e = document.querySelector('textarea[aria-label="笔记正文"]'); return !!e && e.value === ${JSON.stringify(expected)}; })()`,
        timeout,
        label || '正文值',
      );
      await sleep(100);
      return state();
    };
    const rectFor = async (expression) => {
      const box = await evaluate(`(() => {
        const el = ${expression};
        if (!el) return null;
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return null;
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height };
      })()`);
      if (!box) throw new Error('找不到可点击目标：' + expression);
      await sleep(80);
      return box;
    };
    const clickPoint = async (box) => {
      await client.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: box.x,
        y: box.y,
      });
      await client.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: box.x,
        y: box.y,
        button: 'left',
        buttons: 1,
        clickCount: 1,
      });
      await client.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: box.x,
        y: box.y,
        button: 'left',
        buttons: 0,
        clickCount: 1,
      });
      await sleep(180);
    };
    const clickFormat = async (format) => {
      // scrollIntoView 后重新取坐标，确保是文字输入框旁边的真实可见按钮。
      const box = await rectFor(
        `document.querySelector('.note-format-toolbar [data-format="${format}"]')`,
      );
      await clickPoint(box);
    };
    const clickEditorButton = async (text) => {
      const wanted = JSON.stringify(clean(text));
      const box = await rectFor(
        `[...document.querySelectorAll('.note-editor button')].find((b) => b.textContent.replace(/\\s+/g, '') === ${wanted})`,
      );
      await clickPoint(box);
    };
    const chord = async (key, modifiers) => {
      const vk = key.toUpperCase().charCodeAt(0);
      await client.send('Input.dispatchKeyEvent', {
        type: 'rawKeyDown',
        key,
        code: 'Key' + key.toUpperCase(),
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk,
        modifiers,
      });
      await client.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key,
        code: 'Key' + key.toUpperCase(),
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk,
        modifiers,
      });
      await sleep(180);
    };
    const typeText = async (text) => {
      await client.send('Input.insertText', { text });
      await sleep(180);
    };
    const dt = new Date();
    const stamp = `${dt.getFullYear()}${String(dt.getMonth() + 1).padStart(2, '0')}${String(dt.getDate()).padStart(2, '0')}-${Date.now().toString().slice(-6)}`;
    const title = `V3 笔记排版验收-${stamp}`;
    let noteId = '';

    if (PHASE === 'main') {
      await boot();
      const initial = await evaluate(
        `({ href: location.href, protocol: location.protocol, title: document.title, h1: document.querySelector('h1')?.textContent.trim() })`,
      );
      record(
        '01',
        'file:// 加载最终离线包，应用正常挂载',
        initial.protocol === 'file:' && initial.href.startsWith(url) && initial.h1 === '每日日程',
        initial,
      );

      await evaluate(`document.querySelector('.app-nav a[data-nav-key="notes"]').click()`);
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '笔记'`,
        15000,
        '笔记列表',
      );
      await waitFor(
        `document.querySelector('.notes-empty, .note-card') !== null`,
        15000,
        '笔记数据就绪',
      );
      const created = await evaluate(`(() => {
        const b = [...document.querySelectorAll('button')].find((x) => x.getClientRects().length > 0 && x.textContent.replace(/\\s+/g, '') === '新建笔记');
        if (!b) return false;
        b.click();
        return true;
      })()`);
      if (!created) throw new Error('无法点击新建笔记');
      await editorReady();
      noteId = decodeURIComponent((await evaluate(`location.hash`)).split('/notes/')[1]);
      await waitFor(
        `document.querySelector('textarea[aria-label="笔记正文"]')?.value === ''`,
        8000,
        '新笔记为空',
      );
      await setValue('input[aria-label="笔记标题"]', title);
      await setValue('textarea[aria-label="笔记正文"]', '任务重点内容');
      await waitNote(
        (rows) =>
          rows.some((n) => n.id === noteId && n.title === title && n.content === '任务重点内容'),
        '新笔记标题与初始正文',
      );
      const toolbar = await evaluate(`(() => {
        const bar = document.querySelector('.note-format-toolbar');
        const buttons = [...bar.querySelectorAll('button[data-format]')];
        return {
          role: bar.getAttribute('role'),
          label: bar.getAttribute('aria-label'),
          names: buttons.map((b) => b.getAttribute('aria-label')),
          labels: buttons.map((b) => b.textContent.trim()),
          pressed: buttons.map((b) => b.getAttribute('aria-pressed')),
          beforeTextarea: !!(bar.compareDocumentPosition(document.querySelector('textarea[aria-label="笔记正文"]')) & Node.DOCUMENT_POSITION_FOLLOWING),
          rect: (() => { const r = bar.getBoundingClientRect(); return { w: r.width, h: r.height }; })(),
        };
      })()`);
      record(
        '02',
        '编辑区显示七按钮工具栏，语义为 toolbar/button 且有按下状态',
        toolbar.role === 'toolbar' &&
          toolbar.label === '笔记排版工具栏' &&
          JSON.stringify(toolbar.names) ===
            JSON.stringify([
              '一级标题',
              '二级标题',
              '三级标题',
              '无序列表',
              '待办事项',
              '已完成事项',
              '加粗',
            ]) &&
          JSON.stringify(toolbar.labels) ===
            JSON.stringify(['H1', 'H2', 'H3', '列表', '待办', '已完成', 'B']) &&
          toolbar.pressed.every((x) => x === 'false') &&
          toolbar.beforeTextarea,
        toolbar,
      );

      await focusSelect(2, 4);
      await clickFormat('bold');
      let s = await waitValue('任务**重点**内容', '选区加粗');
      await waitFor(
        `document.querySelector('[data-format="bold"]')?.getAttribute('aria-pressed') === 'true'`,
        3000,
        '加粗激活',
      );
      s = await state();
      const selectedBold =
        s.start === 4 && s.end === 6 && s.activeElementIsEditor && s.pressed.includes('bold');
      record(
        '03',
        '真实鼠标点「加粗」：只包裹选区、编辑器不丢焦点、加粗按钮反馈当前激活',
        selectedBold,
        s,
      );
      await clickFormat('bold');
      s = await waitValue('任务重点内容', '再点取消加粗');
      await waitFor(
        `document.querySelector('[data-format="bold"]')?.getAttribute('aria-pressed') === 'false'`,
        3000,
        '加粗取消激活',
      );
      s = await state();
      record(
        '04',
        '再点同一按钮取消加粗并还原原选区',
        s.start === 2 && s.end === 4 && s.activeElementIsEditor && s.pressed.length === 0,
        s,
      );

      await setValue('textarea[aria-label="笔记正文"]', 'abcd');
      await waitValue('abcd', '折叠选区初始');
      await focusSelect(1, 1);
      await clickFormat('bold');
      s = await waitValue('a****bcd', '在光标处插入加粗空标记');
      const afterEmptyBold = s;
      await waitFor(
        `document.querySelector('[data-format="bold"]')?.getAttribute('aria-pressed') === 'true'`,
        3000,
        '空标记内激活加粗',
      );
      await typeText('重点');
      s = await waitValue('a**重点**bcd', '在空标记内输入文字');
      const afterBoldTyping = s;
      const collapsedActive = s.pressed.includes('bold') && s.activeElementIsEditor;
      await clickFormat('bold');
      s = await waitValue('a重点bcd', '再次点击去掉加粗标记');
      await waitFor(
        `document.querySelector('[data-format="bold"]')?.getAttribute('aria-pressed') === 'false'`,
        3000,
        '去掉标记后非激活',
      );
      s = await state();
      record(
        '05',
        '无选区点加粗插入空标记，真实键入「重点」后按钮仍激活，再点取消标记',
        collapsedActive &&
          s.start === 3 &&
          s.end === 3 &&
          s.activeElementIsEditor &&
          s.pressed.length === 0,
        { afterEmptyBold, afterBoldTyping, afterRemove: s },
      );

      await setValue('textarea[aria-label="笔记正文"]', '任务内容\n第二行');
      await waitValue('任务内容\n第二行', '行格式初始');
      await focusSelect(1, 1);
      const sequence = [
        ['h1', '# 任务内容\n第二行'],
        ['h2', '## 任务内容\n第二行'],
        ['h3', '### 任务内容\n第二行'],
        ['bullet', '- 任务内容\n第二行'],
        ['todo', '- [ ] 任务内容\n第二行'],
        ['done', '- [x] 任务内容\n第二行'],
        ['done', '任务内容\n第二行'],
      ];
      const history = [];
      let lineFormatsOk = true;
      for (const [format, expected] of sequence) {
        await clickFormat(format);
        s = await waitValue(expected, '行格式：' + format);
        await sleep(120);
        s = await state();
        const wanted = format === 'done' && expected === '任务内容\n第二行' ? [] : [format];
        const ok = JSON.stringify([...s.pressed].sort()) === JSON.stringify([...wanted].sort());
        if (!ok) lineFormatsOk = false;
        history.push({ format, expected: expected.split('\n')[0], pressed: s.pressed, ok });
      }
      record(
        '06',
        'H1/H2/H3、无序列表、待办、已完成逐一点击生效；卡片一行未受影响，再点已完成取消',
        lineFormatsOk && s.value === '任务内容\n第二行' && s.activeElementIsEditor,
        history,
      );

      await setValue('textarea[aria-label="笔记正文"]', '# 标题\n正文');
      await waitValue('# 标题\n正文', '激活态初始');
      await focusSelect(3, 3);
      await waitFor(
        `document.querySelector('[data-format="h1"]')?.getAttribute('aria-pressed') === 'true'`,
        5000,
        '光标进入标题生效',
      );
      const insideHeading = (await state()).pressed;
      await focusSelect(6, 6);
      await waitFor(
        `document.querySelector('[data-format="h1"]')?.getAttribute('aria-pressed') === 'false'`,
        5000,
        '光标离开标题失效',
      );
      const outsideHeading = (await state()).pressed;
      record(
        '07',
        '按钮激活态跟随真实光标所在行：进入标题为 h1，移到正文清空',
        JSON.stringify(insideHeading) === '["h1"]' && outsideHeading.length === 0,
        { insideHeading, outsideHeading },
      );

      const multi = '第一行\n\n第二行\n第三行';
      const multiExpected = '- [ ] 第一行\n\n- [ ] 第二行\n- [ ] 第三行';
      await setValue('textarea[aria-label="笔记正文"]', multi);
      await waitValue(multi, '多行初始');
      await focusSelect(0, multi.length);
      await clickFormat('todo');
      s = await waitValue(multiExpected, '多行待办');
      const multiOn = { value: s.value, pressed: s.pressed };
      await clickFormat('todo');
      s = await waitValue(multi, '多行取消');
      record(
        '08',
        '多行选区统一为待办（空行保留），再次点击同一按钮整段取消',
        multiOn.value === multiExpected &&
          JSON.stringify(multiOn.pressed) === '["todo"]' &&
          s.value === multi &&
          s.pressed.length === 0,
        multiOn,
      );

      await setValue('textarea[aria-label="笔记正文"]', 'abcd');
      await waitValue('abcd', '历史初始');
      await focusSelect(4, 4);
      await typeText('X');
      await waitValue('abcdX', '真实键入 X');
      await chord('z', 2);
      s = await waitValue('abcd', 'Ctrl+Z 撤销键入');
      const undo1 = { value: s.value, start: s.start, end: s.end };
      await chord('y', 2);
      await waitValue('abcdX', 'Ctrl+Y 重做键入');
      await chord('z', 2);
      await waitValue('abcd', '再次撤销');
      await focusSelect(4, 4);
      await typeText('Y');
      await waitValue('abcdY', '撤销后输入新分支');
      await chord('y', 2);
      await chord('z', 10);
      s = await waitValue('abcdY', '重做栈已清空，不再复活旧分支');
      const branch = { value: s.value };
      await chord('z', 2);
      s = await waitValue('abcd', '最后撤销回原始');
      record(
        '09',
        '真实 Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z：撤销重做有效；撤销后再输入会清空重做栈',
        undo1.value === 'abcd' &&
          undo1.start === 4 &&
          undo1.end === 4 &&
          branch.value === 'abcdY' &&
          s.value === 'abcd',
        { undo1, branch, final: s.value },
      );

      const finalContent =
        '# 一级标题\n## 二级标题\n### 三级标题\n- 普通项目\n- [ ] **待办重点**\n- [x] 已完成\n**<img src=x onerror=alert(1)>**\n#### 四级原文';
      await setValue('textarea[aria-label="笔记正文"]', finalContent);
      await waitValue(finalContent, '预览初始');
      await focusSelect(2, 2);
      await waitFor(
        `document.querySelector('[data-format="h1"]')?.getAttribute('aria-pressed') === 'true'`,
        4000,
        '最终草稿 H1 激活',
      );
      await screenshot('v31-main-01-toolbar-light.png');

      await clickEditorButton('预览排版');
      await waitFor(
        `!!document.querySelector('.note-preview') && !document.querySelector('.note-format-toolbar') && !document.querySelector('textarea[aria-label="笔记正文"]')`,
        8000,
        '预览切换',
      );
      const rendered = await evaluate(`(() => {
        const p = document.querySelector('.note-preview');
        const checks = [...p.querySelectorAll('[role="checkbox"]')];
        const strong = [...p.querySelectorAll('strong')].map((s) => s.textContent);
        return {
          headings: ['h2', 'h3', 'h4'].map((tag) => p.querySelector(tag)?.textContent),
          h1: !!p.querySelector('h1'),
          bullet: p.querySelector('.note-bullet')?.textContent.trim(),
          checkLabels: checks.map((x) => x.getAttribute('aria-label')),
          checkChecked: checks.map((x) => x.getAttribute('aria-checked')),
          strong,
          imgs: p.querySelectorAll('img').length,
          scripts: p.querySelectorAll('script').length,
          rawH4: [...p.querySelectorAll('p')].some((x) => x.textContent === '#### 四级原文'),
          text: p.textContent,
        };
      })()`);
      record(
        '10',
        '预览只生成安全元素：标题、列表、加粗、可点击清单；img 源文本被转义为文字，原样保留四级标记',
        JSON.stringify(rendered.headings) ===
          JSON.stringify(['一级标题', '二级标题', '三级标题']) &&
          rendered.h1 === false &&
          rendered.checkLabels[0] === '标记完成：待办重点' &&
          rendered.checkLabels[1] === '取消完成：已完成' &&
          rendered.checkChecked.join(',') === 'false,true' &&
          rendered.imgs === 0 &&
          rendered.scripts === 0 &&
          rendered.strong.includes('<img src=x onerror=alert(1)>') &&
          rendered.rawH4,
        rendered,
      );
      await screenshot('v31-main-02-preview-light.png');

      const pendingBox = await rectFor(
        `document.querySelector('.note-preview [role="checkbox"][aria-checked="false"]')`,
      );
      await clickPoint(pendingBox);
      const toggledContent = finalContent.replace('- [ ] **待办重点**', '- [x] **待办重点**');
      await waitFor(
        `!!document.querySelector('.note-preview [role="checkbox"][aria-label="取消完成：待办重点"]')`,
        5000,
        '预览勾选生效',
      );
      await waitNote(
        (rows) => rows.some((n) => n.id === noteId && n.content === toggledContent),
        '预览勾选后自动保存',
      );
      record('11', '预览中真实点击清单，切换为已完成并自动写回正文、写入 IndexedDB', true, {
        from: '- [ ] **待办重点**',
        to: '- [x] **待办重点**',
      });

      await clickEditorButton('返回编辑');
      await waitFor(
        `!!document.querySelector('textarea[aria-label="笔记正文"]')`,
        8000,
        '返回编辑',
      );
      s = await waitValue(toggledContent, '返回编辑后正文');
      record(
        '12',
        '从预览返回编辑：排版源文本与勾选结果都在，工具栏重新显示，焦点与选区保留',
        s.toolbar && s.activeElementIsEditor && s.start === 2 && s.end === 2,
        { start: s.start, end: s.end, focused: s.activeElementIsEditor, save: clean(s.save) },
      );

      await waitFor(
        `document.querySelector('.note-save-state')?.textContent.includes('已保存')`,
        12000,
        '最终已保存',
      );
      const savedBeforeReload = await waitNote(
        (rows) =>
          rows.some(
            (n) =>
              n.id === noteId && n.title === title && n.content === toggledContent && !n.deletedAt,
          ),
        '最终排版保存',
      );
      await sleep(250);
      await reload(true);
      s = await waitValue(toggledContent, '刷新后正文仍保存');
      const reloadedTitle = await evaluate(
        `document.querySelector('input[aria-label="笔记标题"]')?.value`,
      );
      record(
        '13',
        '全部排版/预览操作后自动保存；整页刷新后标题、正文与勾选仍在',
        reloadedTitle === title && s.value === toggledContent && s.toolbar,
        { title: reloadedTitle, chars: s.value.length, save: clean(s.save) },
      );

      await client.send('Emulation.setDeviceMetricsOverride', {
        width: 480,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await sleep(450);
      await evaluate(
        `document.querySelector('.note-format-toolbar').scrollIntoView({ block: 'center' })`,
      );
      await sleep(250);
      const narrow = await evaluate(`(() => {
        const bar = document.querySelector('.note-format-toolbar');
        const br = bar.getBoundingClientRect();
        const buttons = [...bar.querySelectorAll('button[data-format]')].map((b) => { const r = b.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; });
        return {
          viewport: innerWidth,
          scrollWidth: bar.scrollWidth,
          clientWidth: bar.clientWidth,
          bodyScrollWidth: document.documentElement.scrollWidth,
          allInsideViewport: buttons.every((r) => r.l >= 0 && r.r <= innerWidth),
          buttonRows: new Set(buttons.map((r) => Math.round(r.t))).size,
        };
      })()`);
      await screenshot('v31-main-03-toolbar-narrow.png');
      record(
        '14',
        '480px 窄窗口下工具栏七个按钮都可见且无横向溢出（V3.2 固定布局取消页面滚动条后可单行显示；更窄 420px 的自动换行由 verify-v32 验证）',
        narrow.scrollWidth <= narrow.clientWidth && narrow.allInsideViewport,
        narrow,
      );
      await client.send('Emulation.setDeviceMetricsOverride', {
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await sleep(350);

      // 深色主题下仍可在笔记编辑区看到工具栏；切换后刷新，进入 persist 时仍保持。
      await evaluate(`document.querySelector('button[aria-label="打开设置"]').click()`);
      await waitFor(`document.querySelector('h1')?.textContent.trim() === '设置'`, 20000, '设置页');
      await waitFor(`!!document.querySelector('.theme-choice--dark')`, 8000, '深色按钮');
      await evaluate(`document.querySelector('.theme-choice--dark').click()`);
      await waitFor(
        `document.documentElement.getAttribute('data-theme') === 'dark'`,
        8000,
        '深色生效',
      );
      await evaluate(`location.hash = '#/notes/${noteId}'`);
      await editorReady();
      s = await waitValue(toggledContent, '深色恢复笔记');
      await focusSelect(2, 2);
      await waitFor(
        `document.querySelector('[data-format="h1"]')?.getAttribute('aria-pressed') === 'true'`,
        5000,
        '深色H1激活',
      );
      const darkColors = await evaluate(
        `(() => { const b = document.querySelector('[data-format="h1"]'); const cs = getComputedStyle(b); return { theme: document.documentElement.getAttribute('data-theme'), color: cs.color, bg: cs.backgroundColor, border: cs.borderColor }; })()`,
      );
      await screenshot('v31-main-04-toolbar-dark.png');
      record(
        '15',
        '切换深色后工具栏与激活态仍清晰可见；编辑器内容未丢',
        darkColors.theme === 'dark' &&
          s.value === toggledContent &&
          s.toolbar &&
          s.pressed.includes('h1'),
        darkColors,
      );

      const fixture = {
        noteId,
        title,
        content: toggledContent,
        savedBeforeReload: savedBeforeReload.length,
        browser: BROWSER,
        at: new Date().toISOString(),
      };
      fs.writeFileSync(FIXTURE, JSON.stringify(fixture, null, 2));

      const errors = client.consoleLines.filter((l) => l.type === 'error');
      record(
        '16',
        '全程无 console error / console.warn',
        errors.length === 0 && client.consoleLines.filter((l) => l.type === 'warning').length === 0,
        { errors, warnings: client.consoleLines.filter((l) => l.type === 'warning') },
      );
      record('17', '全程无未捕获异常', client.exceptions.length === 0, client.exceptions);
      const external = client.requests.filter((u) => /^https?:/i.test(u));
      record(
        '18',
        '全程无 HTTP(S) 外发请求（仅 file:// 与 data: 等本地资源）',
        external.length === 0,
        { count: client.requests.length, external },
      );
      payload.requests = client.requests;
      payload.console = client.consoleLines;
      payload.exceptions = client.exceptions;
    } else if (PHASE === 'persist') {
      const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
      await boot();
      await sleep(500);
      const themeAtBoot = await evaluate(`document.documentElement.getAttribute('data-theme')`);
      await evaluate(`location.hash = '#/notes/${fixture.noteId}'`);
      await editorReady();
      const s = await state();
      const titleNow = await evaluate(
        `document.querySelector('input[aria-label="笔记标题"]')?.value`,
      );
      const row = (await readNotes()).find((n) => n.id === fixture.noteId);
      record(
        '01',
        '关闭浏览器再打开同一离线包，深色主题保持，笔记标题/正文/数据库记录完全一致',
        themeAtBoot === 'dark' &&
          titleNow === fixture.title &&
          s.value === fixture.content &&
          row?.content === fixture.content &&
          !row?.deletedAt,
        { themeAtBoot, title: titleNow, chars: s.value.length, save: clean(s.save) },
      );
      record(
        '02',
        '重开后工具栏仍在，七个按钮全部可见',
        s.toolbar &&
          (await evaluate(
            `document.querySelectorAll('.note-format-toolbar button[data-format]').length === 7`,
          )),
        { toolbar: s.toolbar },
      );
      await focusSelect(2, 2);
      await waitFor(
        `document.querySelector('[data-format="h1"]')?.getAttribute('aria-pressed') === 'true'`,
        5000,
        '重开后 H1 激活',
      );
      await screenshot('v31-persist-01-reopened-dark.png');
      // 重启后仍能用真实鼠标继续排版并保存，排除只读假象。
      await focusSelect(3, 3);
      await clickFormat('h2');
      const expected = fixture.content.replace('# 一级标题', '## 一级标题');
      const after = await waitValue(expected, '重启后继续排版');
      await waitNote(
        (rows) => rows.some((n) => n.id === fixture.noteId && n.content === expected),
        '重启后继续自动保存',
      );
      record(
        '03',
        '重启后仍可用工具栏把一级标题改为二级标题，新内容自动保存到同一笔记',
        after.value.startsWith('## 一级标题') && after.pressed.includes('h2'),
        { start: after.start, end: after.end },
      );
      await reload(true);
      const final = await waitValue(expected, '重启后二次刷新');
      fs.writeFileSync(
        FIXTURE,
        JSON.stringify({ ...fixture, content: expected, updatedByPersist: true }, null, 2),
      );
      record(
        '04',
        '再次刷新仍保留重启后的排版编辑，未创建重复笔记',
        final.value === expected &&
          (await readNotes()).filter((n) => n.title === fixture.title).length === 1,
        { count: (await readNotes()).filter((n) => n.title === fixture.title).length },
      );
      const errors = client.consoleLines.filter((l) => l.type === 'error');
      record(
        '05',
        '重开流程无 console error / warning、无未捕获异常',
        errors.length === 0 &&
          client.consoleLines.filter((l) => l.type === 'warning').length === 0 &&
          client.exceptions.length === 0,
        { errors, exceptions: client.exceptions },
      );
      const external = client.requests.filter((u) => /^https?:/i.test(u));
      record('06', '重开流程全部资源为本地资源，无 HTTP(S) 外发请求', external.length === 0, {
        count: client.requests.length,
        external,
      });
      payload.fixture = fixture;
      payload.requests = client.requests;
      payload.console = client.consoleLines;
      payload.exceptions = client.exceptions;
    } else {
      throw new Error('未知 phase：' + PHASE);
    }
  } catch (error) {
    fatal = error instanceof Error ? error.stack || error.message : String(error);
    console.error('FATAL', fatal);
    try {
      const shot = await client.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: false,
      });
      if (SHOTS) {
        fs.writeFileSync(
          path.join(SHOTS, `v31-${PHASE}-FAILURE.png`),
          Buffer.from(shot.data, 'base64'),
        );
      }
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
    await sleep(400);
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
