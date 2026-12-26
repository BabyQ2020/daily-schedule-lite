import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { CalendarOutlined } from '@ant-design/icons';
import { App, Button, Dropdown, Modal } from 'antd';
import { useLiveQuery } from 'dexie-react-hooks';
import { useBlocker, useNavigate } from 'react-router-dom';

import { PageContainer } from '@/components/PageContainer';
import { QuickScrollButtons } from '@/components/QuickScrollButtons';
import { EmptyState } from '@/components/states/EmptyState';
import { LoadingState } from '@/components/states/LoadingState';
import { InlineEditableText } from '@/features/schedule/InlineEditableText';
import { indexLongTaskOptions, resolveTaskProject } from '@/features/long-tasks/task-project';
import type { TaskProjectDisplay } from '@/features/long-tasks/task-project';
import {
  PRIORITY_META,
  PRIORITY_ORDER,
  Pill,
  STATUS_META,
  STATUS_ORDER,
  taskAlertOf,
} from '@/features/schedule/task-meta';
import { TaskFormDrawer } from '@/features/tasks/TaskFormDrawer';
import { TaskActionsMenu } from '@/features/tasks/TaskActionsMenu';
import { CompletionDateModal } from '@/features/tasks/CompletionDateModal';
import {
  EMPTY_PENDING_STATUSES,
  clearPendingStatus,
  effectivePendingForTask,
  pendingStatusChanges,
  pendingStatusCount,
  stagePendingStatus,
  type PendingStatusChange,
  type PendingStatuses,
} from '@/features/tasks/pendingStatuses';
import type { Task, TaskPriority, TaskStatus } from '@/domain/types';
import { completionDateOf } from '@/lib/completion-date';
import { parseISODate, toISODate, type ISODate } from '@/lib/period';
import {
  applyTaskStatusChanges,
  getTask,
  listTasksByStatus,
  updateTask,
} from '@/services/tasks/service';
import { listLongTaskOptions } from '@/services/lookups';

/**
 * 三个状态分类视图直接复用现有 Task.status 的取值：
 * - 待办任务 = `todo`
 * - 进行中 = `doing`（既有的「进行中」状态）
 * - 已完成任务 = `done`
 *
 * `cancelled`（已取消）保留原有语义，不进入这三个页面。
 */
export type DailyStatusView = Extract<TaskStatus, 'todo' | 'doing' | 'done'>;

interface StatusViewMeta {
  readonly title: string;
  readonly description: string;
  readonly emptyTitle: string;
  readonly emptyDescription: string;
}

const VIEW_META: Record<DailyStatusView, StatusViewMeta> = {
  todo: {
    title: '待办任务',
    description:
      '这里汇总所有状态为「待办」的每日任务，按计划日期分组。到达计划日期后会自动转为进行中；未到期的待办修改状态会先暂存，可点「立即应用」只提交本任务，或离开本页时统一确认应用。',
    emptyTitle: '暂无待办任务',
    emptyDescription:
      '在每日日程里添加任务，或点击右上角「新建任务」。新任务默认进入待办，计划日期到达后会自动转为进行中；未安排日期的任务会一直显示在这里。',
  },
  doing: {
    title: '进行中',
    description:
      '这里汇总所有正在进行的每日任务，按计划日期分组。修改状态会先暂存，可点「立即应用」只提交本任务，或离开本页时统一确认应用。',
    emptyTitle: '暂无进行中的任务',
    emptyDescription: '在每日日程或「待办任务」中把任务状态改为「进行中」，它就会自动出现在这里。',
  },
  done: {
    title: '已完成任务',
    description:
      '这里汇总所有已完成的每日任务，按计划日期分组。完成日期记录实际完成的那一天；修改状态会先暂存，可点「立即应用」只提交本任务，或离开本页时统一确认应用。',
    emptyTitle: '暂无已完成任务',
    emptyDescription: '把任务的状态改为「已完成」后，它会自动出现在这里。',
  },
};

const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

function weekdayOf(date: ISODate): string {
  return WEEKDAY_NAMES[parseISODate(date).getDay()] ?? '';
}

