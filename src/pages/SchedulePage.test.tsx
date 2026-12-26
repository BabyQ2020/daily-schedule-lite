import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { addDays, parseISODate, toISODate } from '@/lib/period';
import { SchedulePage } from '@/pages/SchedulePage';
import { createTask, queryTasks } from '@/services/tasks/service';
import { renderWithProviders, resetAppDatabase } from '@/test/app';

const TODAY = toISODate(new Date());

function shift(date: string, days: number): string {
  return toISODate(addDays(parseISODate(date), days));
}

beforeEach(async () => {
  await resetAppDatabase();
});

async function renderSchedule() {
  const result = renderWithProviders(<SchedulePage />, { route: '/' });
  // 周条先出现，按天分组要等 IndexedDB 查询返回后才渲染；今天即使没有任务也始终保留。
  await screen.findByRole('navigation', { name: '选择日期' });
  await waitFor(() => {
    expect(document.querySelectorAll('.day-group').length).toBeGreaterThan(0);
  });
  return result;
}

function visibleDates(): string[] {
  return [...document.querySelectorAll<HTMLElement>('.day-group')].flatMap((group) =>
    group.dataset.date ? [group.dataset.date] : [],
  );
}

function todaysGroup(): HTMLElement {
  const group = document.querySelector<HTMLElement>(`[data-date="${TODAY}"]`);
  if (!group) throw new Error(`没有找到 ${TODAY} 的日程分组`);
  return group;
}

