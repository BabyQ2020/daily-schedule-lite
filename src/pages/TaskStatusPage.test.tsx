import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { db } from '@/db/db';
import type { Task } from '@/domain/types';
import { addDays, parseISODate, toISODate } from '@/lib/period';
import { SchedulePage } from '@/pages/SchedulePage';
import {
  TaskStatusPage,
  groupStatusTasks,
  sortStatusTasks,
  type DailyStatusView,
} from '@/pages/TaskStatusPage';
import {
  archiveTasks,
  autoStartDueTodoTasks,
  createTask,
  getTask,
  softDeleteTasks,
} from '@/services/tasks/service';
import { renderApp, renderWithProviders, resetAppDatabase } from '@/test/app';

const TODAY = toISODate(new Date());
const TOMORROW = toISODate(addDays(parseISODate(TODAY), 1));
const YESTERDAY = toISODate(addDays(parseISODate(TODAY), -1));
const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

const PAGE_TITLE: Record<DailyStatusView, string> = {
  todo: '待办任务',
  doing: '进行中',
  done: '已完成任务',
};

const EMPTY_TITLE: Record<DailyStatusView, string> = {
  todo: '暂无待办任务',
  doing: '暂无进行中的任务',
  done: '暂无已完成任务',
};

beforeEach(async () => {
  await resetAppDatabase();
});

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function renderStatus(status: DailyStatusView) {
  const view = renderWithProviders(<TaskStatusPage status={status} />, {
    route: `/${status === 'todo' ? 'todo' : status === 'doing' ? 'in-progress' : 'completed'}`,
  });
  await screen.findByRole('heading', { level: 1, name: PAGE_TITLE[status] });
  await screen.findByRole('region', { name: `${PAGE_TITLE[status]}列表` });
  return view;
}

function cardTitles(): string[] {
  return [...document.querySelectorAll<HTMLElement>('.status-task-card')].map((card) =>
    (card.getAttribute('aria-label') ?? '').replace(/^任务 /, ''),
  );
}

function visibleMenuItems(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>(
      '.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item',
    ),
  ];
}

async function chooseOption(
  user: ReturnType<typeof userEvent.setup>,
  trigger: HTMLElement,
  label: string,
) {
  await user.click(trigger);
  const item = await waitFor(() => {
    const found = visibleMenuItems().find(
      (node) => (node.textContent ?? '').replace(/\s+/g, '') === label,
    );
    if (!found) throw new Error(`未找到下拉选项：${label}`);
    return found;
  });
  await user.click(item);
}

async function findDialog(title: string): Promise<HTMLElement> {
  return waitFor(() => {
    const dialog = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(
      (node) => node.querySelector('.ant-modal-title')?.textContent === title,
    );
    if (!dialog) throw new Error(`未找到弹窗：${title}`);
    return dialog;
  });
}

async function openTaskAction(
  user: ReturnType<typeof userEvent.setup>,
  card: HTMLElement,
  label: '编辑事件' | '删除事件',
) {
  await user.click(within(card).getByRole('button', { name: '更多操作' }));
  const item = await waitFor(() => {
    const found = visibleMenuItems().find(
      (node) => (node.textContent ?? '').replace(/\s+/g, '') === label,
    );
    if (!found) throw new Error(`未找到任务操作：${label}`);
    return found;
  });
  await user.click(item);
}

async function setCompletionDate(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
  date: string,
) {
  const input = dialog.querySelector<HTMLInputElement>('input#completion-date-input');
  if (!input) throw new Error('完成日期弹窗里没有找到日期输入框');
  await user.click(input);
  fireEvent.mouseDown(input);
  fireEvent.change(input, { target: { value: date } });
  fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13 });
  await waitFor(() => expect(input.value).toBe(date));
}

async function confirmCompletionDate(
  user: ReturnType<typeof userEvent.setup>,
  date?: string,
): Promise<void> {
  const dialog = await findDialog('确认任务完成');
  if (date) await setCompletionDate(user, dialog, date);
  await user.click(within(dialog).getByRole('button', { name: /确\s*认/ }));
  await waitFor(() => {
    expect(
      [...document.querySelectorAll('.ant-modal-title')].some(
        (node) => node.textContent === '确认任务完成',
      ),
    ).toBe(false);
  });
}

/** 选择状态；选中「已完成」时通过新的完成日期确认弹窗（默认今天）。 */
async function chooseStatus(
  user: ReturnType<typeof userEvent.setup>,
  trigger: HTMLElement,
  label: string,
  completedDate?: string,
) {
  await chooseOption(user, trigger, label);
  if (label === '已完成') {
    await confirmCompletionDate(user, completedDate);
  }
}

function detailValue(dialog: HTMLElement, label: string): string {
  const dt = [...dialog.querySelectorAll('dt')].find((node) => node.textContent === label);
  return (dt?.nextElementSibling?.textContent ?? '').trim();
}

function labelFor(date: string, suffix: string): string {
  const value = parseISODate(date);
  return `${value.getFullYear()}年${value.getMonth() + 1}月${value.getDate()}日 · ${suffix}`;
}

function groupHeading(card: HTMLElement): string {
  return (
    card.closest('.status-day-group')?.querySelector('.status-day-group__title')?.textContent ?? ''
  );
}

function formStatusInput(dialog: HTMLElement): HTMLInputElement {
  // antd 的 Space.Compact 内 Select 的 label 未与 input 建立可访问名称，按字段 id 取控件。
  const input = dialog.querySelector<HTMLInputElement>('input#status');
  if (!input) throw new Error('编辑弹窗里没有找到状态选择器');
  return input;
}

function selectedFormStatus(dialog: HTMLElement): string {
  return (
    formStatusInput(dialog)
      .closest('.ant-select')
      ?.querySelector('.ant-select-selection-item')
      ?.textContent?.trim() ?? ''
  );
}

async function chooseFormStatus(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
  label: string,
): Promise<void> {
  await user.click(formStatusInput(dialog));
  const option = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      `.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option[title="${label}"]`,
    );
    if (!found) throw new Error(`未找到表单状态选项：${label}`);
    return found;
  });
  await user.click(option);
}

