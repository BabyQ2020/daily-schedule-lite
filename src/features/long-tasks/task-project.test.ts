import { describe, expect, it } from 'vitest';

import type { LongTaskOption } from '@/services/lookups';

import { indexLongTaskOptions, resolveTaskProject } from './task-project';

function option(overrides: Partial<LongTaskOption> = {}): LongTaskOption {
  return {
    id: 'long-a',
    title: '完善日程管理工具',
    archivedAt: null,
    deletedAt: null,
    ...overrides,
  };
}

describe('每日任务的所属项目展示', () => {
  it('未关联项目、选项尚未加载或列表为空时都不显示项目标签', () => {
    const index = indexLongTaskOptions([option()]);
    expect(resolveTaskProject(null, index)).toBeNull();
    expect(resolveTaskProject(undefined, index)).toBeNull();
    expect(resolveTaskProject('long-a', null)).toBeNull();
    expect(resolveTaskProject('long-a', indexLongTaskOptions(undefined))).toBeNull();
    expect(resolveTaskProject('long-a', indexLongTaskOptions([]))?.text).toBe('所属项目已删除');
  });

  it('按 id 实时解析长期任务标题，不存储名称副本', () => {
    const onlyId = option({ id: 'long-a', title: '旧名称' });
    const renamed = option({ id: 'long-a', title: '新名称' });
    expect(resolveTaskProject('long-a', indexLongTaskOptions([onlyId]))).toEqual({
      text: '项目：旧名称',
      title: '旧名称',
      available: true,
    });
    expect(resolveTaskProject('long-a', indexLongTaskOptions([renamed]))?.text).toBe(
      '项目：新名称',
    );
  });

  it('已归档的长期任务仍可展示，并带有辅助标记', () => {
    const archived = option({ archivedAt: '2026-12-01T00:00:00.000Z' });
    expect(resolveTaskProject('long-a', indexLongTaskOptions([archived]))).toEqual({
      text: '项目：完善日程管理工具（已归档）',
      title: '完善日程管理工具',
      available: true,
    });
  });

  it('长期任务被软删除或不存在时不展示过期名称', () => {
    const deleted = option({ deletedAt: '2026-12-02T00:00:00.000Z' });
    for (const index of [indexLongTaskOptions([deleted]), indexLongTaskOptions([])]) {
      expect(resolveTaskProject('long-a', index)).toEqual({
        text: '所属项目已删除',
        title: '关联的长期任务已删除或不存在，可在编辑任务中清除或更换。',
        available: false,
      });
    }
  });
});
