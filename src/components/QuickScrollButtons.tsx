import { useCallback, useEffect, useState } from 'react';
import type { RefObject } from 'react';

import { VerticalAlignBottomOutlined, VerticalAlignTopOutlined } from '@ant-design/icons';
import { Tooltip } from 'antd';
import { useLocation } from 'react-router-dom';

interface ScrollMetrics {
  readonly scrollable: boolean;
  readonly atTop: boolean;
  readonly atBottom: boolean;
}

const EDGE_TOLERANCE = 1;

const INITIAL_METRICS: ScrollMetrics = { scrollable: false, atTop: true, atBottom: true };

/**
 * 找到当前页面真正负责滚动的容器。
 *
 * 每日日程把任务列表放在 `.schedule-left` 内部滚动；其余主要页面由文档滚动。
 * 传入的容器只有确实可滚动时才采用，否则回退到文档滚动元素。
 */
export function resolveScrollTarget(preferred?: HTMLElement | null): HTMLElement {
  if (preferred && preferred.scrollHeight > preferred.clientHeight + EDGE_TOLERANCE) {
    return preferred;
  }
  return (document.scrollingElement ?? document.documentElement) as HTMLElement;
}

export function measureScroll(target: HTMLElement): ScrollMetrics {
  const maxScrollTop = Math.max(0, target.scrollHeight - target.clientHeight);
  if (maxScrollTop <= EDGE_TOLERANCE) return INITIAL_METRICS;
  return {
    scrollable: true,
    atTop: target.scrollTop <= EDGE_TOLERANCE,
    atBottom: target.scrollTop >= maxScrollTop - EDGE_TOLERANCE,
  };
}

export function shouldReduceMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function scrollToEdge(target: HTMLElement, edge: 'top' | 'bottom'): void {
  const top = edge === 'top' ? 0 : Math.max(0, target.scrollHeight - target.clientHeight);
  target.scrollTo({ top, behavior: shouldReduceMotion() ? 'auto' : 'smooth' });
}

function sameMetrics(left: ScrollMetrics, right: ScrollMetrics): boolean {
  return (
    left.scrollable === right.scrollable &&
    left.atTop === right.atTop &&
    left.atBottom === right.atBottom
  );
}

interface QuickScrollButtonsProps {
  /** 页面内部独立滚动容器；不传时滚动整个文档。 */
  containerRef?: RefObject<HTMLElement | null>;
  /** 页面根节点，用于把滚动按钮挂在各自页面的语义结构内。 */
  className?: string;
}

/**
 * 通用页面快捷滚动：右下角纵向提供「返回顶部 / 前往底部」，到边即隐藏对应按钮。
 * 同时监听实际滚动容器的 scroll、窗口 resize 和内容变化，切换路由后重新测量。
 */
export function QuickScrollButtons({ containerRef, className }: QuickScrollButtonsProps) {
  const { pathname } = useLocation();
  const [metrics, setMetrics] = useState<ScrollMetrics>(INITIAL_METRICS);

  const measure = useCallback(() => {
    const target = resolveScrollTarget(containerRef?.current ?? null);
    const next = measureScroll(target);
    setMetrics((previous) => (sameMetrics(previous, next) ? previous : next));
  }, [containerRef]);

  useEffect(() => {
    measure();

    const onScrollOrResize = () => measure();
    // 捕获阶段同时覆盖文档滚动与任意内部滚动容器；实际的 daily 容器也显式监听。
    window.addEventListener('scroll', onScrollOrResize, { capture: true, passive: true });
    window.addEventListener('resize', onScrollOrResize, { passive: true });
    const internal = containerRef?.current ?? null;

    internal?.addEventListener('scroll', onScrollOrResize, { passive: true });
    window.requestAnimationFrame?.(measure);

    const mutationObserver = new MutationObserver(onScrollOrResize);
    if (document.body) {
      mutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }

    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onScrollOrResize);
    resizeObserver?.observe(document.documentElement);
    if (internal) resizeObserver?.observe(internal);

    return () => {
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
      internal?.removeEventListener('scroll', onScrollOrResize);
      mutationObserver.disconnect();
      resizeObserver?.disconnect();
    };
  }, [containerRef, measure, pathname]);

  const scroll = (edge: 'top' | 'bottom') => {
    scrollToEdge(resolveScrollTarget(containerRef?.current ?? null), edge);
  };

  const showTop = metrics.scrollable && !metrics.atTop;
  const showBottom = metrics.scrollable && !metrics.atBottom;

  return (
    <div
      className={`quick-scroll${className ? ` ${className}` : ''}`}
      role="group"
      aria-label="页面快速滚动"
    >
      {showTop ? (
        <Tooltip title="返回顶部" placement="left">
          <button
            type="button"
            className="quick-scroll__button"
            aria-label="返回顶部"
            onClick={() => scroll('top')}
          >
            <VerticalAlignTopOutlined aria-hidden="true" />
          </button>
        </Tooltip>
      ) : null}
      {showBottom ? (
        <Tooltip title="前往底部" placement="left">
          <button
            type="button"
            className="quick-scroll__button"
            aria-label="前往底部"
            onClick={() => scroll('bottom')}
          >
            <VerticalAlignBottomOutlined aria-hidden="true" />
          </button>
        </Tooltip>
      ) : null}
    </div>
  );
}
