import { useEffect, useState } from 'react';

import { App as AntApp } from 'antd';
import { RouterProvider, createHashRouter } from 'react-router-dom';

import { LoadingState } from '@/components/states/LoadingState';
import { appRoutes } from '@/app/router';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { PwaPrompt } from '@/components/PwaPrompt';
import { AutoStartDueTodoTasks } from '@/features/tasks/AutoStartDueTodoTasks';
import { migrateLocalV2IfNeeded } from '@/services/v3-local-migration';

const router = createHashRouter(appRoutes);

/**
 * 应用根组件。
 * 使用 hash 路由：本地静态服务器与 file:// 无需配置 SPA fallback，刷新任意页面都不会 404。
 * 采用 data router，使页面级导航拦截（useBlocker）覆盖侧栏、浏览器前进后退等所有切换。
 */
export function App() {
  const { message } = AntApp.useApp();
  const [localReady, setLocalReady] = useState(false);

  // 旧 V2 数据库自动迁移必须先于待办自动开始与各页面的首次查询。
  useEffect(() => {
    let active = true;
    void migrateLocalV2IfNeeded()
      .then((outcome) => {
        if (!active) return;
        if (outcome.status === 'migrated') {
          message.success(
            `已从本机旧数据迁移 ${outcome.counts.tasks} 条任务、${outcome.counts.longTasks} 个项目`,
          );
        }
      })
      .catch(() => {
        if (active) {
          message.error('本机旧数据自动迁移失败，原 V2 数据未改动。可在设置中用旧备份重试导入。');
        }
      })
      .finally(() => {
        if (active) setLocalReady(true);
      });
    return () => {
      active = false;
    };
  }, [message]);

  return (
    <ErrorBoundary>
      <PwaPrompt />
      {localReady ? (
        <>
          <AutoStartDueTodoTasks />
          <RouterProvider router={router} />
        </>
      ) : (
        <LoadingState tip="正在准备本地数据…" />
      )}
    </ErrorBoundary>
  );
}