type StatusDayKind = 'today' | 'tomorrow' | 'yesterday' | 'weekday' | 'unplanned';

export interface StatusTaskGroup {
  readonly key: string;
  readonly date: ISODate | null;
  readonly label: string;
  readonly kind: StatusDayKind;
  readonly tasks: Task[];
}

function dayKindOf(date: ISODate, today: ISODate): Exclude<StatusDayKind, 'unplanned'> {
  const target = parseISODate(date);
  const base = parseISODate(today);
  const targetUtc = Date.UTC(target.getFullYear(), target.getMonth(), target.getDate());
  const baseUtc = Date.UTC(base.getFullYear(), base.getMonth(), base.getDate());
  const diffDays = Math.round((targetUtc - baseUtc) / 86_400_000);
  if (diffDays === 0) return 'today';
  if (diffDays === 1) return 'tomorrow';
  if (diffDays === -1) return 'yesterday';
  return 'weekday';
}

function dateGroupLabel(date: ISODate, today: ISODate): string {
  const value = parseISODate(date);
  const kind = dayKindOf(date, today);
  const suffix =
    kind === 'today'
      ? '今天'
      : kind === 'tomorrow'
        ? '明天'
        : kind === 'yesterday'
          ? '昨天'
          : weekdayOf(date);
  return `${value.getFullYear()}年${value.getMonth() + 1}月${value.getDate()}日 · ${suffix}`;
}

/**
 * 把已经按「计划日期升序 → 创建时间升序 → id」排好的任务按所属日期（planDate）分组。
 * 无日期任务沿用原排序并统一放在最后一个分组；分组只用于显示，不改变任务数据与字段。
 */
export function groupStatusTasks(tasks: readonly Task[], today: ISODate): StatusTaskGroup[] {
  const groups = new Map<string, StatusTaskGroup>();
  for (const task of sortStatusTasks(tasks)) {
    const key = task.planDate ?? 'unplanned';
    let group = groups.get(key);
    if (!group) {
      if (task.planDate === null) {
        group = { key, date: null, label: '未安排日期', kind: 'unplanned', tasks: [] };
      } else {
        group = {
          key,
          date: task.planDate,
          label: dateGroupLabel(task.planDate, today),
          kind: dayKindOf(task.planDate, today),
          tasks: [],
        };
      }
      groups.set(key, group);
    }
    group.tasks.push(task);
  }
  return [...groups.values()];
}

/**
 * 分类页排序：计划日期升序（未安排日期的排在最后）；
 * 同一天内沿用每日日程的规则——创建时间升序，再按 id 升序。
 */
export function sortStatusTasks(tasks: readonly Task[]): Task[] {
  return [...tasks].sort((left, right) => {
    const leftDate = left.planDate;
    const rightDate = right.planDate;
    if (leftDate !== rightDate) {
      if (leftDate === null) return 1;
      if (rightDate === null) return -1;
      if (leftDate < rightDate) return -1;
      if (leftDate > rightDate) return 1;
    }
    const byCreated = left.createdAt.localeCompare(right.createdAt);
    if (byCreated !== 0) return byCreated;
    return left.id.localeCompare(right.id);
  });
}

/**
 * 完成日期弹窗的初始值。
 * - 已有待应用的完成目标：回显该目标，便于继续修改；
 * - 已完成任务被暂存改为其他状态后，又选择「已完成」：视为重新完成，默认当天；
 * - 其余情况：回显数据库里已有的完成日期；历史缺失时由弹窗默认当天。
 */
function initialCompletionDate(
  task: Task,
  pendingChange: PendingStatusChange | null,
  today: ISODate,
): ISODate {
  if (pendingChange?.status === 'done') {
    return pendingChange.completedAt ?? today;
  }
  if (pendingChange !== null && task.status === 'done') {
    return today;
  }
  return completionDateOf(task.completedAt) ?? today;
}

