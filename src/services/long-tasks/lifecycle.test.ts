import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '@/db/db';
import type { LongTask } from '@/domain/long-task';
import {
  createLifecycleLongTask,
  listLifecycleLongTasks,
  updateLifecycleLongTask,
} from '@/services/long-tasks/lifecycle';
import { resetAppDatabase } from '@/test/app';

const TODAY = '2026-03-10';
const NOW = '2026-03-10T01:02:03.000Z';
const DEPS = { now: NOW, today: TODAY };

beforeEach(async () => {
  await resetAppDatabase();
});

async function create(overrides: Partial<Parameters<typeof createLifecycleLongTask>[0]> = {}) {
  return createLifecycleLongTask({ title: '测试项目', ...overrides }, DEPS);
}

async function putLegacy(overrides: Partial<LongTask> = {}): Promise<LongTask> {
  const record: LongTask = {
    id: 'legacy-project',
    title: '旧版长期任务',
    description: '旧描述',
    note: '',
    priority: 'medium',
    startDate: '2026-01-01',
    endDate: null,
    endCondition: { type: 'never' },
    tags: [],
    events: [{ id: 'created', type: 'created', date: '2026-01-01', note: null, createdAt: NOW }],
    deletedAt: null,
    archivedAt: null,
    createdAt: '2026-01-01T08:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    ...overrides,
  };
  await db.longTasks.add(record);
  return record;
}

describe('V2.6 项目生命周期服务：新建', () => {
  it('默认创建为预研，复用现有表，仅加可选字段，不创建规则版本或每日任务', async () => {
    const created = await create({ title: '  知识库升级  ', description: '目标', note: '备注' });
    expect(created).toMatchObject({
      title: '知识库升级',
      description: '目标',
      note: '备注',
      priority: 'medium',
      lifecycle: 'research',
      endedAt: null,
      startDate: TODAY,
      endDate: null,
      endCondition: { type: 'never' },
      tags: [],
      deletedAt: null,
      archivedAt: null,
    });
    expect(created.id).toMatch(/^long_/);
    expect(created.events).toHaveLength(1);
    expect(created.events[0]).toMatchObject({ type: 'created', date: TODAY });
    expect(created.createdAt).toBe(NOW);
    expect(created.updatedAt).toBe(NOW);
    expect(await db.longTasks.get(created.id)).toEqual(created);
    expect(await db.longTaskRuleVersions.count()).toBe(0);
    expect(await db.tasks.count()).toBe(0);
  });

  it('可指定过去的创建日期，createdAt 保留当前时间部分，startDate 与创建事件同日', async () => {
    const created = await create({ createdDate: '2026-02-20' });
    const date = new Date(created.createdAt);
    expect([date.getFullYear(), date.getMonth(), date.getDate()]).toEqual([2026, 1, 20]);
    expect(created.createdAt.slice(11)).toBe(NOW.slice(11));
    expect(created.startDate).toBe('2026-02-20');
    expect(created.events[0]?.date).toBe('2026-02-20');
  });

  it('直接新建为结束会记录结束日期，默认当天或采用明确指定日期', async () => {
    const defaultEnded = await create({ lifecycle: 'ended' });
    expect(defaultEnded.endedAt).toBe(TODAY);
    const afterSomeDay = await create({ lifecycle: 'ended', endedAt: '2026-03-08' });
    expect(afterSomeDay.endedAt).toBe('2026-03-08');
    const active = await create({ lifecycle: 'active', endedAt: '2026-03-08' });
    expect(active.endedAt).toBeNull();
  });

  it('拒绝空白标题、非法日期、非法状态与非法优先级', async () => {
    await expect(create({ title: '   ' })).rejects.toThrow('请输入项目名称。');
    await expect(create({ createdDate: '2026-02-30' })).rejects.toThrow('请选择有效的创建日期。');
    await expect(create({ lifecycle: 'ended', endedAt: 'not-a-date' })).rejects.toThrow(
      '请选择有效的结束日期。',
    );
    await expect(create({ lifecycle: 'paused' as never })).rejects.toThrow(
      '请选择有效的项目状态。',
    );
    await expect(create({ priority: 'critical' as never })).rejects.toThrow('请选择有效的优先级。');
    expect(await db.longTasks.count()).toBe(0);
  });
});

