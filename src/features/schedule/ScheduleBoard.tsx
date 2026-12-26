import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { useLiveQuery } from 'dexie-react-hooks';
import { App, Button, DatePicker, Dropdown, Input, Tag } from 'antd';
import dayjs from 'dayjs';

import { LoadingState } from '@/components/states/LoadingState';
import type { Task, TaskPriority, TaskStatus } from '@/domain/types';
import { addDays, parseISODate, toISODate, type ISODate } from '@/lib/period';
import { completionDateOf } from '@/lib/completion-date';
import { InlineEditableText } from '@/features/schedule/InlineEditableText';
import { CompletionDateModal } from '@/features/tasks/CompletionDateModal';
import { TaskActionsMenu } from '@/features/tasks/TaskActionsMenu';
import { TaskFormDrawer } from '@/features/tasks/TaskFormDrawer';
import { indexLongTaskOptions, resolveTaskProject } from '@/features/long-tasks/task-project';
import type { TaskProjectDisplay } from '@/features/long-tasks/task-project';
import {
  PRIORITY_META,
  PRIORITY_ORDER,
  Pill,
  STATUS_META,
  STATUS_ORDER,
  taskAlertOf,
} from '@/features/schedule/task-meta';
import { listLongTaskOptions } from '@/services/lookups';
import type { LongTaskOption } from '@/services/lookups';
import { createTask, queryTasks, updateTask } from '@/services/tasks/service';

const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

/** 初始向上/向下各铺多少天，滚到边缘时再按同样的步长继续铺。 */
const INITIAL_PAST_DAYS = 30;
const INITIAL_FUTURE_DAYS = 60;
const PAGE_DAYS = 30;
const EDGE_THRESHOLD = 120;

function weekdayName(date: ISODate): string {
  return WEEKDAY_NAMES[parseISODate(date).getDay()] ?? '';
}

function addDaysIso(date: ISODate, amount: number): ISODate {
  return toISODate(addDays(parseISODate(date), amount));
}

function daysBetween(from: ISODate, to: ISODate): ISODate[] {
  const days: ISODate[] = [];
  let cursor = from;
  // 最多一年，避免异常输入把内存撑爆。
  for (let index = 0; index < 370 && cursor <= to; index += 1) {
    days.push(cursor);
    cursor = addDaysIso(cursor, 1);
  }
  return days;
}

/**
 * 一行任务：标题 / 详情 / 优先级 / 状态 / 截止时间。备注已迁入 V3 笔记模块。
 * 文本类字段「失焦即保存」；保存失败会提示并保留输入。
 */
