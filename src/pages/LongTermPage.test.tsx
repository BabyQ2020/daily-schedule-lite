import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '@/db/db';
import type { LongTask } from '@/domain/long-task';
import { toISODate } from '@/lib/period';
import { LongTermPage } from '@/pages/LongTermPage';
import { renderWithProviders, resetAppDatabase } from '@/test/app';

const TODAY = toISODate(new Date());

beforeEach(async () => {
  await resetAppDatabase();
});

async function renderLongTerm() {
  const result = renderWithProviders(<LongTermPage />, { route: '/long-term' });
  await screen.findByRole('heading', { level: 1, name: '项目' });
  await screen.findByRole('button', { name: '新建项目' });
  // 项目数据来自异步的 IndexedDB 查询；并发跑整套测试时，给加载态留出完成时间。
  await waitFor(() => expect(document.querySelector('.lifecycle-panel.is-loading')).toBeNull());
  return result;
}

type User = ReturnType<typeof userEvent.setup>;

function visibleMenuItems(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>(
      '.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item',
    ),
  ];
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

async function chooseVisibleMenu(user: User, trigger: HTMLElement, label: string) {
  await user.click(trigger);
  const item = await waitFor(() => {
    const found = visibleMenuItems().find((node) => (node.textContent ?? '').includes(label));
    if (!found) throw new Error(`未找到菜单项：${label}`);
    return found;
  });
  await user.click(item);
}

async function seedProject(overrides: Partial<LongTask> & { id: string; title: string }) {
  const task: LongTask = {
    description: '',
    note: '',
    priority: 'medium',
    startDate: '2026-01-01',
    endDate: null,
    endCondition: { type: 'never' },
    tags: [],
    events: [],
    deletedAt: null,
    archivedAt: null,
    createdAt: '2026-01-01T09:30:00.000Z',
    updatedAt: '2026-01-01T09:30:00.000Z',
    lifecycle: 'research',
    endedAt: null,
    ...overrides,
  };
  await db.longTasks.add(task);
  return task;
}

