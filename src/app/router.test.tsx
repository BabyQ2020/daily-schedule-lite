import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { renderApp } from '@/test/app';

function renderAt(path: string) {
  return renderApp(path);
}

const ROUTES: readonly { path: string; title: string }[] = [
  { path: '/daily', title: '每日日程' },
  { path: '/todo', title: '待办任务' },
  { path: '/in-progress', title: '进行中' },
  { path: '/completed', title: '已完成任务' },
  { path: '/long-term', title: '项目' },
  { path: '/notes', title: '笔记' },
  { path: '/settings', title: '设置' },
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

  it('左侧导航提供六个入口，并可切换', async () => {
    renderAt('/daily');
    const nav = await screen.findByRole('navigation', { name: '页面切换' });
    const dailyLink = within(nav).getByRole('link', { name: /^日程$/ });
    const todoLink = within(nav).getByRole('link', { name: /待办/ });
    const doingLink = within(nav).getByRole('link', { name: /进行中/ });
    const doneLink = within(nav).getByRole('link', { name: /已完成/ });
    const longTermLink = within(nav).getByRole('link', { name: /项目/ });
    const notesLink = within(nav).getByRole('link', { name: /笔记/ });
    expect(within(nav).getAllByRole('link')).toHaveLength(6);
    expect(dailyLink).toHaveAttribute('aria-current', 'page');
    expect(longTermLink).not.toHaveAttribute('aria-current');

    fireEvent.click(todoLink);
    expect(await screen.findByRole('heading', { level: 1, name: '待办任务' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: /待办/ })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: /^日程$/ })).not.toHaveAttribute('aria-current');

    fireEvent.click(doingLink);
    expect(await screen.findByRole('heading', { level: 1, name: '进行中' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: /进行中/ })).toHaveAttribute(
      'aria-current',
      'page',
    );

    fireEvent.click(doneLink);
    expect(
      await screen.findByRole('heading', { level: 1, name: '已完成任务' }),
    ).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: /已完成/ })).toHaveAttribute(
      'aria-current',
      'page',
    );

    fireEvent.click(longTermLink);
    expect(await screen.findByRole('heading', { level: 1, name: '项目' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: /项目/ })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: /^日程$/ })).not.toHaveAttribute('aria-current');

    fireEvent.click(notesLink);
    expect(await screen.findByRole('heading', { level: 1, name: '笔记' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: /笔记/ })).toHaveAttribute('aria-current', 'page');
  });

  it('顶栏提供回收站、新建任务与设置齿轮入口', async () => {
    renderAt('/daily');
    expect(await screen.findByRole('button', { name: /回收站/ })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '快速新建任务' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '打开设置' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /数\s*据/ })).not.toBeInTheDocument();
  });

  it('未知路径显示 404 页面并提供返回入口', async () => {
    renderAt('/not-a-real-page');
    expect(
      await screen.findByRole('heading', { level: 1, name: '页面未找到' }),
    ).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /返回日程/ })).toBeInTheDocument();
  });

  it.each(['/today', '/projects', '/logs', '/reports'])(
    '已下线的旧入口 %s 显示统一 404',
    async (path) => {
      renderAt(path);
      expect(
        await screen.findByRole('heading', { level: 1, name: '页面未找到' }),
      ).toBeInTheDocument();
    },
  );

  it('页脚声明数据仅存本地，无外传', async () => {
    renderAt('/daily');
    expect(await screen.findByText(/数据保存在本机 IndexedDB/)).toBeInTheDocument();
  });

  it('设置页能读通独立 V3 IndexedDB 并展示保留的分区', async () => {
    renderAt('/settings');
    // 设置页各卡片依赖 IndexedDB 异步读取，结构版本行出现说明 Dexie 在 jsdom 中跑通。
    expect(await screen.findByText('完整备份与恢复')).toBeInTheDocument();
    expect(await screen.findByText('完整备份与恢复')).toBeInTheDocument();
    expect(await screen.findByText('从 V2.x 旧备份迁移')).toBeInTheDocument();
    expect(await screen.findByText('本机数据')).toBeInTheDocument();
    expect(await screen.findByText('work-lite-v3')).toBeInTheDocument();
    expect(screen.queryByText('标签管理')).not.toBeInTheDocument();
    expect(screen.queryByText('报告模板')).not.toBeInTheDocument();
  });
});