function TaskDateRail({ date }: { date: ISODate | null }) {
  if (date === null) {
    return (
      <div className="status-task-card__rail is-unplanned" aria-hidden="true">
        <CalendarOutlined />
        <span>未排期</span>
      </div>
    );
  }
  const value = parseISODate(date);
  return (
    <div className="status-task-card__rail" aria-hidden="true">
      <span className="status-task-card__day">{String(value.getDate()).padStart(2, '0')}</span>
      <span className="status-task-card__month">{value.getMonth() + 1}月</span>
      <span className="status-task-card__weekday">{weekdayOf(date)}</span>
    </div>
  );
}

function TaskStatusCard({
  task,
  today,
  project,
  pendingChange,
  busy,
  onStageStatus,
  onUndoStatus,
  onApplyStatus,
  onOpenDetail,
  onEdit,
  onDeleted,
}: {
  task: Task;
  today: ISODate;
  project: TaskProjectDisplay | null;
  pendingChange: PendingStatusChange | null;
  busy: boolean;
  onStageStatus: (task: Task, status: TaskStatus) => void;
  onUndoStatus: (id: string) => void;
  onApplyStatus: (id: string) => void;
  onOpenDetail: (id: string) => void;
  onEdit: (id: string) => void;
  onDeleted: (id: string) => void;
}) {
  const { message } = App.useApp();
  const [saving, setSaving] = useState(false);
  const alert = taskAlertOf(task, today);
  const effectivePending = effectivePendingForTask(task, pendingChange);
  const disabled = saving || busy;

  async function save(patch: Parameters<typeof updateTask>[1]) {
    setSaving(true);
    try {
      await updateTask(task.id, patch);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败，请重试。');
    } finally {
      setSaving(false);
    }
  }

  return (
    <article
      className={`status-task-card${
        alert === 'overdue' ? ' is-overdue' : ''
      }${effectivePending !== null ? ' is-pending' : ''}`}
      aria-label={`任务 ${task.title}`}
      data-task-id={task.id}
      data-plan-date={task.planDate ?? ''}
      data-pending-status={effectivePending?.status}
      data-pending-completed-date={effectivePending?.completedAt ?? undefined}
    >
      <TaskDateRail date={task.planDate} />

      <div className="status-task-card__body">
        <div className="status-task-card__title">
          <InlineEditableText
            value={task.title}
            ariaLabel="任务标题"
            className="status-task-card__title-text"
            disabled={disabled}
            onSave={(next) => {
              const trimmed = next.trim();
              if (trimmed.length === 0 || trimmed === task.title) return;
              return save({ title: trimmed });
            }}
          />
        </div>

        {project ? (
          <div
            className={`status-task-card__project${project.available ? '' : ' is-unavailable'}`}
            title={project.title}
          >
            {project.text}
          </div>
        ) : null}

        <div className="status-task-card__desc">
          <InlineEditableText
            value={task.description}
            ariaLabel="任务详情"
            className="status-task-card__desc-text"
            placeholder="添加详情…"
            allowNewline
            allowExpand
            disabled={disabled}
            onSave={(next) => {
              if (next === task.description) return;
              return save({ description: next });
            }}
          />
        </div>

        <div className="status-task-card__meta">
          <div className="status-task-card__badges">
            <Dropdown
              trigger={['click']}
              menu={{
                items: PRIORITY_ORDER.map((value) => ({
                  key: value,
                  label: <Pill {...PRIORITY_META[value]} />,
                })),
                onClick: ({ key }) => void save({ priority: key as TaskPriority }),
              }}
            >
              <button
                type="button"
                className="task-pill-btn"
                aria-label="优先级"
                disabled={disabled}
              >
                <Pill {...PRIORITY_META[task.priority]} />
              </button>
            </Dropdown>
            <Dropdown
              trigger={['click']}
              disabled={disabled}
              menu={{
                items: STATUS_ORDER.map((value) => ({
                  key: value,
                  label: <Pill {...STATUS_META[value]} />,
                })),
                onClick: ({ key }) => onStageStatus(task, key as TaskStatus),
              }}
            >
              <button
                type="button"
                className="task-pill-btn"
                aria-label="状态"
                title="修改状态（离开本页时再确认应用）"
                disabled={disabled}
              >
                <Pill {...STATUS_META[task.status]} />
              </button>
            </Dropdown>
          </div>
          {task.dueDate ? (
            <span className={`status-task-card__due${alert === 'overdue' ? ' is-overdue' : ''}`}>
              截止 {task.dueDate}
              {alert === 'overdue' ? '（已逾期）' : alert === 'due-today' ? '（今天）' : ''}
            </span>
          ) : null}
          {task.status === 'done' ? (
            <span
              className={`status-task-card__completion${
                completionDateOf(task.completedAt) === null ? ' is-missing' : ''
              }`}
            >
              {completionDateOf(task.completedAt) === null
                ? '完成日期未记录'
                : `完成日期：${completionDateOf(task.completedAt)}`}
            </span>
          ) : null}
        </div>

        {effectivePending !== null ? (
          <div
            className="status-task-card__pending"
            aria-label={
              effectivePending.status === task.status
                ? `待应用完成日期：${completionDateOf(task.completedAt) ?? '未记录'} → ${
                    effectivePending.completedAt ?? '未记录'
                  }`
                : `待应用状态：${STATUS_META[task.status].label} → ${
                    STATUS_META[effectivePending.status].label
                  }`
            }
          >
            <span className="status-task-card__pending-badge">待应用</span>
            <span className="status-task-card__pending-transition">
              {STATUS_META[task.status].label} → {STATUS_META[effectivePending.status].label}
            </span>
            {effectivePending.status === 'done' ? (
              <span className="status-task-card__pending-date">
                {task.status === 'done'
                  ? `完成日期：${completionDateOf(task.completedAt) ?? '未记录'} → ${
                      effectivePending.completedAt ?? '未记录'
                    }`
                  : `完成日期：${effectivePending.completedAt ?? '未记录'}`}
              </span>
            ) : null}
            <span className="status-task-card__pending-hint">
              尚未写入，可立即应用或离开本页时确认
            </span>
            <span className="status-task-card__pending-actions">
              <Button
                size="small"
                type="link"
                className="status-task-card__apply"
                loading={busy}
                disabled={disabled}
                onClick={() => onApplyStatus(task.id)}
              >
                立即应用
              </Button>
              <Button
                size="small"
                type="text"
                className="status-task-card__undo"
                disabled={busy}
                onClick={() => onUndoStatus(task.id)}
              >
                撤销
              </Button>
            </span>
          </div>
        ) : null}
      </div>

      <div className="status-task-card__actions">
        <Button size="small" type="text" onClick={() => onOpenDetail(task.id)}>
          详情
        </Button>
        <TaskActionsMenu
          task={task}
          disabled={disabled}
          onEdit={() => onEdit(task.id)}
          onDeleted={() => onDeleted(task.id)}
        />
      </div>
    </article>
  );
}

