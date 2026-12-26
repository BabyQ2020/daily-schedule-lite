import { App } from 'antd';
import { useEffect } from 'react';

import { toISODate } from '@/lib/period';
import { autoStartDueTodoTasks } from '@/services/tasks/service';

/** 兜底检查间隔：即使标签页曾被挂起、定时器漂移或系统时钟被调整，也能尽快追上。 */
export const AUTO_START_POLL_INTERVAL_MS = 30_000;

const MIDNIGHT_GRACE_MS = 50;

const systemNow = () => new Date();

/** 距下一个本地日历日 00:00 的等待时间；加少量宽限，避免定时器提前毫秒级唤醒。 */
export function delayUntilNextLocalMidnight(now: Date): number {
  const nextMidnight = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    0,
    MIDNIGHT_GRACE_MS,
  );
  return Math.max(1, nextMidnight.getTime() - now.getTime());
}

export interface AutoStartDueTodoTasksProps {
  /** 仅供测试注入系统时间。 */
  now?: () => Date;
  /** 仅供测试缩短兜底检查间隔。 */
  pollIntervalMs?: number;
}

/**
 * 全局待办自动开始观察器：不渲染界面，只负责在合适时机调用幂等的服务函数。
 *
 * 触发时机：应用启动/重新打开时立即补偿一次；运行期间本地日期到达午夜时触发；
 * 页面重新可见、窗口重新获得焦点或从往返缓存恢复时立即补偿；另有定期兜底检查。
 * 只操作已持久化的待办任务，不改写页面的普通编辑表单或内存中的待应用队列。
 */
export function AutoStartDueTodoTasks({
  now = systemNow,
  pollIntervalMs = AUTO_START_POLL_INTERVAL_MS,
}: AutoStartDueTodoTasksProps = {}): null {
  const { message } = App.useApp();

  useEffect(() => {
    let disposed = false;
    let sweeping = false;
    let warned = false;
    let midnightTimer: number | undefined;

    const sweep = async () => {
      if (disposed || sweeping) return;
      sweeping = true;
      try {
        const current = now();
        const promoted = await autoStartDueTodoTasks({
          today: toISODate(current),
          now: current.toISOString(),
        });
        if (disposed) return;
        if (promoted.length > 0) {
          message.success(`已将 ${promoted.length} 项到期待办任务自动转为进行中`);
        }
        warned = false;
      } catch {
        // 事务失败时数据库保持原样。下一次触发会重试；连续失败只提示一次，避免打扰。
        if (!disposed && !warned) {
          warned = true;
          message.warning('到期待办自动转为进行中失败，稍后会自动重试。');
        }
      } finally {
        sweeping = false;
      }
    };

    const scheduleMidnight = () => {
      if (disposed) return;
      midnightTimer = window.setTimeout(() => {
        scheduleMidnight();
        void sweep();
      }, delayUntilNextLocalMidnight(now()));
    };

    const onFocus = () => {
      void sweep();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void sweep();
    };

    void sweep();
    scheduleMidnight();
    const pollTimer = window.setInterval(() => {
      void sweep();
    }, pollIntervalMs);
    window.addEventListener('focus', onFocus);
    window.addEventListener('pageshow', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      disposed = true;
      window.clearInterval(pollTimer);
      if (midnightTimer !== undefined) window.clearTimeout(midnightTimer);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pageshow', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [message, now, pollIntervalMs]);

  return null;
}
