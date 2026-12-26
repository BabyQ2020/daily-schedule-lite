import { useCallback, useEffect, useMemo, useState } from 'react';

import { useLiveQuery } from 'dexie-react-hooks';
import { App, Button, DatePicker, Dropdown, Empty, Input, Modal, Select } from 'antd';
import dayjs from 'dayjs';

import { LoadingState } from '@/components/states/LoadingState';
import type { LongTask, LongTaskLifecycleStatus } from '@/domain/long-task';
import {
  creationDateOf,
  isLongTaskLifecycleStatus,
  resolveLongTaskLifecycle,
} from '@/domain/long-task-lifecycle';
import type { TaskPriority } from '@/domain/types';
import { InlineEditableText } from '@/features/schedule/InlineEditableText';
import { EventActionsMenu } from '@/features/tasks/EventActionsMenu';
import type { ISODate } from '@/lib/period';
import {
  createLifecycleLongTask,
  listLifecycleLongTasks,
  updateLifecycleLongTask,
} from '@/services/long-tasks/lifecycle';
import { softDelete } from '@/services/long-tasks/service';

const STATUSS: readonly LongTaskLifecycleStatus[] = ['research', 'active', 'ended'];

const STATUS_LABEL: Record<LongTaskLifecycleStatus, string> = {
  research: '预研',
  active: '启用',
  ended: '结束',
};

const STATUS_HINT: Record<LongTaskLifecycleStatus, string> = {
  research: '已记录，尚未正式推进',
  active: '正持续推进',
  ended: '生命周期已结束',
};

const PRIORITY_OPTIONS: readonly { value: TaskPriority; label: string }[] = [
  { value: 'urgent', label: 'L1 高' },
  { value: 'medium', label: 'L2 中' },
  { value: 'low', label: 'L3 低' },
];

const PRIORITY_LABEL: Record<TaskPriority, string> = {
  urgent: 'L1 高',
  high: 'L1 高',
  medium: 'L2 中',
  low: 'L3 低',
};

type DateEditKind = 'created' | 'end' | 'ended-date';

interface DateEditState {
  kind: DateEditKind;
  task: LongTask;
  initialDate: ISODate;
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function LifecycleStatusLabel({ status }: { status: LongTaskLifecycleStatus }) {
  return (
    <span className={`lifecycle-status lifecycle-status--${status}`} data-status={status}>
      {STATUS_LABEL[status]}
    </span>
  );
}

function initialDraft(task: LongTask | null, today: ISODate): LongTaskFormDraft {
  if (!task) {
    return {
      title: '',
      description: '',
      note: '',
      priority: 'medium',
      lifecycle: 'research',
      createdDate: today,
      endedAt: null,
    };
  }
  const resolved = resolveLongTaskLifecycle(task);
  return {
    title: task.title,
    description: task.description,
    note: task.note,
    priority: task.priority,
    lifecycle: resolved.status,
    createdDate: resolved.createdOn ?? today,
    endedAt: resolved.status === 'ended' ? (resolved.endedAt ?? today) : null,
  };
}

interface LongTaskFormDraft {
  title: string;
  description: string;
  note: string;
  priority: TaskPriority;
  lifecycle: LongTaskLifecycleStatus;
  createdDate: ISODate;
  endedAt: ISODate | null;
}

interface LongTaskFormModalProps {
  open: boolean;
  /** null 表示新建；否则编辑该记录（自动填充全部字段）。 */
  task: LongTask | null;
  today: ISODate;
  onClose: () => void;
}

/** 新建/编辑共用的居中完整表单，统一标题、描述、状态、日期等字段。 */
function LongTaskFormModal({ open, task, today, onClose }: LongTaskFormModalProps) {
  const { message } = App.useApp();
  const [draft, setDraft] = useState<LongTaskFormDraft>(() => initialDraft(task, today));
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setDraft(initialDraft(task, today));
      setSubmitting(false);
    }
    // 只在该记录初次打开/切换记录时回填，避免保存过程中的刷新覆盖用户正在输入的内容。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, task?.id]);

