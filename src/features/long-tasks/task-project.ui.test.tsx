import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '@/db/db';
import { toISODate } from '@/lib/period';
import { createTask } from '@/repositories/tasks';
import {
  createLongTask,
  purge,
  restore,
  softDelete,
  updateLongTaskInfoById,
} from '@/services/long-tasks/service';
import { listTasksByStatus } from '@/services/tasks/service';
import { renderApp, resetAppDatabase } from '@/test/app';

const TODAY = toISODate(new Date());

beforeEach(async () => {
  await resetAppDatabase();
});

async function seedLongTask(title: string): Promise<string> {
  const { id } = await createLongTask({
    title,
    startDate: TODAY,
    spec: { kind: 'daily' },
  });
  return id;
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

function projectInput(dialog: HTMLElement): HTMLInputElement {
  const input = dialog.querySelector<HTMLInputElement>('input#longTaskId');
  if (!input) throw new Error('编辑弹窗里没有找到所属项目选择器');
  return input;
}

function selectedProject(dialog: HTMLElement): string | null {
  return (
    projectInput(dialog)
      .closest('.ant-select')
      ?.querySelector<HTMLElement>('.ant-select-selection-item')
      ?.getAttribute('title') ?? null
  );
}

function visibleProjectOptions(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>(
      '.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option',
    ),
  ];
}

async function openTaskEdit(
  user: ReturnType<typeof userEvent.setup>,
  card: HTMLElement,
): Promise<void> {
  await user.click(within(card).getByRole('button', { name: '更多操作' }));
  const editItem = await waitFor(() => {
    const item = [
      ...document.querySelectorAll<HTMLElement>(
        '.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item',
      ),
    ].find((node) => (node.textContent ?? '').replace(/\s+/g, '') === '编辑事件');
    if (!item) throw new Error('未找到「编辑事件」菜单项');
    return item;
  });
  await user.click(editItem);
}

async function chooseProject(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
  title: string,
): Promise<void> {
  await user.click(projectInput(dialog));
  const option = await waitFor(() => {
    const found = visibleProjectOptions().find((item) => item.getAttribute('title') === title);
    if (!found) throw new Error(`未找到长期任务选项：${title}`);
    return found;
  });
  await user.click(option);
}

