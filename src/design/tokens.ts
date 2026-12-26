import { theme, type ThemeConfig } from 'antd';

/** 设计令牌：全应用唯一的视觉常量来源（页面不得硬编码颜色）。 */
export const palette = {
  primary: '#2563eb',
  primaryStrong: '#1d4ed8',
  primarySoft: '#e8efff',
  success: '#16a34a',
  warning: '#d97706',
  danger: '#dc2626',
  bgLayout: '#f4f6fa',
  bgContainer: '#ffffff',
  textPrimary: '#0f172a',
  textSecondary: '#5b667a',
  border: '#e5e9f0',
} as const;

export const fontStack =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Helvetica Neue', Arial, sans-serif";

export const themeConfig: ThemeConfig = {
  token: {
    colorPrimary: palette.primary,
    colorInfo: palette.primary,
    colorSuccess: palette.success,
    colorWarning: palette.warning,
    colorError: palette.danger,
    colorTextBase: palette.textPrimary,
    colorBgLayout: palette.bgLayout,
    colorBorderSecondary: palette.border,
    borderRadius: 8,
    fontFamily: fontStack,
    fontSize: 14,
  },
  components: {
    Layout: {
      headerBg: palette.bgContainer,
      siderBg: palette.bgContainer,
      bodyBg: palette.bgLayout,
      headerHeight: 56,
      headerPadding: '0 16px',
    },
    Menu: {
      itemHeight: 40,
      itemBorderRadius: 8,
      itemMarginInline: 8,
      itemSelectedBg: palette.primarySoft,
      itemSelectedColor: palette.primaryStrong,
    },
    Card: {
      headerHeight: 44,
      headerFontSize: 14,
    },
  },
};

const darkPalette = {
  primary: '#6b9cff',
  primaryStrong: '#8db5ff',
  primarySoft: '#1d3153',
  success: '#4ade80',
  warning: '#fbbf24',
  danger: '#f87171',
  bgLayout: '#0f1623',
  bgContainer: '#172131',
  textPrimary: '#e6edf7',
  textSecondary: '#a8b7ca',
  border: '#2b3a4f',
} as const;

/** 生成 antd 主题；light 保持 V2 的视觉方向，dark 使用同一组语义令牌。 */
export function createThemeConfig(mode: 'light' | 'dark'): ThemeConfig {
  if (mode === 'light') return themeConfig;
  return {
    algorithm: theme.darkAlgorithm,
    token: {
      colorPrimary: darkPalette.primary,
      colorInfo: darkPalette.primary,
      colorSuccess: darkPalette.success,
      colorWarning: darkPalette.warning,
      colorError: darkPalette.danger,
      colorTextBase: darkPalette.textPrimary,
      colorBgBase: '#0b111b',
      colorBgLayout: darkPalette.bgLayout,
      colorBgContainer: darkPalette.bgContainer,
      colorBgElevated: '#1e2a3d',
      colorBorder: darkPalette.border,
      colorBorderSecondary: darkPalette.border,
      borderRadius: 8,
      fontFamily: fontStack,
      fontSize: 14,
    },
    components: {
      Layout: {
        headerBg: darkPalette.bgContainer,
        siderBg: darkPalette.bgContainer,
        bodyBg: darkPalette.bgLayout,
        headerHeight: 56,
        headerPadding: '0 16px',
      },
      Menu: {
        itemHeight: 40,
        itemBorderRadius: 8,
        itemMarginInline: 8,
        itemSelectedBg: darkPalette.primarySoft,
        itemSelectedColor: darkPalette.primaryStrong,
      },
      Card: { headerHeight: 44, headerFontSize: 14 },
      Modal: { contentBg: darkPalette.bgContainer, headerBg: darkPalette.bgContainer },
      Drawer: { colorBgElevated: darkPalette.bgContainer },
    },
  };
}

export { darkPalette };