  function update<K extends keyof LongTaskFormDraft>(key: K, value: LongTaskFormDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function changeLifecycle(next: LongTaskLifecycleStatus) {
    setDraft((current) => {
      if (next === 'ended') {
        // 结束默认记当天；已经处于结束时保留选定的实际结束日期。
        return {
          ...current,
          lifecycle: next,
          endedAt: current.lifecycle === 'ended' ? current.endedAt : today,
        };
      }
      return { ...current, lifecycle: next, endedAt: null };
    });
  }

  async function submit() {
    if (submitting) return;
    const title = draft.title.trim();
    if (!title) {
      message.error('请输入项目名称。');
      return;
    }
    if (draft.lifecycle === 'ended' && !draft.endedAt) {
      message.error('请选择结束日期。');
      return;
    }
    setSubmitting(true);
    try {
      if (task) {
        await updateLifecycleLongTask(
          task.id,
          {
            title,
            description: draft.description,
            note: draft.note,
            priority: draft.priority,
            lifecycle: draft.lifecycle,
            createdDate: draft.createdDate,
            endedAt: draft.lifecycle === 'ended' ? draft.endedAt : null,
          },
          task.updatedAt,
        );
        message.success('项目已保存');
      } else {
        await createLifecycleLongTask({
          title,
          description: draft.description,
          note: draft.note,
          priority: draft.priority,
          lifecycle: draft.lifecycle,
          createdDate: draft.createdDate,
          endedAt: draft.lifecycle === 'ended' ? draft.endedAt : null,
        });
        message.success('项目已创建');
      }
      onClose();
    } catch (error) {
      message.error(errorText(error, '保存失败，请重试。'));
    } finally {
      setSubmitting(false);
    }
  }

  const editing = task !== null;
  const future = (current: dayjs.Dayjs): boolean => current.isAfter(dayjs(), 'day');

  return (
    <Modal
      open={open}
      title={editing ? '编辑项目' : '新建项目'}
      width={560}
      centered
      okText="保存"
      cancelText="取消"
      confirmLoading={submitting}
      maskClosable={!submitting}
      closable={!submitting}
      keyboard={!submitting}
      onOk={() => void submit()}
      onCancel={() => {
        if (!submitting) onClose();
      }}
      destroyOnHidden
    >
      <div className="lifecycle-form">
        <div className="lifecycle-form__field">
          <label htmlFor="lifecycle-form-title">标题</label>
          <Input
            id="lifecycle-form-title"
            value={draft.title}
            placeholder="例如：个人知识库迁移"
            maxLength={120}
            showCount
            autoFocus
            disabled={submitting}
            onChange={(event) => update('title', event.target.value)}
          />
        </div>
        <div className="lifecycle-form__field">
          <label htmlFor="lifecycle-form-description">描述</label>
          <Input.TextArea
            id="lifecycle-form-description"
            value={draft.description}
            placeholder="补充目标、范围或背景"
            rows={4}
            maxLength={2000}
            showCount
            disabled={submitting}
            onChange={(event) => update('description', event.target.value)}
          />
        </div>
        <div className="lifecycle-form__grid">
          <div className="lifecycle-form__field">
            <label htmlFor="lifecycle-form-status">状态</label>
            <Select<LongTaskLifecycleStatus>
              id="lifecycle-form-status"
              value={draft.lifecycle}
              disabled={submitting}
              options={STATUSS.map((value) => ({
                value,
                label: `${STATUS_LABEL[value]} · ${STATUS_HINT[value]}`,
              }))}
              onChange={changeLifecycle}
            />
          </div>
          <div className="lifecycle-form__field">
            <label htmlFor="lifecycle-form-priority">优先级</label>
            <Select<TaskPriority>
              id="lifecycle-form-priority"
              value={draft.priority}
              disabled={submitting}
              options={PRIORITY_OPTIONS.map((item) => ({ value: item.value, label: item.label }))}
              onChange={(value) => update('priority', value)}
            />
          </div>
        </div>
        <div className="lifecycle-form__grid">
          <div className="lifecycle-form__field">
            <label htmlFor="lifecycle-form-created">创建日期</label>
            <DatePicker
              id="lifecycle-form-created"
              value={dayjs(draft.createdDate)}
              format="YYYY-MM-DD"
              allowClear={false}
              disabledDate={future}
              style={{ width: '100%' }}
              onChange={(value) => {
                if (value) update('createdDate', value.format('YYYY-MM-DD') as ISODate);
              }}
            />
          </div>
          <div className="lifecycle-form__field">
            <label htmlFor="lifecycle-form-ended">结束日期</label>
            <DatePicker
              id="lifecycle-form-ended"
              value={draft.endedAt ? dayjs(draft.endedAt) : null}
              format="YYYY-MM-DD"
              placeholder="结束后记录"
              allowClear={false}
              disabled={draft.lifecycle !== 'ended'}
              disabledDate={future}
              style={{ width: '100%' }}
              onChange={(value) => {
                if (value) update('endedAt', value.format('YYYY-MM-DD') as ISODate);
              }}
            />
          </div>
        </div>
        <p className="lifecycle-form__hint">
          新建默认「预研」；切到「结束」默认记当天，可选过去日期；重新启用或回到预研会清空结束日期。
        </p>
      </div>
    </Modal>
  );
}

interface LongTaskDateModalProps {
  open: boolean;
  title: string;
  hint: string;
  fieldLabel: string;
  initialDate: ISODate;
  confirmLoading: boolean;
  onCancel: () => void;
  onConfirm: (date: ISODate) => void;
}

/** 轻量日期选择：不承载其他字段，取消绝不改动原记录。 */
function LongTaskDateModal({
  open,
  title,
  hint,
  fieldLabel,
  initialDate,
  confirmLoading,
  onCancel,
  onConfirm,
}: LongTaskDateModalProps) {
  const [date, setDate] = useState<ISODate>(initialDate);
  useEffect(() => {
    if (open) setDate(initialDate);
  }, [open, initialDate]);

  return (
    <Modal
      open={open}
      title={title}
      width={420}
      centered
      okText="确认"
      cancelText="取消"
      confirmLoading={confirmLoading}
      maskClosable={!confirmLoading}
      closable={!confirmLoading}
      keyboard={!confirmLoading}
      onOk={() => onConfirm(date)}
      onCancel={() => {
        if (!confirmLoading) onCancel();
      }}
      destroyOnHidden
    >
      <div className="completion-date-modal">
        <p>{hint}</p>
        <label htmlFor="lifecycle-date-input">{fieldLabel}</label>
        <DatePicker
          id="lifecycle-date-input"
          aria-label={fieldLabel}
          value={dayjs(date)}
          format="YYYY-MM-DD"
          allowClear={false}
          disabledDate={(current) => current.isAfter(dayjs(), 'day')}
          style={{ width: '100%' }}
          onChange={(value) => {
            if (value) setDate(value.format('YYYY-MM-DD') as ISODate);
          }}
        />
        <p className="completion-date-modal__hint">可选过去日期，不能选择未来日期。</p>
      </div>
    </Modal>
  );
}

export interface LongTasksPanelProps {
  today: ISODate;
  variant?: 'panel' | 'page';
}

/**
 * V2.6 长期任务（项目）面板：三态生命周期 + 轻量筛选 + 行内快速编辑。
 *
 * 新记录不再创建／展示重复规则、未来安排或单次例外，旧记录中的这些字段和表
 * 仍原样保留（只读兼容）；生命周期与日期均写入独立的可选普通属性，不升级数据库版本。
 */
export function LongTasksPanel({ today }: LongTasksPanelProps) {
  const { message } = App.useApp();
  const tasks = useLiveQuery(() => listLifecycleLongTasks(), []);
  const [createOpen, setCreateOpen] = useState(false);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [dateEdit, setDateEdit] = useState<DateEditState | null>(null);
  const [dateSaving, setDateSaving] = useState(false);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

  const decorated = useMemo(
    () => (tasks ?? []).map((task) => ({ task, lifecycle: resolveLongTaskLifecycle(task) })),
    [tasks],
  );

  const visible = useMemo(() => {
    const rank: Record<LongTaskLifecycleStatus, number> = { active: 0, research: 1, ended: 2 };
    return decorated.sort((left, right) => {
      const byStatus = rank[left.lifecycle.status] - rank[right.lifecycle.status];
      if (byStatus !== 0) return byStatus;
      const byUpdated = right.task.updatedAt.localeCompare(left.task.updatedAt);
      if (byUpdated !== 0) return byUpdated;
      return left.task.id.localeCompare(right.task.id);
    });
  }, [decorated]);

  const quickSave = useCallback(
    async (
      task: LongTask,
      patch: Parameters<typeof updateLifecycleLongTask>[1],
      success: string,
    ) => {
      if (busyTaskId !== null) return;
      setBusyTaskId(task.id);
      try {
        await updateLifecycleLongTask(task.id, patch, task.updatedAt);
        message.success(success);
      } catch (error) {
        message.error(errorText(error, '保存失败，请重试。'));
      } finally {
        setBusyTaskId(null);
      }
    },
    [busyTaskId, message],
  );

  const changeStatus = (
    task: LongTask,
    currentStatus: LongTaskLifecycleStatus,
    next: LongTaskLifecycleStatus,
  ) => {
    if (next === currentStatus || busyTaskId !== null) return;
    if (next === 'ended') {
      setDateEdit({ kind: 'end', task, initialDate: today });
      return;
    }
    void quickSave(task, { lifecycle: next }, `已切换为${STATUS_LABEL[next]}`);
  };

  const openCreatedDate = (task: LongTask) => {
    setDateEdit({
      kind: 'created',
      task,
      initialDate: creationDateOf(task.createdAt) ?? today,
    });
  };

  const openEndedDate = (task: LongTask) => {
    setDateEdit({
      kind: 'ended-date',
      task,
      initialDate: resolveLongTaskLifecycle(task).endedAt ?? today,
    });
  };

  async function confirmDate(date: ISODate) {
    const editing = dateEdit;
    if (!editing || dateSaving) return;
    setDateSaving(true);
    try {
      if (editing.kind === 'created') {
        await updateLifecycleLongTask(
          editing.task.id,
          { createdDate: date },
          editing.task.updatedAt,
        );
        message.success('创建日期已保存');
      } else if (editing.kind === 'end') {
        await updateLifecycleLongTask(
          editing.task.id,
          { lifecycle: 'ended', endedAt: date },
          editing.task.updatedAt,
        );
        message.success('已结束该项目');
      } else {
        await updateLifecycleLongTask(editing.task.id, { endedAt: date }, editing.task.updatedAt);
        message.success('结束日期已保存');
      }
      setDateEdit(null);
    } catch (error) {
      message.error(errorText(error, '保存失败，请重试。'));
    } finally {
      setDateSaving(false);
    }
  }

  const editingTask = editingTaskId
    ? ((tasks ?? []).find((task) => task.id === editingTaskId) ?? null)
    : null;

  const dateModalMeta =
    dateEdit === null
      ? null
      : dateEdit.kind === 'created'
        ? {
            title: '修改创建日期',
            hint: '请选择该项目的创建日期。',
            fieldLabel: '创建日期',
            success: '创建日期已保存',
          }
        : dateEdit.kind === 'end'
          ? {
              title: '确认结束项目',
              hint: '请选择该项目实际结束的日期。',
              fieldLabel: '结束日期',
              success: '已结束该项目',
            }
          : {
              title: '修改结束日期',
              hint: '请选择该项目实际结束的日期。',
              fieldLabel: '结束日期',
              success: '结束日期已保存',
            };

  return (
    <div className={`lifecycle-panel${tasks === undefined ? ' is-loading' : ''}`}>
      <div className="lifecycle-toolbar">
        <Button type="primary" onClick={() => setCreateOpen(true)}>
          新建项目
        </Button>
      </div>

      {tasks === undefined ? (
        <LoadingState tip="正在读取项目…" />
      ) : visible.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="还没有项目，从一条预研想法开始吧。"
        />
      ) : (
        <section className="lifecycle-list" aria-label="项目列表">
          {visible.map(({ task, lifecycle }) => {
            const createdOn = lifecycle.createdOn;
            const busy = busyTaskId === task.id || dateSaving;
            return (
              <article
                key={task.id}
                className={`lifecycle-card lifecycle-card--${lifecycle.status}`}
                aria-label={`项目 ${task.title}`}
                data-project-id={task.id}
                data-lifecycle={lifecycle.status}
                data-legacy-lifecycle={lifecycle.legacy ? 'true' : undefined}
              >
                <div className="lifecycle-card__main">
                  <div className="lifecycle-card__heading">
                    <InlineEditableText
                      value={task.title}
                      ariaLabel="项目标题"
                      className="lifecycle-card__title"
                      disabled={busy}
                      onSave={(next) => {
                        const title = next.trim();
                        if (!title || title === task.title) return;
                        return quickSave(task, { title }, '项目标题已保存');
                      }}
                    />
                    <div className="lifecycle-card__status-actions">
                      <Dropdown
                        trigger={['click']}
                        disabled={busy}
                        menu={{
                          items: STATUSS.map((value) => ({
                            key: value,
                            label: (
                              <span className="lifecycle-status-option">
                                <LifecycleStatusLabel status={value} />
                                <span>{STATUS_HINT[value]}</span>
                              </span>
                            ),
                          })),
                          onClick: ({ key }) =>
                            changeStatus(task, lifecycle.status, key as LongTaskLifecycleStatus),
                        }}
                      >
                        <button
                          type="button"
                          className="task-pill-btn lifecycle-card__status-btn"
                          aria-label="项目状态"
                          title="轻量修改状态"
                          disabled={busy}
                        >
                          <LifecycleStatusLabel status={lifecycle.status} />
                        </button>
                      </Dropdown>
                      <EventActionsMenu
                        title={task.title}
                        disabled={busy}
                        onEdit={() => setEditingTaskId(task.id)}
                        onDelete={() => softDelete(task.id, { expectedUpdatedAt: task.updatedAt })}
                        onDeleted={() => {
                          if (editingTaskId === task.id) setEditingTaskId(null);
                        }}
                      />
                    </div>
                  </div>

                  <div className="lifecycle-card__description">
                    <InlineEditableText
                      value={task.description}
                      ariaLabel="项目描述"
                      className="lifecycle-card__description-text"
                      placeholder="添加描述…"
                      allowNewline
                      allowExpand
                      disabled={busy}
                      onSave={(next) => {
                        if (next === task.description) return;
                        return quickSave(task, { description: next }, '项目描述已保存');
                      }}
                    />
                  </div>

                  <div className="lifecycle-card__meta">
                    <Dropdown
                      trigger={['click']}
                      disabled={busy}
                      menu={{
                        items: PRIORITY_OPTIONS.map((item) => ({
                          key: item.value,
                          label: item.label,
                        })),
                        onClick: ({ key }) => {
                          const priority = key as TaskPriority;
                          if (priority !== task.priority) {
                            void quickSave(task, { priority }, '优先级已保存');
                          }
                        },
                      }}
                    >
                      <button
                        type="button"
                        className="task-pill-btn lifecycle-card__priority"
                        aria-label="项目优先级"
                        disabled={busy}
                      >
                        {PRIORITY_LABEL[task.priority]}
                      </button>
                    </Dropdown>
                    <button
                      type="button"
                      className="lifecycle-date-btn"
                      aria-label="修改创建日期"
                      title="点击修改创建日期"
                      disabled={busy}
                      onClick={() => openCreatedDate(task)}
                    >
                      <span>创建</span>
                      <strong>{createdOn ?? '未记录'}</strong>
                    </button>
                    {lifecycle.status === 'ended' ? (
                      <button
                        type="button"
                        className="lifecycle-date-btn"
                        aria-label="修改结束日期"
                        title="点击修改结束日期"
                        disabled={busy}
                        onClick={() => openEndedDate(task)}
                      >
                        <span>结束</span>
                        <strong>{lifecycle.endedAt ?? '未记录'}</strong>
                      </button>
                    ) : (
                      <span className="lifecycle-date-btn is-static">
                        <span>结束</span>
                        <strong>未结束</strong>
                      </span>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      )}

      <LongTaskFormModal
        open={createOpen}
        task={null}
        today={today}
        onClose={() => setCreateOpen(false)}
      />
      {editingTask ? (
        <LongTaskFormModal
          open
          task={editingTask}
          today={today}
          onClose={() => setEditingTaskId(null)}
        />
      ) : null}

      <LongTaskDateModal
        open={dateEdit !== null}
        title={dateModalMeta?.title ?? ''}
        hint={dateModalMeta?.hint ?? ''}
        fieldLabel={dateModalMeta?.fieldLabel ?? ''}
        initialDate={dateEdit?.initialDate ?? today}
        confirmLoading={dateSaving}
        onCancel={() => {
          if (!dateSaving) setDateEdit(null);
        }}
        onConfirm={(date) => void confirmDate(date)}
      />
    </div>
  );
}

/** 面板筛选也供测试与其它视图复用，保证编辑器能识别历史的全部三态。 */
export function normalizeLifecycleStatus(task: LongTask): LongTaskLifecycleStatus {
  return isLongTaskLifecycleStatus(task.lifecycle)
    ? task.lifecycle
    : resolveLongTaskLifecycle(task).status;
}
