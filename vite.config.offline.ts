import { fileURLToPath, URL } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

import { classicHtml } from './offline/classic-html';

/**
 * 离线构建配置（方案 B：HTML + 本地资源目录）。
 *
 * 与 `vite.config.ts` 完全独立，互不影响：
 * - 不注册 VitePWA（file:// 不支持 Service Worker），`virtual:pwa-register` 用桩替代；
 * - 单入口 IIFE，动态 import 全量内联（Vite 对 iife 自动开启 inlineDynamicImports）；
 * - 全部资源使用相对路径，可直接用 file:// 打开；
 * - 产物为 `dist-offline/`，再由 `package:offline` 复制为同级 `Work_Lite_Offline/`。
 */
export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), classicHtml()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // 源码里 `import { registerSW } from 'virtual:pwa-register'` 保持不变，
      // 由构建期 alias 指向不会做任何事的桩实现。
      'virtual:pwa-register': fileURLToPath(
        new URL('./offline/pwa-register-stub.ts', import.meta.url),
      ),
    },
  },
  build: {
    outDir: 'dist-offline',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    // 不生成 modulepreload 链接（file:// 下无意义且带 crossorigin）
    modulePreload: false,
    // 单文件 CSS，避免多份样式表
    cssCodeSplit: false,
    // 不内联为 data: URL，全部落成 assets 下的真实文件
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        // 关键：经典脚本（非 ESM）。Vite 会据此把动态 import 全部内联。
        format: 'iife',
        entryFileNames: 'assets/app-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
