/**
 * 离线构建用桩：顶替 vite-plugin-pwa 提供的 `virtual:pwa-register`。
 *
 * file:// 下无法注册 Service Worker，离线版也不需要它；
 * 用构建期 alias 指向本文件，可以让 `src/app/pwa.ts` 源码保持零改动。
 */
export interface RegisterSWOptions {
  immediate?: boolean;
  onNeedRefresh?: () => void;
  onOfflineReady?: () => void;
  onRegisteredSW?: (swUrl: string, registration?: unknown) => void;
  onRegisterError?: (error: unknown) => void;
}

export function registerSW(_options?: RegisterSWOptions): (reloadPage?: boolean) => Promise<void> {
  return async () => {
    /* 离线版无 Service Worker */
  };
}
