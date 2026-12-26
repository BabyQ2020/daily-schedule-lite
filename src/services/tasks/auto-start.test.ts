import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '@/db/db';
import { archiveTasks } from '@/repositories/tasks';
import {
  autoStartDueTodoTasks,
  createTask,
  getTask,
  isDueTodoTask,
  softDeleteTasks,
} from '@/services/tasks/service';
import { resetAppDatabase } from '@/test/app';

import type { Task } from '@/domain/types';

const TODAY = '2026-12-24';
const NOW = '2026-12-24T16:30:00.000Z';
const CREATED = '2026-12-01T00:00:00.000Z';

beforeEach(async () => {
  await resetAppDatabase();
});

describe('isDueTodoTask：到期待办的判定边界', () => {
  const base = {
    status: 'todo' as const,
    planDate: TODAY,
    archivedAt: null,
    deletedAt: null,
  };

  it('仅启用中、未删除、计划日期不晚于今天的待办符合条件', () => {
    expect(isDueTodoTask(base, TODAY)).toBe(true);
    expect(isDueTodoTask({ ...base, planDate: '2026-12-23' }, TODAY)).toBe(true);
    expect(isDueTodoTask({ ...base, planDate: '2026-12-25' }, TODAY)).toBe(false);
    expect(isDueTodoTask({ ...base, planDate: null }, TODAY)).toBe(false);
    expect(isDueTodoTask({ ...base, planDate: '0000-99-99' }, TODAY)).toBe(false);
    expect(isDueTodoTask({ ...base, status: 'doing' }, TODAY)).toBe(false);
    expect(isDueTodoTask({ ...base, status: 'done' }, TODAY)).toBe(false);
    expect(isDueTodoTask({ ...base, status: 'cancelled' }, TODAY)).toBe(false);
    expect(isDueTodoTask({ ...base, archivedAt: NOW }, TODAY)).toBe(false);
    expect(isDueTodoTask({ ...base, deletedAt: NOW }, TODAY)).toBe(false);
    expect(isDueTodoTask(base, 'not-a-date')).toBe(false);
  });
});

describe('autoStartDueTodoTasks：计划日期到达后自动开始', () => {
  it('只把到期的启用中待办转为进行中，其余任务和字段保持不变', async () => {
    const dueToday = await createTask({
      title: '今天到期待办',
      description: '保留描述',
      projectId: 'project-keep',
      longTaskId: 'long-keep',
      priority: 'high',
      planDate: TODAY,
      dueDate: '2026-12-28',
      tags: ['tag-a', 'tag-b'],
      note: '保留备注',
      now: CREATED,
    });
    const overdue = await createTask({
      title: '之前到期待办',
      planDate: '2026-12-20',
      now: CREATED,
    });
    const future = await createTask({
      title: '明天待办',
      planDate: '2026-12-25',
      now: CREATED,
    });
    const unplanned = await createTask({ title: '没有计划日期', now: CREATED });
    const doing = await createTask({
      title: '已经在进行中',
      status: 'doing',
      planDate: '2026-12-20',
      now: CREATED,
    });
    const done = await createTask({
      title: '已经完成',
      status: 'done',
      planDate: '2026-12-20',
      now: CREATED,
    });
    const cancelled = await createTask({
      title: '已取消',
      status: 'cancelled',
      planDate: '2026-12-20',
      now: CREATED,
    });
    const archived = await createTask({
      title: '已归档待办',
      planDate: '2026-12-20',
      now: CREATED,
    });
    const deleted = await createTask({
      title: '回收站待办',
      planDate: '2026-12-20',
      now: CREATED,
    });
    await archiveTasks([archived.id], db, { now: '2026-12-02T00:00:00.000Z' });
    await softDeleteTasks([deleted.id], { now: '2026-12-03T00:00:00.000Z' });

    const before = new Map<string, Task>();
    for (const task of [
      dueToday,
      overdue,
      future,
      unplanned,
      doing,
      done,
      cancelled,
      archived,
      deleted,
    ]) {
      before.set(task.id, (await getTask(task.id))!);
    }

    const promoted = await autoStartDueTodoTasks({ today: TODAY, now: NOW });
    expect(promoted.map((task) => task.id).sort()).toEqual([dueToday.id, overdue.id].sort());

    for (const task of promoted) {
      expect(task).toEqual({
        ...before.get(task.id),
        status: 'doing',
        completedAt: null,
        updatedAt: NOW,
      });
    }

    for (const [id, original] of before) {
      if (id === dueToday.id || id === overdue.id) continue;
      expect(await getTask(id)).toEqual(original);
    }
  });

  it('重复调用与并发调用都不会二次修改；updatedAt 仍严格递增', async () => {
    const task = await createTask({
      title: '幂等与严格递增',
      planDate: TODAY,
      now: '2030-05-06T07:08:09.000Z',
    });
    const earlierNow = '2030-05-06T07:00:00.000Z';
    const [first, second] = await Promise.all([
      autoStartDueTodoTasks({ today: TODAY.replace('2026', '2030'), now: earlierNow }),
      autoStartDueTodoTasks({ today: TODAY.replace('2026', '2030'), now: earlierNow }),
    ]);
    const changed = [...first, ...second];
    expect(changed).toHaveLength(1);
    expect(changed[0]?.updatedAt).toBe('2030-05-06T07:08:09.001Z');
    const after = (await getTask(task.id))!;
    expect(after.status).toBe('doing');
    expect(await autoStartDueTodoTasks({ today: '2030-05-06', now: NOW })).toEqual([]);
    expect(await getTask(task.id)).toEqual(after);
  });

  it('无候选时不写入；非法 today 直接拒绝', async () => {
    const future = await createTask({
      title: '还没到日期',
      planDate: '2026-12-25',
      now: CREATED,
    });
    expect(await autoStartDueTodoTasks({ today: TODAY, now: NOW })).toEqual([]);
    expect(await getTask(future.id)).toEqual(future);
    await expect(autoStartDueTodoTasks({ today: 'bad-date' })).rejects.toThrow(RangeError);
    expect(await getTask(future.id)).toEqual(future);
  });

  it('任一任务写入失败则整批回滚，不留下部分自动更新', async () => {
    const first = await createTask({ title: '本批第一条', planDate: TODAY, now: CREATED });
    const broken = await createTask({ title: '本批第二条', planDate: TODAY, now: CREATED });
    await db.tasks.update(broken.id, { updatedAt: 'not-an-iso-time' });
    const firstBefore = (await getTask(first.id))!;
    const brokenBefore = (await getTask(broken.id))!;

    await expect(autoStartDueTodoTasks({ today: TODAY, now: NOW })).rejects.toThrow();

    expect(await getTask(first.id)).toEqual(firstBefore);
    expect(await getTask(broken.id)).toEqual(brokenBefore);
    expect((await getTask(first.id))?.status).toBe('todo');
  });
});
