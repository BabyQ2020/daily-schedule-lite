import type { ReactNode } from 'react';

import {
  CalendarOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  FileTextOutlined,
  ProjectOutlined,
  UnorderedListOutlined,
} from '@ant-design/icons';

export interface NavItem {
  readonly key: string;
  readonly path: string;
  readonly label: string;
  readonly description: string;
  readonly icon: ReactNode;
}

/**
 * 左侧主导航：日程 / 待办 / 进行中 / 已完成 / 项目。
 *
 * 前四个入口都是普通任务（日程与三个状态分类视图），项目是独立的长期
 * 生命周期记录。所有页面共用同一个应用外壳与数据库连接，切换只改变路由。
 */
export const NAV_ITEMS: readonly NavItem[] = [
  {
    key: 'daily',
    path: '/daily',
    label: '日程',
    description: '按天安排普通任务',
    icon: <CalendarOutlined />,
  },
  {
    key: 'todo',
    path: '/todo',
    label: '待办',
    description: '查看所有待办状态的每日任务',
    icon: <UnorderedListOutlined />,
  },
  {
    key: 'in-progress',
    path: '/in-progress',
    label: '进行中',
    description: '查看所有进行中的每日任务',
    icon: <ClockCircleOutlined />,
  },
  {
    key: 'completed',
    path: '/completed',
    label: '已完成',
    description: '查看所有已完成的每日任务',
    icon: <CheckCircleOutlined />,
  },
  {
    key: 'long-term',
    path: '/long-term',
    label: '项目',
    description: '管理长期推进的事情：预研、启用、结束',
    icon: <ProjectOutlined />,
  },
  {
    key: 'notes',
    path: '/notes',
    label: '笔记',
    description: '快速记录想法、清单与资料',
    icon: <FileTextOutlined />,
  },
];

/** 完成内的导航顺序归一：未知 key 丢弃、新模块自动补齐。 */
export function resolveNavItems(order: readonly string[] | undefined): NavItem[] {
  const known = new Map(NAV_ITEMS.map((item) => [item.key, item]));
  const result: NavItem[] = [];
  for (const key of order ?? []) {
    const item = known.get(key);
    if (item && !result.includes(item)) result.push(item);
  }
  for (const item of NAV_ITEMS) if (!result.includes(item)) result.push(item);
  return result;
}

export function moveNavKey(order: readonly string[], key: string, beforeKey: string): string[] {
  const base = resolveNavItems(order).map((item) => item.key);
  const moving = base.filter((item) => item !== key);
  const index = beforeKey === key ? moving.indexOf(beforeKey) : moving.indexOf(beforeKey);
  if (index < 0) return [...base.filter((item) => item !== key), key];
  moving.splice(index, 0, key);
  return moving;
}
