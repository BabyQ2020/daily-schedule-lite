import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { AppRoutes } from '@/app/router';

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryRouter>,
  );
}

const ROUTES: readonly { path: string; title: string }[] = [
  { path: '/daily', title: '每日日程' },
  { path: '/long-term', title: '长期任务' },
  { path: '/today', title: '每日工作台' },
  { path: '/projects', title: '项目管理' },
  { path: '/logs', title: '工作日志' },
  { path: '/reports', title: '统计与报告' },
  { path: '/settings', title: '系统设置' },
];

describe('路由与页面骨架', () => {
  // 页面按路由懒加载，标题要等对应 chunk 载入后才出现。
  it.each(ROUTES.map((route) => [route.path, route.title]))(
    '%s 渲染唯一的一级标题「%s」',
    async (path, title) => {
      renderAt(path);
      expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    },
  );

  it('根路径 #/ 重定向到每日日程', async () => {
    renderAt('/');
    expect(await screen.findByRole('heading', { level: 1, name: '每日日程' })).toBeInTheDocument();
  });

  it('旧的 #/tasks 入口重定向到每日日程', async () => {
    renderAt('/tasks');
    expect(await screen.findByRole('heading', { level: 1, name: '每日日程' })).toBeInTheDocument();
  });

  it('左侧导航提供「每日日程」「长期任务」两个入口，并可切换', async () => {
    renderAt('/daily');
    const nav = await screen.findByRole('navigation', { name: '页面切换' });
    const dailyLink = within(nav).getByRole('link', { name: /每日日程/ });
    const longTermLink = within(nav).getByRole('link', { name: /长期任务/ });
    expect(dailyLink).toHaveAttribute('aria-current', 'page');
    expect(longTermLink).not.toHaveAttribute('aria-current');

    fireEvent.click(longTermLink);
    expect(await screen.findByRole('heading', { level: 1, name: '长期任务' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: /长期任务/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(nav).getByRole('link', { name: /每日日程/ })).not.toHaveAttribute('aria-current');
  });

  it('顶栏提供数据、回收站与新建任务入口', async () => {
    renderAt('/daily');
    expect(await screen.findByRole('button', { name: /数\s*据/ })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /回收站/ })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '快速新建任务' })).toBeInTheDocument();
  });

  it('未知路径显示 404 页面并提供返回入口', async () => {
    renderAt('/not-a-real-page');
    expect(
      await screen.findByRole('heading', { level: 1, name: '页面未找到' }),
    ).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /返回仪表盘/ })).toBeInTheDocument();
  });

  it('页脚声明数据仅存本地，无外传', async () => {
    renderAt('/daily');
    expect(await screen.findByText(/数据保存在本机 IndexedDB/)).toBeInTheDocument();
  });

  it('设置页能读通 IndexedDB 并展示各分区', async () => {
    renderAt('/settings');
    // 设置页各卡片依赖 IndexedDB 异步读取，结构版本行出现说明 Dexie 在 jsdom 中跑通。
    expect(await screen.findByText('完整备份与恢复')).toBeInTheDocument();
    expect(await screen.findByText(/IndexedDB v2/)).toBeInTheDocument();
    expect(await screen.findByText('标签管理')).toBeInTheDocument();
  });
});
