/**
 * V2.3 持久化复核：关闭 Chrome 后，用 main 阶段留下的同一临时 profile 重新打开
 * 正式离线版本，确认空日期新建任务、关联项目改名、清除关联和旧任务都没有丢失。
 *
 * 用法：
 *   node scripts/verify-v23-persist.mjs --app=<Work_Lite_Offline/index.html>
 *     --profile=<dir> --main-result=<.tmp/v23-main.json> --out=<json>
 *     --shots=<dir> --port=9642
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
const MAIN_RESULT = args['main-result'];
const OUT = args.out || '.tmp/v23-persist.json';
const SHOTS = args.shots || '';
const PORT = Number(args.port || 9642);
const EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

if (!APP || !PROFILE || !MAIN_RESULT) {
  console.error('缺少 --app、--profile 或 --main-result');
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const record = (id, name, ok, detail = '') => {
  results.push({
    id: `persist.${id}`,
    name,
    status: ok ? 'PASS' : 'FAIL',
    detail: typeof detail === 'string' ? detail : JSON.stringify(detail),
  });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] persist.${id} ${name}`);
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
  return { child, client, version, url };
}

async function run() {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const main = JSON.parse(fs.readFileSync(MAIN_RESULT, 'utf8'));
  const detailOf = (id) => {
    const found = main.checks.find((c) => c.id === `main.${id}`);
    if (!found || found.status !== 'PASS') throw new Error('main 证据缺失：' + id);
    return JSON.parse(found.detail);
  };
  const emptyEvidence = detailOf('empty-date-create');
  const emptySaved = emptyEvidence.saved;
  const emptyTitle = emptyEvidence.afterCreate.cards[0].replace(/^任务 /, '');
  const reloadEvidence = detailOf('project-reload-persist');
  const cleared = detailOf('project-edit-clear').saved;
  const renamedTitle = detailOf('project-rename-live').setLongTitle;
  const clearedId = reloadEvidence.persisted.id;
  const longTaskId = reloadEvidence.persisted.longTaskId;
  const { child, client, version, url } = await launch();
  const payload = { browser: 'Chrome', browserVersion: version.Browser, phase: 'persist', url };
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
        /* navigation may still be in progress */
      }
      await sleep(200);
    }
    throw new Error('等待超时：' + (label || expression));
  };
  const readDb = () =>
    evaluate(`new Promise((resolve) => {
      const req = indexedDB.open('daily-schedule-lite');
      req.onerror = () => resolve({ error: String(req.error) });
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['tasks', 'longTasks'], 'readonly');
        const taskReq = tx.objectStore('tasks').getAll();
        const longReq = tx.objectStore('longTasks').getAll();
        tx.oncomplete = () => { db.close(); resolve({ version: db.version, tasks: taskReq.result, longTasks: longReq.result }); };
        tx.onerror = () => { db.close(); resolve({ error: String(tx.error) }); };
      };
    })`);
  const screenshot = async (name) => {
    if (!SHOTS) return;
    await client.send('Page.bringToFront');
    await sleep(350);
    const shot = await client.send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: false,
    });
    fs.writeFileSync(path.join(SHOTS, name), Buffer.from(shot.data, 'base64'));
  };

  try {
    await waitFor(
      `document.querySelector('h1')?.textContent.trim() === '每日日程' && document.querySelector('.task-row')`,
      30000,
      '重开后的每日日程首屏',
    );
    const header = await evaluate(`({
      protocol: location.protocol,
      title: document.title,
      h1: document.querySelector('h1')?.textContent.trim(),
      hash: location.hash,
      href: location.href,
    })`);
    record(
      'reopen-file',
      '关闭 Chrome 后使用同一 profile 重新启动，正式离线版本仍通过 file:// 正常打开',
      header.protocol === 'file:' &&
        header.title.includes('Work and Task') &&
        header.h1 === '每日日程',
      header,
    );

    await waitFor(
      `document.querySelector('.day-group[data-date="${emptySaved.planDate}"]')?.querySelector('.task-row[aria-label="任务 ${emptyTitle}"]') !== null`,
      12000,
      '重开后空日期中新建的任务区域',
    );
    const emptyDom = await evaluate(`({
      group: document.querySelector('.day-group[data-date="${emptySaved.planDate}"]')?.className,
      cards: [...document.querySelectorAll('.day-group[data-date="${emptySaved.planDate}"] .task-row')].map((row) => row.getAttribute('aria-label')),
    })`);
    const db = await readDb();
    const rawEmpty = db.tasks.find((t) => t.id === emptySaved.id);
    const rawCleared = db.tasks.find((t) => t.id === clearedId);
    const rawLinked = db.tasks.filter((t) => t.longTaskId === longTaskId);
    const rawLong = db.longTasks.find((t) => t.id === longTaskId);
    record(
      'empty-date-and-longTask-data',
      '重开后：主动选择过的空日期上新建的任务仍存在；保留关联的旧任务仍指向同一长期任务；清除关联的任务仍为 null；没有复制长期任务',
      rawEmpty?.planDate === emptySaved.planDate &&
        rawEmpty?.title === emptyTitle &&
        rawLinked.length === 1 &&
        rawCleared?.longTaskId === null &&
        rawCleared?.title === cleared.title &&
        rawLong?.title === renamedTitle &&
        !rawLong?.deletedAt &&
        db.longTasks.length === 8,
      {
        version: db.version,
        tasks: db.tasks.length,
        longTasks: db.longTasks.length,
        empty: rawEmpty && {
          id: rawEmpty.id,
          planDate: rawEmpty.planDate,
          longTaskId: rawEmpty.longTaskId,
        },
        linked: rawLinked.map((t) => ({ id: t.id, title: t.title, longTaskId: t.longTaskId })),
        cleared: rawCleared && {
          id: rawCleared.id,
          title: rawCleared.title,
          longTaskId: rawCleared.longTaskId,
        },
        renamed: rawLong && { id: rawLong.id, title: rawLong.title, deletedAt: rawLong.deletedAt },
      },
    );
    record(
      'empty-date-group-after-restart',
      '重开后每日日程仍显示该空日期任务区域及其任务，不需要重新选择日期',
      emptyDom.cards?.some((x) => x?.includes(emptyTitle)) && emptyDom.group?.includes('day-group'),
      emptyDom,
    );

    const dailyProjects = await evaluate(
      `[...document.querySelectorAll('.task-row__project')].map((x) => ({ text: x.textContent.trim(), title: x.getAttribute('title') }))`,
    );
    record(
      'daily-project-after-restart',
      '重开后每日日程仍用长期任务当前名称显示所属项目标签',
      dailyProjects.some((x) => x.text === `项目：${renamedTitle}` && x.title === renamedTitle),
      dailyProjects,
    );

    await evaluate(
      `(() => { const a = [...document.querySelectorAll('.app-nav a')].find((x) => x.querySelector('.app-nav__label')?.textContent.trim() === '待办任务'); a?.click(); return !!a; })()`,
    );
    await waitFor(
      `document.querySelector('h1')?.textContent.trim() === '待办任务' && document.querySelector('.status-task-card[data-task-id="${clearedId}"]')`,
      15000,
      '重开后的待办页和清除关联任务',
    );
    const linkedTitle = rawLinked[0].title;
    const clearedCard = await evaluate(`(() => {
      const row = [...document.querySelectorAll('.status-task-card')].find((c) => c.getAttribute('aria-label') === '任务 ' + ${JSON.stringify(cleared.title)});
      return row ? { project: row.querySelector('.status-task-card__project')?.textContent.trim() ?? null, status: row.getAttribute('data-pending-status') ?? null } : null;
    })()`);
    const linkedNav =
      rawLinked[0].status === 'doing'
        ? '进行中'
        : rawLinked[0].status === 'done'
          ? '已完成任务'
          : '待办任务';
    await evaluate(
      `(() => { const a = [...document.querySelectorAll('.app-nav a')].find((x) => x.querySelector('.app-nav__label')?.textContent.trim() === ${JSON.stringify(linkedNav)}); a?.click(); return !!a; })()`,
    );
    await waitFor(
      `document.querySelector('h1')?.textContent.trim() === ${JSON.stringify(linkedNav)} && document.querySelector('.status-task-card[data-task-id="${rawLinked[0].id}"]')`,
      15000,
      '重开后关联任务所在状态页',
    );
    const linkedCard = await evaluate(`(() => {
      const row = [...document.querySelectorAll('.status-task-card')].find((c) => c.getAttribute('aria-label') === '任务 ' + ${JSON.stringify(linkedTitle)});
      return row ? { project: row.querySelector('.status-task-card__project')?.textContent.trim() ?? null, status: row.getAttribute('data-pending-status') ?? null } : null;
    })()`);
    record(
      'cards-project-after-restart',
      '重开后状态卡片：保留关联的显示最新项目名，已清除关联的不显示项目标签；没有待应用状态',
      linkedCard?.project === `项目：${renamedTitle}` &&
        clearedCard?.project === null &&
        linkedCard?.status === null &&
        clearedCard?.status === null,
      { linkedStatus: rawLinked[0].status, linkedCard, clearedCard },
    );
    await screenshot('v23-14-restart-persist.png');

    const external = client.requests.filter(
      (requestUrl) => !requestUrl.startsWith('file:') && requestUrl !== 'about:blank',
    );
    const errors = client.consoleLines.filter((x) => x.type === 'error');
    record(
      'offline-clean',
      '重开后仍仅 file:// 离线资源；无外部请求、无 console.error、无未捕获异常',
      external.length === 0 && errors.length === 0 && client.exceptions.length === 0,
      { external, errors, exceptions: client.exceptions },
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
  process.exit(fatal || results.some((r) => r.status !== 'PASS') ? 1 : 0);
}

run().catch((error) => {
  console.error(error?.stack || String(error));
  process.exit(1);
});
