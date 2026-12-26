import { Suspense, lazy } from 'react';
import { Navigate, useRoutes, type RouteObject } from 'react-router-dom';

import { AppLayout } from '@/components/layout/AppLayout';
import { LoadingState } from '@/components/states/LoadingState';

const SchedulePage = lazy(() =>
  import('@/pages/SchedulePage').then((module) => ({ default: module.SchedulePage })),
);
const TaskStatusPage = lazy(() =>
  import('@/pages/TaskStatusPage').then((module) => ({ default: module.TaskStatusPage })),
);
const LongTermPage = lazy(() =>
  import('@/pages/LongTermPage').then((module) => ({ default: module.LongTermPage })),
);
const NotesPage = lazy(() =>
  import('@/pages/NotesPage').then((module) => ({ default: module.NotesPage })),
);
const SettingsPage = lazy(() =>
  import('@/pages/V3SettingsPage').then((module) => ({ default: module.V3SettingsPage })),
);
const NotFoundPage = lazy(() =>
  import('@/pages/NotFoundPage').then((module) => ({ default: module.NotFoundPage })),
);

function PageFallback() {
  return <LoadingState tip="正在加载页面…" />;
}

/**
 * V3.0 路由：六个业务入口 + 设置。
 * 已下线的仪表盘/今日/旧项目/日志/报告地址不再注册，由 * 统一显示 404。
 * `/` 与旧 `/tasks` 书签仍重定向到每日日程。
 */
export const appRoutes: RouteObject[] = [
  {
    element: <AppLayout />,
    children: [
      { index: true, element: <Navigate to="/daily" replace /> },
      {
        path: 'daily',
        element: (
          <Suspense fallback={<PageFallback />}>
            <SchedulePage />
          </Suspense>
        ),
      },
      {
        path: 'todo',
        element: (
          <Suspense fallback={<PageFallback />}>
            <TaskStatusPage key="todo" status="todo" />
          </Suspense>
        ),
      },
      {
        path: 'in-progress',
        element: (
          <Suspense fallback={<PageFallback />}>
            <TaskStatusPage key="doing" status="doing" />
          </Suspense>
        ),
      },
      {
        path: 'completed',
        element: (
          <Suspense fallback={<PageFallback />}>
            <TaskStatusPage key="done" status="done" />
          </Suspense>
        ),
      },
      {
        path: 'long-term',
        element: (
          <Suspense fallback={<PageFallback />}>
            <LongTermPage />
          </Suspense>
        ),
      },
      {
        path: 'notes',
        element: (
          <Suspense fallback={<PageFallback />}>
            <NotesPage />
          </Suspense>
        ),
      },
      {
        path: 'notes/:noteId',
        element: (
          <Suspense fallback={<PageFallback />}>
            <NotesPage />
          </Suspense>
        ),
      },
      { path: 'tasks', element: <Navigate to="/daily" replace /> },
      {
        path: 'settings',
        element: (
          <Suspense fallback={<PageFallback />}>
            <SettingsPage />
          </Suspense>
        ),
      },
      {
        path: '*',
        element: (
          <Suspense fallback={<PageFallback />}>
            <NotFoundPage />
          </Suspense>
        ),
      },
    ],
  },
];

export function AppRoutes() {
  return useRoutes(appRoutes);
}
