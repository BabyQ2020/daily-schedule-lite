import { useRef, useState } from 'react';

import { useLiveQuery } from 'dexie-react-hooks';

import { QuickScrollButtons } from '@/components/QuickScrollButtons';
import { ScheduleBoard } from '@/features/schedule/ScheduleBoard';
import type { ISODate } from '@/lib/period';
import { DEFAULT_WEEK_START, toISODate } from '@/lib/period';
import { loadSettings } from '@/services/settings';

/**
 * 每日日程页：只负责普通任务的按天安排。
 *
 * 长期任务已独立到 `#/long-term`，本页不再渲染长期任务面板；
 * 周导航、连续日程、月历、行内编辑等交互全部沿用原有组件。
 */
export function SchedulePage() {
  const settings = useLiveQuery(() => loadSettings(), [], undefined);
  const [selectedDate, setSelectedDate] = useState<ISODate>(() => toISODate(new Date()));
  const leftRef = useRef<HTMLElement>(null);

  const today = toISODate(new Date());
  const weekStart = settings?.weekStart ?? DEFAULT_WEEK_START;

  return (
    <div className="schedule-page">
      <header className="schedule-head">
        <div>
          <h1 className="schedule-head__title">每日日程</h1>
          <p className="schedule-head__sub">
            按天安排要做的事；长期推进的事情，请在左侧「项目」中维护。
          </p>
        </div>
      </header>

      <div className="schedule-layout">
        <section className="schedule-left" aria-label="每日日程" ref={leftRef}>
          <ScheduleBoard
            selectedDate={selectedDate}
            today={today}
            weekStart={weekStart}
            onSelectDate={setSelectedDate}
            scrollContainerRef={leftRef}
          />
        </section>
      </div>
      <QuickScrollButtons containerRef={leftRef} />
    </div>
  );
}
