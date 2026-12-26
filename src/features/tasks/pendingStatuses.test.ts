import { describe, expect, it } from 'vitest';

import {
  EMPTY_PENDING_STATUSES,
  clearPendingStatus,
  effectivePendingForTask,
  pendingStatusChanges,
  pendingStatusCount,
  stagePendingStatus,
} from '@/features/tasks/pendingStatuses';

describe('状态分类页的待应用状态队列（纯函数）', () => {
  it('同一任务连续改多次只保留最终目标，且不修改原队列', () => {
    const first = stagePendingStatus(
      EMPTY_PENDING_STATUSES,
      'a',
      'doing',
      null,
      'done',
      '2026-12-20',
    );
    expect(first).toEqual({ a: { status: 'done', completedAt: '2026-12-20' } });
    expect(EMPTY_PENDING_STATUSES).toEqual({});

    const second = stagePendingStatus(first, 'a', 'doing', null, 'todo');
    expect(second).toEqual({ a: { status: 'todo', completedAt: null } });
    expect(first).toEqual({ a: { status: 'done', completedAt: '2026-12-20' } });
    expect(pendingStatusCount(second)).toBe(1);
    expect(pendingStatusChanges(second)).toEqual([{ id: 'a', status: 'todo', completedAt: null }]);
  });

  it('最终选回原始状态时清掉该项；重复选当前目标复用原对象', () => {
    const staged = stagePendingStatus(EMPTY_PENDING_STATUSES, 'a', 'todo', null, 'doing');
    expect(stagePendingStatus(staged, 'a', 'todo', null, 'doing')).toBe(staged);
    expect(stagePendingStatus(staged, 'a', 'todo', null, 'todo')).toEqual({});
    expect(pendingStatusCount(stagePendingStatus(staged, 'a', 'todo', null, 'todo'))).toBe(0);
  });

  it('撤销只移除指定任务，其他任务的待应用修改不受影响', () => {
    let pending = stagePendingStatus(EMPTY_PENDING_STATUSES, 'a', 'todo', null, 'doing');
    pending = stagePendingStatus(pending, 'b', 'todo', null, 'done', '2026-12-21');
    pending = stagePendingStatus(pending, 'c', 'doing', null, 'todo');
    const afterUndo = clearPendingStatus(pending, 'b');
    expect(afterUndo).toEqual({
      a: { status: 'doing', completedAt: null },
      c: { status: 'todo', completedAt: null },
    });
    expect(pending).toEqual({
      a: { status: 'doing', completedAt: null },
      b: { status: 'done', completedAt: '2026-12-21' },
      c: { status: 'todo', completedAt: null },
    });
    expect(clearPendingStatus(afterUndo, '不存在')).toBe(afterUndo);
  });

  it('批量修改按首次暂存顺序输出，每个任务只出现一次', () => {
    let pending = stagePendingStatus(
      EMPTY_PENDING_STATUSES,
      'b',
      'todo',
      null,
      'done',
      '2026-12-20',
    );
    pending = stagePendingStatus(pending, 'a', 'doing', null, 'todo');
    pending = stagePendingStatus(pending, 'b', 'todo', null, 'doing');
    expect(pendingStatusChanges(pending)).toEqual([
      { id: 'b', status: 'doing', completedAt: null },
      { id: 'a', status: 'todo', completedAt: null },
    ]);
    expect(pendingStatusChanges(EMPTY_PENDING_STATUSES)).toEqual([]);
  });

  it('完成与完成日期作为同一条修改暂存；改回非完成时清除目标日期', () => {
    let pending = stagePendingStatus(
      EMPTY_PENDING_STATUSES,
      'a',
      'doing',
      null,
      'done',
      '2026-12-19',
    );
    expect(pending.a).toEqual({ status: 'done', completedAt: '2026-12-19' });
    pending = stagePendingStatus(pending, 'a', 'doing', null, 'todo');
    expect(pending.a).toEqual({ status: 'todo', completedAt: null });
  });

  it('撤销已完成任务的状态修改时，原始完成日期不受影响（不改入参）', () => {
    const original = '2026-12-01T09:30:00.000Z';
    const pending = stagePendingStatus(EMPTY_PENDING_STATUSES, 'a', 'done', original, 'todo');
    expect(pending.a).toEqual({ status: 'todo', completedAt: null });
    expect(clearPendingStatus(pending, 'a')).toEqual({});
    // 原始值只是被读取用于比较，并未被重写。
    expect(original).not.toBe('2026-12-01');
  });

  it('已完成仅修改完成日期也是有效暂存；选回原日期则清除', () => {
    const original = '2026-12-01T09:30:00.000Z';
    const changed = stagePendingStatus(
      EMPTY_PENDING_STATUSES,
      'a',
      'done',
      original,
      'done',
      '2026-12-02',
    );
    expect(changed.a).toEqual({ status: 'done', completedAt: '2026-12-02' });
    expect(
      stagePendingStatus(EMPTY_PENDING_STATUSES, 'a', 'done', original, 'done', '2026-12-01'),
    ).toEqual({});
    expect(effectivePendingForTask({ status: 'done', completedAt: original }, changed.a)).toEqual(
      changed.a,
    );
  });

  it('历史已完成但无日期时，可以暂存补充日期；无日期不算有效日期修改', () => {
    const pending = stagePendingStatus(
      EMPTY_PENDING_STATUSES,
      'a',
      'done',
      null,
      'done',
      '2026-12-02',
    );
    expect(pending.a).toEqual({ status: 'done', completedAt: '2026-12-02' });
    expect(stagePendingStatus(EMPTY_PENDING_STATUSES, 'a', 'done', null, 'done', null)).toEqual({});
  });

  it('有效待应用项按目标状态或目标完成日期判断', () => {
    expect(
      effectivePendingForTask(
        { status: 'done', completedAt: '2026-12-01' },
        { status: 'done', completedAt: '2026-12-01' },
      ),
    ).toBeNull();
    expect(
      effectivePendingForTask(
        { status: 'todo', completedAt: null },
        { status: 'done', completedAt: '2026-12-01' },
      ),
    ).toEqual({ status: 'done', completedAt: '2026-12-01' });
  });
});