describe('项目页（V3.0 简化生命周期面板）', () => {
  it('页面只有一个「项目」一级标题，不再展示旧重复规则界面', async () => {
    await renderLongTerm();
    expect(screen.getAllByRole('heading', { level: 1, name: '项目' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: '新建长期任务' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新建项目' })).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.getByText('还没有项目，从一条预研想法开始吧。')).toBeInTheDocument();
  });

  it('新建默认为预研，只保存项目字段，不创建规则版本或未来重复任务', async () => {
    const user = userEvent.setup();
    await renderLongTerm();

    await user.click(screen.getByRole('button', { name: '新建项目' }));
    const dialog = await findDialog('新建项目');
    await user.type(within(dialog).getByLabelText('标题'), '个人知识库');
    await user.type(within(dialog).getByLabelText('描述'), '第一行\n第二行');
    expect(within(dialog).queryByLabelText('备注')).not.toBeInTheDocument();
    const description = within(dialog).getByLabelText('描述') as HTMLTextAreaElement;
    expect(description.rows).toBe(4);
    await user.click(within(dialog).getByRole('button', { name: /^保\s*存$/ }));

    const card = await screen.findByLabelText('项目 个人知识库');
    expect(card.getAttribute('data-lifecycle')).toBe('research');
    expect(within(card).getByText('预研')).toBeInTheDocument();
    expect(within(card).getByText('第一行 第二行')).toBeInTheDocument();
    expect(within(card).queryByText(/备注/)).not.toBeInTheDocument();
    expect(card.querySelector('.long-card__rule')).toBeNull();
    expect(card.querySelectorAll('.long-card__chip')).toHaveLength(0);

    const [stored] = await db.longTasks.toArray();
    expect(stored?.lifecycle).toBe('research');
    expect(stored?.endedAt).toBeNull();
    expect(toISODate(new Date(stored?.createdAt ?? ''))).toBe(TODAY);
    expect(await db.longTaskRuleVersions.count()).toBe(0);
    expect(await db.tasks.count()).toBe(0);
  });

  it('标题为空时不创建记录', async () => {
    const user = userEvent.setup();
    await renderLongTerm();
    await user.click(screen.getByRole('button', { name: '新建项目' }));
    const dialog = await findDialog('新建项目');
    await user.click(within(dialog).getByRole('button', { name: /^保\s*存$/ }));
    expect(await screen.findByText('请输入项目名称。')).toBeInTheDocument();
    expect(await db.longTasks.count()).toBe(0);
  });

  it('轻点状态即可从预研切到启用；切到结束需确认，取消不改数据', async () => {
    const user = userEvent.setup();
    const seeded = await seedProject({ id: 'p-status', title: '可切换状态的项目' });
    await renderLongTerm();
    const card = await screen.findByLabelText('项目 可切换状态的项目');

    await chooseVisibleMenu(user, within(card).getByRole('button', { name: '项目状态' }), '启用');
    await waitFor(async () => {
      expect((await db.longTasks.get(seeded.id))?.lifecycle).toBe('active');
      expect(card.getAttribute('data-lifecycle')).toBe('active');
    });
    expect((await db.longTasks.get(seeded.id))?.endedAt).toBeNull();
    const beforeEnd = (await db.longTasks.get(seeded.id))!;

    await chooseVisibleMenu(user, within(card).getByRole('button', { name: '项目状态' }), '结束');
    const dialog = await findDialog('确认结束项目');
    expect(dialog.querySelector<HTMLInputElement>('input#lifecycle-date-input')?.value).toBe(TODAY);
    await user.click(within(dialog).getByRole('button', { name: /取\s*消/ }));
    await waitFor(() => {
      expect(
        [...document.querySelectorAll('.ant-modal-title')].some(
          (node) => node.textContent === '确认结束项目',
        ),
      ).toBe(false);
    });
    expect(await db.longTasks.get(seeded.id)).toEqual(beforeEnd);
    expect(card.getAttribute('data-lifecycle')).toBe('active');

    await chooseVisibleMenu(user, within(card).getByRole('button', { name: '项目状态' }), '结束');
    const confirm = await findDialog('确认结束项目');
    await user.click(within(confirm).getByRole('button', { name: /确\s*认/ }));
    await waitFor(async () => {
      expect((await db.longTasks.get(seeded.id))?.lifecycle).toBe('ended');
      expect((await db.longTasks.get(seeded.id))?.endedAt).toBe(TODAY);
      expect(card.getAttribute('data-lifecycle')).toBe('ended');
    });
    return;
  });

  it('折叠区域不再展示未来日期单次编辑，卡片只保留项目四类编辑入口', async () => {
    const user = userEvent.setup();
    const seeded = await seedProject({
      id: 'p-quick',
      title: '快速编辑项目',
      description: '旧描述',
      note: '旧备注',
      lifecycle: 'active',
    });
    await renderLongTerm();
    const card = await screen.findByLabelText('项目 快速编辑项目');
    expect(within(card).queryByRole('button', { name: /^\d{2}-\d{2}$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '上移' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '下移' })).not.toBeInTheDocument();

    await user.click(within(card).getByRole('textbox', { name: '项目标题' }));
    const titleInput = within(card).getByLabelText('项目标题');
    await user.clear(titleInput);
    await user.type(titleInput, '快速编辑项目（改名）');
    await user.keyboard('{Enter}');
    await waitFor(async () => {
      expect((await db.longTasks.get(seeded.id))?.title).toBe('快速编辑项目（改名）');
    });
    expect(await screen.findByLabelText('项目 快速编辑项目（改名）')).toBeInTheDocument();

    await user.click(within(card).getByRole('button', { name: '项目优先级' }));
    const option = await waitFor(() => {
      const found = visibleMenuItems().find((node) => node.textContent === 'L1 高');
      if (!found) throw new Error('未找到优先级菜单项');
      return found;
    });
    await user.click(option);
    await waitFor(async () => {
      expect((await db.longTasks.get(seeded.id))?.priority).toBe('urgent');
    });
  });

  it('完整编辑弹窗回显项目字段；保存标题、描述和优先级并保留创建日期', async () => {
    const user = userEvent.setup();
    const seeded = await seedProject({
      id: 'p-edit',
      title: '完整编辑项目',
      description: '原描述',
      note: '原备注',
      priority: 'low',
      lifecycle: 'active',
      createdAt: '2026-01-15T09:30:45.000Z',
      updatedAt: '2026-01-15T09:30:45.000Z',
    });
    await renderLongTerm();
    const card = await screen.findByLabelText('项目 完整编辑项目');
    await chooseVisibleMenu(
      user,
      within(card).getByRole('button', { name: '更多操作' }),
      '编辑事件',
    );
    const dialog = await findDialog('编辑项目');
    expect(within(dialog).getByLabelText('标题')).toHaveValue('完整编辑项目');
    expect(within(dialog).getByLabelText('描述')).toHaveValue('原描述');
    expect(within(dialog).queryByLabelText('备注')).not.toBeInTheDocument();
    expect(dialog.querySelector<HTMLInputElement>('input#lifecycle-form-created')?.value).toBe(
      '2026-01-15',
    );
    expect(
      dialog.querySelector('#lifecycle-form-status')?.closest('.ant-select')?.textContent,
    ).toContain('启用');

    await user.clear(within(dialog).getByLabelText('标题'));
    await user.type(within(dialog).getByLabelText('标题'), '完整编辑项目（已保存）');
    await user.clear(within(dialog).getByLabelText('描述'));
    await user.type(within(dialog).getByLabelText('描述'), '更新后的多行描述');
    await user.click(dialog.querySelector<HTMLInputElement>('input#lifecycle-form-priority')!);
    const priorityOption = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option[title="L2 中"]',
      );
      if (!found) throw new Error('未找到优先级选项');
      return found;
    });
    await user.click(priorityOption);
    await user.click(within(dialog).getByRole('button', { name: /^保\s*存$/ }));

    await waitFor(async () => {
      const stored = await db.longTasks.get(seeded.id);
      expect(stored).toMatchObject({
        title: '完整编辑项目（已保存）',
        description: '更新后的多行描述',
        note: '原备注',
        lifecycle: 'active',
        priority: 'medium',
        endedAt: null,
      });
      expect(toISODate(new Date(stored!.createdAt))).toBe('2026-01-15');
      expect(stored!.createdAt).toContain('T09:30:45');
    });
    expect(await screen.findByLabelText('项目 完整编辑项目（已保存）')).toBeInTheDocument();
    expect(await db.longTaskRuleVersions.count()).toBe(0);
  });

  it('默认顺序为启用、预研、结束；V3 不再提供筛选与计数', async () => {
    await seedProject({
      id: 'p-research',
      title: '预研中的项目',
      lifecycle: 'research',
      updatedAt: '2026-01-04T00:00:00.000Z',
    });
    await seedProject({
      id: 'p-active',
      title: '正在推进的项目',
      lifecycle: 'active',
      updatedAt: '2026-01-03T00:00:00.000Z',
    });
    await seedProject({
      id: 'p-ended',
      title: '已经收尾的项目',
      lifecycle: 'ended',
      endedAt: TODAY,
      updatedAt: '2026-01-02T00:00:00.000Z',
    });
    await renderLongTerm();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    const order = () =>
      [...document.querySelectorAll('.lifecycle-card')].map((node) =>
        node.getAttribute('aria-label'),
      );
    expect(order()).toEqual(['项目 正在推进的项目', '项目 预研中的项目', '项目 已经收尾的项目']);

    await waitFor(() => expect(order()).toHaveLength(3));
  });

  it('历史缺少 lifecycle 的记录在展示时映射预研，原有规则字段和规则表数据不作改写', async () => {
    const seeded = await seedProject({
      id: 'p-legacy',
      title: '历史长期任务',
      lifecycle: undefined,
      // V2.2–V2.5 的暂停事件在旧界面表示“预研”；没有新字段时必须沿用这一语义。
      events: [
        {
          id: 'legacy-paused',
          type: 'paused',
          date: '2026-01-02',
          note: null,
          createdAt: '2026-01-02T00:00:00.000Z',
        },
      ],
    });
    await db.longTaskRuleVersions.add({
      id: 'legacy-rule',
      taskId: seeded.id,
      versionNo: 1,
      effectiveFrom: '2026-01-01',
      spec: { kind: 'daily' },
      changeNote: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    await renderLongTerm();
    const card = await screen.findByLabelText('项目 历史长期任务');
    expect(card.getAttribute('data-legacy-lifecycle')).toBe('true');
    expect(card.getAttribute('data-lifecycle')).toBe('research');
    expect((await db.longTasks.get(seeded.id))?.lifecycle).toBeUndefined();
    expect((await db.longTaskRuleVersions.get('legacy-rule'))?.spec).toEqual({ kind: 'daily' });
  });

  it('删除项目确认后进入回收站（软删除），不物理删除，也不影响规则表与普通任务', async () => {
    const user = userEvent.setup();
    const seeded = await seedProject({ id: 'p-delete', title: '待删除项目' });
    await db.tasks.add({
      id: 'linked-task',
      title: '关联项目任务',
      description: '',
      projectId: null,
      longTaskId: seeded.id,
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
    });
    await renderLongTerm();
    const card = await screen.findByLabelText('项目 待删除项目');
    await chooseVisibleMenu(
      user,
      within(card).getByRole('button', { name: '更多操作' }),
      '删除事件',
    );
    const dialog = await findDialog('删除事件？');
    expect(dialog.textContent).toContain('待删除项目');
    await user.click(within(dialog).getByRole('button', { name: /删\s*除/ }));
    await waitFor(async () => {
      expect((await db.longTasks.get(seeded.id))?.deletedAt).not.toBeNull();
    });
    await waitFor(() => {
      expect(screen.queryByLabelText('项目 待删除项目')).not.toBeInTheDocument();
    });
    expect(await db.tasks.get('linked-task')).toMatchObject({ longTaskId: seeded.id });
  });
});
