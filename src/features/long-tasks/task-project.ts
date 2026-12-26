import type { LongTaskOption } from '@/services/lookups';

export interface TaskProjectDisplay {
  text: string;
  title: string;
  available: boolean;
}

/** 把长期任务轻量投影建成按 id 查找的索引，供每日任务卡片实时解析名称。 */
export function indexLongTaskOptions(
  options: readonly LongTaskOption[] | undefined,
): Map<string, LongTaskOption> | null {
  if (options === undefined) return null;
  return new Map(options.map((option) => [option.id, option]));
}

/**
 * 每日任务只保存 longTaskId；显示时按当前长期任务记录解析，绝不缓存名称副本。
 * 软删除期间保留关联 id 但不显示过期名称，恢复后自动恢复展示。
 */
export function resolveTaskProject(
  longTaskId: string | null | undefined,
  index: ReadonlyMap<string, LongTaskOption> | null | undefined,
): TaskProjectDisplay | null {
  if (!longTaskId || !index) return null;
  const longTask = index.get(longTaskId);
  if (!longTask || longTask.deletedAt !== null) {
    return {
      text: '所属项目已删除',
      title: '关联的长期任务已删除或不存在，可在编辑任务中清除或更换。',
      available: false,
    };
  }
  return {
    text: `项目：${longTask.title}${longTask.archivedAt ? '（已归档）' : ''}`,
    title: longTask.title,
    available: true,
  };
}
