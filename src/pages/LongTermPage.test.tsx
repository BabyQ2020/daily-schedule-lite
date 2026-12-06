import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { LongTermPage } from '@/pages/LongTermPage';
import { renderWithProviders, resetAppDatabase } from '@/test/app';

beforeEach(async () => {
  await resetAppDatabase();
});

async function renderLongTerm() {
  const result = renderWithProviders(<LongTermPage />, { route: '/long-term' });
  await screen.findByRole('heading', { level: 1, name: '长期任务' });
  await screen.findByRole('button', { name: '新建长期任务' });
  return result;
}

type User = ReturnType<typeof userEvent.setup>;

async function createLongTask(user: User, title: string) {
  await user.click(screen.getByRole('button', { name: '新建长期任务' }));
  const dialog = await screen.findByRole('dialog');
  await user.type(within(dialog).getByLabelText('长期任务标题'), title);
  await user.click(within(dialog).getByRole('button', { name: /^保\s*存$/ }));
  return screen.findByLabelText(`长期任务 ${title}`);
}

describe('长期任务页', () => {
  it('页面只有一个「长期任务」一级标题，不重复', async () => {
    await renderLongTerm();
    expect(screen.getAllByRole('heading', { name: '长期任务' })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: '长期任务' })).toBeInTheDocument();
  });

  it('可以新建一条长期任务并显示规则文案', async () => {
    const user = userEvent.setup();
    await renderLongTerm();

    const card = await createLongTask(user, '每周整理纪要');
    expect(within(card).getByText(/每天/)).toBeInTheDocument();
  });

  it('可以按每周 / 每月规则创建，并显示对应规则文案', async () => {
    const user = userEvent.setup();
    await renderLongTerm();

    await user.click(screen.getByRole('button', { name: '新建长期任务' }));
    let dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('长期任务标题'), '每周复盘');
    await user.click(within(dialog).getByText('每周'));
    await user.click(within(dialog).getByRole('button', { name: /^保\s*存$/ }));
    const weekly = await screen.findByLabelText('长期任务 每周复盘');
    expect(weekly.querySelector('.long-card__rule')?.textContent).toMatch(/^每周/);

    await user.click(screen.getByRole('button', { name: '新建长期任务' }));
    dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('长期任务标题'), '每月对账');
    await user.click(within(dialog).getByText('每月'));
    await user.click(within(dialog).getByRole('button', { name: /^保\s*存$/ }));
    const monthly = await screen.findByLabelText('长期任务 每月对账');
    expect(monthly.querySelector('.long-card__rule')?.textContent).toMatch(/^每月/);
  });

  it('点击未来日期可以只改这一次', async () => {
    const user = userEvent.setup();
    await renderLongTerm();

    const card = await createLongTask(user, '每日站会');
    const chips = await within(card).findAllByRole('button', { name: /^\d{2}-\d{2}$/ });
    expect(chips.length).toBeGreaterThan(0);
    await user.click(chips[0] as HTMLElement);

    expect(await screen.findByLabelText('这一次的标题')).toBeInTheDocument();
  });

  it('长期任务可以二次编辑标题', async () => {
    const user = userEvent.setup();
    await renderLongTerm();

    const card = await createLongTask(user, '每日站会');
    await user.click(within(card).getByRole('button', { name: '更多操作' }));
    await user.click(await screen.findByText('编辑信息'));

    const editDialog = await screen.findByRole('dialog');
    const titleInput = within(editDialog).getByLabelText('长期任务标题');
    await user.clear(titleInput);
    await user.type(titleInput, '每日站会（改）');
    await user.click(within(editDialog).getByRole('button', { name: /^保\s*存$/ }));

    expect(await screen.findByLabelText('长期任务 每日站会（改）')).toBeInTheDocument();
  });

  it('长期任务详情是多行输入框，能同时看到多行', async () => {
    const user = userEvent.setup();
    await renderLongTerm();

    await user.click(screen.getByRole('button', { name: '新建长期任务' }));
    const dialog = await screen.findByRole('dialog');
    const field = within(dialog).getByLabelText('长期任务详情');

    expect(field.tagName).toBe('TEXTAREA');
    expect((field as HTMLTextAreaElement).rows).toBe(4);
  });

  it('长期任务卡片显示任务详情与备注', async () => {
    const user = userEvent.setup();
    await renderLongTerm();

    await user.click(screen.getByRole('button', { name: '新建长期任务' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('长期任务标题'), '周会准备');
    await user.type(within(dialog).getByLabelText('长期任务详情'), '整理本周进度与风险');
    await user.type(within(dialog).getByLabelText('长期任务备注'), '提前一天收集材料');
    await user.click(within(dialog).getByRole('button', { name: /^保\s*存$/ }));

    const card = await screen.findByLabelText('长期任务 周会准备');
    expect(within(card).getByText('整理本周进度与风险')).toBeInTheDocument();
    expect(within(card).getByText('备注：提前一天收集材料')).toBeInTheDocument();
  });

  it('长期任务可以上移下移调整顺序', async () => {
    const user = userEvent.setup();
    await renderLongTerm();

    await createLongTask(user, '第一条长期任务');
    await createLongTask(user, '第二条长期任务');

    const cardOrder = () =>
      [...document.querySelectorAll('.long-card')].map((node) => node.getAttribute('aria-label'));
    expect(cardOrder()).toEqual(['长期任务 第一条长期任务', '长期任务 第二条长期任务']);

    const secondCard = screen.getByLabelText('长期任务 第二条长期任务');
    await user.click(within(secondCard).getByRole('button', { name: '上移' }));

    await waitFor(() => {
      expect(cardOrder()).toEqual(['长期任务 第二条长期任务', '长期任务 第一条长期任务']);
    });
  });
});
