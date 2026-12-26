/**
 * 任务状态分类增量验收（重启持久化阶段）：使用与 main 阶段相同的浏览器 profile，
 * 关闭浏览器后重新以 file:// 打开，确认状态、排序、完成时间与界面仍一致。
 *
 * 用法：
 *   node scripts/verify-task-status-persist.mjs --browser=chrome --app=<index.html>
 *     --profile=<dir> --state=<main stage json> --out=<json> [--shots=<dir>] [--port=9521]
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
const STATE = args.state;
const OUT = args.out || `task-status-${BROWSER}-persist.json`;
const SHOTS = args.shots || '';
const PORT = Number(args.port || (BROWSER === 'chrome' ? 9521 : 9522));
const EXE =
  BROWSER === 'edge'
    ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
    : 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];

function record(id, name, ok, detail) {
  const status = ok === null ? 'SKIP' : ok ? 'PASS' : 'FAIL';
  results.push({
    id: `persist.${id}`,
    name,
    status,
    detail: detail == null ? '' : String(detail).slice(0, 1200),
  });
  console.log(`  [${status}] ${id} ${name} :: ${detail ?? ''}`);
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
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
  return { child, client, version, url };
}

async function main() {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const saved = JSON.parse(fs.readFileSync(STATE, 'utf8'));
  const { child, client, version, url } = await launch();
  const payload = { browser: BROWSER, browserVersion: version.Browser, phase: 'persist', url };
  let fatal = null;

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
        if (await evaluate(`!!(${expression})`)) return;
      } catch {
        /* page may be navigating; retry */
      }
      await sleep(200);
    }
    throw new Error('等待超时：' + (label || expression));
  };
  const clickNav = (label) =>
    evaluate(
      `(() => { const a = [...document.querySelectorAll('.app-nav a')].find((x) => x.querySelector('.app-nav__label')?.textContent.trim() === ${JSON.stringify(label)}); if (!a) return false; a.click(); return true; })()`,
    );
  const cardTitles = () =>
    evaluate(
      `[...document.querySelectorAll('.status-task-card')].map((c) => (c.getAttribute('aria-label') ?? '').replace(/^任务 /, ''))`,
    );
  const cardInfo = (id) =>
    evaluate(`(() => {
      const card = document.querySelector('.status-task-card[data-task-id=${JSON.stringify(id)}]');
      if (!card) return null;
      return {
        title: card.querySelector('[aria-label="任务标题"]')?.textContent ?? null,
        desc: card.querySelector('[aria-label="任务详情"]')?.textContent ?? null,
        note: card.querySelector('.status-task-card__note')?.textContent ?? null,
        priority: card.querySelector('button[aria-label="优先级"]')?.textContent.replace(/\\s+/g, '').trim() ?? null,
        status: card.querySelector('button[aria-label="状态"]')?.textContent.replace(/\\s+/g, '').trim() ?? null,
        cls: card.className,
      };
    })()`);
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

  try {
    await waitFor(
      `location.hash === '#/daily' && document.querySelector('h1')?.textContent.trim() === '每日日程' && document.querySelector('.schedule-board')`,
      30000,
      '重启后默认进入每日日程',
    );
    record(
      'boot',
      '关闭浏览器后用同一 profile 重开，默认进入 #/daily 每日日程',
      true,
      await evaluate('location.href'),
    );
    record(
      'file',
      '重启后仍为 file:// 协议，标题 Work and Task',
      (await evaluate('location.protocol')) === 'file:' &&
        (await evaluate('document.title')) === 'Work and Task',
      JSON.stringify({
        protocol: await evaluate('location.protocol'),
        title: await evaluate('document.title'),
      }),
    );

    const schema = await idb(
      `const info = { version: db.version, stores: [...db.objectStoreNames] }; db.close(); resolve(info);`,
    );
    record(
      'schema',
      '重启后 IndexedDB 仍为 version 20、11 张表',
      schema && schema.version === 20 && schema.stores.length === 11,
      JSON.stringify({ version: schema && schema.version, count: schema && schema.stores.length }),
    );
    const all = await idb(
      `const r = db.transaction('tasks','readonly').objectStore('tasks').getAll();
       r.onsuccess = () => { const rows = r.result; db.close(); resolve(rows); };
       r.onerror = () => { db.close(); resolve({ error: String(r.error) }); };`,
    );
    const active = (t) => t.archivedAt === null && t.deletedAt === null;
    const stats = {
      total: all.length,
      todo: all.filter((t) => active(t) && t.status === 'todo').length,
      doing: all.filter((t) => active(t) && t.status === 'doing').length,
      done: all.filter((t) => active(t) && t.status === 'done').length,
      cancelled: all.filter((t) => active(t) && t.status === 'cancelled').length,
      archived: all.filter((t) => t.archivedAt !== null).length,
      deleted: all.filter((t) => t.deletedAt !== null).length,
    };
    record(
      'db-persist',
      '关闭浏览器重开后 11 条任务及状态计数不变',
      sameJson(stats, saved.stats),
      JSON.stringify(stats),
    );
    const task = all.find((t) => t.id === saved.idA);
    record(
      'task-persist',
      '目标任务的完成状态、标题、描述、备注、L3 优先级与完成时间均保留',
      !!task &&
        task.title === saved.finalTitle &&
        task.description === saved.finalDescription &&
        task.note === saved.finalNote &&
        task.status === 'done' &&
        task.priority === 'low' &&
        task.completedAt === saved.finalCompletedAt &&
        task.createdAt === saved.createdAt,
      JSON.stringify(
        task && {
          title: task.title,
          status: task.status,
          priority: task.priority,
          completedAt: task.completedAt,
          createdAt: task.createdAt,
        },
      ),
    );

    await clickNav('已完成任务');
    await waitFor(
      `location.hash === '#/completed' && document.querySelector('h1')?.textContent.trim() === '已完成任务' && document.querySelectorAll('.status-task-card').length === 2`,
      20000,
      '重启后已完成页',
    );
    const doneOrder = await cardTitles();
    const info = await cardInfo(saved.idA);
    record(
      'done-persist',
      '重启后已完成任务页两条且顺序正确，目标任务状态/优先级/描述/备注完整',
      sameJson(doneOrder, saved.finalDoneExpected) &&
        !!info &&
        info.status === '已完成' &&
        info.priority === 'L3' &&
        info.desc === saved.finalDescription &&
        info.note === `备注：${saved.finalNote}` &&
        info.cls.includes('is-done'),
      JSON.stringify({ doneOrder, info }),
    );
    await screenshot('v21-08-persisted-done.png');

    await clickNav('待办任务');
    await waitFor(
      `location.hash === '#/todo' && document.querySelector('h1')?.textContent.trim() === '待办任务' && document.querySelectorAll('.status-task-card').length === 5`,
      20000,
      '重启后待办页',
    );
    const todoOrder = await cardTitles();
    record(
      'todo-persist',
      '重启后待办任务 5 条且顺序不变（目标任务不在其中）',
      sameJson(todoOrder, saved.finalTodoExpected),
      JSON.stringify(todoOrder),
    );

    await clickNav('进行中');
    await waitFor(
      `location.hash === '#/in-progress' && document.querySelector('h1')?.textContent.trim() === '进行中' && document.querySelectorAll('.status-task-card').length === 1`,
      20000,
      '重启后进行中页',
    );
    const doingOrder = await cardTitles();
    record(
      'doing-persist',
      '重启后进行中任务 1 条且正确',
      sameJson(doingOrder, saved.finalDoingExpected),
      JSON.stringify(doingOrder),
    );
  } catch (error) {
    fatal = error;
    record(
      'fatal',
      '持久化阶段执行中断',
      false,
      error && error.stack ? error.stack : String(error),
    );
  } finally {
    try {
      payload.title = await evaluate('document.title');
      const external = [
        ...new Set([
          ...client.requests,
          ...(await evaluate(`performance.getEntriesByType('resource').map((e) => e.name)`)),
        ]),
      ].filter((u) => /^(https?|wss?):/i.test(u));
      record(
        'network',
        '重启后仍无任何 http(s)/ws 外部请求',
        external.length === 0,
        JSON.stringify(external),
      );
      const errors = client.consoleLines.filter((l) => l.type === 'error');
      record('console', '重启后控制台无 error', errors.length === 0, JSON.stringify(errors));
      record(
        'exceptions',
        '重启后无未捕获异常',
        client.exceptions.length === 0,
        JSON.stringify(client.exceptions),
      );
    } catch (error) {
      record('diagnostics', '收集重启后的网络/控制台诊断', false, String(error));
    }
    payload.results = results;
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
    console.log(`\n${BROWSER} persist: ${pass} PASS / ${fail} FAIL -> ${OUT}`);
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
        phase: 'persist',
        results: [...results, { id: 'fatal', name: String(error), status: 'FAIL' }],
      },
      null,
      2,
    ),
  );
  process.exit(1);
});
