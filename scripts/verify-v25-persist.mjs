/**
 * V2.5 持久化复核：关闭 main 阶段的 Chrome 后，使用同一个隔离 profile 重开正式离线版，
 * 核对自动开始后的状态/时间戳/完成日期/归档与软删在重启后仍有效，且没有重复自动写库。
 *
 * 用法：
 *   node scripts/verify-v25-persist.mjs --app=<Work_Lite_Offline/index.html>
 *     --profile=<dir> --main-result=<.verify/v25-main.json> --out=<json>
 *     --shots=<dir> --port=9654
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
const OUT = args.out || '.verify/v25-persist.json';
const SHOTS = args.shots || '';
const PORT = Number(args.port || 9654);
const EXE = args.exe || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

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
  if (main.fatal || main.summary?.total !== 24 || main.summary?.pass !== 24) {
    throw new Error('main 阶段未全部通过，不能做持久化复核');
  }
  const { ids, titles, today, yesterday, stamp } = main.evidence;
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
        try {
          const tx = db.transaction('tasks', 'readonly');
          const taskReq = tx.objectStore('tasks').getAll();
          tx.oncomplete = () => { db.close(); resolve({ version: db.version, stores: Array.from(db.objectStoreNames), tasks: taskReq.result }); };
          tx.onerror = () => { db.close(); resolve({ error: String(tx.error) }); };
        } catch (error) { db.close(); resolve({ error: String(error) }); }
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
  const clickNav = async (label) => {
    const ok = await evaluate(
      `(() => { const a = [...document.querySelectorAll('.app-nav a')].find((x) => x.querySelector('.app-nav__label')?.textContent.trim() === ${JSON.stringify(label)}); a?.click(); return !!a; })()`,
    );
    if (!ok) throw new Error('找不到侧栏导航：' + label);
  };

  try {
    await waitFor(
      `document.querySelector('h1')?.textContent.trim() === '每日日程' && document.querySelector('.task-row[data-task-id="${ids.A}"]')`,
      30000,
      '重开后的每日日程首屏',
    );
    const header = await evaluate(`({
      protocol: location.protocol,
      title: document.title,
      h1: document.querySelector('h1')?.textContent.trim(),
      hash: location.hash,
      href: location.href,
      localDate: (() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); })()
    })`);
    record(
      'reopen-file',
      '关闭 Chrome 后使用同一隔离 profile 重新启动，正式离线版仍通过 file:// 打开 Work and Task',
      header.protocol === 'file:' &&
        header.title.includes('Work and Task') &&
        header.h1 === '每日日程' &&
        header.hash === '#/daily',
      JSON.stringify({
        ...header,
        browserVersion: version.Browser,
        previousTimezone: 'Pacific/Kiritimati',
        reopenedLocalDate: header.localDate,
      }),
    );

    const db = await readDb();
    if (!Array.isArray(db.tasks)) throw new Error('重启读取 tasks 失败：' + JSON.stringify(db));
    const byId = Object.fromEntries(db.tasks.map((t) => [t.id, t]));
    record(
      'schema-persisted',
      '重启后 IndexedDB 仍为 version 20 / 11 张表，10 条测试任务全部仍在（其中 1 条归档、1 条软删除）',
      db.version === 20 &&
        db.stores?.length === 11 &&
        db.tasks.length === 10 &&
        db.tasks.filter((t) => t.archivedAt).length === 1 &&
        db.tasks.filter((t) => t.deletedAt).length === 1,
      JSON.stringify({
        version: db.version,
        stores: db.stores,
        tasks: db.tasks.length,
        archived: db.tasks.filter((t) => t.archivedAt).length,
        deleted: db.tasks.filter((t) => t.deletedAt).length,
      }),
    );
    const expectedStatuses = {
      A: 'doing',
      B: 'doing',
      C: 'doing',
      D: 'todo',
      E: 'doing',
      F: 'doing',
      G: 'done',
      H: 'cancelled',
      I: 'todo',
      J: 'todo',
    };
    const actualStatuses = Object.fromEntries(
      Object.keys(expectedStatuses).map((key) => [key, byId[ids[key]]?.status ?? null]),
    );
    record(
      'statuses-persisted',
      '重启后最终状态原样保留：A/B/C/E/F 进行中、D 待办、G 已完成、H 已取消、I 归档待办、J 软删待办',
      Object.entries(expectedStatuses).every(([key, value]) => byId[ids[key]]?.status === value),
      JSON.stringify(actualStatuses),
    );
    const fields = [
      'id',
      'title',
      'description',
      'projectId',
      'status',
      'priority',
      'planDate',
      'dueDate',
      'completedAt',
      'parentId',
      'tags',
      'note',
      'archivedAt',
      'deletedAt',
      'createdAt',
      'updatedAt',
    ];
    const mismatches = main.finalTasks
      .filter((expected) => {
        const actual = byId[expected.id];
        return (
          !actual ||
          fields.some((key) => JSON.stringify(actual[key]) !== JSON.stringify(expected[key]))
        );
      })
      .map((expected) => {
        const actual = byId[expected.id];
        return {
          id: expected.id,
          keys: fields.filter(
            (key) => JSON.stringify(actual?.[key]) !== JSON.stringify(expected[key]),
          ),
        };
      });
    record(
      'all-fields-persisted',
      '重启后 10 条任务的 16 个字段逐一与关闭前一致：状态、计划日期、截止日期、completedAt、updatedAt、创建时间、标签、备注、归档/软删标记都未丢失或被改写',
      mismatches.length === 0,
      JSON.stringify({
        mismatches,
        sample: {
          G: {
            status: byId[ids.G]?.status,
            planDate: byId[ids.G]?.planDate,
            completedAt: byId[ids.G]?.completedAt,
          },
          C: { status: byId[ids.C]?.status, completedAt: byId[ids.C]?.completedAt },
        },
      }),
    );
    record(
      'historical-completion-persisted',
      '历史已完成 G 的实际完成日期仍为昨日，计划日期仍为昨日；自动开始的 C/E 没有伪造 completedAt',
      byId[ids.G]?.status === 'done' &&
        byId[ids.G]?.completedAt === yesterday &&
        byId[ids.G]?.planDate === yesterday &&
        byId[ids.C]?.completedAt === null &&
        byId[ids.E]?.completedAt === null,
      JSON.stringify({
        G: byId[ids.G],
        C: byId[ids.C]?.completedAt,
        E: byId[ids.E]?.completedAt,
        yesterday,
        today,
      }),
    );
    record(
      'archive-delete-flags-persisted',
      '已归档 I 和已软删除 J 的标记与待办状态仍在，重启也未被自动开始（软删除不是物理删除）',
      !!byId[ids.I]?.archivedAt &&
        byId[ids.I]?.deletedAt === null &&
        byId[ids.I]?.status === 'todo' &&
        !!byId[ids.J]?.deletedAt &&
        byId[ids.J]?.archivedAt === null &&
        byId[ids.J]?.status === 'todo',
      JSON.stringify({
        I: { archivedAt: byId[ids.I]?.archivedAt, status: byId[ids.I]?.status },
        J: { deletedAt: byId[ids.J]?.deletedAt, status: byId[ids.J]?.status },
      }),
    );

    const beforeQuiet = JSON.stringify(db.tasks);
    await sleep(3500);
    const quietDb = await readDb();
    const bodyAfterLaunch = await evaluate(`document.body.innerText.replace(/\\s+/g, ' ').trim()`);
    record(
      'restart-no-duplicate-sweep',
      '重启并等待后再读库：所有任务（含 updatedAt）完全不变，无重复自动开始、无重复提示；仅有明确“已将 N 项…”成功反馈才算触发',
      !fatal &&
        JSON.stringify(quietDb.tasks) === beforeQuiet &&
        !/已将\s*\d+\s*项到期待办任务自动转为进行中/.test(bodyAfterLaunch),
      JSON.stringify({
        unchanged: JSON.stringify(quietDb.tasks) === beforeQuiet,
        toastFound: /已将\s*\d+\s*项到期待办任务自动转为进行中/.test(bodyAfterLaunch),
      }),
    );
    await screenshot('v25-persist-01-daily.png');

    const prefixId = `v25-${stamp}-`;
    const visibleIds = () =>
      evaluate(
        `[...document.querySelectorAll('[data-task-id]')].map((el) => el.getAttribute('data-task-id')).filter((id) => id.startsWith(${JSON.stringify(prefixId)})).sort()`,
      );
    await clickNav('待办任务');
    await waitFor(
      `document.querySelector('h1')?.textContent.trim() === '待办任务'`,
      10000,
      '重启后的待办页',
    );
    await waitFor(
      `!!document.querySelector('.status-task-card[data-task-id="${ids.D}"]')`,
      10000,
      '重启后的待办 D',
    );
    const todoIds = await visibleIds();
    record(
      'todo-ui-after-restart',
      '重启后待办页仅剩未排期 D；已自动开始的 A/B/C/E 不回到待办，历史完成 G、取消 H、归档 I、软删 J 也不出现',
      JSON.stringify(todoIds) === JSON.stringify([ids.D]),
      JSON.stringify(todoIds),
    );
    await screenshot('v25-persist-02-todo.png');

    await clickNav('进行中');
    await waitFor(
      `document.querySelector('h1')?.textContent.trim() === '进行中'`,
      10000,
      '重启后的进行中页',
    );
    await waitFor(
      `!!document.querySelector('.status-task-card[data-task-id="${ids.E}"]')`,
      10000,
      '重启后的进行中 E',
    );
    const doingIds = await visibleIds();
    const doingExpected = ['A', 'B', 'C', 'E', 'F'].map((key) => ids[key]).sort();
    record(
      'doing-ui-after-restart',
      '重启后进行中页显示 A/B/C/E/F 五项（含启动补齐、运行中自动开始与待应用后应用的 E），没有重复卡片或幽灵待应用标记',
      JSON.stringify(doingIds) === JSON.stringify(doingExpected) &&
        (await evaluate(
          `[...document.querySelectorAll('.status-task-card[data-pending-status]')].length`,
        )) === 0,
      JSON.stringify({ doingIds, doingExpected }),
    );
    await screenshot('v25-persist-03-doing.png');

    await clickNav('已完成任务');
    await waitFor(
      `document.querySelector('h1')?.textContent.trim() === '已完成任务'`,
      10000,
      '重启后的已完成页',
    );
    await waitFor(
      `!!document.querySelector('.status-task-card[data-task-id="${ids.G}"]')`,
      10000,
      '重启后的已完成 G',
    );
    const doneIds = await visibleIds();
    const gCard = await evaluate(`(() => {
      const card = document.querySelector('.status-task-card[data-task-id="${ids.G}"]');
      return card ? {
        text: card.textContent.replace(/\\s+/g, ' ').trim(),
        completion: card.querySelector('.status-task-card__completion')?.textContent.trim() ?? null,
        missing: !!card.querySelector('.status-task-card__completion.is-missing')
      } : null;
    })()`);
    record(
      'done-ui-after-restart',
      '重启后已完成页仅显示 G，实际完成日期（昨日）和完成状态在关闭/重开后仍正确显示',
      JSON.stringify(doneIds) === JSON.stringify([ids.G]) &&
        gCard?.completion?.includes(yesterday) === true &&
        gCard?.missing === false &&
        !!gCard?.text?.includes('已完成'),
      JSON.stringify({ doneIds, gCard }),
    );
    await screenshot('v25-persist-04-done.png');

    await clickNav('每日日程');
    await waitFor(
      `document.querySelector('h1')?.textContent.trim() === '每日日程'`,
      10000,
      '回到每日日程',
    );
    await waitFor(
      `!!document.querySelector('.task-row[data-task-id="${ids.A}"]')`,
      10000,
      '每日日程中的 A',
    );
    record(
      'no-unexpected-network-after-restart',
      '重启后仍仅通过 file:// 离线加载：无外部网络请求、无 console.error、无未捕获异常',
      client.requests.filter(
        (requestUrl) => !requestUrl.startsWith('file:') && requestUrl !== 'about:blank',
      ).length === 0 &&
        client.consoleLines.filter((line) => line.type === 'error').length === 0 &&
        client.exceptions.length === 0,
      JSON.stringify({
        external: client.requests.filter(
          (requestUrl) => !requestUrl.startsWith('file:') && requestUrl !== 'about:blank',
        ),
        errors: client.consoleLines.filter((line) => line.type === 'error').slice(0, 4),
        exceptions: client.exceptions.slice(0, 4),
      }),
    );
    payload.evidence = { stamp, ids, titles, today, yesterday };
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
          path.join(SHOTS, 'v25-persist-FAILURE.png'),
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