describe('V2.6 项目生命周期服务：更新', () => {
  it('预研 → 启用立即写库，保留 createdAt、开始日期与其他字段；启用不保留结束日期', async () => {
    const created = await create({
      title: '将启动',
      description: '描述',
      note: '备注',
      priority: 'low',
      createdDate: '2026-02-01',
    });
    const updated = await updateLifecycleLongTask(
      created.id,
      { lifecycle: 'active', priority: 'medium' },
      created.updatedAt,
      { now: '2026-03-10T02:00:00.000Z', today: TODAY },
    );
    expect(updated).toEqual({
      ...created,
      lifecycle: 'active',
      endedAt: null,
      priority: 'medium',
      updatedAt: '2026-03-10T02:00:00.000Z',
    });
    expect(await db.longTasks.get(created.id)).toEqual(updated);
  });

  it('切到结束默认当天；可显式选择过去结束日；切回启用/预研清空结束日并保留其它字段', async () => {
    const created = await create({ title: '将结束' });
    const ended = await updateLifecycleLongTask(
      created.id,
      { lifecycle: 'ended' },
      created.updatedAt,
      { now: '2026-03-10T02:00:00.000Z', today: TODAY },
    );
    expect(ended.lifecycle).toBe('ended');
    expect(ended.endedAt).toBe(TODAY);

    const adjusted = await updateLifecycleLongTask(
      ended.id,
      { endedAt: '2026-03-05' },
      ended.updatedAt,
      { now: '2026-03-10T02:01:00.000Z', today: TODAY },
    );
    expect(adjusted.lifecycle).toBe('ended');
    expect(adjusted.endedAt).toBe('2026-03-05');

    const active = await updateLifecycleLongTask(
      adjusted.id,
      { lifecycle: 'active' },
      adjusted.updatedAt,
      { now: '2026-03-10T02:02:00.000Z', today: TODAY },
    );
    expect(active.lifecycle).toBe('active');
    expect(active.endedAt).toBeNull();
    expect(active.title).toBe(created.title);
    expect(active.createdAt).toBe(created.createdAt);

    const research = await updateLifecycleLongTask(
      active.id,
      { lifecycle: 'research' },
      active.updatedAt,
      { now: '2026-03-10T02:03:00.000Z', today: TODAY },
    );
    expect(research.lifecycle).toBe('research');
    expect(research.endedAt).toBeNull();
  });

  it('普通字段保存保留既有 lifecycle、结束日和创建时间；允许高优先级旧值并保留原值', async () => {
    const created = await create({ lifecycle: 'ended', endedAt: '2026-03-01', priority: 'high' });
    const updated = await updateLifecycleLongTask(
      created.id,
      { title: '新标题', description: '新描述', note: '新备注', priority: 'high' },
      created.updatedAt,
      { now: '2026-03-10T03:00:00.000Z', today: TODAY },
    );
    expect(updated).toMatchObject({
      title: '新标题',
      description: '新描述',
      note: '新备注',
      priority: 'high',
      lifecycle: 'ended',
      endedAt: '2026-03-01',
      createdAt: created.createdAt,
    });
    expect(updated.updatedAt).not.toBe(created.updatedAt);
  });

  it('只改创建日期时保留本地时分秒，并同步新模型的 startDate 与创建事件；其它字段原样', async () => {
    const created = await create({ lifecycle: 'active', createdDate: '2026-02-01' });
    const updated = await updateLifecycleLongTask(
      created.id,
      { createdDate: '2025-12-31' },
      created.updatedAt,
      { now: '2026-03-10T03:00:00.000Z', today: TODAY },
    );
    const date = new Date(updated.createdAt);
    expect([date.getFullYear(), date.getMonth(), date.getDate()]).toEqual([2025, 11, 31]);
    expect(updated.createdAt.slice(11)).toBe(created.createdAt.slice(11));
    expect(updated.startDate).toBe('2025-12-31');
    expect(updated.events[0]?.date).toBe('2025-12-31');
    expect(updated.lifecycle).toBe('active');
  });

  it('旧记录只读映射状态；普通更新不批量改旧 startDate 与事件，也不创建或删除规则版本', async () => {
    const legacy = await putLegacy({
      events: [
        { id: 'created', type: 'created', date: '2026-01-01', note: null, createdAt: NOW },
        { id: 'ended', type: 'ended', date: '2026-01-20', note: null, createdAt: NOW },
      ],
    });
    await db.longTaskRuleVersions.add({
      id: 'legacy-rule',
      taskId: legacy.id,
      versionNo: 1,
      effectiveFrom: '2026-01-01',
      spec: { kind: 'daily' },
      changeNote: null,
      createdAt: NOW,
    });
    const updated = await updateLifecycleLongTask(
      legacy.id,
      { lifecycle: 'ended', createdDate: '2025-11-11', description: '新描述' },
      legacy.updatedAt,
      { now: '2026-03-10T04:00:00.000Z', today: TODAY },
    );
    expect(updated).toMatchObject({
      lifecycle: 'ended',
      endedAt: '2026-01-20',
      description: '新描述',
      startDate: '2026-01-01',
    });
    expect(updated.events).toEqual(legacy.events);
    expect(updated.events[0]?.date).toBe('2026-01-01');
    expect(await db.longTaskRuleVersions.count()).toBe(1);
    expect((await db.longTaskRuleVersions.get('legacy-rule'))?.spec).toEqual({ kind: 'daily' });
  });

  it('乐观并发：expectedUpdatedAt 过期时拒绝，且不覆盖已变化的数据', async () => {
    const created = await create({ title: '并发项目' });
    await updateLifecycleLongTask(created.id, { lifecycle: 'active' }, created.updatedAt, {
      now: '2026-03-10T05:00:00.000Z',
      today: TODAY,
    });
    const before = (await db.longTasks.get(created.id))!;
    await expect(
      updateLifecycleLongTask(created.id, { lifecycle: 'ended' }, created.updatedAt, DEPS),
    ).rejects.toThrow('该长期任务已被其他操作修改，请刷新后重试。');
    expect(await db.longTasks.get(created.id)).toEqual(before);
  });

  it('拒绝更新不存在的、回收站内的项目以及非法字段；失败不产生写入', async () => {
    await expect(
      updateLifecycleLongTask('missing', { title: '不存在' }, NOW, DEPS),
    ).rejects.toThrow('长期任务不存在，可能已被删除。');
    const deleted = await putLegacy({ id: 'deleted-project', deletedAt: NOW });
    await expect(
      updateLifecycleLongTask(deleted.id, { title: '恢复前不可改' }, deleted.updatedAt, DEPS),
    ).rejects.toThrow('该长期任务已在回收站中。');
    const created = await create({ title: '校验字段' });
    const before = (await db.longTasks.get(created.id))!;
    await expect(
      updateLifecycleLongTask(created.id, { createdDate: '2026-02-30' }, created.updatedAt, DEPS),
    ).rejects.toThrow('请选择有效的创建日期。');
    await expect(
      updateLifecycleLongTask(created.id, { endedAt: 'bad' }, created.updatedAt, DEPS),
    ).rejects.toThrow('请选择有效的结束日期。');
    await expect(
      updateLifecycleLongTask(
        created.id,
        { priority: 'critical' as never },
        created.updatedAt,
        DEPS,
      ),
    ).rejects.toThrow('请选择有效的优先级。');
    expect(await db.longTasks.get(created.id)).toEqual(before);
  });

  it('updatedAt 严格递增：即使注入时钟早于原时间，也至少加 1ms', async () => {
    const created = await create({ title: '时钟回拨', lifecycle: 'active' });
    const updated = await updateLifecycleLongTask(
      created.id,
      { lifecycle: 'research' },
      created.updatedAt,
      { now: '2020-01-01T00:00:00.000Z', today: TODAY },
    );
    expect(Date.parse(updated.updatedAt)).toBe(Date.parse(created.updatedAt) + 1);
  });
});

describe('V2.6 项目生命周期服务：列表读取', () => {
  it('列出全部未删除记录（含归档），隐藏回收站记录，读取不写库', async () => {
    const research = await create({ title: '预研项目' });
    const archived = await create({ title: '已归档启用', lifecycle: 'active' });
    await db.longTasks.update(archived.id, { archivedAt: NOW });
    await create({ title: '回收站项目' }).then((task) =>
      db.longTasks.update(task.id, { deletedAt: NOW }),
    );
    const list = await listLifecycleLongTasks();
    expect(list.map((task) => task.title).sort()).toEqual(['已归档启用', '预研项目']);
    expect(list.find((task) => task.id === research.id)).toEqual(research);
  });
});
