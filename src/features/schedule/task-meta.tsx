import type { Task, TaskPriority, TaskStatus } from '@/domain/types';
import type { ISODate } from '@/lib/period';

/**
 * 普通任务的状态/优先级展示元数据。
 *
 * 每日日程与「待办任务 / 进行中 / 已完成任务」三个分类页共用同一份，
 * 保证同一个任务在不同页面上的措辞与颜色一致。这里只描述展示，不改变数据口径。
 */

/** 优先级只显示 L1/L2/L3，用颜色区分高低；历史数据里的 high 与 urgent 同档。 */
export const PRIORITY_META: Record<TaskPriority, { label: string; color: string; bg: string }> = {
  urgent: { label: 'L1', color: '#b42318', bg: '#fee4e2' },
  high: { label: 'L1', color: '#b42318', bg: '#fee4e2' },
  medium: { label: 'L2', color: '#b54708', bg: '#fef0c7' },
  low: { label: 'L3', color: '#1d4ed8', bg: '#e8efff' },
};

/** 状态：待办 / 进行中 / 已完成 / 已取消，各自一色。 */
export const STATUS_META: Record<TaskStatus, { label: string; color: string; bg: string }> = {
  todo: { label: '待办', color: '#475569', bg: '#f1f5f9' },
  doing: { label: '进行中', color: '#1d4ed8', bg: '#e8efff' },
  done: { label: '已完成', color: '#15803d', bg: '#e7f6ec' },
  cancelled: { label: '已取消', color: '#94a3b8', bg: '#f8fafc' },
};

export const PRIORITY_ORDER: readonly TaskPriority[] = ['urgent', 'medium', 'low'];
export const STATUS_ORDER: readonly TaskStatus[] = ['todo', 'doing', 'done', 'cancelled'];

export function Pill({ label, color, bg }: { label: string; color: string; bg: string }) {
  return (
    <span className="task-pill" style={{ color, background: bg }}>
      {label}
    </span>
  );
}

/** 任务提醒级别：已逾期（红） / 今天到期且未完成（黄）。 */
export type TaskAlert = 'overdue' | 'due-today' | null;

export function taskAlertOf(task: Task, today: ISODate): TaskAlert {
  if (task.dueDate === null) return null;
  if (task.status === 'done' || task.status === 'cancelled') return null;
  if (task.dueDate < today) return 'overdue';
  if (task.dueDate === today) return 'due-today';
  return null;
}
