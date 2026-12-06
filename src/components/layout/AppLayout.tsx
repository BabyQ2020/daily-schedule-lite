import { Suspense, lazy, useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';

import {
  DeleteOutlined,
  DatabaseOutlined,
  PlusOutlined,
  UnorderedListOutlined,
} from '@ant-design/icons';
import { Button, Layout, Tag, Tooltip } from 'antd';

import { NAV_ITEMS } from '@/app/nav';

const TaskFormDrawer = lazy(() =>
  import('@/features/tasks/TaskFormDrawer').then((module) => ({
    default: module.TaskFormDrawer,
  })),
);
const DataDrawer = lazy(() =>
  import('@/features/shell/DataDrawer').then((module) => ({ default: module.DataDrawer })),
);
const RecycleBinDrawer = lazy(() =>
  import('@/features/shell/RecycleBinDrawer').then((module) => ({
    default: module.RecycleBinDrawer,
  })),
);

/**
 * 应用外壳：左侧主导航（每日日程 / 长期任务）+ 顶部工具条 + 单页内容区。
 *
 * 两个页面共用同一个外壳实例，路由切换只替换 Outlet 内容，
 * 不会重建数据库连接或应用级状态；窄窗口下侧边栏收成图标条。
 */
export function AppLayout() {
  const [quickTaskOpen, setQuickTaskOpen] = useState(false);
  const [dataOpen, setDataOpen] = useState(false);
  const [recycleOpen, setRecycleOpen] = useState(false);

  return (
    <div className="app-shell">
      <aside className="app-sider" aria-label="主导航">
        <Link to="/daily" className="app-brand" aria-label="Work and Task 首页">
          <span className="app-brand__logo" aria-hidden="true">
            W
          </span>
          <span className="app-brand__text">
            <span className="app-brand__name">Work and Task</span>
            <span className="app-brand__tagline">本地优先 · 离线可用</span>
          </span>
        </Link>

        <nav className="app-nav" aria-label="页面切换">
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.key}
              to={item.path}
              className={({ isActive }) => `app-nav__item${isActive ? ' is-active' : ''}`}
              title={item.description}
            >
              <span className="app-nav__icon" aria-hidden="true">
                {item.icon}
              </span>
              <span className="app-nav__label">{item.label}</span>
            </NavLink>
          ))}
        </nav>
      </aside>

      <div className="app-main">
        <Layout.Header className="app-header">
          <span className="app-header__spacer" />

          <Tag className="app-header__badge" bordered={false}>
            数据仅存本地
          </Tag>
          <Tooltip title="备份、恢复与存储占用">
            <Button icon={<DatabaseOutlined />} onClick={() => setDataOpen(true)}>
              数据
            </Button>
          </Tooltip>
          <Tooltip title="已删除的普通任务与长期任务">
            <Button icon={<DeleteOutlined />} onClick={() => setRecycleOpen(true)}>
              回收站
            </Button>
          </Tooltip>
          <Tooltip title="新建普通任务">
            <Button
              type="primary"
              icon={<PlusOutlined />}
              aria-label="快速新建任务"
              onClick={() => setQuickTaskOpen(true)}
            >
              新建任务
            </Button>
          </Tooltip>
        </Layout.Header>

        <Layout.Content className="app-content">
          <Outlet />
        </Layout.Content>

        <footer className="app-footer">
          <UnorderedListOutlined /> 离线可用 · 数据保存在本机 IndexedDB · 无遥测、无外传
        </footer>
      </div>

      <Suspense fallback={null}>
        {quickTaskOpen ? (
          <TaskFormDrawer
            open
            taskId={null}
            onClose={() => setQuickTaskOpen(false)}
            onSaved={() => setQuickTaskOpen(false)}
          />
        ) : null}
        {dataOpen ? <DataDrawer open onClose={() => setDataOpen(false)} /> : null}
        {recycleOpen ? <RecycleBinDrawer open onClose={() => setRecycleOpen(false)} /> : null}
      </Suspense>
    </div>
  );
}
