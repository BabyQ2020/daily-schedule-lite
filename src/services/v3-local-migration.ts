import { db, type WorkbenchDatabase } from '@/db/db';
import type { LegacyArchiveRecord } from '@/domain/notes';
import { normalizeSettings } from '@/services/settings';

/** V2.x 使用的数据库名。V3 只读取它，不升级、不清空、不写回。 */
export const LEGACY_V2_DB_NAME = 'daily-schedule-lite';

export const LEGACY_V2_TABLES = [
  'tasks',
  'longTasks',
  'longTaskRuleVersions',
  'longTaskExceptions',
  'projects',
  'dailyPlans',
  'workLogs',
  'reports',
  'tags',
  'settings',
  'meta',
] as const;

type LegacyTableName = (typeof LEGACY_V2_TABLES)[number];
type LegacySnapshot = Record<LegacyTableName, unknown[]>;

export type LocalV2MigrationOutcome =
  | { status: 'no-legacy' }
  | { status: 'skipped' }
  | { status: 'migrated'; completedAt: string; counts: Record<LegacyTableName, number> };

async function listDatabaseNames(factory: IDBFactory): Promise<string[]> {
  if (typeof factory.databases !== 'function') return [];
  const databases = await factory.databases();
  return databases.map((item) => item.name ?? '');
}

/**
 * 在一个只读原生事务中读取全部旧表。直接打开旧库（而不是 Dexie 模型）是为了
 * 不触发升级、不写入默认值，并以原始形状归档未知字段与历史记录。
 */
export function readLegacyV2Snapshot(factory: IDBFactory = indexedDB): Promise<LegacySnapshot> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(LEGACY_V2_DB_NAME);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      // 到这里说明库在预检后被删除，绝不是正常迁移；中止，避免创建一个空旧库。
      request.transaction?.abort();
      reject(new Error('未找到 V2.x 本机数据库。'));
    };
    request.onerror = () => reject(request.error ?? new Error('无法读取 V2.x 本机数据库。'));
    request.onsuccess = () => {
      const connection = request.result;
      const names = LEGACY_V2_TABLES.filter((name) => connection.objectStoreNames.contains(name));
      if (!names.includes('tasks') || !names.includes('longTasks')) {
        connection.close();
        reject(new Error('旧数据库结构不完整，无法自动迁移。'));
        return;
      }
      let transaction: IDBTransaction;
      try {
        transaction = connection.transaction(names, 'readonly');
      } catch (error) {
        connection.close();
        reject(error);
        return;
      }
      const snapshot = Object.fromEntries(
        LEGACY_V2_TABLES.map((name) => [name, []]),
      ) as unknown as LegacySnapshot;
      for (const name of names) {
        const read = transaction.objectStore(name).getAll();
        read.onsuccess = () => {
          snapshot[name] = read.result as unknown[];
        };
      }
      transaction.oncomplete = () => {
        connection.close();
        resolve(snapshot);
      };
      transaction.onerror = () => {
        connection.close();
        reject(transaction.error ?? new Error('读取 V2.x 本机数据库失败。'));
      };
      transaction.onabort = () => {
        connection.close();
        reject(transaction.error ?? new Error('读取 V2.x 本机数据库已中止。'));
      };
    };
  });
}

async function hasV3Content(database: WorkbenchDatabase): Promise<boolean> {
  const counts = await Promise.all([
    database.tasks.count(),
    database.longTasks.count(),
    database.notes.count(),
    database.legacyArchive.count(),
  ]);
  return counts.some((count) => count > 0);
}

/**
 * 把一份本机 V2 快照写入空 V3 库。所有写入在同一个事务内：失败会自动回滚。
 * 旧任务/项目 ID、状态、日期、关联与规则历史保留；旧备注/标签/关联旧项目等
 * 从界面模型移除的字段保存在原表及 legacyArchive 中。
 */
