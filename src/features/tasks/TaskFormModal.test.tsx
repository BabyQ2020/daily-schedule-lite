import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { listTasksByStatus } from '@/services/tasks/service';
import { renderApp, resetAppDatabase } from '@/test/app';

beforeEach(async () => {
  await resetAppDatabase();
});

async function findDialog(title: string): Promise<HTMLElement> {
  return waitFor(
    () => {
      const dialog = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(
        (node) => node.querySelector('.ant-modal-title')?.textContent === title,
      );
      if (!dialog) throw new Error(`未找到弹窗：${title}`);
      return dialog;
    },
    // 全量并行跑测试时机器较忙，懒加载页面刚挂载后弹窗可能要等一会儿才出现。
    { timeout: 5_000 },
  );
}

describe('顶栏「新建任务」弹窗', () => {
  it('在每日日程以居中弹窗打开，校验标题后保存；新任务默认进入待办分类', async () => {
    const user = userEvent.setup();
    const view = renderApp('/daily');
    await screen.findByRole('heading', { level: 1, name: '每日日程' });

    await user.click(screen.getByRole('button', { name: '快速新建任务' }));
    const dialog = await findDialog('新建任务');
    expect(document.querySelector('.ant-modal-centered')).not.toBeNull();
    expect(document.querySelector('.ant-drawer-content')).toBeNull();

    // 空标题提交：显示校验提示，弹窗保持打开，不产生任务
    await user.click(within(dialog).getByRole('button', { name: /保\s*存/ }));
    expect(await screen.findByText('请填写任务标题')).toBeInTheDocument();
    expect(await listTasksByStatus('todo')).toHaveLength(0);

    const titleInput = within(dialog).getByLabelText('标题');
    await user.type(titleInput, '从顶栏弹窗新建的任务');
    await user.click(within(dialog).getByRole('button', { name: /保\s*存/ }));

    await waitFor(async () => {
      const stored = await listTasksByStatus('todo');
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        title: '从顶栏弹窗新建的任务',
        status: 'todo',
        planDate: null,
      });
    });
    await waitFor(() => {
      expect(
        [...document.querySelectorAll('.ant-modal-title')].some(
          (node) => node.textContent === '新建任务',
        ),
      ).toBe(false);
    });

    view.unmount();
    renderApp('/todo');
    const card = await screen.findByLabelText('任务 从顶栏弹窗新建的任务');
    expect(within(card).getByText('未排期')).toBeInTheDocument();
    expect(within(card).getByText('待办')).toBeInTheDocument();
  });

  it('取消关闭弹窗且不保存', async () => {
    const user = userEvent.setup();
    renderApp('/todo');
    await screen.findByRole('heading', { level: 1, name: '待办任务' });
    await user.click(screen.getByRole('button', { name: '快速新建任务' }));
    const dialog = await findDialog('新建任务');
    fireEvent.change(within(dialog).getByLabelText('标题'), {
      target: { value: '被取消的任务' },
    });
    await user.click(within(dialog).getByRole('button', { name: /取\s*消/ }));
    await waitFor(() => {
      expect(
        [...document.querySelectorAll('.ant-modal-title')].some(
          (node) => node.textContent === '新建任务',
        ),
      ).toBe(false);
    });
    expect(await listTasksByStatus('todo')).toHaveLength(0);
    expect(await screen.findByText('暂无待办任务')).toBeInTheDocument();
  });
});
