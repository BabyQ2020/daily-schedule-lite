/**
 * 离线构建：调用 Vite 使用独立配置产出 `dist-offline/`。
 *
 * 与 `scripts/build.mjs` 相同的 TMP 处理（避免 Windows 下 esbuild 临时文件删除失败），
 * 但不做 typecheck（离线构建不改业务源码；typecheck 仍可用 `npm run typecheck` 单独执行）。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const viteBin = join(root, 'node_modules', 'vite', 'bin', 'vite.js');

if (!existsSync(viteBin)) {
  console.error(`✗ 找不到 Vite：${viteBin}`);
  process.exit(1);
}

// esbuild 在 %TEMP% 下偶发 EPERM，统一落到工程内 .tmp
const tmpDir = join(root, '.tmp');
mkdirSync(tmpDir, { recursive: true });

const result = spawnSync(
  process.execPath,
  [viteBin, 'build', '--config', 'vite.config.offline.ts'],
  {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, TMP: tmpDir, TEMP: tmpDir },
  },
);

if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status ?? 1);
