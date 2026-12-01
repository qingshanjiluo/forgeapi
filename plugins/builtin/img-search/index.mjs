/**
 * img-search —— 图片搜索（多渠道）
 *
 * 渠道：
 *  - bing   : Bing Images（走 ctx.browser 渲染，抓 iurl/murl 原图直链）
 *  - yandex : Yandex Images（渲染抓 uimg）
 *  - duckduckgo : DDG Images（渲染抓 thumb 列表）
 *  - google : Google Images（本机常被拦 → 自动降级说明，不静默空）
 *
 * 输出：每条 { 标题, 原图, 缩略, 来源页, 宽, 高, 渠道 }。按 URL 去重合并。
 * 单渠道失败不影响其它；全失败如实报错。
 */
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function bingImages(page, q, limit) {
  const url = `https://www.bing.com/images/search?q=${encodeURIComponent(q)}&form=HDRSC2`;
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000); // 等图懒加载
  const items = await page.evaluate((cap) => {
    const out = [];
    // 优先 a.iusc.m（bing 挂的数据属性）；池里常为 undefined → 回退读卡内 <img> 的 src
    for (const a of document.querySelectorAll('a.iusc')) {
      if (out.length >= cap) break;
      let m = a.m;
      if (typeof m === 'string') { try { m = JSON.parse(m); } catch { m = null; } }
      m = m && typeof m === 'object' ? m : {};
      const fromData = m.murl || '';
      // 回退：卡内 img 的 src（r.bing.com 缩略/原图）
      const img = a.querySelector('img');
      const fromImg = img && img.src ? img.src : '';
      const thumb = fromData || fromImg || '';
      if (!thumb || thumb.includes('r31GrT0Eaf')) continue; // 跳过 bing 自身图标
      out.push({
        标题: m.t || a.getAttribute('aria-label') || '',
        原图: thumb,
        缩略: m.turl || fromImg || '',
        来源页: m.purl || a.href || '',
        宽: m.mw || undefined,
        高: m.mh || undefined,
        渠道: 'bing',
      });
    }
    return out;
  }, limit);
  if (!items.length) {
    const diag = await page.evaluate(() => ({
      iusc: document.querySelectorAll('a.iusc').length,
      img: document.querySelectorAll('a.iusc img').length,
      title: document.title.slice(0, 40),
    }));
    throw new Error(`Bing 图搜无结果（iusc=${diag.iusc} img=${diag.img} title=${diag.title}）`);
  }
  return items;
}

async function yandexImages(page, q, limit) {
  const url = `https://yandex.com/images/search?text=${encodeURIComponent(q)}`;
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  const items = await page.evaluate((cap) => {
    const out = [];
    document.querySelectorAll('div.origin img, .origin__image img').forEach((el) => {
      if (out.length >= cap) return;
      const u = el.src || '';
      if (!u || u.startsWith('data:')) return;
      const card = el.closest('a');
      out.push({ 原图: u, 来源页: card ? card.href : '', 渠道: 'yandex' });
    });
    return out;
  }, limit);
  if (!items.length) throw new Error('Yandex 图搜无结果（本机常撞验证码）');
  return items;
}

async function duckduckgoImages(page, q, limit) {
  const url = `https://duckduckgo.com/?q=${encodeURIComponent(q)}&iax=images&ia=images`;
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  const items = await page.evaluate((cap) => {
    const out = [];
    document.querySelectorAll('a[data-vIdx]').forEach((a) => {
      if (out.length >= cap) return;
      const img = a.querySelector('img');
      if (!img) return;
      const thumb = img.src || '';
      if (!thumb) return;
      out.push({ 原图: thumb, 缩略: thumb, 来源页: a.href || '', 渠道: 'duckduckgo' });
    });
    return out;
  }, limit);
  if (!items.length) throw new Error('DDG 图搜无结果');
  return items;
}

const CHANNELS = { bing: bingImages, yandex: yandexImages, duckduckgo: duckduckgoImages };

