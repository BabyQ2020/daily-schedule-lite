import type { ReactNode } from 'react';

import { CalendarOutlined, FieldTimeOutlined } from '@ant-design/icons';

export interface NavItem {
  readonly key: string;
  readonly path: string;
  readonly label: string;
  readonly description: string;
  readonly icon: ReactNode;
}

/**
 * 左侧主导航：每日日程 / 长期任务。
 *
 * 两个页面共用同一个应用外壳与数据库连接；切换只改变路由，不重新初始化应用。
 */
export const NAV_ITEMS: readonly NavItem[] = [
  {
    key: 'daily',
    path: '/daily',
    label: '每日日程',
    description: '按天安排普通任务',
    icon: <CalendarOutlined />,
  },
  {
    key: 'long-term',
    path: '/long-term',
    label: '长期任务',
    description: '维护每天 / 每周 / 每月的重复规则',
    icon: <FieldTimeOutlined />,
  },
];
