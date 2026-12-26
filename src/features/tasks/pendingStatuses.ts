import type { Task, TaskStatus } from '@/domain/types';
import type { ISODate } from '@/lib/period';
import { completionDateOf } from '@/lib/completion-date';

/**
 * 状态分类页的「待应用状态修改」。
 *
 * 只保存在当前页面的 React 内存中：任务 id → 目标状态与完成日期。
 * 数据库里的 task 在该页面离开并确认应用、或点击单条「立即应用」前保持不变。
 */
export interface PendingStatusChange {
  readonly status: TaskStatus;
  /** 仅目标状态为 done 时有值；否则为 null。 */
  readonly completedAt: ISODate | null;
}

export type PendingStatuses = Readonly<Record<string, PendingStatusChange>>;

export const EMPTY_PENDING_STATUSES: PendingStatuses = {};

function hasPending(pending: PendingStatuses, taskId: string): boolean {
  return Object.prototype.hasOwnProperty.call(pending, taskId);
}

function targetDateOf(status: TaskStatus, completedAt: string | null | undefined): ISODate | null {
  return status === 'done' ? completionDateOf(completedAt) : null;
}

/**
 * 待应用目标是否仍不同于任务的持久化原值。
 * 状态相同但完成日期不同也是有效修改；历史时间戳与日期按本地日历等值比较。
 */
export function isEffectivePendingChange(
  originalStatus: TaskStatus,
  originalCompletedAt: string | null | undefined,
  change: PendingStatusChange | null | undefined,
): change is PendingStatusChange {
  if (!change) {
    return false;
  }
  if (change.status !== originalStatus) {
    return true;
  }
  if (change.status !== 'done') {
    return false;
  }
  return targetDateOf('done', change.completedAt) !== targetDateOf('done', originalCompletedAt);
}

/**
 * 记录一次状态/完成日期选择。
 * - 同一任务只保留最后一次选择，不产生多条记录；
 * - 最终与持久化原值相同（含完成日期）时，清除该任务的待应用标记；
 * - 选择与当前待应用目标相同则复用原对象，避免无意义的重渲染。
 */
export function stagePendingStatus(
  pending: PendingStatuses,
  taskId: string,
  originalStatus: TaskStatus,
  originalCompletedAt: string | null | undefined,
  nextStatus: TaskStatus,
  nextCompletedAt?: string | null,
): PendingStatuses {
  const next: PendingStatusChange = {
    status: nextStatus,
    completedAt: targetDateOf(nextStatus, nextCompletedAt),
  };
  if (!isEffectivePendingChange(originalStatus, originalCompletedAt, next)) {
    return clearPendingStatus(pending, taskId);
  }
  const existing = pending[taskId];
  if (existing && existing.status === next.status && existing.completedAt === next.completedAt) {
    return pending;
  }
  return { ...pending, [taskId]: next };
}

/** 撤销单条待应用修改：只移除指定任务，不影响其它任务。 */
export function clearPendingStatus(pending: PendingStatuses, taskId: string): PendingStatuses {
  if (!hasPending(pending, taskId)) {
    return pending;
  }
  const next = { ...pending };
  delete next[taskId];
  return next;
}

/** 按用户选择的先后顺序生成批量提交参数；同一任务只会出现一次。 */
export function pendingStatusChanges(
  pending: PendingStatuses,
): readonly { id: string; status: TaskStatus; completedAt: ISODate | null }[] {
  return Object.entries(pending).map(([id, change]) => ({
    id,
    status: change.status,
    completedAt: change.status === 'done' ? change.completedAt : null,
  }));
}

export function pendingStatusCount(pending: PendingStatuses): number {
  return Object.keys(pending).length;
}

/** 仅供页面派生展示：只有仍然有效的队列项才参与倒计时/离开确认。 */
export function effectivePendingForTask(
  task: Pick<Task, 'status' | 'completedAt'>,
  change: PendingStatusChange | null | undefined,
): PendingStatusChange | null {
  return isEffectivePendingChange(task.status, task.completedAt, change) ? change : null;
}
