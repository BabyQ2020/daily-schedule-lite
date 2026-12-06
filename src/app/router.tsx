import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';

import { LoadingState } from '@/components/states/LoadingState';
import { AppLayout } from '@/components/layout/AppLayout';

/**
 * 路由级懒加载：首屏只加载当前页依赖，其余页面按需拉取。
 * 每个页面是命名导出，这里转成默认导出供 lazy 使用。
 */
const SchedulePage = lazy(() =>
  import('@/pages/SchedulePage').then((module) => ({ default: module.SchedulePage })),
);
const LongTermPage = lazy(() =>
  import('@/pages/LongTermPage').then((module) => ({ default: module.LongTermPage })),
);
const SettingsPage = lazy(() =>
  import('@/pages/SettingsPage').then((module) => ({ default: module.SettingsPage })),
);
const TodayPage = lazy(() =>
  import('@/pages/TodayPage').then((module) => ({ default: module.TodayPage })),
);
const ProjectsPage = lazy(() =>
  import('@/pages/ProjectsPage').then((module) => ({ default: module.ProjectsPage })),
);
const LogsPage = lazy(() =>
  import('@/pages/LogsPage').then((module) => ({ default: module.LogsPage })),
);
const ReportsPage = lazy(() =>
  import('@/pages/ReportsPage').then((module) => ({ default: module.ReportsPage })),
);
const NotFoundPage = lazy(() =>
  import('@/pages/NotFoundPage').then((module) => ({ default: module.NotFoundPage })),
);

function PageFallback() {
  return <LoadingState tip="正在加载页面…" />;
}

/**
 * 路由表：
 * - `/daily` 每日日程（首页；`/` 与旧 `#/tasks` 都重定向到这里）
 * - `/long-term` 长期任务
 * - 其余旧页面保留地址可达。
 */
export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={<Navigate to="/daily" replace />} />
        <Route
          path="daily"
          element={
            <Suspense fallback={<PageFallback />}>
              <SchedulePage />
            </Suspense>
          }
        />
        <Route
          path="long-term"
          element={
            <Suspense fallback={<PageFallback />}>
              <LongTermPage />
            </Suspense>
          }
        />
        <Route path="tasks" element={<Navigate to="/daily" replace />} />
        <Route
          path="settings"
          element={
            <Suspense fallback={<PageFallback />}>
              <SettingsPage />
            </Suspense>
          }
        />
        <Route
          path="today"
          element={
            <Suspense fallback={<PageFallback />}>
              <TodayPage />
            </Suspense>
          }
        />
        <Route
          path="projects"
          element={
            <Suspense fallback={<PageFallback />}>
              <ProjectsPage />
            </Suspense>
          }
        />
        <Route
          path="logs"
          element={
            <Suspense fallback={<PageFallback />}>
              <LogsPage />
            </Suspense>
          }
        />
        <Route
          path="reports"
          element={
            <Suspense fallback={<PageFallback />}>
              <ReportsPage />
            </Suspense>
          }
        />
        <Route
          path="*"
          element={
            <Suspense fallback={<PageFallback />}>
              <NotFoundPage />
            </Suspense>
          }
        />
      </Route>
    </Routes>
  );
}
