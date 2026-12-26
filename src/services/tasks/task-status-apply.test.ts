import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '@/db/db';
import { applyTaskStatusChanges, createTask, getTask, purgeTasks } from '@/services/tasks/service';
import { resetAppDatabase } from '@/test/app';

const FIXED_NOW = '2030-05-06T07:08:09.000Z';

beforeEach(async () => {
  await resetAppDatabase();
});

describe('applyTaskStatusChanges：离开状态页时的批量状态提交', () => {
  it('整批只更新 status、completedAt、updatedAt，其他任务字段和 ID 保持不变', async () => {
    const todo = await createTask({
      title: '待办转进行中',
      description: '保留描述',
      note: '保留备注',
      priority: 'high',
      planDate: '2030-05-01',
      dueDate: '2030-05-03',
      tags: ['tag-keep'],
      now: '2030-04-01T00:00:00.000Z',
    });
    const doing = await createTask({
      title: '进行中转已完成',
      planDate: '2030-05-02',
      status: 'doing',
      now: '2030-04-02T00:00:00.000Z',
    });
    const done = await createTask({
      title: '已完成回待办',
      planDate: '2030-05-03',
      status: 'done',
      now: '2030-04-03T00:00:00.000Z',
    });
    expect(done.completedAt).toBe('2030-04-03T00:00:00.000Z');

    const updated = await applyTaskStatusChanges(
      [
        { id: todo.id, status: 'doing' },
        { id: doing.id, status: 'done' },
        { id: done.id, status: 'todo' },
      ],
      { now: FIXED_NOW },
    );

    expect(updated).toHaveLength(3);
    const storedTodo = (await getTask(todo.id))!;
    const storedDoing = (await getTask(doing.id))!;
    const storedDone = (await getTask(done.id))!;

    expect(storedTodo).toMatchObject({
      id: todo.id,
      title: todo.title,
      description: '保留描述',
      note: '保留备注',
      priority: 'high',
      planDate: '2030-05-01',
      dueDate: '2030-05-03',
      tags: ['tag-keep'],
      projectId: null,
      parentId: null,
      archivedAt: null,
      deletedAt: null,
      createdAt: todo.createdAt,
      status: 'doing',
      completedAt: null,
      updatedAt: FIXED_NOW,
    });
    expect(storedDoing).toEqual({
      ...doing,
      status: 'done',
      completedAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
    });
    expect(storedDone).toEqual({
      ...done,
      status: 'todo',
      completedAt: null,
      updatedAt: FIXED_NOW,
    });
  });

  it('同一任务出现多次时只按最后一次目标更新', async () => {
    const task = await createTask({ title: '多次选择任务', planDate: '2030-05-01' });
    const updated = await applyTaskStatusChanges(
      [
        { id: task.id, status: 'done' },
        { id: task.id, status: 'doing' },
      ],
      { now: FIXED_NOW },
    );
    expect(updated).toHaveLength(1);
    const stored = (await getTask(task.id))!;
    expect(stored.status).toBe('doing');
    expect(stored.completedAt).toBeNull();
  });

  it('空批次直接返回空数组，不写数据库', async () => {
    const task = await createTask({ title: '不该被改的任务' });
    await expect(applyTaskStatusChanges([], { now: FIXED_NOW })).resolves.toEqual([]);
    expect(await getTask(task.id)).toEqual(task);
  });

  it('批次中途有任务已不存在时整批回滚，先前的更新也不生效', async () => {
    const first = await createTask({
      title: '本批第一条',
      description: '应随整批回滚',
      status: 'todo',
    });
    const missing = await createTask({ title: '在提交前被彻底删除', status: 'todo' });
    await purgeTasks([missing.id]);
    expect(await getTask(missing.id)).toBeUndefined();

    await expect(
      applyTaskStatusChanges(
        [
          { id: first.id, status: 'done' },
          { id: missing.id, status: 'done' },
        ],
        { now: FIXED_NOW },
      ),
    ).rejects.toThrow();

    const stored = (await getTask(first.id))!;
    expect(stored).toEqual(first);
    expect(stored.status).toBe('todo');
    expect(stored.completedAt).toBeNull();
  });

  it('直接删除表记录造成的失败同样使整批回滚', async () => {
    const first = await createTask({ title: '回滚检查一', status: 'todo' });
    const second = await createTask({ title: '回滚检查二', status: 'todo' });
    await db.tasks.delete(second.id);

    await expect(
      applyTaskStatusChanges(
        [
          { id: first.id, status: 'doing' },
          { id: second.id, status: 'done' },
        ],
        { now: FIXED_NOW },
      ),
    ).rejects.toThrow();

    expect(await getTask(first.id)).toEqual(first);
  });

  it('改为已完成时显式选择的过去日期与状态同一次写入，不改计划日期与其他字段', async () => {
    const task = await createTask({
      title: '补记实际完成日期',
      description: '保留描述',
      planDate: '2030-05-01',
      dueDate: '2030-05-03',
      priority: 'high',
    });
    const original = (await getTask(task.id))!;

    const updated = await applyTaskStatusChanges(
      [{ id: task.id, status: 'done', completedAt: '2030-04-28' }],
      { now: FIXED_NOW },
    );

    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({ status: 'done', completedAt: '2030-04-28' });
    expect(await getTask(task.id)).toEqual({
      ...original,
      status: 'done',
      completedAt: '2030-04-28',
      updatedAt: FIXED_NOW,
    });
  });

  it('已完成任务只调整完成日期时保留 done 状态与历史其余字段', async () => {
    const task = await createTask({
      title: '历史完成转补记日期',
      status: 'done',
      planDate: '2030-05-01',
      now: '2030-04-03T00:00:00.000Z',
    });
    const original = (await getTask(task.id))!;
    expect(original.completedAt).toBe('2030-04-03T00:00:00.000Z');

    await applyTaskStatusChanges([{ id: task.id, status: 'done', completedAt: '2030-04-20' }], {
      now: FIXED_NOW,
    });

    expect(await getTask(task.id)).toEqual({
      ...original,
      completedAt: '2030-04-20',
      updatedAt: FIXED_NOW,
    });
  });

  it('带完成日期的批次中途失败也不留下部分完成状态或完成日期', async () => {
    const first = await createTask({ title: '带日期的第一项', status: 'todo' });
    const second = await createTask({ title: '带日期的第二项', status: 'todo' });
    const originalFirst = (await getTask(first.id))!;
    const originalSecond = (await getTask(second.id))!;
    await db.tasks.delete(second.id);

    await expect(
      applyTaskStatusChanges(
        [
          { id: first.id, status: 'done', completedAt: '2030-04-28' },
          { id: second.id, status: 'done', completedAt: '2030-04-29' },
        ],
        { now: FIXED_NOW },
      ),
    ).rejects.toThrow();

    expect(await getTask(first.id)).toEqual(originalFirst);
    expect(originalSecond.status).toBe('todo');
    expect(originalSecond.completedAt).toBeNull();
  });
});