export default {
  name: 'img-search',
  version: '0.1.0',
  description: '图片搜索（多渠道）：Bing / Yandex / DuckDuckGo 图搜，渲染抓原图直链，按 URL 去重合并',
  permissions: ['browser', 'net'],
  schema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '图片查询词' },
      channels: { type: 'string', description: '逗号分隔渠道：bing,yandex,duckduckgo（默认 bing,duckduckgo）', default: 'bing,duckduckgo' },
      limit: { type: 'integer', description: '每渠道条数（默认 15）', default: 15 },
      download: { type: 'boolean', description: '把原图下载到 dataDir/imgsearch/（默认 false，只返 URL）', default: false },
    },
    required: ['query'],
  },

  async execute(params, ctx) {
    const q = String(params.query || '').trim();
    if (!q) return { ok: false, error: '需要 query' };
    const names = String(params.channels || 'bing,duckduckgo')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const limit = Number(params.limit ?? 15);

    const page = await ctx.browser.page();
    await page.setViewportSize({ width: 1440, height: 900 });
    // UA 统一（浏览器池默认可能已被改过）
    try {
      await page.context().setDefaultNavigationTimeout(30000);
    } catch { /* 非必须 */ }

    const results = [];
    const channelErrors = [];
    for (const n of names) {
      const fn = CHANNELS[n];
      if (!fn) {
        channelErrors.push({ channel: n, error: `未知渠道（可选: ${Object.keys(CHANNELS).join(',')}）` });
        continue;
      }
      ctx.progress(`图搜 ${n}: ${q}`);
      try {
        const items = await fn(page, q, limit);
        results.push(...items);
        ctx.log('info', `${n} 命中 ${items.length}`);
      } catch (e) {
        const msg = (e && e.message) || String(e);
        ctx.log('warn', `${n}: ${msg}`);
        channelErrors.push({ channel: n, error: msg });
      }
    }

    // 去重（按 原图）
    const seen = new Map();
    for (const it of results) {
      const k = (it.原图 || '').split('?')[0];
      if (!k) continue;
      const prev = seen.get(k);
      if (!prev) seen.set(k, { ...it, 渠道集: [it.渠道] });
      else if (!prev.渠道集.includes(it.渠道)) prev.渠道集.push(it.渠道);
    }
    const uniq = [...seen.values()].map((x) => ({ ...x, 渠道: x.渠道集.join(',') }));

    // 可选下载
    if (params.download && uniq.length) {
      const fs = await import('node:fs');
      const path = await import('node:path');
      const dir = path.join(ctx.dataDir, 'imgsearch');
      fs.mkdirSync(dir, { recursive: true });
      for (const it of uniq.slice(0, limit)) {
        if (!it.原图 || it.原图.startsWith('data:')) continue;
        try {
          const resp = await fetch(it.原图, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20000) });
          if (!resp.ok) continue;
          const buf = Buffer.from(await resp.arrayBuffer());
          const ext = (resp.headers.get('content-type') || '').includes('png')
            ? '.png'
            : (resp.headers.get('content-type') || '').includes('gif')
              ? '.gif'
              : (resp.headers.get('content-type') || '').includes('webp')
                ? '.webp'
                : '.jpg';
          const p2 = path.join(dir, it.原图.replace(/[^a-z0-9._-]+/gi, '_').slice(-60) + ext);
          fs.writeFileSync(p2, buf);
          it.本地路径 = p2;
          it.字节 = buf.length;
        } catch { /* 单张失败不阻断 */ }
      }
    }

    return {
      ok: uniq.length > 0,
      data: { query: q, total: uniq.length, 命中渠道: channelErrors.filter((c) => !c.error).map((c) => c.channel), 渠道错误: channelErrors, images: uniq },
      ...(uniq.length ? {} : { error: '全部渠道失败: ' + channelErrors.map((c) => `${c.channel}: ${c.error}`).join('; ') }),
    };
  },
};
