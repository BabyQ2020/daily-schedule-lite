import type { LongTask, LongTaskLifecycleStatus } from '@/domain/long-task';
import type { ISODate } from '@/lib/period';
import { toISODate } from '@/lib/period';
import { isRealIsoDate } from '@/lib/iso-date';

export const LONG_TASK_LIFECYCLE_ORDER: readonly LongTaskLifecycleStatus[] = [
  'research',
  'active',
  'ended',
];

export function isLongTaskLifecycleStatus(value: unknown): value is LongTaskLifecycleStatus {
  return value === 'research' || value === 'active' || value === 'ended';
}

/** 旧记录没有 lifecycle 字段时，按最后一条历史生命周期事件映射三态。 */
function legacyLifecycleStatus(task: LongTask): LongTaskLifecycleStatus {
  let status: LongTaskLifecycleStatus = 'active';
  for (const event of task.events ?? []) {
    if (event.type === 'paused') status = 'research';
    else if (event.type === 'resumed' || event.type === 'reopened' || event.type === 'created') {
      status = 'active';
    } else if (event.type === 'ended') status = 'ended';
  }
  return status;
}

function legacyEndedDate(task: LongTask): ISODate | null {
  const events = task.events ?? [];
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === 'ended') return isRealIsoDate(event.date) ? event.date : null;
  }
  return null;
}

export interface ResolvedLongTaskLifecycle {
  status: LongTaskLifecycleStatus;
  endedAt: ISODate | null;
  createdOn: ISODate | null;
  /** 旧记录兼容视图：数据库尚未写入 lifecycle，本次显示不修改原记录。 */
  legacy: boolean;
}

/** 统一读取新三态与旧事件模型；旧记录只做内存映射，不批量写库。 */
export function resolveLongTaskLifecycle(task: LongTask): ResolvedLongTaskLifecycle {
  const legacy = !isLongTaskLifecycleStatus(task.lifecycle);
  const status = isLongTaskLifecycleStatus(task.lifecycle)
    ? task.lifecycle
    : legacyLifecycleStatus(task);
  const endedAt =
    status === 'ended'
      ? legacy
        ? legacyEndedDate(task)
        : isRealIsoDate(task.endedAt)
          ? task.endedAt
          : null
      : null;
  return { status, endedAt, createdOn: creationDateOf(task.createdAt), legacy };
}

/** 读取创建日期（本地日历日）；createdAt 本身保留完整时间戳。 */
export function creationDateOf(createdAt: string | null | undefined): ISODate | null {
  if (!createdAt) return null;
  if (isRealIsoDate(createdAt)) return createdAt;
  if (/^\d{4}-\d{2}-\d{2}$/.test(createdAt)) return null;
  const parsed = new Date(createdAt);
  if (Number.isNaN(parsed.getTime())) return null;
  return toISODate(parsed);
}

/**
 * 修改 createdAt 的日历日期，同时保留原有的本地时分秒，避免普通字段保存时
 * 被重置，也让排序/审计使用的完整时间戳仍然有效。
 */
export function withCreationDate(createdAt: string, date: ISODate): string {
  const previous = new Date(createdAt);
  const valid = !Number.isNaN(previous.getTime());
  const hours = valid ? previous.getHours() : 12;
  const minutes = valid ? previous.getMinutes() : 0;
  const seconds = valid ? previous.getSeconds() : 0;
  const milliseconds = valid ? previous.getMilliseconds() : 0;
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(year, month - 1, day, hours, minutes, seconds, milliseconds).toISOString();
}

export function lifecycleRank(status: LongTaskLifecycleStatus): number {
  return LONG_TASK_LIFECYCLE_ORDER.indexOf(status);
}
