import { App as AntApp, ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { render, type RenderResult } from '@testing-library/react';
import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn';
import type { ReactElement } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';

import { appRoutes } from '@/app/router';
import { db } from '@/db/db';

dayjs.locale('zh-cn');

/** 组件级测试统一挂载 antd 的 App 上下文（message / modal）与路由。 */
export function renderWithProviders(
  ui: ReactElement,
  options: { route?: string } = {},
): RenderResult {
  const { route = '/' } = options;
  const router = createMemoryRouter([{ path: '*', element: ui }], {
    initialEntries: [route],
  });
  return render(
    <ConfigProvider locale={zhCN}>
      <AntApp>
        <RouterProvider router={router} />
      </AntApp>
    </ConfigProvider>,
  );
}

/** 使用与应用相同的 data router 路由对象，便于验证导航拦截与整页切换。 */
export function renderApp(route = '/'): RenderResult {
  const router = createMemoryRouter(appRoutes, { initialEntries: [route] });
  return render(
    <ConfigProvider locale={zhCN}>
      <AntApp>
        <RouterProvider router={router} />
      </AntApp>
    </ConfigProvider>,
  );
}

/** 每个用例前清空应用主库，避免 liveQuery 读到上一个用例的数据。 */
export async function resetAppDatabase(): Promise<void> {
  const tables = [
    db.tasks,
    db.projects,
    db.dailyPlans,
    db.workLogs,
    db.reports,
    db.tags,
    db.settings,
    db.meta,
    db.longTasks,
    db.longTaskRuleVersions,
    db.longTaskExceptions,
    db.notes,
    db.legacyArchive,
  ];
  await db.transaction('rw', tables, async () => {
    for (const table of tables) {
      await table.clear();
    }
  });
}
