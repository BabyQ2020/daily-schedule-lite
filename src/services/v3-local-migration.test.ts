import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase, type WorkbenchDatabase } from '@/db/db';
import { listTasks } from '@/repositories/tasks';
import {
  LEGACY_V2_DB_NAME,
  LEGACY_V2_TABLES,
  migrateLegacyV2Snapshot,
  migrateLocalV2IfNeeded,
  readLegacyV2Snapshot,
} from '@/services/v3-local-migration';

type RawRows = Record<(typeof LEGACY_V2_TABLES)[number], unknown[]>;

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error(`delete blocked: ${name}`));
  });
}

async function seedLegacy(rows: RawRows): Promise<void> {
  await deleteDatabase(LEGACY_V2_DB_NAME);
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(LEGACY_V2_DB_NAME, 25);
    request.onupgradeneeded = () => {
      for (const name of LEGACY_V2_TABLES) {
        request.result.createObjectStore(name, {
          keyPath:
            name === 'settings' || name === 'meta' ? 'key' : name === 'dailyPlans' ? 'date' : 'id',
        });
      }
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const connection = request.result;
      const tx = connection.transaction([...LEGACY_V2_TABLES], 'readwrite');
      for (const name of LEGACY_V2_TABLES) {
        for (const row of rows[name]) tx.objectStore(name).put(row);
      }
      tx.oncomplete = () => {
        connection.close();
        resolve();
      };
      tx.onerror = () => {
        connection.close();
        reject(tx.error);
      };
      tx.onabort = () => {
        connection.close();
        reject(tx.error ?? new Error('旧库夹具写入中止'));
      };
    };
  });
}

function legacyRows(): RawRows {
  return {
    tasks: [
      {
        id: 'old-task-1',
        title: '旧任务：含旧标签、旧项目关联与旧备注',
        description: '描述保留',
        status: 'done',
        priority: 'high',
        planDate: '2026-12-25',
        dueDate: '2026-12-26',
        completedAt: '2026-12-25T02:00:00.000Z',
        createdAt: '2026-12-01T01:00:00.000Z',
        updatedAt: '2026-12-25T02:00:00.000Z',
        parentId: null,
        tags: ['旧标签'],
        projectId: 'old-project',
        note: '旧任务备注',
        deletedAt: null,
        longTaskId: 'old-long-task',
      },
    ],
    longTasks: [
      {
        id: 'old-long-task',
        title: '旧生命周期项目',
        description: '原项目说明',
        priority: 'medium',
        lifecycle: 'active',
        startDate: '2026-12-01',
        createdAt: '2026-12-01T01:00:00.000Z',
        updatedAt: '2026-12-20T01:00:00.000Z',
        endedAt: null,
        events: [],
        tags: ['项目旧标签'],
        note: '项目旧备注',
        deletedAt: null,
      },
    ],
    longTaskRuleVersions: [
      {
        id: 'old-rule',
        taskId: 'old-long-task',
        versionNo: 1,
        effectiveFrom: '2026-12-01',
        rule: { kind: 'daily' },
        createdAt: '2026-12-01T01:00:00.000Z',
      },
    ],
    longTaskExceptions: [
      {
        id: 'old-exception',
        taskId: 'old-long-task',
        occurrenceDate: '2026-12-10',
        kind: 'skip',
        revision: 1,
        createdAt: '2026-12-10T01:00:00.000Z',
      },
    ],
    projects: [{ id: 'old-project', title: '旧项目实体', status: 'active' }],
    dailyPlans: [{ date: '2026-12-01', note: '旧计划备注', updatedAt: '2026-12-01T01:00:00.000Z' }],
    workLogs: [{ id: 'old-log', date: '2026-12-01', content: '旧日志正文' }],
    reports: [{ id: 'old-report', kind: 'daily', periodStart: '2026-12-01', text: '旧报告正文' }],
    tags: [{ id: 'old-tag', name: '旧标签', kind: 'task' }],
    settings: [
      {
        key: 'app-settings',
        value: {
          weekStart: 1,
          theme: 'dark',
          navOrder: ['/logs', '/reports'],
          reportTemplates: { daily: '旧模板' },
        },
      },
    ],
    meta: [{ key: 'old-meta', value: '旧元数据' }],
  };
}

let database: WorkbenchDatabase;
let databaseName: string;
let counter = 0;

async function seedV3(rows?: RawRows): Promise<void> {
  databaseName = `v3-local-migration-test-${Date.now()}-${counter++}`;
  database = createDatabase(databaseName);
  await database.open();
  if (rows)
    await migrateLegacyV2Snapshot(rows as never, database, new Date('2026-12-25T10:00:00.000Z'));
}

async function cleanup(): Promise<void> {
  if (database) {
    database.close();
    await deleteDatabase(database.name);
  }
  await deleteDatabase(LEGACY_V2_DB_NAME);
}

beforeEach(async () => {
  await cleanup();
});

afterEach(async () => {
  await cleanup();
});

