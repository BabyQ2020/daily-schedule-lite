import type { ISODate } from '@/lib/period';
import { isValidISODate, toISODate } from '@/lib/period';

/**
 * 读取任务的「实际完成日期」。
 *
 * V2.4 起，用户在完成日期弹窗中选择的日期保存为本地日历 YYYY-MM-DD；
 * 旧数据仍可能是完整 ISO 时间戳，这里统一换算为本地日历日期。
 * 缺失或无法解析时返回 null，调用方应显示「未记录」而不是自动补今天。
 */
export function completionDateOf(completedAt: string | null | undefined): ISODate | null {
  if (!completedAt) {
    return null;
  }
  if (isValidISODate(completedAt)) {
    return completedAt;
  }
  // 纯日期但日期不存在（例如 2 月 30 日）不能交给 Date 自动进位成另一天。
  if (/^\d{4}-\d{2}-\d{2}$/.test(completedAt)) {
    return null;
  }
  const parsed = new Date(completedAt);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return toISODate(parsed);
}
