/**
 * V2.5 持久化复核：关闭 main 阶段的 Chrome 后，使用同一个隔离 profile 重开正式离线版，
 * 核对自动开始后的状态/时间戳/完成日期/归档与软删在重启后仍有效，且没有重复自动写库。
 *
 * 用法：
 *   node scripts/verify-v26-persist.mjs --app=<Work_Lite_Offline/index.html>
 *     --profile=<dir> --main-result=<.verify/v26-main.json> --out=<json>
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
const OUT = args.out || '.verify/v26-persist.json';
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
  if (
    main.fatal ||
    main.summary?.total !== 47 ||
    main.summary?.pass !== 47 ||
    main.summary?.fail !== 0
  ) {
    throw new Error('main 阶段未全部通过，不能做持久化复核');
  }
  const { child, client, version, url } = await launch();
  const payload = {
    browser: 'Chrome',
    browserVersion: version.Browser,
    phase: 'persist',
    url,
    protocol: 'file:',
    previousMainSummary: main.summary,
  };
  let fatal = null;
  const shiftIso = (iso, offset) => {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  try {
    const evaluate = async (expression) => {
      const r = await client.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (r && r.exceptionDetails)
        throw new Error(
          '页面执行异常：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text),
        );
      return r && r.result ? r.result.value : undefined;
    };
    const waitFor = async (expression, timeout = 15000, label = '') => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        try {
          if (await evaluate(`!!(${expression})`)) return;
        } catch {
          /* loading */
        }
        await sleep(200);
      }
      throw new Error('等待超时：' + (label || expression));
    };
    const screenshot = async (name) => {
      if (!SHOTS) return;
      await client.send('Page.bringToFront');
      await sleep(400);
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
    const waitHeading = (heading) =>
      waitFor(
        `document.querySelector('h1')?.textContent.trim() === ${JSON.stringify(heading)}`,
        20000,
        '标题 ' + heading,
      );
    const readDb = () =>
      evaluate(`new Promise((resolve) => {
      const req = indexedDB.open('daily-schedule-lite');
      req.onerror = () => resolve({ error: String(req.error) });
      req.onsuccess = () => {
        const db = req.result;
        try {
          const tx = db.transaction(['tasks', 'longTasks', 'longTaskRuleVersions'], 'readonly');
          const tr = tx.objectStore('tasks').getAll();
          const lr = tx.objectStore('longTasks').getAll();
          const rr = tx.objectStore('longTaskRuleVersions').getAll();
          tx.oncomplete = () => { const info = { version: db.version, stores: Array.from(db.objectStoreNames) }; db.close(); resolve({ ...info, tasks: tr.result, longTasks: lr.result, rules: rr.result }); };
          tx.onerror = () => { const error = String(tx.error); db.close(); resolve({ error }); };
        } catch (error) { db.close(); resolve({ error: String(error) }); }
      };
    })`);
    const localDateOf = (iso) =>
      evaluate(
        `(() => { const d=new Date(${JSON.stringify(iso)}); const p=(n)=>String(n).padStart(2,'0'); return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate()); })()`,
      );
    const localClockOf = (iso) =>
      evaluate(
        `(() => { const d=new Date(${JSON.stringify(iso)}); const p=(n)=>String(n).padStart(2,'0'); return p(d.getHours())+':'+p(d.getMinutes())+':'+p(d.getSeconds()); })()`,
      );
    const info = await evaluate(
      `(() => { const d=new Date(); const p=(n)=>String(n).padStart(2,'0'); return { today: d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate()), now: d.toISOString(), tz: Intl.DateTimeFormat().resolvedOptions().timeZone }; })()`,
    );
    const today = info.today;
    const yesterday = shiftIso(today, -1);
    const tomorrow = shiftIso(today, 1);
    const dayAfter = shiftIso(today, 2);
    const createdChanged = shiftIso(today, -4);
    const chosenF = main.final?.completedAt;
    const m = String(main.final?.longProjectId || '').match(/^v26-(.+)-p1$/);
    if (!m) throw new Error('main 结果缺少夹具 stamp');
    const stamp = m[1];
    const tid = (n) => `v26-${stamp}-t${n}`;
    const pid = (n) => `v26-${stamp}-p${n}`;
    const expectedTitles = {
      T1: `V26-T1进行中-${stamp}`,
      T2: `V26-T2进行中-${stamp}`,
      T3: `V26-T3已完成有日期-${stamp}`,
      T4: `V26-T4历史完成缺日期-${stamp}`,
      T5: `V26-T5已移动计划-${stamp}`,
      T6: `V26-T6取消编辑-${stamp}`,
      T7: `V26-T7删除任务-${stamp}`,
      T8: `V26-T8关联项目-${stamp}`,
      T9: `V26-T9状态回归-${stamp}`,
    };
    const expectedP = {
      P1: `V26-A启用项目已编辑-${stamp}`,
      P2: `V26-B预研项目-${stamp}`,
      P3: `V26-C结束项目-${stamp}`,
      P4: `V26-D旧数据项目-${stamp}`,
      P5: `V26-G待删除项目-${stamp}`,
    };
    const expectedNewP = `V26-E新建预研项目-${stamp}`;

    await waitFor(
      `!!document.querySelector('h1') && location.protocol === 'file:' && document.title.includes('Work and Task')`,
      30000,
      '重启后的应用外壳',
    );
    const header = await evaluate(
      `({ protocol: location.protocol, title: document.title, href: location.href, hash: location.hash, initialHeading: document.querySelector('h1')?.textContent.trim() })`,
    );
    record(
      'reopen-file',
      '真实关闭 main 阶段 Chrome 后，用同一个隔离 profile 重新打开正式离线版：仍为 file://、标题 Work and Task，无需服务',
      header.protocol === 'file:' &&
        header.title.includes('Work and Task') &&
        /Work_Lite_Offline\/index\.html/.test(decodeURIComponent(header.href)),
      JSON.stringify({
        ...header,
        browserVersion: version.Browser,
        reopenedAt: info.now,
        timezone: info.tz,
      }),
    );

    const db = await readDb();
    if (!Array.isArray(db.tasks) || !Array.isArray(db.longTasks) || !Array.isArray(db.rules))
      throw new Error('重启读取 IndexedDB 失败：' + JSON.stringify(db).slice(0, 500));
    const tasksById = Object.fromEntries(db.tasks.map((t) => [t.id, t]));
    const longById = Object.fromEntries(db.longTasks.map((p) => [p.id, p]));
    const newP = db.longTasks.find((p) => p.title === expectedNewP);
    record(
      'schema-counts',
      '重启后仍为 IndexedDB version 20 / 11 张表；物理记录数精确为 tasks=9、longTasks=6、规则版本=1，无重复写入/数据丢失',
      db.version === 20 &&
        db.stores?.length === 11 &&
        db.tasks.length === 9 &&
        db.longTasks.length === 6 &&
        db.rules.length === 1,
      JSON.stringify({
        version: db.version,
        storeCount: db.stores?.length,
        tasks: db.tasks.length,
        longTasks: db.longTasks.length,
        rules: db.rules.length,
      }),
    );

    await clickNav('日程');
    await waitHeading('每日日程');
    await waitFor(
      `!!document.querySelector('.task-row[data-task-id="${tid(5)}"]')`,
      15000,
      '重启后日程 T5',
    );
    const daily = await evaluate(
      `({ rows: [...document.querySelectorAll('.task-row')].map((r) => ({ id: r.getAttribute('data-task-id'), title: r.querySelector('[aria-label="任务标题"]')?.textContent.trim() })), h1: document.querySelector('h1')?.textContent.trim(), hash: location.hash, oldLongPanel: !!document.querySelector('.long-panel') })`,
    );
    const dailyIds = daily.rows.map((r) => r.id);
    record(
      'reopen-daily-ui',
      '重启后每日日程读取同一 IndexedDB：显示编辑后的 T5 新标题与新计划日期所在行；T6/T9 正常，已删除 T7 不出现；仍是 file://#/daily 且无旧长期任务面板/抽屉',
      daily.h1 === '每日日程' &&
        daily.hash === '#/daily' &&
        dailyIds.length === 6 &&
        dailyIds.includes(tid(1)) &&
        dailyIds.includes(tid(2)) &&
        dailyIds.includes(tid(3)) &&
        dailyIds.includes(tid(5)) &&
        dailyIds.includes(tid(6)) &&
        dailyIds.includes(tid(9)) &&
        !dailyIds.includes(tid(7)) &&
        !dailyIds.includes(tid(4)) &&
        !dailyIds.includes(tid(8)) &&
        daily.rows.find((r) => r.id === tid(5))?.title === expectedTitles.T5 &&
        daily.oldLongPanel === false,
      JSON.stringify(daily),
    );
    await screenshot('v26-persist-01-daily.png');

    const t1 = tasksById[tid(1)],
      t2 = tasksById[tid(2)],
      t3 = tasksById[tid(3)],
      t4 = tasksById[tid(4)];
    record(
      'tasks-status-persisted',
      '重启后 T1/T2 仍进行中、T3 已完成且 completedAt=昨天/planDate=今天、T4 仍是已完成且补录的 completedAt 保留、无 planDate、没有自动补日期或改动原计划',
      t1?.status === 'doing' &&
        t2?.status === 'doing' &&
        t3?.status === 'done' &&
        t3?.completedAt === yesterday &&
        t3?.planDate === today &&
        t4?.status === 'done' &&
        t4?.completedAt === chosenF &&
        t4?.planDate === null &&
        t4?.title === expectedTitles.T4,
      JSON.stringify({
        T1: t1?.status,
        T2: t2?.status,
        T3: { status: t3?.status, completedAt: t3?.completedAt, planDate: t3?.planDate },
        T4: { status: t4?.status, completedAt: t4?.completedAt, planDate: t4?.planDate },
      }),
    );
    const t5 = tasksById[tid(5)],
      t6 = tasksById[tid(6)],
      t7 = tasksById[tid(7)],
      t8 = tasksById[tid(8)],
      t9 = tasksById[tid(9)];
    record(
      'tasks-edit-cancel-delete-persisted',
      '重启后 T5 编辑（新标题+后天计划）保留且同 id 无重复；T6 取消编辑原值未变；T7 仍为原 id 软删除记录；T8 关联 longTaskId、T9 原值保留',
      t5?.title === expectedTitles.T5 &&
        t5?.planDate === dayAfter &&
        t5?.description === 'T5 的原始说明' &&
        t5?.note === 'T5 的原始备注' &&
        t5?.status === 'todo' &&
        t6?.title === expectedTitles.T6 &&
        t6?.planDate === tomorrow &&
        t6?.note === 'T6 的原始备注' &&
        t7?.title === expectedTitles.T7 &&
        typeof t7?.deletedAt === 'string' &&
        t7?.deletedAt.length > 0 &&
        t8?.longTaskId === pid(5) &&
        t8?.planDate === null &&
        t9?.status === 'todo' &&
        t9?.completedAt === null &&
        t9?.planDate === tomorrow &&
        t8?.deletedAt === null &&
        t9?.deletedAt === null,
      JSON.stringify({
        T5: { title: t5?.title, planDate: t5?.planDate },
        T6: { title: t6?.title, planDate: t6?.planDate },
        T7: { title: t7?.title, deletedAt: t7?.deletedAt },
        T8: { longTaskId: t8?.longTaskId, planDate: t8?.planDate },
        T9: { status: t9?.status, completedAt: t9?.completedAt },
      }),
    );

    await clickNav('已完成');
    await waitHeading('已完成任务');
    await waitFor(
      `document.querySelectorAll('.status-task-card').length === 2`,
      15000,
      '重启后已完成页 2 条',
    );
    const doneUi = await evaluate(
      `({ cards: [...document.querySelectorAll('.status-task-card')].map((c) => ({ id: c.getAttribute('data-task-id'), pending: c.getAttribute('data-pending-status'), text: c.querySelector('.status-task-card__completion')?.textContent.trim() })), body: document.body.textContent.includes('修改完成日期') })`,
    );
    const d3 = doneUi.cards.find((c) => c.id === tid(3));
    const d4 = doneUi.cards.find((c) => c.id === tid(4));
    record(
      'reopen-completed-ui',
      '重启后已完成页显示 T3 实际完成日期和 T4 补录日期（独立于计划日期）；没有 pending 状态残留，仍无旧修改完成日期链接',
      doneUi.cards.length === 2 &&
        d3?.text === `完成日期：${yesterday}` &&
        d4?.text === `完成日期：${chosenF}` &&
        d3?.pending === null &&
        d4?.pending === null &&
        doneUi.body === false,
      JSON.stringify(doneUi),
    );
    await screenshot('v26-persist-02-completed.png');

    await clickNav('待办');
    await waitHeading('待办任务');
    await waitFor(
      `document.querySelectorAll('.status-task-card').length === 4`,
      15000,
      '重启后待办 4 条',
    );
    await waitFor(
      `document.querySelectorAll('.status-task-card__project').length === 1`,
      15000,
      '重启后 T8 关联项目标签',
    );
    const todoUi = await evaluate(
      `({ cards: [...document.querySelectorAll('.status-task-card')].map((c) => ({ id: c.getAttribute('data-task-id'), pending: c.getAttribute('data-pending-status'), text: c.textContent.replace(/\\s+/g, ' ').trim(), project: c.querySelector('.status-task-card__project')?.textContent.trim() ?? '' })) })`,
    );
    const todoIds = todoUi.cards.map((c) => c.id).sort();
    const expectedTodoIds = [tid(5), tid(6), tid(8), tid(9)].sort();
    record(
      'reopen-todo-ui',
      '重启后待办页只显示 T5/T6/T8/T9 四条未删除待办；软删除 T7 不因重启复活，无待应用残留，T8 仍显示所关联项目',
      JSON.stringify(todoIds) === JSON.stringify(expectedTodoIds) &&
        todoUi.cards.every((c) => c.pending === null) &&
        todoUi.cards.find((c) => c.id === tid(8))?.project.includes(expectedP.P5),
      JSON.stringify({
        ids: todoIds,
        cards: todoUi.cards.map((c) => ({ id: c.id, pending: c.pending, project: c.project })),
        t8Project: todoUi.cards.find((c) => c.id === tid(8))?.project,
        expectedP5: expectedP.P5,
      }),
    );
    await screenshot('v26-persist-03-todo.png');

    await clickNav('项目');
    await waitHeading('项目');
    await waitFor(
      `document.querySelectorAll('article.lifecycle-card').length === 6`,
      15000,
      '重启后项目 6 条',
    );
    const projectUi = await evaluate(
      `({ filters: [...document.querySelectorAll('.lifecycle-filter .ant-segmented-item-label')].map((x) => x.textContent.replace(/\\s+/g, ' ').trim()), cards: [...document.querySelectorAll('article.lifecycle-card')].map((c) => ({ id: c.getAttribute('data-project-id'), lifecycle: c.getAttribute('data-lifecycle'), legacy: c.getAttribute('data-legacy-lifecycle'), text: c.textContent.replace(/\\s+/g, ' ').trim() })), oldRule: !!document.querySelector('.long-card__rule'), oldChip: !!document.querySelector('.long-card__chip') })`,
    );
    const card = Object.fromEntries(projectUi.cards.map((c) => [c.id, c]));
    record(
      'reopen-project-filters',
      '重启后项目页统计为全部6 / 预研2 / 启用3 / 结束1，三态映射与生命周期保持，旧规则行与未来重复标签仍不渲染',
      JSON.stringify(projectUi.filters) ===
        JSON.stringify(['全部 6', '预研 2', '启用 3', '结束 1']) &&
        card[pid(1)]?.lifecycle === 'active' &&
        card[pid(2)]?.lifecycle === 'active' &&
        card[pid(3)]?.lifecycle === 'ended' &&
        card[pid(4)]?.lifecycle === 'active' &&
        card[pid(5)]?.lifecycle === 'research' &&
        newP &&
        card[newP.id]?.lifecycle === 'research' &&
        projectUi.oldRule === false &&
        projectUi.oldChip === false,
      JSON.stringify({
        filters: projectUi.filters,
        cards: projectUi.cards.map((c) => ({ id: c.id, lifecycle: c.lifecycle })),
      }),
    );
    record(
      'reopen-project-created-ui',
      '重启后新建的预研项目仍在，P1 仍显示编辑后标题/描述/新创建日期/L1 高，P5 恢复的预研项目仍在',
      !!card[pid(1)]?.text.includes(expectedP.P1) &&
        !!card[pid(1)]?.text.includes('编辑后的第一行') &&
        !!card[pid(1)]?.text.includes(`创建${createdChanged}`) &&
        !!card[pid(1)]?.text.includes('L1 高') &&
        !!card[pid(5)]?.text.includes(expectedP.P5) &&
        !!newP &&
        card[newP.id]?.text.includes(expectedNewP) &&
        card[newP.id]?.text.includes('第一行目标'),
      JSON.stringify({
        P1: card[pid(1)]?.text.slice(0, 260),
        P5: card[pid(5)]?.text.slice(0, 160),
        newP: newP?.id,
      }),
    );
    await screenshot('v26-persist-04-projects.png');

    const p1 = longById[pid(1)],
      p2 = longById[pid(2)],
      p3 = longById[pid(3)],
      p4 = longById[pid(4)],
      p5 = longById[pid(5)];
    record(
      'projects-persisted-details',
      '重启后 P1 的完整编辑/新创建日期保留：createdAt 本地日与09:30:45、startDate、描述、备注、L1高、active/endedAt null；P2 重开后 active 且 endedAt 清空；P3 仍 ended@昨天；P4 新 lifecycle active 且旧事件 paused/旧 startDate 原样；P5 恢复后 research/deletedAt null',
      p1?.title === expectedP.P1 &&
        p1?.description === '编辑后的第一行\n编辑后的第二行' &&
        p1?.note === '编辑后的项目备注' &&
        p1?.priority === 'urgent' &&
        p1?.lifecycle === 'active' &&
        p1?.endedAt === null &&
        p1?.startDate === createdChanged &&
        (await localDateOf(p1.createdAt)) === createdChanged &&
        (await localClockOf(p1.createdAt)) === '09:30:45' &&
        p1?.deletedAt === null &&
        p2?.lifecycle === 'active' &&
        p2?.endedAt === null &&
        p3?.lifecycle === 'ended' &&
        p3?.endedAt === shiftIso(today, -3) &&
        p4?.lifecycle === 'active' &&
        p4?.endedAt === null &&
        p4?.startDate === '2026-01-02' &&
        Array.isArray(p4?.events) &&
        p4.events.length === 1 &&
        p4.events[0]?.type === 'paused' &&
        p5?.lifecycle === 'research' &&
        p5?.endedAt === null &&
        p5?.deletedAt === null &&
        p5?.title === expectedP.P5 &&
        newP?.description === '第一行目标\n第二行范围' &&
        newP?.note === '新建预研备注' &&
        newP?.lifecycle === 'research' &&
        newP?.endedAt === null &&
        (await localDateOf(newP.startDate ?? newP.createdAt)) === today &&
        db.rules.length === 1 &&
        db.rules[0]?.taskId === pid(4) &&
        db.rules[0]?.spec?.kind === 'daily',
      JSON.stringify({
        P1: {
          title: p1?.title,
          desc: p1?.description,
          priority: p1?.priority,
          lifecycle: p1?.lifecycle,
          createdAt: p1?.createdAt,
          startDate: p1?.startDate,
        },
        P2: { lifecycle: p2?.lifecycle, endedAt: p2?.endedAt },
        P3: { lifecycle: p3?.lifecycle, endedAt: p3?.endedAt },
        P4: {
          lifecycle: p4?.lifecycle,
          events: p4?.events?.map((e) => e.type),
          startDate: p4?.startDate,
        },
        P5: { lifecycle: p5?.lifecycle, deletedAt: p5?.deletedAt },
        newP: newP && { id: newP.id, lifecycle: newP.lifecycle, startDate: newP.startDate },
        rules: db.rules.map((r) => ({ id: r.id, taskId: r.taskId, kind: r.spec?.kind })),
      }),
    );

    await sleep(1200);
    const external = client.requests.filter(
      (u) => !u.startsWith('file://') && !u.startsWith('data:') && !u.startsWith('blob:'),
    );
    record(
      'persist-no-network',
      '重启复核全过程仅 file://，无外部 http/https 请求',
      external.length === 0,
      JSON.stringify(external),
    );
    const errors = client.consoleLines.filter((x) => x.type === 'error' || x.type === 'assert');
    record(
      'persist-console-clean',
      '重启复核无 console.error/assert、无未捕获异常',
      errors.length === 0 && client.exceptions.length === 0,
      JSON.stringify({ errors: errors.slice(0, 3), exceptions: client.exceptions.slice(0, 3) }),
    );
    payload.final = {
      today,
      counts: { tasks: db.tasks.length, longTasks: db.longTasks.length, rules: db.rules.length },
      completedAt: t4?.completedAt,
      restoredProjectId: p5?.id,
      newProjectId: newP?.id,
    };
  } catch (error) {
    fatal = error?.stack || String(error);
    console.error('FATAL:', fatal);
    if (SHOTS) {
      try {
        const shot = await client.send('Page.captureScreenshot', {
          format: 'png',
          captureBeyondViewport: false,
        });
        fs.writeFileSync(
          path.join(SHOTS, 'v26-persist-FAILURE.png'),
          Buffer.from(shot.data, 'base64'),
        );
      } catch {
        /* ignore */
      }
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
  process.exit(fatal || results.some((r) => r.status === 'FAIL') ? 1 : 0);
}

run().catch((error) => {
  console.error(error?.stack || String(error));
  process.exit(1);
});
