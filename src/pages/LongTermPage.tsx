import { PageContainer } from '@/components/PageContainer';
import { LongTasksPanel } from '@/features/long-tasks/LongTasksPanel';
import { toISODate } from '@/lib/period';

/**
 * 长期任务页：承载原有的长期任务规则管理（新增 / 编辑 / 规则调整 / 单次例外 /
 * 排序 / 暂停 / 结束 / 重新启用）。
 *
 * 直接复用 `LongTasksPanel`，只把外层的双栏布局换成整页容器；
 * 规则引擎、守卫、仓储与数据保存方式都没有变化。
 */
export function LongTermPage() {
  const today = toISODate(new Date());

  return (
    <PageContainer
      title="长期任务"
      description="维护每天 / 每周 / 每月重复出现的任务；规则按日期生效，单次调整只影响当天。"
    >
      <LongTasksPanel today={today} variant="page" />
    </PageContainer>
  );
}
