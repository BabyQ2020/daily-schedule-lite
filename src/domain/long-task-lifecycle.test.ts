import { describe, expect, it } from 'vitest';

import type { LongTask } from '@/domain/long-task';
import {
  creationDateOf,
  isLongTaskLifecycleStatus,
  resolveLongTaskLifecycle,
  withCreationDate,
} from '@/domain/long-task-lifecycle';
import { toISODate } from '@/lib/period';

function task(overrides: Partial<LongTask> = {}): LongTask {
  return {
    id: 'long-test',
    title: '测试项目',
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
    createdAt: '2026-01-01T09:30:45.000Z',
    updatedAt: '2026-01-01T09:30:45.000Z',
    ...overrides,
  };
}

function event(type: LongTask['events'][number]['type'], date: string) {
  return { id: `${type}-${date}`, type, date, note: null, createdAt: '2026-01-01T00:00:00.000Z' };
}

describe('V2.6 项目三态生命周期读取', () => {
  it('明确写入的 lifecycle 优先于历史事件，旧规则字段不参与判定', () => {
    const record = task({
      lifecycle: 'research',
      endedAt: '2026-02-03',
      events: [event('created', '2026-01-01'), event('ended', '2026-02-03')],
    });
    expect(resolveLongTaskLifecycle(record)).toEqual({
      status: 'research',
      endedAt: null,
      createdOn: creationDateOf(record.createdAt),
      legacy: false,
    });
  });

  it.each([
    ['无事件的历史记录默认启用', [], 'active', null],
    ['created 视为启用', [event('created', '2026-01-01')], 'active', null],
    ['paused 视为预研', [event('paused', '2026-01-02')], 'research', null],
    [
      'resumed 视为启用',
      [event('paused', '2026-01-02'), event('resumed', '2026-01-03')],
      'active',
      null,
    ],
    [
      'ended 视为结束并取最后一个有效结束日',
      [event('created', '2026-01-01'), event('ended', '2026-02-01'), event('ended', '2026-02-03')],
      'ended',
      '2026-02-03',
    ],
    [
      'reopened 视为启用且不显示结束日',
      [event('ended', '2026-02-03'), event('reopened', '2026-02-04')],
      'active',
      null,
    ],
  ] as const)('旧记录：%s', (_, events, status, endedAt) => {
    const resolved = resolveLongTaskLifecycle(task({ events: [...events] }));
    expect(resolved.status).toBe(status);
    expect(resolved.endedAt).toBe(endedAt);
    expect(resolved.legacy).toBe(true);
  });

  it('明确 ended 只采用有效 endedAt；缺失或非法时不编造日期', () => {
    expect(
      resolveLongTaskLifecycle(task({ lifecycle: 'ended', endedAt: '2026-02-03' })).endedAt,
    ).toBe('2026-02-03');
    expect(resolveLongTaskLifecycle(task({ lifecycle: 'ended' })).endedAt).toBeNull();
    expect(
      resolveLongTaskLifecycle(task({ lifecycle: 'ended', endedAt: '2026-02-30' })).endedAt,
    ).toBeNull();
  });

  it('旧 ended 事件日期非法时不把非法字符串当作结束日', () => {
    const resolved = resolveLongTaskLifecycle(task({ events: [event('ended', '2026-13-01')] }));
    expect(resolved.status).toBe('ended');
    expect(resolved.endedAt).toBeNull();
  });

  it('isLongTaskLifecycleStatus 只接受三种明确状态', () => {
    expect(['research', 'active', 'ended'].every(isLongTaskLifecycleStatus)).toBe(true);
    for (const value of [undefined, null, '', 'paused', 'resumed']) {
      expect(isLongTaskLifecycleStatus(value)).toBe(false);
    }
  });
});

describe('V2.6 项目创建日期与创建时间戳', () => {
  it('旧记录没有 lifecycle 字段时只在内存映射，不修改原对象', () => {
    const record = task({ events: [event('paused', '2026-01-02')] });
    const snapshot = JSON.stringify(record);
    expect(resolveLongTaskLifecycle(record).status).toBe('research');
    expect(JSON.stringify(record)).toBe(snapshot);
  });

  it('creationDateOf 兼容 ISO 日期、完整时间戳和非法值', () => {
    expect(creationDateOf('2026-05-06')).toBe('2026-05-06');
    const timestamp = '2026-05-06T09:30:45.000Z';
    expect(creationDateOf(timestamp)).toBe(toISODate(new Date(timestamp)));
    expect(creationDateOf('2026-02-30')).toBeNull();
    expect(creationDateOf('not-a-date')).toBeNull();
    expect(creationDateOf('')).toBeNull();
    expect(creationDateOf(null)).toBeNull();
  });

  it('withCreationDate 只改本地日历日期并保留原时分秒毫秒', () => {
    const original = new Date(2026, 0, 5, 9, 30, 45, 123).toISOString();
    const next = new Date(withCreationDate(original, '2025-12-31'));
    expect([
      next.getFullYear(),
      next.getMonth(),
      next.getDate(),
      next.getHours(),
      next.getMinutes(),
      next.getSeconds(),
      next.getMilliseconds(),
    ]).toEqual([2025, 11, 31, 9, 30, 45, 123]);
  });

  it('历史 createdAt 无法解析时使用中午保存日期，仍得到稳定时间戳', () => {
    const next = new Date(withCreationDate('not-a-date', '2026-03-08'));
    expect([next.getFullYear(), next.getMonth(), next.getDate(), next.getHours()]).toEqual([
      2026, 2, 8, 12,
    ]);
  });
});
