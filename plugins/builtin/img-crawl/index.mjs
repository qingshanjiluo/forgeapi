/**
 * img-crawl —— 图片爬取：从页面/站点枚举 <img> 并批量下载
 *
 * 场景：页内全图、按域名过滤、按尺寸过滤、批量存盘、返回 base64 小图。
 * 走 ctx.browser 渲染（能抓懒加载图，滚动触发后取全量）。
 */
import fs from 'node:fs';
import path from 'node:path';

const MIME = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/jpg': '.jpg',
  'image/gif': '.gif', 'image/webp': '.webp', 'image/avif': '.avif',
  'image/svg+xml': '.svg',
};

function extOf(u, mime) {
  if (mime && MIME[mime]) return MIME[mime];
  const m = /\.(png|jpe?g|gif|webp|avif|svg)([?#].*)?$/i.exec(u);
  return m ? (m[1].toLowerCase() === 'jpeg' ? '.jpg' : `.${m[1].toLowerCase()}`) : '.img';
}

export default {
  name: 'img-crawl',
  version: '0.1.0',
  description: '图片爬取：页内/站点 <img> 枚举（含懒加载），按域名/尺寸过滤，批量下载或返回 base64',
  permissions: ['browser', 'net', 'fs-write'],
  schema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: '目标页地址' },
      scroll: { type: 'integer', description: '向下滚动触发懒加载的次数（默认 3，每次 +800px）', default: 3 },
      delayMs: { type: 'integer', description: '每次滚动后等待毫秒（默认 400）', default: 400 },
      domain: { type: 'string', description: '只留该域名下的图（缺省全留）' },
      minW: { type: 'integer', description: '最小宽度像素（过滤小图标）', default: 0 },
      minH: { type: 'integer', description: '最小高度像素', default: 0 },
      max: { type: 'integer', description: '最多取多少张（默认 30）', default: 30 },
      download: { type: 'boolean', description: '是否下载到 dataDir/imgs/（默认 true）', default: true },
      output: { type: 'string', enum: ['path', 'base64', 'url'], description: '返回内容：路径/base64/原图URL', default: 'path' },
      maxBase64Bytes: { type: 'integer', description: 'output=base64 时单图上限字节（默认 300000，超过转 url）', default: 300000 },
    },
    required: ['url'],
  },

  async execute(params, ctx) {
    const url = String(params.url || '').trim();
    if (!url) return { ok: false, error: '需要 url' };
    const host = (() => { try { return new URL(url).hostname; } catch { return ''; } })();
    const scroll = Number(params.scroll ?? 3);
    const delay = Number(params.delayMs ?? 400);
    const minW = Number(params.minW ?? 0);
    const minH = Number(params.minH ?? 0);
    const cap = Number(params.max ?? 30);
    const domain = String(params.domain || '').trim();

    const page = await ctx.browser.page();
    ctx.progress(`打开 ${url}`);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    // 触发懒加载
    for (let i = 0; i < scroll; i++) {
      await page.evaluate(() => window.scrollBy(0, 800));
      await new Promise((r) => setTimeout(r, delay));
    }

    // 收集 img（含 data-src 懒加载属性）
    const raw = await page.evaluate(() => {
      const out = [];
      document.querySelectorAll('img').forEach((el) => {
        const src = el.currentSrc || el.getAttribute('src') || el.getAttribute('data-src') || '';
        if (!src) return;
        const w = el.naturalWidth || el.width || 0;
        const h = el.naturalHeight || el.height || 0;
        out.push({ src, w, h, alt: el.alt || '' });
      });
      return out;
    });

    // 过滤
    const seen = new Set();
    let picked = [];
    for (const it of raw) {
      let s = it.src;
      if (s.startsWith('data:')) { s = s; } // 保留 base64 内嵌
      let u;
      try { u = new URL(s, url).toString(); } catch { continue; }
      if (s.startsWith('data:') && s.length < 60) continue; // 1x1 占位
      if (domain && !new URL(u).hostname.includes(domain)) continue;
      if (it.w && it.w < minW) continue;
      if (it.h && it.h < minH) continue;
      const key = u.split('?')[0];
      if (seen.has(key)) continue;
      seen.add(key);
      picked.push({ url: u, w: it.w, h: it.h, alt: it.alt });
      if (picked.length >= cap) break;
    }

    const out = [];
    for (const p of picked) {
      const row = { url: p.url, 宽: p.w || undefined, 高: p.h || undefined, alt: p.alt || undefined };
      if (params.output === 'url' || p.url.startsWith('data:')) {
        row.取值 = p.url.startsWith('data:') ? '(内嵌 base64，见原 URL)' : p.url;
        row.成功 = true;
        out.push(row);
        continue;
      }
      if (!params.download && params.output === 'path') {
        row.取值 = p.url;
        row.成功 = true;
        out.push(row);
        continue;
      }
      try {
        const mime = p.url.startsWith('data:') ? (p.url.slice(5, p.url.indexOf(';')) || 'image/png') : undefined;
        let body;
        if (p.url.startsWith('data:')) {
          body = Buffer.from(p.url.split(',')[1], 'base64');
        } else {
          // 用页面内 fetch 取二进制（带同源 UA/cookie）
          const buf = await page.evaluate(async (u) => {
            try {
              const r = await fetch(u, { credentials: 'omit' });
              if (!r.ok) return { error: `HTTP ${r.status}` };
              const b = await r.arrayBuffer();
              return { buf: b, type: r.headers.get('content-type') || '' };
            } catch (e) { return { error: String(e && e.message || e) }; }
          }, p.url);
          if (buf.error) { row.状态 = `取图失败: ${buf.error}`; out.push(row); continue; }
          body = Buffer.from(buf.buf);
          row.mime = buf.type || mime;
        }
        if (params.output === 'base64' && body.length <= Number(params.maxBase64Bytes ?? 300000)) {
          row.base64 = body.toString('base64');
          row.字节 = body.length;
        } else if (params.output === 'base64') {
          row.取值 = p.url; // 超上限转 URL，不爆上下文
          row.说明 = 'base64 超限，改返原 URL';
        } else {
          try {
            const dir = path.join(ctx.dataDir, 'imgs');
            fs.mkdirSync(dir, { recursive: true });
            const safe = p.url.replace(/[^a-z0-9._-]+/gi, '_').slice(-70);
            const p2 = path.join(dir, safe);
            fs.writeFileSync(p2, body);
            row.本地路径 = p2;
            row.字节 = body.length;
          } catch (e) {
            row.保存失败 = String(e && e.message || e);
          }
        }
        out.push(row);
      } catch (e) {
        row.状态 = '取图异常 ' + String(e && e.message || e);
        out.push(row);
      }
    }

    const okCount = out.filter((r) => r.本地路径 || r.base64 || r.取值).length;
    return {
      ok: okCount > 0,
      data: { url, host, 枚举数: raw.length, 选取数: out.length, 成功: okCount, images: out },
    };
  },
};