function TaskRow({
  task,
  today,
  project,
  onEdit,
}: {
  task: Task;
  today: ISODate;
  project: TaskProjectDisplay | null;
  onEdit: (id: string) => void;
}) {
  const { message } = App.useApp();
  const [saving, setSaving] = useState(false);
  const [completionOpen, setCompletionOpen] = useState(false);

  const alert = taskAlertOf(task, today);
  const overdue = alert === 'overdue';
  const dueToday = alert === 'due-today';

  async function save(patch: Parameters<typeof updateTask>[1]) {
    setSaving(true);
    try {
      await updateTask(task.id, patch);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败，请重试。');
    } finally {
      setSaving(false);
    }
  }

  return (
    <article
      className={`task-row${overdue ? ' is-overdue' : ''}${dueToday ? ' is-due-today' : ''}${
        task.status === 'done' ? ' is-done' : ''
      }`}
      aria-label={`任务 ${task.title}`}
      data-task-id={task.id}
    >
      <div className="task-row__cell task-row__cell--title">
        <InlineEditableText
          value={task.title}
          ariaLabel="任务标题"
          className="task-row__title"
          disabled={saving}
          onSave={(next) => {
            const trimmed = next.trim();
            if (trimmed.length === 0 || trimmed === task.title) return;
            return save({ title: trimmed });
          }}
        />
        {project ? (
          <span
            className={`task-row__project${project.available ? '' : ' is-unavailable'}`}
            title={project.title}
          >
            {project.text}
          </span>
        ) : null}
      </div>

      <div className="task-row__cell task-row__cell--detail">
        <InlineEditableText
          value={task.description}
          ariaLabel="任务详情"
          className="task-row__detail"
          allowNewline
          allowExpand
          disabled={saving}
          onSave={(next) => {
            if (next === task.description) return;
            return save({ description: next });
          }}
        />
      </div>

      <div className="task-row__cell task-row__cell--priority">
        <Dropdown
          trigger={['click']}
          menu={{
            items: PRIORITY_ORDER.map((value) => ({
              key: value,
              label: <Pill {...PRIORITY_META[value]} />,
            })),
            onClick: ({ key }) => void save({ priority: key as TaskPriority }),
          }}
        >
          <button type="button" className="task-pill-btn" aria-label="优先级">
            <Pill {...PRIORITY_META[task.priority]} />
          </button>
        </Dropdown>
      </div>

      <div className="task-row__cell task-row__cell--status">
        <Dropdown
          trigger={['click']}
          menu={{
            items: STATUS_ORDER.map((value) => ({
              key: value,
              label: <Pill {...STATUS_META[value]} />,
            })),
            onClick: ({ key }) => {
              const nextStatus = key as TaskStatus;
              if (nextStatus === 'done') {
                setCompletionOpen(true);
                return;
              }
              void save({ status: nextStatus, completedAt: null });
            },
          }}
        >
          <button type="button" className="task-pill-btn" aria-label="状态">
            <Pill {...STATUS_META[task.status]} />
          </button>
        </Dropdown>
      </div>

      <div className="task-row__cell task-row__cell--due">
        <DatePicker
          size="small"
          variant="borderless"
          className="task-row__date"
          value={task.dueDate ? dayjs(task.dueDate) : null}
          aria-label="截止时间"
          placeholder="—"
          status={overdue ? 'error' : dueToday ? 'warning' : undefined}
          onChange={(value) => void save({ dueDate: value ? value.format('YYYY-MM-DD') : null })}
        />
      </div>

      <div className="task-row__cell task-row__actions">
        <TaskActionsMenu
          task={task}
          disabled={saving}
          onEdit={() => onEdit(task.id)}
          onDeleted={() => {
            setCompletionOpen(false);
          }}
        />
      </div>

      <CompletionDateModal
        open={completionOpen}
        initialDate={completionDateOf(task.completedAt)}
        onCancel={() => setCompletionOpen(false)}
        onConfirm={(date) => {
          setCompletionOpen(false);
          void save({ status: 'done', completedAt: date });
        }}
      />
    </article>
  );
}

