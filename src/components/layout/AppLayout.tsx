import { Suspense, lazy, useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';

import { DeleteOutlined, HolderOutlined, PlusOutlined, SettingOutlined } from '@ant-design/icons';
import { Button, Layout, Tag, Tooltip } from 'antd';
import { useLiveQuery } from 'dexie-react-hooks';

import { resolveNavItems } from '@/app/nav';
import { loadSettings, saveSettings } from '@/services/settings';

const TaskFormDrawer = lazy(() =>
  import('@/features/tasks/TaskFormDrawer').then((module) => ({ default: module.TaskFormDrawer })),
);
const RecycleBinDrawer = lazy(() =>
  import('@/features/shell/RecycleBinDrawer').then((module) => ({
    default: module.RecycleBinDrawer,
  })),
);

interface DropMark {
  key: string;
  after: boolean;
}

/** 应用外壳：六个业务入口可拖动排序；设置固定从右上角齿轮进入。 */
export function AppLayout() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const isNoteEditor = pathname.startsWith('/notes/');
  const settings = useLiveQuery(() => loadSettings(), []);
  const items = resolveNavItems(settings?.navOrder);
  const [quickTaskOpen, setQuickTaskOpen] = useState(false);
  const [recycleOpen, setRecycleOpen] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropMark, setDropMark] = useState<DropMark | null>(null);
  const suppressClick = useRef(false);

  useLayoutEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }, [pathname]);

  async function finishDrop(event: DragEvent<HTMLAnchorElement>, targetKey: string) {
    event.preventDefault();
    const source = dragging ?? event.dataTransfer.getData('text/plain');
    setDragging(null);
    setDropMark(null);
    if (!source || source === targetKey || settings === undefined) return;
    suppressClick.current = true;
    window.setTimeout(() => {
      suppressClick.current = false;
    }, 80);
    const keys = items.map((item) => item.key).filter((key) => key !== source);
    const targetIndex = keys.indexOf(targetKey);
    if (targetIndex < 0) return;
    const mark = dropMark?.key === targetKey ? dropMark : { key: targetKey, after: false };
    keys.splice(targetIndex + (mark.after ? 1 : 0), 0, source);
    try {
      await saveSettings({ navOrder: keys });
    } catch {
      // 保存失败时 liveQuery 会自然回到已持久化顺序，无需额外状态回滚。
    }
  }

  return (
    <div className={`app-shell${isNoteEditor ? ' app-shell--note-editor' : ''}`}>
      <aside className="app-sider" aria-label="主导航">
        <Link to="/daily" className="app-brand" aria-label="Work Lite 首页">
          <span className="app-brand__logo" aria-hidden="true">
            W
          </span>
          <span className="app-brand__text">
            <span className="app-brand__name">Work Lite</span>
            <span className="app-brand__tagline">本地优先 · 离线可用</span>
          </span>
        </Link>

        <nav className="app-nav" aria-label="页面切换">
          {items.map((item) => {
            const mark =
              dropMark?.key === item.key
                ? dropMark.after
                  ? ' is-drop-after'
                  : ' is-drop-before'
                : '';
            return (
              <NavLink
                key={item.key}
                to={item.path}
                draggable={settings !== undefined}
                className={({ isActive }) =>
                  `app-nav__item${isActive ? ' is-active' : ''}${dragging === item.key ? ' is-dragging' : ''}${mark}`
                }
                title={`${item.description}（可拖动排序）`}
                data-nav-key={item.key}
                onDragStart={(event) => {
                  setDragging(item.key);
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', item.key);
                }}
                onDragOver={(event) => {
                  if (!dragging || dragging === item.key) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                  const rect = event.currentTarget.getBoundingClientRect();
                  setDropMark({
                    key: item.key,
                    after: event.clientY >= rect.top + rect.height / 2,
                  });
                }}
                onDrop={(event) => void finishDrop(event, item.key)}
                onDragEnd={() => {
                  setDragging(null);
                  setDropMark(null);
                }}
                onClick={(event) => {
                  if (suppressClick.current) event.preventDefault();
                }}
              >
                <span className="app-nav__icon" aria-hidden="true">
                  {item.icon}
                </span>
                <span className="app-nav__label">{item.label}</span>
                <HolderOutlined className="app-nav__drag" aria-hidden="true" />
              </NavLink>
            );
          })}
        </nav>
        <p className="app-nav-hint">拖动调整顺序，自动保存</p>
      </aside>

      <div className="app-main">
        <Layout.Header className="app-header">
          <span className="app-header__spacer" />
          <Tag className="app-header__badge" bordered={false}>
            数据仅存本地
          </Tag>
          <Tooltip title="回收站：任务、项目与笔记">
            <Button
              className="app-header__action app-header__action--optional"
              icon={<DeleteOutlined />}
              aria-label="回收站"
              onClick={() => setRecycleOpen(true)}
            >
              <span className="app-header__action-label">回收站</span>
            </Button>
          </Tooltip>
          <Tooltip title="新建每日任务">
            <Button
              type="primary"
              icon={<PlusOutlined />}
              aria-label="快速新建任务"
              onClick={() => setQuickTaskOpen(true)}
            >
              新建任务
            </Button>
          </Tooltip>
          <Tooltip title="设置">
            <Button
              type="text"
              shape="circle"
              className="app-header__action app-settings-entry"
              icon={<SettingOutlined />}
              aria-label="打开设置"
              onClick={() => navigate('/settings')}
            />
          </Tooltip>
        </Layout.Header>

        <Layout.Content className="app-content">
          <Outlet />
        </Layout.Content>
        <footer className="app-footer">
          离线可用 · 数据保存在本机 IndexedDB · 无遥测、无外传 · Work Lite 3.0
        </footer>
      </div>

      <Suspense fallback={null}>
        {quickTaskOpen ? (
          <TaskFormDrawer
            open
            taskId={null}
            presentation="modal"
            onClose={() => setQuickTaskOpen(false)}
            onSaved={() => setQuickTaskOpen(false)}
          />
        ) : null}
        {recycleOpen ? <RecycleBinDrawer open onClose={() => setRecycleOpen(false)} /> : null}
      </Suspense>
    </div>
  );
}
