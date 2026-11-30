import { defineConfig, type Plugin } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import { appendFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// SEO 站点绝对地址的唯一来源：构建时传 SITE_URL=https://你的域名。
// 未设置时 index.html 的 canonical/OG/JSON-LD 回退为根相对路径，且不生成 sitemap.xml。
// TODO(待办，提醒 FactrueSolin)：生产域名尚未提供。部署构建必须传 SITE_URL，
// 或拿到域名后把默认值写在这里（process.env.SITE_URL ?? 'https://…'），之后构建零配置。
const siteUrl = (process.env.SITE_URL ?? '').trim().replace(/\/+$/, '');

// 把 index.html 里的 __SITE_URL__ 占位符替换为站点前缀（dev 与 build 都生效）。
function seoHtml(): Plugin {
  return {
    name: 'hideseek-seo-html',
    transformIndexHtml(html) {
      return html.replaceAll('__SITE_URL__', siteUrl);
    },
  };
}

// 构建产物补 robots.txt 的 Sitemap 行并生成单页 sitemap.xml（仅设置了 SITE_URL 时）。
function seoFiles(): Plugin {
  let outDir = 'dist';
  return {
    name: 'hideseek-seo-files',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    closeBundle() {
      if (!siteUrl) return;
      appendFileSync(path.join(outDir, 'robots.txt'), `Sitemap: ${siteUrl}/sitemap.xml\n`);
      const lastmod = new Date().toISOString().slice(0, 10);
      writeFileSync(
        path.join(outDir, 'sitemap.xml'),
        [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
          '  <url>',
          `    <loc>${siteUrl}/</loc>`,
          `    <lastmod>${lastmod}</lastmod>`,
          '    <changefreq>weekly</changefreq>',
          '    <priority>1.0</priority>',
          '  </url>',
          '</urlset>',
          '',
        ].join('\n'),
      );
    },
  };
}

export default defineConfig({
  plugins: [tailwindcss(), seoHtml(), seoFiles()],
  resolve: {
    alias: {
      '@hideseek/shared': fileURLToPath(new URL('../shared/src/index.ts', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    host: true,
  },
});
