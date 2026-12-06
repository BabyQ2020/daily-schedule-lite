import type { Plugin } from 'vite';

/**
 * 离线构建专用：把 Vite 生成的 ES Module 入口改写成 file:// 可加载的经典脚本。
 *
 * 背景（已核实）：Vite 6 的 HTML 注入函数 `toScriptTag` 硬编码
 * `type="module"` 与 `crossorigin`，没有任何配置项可以关闭；
 * 而 file:// 下模块脚本会被 CORS 拦截，因此必须在 HTML 产物上改写。
 *
 * 该插件只作用于构建产物的 index.html，不改动任何业务源码。
 */
export function classicHtml(): Plugin {
  return {
    name: 'work-lite-offline-classic-html',
    enforce: 'post',
    transformIndexHtml(html: string): string {
      let out = html;

      // 1) <script type="module" crossorigin src="..."> -> <script defer src="...">
      out = out.replace(/<script\b([^>]*)>/g, (tag: string, attrs: string) => {
        if (!/\btype="module"/.test(attrs)) return tag;
        let next = attrs
          .replace(/\s*type="module"/, '')
          .replace(/\s*crossorigin(?:="[^"]*")?/, '');
        if (/\bsrc=/.test(next) && !/\bdefer\b/.test(next) && !/\basync\b/.test(next)) {
          next += ' defer';
        }
        return `<script${next}>`;
      });

      // 2) 去掉 modulepreload（file:// 下无意义，且带 crossorigin）
      out = out.replace(/<link\b[^>]*\brel="modulepreload"[^>]*>\s*/g, '');

      // 3) 去掉样式表等链接上的 crossorigin（否则按 CORS 模式请求，file:// 会失败）
      out = out.replace(/<link\b([^>]*)>/g, (tag: string, attrs: string) => {
        if (!/\bcrossorigin\b/.test(attrs)) return tag;
        return `<link${attrs.replace(/\s*crossorigin(?:="[^"]*")?/, '')}>`;
      });

      // 4) 去掉 PWA manifest 链接（离线构建不产出 manifest）
      out = out.replace(/<link\b[^>]*\brel="manifest"[^>]*>\s*/g, '');

      // 5) 本地绝对路径 -> 相对路径（file:// 下 "/assets/x" 会解析到盘符根）
      out = out.replace(/(\s(?:src|href))="\/(?!\/)/g, '$1="./');

      return out;
    },
  };
}
