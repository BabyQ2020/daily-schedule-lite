import { App, DatePicker, Drawer, Form, Input, Modal, Select, Space, Spin, Button } from 'antd';
import dayjs from 'dayjs';
import { useEffect, useRef, useState } from 'react';

import { TASK_PRIORITIES, TASK_STATUSES } from '@/domain/types';
import type { Id, Task, TaskPriority, TaskStatus } from '@/domain/types';
import { TASK_PRIORITY_LABELS, TASK_STATUS_LABELS } from '@/domain/labels';
import { createTask, getTask, updateTask } from '@/services/tasks/service';
import { listLongTaskOptions, listTags } from '@/services/lookups';
import type { LongTaskOption } from '@/services/lookups';
import { resolveTagIds, tagNamesOf } from '@/services/tagging';
import { completionDateOf } from '@/lib/completion-date';
import { CompletionDateModal } from '@/features/tasks/CompletionDateModal';
import type { PendingStatusChange } from '@/features/tasks/pendingStatuses';

export interface TaskFormDrawerProps {
  open: boolean;
  /** null 表示新建任务。 */
  taskId: Id | null;
  /** 新建时的预填值，例如从某个项目下发起。 */
  defaults?: { projectId?: Id | null; planDate?: string | null };
  /**
   * 承载方式：抽屉（历史页面继续使用）或居中弹窗（每日日程顶栏新建、状态分类页编辑）。
   * 两种承载方式共用同一套表单、校验与保存逻辑，仅外壳不同。
   */
  presentation?: 'drawer' | 'modal';
  /**
   * 仅状态分类页编辑已有任务时使用：本次保存不写入 status，
   * 把表单最终选择的 status 通过 onSaved 的第二个参数交回页面暂存。
   */
  deferStatus?: boolean;
  /** deferStatus 时编辑表单显示的目标状态/完成日期：已有待应用目标则回显它。 */
  pendingChange?: PendingStatusChange | null;
  onClose: () => void;
  onSaved?: (
    task: Task,
    requestedStatus?: TaskStatus,
    requestedCompletedAt?: string | null,
  ) => void;
}

interface TaskFormValues {
  title: string;
  description?: string;
  projectId?: string | null;
  longTaskId?: string | null;
  status: TaskStatus;
  completedAt?: dayjs.Dayjs | null;
  priority: TaskPriority;
  planDate?: dayjs.Dayjs | null;
  dueDate?: dayjs.Dayjs | null;
  tags?: string[];
  note?: string;
}

const EMPTY_VALUES: TaskFormValues = {
  title: '',
  description: '',
  projectId: null,
  longTaskId: null,
  status: 'todo',
  completedAt: null,
  priority: 'medium',
  planDate: null,
  dueDate: null,
  tags: [],
  note: '',
};

