import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  measureScroll,
  QuickScrollButtons,
  resolveScrollTarget,
  scrollToEdge,
  shouldReduceMotion,
} from './QuickScrollButtons';

type ScrollLayout = { clientHeight: number; scrollHeight: number; scrollTop: number };

const originalDescriptors = new Map<
  HTMLElement,
  Map<'clientHeight' | 'scrollHeight' | 'scrollTop' | 'scrollTo', PropertyDescriptor | undefined>
>();

/** jsdom 没有布局引擎，这里显式设置真实滚动容器的几何属性。 */
function setLayout(target: HTMLElement, layout: Partial<ScrollLayout>): void {
  let saved = originalDescriptors.get(target);
  if (!saved) {
    saved = new Map();
    originalDescriptors.set(target, saved);
  }
  for (const key of ['clientHeight', 'scrollHeight', 'scrollTop'] as const) {
    if (layout[key] === undefined) continue;
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(target, key));
    Object.defineProperty(target, key, {
      configurable: true,
      value: layout[key],
      writable: true,
    });
  }
}

/** 模拟浏览器的 scrollTo：移动到目标位置并发出一次 scroll 事件。 */
function installScrollTo(target: HTMLElement): ReturnType<typeof vi.fn> {
  const saved = originalDescriptors.get(target) ?? new Map();
  originalDescriptors.set(target, saved);
  if (!saved.has('scrollTo'))
    saved.set('scrollTo', Object.getOwnPropertyDescriptor(target, 'scrollTo'));
  const scrollTo = vi.fn((options: ScrollToOptions) => {
    setLayout(target, { scrollTop: options.top ?? 0 });
    fireEvent.scroll(target);
  });
  Object.defineProperty(target, 'scrollTo', {
    configurable: true,
    value: scrollTo,
    writable: true,
  });
  return scrollTo;
}

function documentScroller(): HTMLElement {
  const element = document.documentElement;
  if (document.scrollingElement !== element) {
    Object.defineProperty(document, 'scrollingElement', {
      configurable: true,
      get: () => element,
    });
  }
  return element;
}

const baseMatchMedia = window.matchMedia;

/** 默认让页面动画正常启用；减少动态效果的用例会单独覆盖。 */
function useNormalMotion(): void {
  window.matchMedia = ((query: string) => {
    const list = baseMatchMedia(query);
    return query.includes('prefers-reduced-motion') ? { ...list, matches: false } : list;
  }) as typeof window.matchMedia;
}

beforeEach(() => {
  useNormalMotion();
});

afterEach(() => {
  window.matchMedia = baseMatchMedia;
  for (const [element, saved] of originalDescriptors) {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(element, key, descriptor);
      else Reflect.deleteProperty(element, key);
    }
  }
  originalDescriptors.clear();
});