/** 每天一组：日期标题 + 任务行 + 原位快速新增（新任务落在当天最下方）。 */
function DayGroup({
  date,
  today,
  tasks,
  longTaskIndex,
  onEdit,
}: {
  date: ISODate;
  today: ISODate;
  tasks: Task[];
  longTaskIndex: ReadonlyMap<string, LongTaskOption> | null;
  onEdit: (id: string) => void;
}) {
  const [draft, setDraft] = useState('');
  const [adding, setAdding] = useState(false);
  const isToday = date === today;
  const overdueCount = tasks.filter((task) => taskAlertOf(task, today) === 'overdue').length;
  const dueTodayCount = tasks.filter((task) => taskAlertOf(task, today) === 'due-today').length;
  const headState = overdueCount > 0 ? ' is-overdue' : dueTodayCount > 0 ? ' is-due-today' : '';

  async function submit() {
    const title = draft.trim();
    if (title.length === 0) return;
    setAdding(true);
    try {
      await createTask({ title, planDate: date });
      setDraft('');
    } finally {
      setAdding(false);
    }
  }

  return (
    <section
      className={`day-group${isToday ? ' day-group--today' : ''}${
        tasks.length === 0 ? ' day-group--empty' : ''
      }`}
      aria-label={`${date} 的安排`}
      data-date={date}
    >
      <header className={`day-group__head${headState}`}>
        <div className="day-group__head-main">
          <span className="day-group__date">{date.slice(5)}</span>
          <span className="day-group__weekday">{weekdayName(date)}</span>
          {isToday ? (
            <Tag color={overdueCount > 0 ? 'red' : 'blue'} bordered={false}>
              今天
            </Tag>
          ) : null}
          {overdueCount > 0 ? (
            <Tag color="red" bordered={false}>
              逾期 {overdueCount}
            </Tag>
          ) : null}
          {overdueCount === 0 && dueTodayCount > 0 ? (
            <Tag color="gold" bordered={false}>
              今日到期 {dueTodayCount}
            </Tag>
          ) : null}
        </div>
        <span className="day-group__count">{tasks.length} 项</span>
      </header>

      {tasks.map((task) => (
        <TaskRow
          key={task.id}
          task={task}
          today={today}
          project={resolveTaskProject(task.longTaskId, longTaskIndex)}
          onEdit={onEdit}
        />
      ))}

      <Input
        size="small"
        variant="borderless"
        className="day-group__add"
        placeholder="+ 添加一件事，回车保存"
        value={draft}
        disabled={adding}
        onChange={(event) => setDraft(event.target.value)}
        onPressEnter={() => void submit()}
      />
    </section>
  );
}

export interface ScheduleBoardProps {
  selectedDate: ISODate;
  today: ISODate;
  weekStart: number;
  onSelectDate: (date: ISODate) => void;
  /** 页面的滚动容器（左栏），用于连续滚动与日期联动。 */
  scrollContainerRef?: React.RefObject<HTMLElement | null>;
}

/**
 * 左栏：连续滚动的日程。
 *
 * - 上方是周导航与周条，点击/跳转会把对应日期滚到顶部；
 * - 向下滚动靠近边缘时继续铺未来日期，向上滚动则继续铺过去日期；
 * - 滚动时把「当前顶部那一天」回报给页面，日历（跳转到日期）与周条随之定位。
 */
