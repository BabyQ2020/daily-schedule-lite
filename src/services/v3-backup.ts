import { db, type WorkbenchDatabase } from '@/db/db';
import type { LegacyArchiveRecord, Note } from '@/domain/notes';
import {
  NOTE_CATEGORIES,
  NOTE_CATEGORY_SETTINGS_KEY,
  isNoteCategory,
  parseNoteCategoryRecords,
} from '@/domain/notes';
import { checksumOf } from '@/lib/checksum';
import { createId } from '@/lib/id';
import type { BackupInspection, BackupDataV2 } from '@/services/backup';
import { inspectBackupText } from '@/services/backup';
import { META_KEYS, normalizeSettings, setMeta } from '@/services/settings';

export const V3_BACKUP_FORMAT = 'work-lite/backup';
export const V3_BACKUP_FORMAT_VERSION = 1;
export const V3_SCHEMA_VERSION = 3;
export const APP_VERSION = '3.0.0';

export const V3_BACKUP_TABLES = [
  'tasks',
  'longTasks',
  'notes',
  'settings',
  'meta',
  'legacyArchive',
  'longTaskRuleVersions',
  'longTaskExceptions',
  'projects',
  'dailyPlans',
  'workLogs',
  'reports',
  'tags',
] as const;

export type V3BackupTable = (typeof V3_BACKUP_TABLES)[number];
export type V3BackupData = Record<V3BackupTable, unknown[]>;

export interface V3BackupEnvelope {
  format: typeof V3_BACKUP_FORMAT;
  formatVersion: typeof V3_BACKUP_FORMAT_VERSION;
  schemaVersion: typeof V3_SCHEMA_VERSION;
  appVersion: string;
  exportedAt: string;
  counts: Record<V3BackupTable, number>;
  checksum: string;
  data: V3BackupData;
}

export class V3BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'V3BackupError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNote(value: unknown): value is Note {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    typeof value.content === 'string' &&
    typeof value.category === 'string' &&
    isNoteCategory(value.category) &&
    typeof value.isPinned === 'boolean' &&
    typeof value.sortOrder === 'number' &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string' &&
    (typeof value.deletedAt === 'string' || value.deletedAt === null)
  );
}

/**
 * 自定义分类随 settings 表进入原有 V3 信封，因此表数、schemaVersion 与 checksum
 * 规则都不需要变动；旧版 V3 备份没有该设置行，会按“仅内置分类”继续导入。
 */
function assertNoteCategoryReferences(data: V3BackupData): void {
  const setting = data.settings.find(
    (row): row is { key: string; value: unknown } =>
      isRecord(row) && row.key === NOTE_CATEGORY_SETTINGS_KEY,
  );
  const customCategories = setting === undefined ? [] : parseNoteCategoryRecords(setting.value);
  if (customCategories === null) {
    throw new V3BackupError('备份文件中的自定义分类数据结构不正确。');
  }
  const allowed = new Set<string>([
    ...NOTE_CATEGORIES,
    ...customCategories.map((category) => category.id),
  ]);
  if (!data.notes.every((row) => isNote(row) && allowed.has(row.category))) {
    throw new V3BackupError('备份文件中的笔记数据结构不正确。');
  }
}

export function v3BackupFileName(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `work-lite-v3-backup-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.json`;
}

/** 导出读取在同一个只读事务内完成，避免任务与笔记快照不同步。 */
export async function exportV3Backup(
  database: WorkbenchDatabase = db,
  now: Date = new Date(),
): Promise<{ envelope: V3BackupEnvelope; text: string; fileName: string }> {
  const exportedAt = now.toISOString();
  const data = await database.transaction('r', database.tables, async () => {
    const entries = await Promise.all(
      V3_BACKUP_TABLES.map(async (name) => {
        const rows = (await database.table(name).toArray()) as unknown[];
        const withBackupTime =
          name === 'meta'
            ? [
                ...rows.filter((row) => !(isRecord(row) && row.key === META_KEYS.lastBackupAt)),
                { key: META_KEYS.lastBackupAt, value: exportedAt },
              ]
            : rows;
        return [name, withBackupTime] as const;
      }),
    );
    return Object.fromEntries(entries) as V3BackupData;
  });
  const counts = Object.fromEntries(
    V3_BACKUP_TABLES.map((name) => [name, data[name].length]),
  ) as Record<V3BackupTable, number>;
  const envelope: V3BackupEnvelope = {
    format: V3_BACKUP_FORMAT,
    formatVersion: V3_BACKUP_FORMAT_VERSION,
    schemaVersion: V3_SCHEMA_VERSION,
    appVersion: APP_VERSION,
    exportedAt,
    counts,
    checksum: checksumOf(data),
    data,
  };
  return {
    envelope,
    text: `${JSON.stringify(envelope, null, 2)}\n`,
    fileName: v3BackupFileName(now),
  };
}

