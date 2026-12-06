/**
 * 离线产物静态校验（只读）：确认 dist-offline 可在 file:// 下加载。
 *
 * 用法：node scripts/verify-offline-dist.mjs [目录]
 * 默认检查 dist-offline/。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const target = resolve(process.argv[2] || join(root, 'dist-offline'));

const checks = [];
function check(ok, message, detail) {
  checks.push({ ok: Boolean(ok), message, detail });
}

if (!existsSync(target)) {
  console.error(`✗ 目录不存在：${target}`);
  process.exit(1);
}

const indexPath = join(target, 'index.html');
check(existsSync(indexPath), 'index.html 存在');
if (!existsSync(indexPath)) {
  report();
}
const html = readFileSync(indexPath, 'utf8');

// 1) 模块/跨域属性
check(!/type="module"/.test(html), 'index.html 不含 type="module"');
check(!/\bcrossorigin\b/.test(html), 'index.html 不含 crossorigin');
check(!/\brel="modulepreload"/.test(html), 'index.html 不含 modulepreload');
check(!/\brel="manifest"/.test(html), 'index.html 不含 PWA manifest 链接');

// 2) 经典脚本 + defer
const scriptTags = [...html.matchAll(/<script\b([^>]*)>/g)].map((m) => m[1]);
check(scriptTags.length >= 1, 'index.html 至少有一个 script 标签', `实际 ${scriptTags.length} 个`);
check(
  scriptTags.every((attrs) => !/type=/.test(attrs)),
  'script 标签均为经典脚本（无 type）',
);
check(
  scriptTags.filter((attrs) => /\bsrc=/.test(attrs)).every((attrs) => /\bdefer\b/.test(attrs)),
  '外链 script 带 defer',
);

// 3) 路径均为相对
const rootAbsolute = [...html.matchAll(/\s(?:src|href)="\/(?!\/)/g)].length;
check(rootAbsolute === 0, '不存在根绝对路径引用（"/..."）', `命中 ${rootAbsolute} 处`);
check(!/\s(?:src|href)="https?:/i.test(html), 'HTML 不引用远程资源');

// 4) 本地引用全部存在
const refs = [...html.matchAll(/\s(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
const localRefs = refs.filter((r) => !/^(?:https?:|data:|blob:|#|mailto:)/i.test(r));
const missing = localRefs
  .map((r) => r.replace(/^\.\//, ''))
  .filter((r) => !existsSync(join(target, r)));
check(
  missing.length === 0,
  'HTML 引用的本地文件全部存在',
  missing.length ? missing.join(', ') : '',
);
check(
  localRefs.every((r) => r.startsWith('./')),
  'HTML 本地引用均为 ./ 相对路径',
  localRefs.join(' | '),
);

// 5) assets 结构
const assetsDir = join(target, 'assets');
const assets = existsSync(assetsDir) ? readdirSync(assetsDir) : [];
const jsFiles = assets.filter((f) => f.endsWith('.js'));
const cssFiles = assets.filter((f) => f.endsWith('.css'));
check(
  jsFiles.length === 1,
  'assets 中恰好 1 个 JS 单包',
  `实际 ${jsFiles.length} 个：${jsFiles.join(', ')}`,
);
check(
  cssFiles.length === 1,
  'assets 中恰好 1 个 CSS',
  `实际 ${cssFiles.length} 个：${cssFiles.join(', ')}`,
);

// 6) 无 Service Worker / PWA 产物
const allFiles = walk(target).map((p) => p.slice(target.length + 1).replace(/\\/g, '/'));
check(!allFiles.some((f) => /(^|\/)sw\.js$/.test(f)), '不产出 sw.js');
check(!allFiles.some((f) => /workbox.*\.js$/.test(f)), '不产出 workbox 运行时');
check(!allFiles.some((f) => /manifest\.webmanifest$/.test(f)), '不产出 PWA manifest');

// 7) 必要静态资源
for (const required of [
  'favicon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'tools/rescue-export.html',
]) {
  check(existsSync(join(target, required)), `必要资源存在：${required}`);
}

// 8) CSS 无远程依赖
for (const css of cssFiles) {
  const text = readFileSync(join(assetsDir, css), 'utf8');
  check(!/url\(\s*['"]?https?:/i.test(text), `${css} 无远程 url()`);
  check(!/@import\s+(?:url\()?['"]?https?:/i.test(text), `${css} 无远程 @import`);
}

// 9) JS 无远程模块导入
for (const js of jsFiles) {
  const text = readFileSync(join(assetsDir, js), 'utf8');
  check(!/\bimport\s*\(\s*['"]https?:/i.test(text), `${js} 无远程动态 import`);
  check(!/\bfrom\s*['"]https?:/i.test(text), `${js} 无远程静态 import`);
}

// 10) 体积报告在 report() 中计算

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

function report() {
  const totalBytes = existsSync(target)
    ? walk(target).reduce((sum, p) => sum + statSync(p).size, 0)
    : 0;
  let failed = 0;
  for (const c of checks) {
    if (c.ok) {
      console.log(`  ok   ${c.message}${c.detail ? `（${c.detail}）` : ''}`);
    } else {
      failed += 1;
      console.log(`  FAIL ${c.message}${c.detail ? `（${c.detail}）` : ''}`);
    }
  }
  console.log(`\n目标目录：${target}`);
  console.log(
    `文件数：${existsSync(target) ? walk(target).length : 0}，总体积：${(totalBytes / 1024).toFixed(1)} KB`,
  );
  if (failed === 0) {
    console.log('\n离线产物校验通过（exit 0）');
    process.exit(0);
  }
  console.log(`\n离线产物校验失败：${failed} 项（exit 1）`);
  process.exit(1);
}

report();
