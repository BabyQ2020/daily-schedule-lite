/**
 * 把 dist-offline 打包为同级交付目录 `../Work_Lite_Offline/`，并附带使用说明。
 *
 * 只做复制，不修改业务代码；重复执行会先清空目标目录。
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, copyFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const srcDir = join(root, 'dist-offline');
const destDir = resolve(root, '..', 'Work_Lite_Offline');
const guide = join(root, '使用说明.md');

if (!existsSync(join(srcDir, 'index.html'))) {
  console.error(`✗ 找不到产物：${join(srcDir, 'index.html')}，请先运行 npm run build:offline`);
  process.exit(1);
}
if (!existsSync(guide)) {
  console.error(`✗ 找不到使用说明：${guide}`);
  process.exit(1);
}

rmSync(destDir, { recursive: true, force: true });
mkdirSync(destDir, { recursive: true });
cpSync(srcDir, destDir, { recursive: true });
copyFileSync(guide, join(destDir, '使用说明.md'));

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const files = walk(destDir);
const bytes = files.reduce((sum, file) => sum + statSync(file).size, 0);
console.log(`✓ 已生成离线交付目录：${destDir}`);
console.log(`  文件数 ${files.length}，总体积 ${(bytes / 1024).toFixed(1)} KB`);
console.log('  双击 index.html 即可使用（Chrome / Edge）。');