function TaskDetailModal({
  task,
  project,
  pendingChange,
  onClose,
  onEdit,
}: {
  task: Task | null;
  project: TaskProjectDisplay | null;
  pendingChange: PendingStatusChange | null;
  onClose: () => void;
  onEdit: (id: string) => void;
}) {
  const effectivePending = task === null ? null : effectivePendingForTask(task, pendingChange);
  const persistedCompletionDate = task === null ? null : completionDateOf(task.completedAt);
  return (
    <Modal
      open={task !== null}
      title="任务详情"
      width={560}
      centered
      okText="编辑任务"
      cancelText="关闭"
      onOk={() => {
        if (task) onEdit(task.id);
      }}
      onCancel={onClose}
      destroyOnHidden
      styles={{ body: { maxHeight: 'calc(100vh - 240px)', overflowY: 'auto' } }}
    >
      {task ? (
        <dl className="task-detail">
          <dt>标题</dt>
          <dd>{task.title}</dd>
          <dt>计划日期</dt>
          <dd>{task.planDate ?? '未安排日期'}</dd>
          <dt>所属项目</dt>
          <dd className={project ? undefined : 'task-detail__muted'}>
            {project ? project.text : '无所属项目'}
          </dd>
          <dt>状态</dt>
          <dd>
            <Pill {...STATUS_META[task.status]} />
            {effectivePending !== null ? (
              <div className="task-detail__pending">
                待应用：{STATUS_META[task.status].label} →{' '}
                {STATUS_META[effectivePending.status].label}
                {effectivePending.status === 'done'
                  ? ` · 完成日期 ${
                      task.status === 'done'
                        ? `${persistedCompletionDate ?? '未记录'} → ${
                            effectivePending.completedAt ?? '未记录'
                          }`
                        : (effectivePending.completedAt ?? '未记录')
                    }`
                  : ''}
                （尚未写入）
              </div>
            ) : null}
          </dd>
          <dt>优先级</dt>
          <dd>
            <Pill {...PRIORITY_META[task.priority]} />
          </dd>
          <dt>截止日期</dt>
          <dd>{task.dueDate ?? '未设置'}</dd>
          <dt>描述</dt>
          <dd className="task-detail__text">{task.description || '—'}</dd>
          <dt>完成日期</dt>
          <dd>{persistedCompletionDate ?? (task.status === 'done' ? '未记录' : '—')}</dd>
        </dl>
      ) : null}
    </Modal>
  );
}

