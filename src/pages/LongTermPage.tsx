import { PageContainer } from '@/components/PageContainer';
import { QuickScrollButtons } from '@/components/QuickScrollButtons';
import { LongTasksPanel } from '@/features/long-tasks/LongTasksPanel';
import { toISODate } from '@/lib/period';

/**
 * 项目（长期任务）页：预研 / 启用 / 结束三态生命周期、轻量行内编辑和回收站。
 * 旧的重复规则字段只读兼容，不再在此页展示或执行。
 */
export function LongTermPage() {
  const today = toISODate(new Date());

  return (
    <>
      <PageContainer
        title="项目"
        description="长期推进的事情集中在这里：先预研，决定推进时启用，结束时记下实际结束日期。"
      >
        <LongTasksPanel today={today} variant="page" />
      </PageContainer>
      <QuickScrollButtons />
    </>
  );
}
