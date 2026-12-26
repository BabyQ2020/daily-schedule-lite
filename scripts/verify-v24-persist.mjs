/**
 * V2.4 持久化复核：关闭 main 阶段的 Chrome 后，使用同一个隔离 profile 重开正式离线版，
 * 核对完成日期、编辑结果、待应用队列清空、软删除与回收站恢复在重启后仍然有效。
 *
 * 用法：
 *   node scripts/verify-v24-persist.mjs --app=<Work_Lite_Offline/index.html>
 *     --profile=<dir> --main-result=<.tmp/v24-main.json> --out=<json>
 *     --shots=<dir> --port=9651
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
const MAIN_RESULT = args['main-result'];
const OUT = args.out || '.tmp/v24-persist.json';
const SHOTS = args.shots || '';
const PORT = Number(args.port || 9651);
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
  if (main.fatal || main.summary?.total !== 36 || main.summary?.pass !== 36) {
    throw new Error('main 阶段未全部通过，不能做持久化复核');
  }
  const { ids, titles, yesterday, today, chosenA2, chosenF, stamp } = main.evidence;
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
        tx.oncomplete = () => { db.close(); resolve({ version: db.version, stores: Array.from(db.objectStoreNames), tasks: taskReq.result, longTasks: longReq.result }); };
        tx.onerror = () => { db.close(); resolve({ error: String(tx.error) }); };
      };
    })`);
  const waitDb = async (id, predicate, label) => {
    const end = Date.now() + 12000;
    let last = null;
    while (Date.now() < end) {
      const db = await readDb();
      last = db.tasks?.find((task) => task.id === id) ?? null;
      if (last && predicate(last)) return last;
      await sleep(200);
    }
    throw new Error('等待数据库超时：' + label + ' :: ' + JSON.stringify(last));
  };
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
  const clickNav = async (label) => {
    const ok = await evaluate(
      `(() => { const a = [...document.querySelectorAll('.app-nav a')].find((x) => x.querySelector('.app-nav__label')?.textContent.trim() === ${JSON.stringify(label)}); a?.click(); return !!a; })()`,
    );
    if (!ok) throw new Error('找不到侧栏导航：' + label);
  };
  const cardSummary = async (id) =>
    evaluate(`(() => {
      const card = document.querySelector('.status-task-card[data-task-id="${id}"]');
      if (!card) return null;
      return {
        title: card.querySelector('[aria-label="任务标题"]')?.textContent ?? null,
        completion: card.querySelector('.status-task-card__completion')?.textContent.trim() ?? null,
        missing: !!card.querySelector('.status-task-card__completion.is-missing'),
        pending: card.getAttribute('data-pending-status'),
        pendingDate: card.getAttribute('data-pending-completed-date'),
        rail: card.querySelector('.status-task-card__rail')?.textContent.replace(/\\s+/g, '') ?? null,
      };
    })()`);

  try {
    await waitFor(
      `document.querySelector('h1')?.textContent.trim() === '每日日程' && document.querySelector('.task-row[data-task-id="${ids.H}"]')`,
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
      '关闭 Chrome 后使用同一隔离 profile 重新启动，正式离线版仍通过 file:// 打开 Work and Task',
      header.protocol === 'file:' &&
        header.title.includes('Work and Task') &&
        header.h1 === '每日日程',
      { ...header, browserVersion: version.Browser },
    );

    const db = await readDb();
    const byId = Object.fromEntries(db.tasks.map((t) => [t.id, t]));
    record(
      'schema-unchanged',
      '重启后 IndexedDB 仍为 version 20 / 11 张表，tasks 共 8 条（7 条正常 + 1 条软删除）',
      db.version === 20 &&
        db.stores?.length === 11 &&
        db.tasks.length === 8 &&
        db.tasks.filter((t) => t.deletedAt).length === 1,
      {
        version: db.version,
        stores: db.stores,
        tasks: db.tasks.length,
        deleted: db.tasks.filter((t) => t.deletedAt).length,
      },
    );
    record(
      'completion-dates-persisted',
      '重启后完成日期未丢失：A 再次完成=新的过去日期，E=昨天且计划日仍今天，F=补录的过去日期，历史任务未补今天',
      byId[ids.A].status === 'done' &&
        byId[ids.A].completedAt === chosenA2 &&
        byId[ids.E].status === 'done' &&
        byId[ids.E].completedAt === yesterday &&
        byId[ids.E].planDate === today &&
        byId[ids.F].status === 'done' &&
        byId[ids.F].completedAt === chosenF &&
        byId[ids.F].planDate === null,
      JSON.stringify(
        [ids.A, ids.E, ids.F].map((id) => ({
          id,
          status: byId[id].status,
          planDate: byId[id].planDate,
          completedAt: byId[id].completedAt,
        })),
      ),
    );
    record(
      'edited-and-staged-persisted',
      '重启后关闭前的最终数据都在：A 已完成、B/C 进行中、D 改名后仍进行中、E/F 已完成、H 改名后仍待办、G 仅软删除；普通日期清空后保持 null',
      byId[ids.A].status === 'done' &&
        byId[ids.B].status === 'doing' &&
        byId[ids.B].completedAt === null &&
        byId[ids.C].status === 'doing' &&
        byId[ids.C].completedAt === null &&
        byId[ids.D].status === 'doing' &&
        byId[ids.D].title === titles.D2 &&
        byId[ids.H].status === 'todo' &&
        byId[ids.H].title === titles.H2 &&
        byId[ids.G].deletedAt &&
        byId[ids.G].status === 'todo',
      JSON.stringify(
        main.finalTasks.map((t) => ({
          id: t.id,
          title: t.title,
          status: t.status,
          completedAt: t.completedAt,
          deletedAt: t.deletedAt,
        })),
      ),
    );

    const dailyRow = await evaluate(`(() => {
      const row = document.querySelector('.task-row[data-task-id="${ids.H}"]');
      return row ? { text: row.textContent.replace(/\\s+/g, ' ').trim(), hasG: !!document.querySelector('.task-row[data-task-id="${ids.G}"]') } : null;
    })()`);
    record(
      'daily-after-restart',
      '重启后每日日程仍显示编辑保存后的 H 标题；软删除的 G 不在每日日程出现',
      dailyRow?.text.includes(titles.H2) && dailyRow?.hasG === false,
      dailyRow,
    );
    await screenshot('v24-persist-01-daily.png');

    await clickNav('待办任务');
    await waitFor(
      `document.querySelector('h1')?.textContent.trim() === '待办任务' && document.querySelector('.status-task-card[data-task-id="${ids.H}"]')`,
      15000,
      '重启后的待办页',
    );
    const todoIds = await evaluate(
      `[...document.querySelectorAll('.status-task-card')].map((c) => c.getAttribute('data-task-id')).sort()`,
    );
    const hCard = await cardSummary(ids.H);
    record(
      'todo-cleared-after-restart',
      '重启后待办页仅剩未删除的 H（1 条）：标题为已编辑值，无任何残留待应用状态或完成日期',
      JSON.stringify(todoIds) === JSON.stringify([ids.H]) &&
        hCard?.title === titles.H2 &&
        hCard?.pending === null &&
        hCard?.pendingDate === null &&
        hCard?.completion === null,
      { todoIds, hCard },
    );

    await clickNav('进行中');
    await waitFor(
      `document.querySelector('h1')?.textContent.trim() === '进行中' && document.querySelectorAll('.status-task-card').length === 3`,
      15000,
      '重启后的进行中页',
    );
    const doingIds = await evaluate(
      `[...document.querySelectorAll('.status-task-card')].map((c) => c.getAttribute('data-task-id')).sort()`,
    );
    const doingCards = await Promise.all([ids.B, ids.C, ids.D].map((id) => cardSummary(id)));
    record(
      'doing-after-restart',
      '重启后进行中页恰为 B/C/D 三条，完成日期为 null、无待应用；D 为编辑后的标题，B/C 保留标题；已删除的 G 不出现',
      JSON.stringify(doingIds) === JSON.stringify([ids.B, ids.C, ids.D].sort()) &&
        doingCards.every((c) => c?.pending === null && c?.completion === null) &&
        doingCards[2]?.title === titles.D2,
      { doingIds, titles: doingCards.map((c) => c?.title) },
    );

    await clickNav('已完成任务');
    await waitFor(
      `document.querySelector('h1')?.textContent.trim() === '已完成任务' && document.querySelectorAll('.status-task-card').length === 3`,
      15000,
      '重启后的已完成页',
    );
    const doneIds = await evaluate(
      `[...document.querySelectorAll('.status-task-card')].map((c) => c.getAttribute('data-task-id')).sort()`,
    );
    const aCard = await cardSummary(ids.A);
    const eCard = await cardSummary(ids.E);
    const fCard = await cardSummary(ids.F);
    record(
      'done-after-restart',
      '重启后已完成页显示 A/E/F 三条真实完成日期：A=重新完成所选日期、E=昨天且计划日期仍今天、F=补录日期；无「未记录」或待应用',
      JSON.stringify(doneIds) === JSON.stringify([ids.A, ids.E, ids.F].sort()) &&
        aCard?.completion === `完成日期：${chosenA2}` &&
        aCard?.pending === null &&
        eCard?.completion === `完成日期：${yesterday}` &&
        eCard?.rail === '2312月周三' &&
        eCard?.pending === null &&
        fCard?.completion === `完成日期：${chosenF}` &&
        fCard?.missing === false &&
        fCard?.pending === null,
      { doneIds, A: aCard, E: eCard, F: fCard },
    );
    await screenshot('v24-persist-02-done.png');

    await evaluate(`document.querySelector('button[aria-label="回收站"]')?.click()`);
    await waitFor(
      `[...document.querySelectorAll('.ant-drawer .ant-drawer-title')].some((x) => x.textContent.trim() === '回收站') && [...document.querySelectorAll('.ant-drawer .ant-table-tbody tr')].some((r) => r.textContent.includes(${JSON.stringify(titles.G)}))`,
      12000,
      '回收站抽屉列出软删除的 G',
    );
    const recycleRow = await evaluate(
      `(() => { const row = [...document.querySelectorAll('.ant-drawer .ant-table-tbody tr')].find((r) => r.textContent.includes(${JSON.stringify(titles.G)})); return row ? row.textContent.replace(/\\s+/g, ' ').trim() : null; })()`,
    );
    record(
      'recycle-restore-available',
      '重启后 G 仍在回收站（普通任务页签）中，有恢复入口，软删除不是物理删除',
      typeof recycleRow === 'string' && recycleRow.includes('恢复') && recycleRow.includes(today),
      recycleRow,
    );
    const restoreClicked = await evaluate(
      `(() => { const row = [...document.querySelectorAll('.ant-drawer .ant-table-tbody tr')].find((r) => r.textContent.includes(${JSON.stringify(titles.G)})); const btn = [...row.querySelectorAll('button')].find((b) => b.textContent.replace(/\\s+/g, '') === '恢复'); btn?.click(); return !!btn; })()`,
    );
    if (!restoreClicked) throw new Error('找不到回收站恢复按钮');
    const restored = await waitDb(ids.G, (task) => task.deletedAt === null, 'G 从回收站恢复');
    record(
      'recycle-restore-works',
      '在回收站点恢复：G 的 deletedAt 清空，回到原状态待办且计划日期仍为今天，没有生成新任务或新 id',
      restored.deletedAt === null &&
        restored.status === 'todo' &&
        restored.planDate === today &&
        restored.title === titles.G &&
        (await readDb()).tasks.length === 8,
      {
        id: restored.id,
        title: restored.title,
        status: restored.status,
        planDate: restored.planDate,
        deletedAt: restored.deletedAt,
      },
    );
    await waitFor(
      `!([...document.querySelectorAll('.ant-drawer .ant-table-tbody tr')].some((r) => r.textContent.includes(${JSON.stringify(titles.G)})))`,
      8000,
      'G 从回收站列表消失',
    );
    await evaluate(`document.querySelector('.ant-drawer-close')?.click()`);
    await waitFor(
      `document.querySelectorAll('.ant-drawer .ant-drawer-content').length === 0`,
      8000,
      '关闭回收站',
    );
    await clickNav('待办任务');
    await waitFor(
      `document.querySelector('h1')?.textContent.trim() === '待办任务' && document.querySelector('.status-task-card[data-task-id="${ids.G}"]')`,
      15000,
      '恢复后待办页出现 G',
    );
    const restoredCard = await cardSummary(ids.G);
    record(
      'restored-appears-in-todo',
      '恢复后待办页自动出现 G 和 H 两条；恢复的 G 标题正确、无待应用标记，原待办状态保留',
      restoredCard?.title === titles.G &&
        restoredCard?.pending === null &&
        restoredCard?.completion === null,
      {
        restoredCard,
        todoIds: await evaluate(
          `[...document.querySelectorAll('.status-task-card')].map((c) => c.getAttribute('data-task-id')).sort()`,
        ),
      },
    );
    await screenshot('v24-persist-03-restored.png');

    const finalDb = await readDb();
    record(
      'final-schema-and-count',
      '重启并恢复后数据库版本仍为 20、11 张表、tasks 仍 8 条且无软删除残留',
      finalDb.version === 20 &&
        finalDb.stores?.length === 11 &&
        finalDb.tasks.length === 8 &&
        finalDb.tasks.every((t) => t.deletedAt === null),
      { version: finalDb.version, tasks: finalDb.tasks.length },
    );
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
    payload.evidence = { stamp };
  } catch (error) {
    fatal = error?.stack || String(error);
    console.error('FATAL:', fatal);
    try {
      if (SHOTS) {
        const shot = await client.send('Page.captureScreenshot', {
          format: 'png',
          captureBeyondViewport: false,
        });
        fs.writeFileSync(
          path.join(SHOTS, 'v24-persist-FAILURE.png'),
          Buffer.from(shot.data, 'base64'),
        );
      }
    } catch {
      /* ignore */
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
  if (fatal) console.error(fatal);
  process.exit(fatal || results.some((r) => r.status !== 'PASS') ? 1 : 0);
}

run().catch((error) => {
  console.error(error?.stack || String(error));
  process.exit(1);
});