export function ScheduleBoard({
  selectedDate,
  today,
  weekStart,
  onSelectDate,
  scrollContainerRef,
}: ScheduleBoardProps) {
  const [range, setRange] = useState(() => ({
    from: addDaysIso(today, -INITIAL_PAST_DAYS),
    to: addDaysIso(today, INITIAL_FUTURE_DAYS),
  }));
  const days = useMemo(() => daysBetween(range.from, range.to), [range]);

  const page = useLiveQuery(
    () =>
      queryTasks(
        { planFrom: range.from, planTo: range.to, status: 'all', archived: 'active' },
        { key: 'createdAt', direction: 'asc' },
        { page: 1, pageSize: 1000 },
      ),
    [range.from, range.to],
    undefined,
  );

  const grouped = useMemo(() => {
    const map = new Map<ISODate, Task[]>();
    for (const task of page?.items ?? []) {
      if (task.planDate === null) continue;
      const list = map.get(task.planDate) ?? [];
      list.push(task);
      map.set(task.planDate, list);
    }
    // 同一天内按创建时间升序，创建时间相同再按 id——保证新建的永远排在当天最下方。
    for (const list of map.values()) {
      list.sort((left, right) => {
        const byCreated = left.createdAt.localeCompare(right.createdAt);
        return byCreated !== 0 ? byCreated : left.id.localeCompare(right.id);
      });
    }
    return map;
  }, [page]);

  const longTaskOptions = useLiveQuery(() => listLongTaskOptions(), []);
  const longTaskIndex = useMemo(() => indexLongTaskOptions(longTaskOptions), [longTaskOptions]);
  const visibleDays = useMemo(
    () =>
      days.filter(
        (date) => (grouped.get(date)?.length ?? 0) > 0 || date === today || date === selectedDate,
      ),
    [days, grouped, today, selectedDate],
  );

  const weekDays = useMemo(() => {
    const base = startOfWeekDate(selectedDate, weekStart);
    return Array.from({ length: 7 }, (_, index) => addDaysIso(base, index));
  }, [selectedDate, weekStart]);

  const [calendarOpen, setCalendarOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const monthCells = useMemo(() => {
    const base = startOfWeekDate(`${selectedDate.slice(0, 7)}-01` as ISODate, weekStart);
    return Array.from({ length: 42 }, (_, index) => addDaysIso(base, index));
  }, [selectedDate, weekStart]);
  const monthLabel = `${selectedDate.slice(0, 4)} 年 ${Number(selectedDate.slice(5, 7))} 月`;
  const weekdayLabels = useMemo(() => weekDays.map((date) => weekdayName(date)), [weekDays]);

  const scrollRequest = useRef<ISODate | null>(null);
  const lastTopDay = useRef<ISODate | null>(null);
  const anchorScrollHeight = useRef<number | null>(null);
  const initialScrollDone = useRef(false);
  const earlierEdgeReached = useRef(false);
  const laterEdgeReached = useRef(false);

  const ensureRange = useCallback((date: ISODate) => {
    setRange((current) => {
      if (date >= current.from && date <= current.to) return current;
      return {
        from: date < current.from ? addDaysIso(date, -PAGE_DAYS) : current.from,
        to: date > current.to ? addDaysIso(date, PAGE_DAYS) : current.to,
      };
    });
  }, []);

  const goTo = useCallback(
    (date: ISODate) => {
      ensureRange(date);
      scrollRequest.current = date;
      lastTopDay.current = date;
      onSelectDate(date);
    },
    [ensureRange, onSelectDate],
  );

  // 显式导航（周条/上一周/下一周/跳到日期/回到本周）后，把目标日期滚到顶部。
  useLayoutEffect(() => {
    const target = scrollRequest.current;
    const container = scrollContainerRef?.current;
    if (!target || !container) return;
    const node = container.querySelector<HTMLElement>(`[data-date="${target}"]`);
    if (!node) return;
    scrollRequest.current = null;
    scrollDateIntoView(container, node);
    // calendarOpen 变化会改变吸顶高度，需要重新对齐一次，否则当天会被月历顶到视口外。
  }, [calendarOpen, days, selectedDate, scrollContainerRef]);

  // 首次内容渲染后把今天滚到顶部，保证「最上面那天」= 日历定位的日期。
  useLayoutEffect(() => {
    if (initialScrollDone.current || page === undefined) return;
    const container = scrollContainerRef?.current;
    if (!container) return;
    const node = container.querySelector<HTMLElement>(`[data-date="${today}"]`);
    if (!node) return;
    scrollDateIntoView(container, node);
    lastTopDay.current = today;
    initialScrollDone.current = true;
  }, [days, page, scrollContainerRef, today]);

  const extendEarlier = useCallback(() => {
    const container = scrollContainerRef?.current;
    if (!container) return;
    anchorScrollHeight.current = container.scrollHeight;
    setRange((current) => ({ from: addDaysIso(current.from, -PAGE_DAYS), to: current.to }));
  }, [scrollContainerRef]);

  const extendLater = useCallback(() => {
    setRange((current) => ({ from: current.from, to: addDaysIso(current.to, PAGE_DAYS) }));
  }, []);

  // 向上补日期后，把滚动位置按新增长度下移，视觉上停在原处。
  useLayoutEffect(() => {
    const container = scrollContainerRef?.current;
    if (!container || anchorScrollHeight.current === null) return;
    const delta = container.scrollHeight - anchorScrollHeight.current;
    anchorScrollHeight.current = null;
    if (delta > 0) container.scrollTop += delta;
  }, [days, scrollContainerRef]);

  useEffect(() => {
    const container = scrollContainerRef?.current;
    if (!container) return;

    let frame = 0;
    const handleScroll = () => {
      if (frame !== 0) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        // 空日期被折叠后，向上扩展的日期可能不产生任何新高度。若每次滚动事件都继续扩
        // 展，会在贴边期间无限拉长范围并挤掉今天。每次进入边缘区域只扩展到下一页，
        // 离开边缘后重新允许扩展（仍保留原本的连续滚动加载）。
        const nearTop = container.scrollTop < EDGE_THRESHOLD;
        if (!nearTop) {
          earlierEdgeReached.current = false;
        } else if (!earlierEdgeReached.current) {
          earlierEdgeReached.current = true;
          extendEarlier();
        }
        const nearBottom =
          container.scrollTop + container.clientHeight > container.scrollHeight - EDGE_THRESHOLD;
        if (!nearBottom) {
          laterEdgeReached.current = false;
        } else if (!laterEdgeReached.current) {
          laterEdgeReached.current = true;
          extendLater();
        }

        const top = container.getBoundingClientRect().top + stickyOffset(container);
        const nodes = container.querySelectorAll<HTMLElement>('[data-date]');
        for (const node of nodes) {
          const rect = node.getBoundingClientRect();
          if (rect.bottom > top + 2) {
            const date = node.dataset.date;
            if (date && date !== lastTopDay.current) {
              lastTopDay.current = date;
              onSelectDate(date);
            }
            break;
          }
        }
      });
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      if (frame !== 0) window.cancelAnimationFrame(frame);
      container.removeEventListener('scroll', handleScroll);
    };
  }, [extendEarlier, extendLater, onSelectDate, scrollContainerRef]);

  const isCurrentWeek = weekDays.includes(today);
  const weekLabel = `${weekDays[0] ?? selectedDate} ~ ${(weekDays[6] ?? selectedDate).slice(5)}`;

  return (
    <div className="schedule-board">
      <div className="schedule-board__top">
        <div className="week-nav">
          <Button
            size="small"
            type="text"
            aria-label="上一周"
            title="上一周"
            onClick={() => goTo(addDaysIso(selectedDate, -7))}
          >
            ‹
          </Button>
          <span className="week-nav__label" aria-live="polite">
            {weekLabel}
            {isCurrentWeek ? <span className="week-nav__current">本周</span> : null}
          </span>
          <Button
            size="small"
            type="text"
            aria-label="下一周"
            title="下一周"
            onClick={() => goTo(addDaysIso(selectedDate, 7))}
          >
            ›
          </Button>
          <Button size="small" type="link" disabled={isCurrentWeek} onClick={() => goTo(today)}>
            回到本周
          </Button>
          <Button
            size="small"
            type="link"
            aria-label={calendarOpen ? '收起月历' : '展开月历'}
            onClick={() => {
              // 展开/收起会改变吸顶高度，重排后把当前选中日重新对齐到顶部。
              if (!calendarOpen) scrollRequest.current = selectedDate;
              setCalendarOpen((open) => !open);
            }}
          >
            {calendarOpen ? '收起月历' : '展开月历'}
          </Button>
          <DatePicker
            size="small"
            variant="borderless"
            value={dayjs(selectedDate)}
            aria-label="跳转到日期"
            allowClear={false}
            style={{ width: 128 }}
            onChange={(value) => {
              if (value) goTo(value.format('YYYY-MM-DD'));
            }}
          />
        </div>

        <nav className="week-strip" aria-label="选择日期">
          {weekDays.map((date) => {
            const isToday = date === today;
            const isSelected = date === selectedDate;
            const dateTasks = grouped.get(date) ?? [];
            const count = dateTasks.length;
            const hasOverdue = dateTasks.some((task) => taskAlertOf(task, today) === 'overdue');
            return (
              <button
                key={date}
                type="button"
                className={`week-strip__day${isToday ? ' is-today' : ''}${
                  isSelected ? ' is-selected' : ''
                }${hasOverdue ? ' is-overdue' : ''}`}
                aria-pressed={isSelected}
                aria-label={`${date} ${weekdayName(date)}${isToday ? '（今天）' : ''}${
                  hasOverdue ? '（有逾期）' : ''
                }`}
                onClick={() => goTo(date)}
              >
                <span className="week-strip__weekday">{weekdayName(date)}</span>
                <span className="week-strip__date">{date.slice(8)}</span>
                <span className="week-strip__count">{count === 0 ? '·' : count}</span>
              </button>
            );
          })}
        </nav>

        {calendarOpen ? (
          <div className="month-calendar" role="group" aria-label="月历">
            <div className="month-calendar__head">
              <span className="month-calendar__label">{monthLabel}</span>
              <Button size="small" type="text" onClick={() => setCalendarOpen(false)}>
                收起
              </Button>
            </div>
            <div className="month-calendar__grid">
              {weekdayLabels.map((label) => (
                <span key={label} className="month-calendar__weekday">
                  {label}
                </span>
              ))}
              {monthCells.map((date) => {
                const outside = date.slice(0, 7) !== selectedDate.slice(0, 7);
                const dateTasks = grouped.get(date) ?? [];
                const count = dateTasks.length;
                const hasOverdue = dateTasks.some((task) => taskAlertOf(task, today) === 'overdue');
                const hasDueToday = dateTasks.some(
                  (task) => taskAlertOf(task, today) === 'due-today',
                );
                return (
                  <button
                    key={date}
                    type="button"
                    className={`month-calendar__cell${outside ? ' is-outside' : ''}${
                      date === today ? ' is-today' : ''
                    }${date === selectedDate ? ' is-selected' : ''}${
                      hasOverdue ? ' is-overdue' : ''
                    }${hasDueToday ? ' is-due-today' : ''}`}
                    aria-label={
                      hasOverdue
                        ? `选择 ${date}（有逾期）`
                        : hasDueToday
                          ? `选择 ${date}（今日到期）`
                          : `选择 ${date}`
                    }
                    onClick={() => goTo(date)}
                  >
                    <span>{Number(date.slice(8, 10))}</span>
                    {count > 0 ? <span className="month-calendar__count">{count}</span> : null}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        <div className="task-table__head" aria-hidden="true">
          <span>标题</span>
          <span>详情</span>
          <span>优先级</span>
          <span>状态</span>
          <span>截止时间</span>
          <span />
        </div>
      </div>

      {page === undefined ? (
        <LoadingState tip="正在读取本安排…" />
      ) : (
        <div className="day-list">
          {visibleDays.map((date) => (
            <DayGroup
              key={date}
              date={date}
              today={today}
              tasks={grouped.get(date) ?? []}
              longTaskIndex={longTaskIndex}
              onEdit={setEditId}
            />
          ))}
        </div>
      )}

      {editId !== null ? (
        <TaskFormDrawer open taskId={editId} presentation="modal" onClose={() => setEditId(null)} />
      ) : null}
    </div>
  );
}

function stickyOffset(container: HTMLElement): number {
  return container.querySelector<HTMLElement>('.schedule-board__top')?.offsetHeight ?? 0;
}

/** 把某一天滚到「吸顶头部下沿」：按渲染后的矩形反复校正，避免布局测量误差。 */
function scrollDateIntoView(container: HTMLElement, node: HTMLElement): void {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const offset =
      node.getBoundingClientRect().top -
      container.getBoundingClientRect().top -
      stickyOffset(container);
    if (Math.abs(offset) < 1) return;
    container.scrollTop = Math.max(0, container.scrollTop + offset);
  }
}

function startOfWeekDate(date: ISODate, weekStart: number): ISODate {
  const current = parseISODate(date);
  const weekday = current.getDay() === 0 ? 7 : current.getDay();
  const delta = (weekday - weekStart + 7) % 7;
  return toISODate(addDays(current, -delta));
}

/** 供页面计算周区间：返回 7 个连续日期。 */
export function weekDates(selectedDate: ISODate, weekStart: number): ISODate[] {
  const base = startOfWeekDate(selectedDate, weekStart);
  return Array.from({ length: 7 }, (_, index) => addDaysIso(base, index));
}
