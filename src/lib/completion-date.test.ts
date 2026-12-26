import { describe, expect, it } from 'vitest';

import { completionDateOf } from '@/lib/completion-date';

describe('completionDateOf：实际完成日期的统一读取', () => {
  it('V2.4 保存的日历日期原样返回', () => {
    expect(completionDateOf('2026-12-20')).toBe('2026-12-20');
    expect(completionDateOf('2024-02-29')).toBe('2024-02-29');
  });

  it('缺失、空值或无法解析时返回 null，不擅自补今天', () => {
    expect(completionDateOf(null)).toBeNull();
    expect(completionDateOf(undefined)).toBeNull();
    expect(completionDateOf('')).toBeNull();
    expect(completionDateOf('不是日期')).toBeNull();
  });

  it('不存在的纯日期返回 null，而不是交给 Date 自动进位', () => {
    expect(completionDateOf('2026-02-30')).toBeNull();
    expect(completionDateOf('2026-13-01')).toBeNull();
  });

  it('历史完整时间戳按本地日历换算：晚上完成仍算当天', () => {
    const localLateNight = new Date(2026, 11, 20, 23, 30, 0);
    expect(completionDateOf(localLateNight.toISOString())).toBe('2026-12-20');
  });

  it('历史时间戳的时区跨日换算与本地日期一致', () => {
    const localEarlyMorning = new Date(2026, 0, 2, 0, 15, 0);
    expect(completionDateOf(localEarlyMorning.toISOString())).toBe('2026-01-02');
  });
});
