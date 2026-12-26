import type { LongTask, LongTaskLifecycleStatus } from '@/domain/long-task';
import {
  isLongTaskLifecycleStatus,
  resolveLongTaskLifecycle,
  withCreationDate,
} from '@/domain/long-task-lifecycle';
import type { TaskPriority } from '@/domain/types';
import { db, type WorkbenchDatabase } from '@/db/db';
import { createId } from '@/lib/id';
import { isRealIsoDate } from '@/lib/iso-date';
import { nowISOString, todayISO } from '@/lib/clock';
import type { ISODate } from '@/lib/period';

export interface LifecycleServiceDeps {
  database?: WorkbenchDatabase;
  now?: string;
  today?: ISODate;
}

export interface NewLifecycleLongTask {
  title: string;
  description?: string;
  note?: string;
  priority?: TaskPriority;
  lifecycle?: LongTaskLifecycleStatus;
  createdDate?: ISODate;
  endedAt?: ISODate | null;
}

export interface LifecycleLongTaskPatch {
  title?: string;
  description?: string;
  note?: string;
  priority?: TaskPriority;
  lifecycle?: LongTaskLifecycleStatus;
  createdDate?: ISODate;
  endedAt?: ISODate | null;
}

// high 是旧版本已写入过的合法优先级（与 urgent 同档显示），必须允许旧记录继续保存。
const PRIORITIES: readonly TaskPriority[] = ['urgent', 'high', 'medium', 'low'];

function nextUpdatedAt(previous: string, now: string): string {
  const oldTime = Date.parse(previous);
  const newTime = Date.parse(now);
  const candidate = Number.isNaN(newTime) ? Date.now() : newTime;
  const next = Number.isNaN(oldTime) ? candidate : Math.max(candidate, oldTime + 1);
  return new Date(next).toISOString();
}

function assertDate(value: string, message: string): asserts value is ISODate {
  if (!isRealIsoDate(value)) throw new Error(message);
}

function cleanTitle(value: string): string {
  const title = value.trim();
  if (!title) throw new Error('请输入项目名称。');
  return title;
}

/**
 * 新生命周期模型的全部未删除长期任务（含历史归档记录，不批量迁移）。
 * 旧记录在读取/展示时映射三态，并保留原有重复规则字段与表数据。
 */
export async function listLifecycleLongTasks(
  database: WorkbenchDatabase = db,
): Promise<LongTask[]> {
  const tasks = await database.longTasks.toArray();
  return tasks.filter((task) => task.deletedAt === null);
}

/** 新建长期任务：默认预研，不创建任何重复规则版本或例外。 */
export async function createLifecycleLongTask(
  input: NewLifecycleLongTask,
  deps: LifecycleServiceDeps = {},
): Promise<LongTask> {
  const database = deps.database ?? db;
  const now = deps.now ?? nowISOString();
  const today = deps.today ?? todayISO();
  const createdDate = input.createdDate ?? today;
  assertDate(createdDate, '请选择有效的创建日期。');
  const lifecycle = input.lifecycle ?? 'research';
  if (!isLongTaskLifecycleStatus(lifecycle)) throw new Error('请选择有效的项目状态。');
  if (input.priority !== undefined && !PRIORITIES.includes(input.priority)) {
    throw new Error('请选择有效的优先级。');
  }
  let endedAt: ISODate | null = null;
  if (lifecycle === 'ended') {
    endedAt = input.endedAt ?? today;
    assertDate(endedAt, '请选择有效的结束日期。');
  }
  const createdAt = withCreationDate(now, createdDate);
  const id = createId('long');
  const task: LongTask = {
    id,
    title: cleanTitle(input.title),
    description: input.description ?? '',
    note: input.note ?? '',
    priority: input.priority ?? 'medium',
    // 以下旧字段只用于保持旧备份/恢复结构与现有引用完整，新界面不再读取重复规则。
    startDate: createdDate,
    endDate: null,
    endCondition: { type: 'never' },
    tags: [],
    events: [
      {
        id: createId('event'),
        type: 'created',
        date: createdDate,
        note: null,
        createdAt: now,
      },
    ],
    deletedAt: null,
    archivedAt: null,
    createdAt,
    updatedAt: now,
    lifecycle,
    endedAt,
  };
  await database.transaction('rw', database.longTasks, async () => {
    await database.longTasks.add(task);
  });
  return task;
}

/**
 * 乐观并发更新：支持快速行内保存与完整编辑共用同一服务。
 * 状态切到结束默认当天；非结束状态自动清空 endedAt；修改其他字段不动两个日期。
 */
export async function updateLifecycleLongTask(
  id: string,
  patch: LifecycleLongTaskPatch,
  expectedUpdatedAt: string,
  deps: LifecycleServiceDeps = {},
): Promise<LongTask> {
  const database = deps.database ?? db;
  const now = deps.now ?? nowISOString();
  const today = deps.today ?? todayISO();
  return database.transaction('rw', database.longTasks, async () => {
    const current = await database.longTasks.get(id);
    if (!current) throw new Error('长期任务不存在，可能已被删除。');
    if (current.deletedAt !== null) throw new Error('该长期任务已在回收站中。');
    if (current.updatedAt !== expectedUpdatedAt) {
      throw new Error('该长期任务已被其他操作修改，请刷新后重试。');
    }
    const resolved = resolveLongTaskLifecycle(current);
    const lifecycle = patch.lifecycle ?? resolved.status;
    if (!isLongTaskLifecycleStatus(lifecycle)) throw new Error('请选择有效的项目状态。');
    if (patch.priority !== undefined && !PRIORITIES.includes(patch.priority)) {
      throw new Error('请选择有效的优先级。');
    }
    if (patch.createdDate !== undefined) {
      assertDate(patch.createdDate, '请选择有效的创建日期。');
    }
    if (patch.endedAt !== undefined && patch.endedAt !== null) {
      assertDate(patch.endedAt, '请选择有效的结束日期。');
    }

    let endedAt: ISODate | null;
    if (lifecycle !== 'ended') {
      endedAt = null;
    } else if (patch.endedAt) {
      endedAt = patch.endedAt;
    } else if (resolved.status === 'ended' && resolved.endedAt) {
      endedAt = resolved.endedAt;
    } else {
      endedAt = today;
    }

    const next: LongTask = {
      ...current,
      title: patch.title === undefined ? current.title : cleanTitle(patch.title),
      description: patch.description ?? current.description,
      note: patch.note ?? current.note,
      priority: patch.priority ?? current.priority,
      lifecycle,
      endedAt,
      updatedAt: nextUpdatedAt(current.updatedAt, now),
    };
    if (patch.createdDate !== undefined) {
      next.createdAt = withCreationDate(current.createdAt, patch.createdDate);
      // 新模型记录保留一致的历史字段；旧重复任务的历史起点/事件不因改创建日期而重写。
      if (isLongTaskLifecycleStatus(current.lifecycle)) {
        next.startDate = patch.createdDate;
        next.events = current.events.map((event) =>
          event.type === 'created' ? { ...event, date: patch.createdDate as ISODate } : event,
        );
      }
    }
    await database.longTasks.put(next);
    return next;
  });
}