export function TaskFormDrawer({
  open,
  taskId,
  defaults,
  presentation = 'drawer',
  deferStatus = false,
  pendingChange = null,
  onClose,
  onSaved,
}: TaskFormDrawerProps) {
  const { message } = App.useApp();
  const [form] = Form.useForm<TaskFormValues>();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [longTasks, setLongTasks] = useState<LongTaskOption[]>([]);
  const [unavailableLongTaskId, setUnavailableLongTaskId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [completionOpen, setCompletionOpen] = useState(false);
  const statusBeforeCompletion = useRef<TaskStatus>('todo');
  const loadedCompletion = useRef<{
    status: TaskStatus;
    raw: string | null;
    date: string | null;
  } | null>(null);
  const watchedStatus = Form.useWatch('status', form) as TaskStatus | undefined;
  const pendingTargetStatus = pendingChange?.status ?? null;
  const pendingTargetCompletedAt = pendingChange?.completedAt ?? null;

  useEffect(() => {
    if (!open) {
      setCompletionOpen(false);
      return;
    }
    let active = true;
    setLoading(true);
    setLoadError(null);
    setUnavailableLongTaskId(null);

    const prepare = async () => {
      const [longTaskList, tagList] = await Promise.all([listLongTaskOptions(), listTags()]);
      if (!active) {
        return;
      }
      setLongTasks(longTaskList);

      if (taskId === null) {
        loadedCompletion.current = null;
        form.setFieldsValue({
          ...EMPTY_VALUES,
          projectId: defaults?.projectId ?? null,
          planDate: defaults?.planDate ? dayjs(defaults.planDate) : null,
        });
        return;
      }

      const task = await getTask(taskId);
      if (!task) {
        throw new Error('任务不存在，可能已被删除。');
      }
      const loadedDate = completionDateOf(task.completedAt);
      loadedCompletion.current = {
        status: task.status,
        raw: task.completedAt,
        date: loadedDate,
      };
      const linkedLongTaskId = task.longTaskId ?? null;
      const hasSelectableLongTask = longTaskList.some(
        (item) => item.id === linkedLongTaskId && item.deletedAt === null,
      );
      setUnavailableLongTaskId(
        linkedLongTaskId !== null && !hasSelectableLongTask ? linkedLongTaskId : null,
      );
      const shownStatus = deferStatus ? (pendingTargetStatus ?? task.status) : task.status;
      const shownCompletedDate =
        shownStatus === 'done'
          ? deferStatus && pendingTargetStatus === 'done'
            ? completionDateOf(pendingTargetCompletedAt)
            : loadedDate
          : null;
      form.setFieldsValue({
        title: task.title,
        description: task.description,
        projectId: task.projectId,
        longTaskId: linkedLongTaskId,
        status: shownStatus,
        completedAt: shownCompletedDate ? dayjs(shownCompletedDate) : null,
        priority: task.priority,
        planDate: task.planDate ? dayjs(task.planDate) : null,
        dueDate: task.dueDate ? dayjs(task.dueDate) : null,
        tags: tagNamesOf(task.tags, tagList),
        note: task.note,
      });
    };

    prepare()
      .catch((error: unknown) => {
        if (active) {
          setLoadError(error instanceof Error ? error.message : '任务加载失败');
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [
    open,
    taskId,
    defaults?.projectId,
    defaults?.planDate,
    form,
    deferStatus,
    pendingTargetStatus,
    pendingTargetCompletedAt,
  ]);

  function handleStatusChange(nextStatus: TaskStatus) {
    const previousStatus = watchedStatus ?? 'todo';
    if (nextStatus === previousStatus) {
      return;
    }
    if (nextStatus === 'done') {
      statusBeforeCompletion.current = previousStatus;
      setCompletionOpen(true);
      return;
    }
    setCompletionOpen(false);
    form.setFieldsValue({ completedAt: null });
  }

  function cancelCompletion() {
    setCompletionOpen(false);
    form.setFieldsValue({ status: statusBeforeCompletion.current });
  }

  function confirmCompletion(date: string) {
    setCompletionOpen(false);
    form.setFieldsValue({ status: 'done', completedAt: dayjs(date) });
  }

  const handleSubmit = async () => {
    let values: TaskFormValues;
    try {
      values = await form.validateFields();
    } catch {
      // 校验失败时 antd 已在字段下展示原因，这里只结束本次提交。
      return;
    }
    setSaving(true);
    try {
      const tagIds = await resolveTagIds(values.tags ?? [], 'task');
      const chosenCompletedDate = values.completedAt
        ? values.completedAt.format('YYYY-MM-DD')
        : null;
      const loaded = loadedCompletion.current;
      const completionForSave =
        !deferStatus &&
        taskId !== null &&
        values.status === 'done' &&
        loaded?.status === 'done' &&
        loaded.date === chosenCompletedDate
          ? loaded.raw
          : chosenCompletedDate;
      const input = {
        title: values.title.trim(),
        description: values.description?.trim() ?? '',
        projectId: values.projectId ?? null,
        longTaskId: values.longTaskId ?? null,
        status: values.status,
        completedAt: completionForSave,
        priority: values.priority,
        planDate: values.planDate ? values.planDate.format('YYYY-MM-DD') : null,
        dueDate: values.dueDate ? values.dueDate.format('YYYY-MM-DD') : null,
        tags: tagIds,
        note: values.note?.trim() ?? '',
      };

      const {
        status: requestedStatus,
        completedAt: requestedCompletedAt,
        ...ordinaryInput
      } = input;
      // 普通字段照常立即保存；延迟提交模式下不把 status 交给 updateTask，
      // 也不写入完成日期，两者都由状态分类页的待应用队列统一提交。
      const saved =
        taskId === null
          ? await createTask(input)
          : await updateTask(taskId, deferStatus ? ordinaryInput : input);

      message.success(taskId === null ? '任务已创建' : '任务已保存');
      onSaved?.(saved, requestedStatus, requestedCompletedAt);
      onClose();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  const title = taskId === null ? '新建任务' : '编辑任务';
  const completionModal = (
    <CompletionDateModal
      open={completionOpen && open}
      onCancel={cancelCompletion}
      onConfirm={confirmCompletion}
    />
  );
  const longTaskOptions = [
    ...longTasks
      .filter((item) => item.deletedAt === null)
      .map((item) => ({
        label: item.archivedAt ? `${item.title}（已归档）` : item.title,
        value: item.id,
      })),
    ...(unavailableLongTaskId
      ? [
          {
            label: '原所属项目已删除，可清除或重新选择',
            value: unavailableLongTaskId,
            disabled: true,
          },
        ]
      : []),
  ];

  const body = (
    <>
      {loadError ? (
        <p role="alert" style={{ color: '#dc2626' }}>
          {loadError}
        </p>
      ) : null}
      <Spin spinning={loading}>
        <Form form={form} layout="vertical" initialValues={EMPTY_VALUES} requiredMark="optional">
          <Form.Item
            name="title"
            label="标题"
            rules={[
              { required: true, message: '请填写任务标题' },
              { max: 120, message: '标题不超过 120 个字符' },
            ]}
          >
            <Input placeholder="例如：完成季度预算复核" autoFocus maxLength={120} />
          </Form.Item>

          <Form.Item name="description" label="描述">
            <Input.TextArea rows={3} maxLength={2000} showCount placeholder="补充背景、验收标准" />
          </Form.Item>

          <Form.Item name="projectId" hidden>
            <Input />
          </Form.Item>

          <Form.Item name="longTaskId" label="所属项目">
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="无所属项目"
              loading={loading}
              notFoundContent={loading ? '正在读取长期任务…' : '暂无长期任务'}
              options={longTaskOptions}
            />
          </Form.Item>

          <Space.Compact block>
            <Form.Item name="status" label="状态" style={{ flex: 1 }}>
              <Select
                onChange={(value: TaskStatus) => handleStatusChange(value)}
                options={TASK_STATUSES.map((status) => ({
                  label: TASK_STATUS_LABELS[status].label,
                  value: status,
                }))}
              />
            </Form.Item>
            <Form.Item name="priority" label="优先级" style={{ flex: 1, marginLeft: 12 }}>
              <Select
                options={TASK_PRIORITIES.map((priority) => ({
                  label: TASK_PRIORITY_LABELS[priority].label,
                  value: priority,
                }))}
              />
            </Form.Item>
          </Space.Compact>

          {watchedStatus === 'done' ? (
            <Form.Item
              name="completedAt"
              label="完成日期"
              extra="可选；历史任务缺失时不会自动补日期。"
            >
              <DatePicker
                style={{ width: '100%' }}
                format="YYYY-MM-DD"
                allowClear
                disabledDate={(current) => current.isAfter(dayjs(), 'day')}
              />
            </Form.Item>
          ) : null}

          <Space.Compact block>
            <Form.Item name="planDate" label="计划日期" style={{ flex: 1 }}>
              <DatePicker style={{ width: '100%' }} format="YYYY-MM-DD" allowClear />
            </Form.Item>
            <Form.Item
              name="dueDate"
              label="截止日期"
              style={{ flex: 1, marginLeft: 12 }}
              dependencies={['planDate']}
              rules={[
                ({ getFieldValue }) => ({
                  validator(_, value: dayjs.Dayjs | null | undefined) {
                    const planDate = getFieldValue('planDate') as dayjs.Dayjs | null | undefined;
                    if (!value || !planDate || !value.isBefore(planDate, 'day')) {
                      return Promise.resolve();
                    }
                    return Promise.reject(new Error('截止日期不能早于计划日期'));
                  },
                }),
              ]}
            >
              <DatePicker style={{ width: '100%' }} format="YYYY-MM-DD" allowClear />
            </Form.Item>
          </Space.Compact>
        </Form>
      </Spin>
    </>
  );

  if (presentation === 'modal') {
    return (
      <>
        <Modal
          open={open}
          title={title}
          width={560}
          centered
          okText="保存"
          cancelText="取消"
          confirmLoading={saving}
          onOk={() => void handleSubmit()}
          onCancel={onClose}
          destroyOnHidden
          styles={{ body: { maxHeight: 'calc(100vh - 240px)', overflowY: 'auto' } }}
        >
          {body}
        </Modal>
        {completionModal}
      </>
    );
  }

  return (
    <>
      <Drawer
        open={open}
        title={title}
        width={560}
        onClose={onClose}
        destroyOnHidden
        footer={
          <Space style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button onClick={onClose}>取消</Button>
            <Button type="primary" loading={saving} onClick={handleSubmit}>
              保存
            </Button>
          </Space>
        }
      >
        {body}
      </Drawer>
      {completionModal}
    </>
  );
}
