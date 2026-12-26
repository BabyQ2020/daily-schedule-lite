import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { AutoStartDueTodoTasks } from '@/features/tasks/AutoStartDueTodoTasks';
import { createTask, getTask } from '@/services/tasks/service';
import { resetAppDatabase, renderWithProviders } from '@/test/app';

const CREATED = '2030-05-01T00:00:00.000Z';

beforeEach(async () => {
  await resetAppDatabase();
});

describe('AutoStartDueTodoTasks：界面内的自动开始调度', () => {
  it('挂载后立即补做启动前已到期的待办，并提示更新数量', async () => {
    const today = await createTask({
      title: '今天到期',
      planDate: '2030-05-06',
      now: CREATED,
    });
    const overdue = await createTask({
      title: '之前到期',
      planDate: '2030-05-03',
      now: CREATED,
    });
    const future = await createTask({
      title: '未来到期',
      planDate: '2030-05-07',
      now: CREATED,
    });
    const clock = new Date(2030, 4, 6, 10, 0, 0);

    renderWithProviders(
      <AutoStartDueTodoTasks now={() => new Date(clock.getTime())} pollIntervalMs={60_000} />,
    );

    await waitFor(async () => {
      expect((await getTask(today.id))?.status).toBe('doing');
      expect((await getTask(overdue.id))?.status).toBe('doing');
    });
    expect((await getTask(future.id))?.status).toBe('todo');
    expect(await screen.findByText('已将 2 项到期待办任务自动转为进行中')).toBeInTheDocument();
  });

  it('盯着页面跨过本地零点后，下一次轮询会自动开始今天到期的待办', async () => {
    let clock = new Date(2030, 4, 5, 23, 59, 0);
    const task = await createTask({
      title: '跨零点自动开始',
      planDate: '2030-05-06',
      now: CREATED,
    });

    renderWithProviders(
      <AutoStartDueTodoTasks now={() => new Date(clock.getTime())} pollIntervalMs={20} />,
    );
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect((await getTask(task.id))?.status).toBe('todo');

    clock = new Date(2030, 4, 6, 0, 0, 1);
    await waitFor(async () => {
      expect((await getTask(task.id))?.status).toBe('doing');
    });
    expect(await screen.findByText('已将 1 项到期待办任务自动转为进行中')).toBeInTheDocument();
  });

  it('长时间不轮询时，窗口重新获得焦点也会立即补做，卸载后不再触发', async () => {
    let clock = new Date(2030, 4, 5, 12, 0, 0);
    const task = await createTask({
      title: '窗口重新聚焦后自动开始',
      planDate: '2030-05-06',
      now: CREATED,
    });

    const { unmount } = renderWithProviders(
      <AutoStartDueTodoTasks now={() => new Date(clock.getTime())} pollIntervalMs={60_000} />,
    );
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect((await getTask(task.id))?.status).toBe('todo');

    clock = new Date(2030, 4, 6, 9, 0, 0);
    window.dispatchEvent(new Event('focus'));
    await waitFor(async () => {
      expect((await getTask(task.id))?.status).toBe('doing');
    });

    unmount();
    const eventuallyStarted = await createTask({
      title: '卸载后新到期任务',
      planDate: '2030-05-07',
      now: CREATED,
    });
    clock = new Date(2030, 4, 7, 9, 0, 0);
    window.dispatchEvent(new Event('focus'));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect((await getTask(eventuallyStarted.id))?.status).toBe('todo');
  });
});