export function inspectV3Backup(text: string): V3BackupEnvelope {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new V3BackupError('无法解析备份文件：不是有效的 JSON。');
  }
  if (!isRecord(raw)) throw new V3BackupError('备份文件格式不正确。');
  if (raw.format !== V3_BACKUP_FORMAT) {
    throw new V3BackupError('这不是 Work Lite V3.0 的备份文件（format 标识不匹配）。');
  }
  if (raw.formatVersion !== V3_BACKUP_FORMAT_VERSION || raw.schemaVersion !== V3_SCHEMA_VERSION) {
    throw new V3BackupError('备份文件版本与当前 V3.0 不兼容。');
  }
  if (!isRecord(raw.data) || !isRecord(raw.counts) || typeof raw.checksum !== 'string') {
    throw new V3BackupError('备份文件缺少数据、数量或校验信息。');
  }
  const data = raw.data as Record<string, unknown>;
  for (const name of V3_BACKUP_TABLES) {
    if (!Array.isArray(data[name])) throw new V3BackupError(`备份文件缺少 ${name} 数据表。`);
    if (raw.counts[name] !== (data[name] as unknown[]).length) {
      throw new V3BackupError(`备份文件的 ${name} 数量与声明不一致。`);
    }
  }
  const typed = data as V3BackupData;
  if (checksumOf(typed) !== raw.checksum) {
    throw new V3BackupError('备份文件校验失败，数据可能被修改或损坏。');
  }
  assertNoteCategoryReferences(typed);
  for (const name of ['tasks', 'longTasks', 'legacyArchive'] as const) {
    if (!typed[name].every((row) => isRecord(row) && typeof row.id === 'string')) {
      throw new V3BackupError(`备份文件中的 ${name} 记录缺少有效 id。`);
    }
  }
  return raw as unknown as V3BackupEnvelope;
}

/** 先完整校验，再在一个事务里替换全部 V3 数据；任一步失败都会回滚。 */
export async function applyV3Backup(
  envelope: V3BackupEnvelope,
  database: WorkbenchDatabase = db,
): Promise<Record<V3BackupTable, number>> {
  // 页面会先用 inspectV3Backup 校验；这里再次校验内容完整性，避免调用方直接提交
  // 被修改的数据。数量声明在事务末尾与实际写入条数一并核对，不一致会整体回滚。
  if (envelope.checksum !== checksumOf(envelope.data)) {
    throw new V3BackupError('备份文件校验失败，数据可能被修改或损坏。');
  }
  assertNoteCategoryReferences(envelope.data);
  await database.transaction('rw', database.tables, async () => {
    for (const name of V3_BACKUP_TABLES) await database.table(name).clear();
    for (const name of V3_BACKUP_TABLES) {
      const rows = envelope.data[name].filter(
        (row) => !(name === 'meta' && isRecord(row) && row.key === META_KEYS.lastImportedAt),
      );
      if (rows.length) await database.table(name).bulkPut(rows);
    }
    await setMeta(META_KEYS.lastImportedAt, new Date().toISOString(), database);
    for (const name of V3_BACKUP_TABLES) {
      if (name === 'meta') continue;
      const actual = await database.table(name).count();
      if (actual !== envelope.data[name].length || actual !== envelope.counts[name]) {
        throw new V3BackupError(`${name} 数量校验失败。`);
      }
    }
  });
  return envelope.counts;
}

export interface V2MigrationSummary {
  schemaVersion: number;
  exportedAt: string;
  tasks: number;
  doing: number;
  done: number;
  projects: number;
  recycledTasks: number;
  recycledProjects: number;
  linkedTasks: number;
  withCompletedAt: number;
  rules: number;
  exceptions: number;
  archivedNotes: number;
  tags: number;
  logs: number;
  reports: number;
  reportTemplates: number;
}

export interface V2MigrationInspection {
  legacy: BackupInspection;
  rawData: BackupDataV2;
  summary: V2MigrationSummary;
}

/** 只读检查 V2 官方备份。不会打开或修改旧版数据库。 */
export function inspectV2Migration(text: string): V2MigrationInspection {
  const legacy = inspectBackupText(text);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new V3BackupError('无法解析 V2.x 备份。');
  }
  if (!isRecord(raw) || !isRecord(raw.data)) throw new V3BackupError('V2.x 备份结构不正确。');
  const rawData = raw.data as unknown as BackupDataV2;
  const data = legacy.data;
  const settingRecord = data.settings.find((row) => row.key === 'app-settings');
  const value = isRecord(settingRecord?.value) ? settingRecord.value : {};
  const templates = isRecord(value.reportTemplates) ? value.reportTemplates : {};
  const summary: V2MigrationSummary = {
    schemaVersion: legacy.envelope.schemaVersion,
    exportedAt: legacy.exportedAt,
    tasks: data.tasks.length,
    doing: data.tasks.filter((task) => task.status === 'doing').length,
    done: data.tasks.filter((task) => task.status === 'done').length,
    projects: data.longTasks.length,
    recycledTasks: data.tasks.filter((task) => task.deletedAt !== null).length,
    recycledProjects: data.longTasks.filter((task) => task.deletedAt !== null).length,
    linkedTasks: data.tasks.filter((task) => Boolean(task.longTaskId)).length,
    withCompletedAt: data.tasks.filter((task) => Boolean(task.completedAt)).length,
    rules: data.longTaskRuleVersions.length,
    exceptions: data.longTaskExceptions.length,
    archivedNotes:
      data.tasks.filter((task) => task.note.trim().length > 0).length +
      data.longTasks.filter((task) => task.note.trim().length > 0).length +
      data.dailyPlans.filter((plan) => plan.note.trim().length > 0).length,
    tags: data.tags.length,
    logs: data.workLogs.length,
    reports: data.reports.length,
    reportTemplates: Object.values(templates).filter(
      (item): item is string => typeof item === 'string' && item.trim().length > 0,
    ).length,
  };
  return { legacy, rawData, summary };
}

