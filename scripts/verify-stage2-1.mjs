/**
 * 阶段 2.1 验收：任务详情多行显示 / Alt+Enter 换行 / 列宽与窄屏布局。
 *
 * 用法：
 *   node scripts/verify-stage2-1.mjs --browser=chrome --app=<index.html>
 *     --profile=<dir> --out=<json> --shot=<png> --port=9497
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
const APP = args.app;
const PROFILE = args.profile;
const OUT = args.out || 'stage2_1-result.json';
const SHOT = args.shot || '';
const PORT = Number(args.port || (BROWSER === 'chrome' ? 9497 : 9498));
const EXE =
  BROWSER === 'edge'
    ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
    : 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function record(id, name, ok, detail) {
  results.push({
    id,
    name,
    status: ok === null ? 'NOT TESTED' : ok ? 'PASS' : 'FAIL',
    detail: detail == null ? '' : String(detail),
  });
  console.log(
    `  [${ok === null ? 'SKIP' : ok ? 'PASS' : 'FAIL'}] ${id} ${name} :: ${detail ?? ''}`,
  );
}
function killTree(pid) {
  try {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {
    /* ignore */
  }
}
function killProfile() {
  const ps = `Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'chrome.exe' -or $_.Name -eq 'msedge.exe') -and $_.CommandLine -and $_.CommandLine.Contains('${PROFILE.replace(/'/g, "''")}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    stdio: 'ignore',
  });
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

async function main() {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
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

  const payload = { browser: BROWSER, url, results };
  try {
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
    payload.browserVersion = version.Browser;

    const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!page) throw new Error('没有 page target');
    const client = createClient(page.webSocketDebuggerUrl);
    await client.opened;
    await client.send('Page.enable');
    await client.send('Runtime.enable');
    await client.send('Network.enable');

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
          /* retry */
        }
        await sleep(200);
      }
      throw new Error('等待超时：' + (label || expression));
    };
    const text = (expression) => evaluate(`(${expression}) ?? null`);
    const click = (expression) =>
      evaluate(
        `(() => { const el = ${expression}; if (!el) return false; el.click(); return true; })()`,
      );
    const focusEl = (selector) =>
      evaluate(
        `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.focus(); return true; })()`,
      );
    const typeText = (value) => client.send('Input.insertText', { text: value });
    const key = async (keyName, modifiers = 0) => {
      for (const type of ['keyDown', 'keyUp']) {
        await client.send('Input.dispatchKeyEvent', {
          type,
          key: keyName,
          code: keyName,
          windowsVirtualKeyCode: keyName === 'Enter' ? 13 : 0,
          nativeVirtualKeyCode: keyName === 'Enter' ? 13 : 0,
          modifiers,
        });
      }
    };
    const idb = (script) =>
      evaluate(`new Promise((resolve) => { const req = indexedDB.open('daily-schedule-lite');
        req.onerror = () => resolve({ error: String(req.error) });
        req.onsuccess = () => { const db = req.result; try { ${script} } catch (e) { db.close(); resolve({ error: String(e) }); } };
      })`);

    const stamp = Date.now().toString(36);
    payload.stamp = stamp;

    // ---------- 启动 ----------
    await waitFor(
      `document.querySelector('h1') && document.querySelector('h1').textContent.trim() === '每日日程' && document.querySelector('.schedule-board')`,
      25000,
      '每日日程',
    );
    record('boot', '打开 stage2.1 预览版', true, `title=${await text('document.title')}`);
    record(
      'title',
      '标题为 Work and Task',
      (await text('document.title')) === 'Work and Task',
      await text('document.title'),
    );

    const today = await text(
      `(() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); })()`,
    );

    const createTask = async (title) => {
      await waitFor(
        `document.querySelector('[data-date="${today}"] .day-group__add')`,
        20000,
        '当天分组渲染',
      );
      const focused = await focusEl(`[data-date="${today}"] .day-group__add`);
      if (!focused) throw new Error('当天快速新增输入框不可聚焦');
      await typeText(title);
      await key('Enter');
      const selector = `article.task-row[aria-label=${JSON.stringify(`任务 ${title}`)}]`;
      await waitFor(`document.querySelector(${JSON.stringify(selector)})`, 10000, '新任务出现');
      return text(`document.querySelector(${JSON.stringify(selector)}).dataset.taskId`);
    };

    const rowSel = (title) => `article.task-row[aria-label="任务 ${title}"]`;

    // ---------- 创建任务 ----------
    const titleA = `2.1多行-${stamp}`;
    const idA = await createTask(titleA);
    record('task-create', '创建任务（标题阅读态为文本）', Boolean(idA), `id=${idA}`);

    const titleDisplay = await evaluate(
      `(() => { const row = document.querySelector(${JSON.stringify(rowSel(titleA))}); const el = row && row.querySelector('[aria-label="任务标题"]'); return el ? { tag: el.tagName, cls: el.className } : null; })()`,
    );
    record(
      'title-display',
      '标题默认是两行文本而非输入框',
      titleDisplay &&
        titleDisplay.tag === 'DIV' &&
        String(titleDisplay.cls).includes('task-inline'),
      JSON.stringify(titleDisplay),
    );

    // ---------- 详情多行编辑：Alt+Enter ----------
    await click(
      `document.querySelector(${JSON.stringify(rowSel(titleA))}).querySelector('[aria-label="任务详情"]')`,
    );
    await waitFor(
      `document.querySelector('${rowSel(titleA)} textarea[aria-label="任务详情"]')`,
      8000,
      '详情编辑器',
    );
    await focusEl(`${rowSel(titleA)} textarea[aria-label="任务详情"]`);
    await typeText('第一段：需求确认');
    await key('Enter', 1); // Alt+Enter
    await typeText('第二段：实现与自测');
    await key('Enter', 1);
    await typeText('第三段：上线检查');
    await key('Enter', 1);
    await typeText('第四段：复盘');
    await key('Enter');

    await waitFor(
      `new Promise((resolve) => { const req = indexedDB.open('daily-schedule-lite'); req.onsuccess = () => { const db = req.result; const r = db.transaction('tasks','readonly').objectStore('tasks').get(${JSON.stringify(idA)}); r.onsuccess = () => { const t = r.result; db.close(); resolve(!!t && t.description === ${JSON.stringify('第一段：需求确认\n第二段：实现与自测\n第三段：上线检查\n第四段：复盘')}); }; }; })`,
      15000,
      '多行详情写入',
    );
    const savedText = await idb(
      `const r = db.transaction('tasks','readonly').objectStore('tasks').get(${JSON.stringify(idA)}); r.onsuccess = () => { const t = r.result; db.close(); resolve(t ? t.description : null); };`,
    );
    record(
      'detail-multiline',
      'Alt+Enter 插入换行、Enter 保存为多行字符串',
      savedText === '第一段：需求确认\n第二段：实现与自测\n第三段：上线检查\n第四段：复盘',
      JSON.stringify(savedText),
    );

    // 等 liveQuery 刷新，阅读态回显新详情后再测量
    await waitFor(
      `(() => { const row = document.querySelector(${JSON.stringify(rowSel(titleA))}); const el = row && row.querySelector('[aria-label="任务详情"]'); return !!el && el.textContent === ${JSON.stringify(savedText)}; })()`,
      15000,
      '详情回显',
    );

    const enterNoNewline = !String(savedText).startsWith('\n') && !String(savedText).endsWith('\n');
    record(
      'enter-saves',
      'Enter 保存且不额外插入换行',
      enterNoNewline,
      `starts/ends with newline: ${!enterNoNewline}`,
    );

    // 阅读态：保留换行 + 两行省略 + 展开入口
    const displayInfo = await evaluate(`(() => {
      const row = document.querySelector(${JSON.stringify(rowSel(titleA))});
      const el = row && row.querySelector('[aria-label="任务详情"]');
      if (!el) return null;
      const clamp = getComputedStyle(el).webkitLineClamp;
      return { text: el.textContent, clamp, expanded: el.className.includes('task-inline--expanded'), rowHeight: row.getBoundingClientRect().height, hasToggle: !!row.querySelector('.task-inline__toggle') };
    })()`);
    record(
      'detail-newlines',
      '阅读态保留原始换行',
      Boolean(
        displayInfo && displayInfo.text.includes('\n') && displayInfo.text.includes('第四段'),
      ),
      JSON.stringify({ text: displayInfo && displayInfo.text.slice(0, 40) }),
    );
    record(
      'detail-clamp',
      '默认按两行省略',
      Boolean(displayInfo && displayInfo.clamp === '2' && !displayInfo.expanded),
      `lineClamp=${displayInfo && displayInfo.clamp}`,
    );
    record(
      'detail-toggle',
      '超过两行显示「展开详情」',
      Boolean(displayInfo && displayInfo.hasToggle),
      `hasToggle=${displayInfo && displayInfo.hasToggle}`,
    );

    const heightBefore = displayInfo.rowHeight;
    await click(
      `document.querySelector(${JSON.stringify(rowSel(titleA))}).querySelector('.task-inline__toggle')`,
    );
    await sleep(500);
    const expandedInfo = await evaluate(
      `(() => { const row = document.querySelector(${JSON.stringify(rowSel(titleA))}); const el = row.querySelector('[aria-label="任务详情"]'); return { expanded: el.className.includes('task-inline--expanded'), rowHeight: row.getBoundingClientRect().height, toggle: row.querySelector('.task-inline__toggle').textContent.trim() }; })()`,
    );
    record(
      'detail-expand',
      '展开后完整显示且行高增加',
      expandedInfo.expanded &&
        expandedInfo.rowHeight > heightBefore + 8 &&
        expandedInfo.toggle === '收起详情',
      JSON.stringify({
        before: heightBefore,
        after: expandedInfo.rowHeight,
        toggle: expandedInfo.toggle,
      }),
    );

    await click(
      `document.querySelector(${JSON.stringify(rowSel(titleA))}).querySelector('.task-inline__toggle')`,
    );
    await sleep(400);
    const collapsedInfo = await evaluate(
      `(() => { const row = document.querySelector(${JSON.stringify(rowSel(titleA))}); const el = row.querySelector('[aria-label="任务详情"]'); return { expanded: el.className.includes('task-inline--expanded'), rowHeight: row.getBoundingClientRect().height, toggle: row.querySelector('.task-inline__toggle').textContent.trim() }; })()`,
    );
    record(
      'detail-collapse',
      '收起后恢复两行状态',
      !collapsedInfo.expanded &&
        collapsedInfo.toggle === '展开详情' &&
        Math.abs(collapsedInfo.rowHeight - heightBefore) < 8,
      JSON.stringify({
        height: collapsedInfo.rowHeight,
        baseline: heightBefore,
        toggle: collapsedInfo.toggle,
      }),
    );

    // 再次进入编辑，换行完整保留
    await click(
      `document.querySelector(${JSON.stringify(rowSel(titleA))}).querySelector('[aria-label="任务详情"]')`,
    );
    await waitFor(
      `document.querySelector('${rowSel(titleA)} textarea[aria-label="任务详情"]')`,
      8000,
      '再次编辑',
    );
    const reopened = await text(
      `document.querySelector('${rowSel(titleA)} textarea[aria-label="任务详情"]').value`,
    );
    record(
      'detail-reopen',
      '再次编辑时换行完整保留',
      reopened === savedText,
      JSON.stringify(reopened),
    );
    await key('Escape');
    await sleep(300);

    // ---------- 短详情不显示展开入口 ----------
    const titleB = `2.1短详情-${stamp}`;
    const idB = await createTask(titleB);
    await click(
      `document.querySelector(${JSON.stringify(rowSel(titleB))}).querySelector('[aria-label="任务详情"]')`,
    );
    await waitFor(
      `document.querySelector('${rowSel(titleB)} textarea[aria-label="任务详情"]')`,
      8000,
      '短详情编辑',
    );
    await focusEl(`${rowSel(titleB)} textarea[aria-label="任务详情"]`);
    await typeText('一行短详情');
    await key('Enter');
    await waitFor(
      `new Promise((resolve) => { const req = indexedDB.open('daily-schedule-lite'); req.onsuccess = () => { const db = req.result; const r = db.transaction('tasks','readonly').objectStore('tasks').get(${JSON.stringify(idB)}); r.onsuccess = () => { const t = r.result; db.close(); resolve(!!t && t.description === '一行短详情'); }; }; })`,
      15000,
      '短详情保存',
    );
    const shortToggle = await evaluate(
      `!!document.querySelector(${JSON.stringify(rowSel(titleB))}).querySelector('.task-inline__toggle')`,
    );
    record(
      'short-detail',
      '两行以内不显示展开入口',
      shortToggle === false,
      `hasToggle=${shortToggle}`,
    );

    // ---------- 列宽 ----------
    const widths = await evaluate(`(() => {
      const row = document.querySelector('article.task-row');
      if (!row) return null;
      const cells = [...row.children];
      const total = row.getBoundingClientRect().width;
      const ratio = (i) => (cells[i] ? cells[i].getBoundingClientRect().width / total : 0);
      return { total, title: ratio(0), detail: ratio(1), priority: ratio(2), status: ratio(3), due: ratio(4), note: ratio(5), overflow: row.scrollWidth - row.clientWidth };
    })()`);
    record(
      'columns',
      '宽屏列宽：详情约 40%、标题约 18%、短列收窄',
      Boolean(widths) &&
        widths.detail > 0.33 &&
        widths.detail < 0.47 &&
        widths.title > 0.12 &&
        widths.title < 0.24 &&
        widths.priority < 0.1 &&
        widths.status < 0.11 &&
        widths.overflow <= 2,
      JSON.stringify(
        widths && {
          total: Math.round(widths.total),
          title: widths.title.toFixed(2),
          detail: widths.detail.toFixed(2),
          priority: widths.priority.toFixed(2),
          status: widths.status.toFixed(2),
          due: widths.due.toFixed(2),
          overflow: widths.overflow,
        },
      ),
    );

    // ---------- 窄屏：纵向卡片 ----------
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 900,
      height: 1200,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await sleep(600);
    const narrow = await evaluate(`(() => {
      const head = document.querySelector('.task-table__head');
      const row = document.querySelector('article.task-row');
      if (!row) return null;
      const cells = [...row.children];
      const rects = cells.map((c) => c.getBoundingClientRect());
      return {
        headHidden: !head || getComputedStyle(head).display === 'none',
        detailWidthRatio: rects[1].width / row.getBoundingClientRect().width,
        maxRight: Math.max(...rects.map((r) => r.right)),
        viewport: window.innerWidth,
        rowHeight: row.getBoundingClientRect().height,
      };
    })()`);
    record(
      'narrow-layout',
      '窄屏 900px：表头隐藏、详情占满整行、无横向溢出',
      Boolean(narrow) &&
        narrow.headHidden &&
        narrow.detailWidthRatio > 0.8 &&
        narrow.maxRight <= narrow.viewport + 1,
      JSON.stringify(
        narrow && {
          headHidden: narrow.headHidden,
          detail: narrow.detailWidthRatio.toFixed(2),
          maxRight: Math.round(narrow.maxRight),
          viewport: narrow.viewport,
        },
      ),
    );
    await client.send('Emulation.clearDeviceMetricsOverride');
    await sleep(400);

    // ---------- 原有功能回归 ----------
    await click(
      `document.querySelector(${JSON.stringify(rowSel(titleB))}).querySelector('[aria-label="优先级"]')`,
    );
    await waitFor(
      `document.querySelector('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')`,
      8000,
      '优先级菜单',
    );
    await click(
      `document.querySelector('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')`,
    );
    await sleep(800);
    const priority = await idb(
      `const r = db.transaction('tasks','readonly').objectStore('tasks').get(${JSON.stringify(idB)}); r.onsuccess = () => { const t = r.result; db.close(); resolve(t ? t.priority : null); };`,
    );
    record('regress-priority', '优先级修改正常', priority === 'urgent', `priority=${priority}`);

    await click(
      `document.querySelector(${JSON.stringify(rowSel(titleB))}).querySelector('[aria-label="状态"]')`,
    );
    await waitFor(
      `document.querySelector('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')`,
      8000,
      '状态菜单',
    );
    await click(
      `[...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].find((i) => ((s) => String(s || '').replace(/\\s+/g, ''))(i.textContent).includes('已完成'))`,
    );
    await sleep(800);
    const status = await idb(
      `const r = db.transaction('tasks','readonly').objectStore('tasks').get(${JSON.stringify(idB)}); r.onsuccess = () => { const t = r.result; db.close(); resolve(t ? t.status : null); };`,
    );
    record('regress-status', '状态修改正常', status === 'done', `status=${status}`);

    await focusEl(`${rowSel(titleB)} input[aria-label="截止时间"]`);
    await evaluate(
      `(() => { const el = document.querySelector('${rowSel(titleB)} input[aria-label="截止时间"]'); el.setSelectionRange(0, el.value.length); return true; })()`,
    );
    await typeText('2026-12-20');
    await key('Enter');
    await sleep(800);
    const due = await idb(
      `const r = db.transaction('tasks','readonly').objectStore('tasks').get(${JSON.stringify(idB)}); r.onsuccess = () => { const t = r.result; db.close(); resolve(t ? t.dueDate : null); };`,
    );
    record('regress-due', '截止时间修改正常', due === '2026-12-20', `dueDate=${due}`);

    const noteValue = `备注-${stamp}`;
    await focusEl(`${rowSel(titleB)} input[aria-label="任务备注"]`);
    await evaluate(
      `(() => { const el = document.querySelector('${rowSel(titleB)} input[aria-label="任务备注"]'); el.setSelectionRange(0, el.value.length); return true; })()`,
    );
    await typeText(noteValue);
    await evaluate(
      `(() => { document.querySelector('${rowSel(titleB)} input[aria-label="任务备注"]').blur(); return true; })()`,
    );
    await sleep(900);
    const note = await idb(
      `const r = db.transaction('tasks','readonly').objectStore('tasks').get(${JSON.stringify(idB)}); r.onsuccess = () => { const t = r.result; db.close(); resolve(t ? t.note : null); };`,
    );
    record('regress-note', '备注失焦保存正常', note === noteValue, `note=${note}`);

    // 删除（软删除）
    await click(
      `document.querySelector(${JSON.stringify(rowSel(titleB))}).querySelector('[aria-label="更多操作"]')`,
    );
    await waitFor(
      `[...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].some((i) => ((s) => String(s || '').replace(/\\s+/g, ''))(i.textContent).includes('移入回收站'))`,
      8000,
      '删除菜单',
    );
    await click(
      `[...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')].find((i) => ((s) => String(s || '').replace(/\\s+/g, ''))(i.textContent).includes('移入回收站'))`,
    );
    await waitFor(`document.querySelector('.ant-modal-confirm-btns')`, 8000, '删除确认');
    await click(
      `[...document.querySelectorAll('.ant-modal-confirm-btns button')].find((b) => ((s) => String(s || '').replace(/\\s+/g, ''))(b.textContent).includes('移入'))`,
    );
    await waitFor(
      `!document.querySelector(${JSON.stringify(rowSel(titleB))})`,
      10000,
      '任务移出列表',
    );
    const deleted = await idb(
      `const r = db.transaction('tasks','readonly').objectStore('tasks').get(${JSON.stringify(idB)}); r.onsuccess = () => { const t = r.result; db.close(); resolve(t ? t.deletedAt : null); };`,
    );
    record('regress-delete', '删除任务（进回收站）正常', Boolean(deleted), `deletedAt=${deleted}`);

    // 长期任务页不受影响
    await evaluate(`location.hash = '#/long-term'; true`);
    await waitFor(
      `document.querySelector('h1') && document.querySelector('h1').textContent.trim() === '长期任务'`,
      15000,
      '长期任务页',
    );
    await click(`document.querySelector('[aria-label="新建长期任务"]')`);
    await waitFor(
      `document.querySelector('.ant-modal input[aria-label="长期任务标题"]')`,
      8000,
      '长期任务弹窗',
    );
    await focusEl('.ant-modal input[aria-label="长期任务标题"]');
    await typeText(`2.1长期-${stamp}`);
    await click(`document.querySelector('.ant-modal-footer .ant-btn-primary')`);
    await waitFor(
      `[...document.querySelectorAll('article.long-card')].some((c) => c.textContent.includes(${JSON.stringify(`2.1长期-${stamp}`)}))`,
      15000,
      '长期任务卡片',
    );
    record('regress-longterm', '长期任务页面仍正常（新建卡片）', true, '卡片已创建');
    await evaluate(`location.hash = '#/daily'; true`);
    await waitFor(`document.querySelector('.schedule-board')`, 15000, '回到每日日程');

    // 刷新后数据仍在
    await client.send('Page.reload', { ignoreCache: false });
    await waitFor(
      `document.querySelector('h1') && document.querySelector('h1').textContent.trim() === '每日日程' && document.querySelector('.schedule-board')`,
      25000,
      '刷新后',
    );
    const afterReload = await evaluate(
      `(() => { const row = document.querySelector(${JSON.stringify(rowSel(titleA))}); if (!row) return null; const el = row.querySelector('[aria-label="任务详情"]'); return { text: el ? el.textContent : null, rowHeight: row.getBoundingClientRect().height }; })()`,
    );
    record(
      'reload',
      '刷新后多行详情仍在且保留换行',
      Boolean(afterReload && afterReload.text === savedText),
      JSON.stringify(afterReload && { text: (afterReload.text || '').slice(0, 30) }),
    );

    // 数据库表与版本
    const tableInfo = await idb(
      `const names = [...db.objectStoreNames].sort(); const out = { version: db.version, names }; db.close(); resolve(out);`,
    );
    record(
      'tables',
      '数据库 11 表、版本 20 未变',
      Boolean(tableInfo) && tableInfo.version === 20 && tableInfo.names.length === 11,
      JSON.stringify(tableInfo),
    );

    const external = client.requests.filter((u) => !/^(file:|blob:|data:)/.test(u));
    record(
      'network',
      '无任何 HTTP(S) 网络请求',
      external.length === 0,
      `requests=${client.requests.length} external=${external.length}`,
    );
    const errors = client.consoleLines.filter((c) => c.type === 'error');
    record(
      'console',
      '控制台无 error',
      errors.length === 0,
      errors
        .slice(0, 2)
        .map((e) => e.text)
        .join(' | '),
    );
    record(
      'exceptions',
      '无未捕获异常',
      client.exceptions.length === 0,
      client.exceptions
        .slice(0, 2)
        .map((e) => e.description || e.text)
        .join(' | '),
    );

    payload.consoleErrors = errors.slice(0, 10);
    payload.exceptions = client.exceptions.slice(0, 5);

    if (SHOT) {
      try {
        const shot = await client.send('Page.captureScreenshot', {
          format: 'png',
          captureBeyondViewport: true,
        });
        fs.writeFileSync(SHOT, Buffer.from(shot.data, 'base64'));
        payload.screenshot = SHOT;
      } catch (e) {
        payload.screenshotError = String(e.message || e);
      }
    }
    client.ws.close();
  } catch (error) {
    record('fatal', '验收流程异常', false, String((error && error.message) || error));
    payload.error = String((error && error.stack) || error);
  } finally {
    killTree(child.pid);
    killProfile();
    await sleep(600);
  }

  payload.finishedAt = new Date().toISOString();
  payload.pass = results.every((r) => r.status !== 'FAIL');
  fs.writeFileSync(OUT, JSON.stringify(payload, null, 2), 'utf8');
  console.log(
    JSON.stringify({
      browser: BROWSER,
      pass: payload.pass,
      out: OUT,
      passCount: results.filter((r) => r.status === 'PASS').length,
      fails: results.filter((r) => r.status === 'FAIL').map((r) => r.id),
    }),
  );
  process.exit(payload.pass ? 0 : 2);
}

main().catch((error) => {
  console.error('FATAL ' + ((error && error.stack) || error));
  process.exit(3);
});
