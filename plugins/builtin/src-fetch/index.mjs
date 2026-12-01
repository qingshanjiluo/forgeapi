/**
 * src-fetch —— 源码获取：抓网页里的 JS/CSS 文件原文、任意 URL 源码
 *
 * 场景：
 *  - 抓某页的 <script src> / <link rel=stylesheet> 列表，并逐个取原文
 *  - 直接取某个 .js/.css/远程文件的原始内容
 *  - 抓 GitHub raw / CDN 上的源码文件
 *
 * 输出：每条 { url, 类型, 大小, 前 N 字节预览, 全文(可选), 本地路径(可选保存) }
 * 全部走 ctx.browser（复用浏览器池，带 UA/cookie，能过多数 CDN 校验）。
 */
import fs from 'node:fs';
import path from 'node:path';

async function resolveUrl(base, href) {
  try {
    return new URL(href, base).toString();
  } catch {
    return href;
  }
}

export default {
  name: 'src-fetch',
  version: '0.1.0',
  description: '源码获取：枚举网页内 JS/CSS 并取原文，或直接抓指定 URL 的源码文件',
  permissions: ['browser', 'net', 'fs-write'],
  schema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: '目标页或目标文件 URL（抓枚举模式时是页地址，直接模式可省略）' },
      mode: { type: 'string', enum: ['page', 'direct'], default: 'page', description: 'page=枚举页内资源, direct=只取 url 本身' },
      kinds: { type: 'string', description: '逗号分隔要抓的资源类型：js,css（默认都抓）', default: 'js,css' },
      fetchContent: { type: 'boolean', description: '是否逐个抓原文（false 只列清单）', default: true },
      maxFiles: { type: 'integer', description: '最多抓几个文件（默认 20，防雪崩）', default: 20 },
      save: { type: 'boolean', description: '抓到的源码存到 dataDir/src/，返回路径', default: false },
      inline: { type: 'boolean', description: '抓内联 <script>（无 src）的内容', default: false },
      previewBytes: { type: 'integer', description: '每条返回的原文预览字节数（默认 400）', default: 400 },
      includeFull: { type: 'boolean', description: '结果里带全文（大文件慎用，吃上下文）', default: false },
    },
  },

  async execute(params, ctx) {
    const url = String(params.url || '').trim();
    if (!url) return { ok: false, error: '需要 url' };
    const kinds = String(params.kinds || 'js,css').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
    const maxFiles = Number(params.maxFiles ?? 20);
    const preview = Number(params.previewBytes ?? 400);

    const page = await ctx.browser.page();
    ctx.progress(`打开 ${url}`);
    await page.goto(url, { waitUntil: 'domcontentloaded' });

    const entries = [];

    if (params.mode !== 'direct') {
      // 枚举页内外部资源
      const items = await page.evaluate((k) => {
        const out = [];
        const sel = [];
        if (k.includes('js')) sel.push('script[src]');
        if (k.includes('css')) sel.push('link[rel="stylesheet"]');
        for (const s of sel) {
          document.querySelectorAll(s).forEach((el) => {
            const type = s.startsWith('script') ? 'js' : 'css';
            out.push({ type, href: type === 'js' ? el.getAttribute('src') : el.getAttribute('href') });
          });
        }
        return out;
      }, kinds);
      for (const it of items) {
        if (!it.href) continue;
        const abs = await resolveUrl(url, it.href);
        entries.push({ url: abs, 类型: it.类型, kind: it.kind || it.类型 });
      }

      if (params.inline && kinds.includes('js')) {
        const inlineJs = await page.evaluate(() =>
          [...document.querySelectorAll('script:not([src])')].map((s) => s.textContent).filter((t) => t && t.trim().length > 20),
        );
        inlineJs.slice(0, 5).forEach((code, i) => {
          entries.push({ url: `${url}#inline-js-${i}`, 类型: 'js', kind: 'js', 内联: true, _code: code });
        });
      }
    } else {
      // 直接模式：url 本身就是文件
      entries.push({ url, 类型: /\.css($|\?)/.test(url) ? 'css' : 'js', kind: /css/.test(url) ? 'css' : 'js' });
    }

    // 去重（同 URL 只一次）
    const seen = new Set();
    const uniq = entries.filter((e) => (seen.has(e.url) ? false : (seen.add(e.url), true)));

    if (!uniq.length) {
      return { ok: false, error: '未找到任何目标资源', data: { url, count: 0 } };
    }

    const limited = uniq.slice(0, maxFiles);
    const files = [];
    for (const e of limited) {
      let content = e._code || null;
      if (!content) {
        try {
          // 走页面 fetch（带同源 cookie/UA），CORS 失败再回退直接 fetch
          content = await page.evaluate(async (u) => {
            try {
              const r = await fetch(u, { credentials: 'omit' });
              if (!r.ok) throw new Error(`HTTP ${r.status}`);
              return { text: await r.text(), status: r.status };
            } catch (err) {
              return { error: String(err && err.message || err) };
            }
          }, e.url);
          content = content.error ? null : content.text;
          if (content === null) {
            // 回退：直接用浏览器 context 的 HTTP（fetch 同源受限时的兜底）
            const resp = await ctx.http.get ? await ctx.http.get(e.url) : null;
            if (resp && resp.body) content = String(resp.body);
          }
        } catch { /* 单文件失败不阻断 */ }
      }

      if (content === null) {
        files.push({ url: e.url, 类型: e.类型, 状态: '取原文失败（CORS/网络）', 仅清单: true });
        continue;
      }

      const f = {
        url: e.url,
        类型: e.类型,
        大小: content.length,
        预览: content.slice(0, preview),
      };
      if (params.save) {
        try {
          const dir = path.join(ctx.dataDir, 'src');
          fs.mkdirSync(dir, { recursive: true });
          const p = path.join(dir, e.url.replace(/[^a-z0-9._-]+/gi, '_').slice(-60));
          fs.writeFileSync(p, content, 'utf8');
          f.本地路径 = p;
        } catch (err) {
          f.保存失败 = String(err && err.message || err);
        }
      }
      if (params.includeFull) f.全文 = content;
      files.push(f);
    }

    return {
      ok: files.some((f) => f.预览 || f.全文),
      data: {
        url,
        count: files.length,
        抓取成功: files.filter((f) => f.预览 || f.全文).length,
        files,
      },
    };
  },
};