function fireBeforeUnload(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

function makeTask(overrides: Partial<Task> & { id: string; title: string }): Task {
  return {
    description: '',
    projectId: null,
    status: 'todo',
    priority: 'medium',
    planDate: null,
    dueDate: null,
    completedAt: null,
    parentId: null,
    tags: [],
    note: '',
    archivedAt: null,
    deletedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('状态分类排序', () => {
  it('计划日期升序；同日按创建时间升序；未安排日期排最后', () => {
    const input: Task[] = [
      makeTask({ id: 'u1', title: '未安排-较早', createdAt: '2026-01-01T00:00:00.000Z' }),
      makeTask({ id: 'u2', title: '未安排-较晚', createdAt: '2026-01-02T00:00:00.000Z' }),
      makeTask({ id: 'd1', title: '二月后建', planDate: '2026-02-02', createdAt: '2026-01-02' }),
      makeTask({ id: 'd2', title: '二月一日', planDate: '2026-02-01', createdAt: '2026-01-03' }),
      makeTask({ id: 'b', title: '二月早建-B', planDate: '2026-02-02', createdAt: '2026-01-01' }),
      makeTask({ id: 'a', title: '二月早建-A', planDate: '2026-02-02', createdAt: '2026-01-01' }),
    ];

    expect(sortStatusTasks(input).map((task) => task.title)).toEqual([
      '二月一日',
      '二月早建-A',
      '二月早建-B',
      '二月后建',
      '未安排-较早',
      '未安排-较晚',
    ]);
    // 不修改传入数组
    expect(input.map((task) => task.id)).toEqual(['u1', 'u2', 'd1', 'd2', 'b', 'a']);
  });

  it('按任务所属的计划日期分组，标题带今天/明天/昨天，与截止日期无关，无日期统一在最后', () => {
    const input: Task[] = [
      makeTask({ id: 'null-1', title: '没有日期-B', planDate: null, createdAt: '2026-02-01' }),
      makeTask({ id: 'null-2', title: '没有日期-A', planDate: null, createdAt: '2026-01-01' }),
      makeTask({ id: 'tomorrow', title: '明天任务', planDate: TOMORROW, dueDate: YESTERDAY }),
      makeTask({ id: 'yesterday', title: '昨天任务', planDate: YESTERDAY, dueDate: TOMORROW }),
      makeTask({
        id: 'today-b',
        title: '今天后建',
        planDate: TODAY,
        dueDate: TOMORROW,
        createdAt: '2026-03-02',
      }),
      makeTask({
        id: 'today-a',
        title: '今天先建',
        planDate: TODAY,
        dueDate: null,
        createdAt: '2026-03-01',
      }),
    ];

    const groups = groupStatusTasks(input, TODAY);
    expect(groups.map((group) => group.label)).toEqual([
      labelFor(YESTERDAY, '昨天'),
      labelFor(TODAY, '今天'),
      labelFor(TOMORROW, '明天'),
      '未安排日期',
    ]);
    expect(groups.map((group) => group.kind)).toEqual([
      'yesterday',
      'today',
      'tomorrow',
      'unplanned',
    ]);
    expect(groups.map((group) => group.tasks.map((task) => task.title))).toEqual([
      ['昨天任务'],
      ['今天先建', '今天后建'],
      ['明天任务'],
      ['没有日期-A', '没有日期-B'],
    ]);
    // 仅展示分组，不改原件与任务字段
    expect(input.map((task) => task.id)).toEqual([
      'null-1',
      'null-2',
      'tomorrow',
      'yesterday',
      'today-b',
      'today-a',
    ]);
  });
});

describe('每日任务状态分类页', () => {
  it('待办任务只列 todo 的未归档、未删除任务，按计划日期排序', async () => {
    await createTask({ title: '今天先建', planDate: TODAY });
    await delay(10);
    await createTask({ title: '今天后建', planDate: TODAY });
    await createTask({ title: '明天再做', planDate: TOMORROW });
    await createTask({ title: '未排期待办' });
    await createTask({ title: '进行中的事', planDate: YESTERDAY, status: 'doing' });
    await createTask({ title: '已完成的事', planDate: YESTERDAY, status: 'done' });
    await createTask({ title: '已取消的事', planDate: YESTERDAY, status: 'cancelled' });
    const archived = await createTask({ title: '归档待办', planDate: TOMORROW });
    await archiveTasks([archived.id]);
    const deleted = await createTask({ title: '回收站待办', planDate: TOMORROW });
    await softDeleteTasks([deleted.id]);

    await renderStatus('todo');

    expect(cardTitles()).toEqual(['今天先建', '今天后建', '明天再做', '未排期待办']);
    expect(screen.queryByLabelText('任务 进行中的事')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('任务 已完成的事')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('任务 已取消的事')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('任务 归档待办')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('任务 回收站待办')).not.toBeInTheDocument();
    expect(document.querySelector('.status-view__count')?.textContent?.replace(/\s+/g, ' ')).toBe(
      '共 4 项',
    );
  });

  it.each(['todo', 'doing', 'done'] as const)(
    '%s 空态给出说明与返回每日日程的入口',
    async (status) => {
      await renderStatus(status);
      expect(await screen.findByText(EMPTY_TITLE[status])).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '去每日日程' })).toBeInTheDocument();
      expect(cardTitles()).toEqual([]);
    },
  );

  it('紧凑卡片展示日期牌、日期分组、标题、描述、优先级、状态与截止日期，并可展开收起长描述', async () => {
    const user = userEvent.setup();
    const today = parseISODate(TODAY);
    const weekday = WEEKDAY_NAMES[today.getDay()];
    await createTask({
      title: '展示信息任务',
      description: '第一段：背景\n第二段：验收标准',
      note: '仅自己可见的备注',
      planDate: TODAY,
      dueDate: TODAY,
      priority: 'medium',
    });

    await renderStatus('todo');
    const card = await screen.findByLabelText('任务 展示信息任务');
    const rail = card.querySelector('.status-task-card__rail');

    expect(rail?.textContent).toContain(String(today.getDate()).padStart(2, '0'));
    expect(rail?.textContent).toContain(`${today.getMonth() + 1}月`);
    expect(rail?.textContent).toContain(weekday);
    expect(groupHeading(card)).toBe(labelFor(TODAY, '今天'));
    expect(within(card).getByLabelText('任务标题').textContent).toBe('展示信息任务');
    expect(within(card).getByLabelText('任务详情').textContent).toBe(
      '第一段：背景\n第二段：验收标准',
    );
    expect(within(card).getByText('展开详情')).toBeInTheDocument();
    await user.click(within(card).getByText('展开详情'));
    expect(within(card).getByText('收起详情')).toBeInTheDocument();
    await user.click(within(card).getByText('收起详情'));
    expect(within(card).getByText('展开详情')).toBeInTheDocument();
    // 描述折叠由内联编辑组件控制，文本一直保留在 DOM 中；展开/收起只切换控制与测量状态。
    expect(within(card).getByLabelText('任务详情').textContent).toBe(
      '第一段：背景\n第二段：验收标准',
    );
    expect(within(card).getByText('L2')).toBeInTheDocument();
    expect(within(card).getByText('待办')).toBeInTheDocument();
    expect(card.querySelector('.status-task-card__due')?.textContent).toContain(TODAY);
    expect(within(card).queryByText(/仅自己可见的备注/)).not.toBeInTheDocument();
    expect(card.querySelector('.status-task-card__actions')?.textContent?.replace(/\s+/g, '')).toBe(
      '详情⋯',
    );
    expect(within(card).getByRole('button', { name: '详情' })).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: '更多操作' })).toBeInTheDocument();
  });

  it('在卡片上原地修改标题与描述并写回同一任务', async () => {
    const user = userEvent.setup();
    const task = await createTask({
      title: '原位改标题',
      description: '原描述',
      planDate: TODAY,
    });
    await renderStatus('todo');
    const card = await screen.findByLabelText('任务 原位改标题');

    await user.click(within(card).getByText('原位改标题'));
    const titleInput = within(card).getByLabelText('任务标题');
    await user.clear(titleInput);
    await user.type(titleInput, '改好的标题');
    fireEvent.blur(titleInput);

    const renamed = await screen.findByLabelText('任务 改好的标题');
    expect((await getTask(task.id))?.title).toBe('改好的标题');

    await user.click(within(renamed).getByText('原描述'));
    const descriptionInput = within(renamed).getByLabelText('任务详情');
    await user.clear(descriptionInput);
    await user.type(descriptionInput, '改好的描述');
    fireEvent.keyDown(descriptionInput, { key: 'Enter' });

    await waitFor(async () => {
      expect((await getTask(task.id))?.description).toBe('改好的描述');
    });
    await waitFor(() => {
      expect(within(renamed).getByLabelText('任务详情').textContent).toBe('改好的描述');
    });
  });

  it('优先级仍即时保存；修改状态只暂存，任务留在本页并显示原状态 → 目标状态', async () => {
    const user = userEvent.setup();
    const task = await createTask({
      title: '分类流转任务',
      description: '暂存时不应改动描述',
      planDate: TODAY,
      note: '暂存时不应改动备注',
      dueDate: TOMORROW,
      priority: 'medium',
    });
    let view = await renderStatus('todo');
    const card = await screen.findByLabelText('任务 分类流转任务');

    await chooseOption(user, within(card).getByRole('button', { name: '优先级' }), 'L1');
    await waitFor(async () => {
      expect((await getTask(task.id))?.priority).toBe('urgent');
    });
    expect(within(card).getByText('L1')).toBeInTheDocument();

    await chooseOption(user, within(card).getByRole('button', { name: '状态' }), '进行中');
    await waitFor(() => {
      expect(card.getAttribute('data-pending-status')).toBe('doing');
    });
    const beforeApply = (await getTask(task.id))!;
    expect(beforeApply).toMatchObject({
      title: '分类流转任务',
      description: '暂存时不应改动描述',
      note: '暂存时不应改动备注',
      dueDate: TOMORROW,
      planDate: TODAY,
      priority: 'urgent',
      status: 'todo',
      completedAt: null,
    });
    expect(card).toBeInTheDocument();
    expect(card.className).toContain('is-pending');
    expect(card.className).not.toContain('is-done');
    expect(card.getAttribute('data-plan-date')).toBe(TODAY);
    // 原状态与当前页归属未变；待应用信息明确展示目标，不冒充已持久化。
    expect(within(card).getByRole('button', { name: '状态' }).textContent).toContain('待办');
    expect(within(card).getByText('待应用')).toBeInTheDocument();
    expect(within(card).getByText('待办 → 进行中')).toBeInTheDocument();
    expect(within(card).getByText('尚未写入，可立即应用或离开本页时确认')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: '撤销' })).toBeInTheDocument();

    await user.click(within(card).getByRole('button', { name: '详情' }));
    const detail = await findDialog('任务详情');
    const statusText = detailValue(detail, '状态');
    expect(statusText).toContain('待办');
    expect(statusText).toContain('待应用：待办 → 进行中（尚未写入）');
    await user.click(within(detail).getByRole('button', { name: /关\s*闭/ }));
    await waitFor(() => {
      expect(
        [...document.querySelectorAll('.ant-modal-title')].some(
          (node) => node.textContent === '任务详情',
        ),
      ).toBe(false);
    });
    expect(card.getAttribute('data-pending-status')).toBe('doing');
    expect((await getTask(task.id))?.status).toBe('todo');

    view.unmount();
    view = await renderStatus('todo');
    expect(await screen.findByLabelText('任务 分类流转任务')).toBeInTheDocument();
    view.unmount();
  });

  it('分类页的编辑入口使用居中弹窗而非抽屉，保存后列表同步更新', async () => {
    const user = userEvent.setup();
    const task = await createTask({
      title: '弹窗编辑前',
      description: '保留的描述',
      planDate: TODAY,
    });
    await renderStatus('todo');
    const card = await screen.findByLabelText('任务 弹窗编辑前');

    await openTaskAction(user, card, '编辑事件');
    const dialog = await findDialog('编辑任务');
    expect(document.querySelector('.ant-modal-centered')).not.toBeNull();
    expect(document.querySelector('.ant-drawer-content')).toBeNull();
    const titleInput = within(dialog).getByLabelText('标题') as HTMLInputElement;
    expect(titleInput.value).toBe('弹窗编辑前');

    fireEvent.change(titleInput, { target: { value: '弹窗编辑后' } });
    await user.click(within(dialog).getByRole('button', { name: /保\s*存/ }));

    const renamed = await screen.findByLabelText('任务 弹窗编辑后');
    expect(within(renamed).getByText('保留的描述')).toBeInTheDocument();
    expect((await getTask(task.id))?.title).toBe('弹窗编辑后');
    await waitFor(() => {
      expect(
        [...document.querySelectorAll('.ant-modal-title')].some(
          (node) => node.textContent === '编辑任务',
        ),
      ).toBe(false);
    });
  });

  it('详情弹窗只读展示完整字段，并能转入编辑弹窗', async () => {
    const user = userEvent.setup();
    await createTask({
      title: '查看详情的任务',
      description: '第一行\n第二行',
      note: '重要备注',
      planDate: TODAY,
      dueDate: TODAY,
      priority: 'high',
    });
    await renderStatus('todo');
    const card = await screen.findByLabelText('任务 查看详情的任务');

    await user.click(within(card).getByRole('button', { name: '详情' }));
    const detail = await findDialog('任务详情');
    expect(detailValue(detail, '标题')).toBe('查看详情的任务');
    expect(detailValue(detail, '计划日期')).toBe(TODAY);
    expect(detailValue(detail, '状态')).toBe('待办');
    expect(detailValue(detail, '优先级')).toBe('L1');
    expect(detailValue(detail, '截止日期')).toBe(TODAY);
    expect(detailValue(detail, '描述')).toBe('第一行\n第二行');
    expect(within(detail).queryByText('备注')).not.toBeInTheDocument();
    expect(within(detail).queryByText('重要备注')).not.toBeInTheDocument();

    await user.click(within(detail).getByRole('button', { name: '编辑任务' }));
    const editDialog = await findDialog('编辑任务');
    expect(within(editDialog).getByLabelText('标题')).toHaveValue('查看详情的任务');
    await waitFor(() => {
      expect(
        [...document.querySelectorAll('.ant-modal-title')].some(
          (node) => node.textContent === '任务详情',
        ),
      ).toBe(false);
    });
  });

  it('已完成改回待办：确认前不改数据库也不离开；应用后清空完成时间并出现在待办页', async () => {
    const user = userEvent.setup();
    const task = await createTask({
      title: '重新打开的任务',
      description: '完成时间验证',
      planDate: TODAY,
      status: 'done',
    });
    const original = (await getTask(task.id))!;
    expect(original.completedAt).not.toBeNull();
    const view = renderApp('/completed');
    await screen.findByRole('heading', { level: 1, name: '已完成任务' });
    const card = await screen.findByLabelText('任务 重新打开的任务');
    expect(card.className).not.toContain('is-done');

    await chooseOption(user, within(card).getByRole('button', { name: '状态' }), '待办');
    await waitFor(() => {
      expect(card.getAttribute('data-pending-status')).toBe('todo');
    });
    expect(within(card).getByText('已完成 → 待办')).toBeInTheDocument();
    expect(card.className).toContain('is-pending');
    expect(await getTask(task.id)).toEqual(original);

    await user.click(screen.getByRole('link', { name: '待办' }));
    const confirm = await findDialog('有尚未应用的状态修改');
    expect(confirm.textContent?.replace(/\s+/g, ' ')).toContain('有 1 项任务状态修改尚未应用');
    expect(screen.getByRole('heading', { level: 1, name: '已完成任务' })).toBeInTheDocument();
    expect(await getTask(task.id)).toEqual(original);

    await user.click(within(confirm).getByRole('button', { name: /应用修改并离开/ }));
    await screen.findByRole('heading', { level: 1, name: '待办任务' });
    const moved = await screen.findByLabelText('任务 重新打开的任务');
    expect(moved.className).not.toContain('is-done');
    expect(moved.className).not.toContain('is-pending');
    expect(moved.getAttribute('data-pending-status')).toBeNull();
    expect(groupHeading(moved)).toBe(labelFor(TODAY, '今天'));
    expect(within(moved).getByRole('button', { name: '状态' }).textContent).toContain('待办');
    const stored = (await getTask(task.id))!;
    expect(stored).toMatchObject({
      id: original.id,
      title: original.title,
      description: original.description,
      planDate: original.planDate,
      status: 'todo',
      completedAt: null,
    });
    expect(stored.updatedAt).not.toBe(original.updatedAt);

    await user.click(screen.getByRole('link', { name: '已完成' }));
    await screen.findByRole('heading', { level: 1, name: '已完成任务' });
    expect(await screen.findByText('暂无已完成任务')).toBeInTheDocument();
    expect(screen.queryByLabelText('任务 重新打开的任务')).not.toBeInTheDocument();
    // 队列已随成功提交清空，之后无需确认即可正常切换。
    await user.click(screen.getByRole('link', { name: '待办' }));
    await screen.findByRole('heading', { level: 1, name: '待办任务' });
    expect(screen.queryByRole('dialog', { name: '有尚未应用的状态修改' })).not.toBeInTheDocument();

    view.unmount();
    renderApp('/todo');
    await screen.findByRole('heading', { level: 1, name: '待办任务' });
    expect(await screen.findByLabelText('任务 重新打开的任务')).toBeInTheDocument();
  });

  it('在编辑弹窗把计划日期改到明天：分类页即时更新，每日日程同步移动', async () => {
    const user = userEvent.setup();
    const task = await createTask({ title: '改期同步任务', planDate: TODAY });
    const view = await renderStatus('todo');
    let card = await screen.findByLabelText('任务 改期同步任务');
    expect(card.getAttribute('data-plan-date')).toBe(TODAY);
    expect(groupHeading(card)).toBe(labelFor(TODAY, '今天'));

    await openTaskAction(user, card, '编辑事件');
    const dialog = await findDialog('编辑任务');
    // antd 的 DatePicker 把可选标记放在 label 内，直接按表单控件的 id 取输入框。
    const planInput = dialog.querySelector<HTMLInputElement>('input#planDate');
    if (!planInput) throw new Error('编辑弹窗里没有找到计划日期输入框');
    fireEvent.mouseDown(planInput);
    fireEvent.change(planInput, { target: { value: TOMORROW } });
    fireEvent.keyDown(planInput, { key: 'Enter', code: 'Enter', keyCode: 13 });
    await user.click(within(dialog).getByRole('button', { name: /保\s*存/ }));

    await waitFor(async () => {
      expect((await getTask(task.id))?.planDate).toBe(TOMORROW);
    });
    await waitFor(() => {
      expect(
        document
          .querySelector<HTMLElement>('.status-task-card[data-task-id="' + task.id + '"]')
          ?.getAttribute('data-plan-date'),
      ).toBe(TOMORROW);
    });
    card = await screen.findByLabelText('任务 改期同步任务');
    expect(card.getAttribute('data-plan-date')).toBe(TOMORROW);
    expect(card.className).not.toContain('is-pending');
    expect(groupHeading(card)).toBe(labelFor(TOMORROW, '明天'));
    expect(screen.queryByText(labelFor(TODAY, '今天'))).not.toBeInTheDocument();

    view.unmount();
    renderWithProviders(<SchedulePage />, { route: '/daily' });
    await screen.findByRole('heading', { level: 1, name: '每日日程' });
    const tomorrowGroup = await waitFor(() => {
      const group = document.querySelector<HTMLElement>(`[data-date="${TOMORROW}"]`);
      if (!group) throw new Error(`没有找到 ${TOMORROW} 的每日日程分组`);
      return group;
    });
    expect(await within(tomorrowGroup).findByLabelText('任务 改期同步任务')).toBeInTheDocument();
    const todayGroup = document.querySelector<HTMLElement>(`[data-date="${TODAY}"]`);
    expect(todayGroup).not.toBeNull();
    expect(within(todayGroup!).queryByLabelText('任务 改期同步任务')).not.toBeInTheDocument();
  });

  it('撤销只清除该任务的待应用状态而不改数据库，其他任务的暂存不受影响', async () => {
    const user = userEvent.setup();
    const first = await createTask({ title: '撤销目标任务', planDate: TODAY });
    const second = await createTask({ title: '保留暂存任务', planDate: TOMORROW });
    const originalFirst = (await getTask(first.id))!;
    const originalSecond = (await getTask(second.id))!;
    await renderStatus('todo');
    const firstCard = await screen.findByLabelText('任务 撤销目标任务');
    const secondCard = await screen.findByLabelText('任务 保留暂存任务');

    await chooseOption(user, within(firstCard).getByRole('button', { name: '状态' }), '进行中');
    await waitFor(() => expect(firstCard.getAttribute('data-pending-status')).toBe('doing'));
    await chooseStatus(user, within(secondCard).getByRole('button', { name: '状态' }), '已完成');
    await waitFor(() => expect(secondCard.getAttribute('data-pending-status')).toBe('done'));

    await user.click(within(firstCard).getByRole('button', { name: '撤销' }));
    await waitFor(() => expect(firstCard.getAttribute('data-pending-status')).toBeNull());
    expect(firstCard.className).not.toContain('is-pending');
    expect(firstCard.querySelector('.status-task-card__pending')).toBeNull();
    expect(within(firstCard).queryByText('待办 → 进行中')).not.toBeInTheDocument();
    expect(within(firstCard).getByRole('button', { name: '状态' }).textContent).toContain('待办');
    expect(await getTask(first.id)).toEqual(originalFirst);

    // 其他任务的标记和暂存目标保持不动。
    expect(secondCard.getAttribute('data-pending-status')).toBe('done');
    expect(secondCard.className).toContain('is-pending');
    expect(within(secondCard).getByText('待办 → 已完成')).toBeInTheDocument();
    expect(secondCard.getAttribute('data-plan-date')).toBe(TOMORROW);
    expect(await getTask(second.id)).toEqual(originalSecond);
  });

  it('同一任务连续修改只保留最终目标；最终恢复原始状态时标记消失且可直接导航', async () => {
    const user = userEvent.setup();
    const task = await createTask({ title: '多次暂存任务', planDate: TODAY });
    const original = (await getTask(task.id))!;
    const view = renderApp('/todo');
    await screen.findByRole('heading', { level: 1, name: '待办任务' });
    const card = await screen.findByLabelText('任务 多次暂存任务');
    const statusTrigger = () => within(card).getByRole('button', { name: '状态' });

    await chooseOption(user, statusTrigger(), '进行中');
    await waitFor(() => expect(card.getAttribute('data-pending-status')).toBe('doing'));
    await chooseStatus(user, statusTrigger(), '已完成');
    await waitFor(() => expect(card.getAttribute('data-pending-status')).toBe('done'));
    expect(within(card).getByText('待办 → 已完成')).toBeInTheDocument();
    expect(within(card).queryByText('待办 → 进行中')).not.toBeInTheDocument();
    expect(card.querySelectorAll('.status-task-card__pending')).toHaveLength(1);
    expect(card.className).toContain('is-pending');
    expect(await getTask(task.id)).toEqual(original);

    await chooseOption(user, statusTrigger(), '待办');
    await waitFor(() => expect(card.getAttribute('data-pending-status')).toBeNull());
    expect(card.className).not.toContain('is-pending');
    expect(card.querySelector('.status-task-card__pending')).toBeNull();
    expect(await getTask(task.id)).toEqual(original);

    // 队列已空：侧栏导航不出现确认，也不会写库。
    await user.click(screen.getByRole('link', { name: '进行中' }));
    await screen.findByRole('heading', { level: 1, name: '进行中' });
    expect(screen.queryByRole('dialog', { name: '有尚未应用的状态修改' })).not.toBeInTheDocument();
    expect(await screen.findByText('暂无进行中的任务')).toBeInTheDocument();
    expect(await getTask(task.id)).toEqual(original);
    view.unmount();
  });

  it('多个待应用修改：继续留在本页不提交；确认后统一应用并分别进入目标分类，重开后仍正确', async () => {
    const user = userEvent.setup();
    const first = await createTask({
      title: '待办转进行中',
      description: 'A 的描述',
      note: 'A 的备注',
      planDate: TODAY,
      dueDate: TOMORROW,
      priority: 'high',
    });
    await delay(5);
    const second = await createTask({
      title: '待办转已完成',
      description: 'B 的描述',
      planDate: TODAY,
      priority: 'low',
    });
    const originalFirst = (await getTask(first.id))!;
    const originalSecond = (await getTask(second.id))!;
    const view = renderApp('/todo');
    await screen.findByRole('heading', { level: 1, name: '待办任务' });
    const firstCard = await screen.findByLabelText('任务 待办转进行中');
    const secondCard = await screen.findByLabelText('任务 待办转已完成');

    await chooseOption(user, within(firstCard).getByRole('button', { name: '状态' }), '进行中');
    await waitFor(() => expect(firstCard.getAttribute('data-pending-status')).toBe('doing'));
    await chooseStatus(user, within(secondCard).getByRole('button', { name: '状态' }), '已完成');
    await waitFor(() => expect(secondCard.getAttribute('data-pending-status')).toBe('done'));
    expect(await getTask(first.id)).toEqual(originalFirst);
    expect(await getTask(second.id)).toEqual(originalSecond);

    await user.click(screen.getByRole('link', { name: '进行中' }));
    let confirm = await findDialog('有尚未应用的状态修改');
    expect(confirm.textContent?.replace(/\s+/g, ' ')).toContain('有 2 项任务状态修改尚未应用');
    expect(screen.getByRole('heading', { level: 1, name: '待办任务' })).toBeInTheDocument();
    expect(firstCard.getAttribute('data-pending-status')).toBe('doing');
    expect(secondCard.getAttribute('data-pending-status')).toBe('done');
    expect(await getTask(first.id)).toEqual(originalFirst);
    expect(await getTask(second.id)).toEqual(originalSecond);

    // 继续留在本页：不提交、不切换，暂存保留。
    await user.click(within(confirm).getByRole('button', { name: /继续留在本页/ }));
    await waitFor(() => {
      expect(
        [...document.querySelectorAll('.ant-modal-title')].some(
          (node) => node.textContent === '有尚未应用的状态修改',
        ),
      ).toBe(false);
    });
    expect(screen.getByRole('heading', { level: 1, name: '待办任务' })).toBeInTheDocument();
    expect(firstCard.getAttribute('data-pending-status')).toBe('doing');
    expect(secondCard.getAttribute('data-pending-status')).toBe('done');
    expect(await getTask(first.id)).toEqual(originalFirst);
    expect(await getTask(second.id)).toEqual(originalSecond);

    await user.click(screen.getByRole('link', { name: '进行中' }));
    confirm = await findDialog('有尚未应用的状态修改');
    expect(confirm.textContent?.replace(/\s+/g, ' ')).toContain('有 2 项任务状态修改尚未应用');
    await user.click(within(confirm).getByRole('button', { name: /应用修改并离开/ }));
    await screen.findByRole('heading', { level: 1, name: '进行中' });
    expect(screen.queryByRole('dialog', { name: '有尚未应用的状态修改' })).not.toBeInTheDocument();
    expect(await screen.findByText('已应用 2 项状态修改')).toBeInTheDocument();

    const movedFirst = await screen.findByLabelText('任务 待办转进行中');
    expect(movedFirst.className).not.toContain('is-pending');
    expect(movedFirst.getAttribute('data-pending-status')).toBeNull();
    expect(groupHeading(movedFirst)).toBe(labelFor(TODAY, '今天'));
    expect(within(movedFirst).getByRole('button', { name: '状态' }).textContent).toContain(
      '进行中',
    );
    expect(screen.queryByLabelText('任务 待办转已完成')).not.toBeInTheDocument();

    const storedFirst = (await getTask(first.id))!;
    const storedSecond = (await getTask(second.id))!;
    expect(storedFirst).toMatchObject({
      id: first.id,
      title: '待办转进行中',
      description: 'A 的描述',
      note: 'A 的备注',
      planDate: TODAY,
      dueDate: TOMORROW,
      priority: 'high',
      status: 'doing',
      completedAt: null,
    });
    expect(storedSecond).toMatchObject({
      id: second.id,
      title: '待办转已完成',
      description: 'B 的描述',
      planDate: TODAY,
      dueDate: null,
      priority: 'low',
      status: 'done',
    });
    expect(storedSecond.completedAt).not.toBeNull();
    // 除 status / completedAt / updatedAt 这三个允许变化的字段外，其余字段完全保留。
    expect({
      ...storedFirst,
      status: originalFirst.status,
      completedAt: originalFirst.completedAt,
      updatedAt: originalFirst.updatedAt,
    }).toEqual(originalFirst);
    expect({
      ...storedSecond,
      status: originalSecond.status,
      completedAt: originalSecond.completedAt,
      updatedAt: originalSecond.updatedAt,
    }).toEqual(originalSecond);

    await user.click(screen.getByRole('link', { name: '已完成' }));
    await screen.findByRole('heading', { level: 1, name: '已完成任务' });
    const movedSecond = await screen.findByLabelText('任务 待办转已完成');
    expect(movedSecond.className).not.toContain('is-done');
    expect(movedSecond.className).not.toContain('is-pending');
    expect(within(movedSecond).getByRole('button', { name: '状态' }).textContent).toContain(
      '已完成',
    );
    expect(screen.queryByLabelText('任务 待办转进行中')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '有尚未应用的状态修改' })).not.toBeInTheDocument();

    // 模拟重新打开应用：从数据库重新读取，两个任务仍在各自的目标分类。
    view.unmount();
    let reopened = renderApp('/in-progress');
    await screen.findByRole('heading', { level: 1, name: '进行中' });
    expect(await screen.findByLabelText('任务 待办转进行中')).toBeInTheDocument();
    expect(screen.queryByLabelText('任务 待办转已完成')).not.toBeInTheDocument();
    reopened.unmount();
    reopened = renderApp('/completed');
    await screen.findByRole('heading', { level: 1, name: '已完成任务' });
    expect(await screen.findByLabelText('任务 待办转已完成')).toBeInTheDocument();
    expect(screen.queryByLabelText('任务 待办转进行中')).not.toBeInTheDocument();
    reopened.unmount();
  });

  it('仅存在待应用修改时启用 beforeunload 原生保护，撤销后解除，全程不写库', async () => {
    const user = userEvent.setup();
    const task = await createTask({ title: '离开保护任务', planDate: TODAY });
    const original = (await getTask(task.id))!;
    await renderStatus('todo');
    const card = await screen.findByLabelText('任务 离开保护任务');

    expect(fireBeforeUnload()).toBe(false);
    await chooseOption(user, within(card).getByRole('button', { name: '状态' }), '进行中');
    await waitFor(() => expect(card.getAttribute('data-pending-status')).toBe('doing'));
    expect(fireBeforeUnload()).toBe(true);
    expect(await getTask(task.id)).toEqual(original);

    await user.click(within(card).getByRole('button', { name: '撤销' }));
    await waitFor(() => expect(card.getAttribute('data-pending-status')).toBeNull());
    expect(fireBeforeUnload()).toBe(false);
    expect(await getTask(task.id)).toEqual(original);
  });

  it('有暂存时编辑标题与描述并保存：普通字段立即写库，待应用状态和标记仍然保留', async () => {
    const user = userEvent.setup();
    const task = await createTask({
      title: '编辑兼容前',
      description: '原描述',
      planDate: TODAY,
    });
    await renderStatus('todo');
    const card = await screen.findByLabelText('任务 编辑兼容前');
    await chooseOption(user, within(card).getByRole('button', { name: '状态' }), '进行中');
    await waitFor(() => expect(card.getAttribute('data-pending-status')).toBe('doing'));

    await openTaskAction(user, card, '编辑事件');
    const dialog = await findDialog('编辑任务');
    await waitFor(() => expect(selectedFormStatus(dialog)).toBe('进行中'));
    const titleInput = within(dialog).getByLabelText('标题');
    await waitFor(() => expect(titleInput).toHaveValue('编辑兼容前'));
    fireEvent.change(titleInput, { target: { value: '编辑兼容后' } });
    const descriptionInput = dialog.querySelector<HTMLTextAreaElement>('textarea#description');
    if (!descriptionInput) throw new Error('编辑弹窗里没有找到描述输入框');
    fireEvent.change(descriptionInput, { target: { value: '编辑后的描述' } });
    await user.click(within(dialog).getByRole('button', { name: /保\s*存/ }));

    const edited = await screen.findByLabelText('任务 编辑兼容后');
    await waitFor(async () => {
      const stored = await getTask(task.id);
      expect(stored?.title).toBe('编辑兼容后');
      expect(stored?.description).toBe('编辑后的描述');
    });
    const stored = (await getTask(task.id))!;
    expect(stored).toMatchObject({
      title: '编辑兼容后',
      description: '编辑后的描述',
      status: 'todo',
      completedAt: null,
    });
    expect(edited.getAttribute('data-pending-status')).toBe('doing');
    expect(edited.className).toContain('is-pending');
    expect(within(edited).getByText('待办 → 进行中')).toBeInTheDocument();
    expect(within(edited).getByRole('button', { name: '状态' }).textContent).toContain('待办');
  });

  it('在编辑弹窗里改状态也进入同一个待应用队列，不绕过延迟提交', async () => {
    const user = userEvent.setup();
    const task = await createTask({
      title: '编辑改状态前',
      description: '只改普通字段时立即保存',
      planDate: TODAY,
    });
    await renderStatus('todo');
    const card = await screen.findByLabelText('任务 编辑改状态前');
    await openTaskAction(user, card, '编辑事件');
    const dialog = await findDialog('编辑任务');
    await waitFor(() => expect(selectedFormStatus(dialog)).toBe('待办'));
    const titleInput = within(dialog).getByLabelText('标题');
    await waitFor(() => expect(titleInput).toHaveValue('编辑改状态前'));
    fireEvent.change(titleInput, { target: { value: '编辑改状态后' } });
    await chooseFormStatus(user, dialog, '已完成');
    await confirmCompletionDate(user, '2025-03-04');
    expect(selectedFormStatus(dialog)).toBe('已完成');
    await user.click(within(dialog).getByRole('button', { name: /保\s*存/ }));

    const renamed = await screen.findByLabelText('任务 编辑改状态后');
    await waitFor(() => expect(renamed.getAttribute('data-pending-status')).toBe('done'));
    expect(renamed.getAttribute('data-pending-completed-date')).toBe('2025-03-04');
    expect(within(renamed).getByText('完成日期：2025-03-04')).toBeInTheDocument();
    const stored = (await getTask(task.id))!;
    expect(stored).toMatchObject({
      title: '编辑改状态后',
      description: '只改普通字段时立即保存',
      status: 'todo',
      completedAt: null,
    });
    expect(renamed.className).toContain('is-pending');
    expect(within(renamed).getByText('待办 → 已完成')).toBeInTheDocument();
  });

  it('已完成任务暂存为其他状态后编辑普通字段：立即保存标题但保留原完成日期与待应用目标', async () => {
    const user = userEvent.setup();
    const originalDate = '2025-03-04';
    const task = await createTask({
      title: '暂存中仍保留完成日',
      description: '原描述',
      status: 'done',
      completedAt: originalDate,
      planDate: TODAY,
    });
    const original = (await getTask(task.id))!;
    await renderStatus('done');
    const card = await screen.findByLabelText('任务 暂存中仍保留完成日');
    await chooseOption(user, within(card).getByRole('button', { name: '状态' }), '进行中');
    await waitFor(() => expect(card.getAttribute('data-pending-status')).toBe('doing'));
    await openTaskAction(user, card, '编辑事件');
    const dialog = await findDialog('编辑任务');
    await waitFor(() => expect(selectedFormStatus(dialog)).toBe('进行中'));
    const titleInput = within(dialog).getByLabelText('标题');
    await waitFor(() => expect(titleInput).toHaveValue('暂存中仍保留完成日'));
    fireEvent.change(titleInput, { target: { value: '暂存中仍保留完成日-已改' } });
    await user.click(within(dialog).getByRole('button', { name: /保\s*存/ }));

    const renamed = await screen.findByLabelText('任务 暂存中仍保留完成日-已改');
    const stored = (await getTask(task.id))!;
    expect(stored).toEqual({
      ...original,
      title: '暂存中仍保留完成日-已改',
      updatedAt: expect.any(String),
    });
    expect(stored.updatedAt).not.toBe(original.updatedAt);
    expect(stored).toMatchObject({ status: 'done', completedAt: originalDate });
    expect(renamed.getAttribute('data-pending-status')).toBe('doing');
    expect(renamed.getAttribute('data-pending-completed-date')).toBeNull();
    expect(within(renamed).getByText(`完成日期：${originalDate}`)).toBeInTheDocument();
    expect(within(renamed).getByText('已完成 → 进行中')).toBeInTheDocument();
  });

  it('批量提交失败时回滚、保留全部待应用修改并显示错误，不切换页面；恢复后重试可成功', async () => {
    const user = userEvent.setup();
    const first = await createTask({ title: '失败回滚一', planDate: TODAY });
    const second = await createTask({ title: '失败回滚二', planDate: TOMORROW });
    const originalFirst = (await getTask(first.id))!;
    const originalSecond = (await getTask(second.id))!;
    const view = renderApp('/todo');
    await screen.findByRole('heading', { level: 1, name: '待办任务' });
    const firstCard = await screen.findByLabelText('任务 失败回滚一');
    const secondCard = await screen.findByLabelText('任务 失败回滚二');
    await chooseOption(user, within(firstCard).getByRole('button', { name: '状态' }), '进行中');
    await waitFor(() => expect(firstCard.getAttribute('data-pending-status')).toBe('doing'));
    await chooseStatus(user, within(secondCard).getByRole('button', { name: '状态' }), '已完成');
    await waitFor(() => expect(secondCard.getAttribute('data-pending-status')).toBe('done'));

    // 故障注入：让批次第二项在数据库里消失，第一项的更新必须随整批回滚。
    await db.tasks.delete(second.id);
    await waitFor(() => expect(screen.queryByLabelText('任务 失败回滚二')).not.toBeInTheDocument());
    await user.click(screen.getByRole('link', { name: '进行中' }));
    let confirm = await findDialog('有尚未应用的状态修改');
    expect(confirm.textContent?.replace(/\s+/g, ' ')).toContain('有 2 项任务状态修改尚未应用');
    await user.click(within(confirm).getByRole('button', { name: /应用修改并离开/ }));

    expect(
      await screen.findByText(/状态修改未能保存，已保留 2 项待应用修改。/),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: '待办任务' })).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: '有尚未应用的状态修改' })).toBeInTheDocument();
    expect(firstCard.getAttribute('data-pending-status')).toBe('doing');
    expect(firstCard.className).toContain('is-pending');
    expect(await getTask(first.id)).toEqual(originalFirst);
    expect(await getTask(second.id)).toBeUndefined();
    expect(screen.queryByRole('heading', { level: 1, name: '进行中' })).not.toBeInTheDocument();

    // 关闭确认弹窗仍留在本页，队列没有被失败清空。
    await user.click(within(confirm).getByRole('button', { name: /继续留在本页/ }));
    await waitFor(() => {
      expect(
        [...document.querySelectorAll('.ant-modal-title')].some(
          (node) => node.textContent === '有尚未应用的状态修改',
        ),
      ).toBe(false);
    });
    expect(firstCard.getAttribute('data-pending-status')).toBe('doing');

    // 模拟导致失败的数据问题被修复（测试夹具写回同一 id）；两次失败前选择的暂存目标仍在。
    await db.tasks.add(originalSecond);
    const restored = await screen.findByLabelText('任务 失败回滚二');
    expect(restored.getAttribute('data-pending-status')).toBe('done');
    expect(restored.className).toContain('is-pending');
    await user.click(screen.getByRole('link', { name: '进行中' }));
    confirm = await findDialog('有尚未应用的状态修改');
    expect(confirm.textContent?.replace(/\s+/g, ' ')).toContain('有 2 项任务状态修改尚未应用');
    await user.click(within(confirm).getByRole('button', { name: /应用修改并离开/ }));
    await screen.findByRole('heading', { level: 1, name: '进行中' });
    expect(await getTask(first.id)).toMatchObject({ status: 'doing', completedAt: null });
    expect(await getTask(second.id)).toMatchObject({ status: 'done' });
    expect(await getTask(second.id).then((task) => task?.completedAt)).not.toBeNull();
    view.unmount();
  });

  it('已完成卡片展示实际完成日期并保留独立计划日期；历史缺失明确标记未记录', async () => {
    await createTask({
      title: '有完成日的任务',
      status: 'done',
      planDate: '2030-05-01',
      completedAt: '2030-04-28',
    });
    await createTask({
      title: '缺完成日的旧任务',
      status: 'done',
      planDate: null,
      completedAt: null,
    });
    await renderStatus('done');
    const dated = await screen.findByLabelText('任务 有完成日的任务');
    const missing = await screen.findByLabelText('任务 缺完成日的旧任务');

    const shownDate = within(dated).getByText('完成日期：2030-04-28');
    expect(shownDate).toHaveClass('status-task-card__completion');
    expect(dated.getAttribute('data-plan-date')).toBe('2030-05-01');
    // V2.6：不再在卡片状态行放独立的完成日期修改入口，统一走「更多操作 → 编辑事件」。
    expect(within(dated).queryByRole('button', { name: '修改完成日期' })).not.toBeInTheDocument();

    expect(within(missing).getByText('完成日期未记录')).toHaveClass(
      'status-task-card__completion',
      'is-missing',
    );
    expect(missing.getAttribute('data-plan-date')).toBe('');
    expect(within(missing).queryByRole('button', { name: '修改完成日期' })).not.toBeInTheDocument();
  });

  it('待办改已完成时默认今天；取消完成日期不写入数据库也不产生待应用标记', async () => {
    const user = userEvent.setup();
    const task = await createTask({ title: '默认今天取消', planDate: TODAY });
    const original = (await getTask(task.id))!;
    await renderStatus('todo');
    const card = await screen.findByLabelText('任务 默认今天取消');

    await chooseOption(user, within(card).getByRole('button', { name: '状态' }), '已完成');
    const dialog = await findDialog('确认任务完成');
    const input = dialog.querySelector<HTMLInputElement>('input#completion-date-input');
    expect(input?.value).toBe(TODAY);
    await user.click(within(dialog).getByRole('button', { name: /取\s*消/ }));
    await waitFor(() => {
      expect(
        [...document.querySelectorAll('.ant-modal-title')].some(
          (node) => node.textContent === '确认任务完成',
        ),
      ).toBe(false);
    });

    expect(card.getAttribute('data-pending-status')).toBeNull();
    expect(card.className).not.toContain('is-pending');
    expect(await getTask(task.id)).toEqual(original);
  });

  it('可选择过去的实际完成日；立即应用只写本任务的状态与完成日并保留其他字段', async () => {
    const user = userEvent.setup();
    const doneDate = toISODate(addDays(parseISODate(TODAY), -3));
    const task = await createTask({
      title: '补记完成日',
      description: '完成日不应覆盖描述',
      note: '备注保留',
      planDate: TODAY,
      dueDate: TOMORROW,
      priority: 'high',
      status: 'todo',
    });
    const original = (await getTask(task.id))!;
    const view = await renderStatus('todo');
    const card = await screen.findByLabelText('任务 补记完成日');

    await chooseStatus(
      user,
      within(card).getByRole('button', { name: '状态' }),
      '已完成',
      doneDate,
    );
    await waitFor(() => {
      expect(card.getAttribute('data-pending-status')).toBe('done');
      expect(card.getAttribute('data-pending-completed-date')).toBe(doneDate);
    });
    expect(within(card).getByText(`完成日期：${doneDate}`)).toBeInTheDocument();
    expect(await getTask(task.id)).toEqual(original);

    await user.click(within(card).getByRole('button', { name: '立即应用' }));
    await waitFor(() => {
      expect(screen.queryByLabelText('任务 补记完成日')).not.toBeInTheDocument();
    });
    const stored = (await getTask(task.id))!;
    expect(stored).toEqual({
      ...original,
      status: 'done',
      completedAt: doneDate,
      updatedAt: expect.any(String),
    });
    expect(stored.updatedAt).not.toBe(original.updatedAt);
    expect(stored.completedAt).toBe(doneDate);
    expect(stored.description).toBe('完成日不应覆盖描述');
    expect(stored.note).toBe('备注保留');
    expect(stored.planDate).toBe(TODAY);
    expect(stored.dueDate).toBe(TOMORROW);

    view.unmount();
    renderApp('/completed');
    await screen.findByRole('heading', { level: 1, name: '已完成任务' });
    const moved = await screen.findByLabelText('任务 补记完成日');
    expect(within(moved).getByText(`完成日期：${doneDate}`)).toBeInTheDocument();
    expect(within(moved).queryByText('待应用')).not.toBeInTheDocument();
  });

  it('已完成任务可经编辑事件修改实际完成日：弹窗回显旧值，保存后立即应用并显示新值', async () => {
    const user = userEvent.setup();
    const oldDate = '2025-03-04';
    const newDate = '2025-03-10';
    const task = await createTask({
      title: '修订实际完成日',
      status: 'done',
      planDate: null,
      completedAt: oldDate,
    });
    const original = (await getTask(task.id))!;
    await renderStatus('done');
    const card = await screen.findByLabelText('任务 修订实际完成日');
    expect(within(card).getByText(`完成日期：${oldDate}`)).toBeInTheDocument();

    await openTaskAction(user, card, '编辑事件');
    const dialog = await findDialog('编辑任务');
    const input = dialog.querySelector<HTMLInputElement>('input#completedAt');
    expect(input?.value).toBe(oldDate);
    if (!input) throw new Error('编辑任务弹窗里没有找到完成日期输入框');
    await user.click(input);
    fireEvent.mouseDown(input);
    fireEvent.change(input, { target: { value: newDate } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13 });
    await waitFor(() => expect(input.value).toBe(newDate));
    await user.click(within(dialog).getByRole('button', { name: /^保\s*存$/ }));
    await waitFor(() => {
      expect(card.getAttribute('data-pending-completed-date')).toBe(newDate);
    });
    // 编辑事件仍会立即保存普通字段（updatedAt 随之更新），但只改完成日均不得提前写库。
    expect((await getTask(task.id))?.completedAt).toBe(oldDate);
    expect((await getTask(task.id))?.updatedAt).not.toBe(original.updatedAt);
    expect(await getTask(task.id)).toEqual({ ...original, updatedAt: expect.any(String) });
    expect(within(card).getByText(`完成日期：${oldDate} → ${newDate}`)).toBeInTheDocument();

    await user.click(within(card).getByRole('button', { name: '立即应用' }));
    await waitFor(async () => {
      expect((await getTask(task.id))?.completedAt).toBe(newDate);
    });
    await waitFor(() => expect(card.getAttribute('data-pending-status')).toBeNull());
    expect(within(card).getByText(`完成日期：${newDate}`)).toBeInTheDocument();
    expect(await getTask(task.id)).toEqual({
      ...original,
      completedAt: newDate,
      updatedAt: expect.any(String),
    });
  });

  it('已完成改回待办后再选已完成默认今天；撤销保留原完成日，数据库全程未改', async () => {
    const user = userEvent.setup();
    const oldDate = '2025-03-04';
    const task = await createTask({
      title: '重新完成默认今天',
      status: 'done',
      planDate: TODAY,
      completedAt: oldDate,
    });
    const original = (await getTask(task.id))!;
    await renderStatus('done');
    const card = await screen.findByLabelText('任务 重新完成默认今天');
    const statusButton = within(card).getByRole('button', { name: '状态' });

    await chooseOption(user, statusButton, '待办');
    await waitFor(() => expect(card.getAttribute('data-pending-status')).toBe('todo'));
    await chooseOption(user, statusButton, '已完成');
    const dialog = await findDialog('确认任务完成');
    const input = dialog.querySelector<HTMLInputElement>('input#completion-date-input');
    expect(input?.value).toBe(TODAY);
    await user.click(within(dialog).getByRole('button', { name: /确\s*认/ }));
    await waitFor(() => {
      expect(card.getAttribute('data-pending-status')).toBe('done');
      expect(card.getAttribute('data-pending-completed-date')).toBe(TODAY);
    });
    expect(within(card).getByText(`完成日期：${oldDate} → ${TODAY}`)).toBeInTheDocument();
    expect(await getTask(task.id)).toEqual(original);

    await user.click(within(card).getByRole('button', { name: '撤销' }));
    await waitFor(() => expect(card.getAttribute('data-pending-status')).toBeNull());
    expect(card.className).not.toContain('is-pending');
    expect(within(card).getByText(`完成日期：${oldDate}`)).toBeInTheDocument();
    expect(await getTask(task.id)).toEqual(original);
  });

  it('批量应用时每个已完成任务保留各自选择的完成日期', async () => {
    const user = userEvent.setup();
    const first = await createTask({ title: '批量完成甲', planDate: TODAY });
    const second = await createTask({ title: '批量完成乙', planDate: TOMORROW });
    const originalFirst = (await getTask(first.id))!;
    const originalSecond = (await getTask(second.id))!;
    const firstDate = '2025-03-04';
    const secondDate = '2025-03-11';
    const view = renderApp('/todo');
    await screen.findByRole('heading', { level: 1, name: '待办任务' });
    const firstCard = await screen.findByLabelText('任务 批量完成甲');
    const secondCard = await screen.findByLabelText('任务 批量完成乙');

    await chooseStatus(
      user,
      within(firstCard).getByRole('button', { name: '状态' }),
      '已完成',
      firstDate,
    );
    await waitFor(() => expect(firstCard.getAttribute('data-pending-status')).toBe('done'));
    await chooseStatus(
      user,
      within(secondCard).getByRole('button', { name: '状态' }),
      '已完成',
      secondDate,
    );
    await waitFor(() => expect(secondCard.getAttribute('data-pending-status')).toBe('done'));
    expect(await getTask(first.id)).toEqual(originalFirst);
    expect(await getTask(second.id)).toEqual(originalSecond);

    await user.click(screen.getByRole('link', { name: '已完成' }));
    const confirm = await findDialog('有尚未应用的状态修改');
    expect(confirm.textContent?.replace(/\s+/g, ' ')).toContain('有 2 项任务状态修改尚未应用');
    await user.click(within(confirm).getByRole('button', { name: /应用修改并离开/ }));
    await screen.findByRole('heading', { level: 1, name: '已完成任务' });

    expect(await getTask(first.id)).toEqual({
      ...originalFirst,
      status: 'done',
      completedAt: firstDate,
      updatedAt: expect.any(String),
    });
    expect(await getTask(second.id)).toEqual({
      ...originalSecond,
      status: 'done',
      completedAt: secondDate,
      updatedAt: expect.any(String),
    });
    const shownFirst = await screen.findByLabelText('任务 批量完成甲');
    const shownSecond = await screen.findByLabelText('任务 批量完成乙');
    expect(within(shownFirst).getByText(`完成日期：${firstDate}`)).toBeInTheDocument();
    expect(within(shownSecond).getByText(`完成日期：${secondDate}`)).toBeInTheDocument();
    expect(shownFirst.getAttribute('data-pending-status')).toBeNull();
    expect(shownSecond.getAttribute('data-pending-status')).toBeNull();
    view.unmount();
  });

  it('立即应用只提交本任务：失败保留队列可重试，同页其他暂存不受影响', async () => {
    const user = userEvent.setup();
    const first = await createTask({ title: '单项失败甲', planDate: TODAY });
    const second = await createTask({ title: '单项保留乙', planDate: TOMORROW });
    const originalFirst = (await getTask(first.id))!;
    const originalSecond = (await getTask(second.id))!;
    const view = await renderStatus('todo');
    const firstCard = await screen.findByLabelText('任务 单项失败甲');
    const secondCard = await screen.findByLabelText('任务 单项保留乙');
    await chooseOption(user, within(firstCard).getByRole('button', { name: '状态' }), '进行中');
    await chooseOption(user, within(secondCard).getByRole('button', { name: '状态' }), '进行中');
    await waitFor(() => {
      expect(firstCard.getAttribute('data-pending-status')).toBe('doing');
      expect(secondCard.getAttribute('data-pending-status')).toBe('doing');
    });

    const putSpy = vi.spyOn(db.tasks, 'put').mockRejectedValueOnce(new Error('模拟写入失败'));
    await user.click(within(firstCard).getByRole('button', { name: '立即应用' }));
    expect(
      await screen.findByText(/状态修改未能保存，已保留待应用修改。模拟写入失败/),
    ).toBeInTheDocument();
    putSpy.mockRestore();
    expect(firstCard.getAttribute('data-pending-status')).toBe('doing');
    expect(firstCard.className).toContain('is-pending');
    expect(secondCard.getAttribute('data-pending-status')).toBe('doing');
    expect(await getTask(first.id)).toEqual(originalFirst);
    expect(await getTask(second.id)).toEqual(originalSecond);
    expect(screen.getByRole('heading', { level: 1, name: '待办任务' })).toBeInTheDocument();

    await user.click(within(firstCard).getByRole('button', { name: '立即应用' }));
    await waitFor(() => {
      expect(screen.queryByLabelText('任务 单项失败甲')).not.toBeInTheDocument();
    });
    expect((await getTask(first.id))?.status).toBe('doing');
    expect((await getTask(first.id))?.completedAt).toBeNull();
    expect(await getTask(second.id)).toEqual(originalSecond);
    expect(secondCard.getAttribute('data-pending-status')).toBe('doing');
    expect(secondCard.className).toContain('is-pending');
    expect(screen.queryByRole('dialog', { name: '有尚未应用的状态修改' })).not.toBeInTheDocument();
    view.unmount();
  });

  it('有暂存时删除只清本任务队列并软删除，不提交它的目标状态，也不阻断后页导航', async () => {
    const user = userEvent.setup();
    const task = await createTask({
      title: '带暂存删除',
      description: '删除保留原字段',
      planDate: TODAY,
    });
    const original = (await getTask(task.id))!;
    const view = renderApp('/todo');
    await screen.findByRole('heading', { level: 1, name: '待办任务' });
    const card = await screen.findByLabelText('任务 带暂存删除');
    await chooseOption(user, within(card).getByRole('button', { name: '状态' }), '进行中');
    await waitFor(() => expect(card.getAttribute('data-pending-status')).toBe('doing'));

    await openTaskAction(user, card, '删除事件');
    const confirm = await findDialog('删除事件？');
    await user.click(within(confirm).getByRole('button', { name: /删\s*除/ }));
    await waitFor(() => {
      expect(screen.queryByLabelText('任务 带暂存删除')).not.toBeInTheDocument();
    });
    const deleted = (await getTask(task.id))!;
    expect(deleted.deletedAt).not.toBeNull();
    expect(deleted).toMatchObject({
      status: 'todo',
      completedAt: null,
      description: '删除保留原字段',
      planDate: TODAY,
    });
    expect(deleted.title).toBe(original.title);

    await user.click(screen.getByRole('link', { name: '进行中' }));
    await screen.findByRole('heading', { level: 1, name: '进行中' });
    expect(screen.queryByRole('dialog', { name: '有尚未应用的状态修改' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('任务 带暂存删除')).not.toBeInTheDocument();
    expect((await getTask(task.id))?.status).toBe('todo');
    view.unmount();
  });

  it('暂存后删除失败：保留任务、原状态与待应用队列，恢复后重试可删除', async () => {
    const user = userEvent.setup();
    const task = await createTask({ title: '删除失败保留', planDate: TODAY });
    const original = (await getTask(task.id))!;
    const view = renderApp('/todo');
    await screen.findByRole('heading', { level: 1, name: '待办任务' });
    const card = await screen.findByLabelText('任务 删除失败保留');
    await chooseOption(user, within(card).getByRole('button', { name: '状态' }), '进行中');
    await waitFor(() => expect(card.getAttribute('data-pending-status')).toBe('doing'));

    await openTaskAction(user, card, '删除事件');
    let confirm = await findDialog('删除事件？');
    const bulkPutSpy = vi
      .spyOn(db.tasks, 'bulkPut')
      .mockRejectedValueOnce(new Error('模拟删除失败'));
    await user.click(within(confirm).getByRole('button', { name: /删\s*除/ }));
    expect(await screen.findByText('模拟删除失败')).toBeInTheDocument();
    bulkPutSpy.mockRestore();
    expect(await getTask(task.id)).toEqual(original);
    expect(card.getAttribute('data-pending-status')).toBe('doing');
    expect(card.className).toContain('is-pending');
    expect(within(card).getByText('待办 → 进行中')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '删除事件？' })).not.toBeInTheDocument();
    });
    await openTaskAction(user, card, '删除事件');
    confirm = await findDialog('删除事件？');
    expect(confirm).toBeInTheDocument();

    await user.click(within(confirm).getByRole('button', { name: /删\s*除/ }));
    await waitFor(() => {
      expect(screen.queryByLabelText('任务 删除失败保留')).not.toBeInTheDocument();
    });
    const deleted = (await getTask(task.id))!;
    expect(deleted.deletedAt).not.toBeNull();
    expect(deleted.status).toBe('todo');
    expect(deleted.completedAt).toBeNull();
    await user.click(screen.getByRole('link', { name: '进行中' }));
    await screen.findByRole('heading', { level: 1, name: '进行中' });
    expect(screen.queryByRole('dialog', { name: '有尚未应用的状态修改' })).not.toBeInTheDocument();
    view.unmount();
  });

  it('待办到期被自动开始后实时离开待办页，悬空的完成暂存一并清除', async () => {
    const user = userEvent.setup();
    const task = await createTask({ title: '到期自动开始', planDate: TODAY });
    const view = await renderStatus('todo');
    const card = await screen.findByLabelText('任务 到期自动开始');
    await chooseStatus(user, within(card).getByRole('button', { name: '状态' }), '已完成');
    await waitFor(() => expect(card.getAttribute('data-pending-status')).toBe('done'));
    expect((await getTask(task.id))?.status).toBe('todo');

    const promoted = await autoStartDueTodoTasks();
    expect(promoted.map((item) => item.id)).toEqual([task.id]);
    await waitFor(() => {
      expect(screen.queryByLabelText('任务 到期自动开始')).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(fireBeforeUnload()).toBe(false);
    });
    expect((await getTask(task.id))?.status).toBe('doing');
    expect((await getTask(task.id))?.completedAt).toBeNull();
    expect(screen.queryByRole('dialog', { name: '有尚未应用的状态修改' })).not.toBeInTheDocument();

    view.unmount();
    await renderStatus('doing');
    expect(await screen.findByLabelText('任务 到期自动开始')).toBeInTheDocument();
  });
});