export interface V2MigrationResult {
  counts: V2MigrationSummary & { notes: number; archives: number };
  completedAt: string;
}

/**
 * 迁移原则：保留原有 id、任务状态、日期、项目生命周期与规则历史；
 * 旧字段原样封存在 legacyArchive。迁移在一个事务中替换现有 V3 数据。
 */
export async function migrateV2Backup(
  inspection: V2MigrationInspection,
  database: WorkbenchDatabase = db,
): Promise<V2MigrationResult> {
  const { legacy, rawData, summary } = inspection;
  const mappedTasks = legacy.data.tasks.map((task) => ({
    ...task,
    projectId: null,
    tags: [],
    note: '',
  }));
  const mappedLongTasks = legacy.data.longTasks.map((task) => ({
    ...task,
    tags: [],
    note: '',
  }));
  const settingsValue = normalizeSettings({
    ...(legacy.data.settings.find((row) => row.key === 'app-settings')?.value as object),
    navOrder: [],
  });
  const completedAt = new Date().toISOString();
  const envelope = legacy.envelope;
  const archive: LegacyArchiveRecord[] = [
    {
      id: `v2-backup:${envelope.checksum}`,
      kind: 'v2-backup',
      sourceId: envelope.checksum,
      label: `V2.x schema ${envelope.schemaVersion} · ${envelope.exportedAt}`,
      payload: {
        format: envelope.format,
        formatVersion: envelope.formatVersion,
        schemaVersion: envelope.schemaVersion,
        appVersion: envelope.appVersion,
        exportedAt: envelope.exportedAt,
        counts: envelope.counts,
        checksum: envelope.checksum,
        data: rawData,
      },
      archivedAt: completedAt,
    },
  ];
  await database.transaction('rw', database.tables, async () => {
    for (const name of V3_BACKUP_TABLES) await database.table(name).clear();
    await database.tasks.bulkPut(mappedTasks);
    await database.longTasks.bulkPut(mappedLongTasks);
    await database.longTaskRuleVersions.bulkPut(legacy.data.longTaskRuleVersions);
    await database.longTaskExceptions.bulkPut(legacy.data.longTaskExceptions);
    // 旧工作日志、报告、旧项目、计划、标签只存历史表，不再提供 UI；原样保留。
    await database.projects.bulkPut(legacy.data.projects);
    await database.dailyPlans.bulkPut(legacy.data.dailyPlans);
    await database.workLogs.bulkPut(legacy.data.workLogs);
    await database.reports.bulkPut(legacy.data.reports);
    await database.tags.bulkPut(legacy.data.tags);
    await database.settings.put({ key: 'app-settings', value: settingsValue });
    await database.meta.bulkPut(legacy.data.meta);
    await database.legacyArchive.put(archive[0]!);
    await setMeta(META_KEYS.lastImportedAt, completedAt, database);
    // 写入完成后按关键记录校验，不一致会抛出并回滚整个事务。
    if ((await database.tasks.count()) !== mappedTasks.length)
      throw new V3BackupError('任务数量校验失败。');
    if ((await database.longTasks.count()) !== mappedLongTasks.length)
      throw new V3BackupError('项目数量校验失败。');
    if ((await database.longTaskRuleVersions.count()) !== legacy.data.longTaskRuleVersions.length) {
      throw new V3BackupError('重复规则数量校验失败。');
    }
    if ((await database.legacyArchive.count()) !== 1) throw new V3BackupError('归档数量校验失败。');
  });
  return {
    counts: { ...summary, notes: 0, archives: 1, projects: mappedLongTasks.length },
    completedAt,
  };
}

export async function inspectCurrentV3(database: WorkbenchDatabase = db): Promise<{
  tasks: number;
  projects: number;
  notes: number;
  archive: number;
}> {
  const [tasks, projects, notes, archive] = await Promise.all([
    database.tasks.count(),
    database.longTasks.count(),
    database.notes.count(),
    database.legacyArchive.count(),
  ]);
  return { tasks, projects, notes, archive };
}

export { createId };