describe('滚动度量、目标容器与减少动画', () => {
  it('在顶部、中部、底部返回正确度量；不可滚动时不显示任何按钮', () => {
    const target = document.createElement('div');
    setLayout(target, { clientHeight: 400, scrollHeight: 1000, scrollTop: 0 });
    expect(measureScroll(target)).toEqual({ scrollable: true, atTop: true, atBottom: false });

    setLayout(target, { scrollTop: 300 });
    expect(measureScroll(target)).toEqual({ scrollable: true, atTop: false, atBottom: false });

    setLayout(target, { scrollTop: 599 });
    expect(measureScroll(target)).toEqual({ scrollable: true, atTop: false, atBottom: true });

    setLayout(target, { clientHeight: 400, scrollHeight: 401, scrollTop: 0 });
    expect(measureScroll(target)).toEqual({ scrollable: false, atTop: true, atBottom: true });
  });

  it('只采用确实可滚动的内部容器，否则回退到文档滚动元素', () => {
    const preferred = document.createElement('div');
    setLayout(preferred, { clientHeight: 300, scrollHeight: 900, scrollTop: 100 });
    expect(resolveScrollTarget(preferred)).toBe(preferred);

    setLayout(preferred, { clientHeight: 300, scrollHeight: 300 });
    expect(resolveScrollTarget(preferred)).toBe(documentScroller());
    expect(resolveScrollTarget(null)).toBe(documentScroller());
  });

  it('普通模式平滑滚动，减少动态效果时即时滚动到目标位置', () => {
    const originalMatchMedia = window.matchMedia;
    const target = document.createElement('div');
    setLayout(target, { clientHeight: 400, scrollHeight: 1000, scrollTop: 250 });
    const scrollTo = vi.fn();
    Object.defineProperty(target, 'scrollTo', {
      configurable: true,
      value: scrollTo,
      writable: true,
    });
    try {
      window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as typeof window.matchMedia;
      expect(shouldReduceMotion()).toBe(false);
      scrollToEdge(target, 'bottom');
      scrollToEdge(target, 'top');
      expect(scrollTo).toHaveBeenNthCalledWith(1, { top: 600, behavior: 'smooth' });
      expect(scrollTo).toHaveBeenNthCalledWith(2, { top: 0, behavior: 'smooth' });

      window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as typeof window.matchMedia;
      expect(shouldReduceMotion()).toBe(true);
      scrollToEdge(target, 'bottom');
      scrollToEdge(target, 'top');
      expect(scrollTo).toHaveBeenNthCalledWith(3, { top: 600, behavior: 'auto' });
      expect(scrollTo).toHaveBeenNthCalledWith(4, { top: 0, behavior: 'auto' });
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });
});

describe('QuickScrollButtons 页面滚动按钮', () => {
  it('文档页面位于顶部时只显示到底部，点击后到达底部并切换按钮', async () => {
    const doc = documentScroller();
    setLayout(doc, { clientHeight: 500, scrollHeight: 1500, scrollTop: 0 });
    const scrollTo = installScrollTo(doc);
    render(
      <MemoryRouter initialEntries={['/todo']}>
        <QuickScrollButtons />
      </MemoryRouter>,
    );

    const bottom = await screen.findByRole('button', { name: '前往底部' });
    expect(screen.queryByRole('button', { name: '返回顶部' })).toBeNull();
    fireEvent.click(bottom);
    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: 'smooth' });

    await waitFor(() => expect(screen.queryByRole('button', { name: '前往底部' })).toBeNull());
    expect(screen.getByRole('button', { name: '返回顶部' })).toBeInTheDocument();
  });

  it('处于中间位置时显示两个按钮，可分别回到顶部和前往底部', async () => {
    const doc = documentScroller();
    setLayout(doc, { clientHeight: 500, scrollHeight: 1500, scrollTop: 600 });
    installScrollTo(doc);
    render(
      <MemoryRouter initialEntries={['/doing']}>
        <QuickScrollButtons />
      </MemoryRouter>,
    );

    const top = await screen.findByRole('button', { name: '返回顶部' });
    expect(screen.getByRole('button', { name: '前往底部' })).toBeInTheDocument();
    fireEvent.click(top);
    await waitFor(() => expect(screen.queryByRole('button', { name: '返回顶部' })).toBeNull());
    expect(screen.getByRole('button', { name: '前往底部' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '前往底部' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '前往底部' })).toBeNull());
    expect(screen.getByRole('button', { name: '返回顶部' })).toBeInTheDocument();
  });

  it('每日日程优先滚动内部任务容器，而不是 window', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    setLayout(container, { clientHeight: 300, scrollHeight: 1200, scrollTop: 450 });
    const scrollTo = installScrollTo(container);
    const ref = { current: container };
    const view = render(
      <MemoryRouter initialEntries={['/daily']}>
        <QuickScrollButtons containerRef={ref} />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('button', { name: '返回顶部' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '前往底部' }));
    expect(scrollTo).toHaveBeenCalledWith({ top: 900, behavior: 'smooth' });
    expect(container.scrollTop).toBe(900);
    await waitFor(() => expect(screen.queryByRole('button', { name: '前往底部' })).toBeNull());

    view.unmount();
    container.remove();
  });

  it('内容从不可滚动变为可滚动后自动出现按钮', async () => {
    const doc = documentScroller();
    setLayout(doc, { clientHeight: 500, scrollHeight: 500, scrollTop: 0 });
    render(
      <MemoryRouter initialEntries={['/long-term']}>
        <QuickScrollButtons />
      </MemoryRouter>,
    );

    expect(screen.queryByRole('button', { name: '前往底部' })).toBeNull();
    setLayout(doc, { scrollHeight: 1400 });
    const more = document.createElement('div');
    more.textContent = '后来新增的页面内容';
    document.body.appendChild(more);
    expect(await screen.findByRole('button', { name: '前往底部' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '返回顶部' })).toBeNull();
    more.remove();
  });

  it('切换页面后重新测量：新页面不可滚动时收起上一页的按钮', async () => {
    const doc = documentScroller();
    setLayout(doc, { clientHeight: 500, scrollHeight: 1500, scrollTop: 600 });
    render(
      <MemoryRouter initialEntries={['/todo']}>
        <Link to="/completed">切换页面</Link>
        <Routes>
          <Route path="*" element={<QuickScrollButtons />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('button', { name: '返回顶部' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '前往底部' })).toBeInTheDocument();
    setLayout(doc, { scrollHeight: 500 });
    fireEvent.click(screen.getByRole('link', { name: '切换页面' }));
    await waitFor(() => expect(screen.queryByRole('button')).toBeNull());
  });
});