describe('V3.0 首次启动自动识别并迁移本机 V2.x 数据库', () => {
  it('全新安装没有旧库时什么也不写，只返回 no-legacy', async () => {
    await deleteDatabase(LEGACY_V2_DB_NAME);
    await seedV3();
    await expect(migrateLocalV2IfNeeded(database)).resolves.toEqual({ status: 'no-legacy' });
    expect(await database.tasks.count()).toBe(0);
    expect(await database.legacyArchive.count()).toBe(0);
  });

  it('旧库全部记录只读读取，原样归档，受管字段迁移到 V3', async () => {
    const raw = legacyRows();
    await seedLegacy(raw);
    await seedV3();
    const outcome = await migrateLocalV2IfNeeded(database);
    expect(outcome.status).toBe('migrated');
    if (outcome.status !== 'migrated') return;
    expect(outcome.counts).toMatchObject({
      tasks: 1,
      longTasks: 1,
      longTaskRuleVersions: 1,
      longTaskExceptions: 1,
      projects: 1,
      dailyPlans: 1,
      workLogs: 1,
      reports: 1,
      tags: 1,
      settings: 1,
      meta: 1,
    });
    const [task] = await database.tasks.toArray();
    expect(task).toMatchObject({
      id: 'old-task-1',
      title: '旧任务：含旧标签、旧项目关联与旧备注',
      description: '描述保留',
      status: 'done',
      priority: 'high',
      planDate: '2026-12-25',
      dueDate: '2026-12-26',
      completedAt: '2026-12-25T02:00:00.000Z',
      createdAt: '2026-12-01T01:00:00.000Z',
      updatedAt: '2026-12-25T02:00:00.000Z',
      projectId: null,
      tags: [],
      note: '',
      archivedAt: null,
      deletedAt: null,
    });
    // 真实浏览器验收发现：旧任务缺少 archivedAt 时，V3 日程的默认活跃筛选会把它藏掉。
    // 迁移后的任务必须在默认日程视图中可见。
    expect((await listTasks({}, database)).map((item) => item.id)).toContain('old-task-1');
    // 旧 longTaskId 是历史字段，原对象留在归档中；受管字段仅移除界面已下线的备注/标签/旧项目关联。
    expect((task as unknown as Record<string, unknown>).longTaskId).toBe('old-long-task');
    const [project] = await database.longTasks.toArray();
    expect(project).toMatchObject({
      id: 'old-long-task',
      lifecycle: 'active',
      description: '原项目说明',
      startDate: '2026-12-01',
      endedAt: null,
      events: [],
      tags: [],
      note: '',
    });
    expect(await database.longTaskRuleVersions.get('old-rule')).toEqual(
      raw.longTaskRuleVersions[0],
    );
    expect(await database.longTaskExceptions.get('old-exception')).toEqual(
      raw.longTaskExceptions[0],
    );
    expect(await database.projects.get('old-project')).toEqual(raw.projects[0]);
    expect(await database.dailyPlans.get('2026-12-01')).toEqual(raw.dailyPlans[0]);
    expect(await database.workLogs.get('old-log')).toEqual(raw.workLogs[0]);
    expect(await database.reports.get('old-report')).toEqual(raw.reports[0]);
    expect(await database.tags.get('old-tag')).toEqual(raw.tags[0]);
    expect(await database.meta.get('old-meta')).toEqual(raw.meta[0]);
    expect(await database.settings.get('app-settings')).toMatchObject({
      key: 'app-settings',
      value: { weekStart: 1, theme: 'dark', navOrder: [] },
    });
    const archives = await database.legacyArchive.toArray();
    expect(archives).toHaveLength(1);
    expect(archives[0]).toMatchObject({
      kind: 'legacy-data',
      sourceId: LEGACY_V2_DB_NAME,
      payload: { source: LEGACY_V2_DB_NAME, data: raw },
    });
    expect(await database.notes.count()).toBe(0);
    // 旧库仍可读且内容完全未改。
    expect(await readLegacyV2Snapshot()).toEqual(raw);
    // 第二次启动不再迁移或覆盖。
    await expect(migrateLocalV2IfNeeded(database)).resolves.toEqual({ status: 'skipped' });
    expect(await database.legacyArchive.count()).toBe(1);
    expect(await database.tasks.count()).toBe(1);
  });

  it('V3 已有任务/笔记/归档时不自动迁移，不覆盖新数据', async () => {
    await seedLegacy(legacyRows());
    await seedV3();
    await database.notes.put({
      id: 'new-note',
      title: 'V3 新笔记',
      content: '不能被旧库覆盖',
      category: 'life',
      isPinned: false,
      sortOrder: 0,
      createdAt: '2026-12-25T00:00:00.000Z',
      updatedAt: '2026-12-25T00:00:00.000Z',
      deletedAt: null,
    });
    await expect(migrateLocalV2IfNeeded(database)).resolves.toEqual({ status: 'skipped' });
    expect(await database.notes.get('new-note')).toMatchObject({ content: '不能被旧库覆盖' });
    expect(await database.tasks.count()).toBe(0);
    expect(await database.legacyArchive.count()).toBe(0);
    expect(await readLegacyV2Snapshot()).toEqual(legacyRows());
  });

  it('事务中途校验失败会回滚：V3 保持空库，不留下半迁移数据', async () => {
    const raw = legacyRows();
    raw.tasks = [raw.tasks[0], raw.tasks[0]];
    await seedV3();
    await expect(
      migrateLegacyV2Snapshot(raw as never, database, new Date('2026-12-25T10:00:00.000Z')),
    ).rejects.toThrow('任务数量校验失败');
    expect(await database.tasks.count()).toBe(0);
    expect(await database.longTasks.count()).toBe(0);
    expect(await database.settings.count()).toBe(0);
    expect(await database.legacyArchive.count()).toBe(0);
  });
});