describe('日程页', () => {
  it('周条显示 7 天并标出今天', async () => {
    await renderSchedule();
    const strip = screen.getByRole('navigation', { name: '选择日期' });
    const days = within(strip).getAllByRole('button');
    expect(days).toHaveLength(7);
    expect(within(strip).getByRole('button', { name: /（今天）/ })).toBeInTheDocument();
  });

  it('任务按表格列展示标题、详情、优先级、状态与截止时间；V3 不再展示备注', async () => {
    await createTask({
      title: 'EA电路设计',
      description: '结构分析，表达式计算',
      note: '较为复杂',
      priority: 'medium',
      dueDate: TODAY,
      planDate: TODAY,
    });
    await renderSchedule();

    for (const label of ['标题', '详情', '优先级', '状态', '截止时间']) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
    expect(screen.queryByText('备注')).not.toBeInTheDocument();
    expect(screen.queryByText('标签')).not.toBeInTheDocument();

    const row = await within(todaysGroup()).findByLabelText('任务 EA电路设计');
    expect(within(row).getByText('L2')).toBeInTheDocument();
    expect(within(row).getByText('待办')).toBeInTheDocument();
    expect(within(row).getByText('结构分析，表达式计算')).toBeInTheDocument();
    expect(within(row).getByText('EA电路设计')).toBeInTheDocument();
    expect(within(row).queryByDisplayValue('较为复杂')).not.toBeInTheDocument();
    expect(within(row).queryByText('较为复杂')).not.toBeInTheDocument();
    expect(within(row).getByDisplayValue(TODAY)).toBeInTheDocument();
  });

  it('空日期默认隐藏，只保留今天和有任务的日期；顶部周条仍为七天', async () => {
    const withTask = shift(TODAY, 2);
    const earlierTask = shift(TODAY, -2);
    await createTask({ title: '后天的任务', planDate: withTask });
    await createTask({ title: '前天的任务', planDate: earlierTask });
    await renderSchedule();

    expect(visibleDates()).toEqual([earlierTask, TODAY, withTask]);
    expect(
      within(todaysGroup()).getByPlaceholderText('+ 添加一件事，回车保存'),
    ).toBeInTheDocument();
    const strip = screen.getByRole('navigation', { name: '选择日期' });
    expect(within(strip).getAllByRole('button')).toHaveLength(7);
  });

  it('点击空日期才显示，切回今天后再次隐藏；重新选择后可直接新增任务', async () => {
    const user = userEvent.setup();
    await renderSchedule();
    const strip = screen.getByRole('navigation', { name: '选择日期' });
    const emptyChip = within(strip)
      .getAllByRole('button')
      .find((button) => !button.getAttribute('aria-label')?.includes('（今天）'));
    if (!emptyChip) throw new Error('周条里没有非今天的日期');
    const emptyDate = emptyChip.getAttribute('aria-label')?.slice(0, 10) ?? '';

    expect(document.querySelector(`[data-date="${emptyDate}"]`)).not.toBeInTheDocument();
    await user.click(emptyChip);
    await waitFor(() => {
      expect(document.querySelector(`[data-date="${emptyDate}"]`)).toBeInTheDocument();
    });
    expect(visibleDates()).toContain(emptyDate);
    expect(within(strip).getAllByRole('button')).toHaveLength(7);

    await user.click(within(strip).getByRole('button', { name: /（今天）/ }));
    await waitFor(() => {
      expect(document.querySelector(`[data-date="${emptyDate}"]`)).not.toBeInTheDocument();
    });
    const emptyChipAgain = within(strip)
      .getAllByRole('button')
      .find((button) => button.getAttribute('aria-label')?.startsWith(emptyDate));
    if (!emptyChipAgain) throw new Error('再次选择时空日期不在周条里');
    await user.click(emptyChipAgain);

    await waitFor(() => {
      expect(document.querySelector(`[data-date="${emptyDate}"]`)).toBeInTheDocument();
    });
    const reopened = document.querySelector<HTMLElement>(`[data-date="${emptyDate}"]`);
    if (!reopened) throw new Error('选中的空日期分组未显示');
    await user.type(
      within(reopened).getByPlaceholderText('+ 添加一件事，回车保存'),
      '空日期新任务{Enter}',
    );
    expect(await within(reopened).findByLabelText('任务 空日期新任务')).toBeInTheDocument();
    expect(reopened.querySelectorAll('.task-row')).toHaveLength(1);

    const todayChip = within(strip).getByRole('button', { name: /（今天）/ });
    await user.click(todayChip);
    await waitFor(() => {
      expect(
        within(strip)
          .getByRole('button', { name: /（今天）/ })
          .getAttribute('aria-pressed'),
      ).toBe('true');
    });
    // 已有任务的日期不再属于空日期，切回今天后仍应继续显示。
    expect(visibleDates()).toEqual(expect.arrayContaining([TODAY, emptyDate]));
    expect(visibleDates()).toHaveLength(2);
  });

  it('上一周、下一周、回到本周与月历仍可导航到空日期', async () => {
    const user = userEvent.setup();
    await renderSchedule();
    const strip = screen.getByRole('navigation', { name: '选择日期' });
    const before = within(strip)
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label')?.slice(0, 10));

    await user.click(screen.getByRole('button', { name: '下一周' }));
    await waitFor(() => {
      const after = within(strip)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')?.slice(0, 10));
      expect(after[0]).not.toBe(before[0]);
    });
    expect(within(strip).getAllByRole('button')).toHaveLength(7);
    // 「下一周」保留星期几并前进七天，新选中的空日期会立即出现。
    expect(document.querySelector(`[data-date="${shift(TODAY, 7)}"]`)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '回到本周' }));
    await waitFor(() => {
      expect(
        within(strip).getAllByRole('button')[0]?.getAttribute('aria-label')?.slice(0, 10),
      ).toBe(before[0]);
    });

    await user.click(screen.getByRole('button', { name: '展开月历' }));
    const calendar = screen.getByRole('group', { name: '月历' });
    const cells = [...calendar.querySelectorAll<HTMLButtonElement>('.month-calendar__cell')];
    expect(cells).toHaveLength(42);
    const target = cells.find(
      (cell) =>
        cell.getAttribute('aria-label')?.startsWith('选择 ') &&
        !cell.getAttribute('aria-label')?.includes('（今天）'),
    );
    if (!target) throw new Error('月历里没有可选日期');
    const targetDate = target.getAttribute('aria-label')?.slice(3, 13) ?? '';
    await user.click(target);
    await waitFor(() => {
      expect(document.querySelector(`[data-date="${targetDate}"]`)).toBeInTheDocument();
    });
  });

  it('逾期任务把当天日期与任务行标成红色', async () => {
    await createTask({ title: '逾期的事', planDate: TODAY, dueDate: shift(TODAY, -2) });
    await renderSchedule();

    const row = await within(todaysGroup()).findByLabelText('任务 逾期的事');
    expect(row.className).toContain('is-overdue');

    const strip = screen.getByRole('navigation', { name: '选择日期' });
    const chip = within(strip).getByRole('button', { name: new RegExp(`^${TODAY}`) });
    expect(chip.className).toContain('is-overdue');
    expect(chip.className).toContain('is-selected');
    expect(todaysGroup().querySelector('.day-group__head')?.className).toContain('is-overdue');
  });

  it('今天到期且未完成的任务标成黄色', async () => {
    await createTask({ title: '今天到期的事', planDate: TODAY, dueDate: TODAY });
    await renderSchedule();

    const row = await within(todaysGroup()).findByLabelText('任务 今天到期的事');
    expect(row.className).toContain('is-due-today');
    expect(row.className).not.toContain('is-overdue');
  });

  it('已完成的任务即使今天到期也不高亮', async () => {
    await createTask({
      title: '已经做完的事',
      planDate: TODAY,
      dueDate: TODAY,
      status: 'done',
    });
    await renderSchedule();

    const row = await within(todaysGroup()).findByLabelText('任务 已经做完的事');
    expect(row.className).not.toContain('is-due-today');
    expect(row.className).not.toContain('is-overdue');
  });

  it('新任务落在当天日程的最下方', async () => {
    await createTask({ title: '先建的任务', planDate: TODAY });
    // 真实使用中两次新建至少间隔一帧；同毫秒创建只能靠 id 兜底，没有先后语义。
    await new Promise((resolve) => setTimeout(resolve, 10));
    await createTask({ title: '后建的任务', planDate: TODAY });
    await renderSchedule();

    const rows = [...todaysGroup().querySelectorAll('.task-row')];
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
      '任务 先建的任务',
      '任务 后建的任务',
    ]);
  });

  it('在当天的分组里回车即可新增一件事', async () => {
    const user = userEvent.setup();
    await renderSchedule();

    const group = todaysGroup();
    const input = within(group).getByPlaceholderText('+ 添加一件事，回车保存');
    await user.type(input, '写晨间计划{Enter}');

    expect(await within(todaysGroup()).findByLabelText('任务 写晨间计划')).toBeInTheDocument();
    const stored = await queryTasks(
      {},
      { key: 'createdAt', direction: 'desc' },
      { page: 1, pageSize: 50 },
    );
    expect(
      stored.items.some((task) => task.title === '写晨间计划' && task.planDate === TODAY),
    ).toBe(true);
  });

  it('原位改标题后失焦即保存', async () => {
    const user = userEvent.setup();
    await renderSchedule();
    const group = todaysGroup();
    await user.type(
      within(group).getByPlaceholderText('+ 添加一件事，回车保存'),
      '原来的标题{Enter}',
    );

    const card = await within(todaysGroup()).findByLabelText('任务 原来的标题');
    await user.click(within(card).getByText('原来的标题'));
    const titleInput = within(card).getByLabelText('任务标题');
    await user.clear(titleInput);
    await user.type(titleInput, '改过的标题');
    fireEvent.blur(titleInput);

    // 保存是异步的：卡片标题来自数据库刷新后的结果，等它变过来再查库。
    expect(await screen.findByLabelText('任务 改过的标题')).toBeInTheDocument();
    const stored = await queryTasks(
      {},
      { key: 'createdAt', direction: 'desc' },
      { page: 1, pageSize: 50 },
    );
    expect(stored.items.some((task) => task.title === '改过的标题')).toBe(true);
  });

  it('详情两行以内不显示展开入口', async () => {
    await createTask({ title: '短详情任务', planDate: TODAY, description: '一行详情' });
    await renderSchedule();

    const row = await within(todaysGroup()).findByLabelText('任务 短详情任务');
    expect(within(row).getByText('一行详情')).toBeInTheDocument();
    expect(within(row).queryByText('展开详情')).not.toBeInTheDocument();
  });

  it('多段详情默认收起，展开后完整显示并保留换行', async () => {
    const user = userEvent.setup();
    const longText = '第一段：需求确认\n第二段：实现与自测\n第三段：上线检查';
    await createTask({ title: '多段详情', planDate: TODAY, description: longText });
    await renderSchedule();

    const row = await within(todaysGroup()).findByLabelText('任务 多段详情');
    const display = within(row).getByLabelText('任务详情');
    expect(display.className).toContain('task-inline');
    expect(display.className).not.toContain('task-inline--expanded');
    expect(display.textContent).toBe(longText);
    expect(within(row).getByText('展开详情')).toBeInTheDocument();

    await user.click(within(row).getByText('展开详情'));
    expect(within(row).getByLabelText('任务详情').className).toContain('task-inline--expanded');
    expect(within(row).getByText('收起详情')).toBeInTheDocument();

    await user.click(within(row).getByText('收起详情'));
    expect(within(row).getByLabelText('任务详情').className).not.toContain('task-inline--expanded');
  });

  it('Alt+Enter 在光标处换行，Enter 保存后换行完整保留', async () => {
    const user = userEvent.setup();
    await createTask({ title: '多行编辑', planDate: TODAY });
    await renderSchedule();

    let row = await within(todaysGroup()).findByLabelText('任务 多行编辑');
    await user.click(within(row).getByLabelText('任务详情'));
    const editor = within(row).getByLabelText('任务详情') as HTMLTextAreaElement;
    await user.type(editor, '第一段');
    fireEvent.keyDown(editor, { key: 'Enter', altKey: true });
    // 光标应停在插入的换行之后，而不是跳到文本末尾
    expect(editor.selectionStart).toBe('第一段'.length + 1);
    await user.type(editor, '第二段');
    fireEvent.keyDown(editor, { key: 'Enter' });

    await waitFor(async () => {
      const stored = await queryTasks(
        {},
        { key: 'createdAt', direction: 'desc' },
        { page: 1, pageSize: 50 },
      );
      expect(stored.items.find((task) => task.title === '多行编辑')?.description).toBe(
        '第一段\n第二段',
      );
    });

    row = await within(todaysGroup()).findByLabelText('任务 多行编辑');
    expect(within(row).getByLabelText('任务详情').textContent).toBe('第一段\n第二段');

    // 再次进入编辑，原有换行完整保留
    await user.click(within(row).getByLabelText('任务详情'));
    const reopened = within(row).getByLabelText('任务详情') as HTMLTextAreaElement;
    expect(reopened.value).toBe('第一段\n第二段');
  });

  it('输入法组合期间按 Enter 不会退出编辑或保存', async () => {
    const user = userEvent.setup();
    await createTask({ title: '输入法组合', planDate: TODAY, description: '原内容' });
    await renderSchedule();

    const row = await within(todaysGroup()).findByLabelText('任务 输入法组合');
    await user.click(within(row).getByText('原内容'));
    const editor = within(row).getByLabelText('任务详情') as HTMLTextAreaElement;
    await user.type(editor, '新');
    // keyCode 229 是 IME 组合期的典型值
    fireEvent.keyDown(editor, { key: 'Enter', keyCode: 229 });

    expect(within(row).getByLabelText('任务详情').tagName).toBe('TEXTAREA');
    const stored = await queryTasks(
      {},
      { key: 'createdAt', direction: 'desc' },
      { page: 1, pageSize: 50 },
    );
    expect(stored.items.find((task) => task.title === '输入法组合')?.description).toBe('原内容');
  });

  it('详情编辑时失焦即保存', async () => {
    const user = userEvent.setup();
    await createTask({ title: '失焦保存详情', planDate: TODAY, description: '原来的详情' });
    await renderSchedule();

    const row = await within(todaysGroup()).findByLabelText('任务 失焦保存详情');
    await user.click(within(row).getByText('原来的详情'));
    const editor = within(row).getByLabelText('任务详情') as HTMLTextAreaElement;
    await user.clear(editor);
    await user.type(editor, '失焦后的详情');
    fireEvent.blur(editor);

    await waitFor(async () => {
      const stored = await queryTasks(
        {},
        { key: 'createdAt', direction: 'desc' },
        { page: 1, pageSize: 50 },
      );
      expect(stored.items.find((task) => task.title === '失焦保存详情')?.description).toBe(
        '失焦后的详情',
      );
    });
  });

  it('清空详情后 Enter 保存为空，阅读态显示占位符', async () => {
    const user = userEvent.setup();
    await createTask({ title: '清空详情', planDate: TODAY, description: '要清空的内容' });
    await renderSchedule();

    const row = await within(todaysGroup()).findByLabelText('任务 清空详情');
    await user.click(within(row).getByText('要清空的内容'));
    const editor = within(row).getByLabelText('任务详情') as HTMLTextAreaElement;
    await user.clear(editor);
    fireEvent.keyDown(editor, { key: 'Enter' });

    await waitFor(async () => {
      const stored = await queryTasks(
        {},
        { key: 'createdAt', direction: 'desc' },
        { page: 1, pageSize: 50 },
      );
      expect(stored.items.find((task) => task.title === '清空详情')?.description).toBe('');
    });
    expect(within(row).getByLabelText('任务详情').textContent).toBe('—');
  });
});
