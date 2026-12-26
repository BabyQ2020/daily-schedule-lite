/**
 * V3.0 笔记详情固定工作区：Chrome / Edge 真实离线（file://）验收。
 *
 * 用独立临时 profile，不关闭浏览器安全机制。
 * 长文通过真实 Input.dispatchMouseEvent(mouseWheel) 滚动：
 *   - 鼠标滚轮只改 textarea.scrollTop，窗口与所有父容器 scrollTop 保持 0；
 *   - 页头、返回、保存状态、笔记标题、元信息、排版工具栏、底部提示始终在视口内；
 *   - 编辑区顶/底边和高度在滚动前后不变；预览区在自己的固定区域内滚动；
 *   - 短内容仍是同一高度的工作区；620 高视口、480 宽窄窗、深色主题、刷新后仍成立；
 *   - 离开详情页后普通页面的 class / overflow 恢复，无外部请求、console error 或异常。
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
const OUT = args.out || '.verify/v32-main.json';
const SHOTS = args.shots ? path.resolve(args.shots) : '';
const PORT = Number(args.port || 9791);
const PHASE = args.phase || 'main';
const EXE = args.exe || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BROWSER = args.browser || (/msedge/i.test(EXE) ? 'Edge' : 'Chrome');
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
    const setViewport = async (width, height) => {
      await client.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await sleep(500);
    };
    const wheel = async (x, y, deltaY, times = 1) => {
      for (let i = 0; i < times; i += 1) {
        await client.send('Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x: Math.round(x),
          y: Math.round(y),
          deltaX: 0,
          deltaY,
        });
        await sleep(240);
      }
      await sleep(500);
    };
    const layout = () =>
      evaluate(`(() => {
        const q = (selector) => document.querySelector(selector);
        const box = (el) => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return {
            top: +r.top.toFixed(1), bottom: +r.bottom.toFixed(1),
            left: +r.left.toFixed(1), right: +r.right.toFixed(1),
            width: +r.width.toFixed(1), height: +r.height.toFixed(1),
            display: cs.display, visibility: cs.visibility, overflowY: cs.overflowY,
          };
        };
        const ta = q('textarea[aria-label="笔记正文"]');
        const preview = q('.note-preview[aria-label="笔记预览"]');
        const area = preview || ta;
        const shell = q('.app-shell');
        const editor = q('.note-editor');
        return {
          hash: location.hash,
          theme: document.documentElement.getAttribute('data-theme'),
          metrics: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
          shellClass: shell?.className || '',
          shellOverflowY: shell ? getComputedStyle(shell).overflowY : null,
          doc: {
            scrollHeight: document.documentElement.scrollHeight,
            offsetHeight: document.documentElement.offsetHeight,
            scrollWidth: document.documentElement.scrollWidth,
            bodyScrollHeight: document.body.scrollHeight,
            bodyScrollWidth: document.body.scrollWidth,
          },
          windowScrollY: window.scrollY,
          scrollTops: {
            window: window.scrollY,
            document: document.scrollingElement ? document.scrollingElement.scrollTop : null,
            shell: shell ? shell.scrollTop : null,
            main: q('.app-main') ? q('.app-main').scrollTop : null,
            content: q('.app-content') ? q('.app-content').scrollTop : null,
            stack: q('.page-stack') ? q('.page-stack').scrollTop : null,
            editor: editor ? editor.scrollTop : null,
            area: area ? area.scrollTop : null,
          },
          chrome: {
            header: box(q('.app-header')),
            pageHead: box(q('.page-head')),
            bar: box(q('.note-editor__bar')),
            title: box(q('.note-editor__title')),
            meta: box(q('.note-editor__meta')),
            toolbar: box(q('.note-format-toolbar')),
            hint: box(q('.note-editor__hint')),
            footer: box(q('.app-footer')),
            card: box(editor),
          },
          areaKind: preview ? 'preview' : ta ? 'editor' : null,
          area: box(area),
          textarea: box(ta),
          preview: box(preview),
          areaScrollHeight: area ? area.scrollHeight : null,
          areaClientHeight: area ? area.clientHeight : null,
          areaScrollTop: area ? area.scrollTop : null,
          textareaRows: ta ? ta.getAttribute('rows') : null,
          textareaInlineHeight: ta ? ta.style.height : null,
          textValueLength: ta ? ta.value.length : null,
          buttons: [...document.querySelectorAll('.note-format-toolbar [data-format]')].map((b) => ({
            format: b.dataset.format,
            ...box(b),
          })),
          toolbarLocal: q('.note-format-toolbar')
            ? {
                scrollWidth: q('.note-format-toolbar').scrollWidth,
                clientWidth: q('.note-format-toolbar').clientWidth,
              }
            : null,
        };
      })()`);
    const inside = (b, width, height, slack = 1.5) =>
      Boolean(b) &&
      b.top >= -slack &&
      b.left >= -slack &&
      b.right <= width + slack &&
      b.bottom <= height + slack;
    const stable = (a, b, keys, slack = 1.5) =>
      keys.every((key) => {
        const x = a.chrome[key];
        const y = b.chrome[key];
        return (
          x &&
          y &&
          Math.abs(x.top - y.top) <= slack &&
          Math.abs(x.bottom - y.bottom) <= slack &&
          Math.abs(x.left - y.left) <= slack &&
          Math.abs(x.right - y.right) <= slack
        );
      });
    // 只有当前正文/预览区（area）可以滚动；窗口、document、外壳、主区、内容区、
    // 页面栈与卡片本身都必须保持 scrollTop=0。
    const lockedAtZero = (l) =>
      Object.entries(l.scrollTops).every(
        ([key, value]) => key === 'area' || value === null || value === 0,
      );
    const movement = (a, b, keys) =>
      Object.fromEntries(
        keys
          .map((key) => {
            const before = a.chrome[key];
            const after = b.chrome[key];
            if (!before || !after) return [key, { before: before !== null, after: after !== null }];
            return [
              key,
              {
                dt: +(after.top - before.top).toFixed(2),
                db: +(after.bottom - before.bottom).toFixed(2),
                dl: +(after.left - before.left).toFixed(2),
                dr: +(after.right - before.right).toFixed(2),
              },
            ];
          })
          .filter(([, delta]) =>
            Object.values(delta).some(
              (value) => typeof value === 'boolean' || Math.abs(value) > 0.01,
            ),
          ),
      );
    const buttonBox = async (label, scope = '.note-editor') => {
      const want = JSON.stringify(clean(label));
      const box = await evaluate(`(() => {
        const buttons = [...document.querySelectorAll(${JSON.stringify(scope)} + ' button')];
        const b = buttons.find((item) => item.textContent.replace(/\\s+/g, '') === ${want});
        if (!b) return null;
        const r = b.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return null;
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top, bottom: r.bottom };
      })()`);
      if (!box) throw new Error('找不到可点击按钮：' + label);
      return box;
    };
    const clickButton = async (label, scope = '.note-editor') => {
      const box = await buttonBox(label, scope);
      await clickPoint(box);
      await sleep(250);
    };
    const readTitle = () =>
      evaluate(`document.querySelector('input[aria-label="笔记标题"]')?.value ?? null`);

    const dt = new Date();
    const stamp = `${dt.getFullYear()}${String(dt.getMonth() + 1).padStart(2, '0')}${String(dt.getDate()).padStart(2, '0')}-${Date.now().toString().slice(-6)}`;
    const title = `V3 固定布局验收-${stamp}`;
    const longLines = Array.from({ length: 90 }, (_, index) => {
      const n = String(index + 1).padStart(2, '0');
      if (index % 15 === 0) return `## 第 ${n} 段 · 长笔记验证`;
      if (index % 15 === 1) return `- [ ] 待办 ${n}：向下滚动时标题和工具栏应留在原处`;
      return `第 ${n} 段：正文内容很长，用于验证文本编辑区域独立滚动。鼠标滚轮只改变这个区域的 scrollTop。`;
    });
    const longContent = longLines.join('\n');
    let noteId = '';
    const chromeKeys = [
      'header',
      'pageHead',
      'bar',
      'title',
      'meta',
      'toolbar',
      'hint',
      'footer',
      'card',
    ];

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
        '笔记列表数据',
      );
      const made = await evaluate(`(() => {
        const b = [...document.querySelectorAll('button')].find((item) =>
          item.textContent.replace(/\\s+/g, '') === '新建笔记' && item.offsetParent !== null);
        if (!b) return false;
        b.click();
        return true;
      })()`);
      if (!made) throw new Error('找不到新建笔记按钮');
      await editorReady();
      noteId = await evaluate(`location.hash.split('/').pop()`);
      await setValue('input[aria-label="笔记标题"]', title);
      await setValue('textarea[aria-label="笔记正文"]', longContent);
      await waitNote(
        (rows) => rows.some((note) => note.title === title && note.content === longContent),
        '90 行长笔记落盘',
      );
      const top = await layout();
      await screenshot('v32-main-01-long-editor-light.png');
      record(
        '02',
        '长笔记已保存；正文是固定 rows=16 的内部滚动文本框，不再有 autoSize 内联高度',
        top.areaKind === 'editor' &&
          top.textareaRows === '16' &&
          top.textareaInlineHeight === '' &&
          top.areaScrollHeight > top.areaClientHeight + 500,
        {
          noteId,
          lines: longLines.length,
          rows: top.textareaRows,
          inlineHeight: top.textareaInlineHeight,
          scrollHeight: top.areaScrollHeight,
          clientHeight: top.areaClientHeight,
        },
      );
      record(
        '03',
        '1440×900 初始：应用外壳锁在视口，标题/元信息/工具栏/正文/底部提示都在视口内且无整页滚动',
        top.shellClass.includes('app-shell--note-editor') &&
          top.shellOverflowY === 'hidden' &&
          top.doc.scrollHeight <= top.metrics.height + 1 &&
          top.doc.bodyScrollHeight <= top.metrics.height + 1 &&
          lockedAtZero(top) &&
          chromeKeys.every((key) => inside(top.chrome[key], top.metrics.width, top.metrics.height)),
        {
          shellClass: top.shellClass,
          theme: top.theme,
          metrics: top.metrics,
          doc: top.doc,
          scrollTops: top.scrollTops,
          chrome: top.chrome,
          area: top.area,
        },
      );

      const center = {
        x: top.area.left + top.area.width / 2,
        y: top.area.top + top.area.height / 2,
      };
      await wheel(center.x, center.y, 2400, 1);
      await wheel(center.x, center.y, 2400, 1);
      const down = await layout();
      await screenshot('v32-main-02-long-scrolled-light.png');
      record(
        '04',
        '真实鼠标滚轮向下：只滚动正文（scrollTop 明显增大），窗口/外壳/主区/卡片都保持 0，标题和工具栏位置完全不变',
        down.areaScrollTop > 500 &&
          lockedAtZero(down) &&
          stable(top, down, chromeKeys) &&
          inside(down.chrome.title, down.metrics.width, down.metrics.height) &&
          inside(down.chrome.toolbar, down.metrics.width, down.metrics.height),
        {
          scrollTopBefore: top.areaScrollTop,
          scrollTopAfter: down.areaScrollTop,
          scrollTops: down.scrollTops,
          title: down.chrome.title,
          toolbar: down.chrome.toolbar,
          area: down.area,
          movement: movement(top, down, chromeKeys),
          checks: {
            scroll: down.areaScrollTop > 500,
            zero: lockedAtZero(down),
            stable: stable(top, down, chromeKeys),
            titleIn: inside(down.chrome.title, down.metrics.width, down.metrics.height),
            toolbarIn: inside(down.chrome.toolbar, down.metrics.width, down.metrics.height),
            stableValue: JSON.stringify(stable(top, down, chromeKeys)),
          },
        },
      );
      const beforeUp = down.areaScrollTop;
      await wheel(center.x, center.y, -850, 1);
      const up = await layout();
      record(
        '05',
        '滚轮向上也只影响正文：scrollTop 回退但仍为正，页面外壳零滚动、全部固定栏仍在原位',
        up.areaScrollTop > 0 &&
          up.areaScrollTop < beforeUp &&
          lockedAtZero(up) &&
          stable(top, up, chromeKeys),
        {
          scrollTopBefore: beforeUp,
          scrollTopAfter: up.areaScrollTop,
          scrollTops: up.scrollTops,
          movement: movement(top, up, chromeKeys),
        },
      );

      // 当前仍在正文底部附近。使用真实鼠标点击顶部固定栏中的「预览排版」。
      await wheel(center.x, center.y, 3600, 1);
      const atBottom = await layout();
      await clickButton('预览排版');
      await waitFor(
        `!!document.querySelector('.note-preview[aria-label="笔记预览"]')`,
        8000,
        '预览渲染',
      );
      const preview = await layout();
      await screenshot('v32-main-03-preview-top-light.png');
      record(
        '06',
        '正文滚到底后仍能点击固定工具栏进入预览；预览容器同样占满剩余卡片高度并由自己滚动',
        atBottom.areaScrollTop > 0 &&
          preview.areaKind === 'preview' &&
          preview.chrome.toolbar === null &&
          preview.areaScrollHeight > preview.areaClientHeight + 500 &&
          Math.abs(preview.area.height - (top.area.height + top.chrome.toolbar.height)) <= 2 &&
          stable(top, preview, [
            'header',
            'pageHead',
            'bar',
            'title',
            'meta',
            'hint',
            'footer',
            'card',
          ]) &&
          lockedAtZero(preview) &&
          chromeKeys.every(
            (key) =>
              key === 'toolbar' ||
              inside(preview.chrome[key], preview.metrics.width, preview.metrics.height),
          ),
        {
          editorScrollAtBottom: atBottom.areaScrollTop,
          preview: preview.area,
          previewScrollHeight: preview.areaScrollHeight,
          previewClientHeight: preview.areaClientHeight,
          chrome: preview.chrome,
          scrollTops: preview.scrollTops,
          expectedPreviewHeight: top.area.height + top.chrome.toolbar.height,
        },
      );
      await wheel(
        preview.area.left + preview.area.width / 2,
        preview.area.top + preview.area.height / 2,
        2600,
        2,
      );
      const previewScrolled = await layout();
      await screenshot('v32-main-04-preview-scrolled-light.png');
      const backToEditButton = await buttonBox('返回编辑');
      record(
        '07',
        '预览区滚动后标题、返回编辑按钮、提示和页脚仍固定；整页零滚动、预览顶底边界与滚动前一致',
        previewScrolled.areaScrollTop > 500 &&
          lockedAtZero(previewScrolled) &&
          stable(preview, previewScrolled, [
            'header',
            'pageHead',
            'bar',
            'title',
            'meta',
            'hint',
            'footer',
            'card',
          ]) &&
          inside(
            previewScrolled.area,
            previewScrolled.metrics.width,
            previewScrolled.metrics.height,
          ) &&
          backToEditButton.top >= 0,
        {
          scrollTopBefore: preview.areaScrollTop,
          scrollTopAfter: previewScrolled.areaScrollTop,
          scrollTops: previewScrolled.scrollTops,
          area: previewScrolled.area,
          title: previewScrolled.chrome.title,
          hint: previewScrolled.chrome.hint,
          footer: previewScrolled.chrome.footer,
          movement: movement(preview, previewScrolled, chromeKeys),
          backToEditButton,
          checks: {
            scroll: previewScrolled.areaScrollTop > 500,
            zero: lockedAtZero(previewScrolled),
            stable: stable(preview, previewScrolled, [
              'header',
              'pageHead',
              'bar',
              'title',
              'meta',
              'hint',
              'footer',
              'card',
            ]),
            areaIn: inside(
              previewScrolled.area,
              previewScrolled.metrics.width,
              previewScrolled.metrics.height,
            ),
            backTop: backToEditButton.top >= 0,
          },
        },
      );
      await clickButton('返回编辑');
      await waitFor(
        `!!document.querySelector('textarea[aria-label="笔记正文"]')`,
        10000,
        '返回编辑',
      );
      await sleep(300);
      const back = await layout();
      record(
        '08',
        '从滚动后的预览返回编辑：正文完整保留，编辑区回到顶部，固定几何与工具栏恢复且没有整页滚动',
        (await evaluate(
          `document.querySelector('textarea[aria-label="笔记正文"]').value === ${JSON.stringify(longContent)}`,
        )) &&
          back.areaScrollTop === 0 &&
          back.chrome.toolbar !== null &&
          stable(top, back, chromeKeys) &&
          lockedAtZero(back),
        {
          titleValue: await readTitle(),
          areaScrollTop: back.areaScrollTop,
          area: back.area,
          scrollTops: back.scrollTops,
        },
      );

      await setValue('textarea[aria-label="笔记正文"]', '短内容第一行\n第二行');
      await waitNote(
        (rows) => rows.some((note) => note.content === '短内容第一行\n第二行'),
        '短内容落盘',
      );
      const short = await layout();
      await screenshot('v32-main-05-short-editor-light.png');
      record(
        '09',
        '内容很少时编辑区仍保持同一固定高度（不会忽大忽小），不存在整页滚动，保存/标题/工具栏照常显示',
        short.areaKind === 'editor' &&
          Math.abs(short.area.height - top.area.height) <= 1 &&
          short.areaScrollHeight <= short.areaClientHeight + 1 &&
          short.areaScrollTop === 0 &&
          lockedAtZero(short) &&
          chromeKeys.every((key) =>
            inside(short.chrome[key], short.metrics.width, short.metrics.height),
          ) &&
          stable(top, short, chromeKeys),
        {
          beforeArea: top.area,
          shortArea: short.area,
          scrollHeight: short.areaScrollHeight,
          clientHeight: short.areaClientHeight,
          doc: short.doc,
          scrollTops: short.scrollTops,
        },
      );

      await setValue('textarea[aria-label="笔记正文"]', longContent);
      await waitNote((rows) => rows.some((note) => note.content === longContent), '恢复长内容落盘');
      await setViewport(1440, 620);
      const compact = await layout();
      const compactCenter = {
        x: compact.area.left + compact.area.width / 2,
        y: compact.area.top + compact.area.height / 2,
      };
      await wheel(compactCenter.x, compactCenter.y, 2400, 1);
      const compactDown = await layout();
      await screenshot('v32-main-06-compact-620-scrolled.png');
      record(
        '10',
        '高度只有 620px 时仍锁定视口：标题/七按钮工具栏/正文顶底/提示全在屏内，滚轮只滚正文且固定栏不动',
        compact.area.height >= 150 &&
          compact.doc.scrollHeight <= compact.metrics.height + 1 &&
          chromeKeys.every((key) =>
            inside(compact.chrome[key], compact.metrics.width, compact.metrics.height),
          ) &&
          compactDown.areaScrollTop > 300 &&
          lockedAtZero(compactDown) &&
          stable(compact, compactDown, chromeKeys),
        {
          metrics: compact.metrics,
          area: compact.area,
          doc: compact.doc,
          title: compact.chrome.title,
          toolbar: compact.chrome.toolbar,
          hint: compact.chrome.hint,
          footer: compact.chrome.footer,
          scrollTopBefore: compact.areaScrollTop,
          scrollTopAfter: compactDown.areaScrollTop,
          movement: movement(compact, compactDown, chromeKeys),
        },
      );

      await setViewport(480, 900);
      await evaluate(
        `(() => { const el = document.querySelector('textarea[aria-label="笔记正文"]'); if (el) el.scrollTop = 0; return true; })()`,
      );
      await sleep(250);
      const narrow = await layout();
      const narrowCenter = {
        x: narrow.area.left + narrow.area.width / 2,
        y: narrow.area.top + narrow.area.height / 2,
      };
      await wheel(narrowCenter.x, narrowCenter.y, 2400, 1);
      const narrowDown = await layout();
      await screenshot('v32-main-07-narrow-480-scrolled.png');
      record(
        '11',
        '480×900 窄窗口：七个工具栏按钮全部可见、无横向溢出；长文滚动时标题/工具栏/正文依旧固定',
        narrow.buttons.length === 7 &&
          narrow.buttons.every((b) => inside(b, narrow.metrics.width, narrow.metrics.height)) &&
          narrow.toolbarLocal.scrollWidth <= narrow.toolbarLocal.clientWidth + 1 &&
          narrow.doc.scrollWidth <= narrow.metrics.width + 1 &&
          narrow.doc.scrollHeight <= narrow.metrics.height + 1 &&
          narrowDown.areaScrollTop > 300 &&
          lockedAtZero(narrowDown) &&
          stable(narrow, narrowDown, chromeKeys),
        {
          metrics: narrow.metrics,
          doc: narrow.doc,
          toolbarLocal: narrow.toolbarLocal,
          rows: new Set(narrow.buttons.map((b) => Math.round(b.top))).size,
          buttons: narrow.buttons,
          area: narrow.area,
          title: narrow.chrome.title,
          hint: narrow.chrome.hint,
          scrollTopBefore: narrow.areaScrollTop,
          scrollTopAfter: narrowDown.areaScrollTop,
          scrollTopsAfter: narrowDown.scrollTops,
          movement: movement(narrow, narrowDown, chromeKeys),
        },
      );

      await setViewport(420, 900);
      await evaluate(
        `(() => { const el = document.querySelector('textarea[aria-label="笔记正文"]'); if (el) el.scrollTop = 0; return true; })()`,
      );
      await sleep(250);
      const wrap = await layout();
      await wheel(
        wrap.area.left + wrap.area.width / 2,
        wrap.area.top + wrap.area.height / 2,
        1800,
        1,
      );
      const wrapDown = await layout();
      await screenshot('v32-main-07b-narrow-420-scrolled.png');
      record(
        '11b',
        '420×900 更窄窗口：工具栏确实自动折成多行，七个按钮仍全部在屏内，锁定的标题栏/工具栏在滚动正文后不动',
        wrap.buttons.length === 7 &&
          new Set(wrap.buttons.map((b) => Math.round(b.top))).size >= 2 &&
          wrap.buttons.every((b) => inside(b, wrap.metrics.width, wrap.metrics.height)) &&
          wrap.toolbarLocal.scrollWidth <= wrap.toolbarLocal.clientWidth + 1 &&
          wrap.doc.scrollWidth <= wrap.metrics.width + 1 &&
          wrapDown.areaScrollTop > 300 &&
          lockedAtZero(wrapDown) &&
          stable(wrap, wrapDown, chromeKeys),
        {
          metrics: wrap.metrics,
          rows: new Set(wrap.buttons.map((b) => Math.round(b.top))).size,
          buttons: wrap.buttons,
          toolbar: wrap.chrome.toolbar,
          area: wrap.area,
          hint: wrap.chrome.hint,
          footer: wrap.chrome.footer,
          doc: wrap.doc,
          scrollTopBefore: wrap.areaScrollTop,
          scrollTopAfter: wrapDown.areaScrollTop,
          movement: movement(wrap, wrapDown, chromeKeys),
        },
      );
      await setViewport(1440, 900);

      // 用原有设置入口切到深色，再回到同一个长笔记；验证主题不改变固定布局。
      await evaluate(`document.querySelector('button[aria-label="打开设置"]').click()`);
      await waitFor(`document.querySelector('h1')?.textContent.trim() === '设置'`, 15000, '设置页');
      await waitFor(`!!document.querySelector('.theme-choice--dark')`, 8000, '深色按钮');
      await evaluate(`document.querySelector('.theme-choice--dark').click()`);
      await waitFor(
        `document.documentElement.getAttribute('data-theme') === 'dark'`,
        8000,
        '深色生效',
      );
      await evaluate(`location.hash = '#/notes/${noteId}'`);
      await editorReady();
      await waitValue(longContent, '深色恢复长笔记');
      const darkTop = await layout();
      const darkCenter = {
        x: darkTop.area.left + darkTop.area.width / 2,
        y: darkTop.area.top + darkTop.area.height / 2,
      };
      await wheel(darkCenter.x, darkCenter.y, 3000, 1);
      const dark = await layout();
      await screenshot('v32-main-08-dark-scrolled.png');
      record(
        '12',
        '深色主题下固定布局不变：长文滚轮只滚正文，标题/工具栏/底部提示留在视口内，主题与原文均保留',
        dark.theme === 'dark' &&
          dark.shellClass.includes('app-shell--note-editor') &&
          dark.areaScrollTop > 300 &&
          lockedAtZero(dark) &&
          stable(darkTop, dark, chromeKeys) &&
          chromeKeys.every((key) =>
            inside(dark.chrome[key], dark.metrics.width, dark.metrics.height),
          ),
        {
          theme: dark.theme,
          area: dark.area,
          title: dark.chrome.title,
          toolbar: dark.chrome.toolbar,
          scrollTops: dark.scrollTops,
          movement: movement(darkTop, dark, chromeKeys),
        },
      );

      await client.send('Page.reload', { ignoreCache: true });
      await boot();
      await editorReady();
      await waitFor(
        `document.querySelector('textarea[aria-label="笔记正文"]')?.value === ${JSON.stringify(longContent)}`,
        15000,
        '刷新后长笔记恢复',
      );
      const reopened = await layout();
      await screenshot('v32-main-09-after-reload-dark.png');
      record(
        '13',
        '刷新后仍为深色主题，长笔记源文本与标题完整，默认回到滚动顶部且固定工作区仍成立',
        reopened.theme === 'dark' &&
          (await readTitle()) === title &&
          reopened.areaScrollTop === 0 &&
          reopened.areaScrollHeight > reopened.areaClientHeight + 500 &&
          reopened.shellClass.includes('app-shell--note-editor') &&
          lockedAtZero(reopened) &&
          chromeKeys.every((key) =>
            inside(reopened.chrome[key], reopened.metrics.width, reopened.metrics.height),
          ),
        {
          theme: reopened.theme,
          title: await readTitle(),
          areaScrollTop: reopened.areaScrollTop,
          area: reopened.area,
          doc: reopened.doc,
        },
      );

      await clickButton('返回笔记列表', 'body');
      await waitFor(
        `document.querySelector('h1')?.textContent.trim() === '笔记'`,
        15000,
        '回到笔记列表',
      );
      await sleep(350);
      const list = await layout();
      await screenshot('v32-main-10-list-after-return.png');
      record(
        '14',
        '离开笔记详情后恢复普通页面布局：移除锁定 class，外壳 overflow 不再 hidden，页面可正常滚动',
        !list.shellClass.includes('app-shell--note-editor') &&
          list.shellOverflowY !== 'hidden' &&
          list.scrollTops.window === 0,
        {
          hash: list.hash,
          shellClass: list.shellClass,
          shellOverflowY: list.shellOverflowY,
          doc: list.doc,
        },
      );

      const errors = client.consoleLines.filter((line) => line.type === 'error');
      const warnings = client.consoleLines.filter((line) => line.type === 'warning');
      const external = client.requests.filter((u) => /^https?:/i.test(u));
      record(
        '15',
        '全过程只加载 file:// 本地资源，无 HTTP(S) 外发请求，无未捕获异常与 console error/warning',
        errors.length === 0 &&
          warnings.length === 0 &&
          client.exceptions.length === 0 &&
          external.length === 0,
        {
          errors,
          warnings,
          exceptions: client.exceptions,
          external,
          requests: client.requests.length,
        },
      );
      payload.fixture = {
        noteId,
        title,
        longChars: longContent.length,
        longLines: longLines.length,
      };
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
          path.join(SHOTS, `v32-${PHASE}-FAILURE.png`),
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
  process.exit(fatal || results.some((r) => r.status !== 'PASS') ? 1 : 0);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