/**
 * 每日任务的只读状态视图（按路由传入 todo / doing / done）。
 *
 * 数据来自与每日日程同一张 tasks 表，普通字段的修改仍由 liveQuery 即时反映。
 * 状态选择只进入本页的临时队列：任务留在当前列表并显示待应用提示；
 * 离开页面时由 data router 的 blocker 统一确认，确认后用一个 rw 事务批量提交。
 */
export function TaskStatusPage({ status }: { status: DailyStatusView }) {
  const meta = VIEW_META[status];
  const navigate = useNavigate();
  const { message } = App.useApp();
  const [editId, setEditId] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingStatuses>(EMPTY_PENDING_STATUSES);
  const [applying, setApplying] = useState(false);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [completionTaskId, setCompletionTaskId] = useState<string | null>(null);
  const applyingRef = useRef(false);
  const today = toISODate(new Date());
  const pendingCount = pendingStatusCount(pending);

  const rawTasks = useLiveQuery(() => listTasksByStatus(status), [status], undefined);
  const tasks = useMemo(() => (rawTasks ? sortStatusTasks(rawTasks) : []), [rawTasks]);
  const groups = useMemo(() => groupStatusTasks(tasks, today), [tasks, today]);
  const longTaskOptions = useLiveQuery(() => listLongTaskOptions(), [], undefined);
  const longTaskIndex = useMemo(() => indexLongTaskOptions(longTaskOptions), [longTaskOptions]);
  const detailTask =
    detailId === null ? null : (tasks.find((task) => task.id === detailId) ?? null);
  const detailProject = detailTask
    ? resolveTaskProject(detailTask.longTaskId, longTaskIndex)
    : null;
  const completionTask =
    completionTaskId === null ? null : (tasks.find((task) => task.id === completionTaskId) ?? null);
  const completionPending = completionTaskId === null ? null : (pending[completionTaskId] ?? null);
  const completionInitialDate =
    completionTask === null
      ? null
      : initialCompletionDate(completionTask, completionPending, today);

  // 拦截所有 SPA 导航（侧栏、品牌链接、前进后退、空态按钮等），仅离开当前路径时询问。
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      pendingCount > 0 && currentLocation.pathname !== nextLocation.pathname,
  );

  // 离开页面时由 React state 暂存，切换 status 路由时清空残留（成功离开前已提交）。
  useEffect(() => {
    setPending(EMPTY_PENDING_STATUSES);
    setCompletionTaskId(null);
  }, [status]);

  // 任务离开当前列表时关闭已经失去目标的完成日期弹窗；待应用状态不直接丢弃，
  // 否则批量提交失败时无法保留全部原始修改。
  useEffect(() => {
    if (rawTasks === undefined) return;
    setCompletionTaskId((current) =>
      current !== null && !rawTasks.some((task) => task.id === current) ? null : current,
    );
  }, [rawTasks]);

  // 只有到期待办被自动转为进行中这一种“任务仍存在但已正常离开待办视图”的变化才
  // 丢弃它在本页尚未提交的暂存（例如之前选过的完成状态）。被其他页面删除的
  // 任务仍保留队列，让批量提交按原约定报错、整批回滚并保留全部修改供重试。
  useEffect(() => {
    if (status !== 'todo' || rawTasks === undefined || pendingCount === 0) return undefined;
    const visibleIds = new Set(rawTasks.map((task) => task.id));
    const absentIds = Object.keys(pending).filter((id) => !visibleIds.has(id));
    if (absentIds.length === 0) return undefined;
    let cancelled = false;
    void Promise.all(absentIds.map((id) => getTask(id)))
      .then((records) => {
        if (cancelled) return;
        const settledIds = records
          .filter(
            (record): record is Task =>
              record !== undefined &&
              record.status === 'doing' &&
              record.planDate !== null &&
              record.planDate <= today,
          )
          .map((record) => record.id);
        if (settledIds.length === 0) return;
        setPending((current) => {
          let next = current;
          for (const id of settledIds) next = clearPendingStatus(next, id);
          return next;
        });
        setCompletionTaskId((current) =>
          current !== null && settledIds.includes(current) ? null : current,
        );
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [pending, pendingCount, rawTasks, status, today]);

  // 刷新、关闭标签页或输入新地址：只触发浏览器原生确认，不在这里写数据库。
  useEffect(() => {
    if (pendingCount === 0) return undefined;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [pendingCount]);

  const stageStatus = useCallback((task: Task, nextStatus: TaskStatus) => {
    if (nextStatus === 'done') {
      setCompletionTaskId(task.id);
      return;
    }
    setPending((current) =>
      stagePendingStatus(current, task.id, task.status, task.completedAt, nextStatus),
    );
  }, []);

  const confirmCompletion = (date: ISODate) => {
    if (completionTask) {
      const target = completionTask;
      setPending((current) =>
        stagePendingStatus(current, target.id, target.status, target.completedAt, 'done', date),
      );
    }
    setCompletionTaskId(null);
  };

  const undoStatus = useCallback((taskId: string) => {
    setPending((current) => clearPendingStatus(current, taskId));
  }, []);

  const handleEditSaved = useCallback(
    (saved: Task, requestedStatus?: TaskStatus, requestedCompletedAt?: string | null) => {
      if (requestedStatus === undefined) return;
      setPending((current) => {
        // 保存普通字段期间若任务已被自动转走（或离开了当前视图），不再把旧视图的
        // 状态选择写成悬空待应用；已持久化的状态保持不变。
        if (saved.status !== status) return clearPendingStatus(current, saved.id);
        return stagePendingStatus(
          current,
          saved.id,
          saved.status,
          saved.completedAt,
          requestedStatus,
          requestedCompletedAt ?? null,
        );
      });
    },
    [status],
  );

  const handleDeleted = useCallback((taskId: string) => {
    setPending((current) => clearPendingStatus(current, taskId));
    setCompletionTaskId((current) => (current === taskId ? null : current));
  }, []);

  const applySingle = async (taskId: string) => {
    if (applyingRef.current) return;
    const change = pending[taskId];
    if (!change) return;
    applyingRef.current = true;
    setApplyingId(taskId);
    try {
      await applyTaskStatusChanges([
        {
          id: taskId,
          status: change.status,
          completedAt: change.status === 'done' ? change.completedAt : null,
        },
      ]);
      message.success('状态修改已应用');
      setPending((current) => clearPendingStatus(current, taskId));
    } catch (error) {
      message.error(
        `状态修改未能保存，已保留待应用修改。${
          error instanceof Error ? error.message : '请稍后重试。'
        }`,
      );
    } finally {
      applyingRef.current = false;
      setApplyingId(null);
    }
  };

  const applyPendingAndLeave = async () => {
    if (blocker.state !== 'blocked' || applyingRef.current) return;
    const changes = pendingStatusChanges(pending);
    if (changes.length === 0) {
      blocker.proceed();
      return;
    }
    applyingRef.current = true;
    setApplying(true);
    try {
      await applyTaskStatusChanges(changes);
      message.success(`已应用 ${changes.length} 项状态修改`);
      setPending(EMPTY_PENDING_STATUSES);
      blocker.proceed();
    } catch (error) {
      // 事务失败时数据库已回滚；不清空 pending、不调用 proceed，停留本页并提示。
      message.error(
        `状态修改未能保存，已保留 ${changes.length} 项待应用修改。${
          error instanceof Error ? error.message : '请稍后重试。'
        }`,
      );
    } finally {
      applyingRef.current = false;
      setApplying(false);
    }
  };

  const stayOnPage = () => {
    if (applyingRef.current || blocker.state !== 'blocked') return;
    blocker.reset();
  };

  return (
    <div className="status-page">
      <PageContainer title={meta.title} description={meta.description}>
        {rawTasks === undefined ? (
          <LoadingState tip="正在读取任务…" />
        ) : (
          <section className="status-view" aria-label={`${meta.title}列表`}>
            <div className="status-view__summary">
              <span className="status-view__count">
                共 <strong>{tasks.length}</strong> 项
              </span>
              <span className="status-view__sort">按计划日期分组 · 未安排日期的排在最后</span>
            </div>
            {tasks.length === 0 ? (
              <EmptyState
                title={meta.emptyTitle}
                description={meta.emptyDescription}
                actions={<Button onClick={() => navigate('/daily')}>去每日日程</Button>}
              />
            ) : (
              <div className="status-day-groups">
                {groups.map((group) => {
                  const headingId = `status-group-${status}-${group.key}`;
                  return (
                    <section
                      key={group.key}
                      className={`status-day-group status-day-group--${group.kind}`}
                      aria-labelledby={headingId}
                    >
                      <div className="status-day-group__head">
                        <h2 id={headingId} className="status-day-group__title">
                          {group.label}
                        </h2>
                        <span className="status-day-group__count">{group.tasks.length} 项</span>
                      </div>
                      <div className="status-task-list">
                        {group.tasks.map((task) => (
                          <TaskStatusCard
                            key={task.id}
                            task={task}
                            today={today}
                            project={resolveTaskProject(task.longTaskId, longTaskIndex)}
                            pendingChange={pending[task.id] ?? null}
                            busy={applying || applyingId !== null}
                            onStageStatus={stageStatus}
                            onUndoStatus={undoStatus}
                            onApplyStatus={(id) => void applySingle(id)}
                            onOpenDetail={setDetailId}
                            onEdit={setEditId}
                            onDeleted={handleDeleted}
                          />
                        ))}
                      </div>
                    </section>
                  );
                })}
              </div>
            )}
          </section>
        )}

        <TaskDetailModal
          task={detailTask}
          project={detailProject}
          pendingChange={detailId === null ? null : (pending[detailId] ?? null)}
          onClose={() => setDetailId(null)}
          onEdit={(id) => {
            setDetailId(null);
            setEditId(id);
          }}
        />

        {editId !== null ? (
          <TaskFormDrawer
            open
            taskId={editId}
            presentation="modal"
            deferStatus
            pendingChange={pending[editId] ?? null}
            onSaved={handleEditSaved}
            onClose={() => setEditId(null)}
          />
        ) : null}

        <CompletionDateModal
          open={completionTask !== null}
          initialDate={completionInitialDate}
          onCancel={() => setCompletionTaskId(null)}
          onConfirm={confirmCompletion}
        />

        <Modal
          open={blocker.state === 'blocked'}
          title="有尚未应用的状态修改"
          centered
          okText="应用修改并离开"
          cancelText="继续留在本页"
          confirmLoading={applying}
          onOk={() => void applyPendingAndLeave()}
          onCancel={stayOnPage}
          closable={!applying}
          maskClosable={!applying}
          keyboard={!applying}
          destroyOnHidden
        >
          <p className="status-leave-confirm__text">
            有 <strong>{pendingCount}</strong> 项任务状态修改尚未应用。
          </p>
          <p className="status-leave-confirm__hint">
            「应用修改并离开」会把暂存的状态统一写入本机数据库后再切换页面；如果选择留在本页，则不会提交任何修改。
          </p>
        </Modal>
      </PageContainer>
      <QuickScrollButtons />
    </div>
  );
}