export async function migrateLegacyV2Snapshot(
  snapshot: LegacySnapshot,
  database: WorkbenchDatabase = db,
  now: Date = new Date(),
): Promise<Record<LegacyTableName, number>> {
  if (await hasV3Content(database)) throw new Error('V3 已有数据，已取消自动迁移。');
  const completedAt = now.toISOString();
  const settingsRecord = snapshot.settings.find(
    (row) =>
      typeof row === 'object' && row !== null && (row as { key?: unknown }).key === 'app-settings',
  ) as { value?: unknown } | undefined;
  const settingsValue = normalizeSettings({
    ...((settingsRecord?.value as object | undefined) ?? {}),
    navOrder: [],
  });
  const mappedTasks = snapshot.tasks.map((raw) => ({
    ...(raw as Record<string, unknown>),
    // 极早期或手写的历史任务可能缺少这两个字段；V3 的活跃列表用 === null 判定，
    // 不能让 undefined 把迁移进来的任务藏掉。已有时间戳（包括归档时间）原样保留。
    archivedAt:
      typeof (raw as { archivedAt?: unknown }).archivedAt === 'string'
        ? (raw as { archivedAt: string }).archivedAt
        : null,
    deletedAt:
      typeof (raw as { deletedAt?: unknown }).deletedAt === 'string'
        ? (raw as { deletedAt: string }).deletedAt
        : null,
    projectId: null,
    tags: [],
    note: '',
  }));
  const mappedProjects = snapshot.longTasks.map((raw) => ({
    ...(raw as Record<string, unknown>),
    tags: [],
    note: '',
  }));
  const archive: LegacyArchiveRecord = {
    id: `v2-local:${completedAt}`,
    kind: 'legacy-data',
    sourceId: LEGACY_V2_DB_NAME,
    label: `本机 V2.x 旧数据 · 自动迁移于 ${completedAt}`,
    payload: { source: LEGACY_V2_DB_NAME, capturedAt: completedAt, data: snapshot },
    archivedAt: completedAt,
  };
  const counts = Object.fromEntries(
    LEGACY_V2_TABLES.map((name) => [name, snapshot[name].length]),
  ) as Record<LegacyTableName, number>;
  await database.transaction('rw', database.tables, async () => {
    if (await hasV3Content(database)) throw new Error('V3 已有数据，已取消自动迁移。');
    for (const table of database.tables) await table.clear();
    await database.tasks.bulkPut(mappedTasks as never[]);
    await database.longTasks.bulkPut(mappedProjects as never[]);
    await database.projects.bulkPut(snapshot.projects as never[]);
    await database.dailyPlans.bulkPut(snapshot.dailyPlans as never[]);
    await database.workLogs.bulkPut(snapshot.workLogs as never[]);
    await database.reports.bulkPut(snapshot.reports as never[]);
    await database.tags.bulkPut(snapshot.tags as never[]);
    await database.longTaskRuleVersions.bulkPut(snapshot.longTaskRuleVersions as never[]);
    await database.longTaskExceptions.bulkPut(snapshot.longTaskExceptions as never[]);
    await database.settings.put({ key: 'app-settings', value: settingsValue });
    await database.meta.bulkPut(snapshot.meta as never[]);
    await database.legacyArchive.put(archive);
    if ((await database.tasks.count()) !== mappedTasks.length)
      throw new Error('任务数量校验失败。');
    if ((await database.longTasks.count()) !== mappedProjects.length)
      throw new Error('项目数量校验失败。');
    if ((await database.legacyArchive.count()) !== 1) throw new Error('历史归档数量校验失败。');
  });
  return counts;
}

let inflight: Promise<LocalV2MigrationOutcome> | null = null;

async function runLocalMigration(
  database: WorkbenchDatabase,
  factory: IDBFactory,
): Promise<LocalV2MigrationOutcome> {
  if (await hasV3Content(database)) return { status: 'skipped' };
  if (!(await listDatabaseNames(factory)).includes(LEGACY_V2_DB_NAME))
    return { status: 'no-legacy' };
  const snapshot = await readLegacyV2Snapshot(factory);
  const counts = await migrateLegacyV2Snapshot(snapshot, database);
  return { status: 'migrated', completedAt: new Date().toISOString(), counts };
}

/**
 * 应用启动时调用：仅当 V3 空且浏览器中真实存在旧库时自动迁移一次。
 * 模块级 in-flight 防止 React 严格模式重复执行同一迁移。
 */
export function migrateLocalV2IfNeeded(
  database: WorkbenchDatabase = db,
  factory: IDBFactory = indexedDB,
): Promise<LocalV2MigrationOutcome> {
  if (!inflight) {
    inflight = runLocalMigration(database, factory).finally(() => {
      inflight = null;
    });
  }
  return inflight;
}
