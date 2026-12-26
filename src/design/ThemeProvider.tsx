import { useEffect, useMemo, type ReactNode } from 'react';

import { ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { useLiveQuery } from 'dexie-react-hooks';

import { createThemeConfig } from '@/design/tokens';
import { loadSettings } from '@/services/settings';

export type ResolvedTheme = 'light' | 'dark';

/**
 * 唯一主题入口：IndexedDB 中的设置 → html[data-theme] → CSS 变量 / antd token。
 * 默认浅色；用户在设置中切换后即时重绘所有页面、弹窗、菜单、日期选择器并持久化。
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const settings = useLiveQuery(() => loadSettings(), []);
  const preference = settings?.theme ?? 'light';
  const theme: ResolvedTheme = preference === 'dark' ? 'dark' : 'light';
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  }, [theme]);
  const config = useMemo(() => createThemeConfig(theme), [theme]);
  return (
    <ConfigProvider locale={zhCN} theme={config}>
      {children}
    </ConfigProvider>
  );
}