describe('每日任务所属项目的表单与卡片', () => {
  it('新建时可搜索并关联现有长期任务，只保存 id 且不新增长期任务', async () => {
    const first = await seedLongTask('长期项目甲');
    const second = await seedLongTask('长期项目乙');
    const user = userEvent.setup();
    renderApp('/todo');
    await screen.findByRole('heading', { level: 1, name: '待办任务' });
    await user.click(screen.getByRole('button', { name: '快速新建任务' }));
    const dialog = await findDialog('新建任务');

    const input = projectInput(dialog);
    const selector = input.closest('.ant-select')?.querySelector('.ant-select-selector');
    if (!selector) throw new Error('所属项目选择器没有触发器');
    fireEvent.mouseDown(selector);
    await waitFor(() => expect(visibleProjectOptions()).toHaveLength(2));
    fireEvent.change(input, { target: { value: '乙' } });
    await waitFor(() => {
      const titles = visibleProjectOptions().map((item) => item.getAttribute('title'));
      expect(titles).toEqual(['长期项目乙']);
    });
    await user.click(visibleProjectOptions()[0]!);
    expect(selectedProject(dialog)).toBe('长期项目乙');
    expect(first).not.toBe(second);

    await user.type(within(dialog).getByLabelText('标题'), '关联乙的每日任务');
    await user.click(within(dialog).getByRole('button', { name: /保\s*存/ }));
    await waitFor(async () => {
      const stored = await listTasksByStatus('todo');
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        title: '关联乙的每日任务',
        longTaskId: second,
      });
    });
    expect(await db.longTasks.count()).toBe(2);
    const card = await screen.findByLabelText('任务 关联乙的每日任务');
    expect(within(card).getByText('项目：长期项目乙')).toBeInTheDocument();
  });

  it('不选择项目也能正常创建，卡片不显示空白项目标签', async () => {
    await seedLongTask('可选项目');
    const user = userEvent.setup();
    renderApp('/todo');
    await screen.findByRole('heading', { level: 1, name: '待办任务' });
    await user.click(screen.getByRole('button', { name: '快速新建任务' }));
    const dialog = await findDialog('新建任务');
    await waitFor(() => expect(projectInput(dialog)).toBeInTheDocument());
    await user.type(within(dialog).getByLabelText('标题'), '无所属项目的任务');
    expect(selectedProject(dialog)).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: /保\s*存/ }));
    await waitFor(async () => {
      expect(await listTasksByStatus('todo')).toMatchObject([
        { title: '无所属项目的任务', longTaskId: null },
      ]);
    });
    const card = await screen.findByLabelText('任务 无所属项目的任务');
    expect(card.querySelector('.status-task-card__project')).toBeNull();
  });

  // 该用例包含三轮弹窗、下拉选择与异步落库，并发跑全量时可能超过默认 30 秒预算。
  it('编辑时可回显、替换和清除所属项目，长期任务本身保持不变', async () => {
    const first = await seedLongTask('项目甲');
    const second = await seedLongTask('项目乙');
    const task = await createTask({
      title: '可编辑关联的任务',
      longTaskId: first,
      planDate: TODAY,
    });
    const user = userEvent.setup();
    renderApp('/todo');
    await screen.findByRole('heading', { level: 1, name: '待办任务' });
    let card = await screen.findByLabelText('任务 可编辑关联的任务');
    await waitFor(() => expect(within(card).getByText('项目：项目甲')).toBeInTheDocument());

    await openTaskEdit(user, card);
    let dialog = await findDialog('编辑任务');
    await waitFor(() => expect(selectedProject(dialog)).toBe('项目甲'));
    await chooseProject(user, dialog, '项目乙');
    expect(selectedProject(dialog)).toBe('项目乙');
    await user.click(within(dialog).getByRole('button', { name: /保\s*存/ }));
    await waitFor(async () => {
      expect((await db.tasks.get(task.id))?.longTaskId).toBe(second);
    });
    card = await screen.findByLabelText('任务 可编辑关联的任务');
    await waitFor(() => expect(within(card).getByText('项目：项目乙')).toBeInTheDocument());

    await openTaskEdit(user, card);
    dialog = await findDialog('编辑任务');
    await waitFor(() => expect(selectedProject(dialog)).toBe('项目乙'));
    const clear = dialog.querySelector<HTMLElement>('.ant-select-clear');
    if (!clear) throw new Error('所属项目选择器没有清除按钮');
    fireEvent.mouseDown(clear);
    await waitFor(() => expect(selectedProject(dialog)).toBeNull());
    await user.click(within(dialog).getByRole('button', { name: /保\s*存/ }));
    await waitFor(async () => {
      expect((await db.tasks.get(task.id))?.longTaskId).toBeNull();
    });
    card = await screen.findByLabelText('任务 可编辑关联的任务');
    await waitFor(() => expect(card.querySelector('.status-task-card__project')).toBeNull());
    expect(await db.longTasks.count()).toBe(2);
  }, 60_000);

  it('每日日程卡片跟随长期任务改名，软删除隐藏、恢复重现、彻底删除后清除关联', async () => {
    const longTaskId = await seedLongTask('项目最初名');
    const task = await createTask({
      title: '同步项目名称的每日任务',
      longTaskId,
      planDate: TODAY,
    });
    renderApp('/daily');
    await screen.findByRole('heading', { level: 1, name: '每日日程' });
    const getCard = () => screen.getByLabelText('任务 同步项目名称的每日任务');
    await waitFor(() => {
      expect(within(getCard()).getByText('项目：项目最初名')).toBeInTheDocument();
    });

    let longTask = (await db.longTasks.get(longTaskId))!;
    longTask = await updateLongTaskInfoById(longTaskId, {
      patch: { title: '项目最新名' },
      expectedUpdatedAt: longTask.updatedAt,
    });
    await waitFor(() => {
      expect(within(getCard()).getByText('项目：项目最新名')).toBeInTheDocument();
      expect(within(getCard()).queryByText('项目：项目最初名')).toBeNull();
    });

    longTask = await softDelete(longTaskId, { expectedUpdatedAt: longTask.updatedAt });
    await waitFor(() => {
      expect(within(getCard()).getByText('所属项目已删除')).toBeInTheDocument();
      expect(within(getCard()).queryByText('项目：项目最新名')).toBeNull();
    });
    expect((await db.tasks.get(task.id))?.longTaskId).toBe(longTaskId);

    longTask = await restore(longTaskId, { expectedUpdatedAt: longTask.updatedAt });
    await waitFor(() => {
      expect(within(getCard()).getByText('项目：项目最新名')).toBeInTheDocument();
    });

    await purge(longTaskId, { expectedUpdatedAt: longTask.updatedAt });
    await waitFor(() => {
      expect(getCard().querySelector('.task-row__project')).toBeNull();
    });
    expect(await db.tasks.get(task.id)).toMatchObject({
      title: '同步项目名称的每日任务',
      longTaskId: null,
    });
  });
});
