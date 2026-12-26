import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { WorkbenchDatabase } from '@/db/db';
import type { Task } from '@/domain/types';
import { indexLongTaskOptions, resolveTaskProject } from '@/features/long-tasks/task-project';
import { createTask, getTask, softDeleteTasks, updateTask } from '@/repositories/tasks';
import {
  createLongTask,
  purge,
  restore,
  softDelete,
  updateLongTaskInfoById,
} from '@/services/long-tasks/service';
import { listLongTaskOptions } from '@/services/lookups';
import { createTestDatabase, destroyTestDatabase } from '@/test/db';

const TODAY = '2026-12-22';
const NOW = '2026-12-22T10:00:00.000Z';

let database: WorkbenchDatabase;

beforeEach(() => {
  database = createTestDatabase('task-association');
});

afterEach(async () => {
  await destroyTestDatabase(database);
});

async function seedLongTask(title: string): Promise<string> {
  const { id } = await createLongTask(
    { title, startDate: TODAY, spec: { kind: 'daily' } },
    { database, today: TODAY, now: NOW },
  );
  return id;
}

async function projectText(longTaskId: string | null): Promise<string | undefined> {
  const index = indexLongTaskOptions(await listLongTaskOptions(database));
  return resolveTaskProject(longTaskId, index)?.text;
}

describe('每日任务与长期任务的关联持久化', () => {
  it('只保存长期任务 id；多个每日任务可以关联同一个长期任务，也可以不关联', async () => {
    const longTaskId = await seedLongTask('完善日程管理工具');
    const first = await createTask(
      { title: '设计字段', longTaskId, planDate: TODAY, now: NOW },
      database,
    );
    const second = await createTask(
      { title: '补写迁移', longTaskId, planDate: TODAY, now: NOW },
      database,
    );
    const plain = await createTask({ title: '买牛奶', planDate: TODAY, now: NOW }, database);

    expect(first.longTaskId).toBe(longTaskId);
    expect(second.longTaskId).toBe(longTaskId);
    expect(plain.longTaskId).toBeNull();
    expect(await database.longTasks.count()).toBe(1);
    expect(await projectText(first.longTaskId ?? null)).toBe('项目：完善日程管理工具');
  });

  it('编辑可更换和清除关联；不传 longTaskId 的普通字段编辑保持关联', async () => {
    const oldProject = await seedLongTask('旧项目');
    const newProject = await seedLongTask('新项目');
    const task = await createTask({ title: '原任务', longTaskId: oldProject, now: NOW }, database);

    const renamed = await updateTask(task.id, { title: '改名后的任务', now: NOW }, database);
    expect(renamed.longTaskId).toBe(oldProject);

    await updateTask(task.id, { longTaskId: newProject, now: NOW }, database);
    expect((await getTask(task.id, database))?.longTaskId).toBe(newProject);
    expect(await database.longTasks.count()).toBe(2);

    const cleared = await updateTask(task.id, { longTaskId: null, now: NOW }, database);
    expect(cleared.longTaskId).toBeNull();
    expect(cleared.title).toBe('改名后的任务');
    expect(await database.longTasks.get(newProject)).toBeDefined();
  });

  it('缺少 longTaskId 的旧记录按无关联读取，仍可编辑并写回', async () => {
    const created = await createTask({ title: '旧版任务', now: NOW }, database);
    const legacy = { ...created } as Partial<Task>;
    delete legacy.longTaskId;
    await database.tasks.put(legacy as Task);

    const loaded = await getTask(created.id, database);
    expect(loaded?.longTaskId).toBeNull();

    const edited = await updateTask(created.id, { title: '旧任务仍可编辑', now: NOW }, database);
    expect(edited.title).toBe('旧任务仍可编辑');
    expect(edited.longTaskId).toBeNull();
  });

  it('删除每日任务不影响长期任务；长期任务改名、软删除、恢复时展示随之变化', async () => {
    const longTaskId = await seedLongTask('改名前');
    const task = await createTask({ title: '每日任务', longTaskId, now: NOW }, database);

    await softDeleteTasks([task.id], { now: NOW }, database);
    expect(await database.longTasks.get(longTaskId)).toBeDefined();
    expect(await database.tasks.get(task.id)).toMatchObject({
      longTaskId,
      deletedAt: NOW,
    });

    let longTask = (await database.longTasks.get(longTaskId))!;
    longTask = await updateLongTaskInfoById(
      longTaskId,
      { expectedUpdatedAt: longTask.updatedAt, patch: { title: '改名后' } },
      { database, today: TODAY, now: NOW },
    );
    expect(await projectText(longTaskId)).toBe('项目：改名后');

    longTask = await softDelete(
      longTaskId,
      { expectedUpdatedAt: longTask.updatedAt },
      { database, today: TODAY, now: NOW },
    );
    expect(await projectText(longTaskId)).toBe('所属项目已删除');
    // 软删除只隐藏展示，不改写每日任务中的关联 id；恢复后自动重新显示新名称。
    expect((await database.tasks.get(task.id))?.longTaskId).toBe(longTaskId);

    await restore(
      longTaskId,
      { expectedUpdatedAt: longTask.updatedAt },
      { database, today: TODAY, now: NOW },
    );
    expect(await projectText(longTaskId)).toBe('项目：改名后');
  });

  it('彻底删除长期任务只清除每日任务的关联 id，不删除每日任务', async () => {
    const longTaskId = await seedLongTask('将被彻底删除的项目');
    const task = await createTask({ title: '保留的任务', longTaskId, now: NOW }, database);
    const longTask = (await database.longTasks.get(longTaskId))!;
    await purge(
      longTaskId,
      { expectedUpdatedAt: longTask.updatedAt },
      { database, today: TODAY, now: NOW },
    );

    const after = await getTask(task.id, database);
    expect(after).toMatchObject({ id: task.id, title: '保留的任务', longTaskId: null });
    expect(await database.tasks.count()).toBe(1);
    expect(await database.longTasks.get(longTaskId)).toBeUndefined();
    expect(await projectText(after?.longTaskId ?? null)).toBeUndefined();
  });
});
