/**
 * click-search —— 点击式交互取数：填框 → 点击元素 → 捕获结果
 *
 * 适用「必须先点一下才有数据」的站点：
 *  - 搜索框输入 + 点「搜索」按钮，抓结果列表
 *  - 点「加载更多 / 展开 / 翻页」触发新内容
 *  - 点弹窗里的链接跳到详情
 *
 * 能力：
 *  - 输入框填词（selector 或 placeholder 文本定位）
 *  - 点击元素（selector / 文本 / 第 N 个匹配）
 *  - 捕获：跳转后 URL、弹窗/新标签、结果区按 rule 提取
 *  - 多步动作（actions 数组：fill → click → wait → 再 click…）
 *
 * 走 ctx.browser（复用池），能过多数需要交互才出数据的页面。
 */
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export default {
  name: 'click-search',
  version: '0.1.0',
  description: '点击式交互取数：填搜索框→点按钮→抓跳转/弹窗/结果列表，支持多步动作序列',
  permissions: ['browser', 'net'],
  schema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: '起始页地址' },
      input: {
        type: 'object',
        description: '可选：先填搜索框。{selector?, placeholder?, text}',
        properties: {
          selector: { type: 'string', description: '输入框 CSS 选择器' },
          placeholder: { type: 'string', description: '按 placeholder 文本定位输入框' },
          text: { type: 'string', description: '要填入的搜索词' },
        },
      },
      click: {
        type: 'object',
        description: '可选：点击目标。{selector?, text?, index?, submit?}',
        properties: {
          selector: { type: 'string', description: '点击目标 CSS 选择器' },
          text: { type: 'string', description: '按可见文本点（按钮/链接文字）' },
          index: { type: 'integer', description: '第几个匹配（text 模式用，默认 0）', default: 0 },
          submit: { type: 'boolean', description: '输入框直接回车提交（true 时跳过 click 定位）', default: false },
        },
      },
      actions: {
        type: 'array',
        description: '可选多步动作序列（比单一 input/click 更灵活）。每步 {type:fill/click/wait/scroll, ...}',
        items: { type: 'object' },
      },
      waitFor: { type: 'string', description: '点击后等这个选择器出现（默认 10s）' },
      capture: {
        type: 'object',
        description: '结果捕获配置 {rule?, root?, limit?, type: list/text/html/urls}',
        properties: {
          type: { type: 'string', enum: ['list', 'text', 'html', 'urls'], default: 'list', description: 'list=按 rule 提每条, text=整块文本, html=原 HTML, urls=页内所有链接' },
          rule: { type: 'string', description: 'list 模式的项选择器（每项再提内层字段）' },
          fields: {
            type: 'object',
            description: 'list 模式下每项要提的字段映射，如 {"title":".t a","url":"a[href]"}',
          },
          root: { type: 'string', description: '结果区容器选择器（缺省整页）' },
          limit: { type: 'integer', description: '最多取几条', default: 20 },
        },
      },
      capturePopups: { type: 'boolean', description: '捕获点击后弹出的新标签页/窗口 URL', default: false },
      delayMs: { type: 'integer', description: '点击后额外等待毫秒（动态渲染）', default: 800 },
    },
    required: ['url'],
  },

  async execute(params, ctx) {
    const url = String(params.url || '').trim();
    if (!url) return { ok: false, error: '需要 url' };
    const page = await ctx.browser.page();
    await page.setViewportSize({ width: 1440, height: 900 });
    ctx.progress(`打开 ${url}`);
    await page.goto(url, { waitUntil: 'domcontentloaded' });

    const events = []; // 操作日志

    // 捕获弹窗（新标签）
    const popupUrls = [];
    if (params.capturePopups) {
      const ctx2 = page.context();
      ctx2.on('page', (p) => {
        p
          .waitForLoadState('domcontentloaded')
          .then(() => popupUrls.push(p.url()))
          .catch(() => {});
      });
    }

    // 找定位器
    const loc = async (sel, text, index = 0) => {
      if (sel) return page.locator(sel).nth(index);
      if (text) {
        // 按可见文本：优先 button/a/input[type=submit]
        return page.getByText(text, { exact: false }).nth(index);
      }
      throw new Error('click 需要 selector 或 text');
    };

    // 输入
    if (params.input && params.input.text) {
      const inp = params.input;
      let target;
      if (inp.selector) target = page.locator(inp.selector).first();
      else if (inp.placeholder) target = page.locator(`input[placeholder*="${inp.placeholder}"],textarea[placeholder*="${inp.placeholder}"]`).first();
      else target = page.locator('input[type="text"],input:not([type]),input[name*="q"],input[placeholder]').first();
      await target.fill(String(inp.text));
      events.push(`fill ${inp.text}`);
      if (params.click && params.click.submit) {
        await target.press('Enter');
        events.push('Enter 提交');
      }
    }

    // 多步动作（优先级高于单一 click）
    if (Array.isArray(params.actions) && params.actions.length) {
      for (let i = 0; i < params.actions.length; i++) {
        const a = params.actions[i];
        if (a.type === 'fill') {
          const target = a.selector ? page.locator(a.selector).first() : page.locator('input').first();
          await target.fill(String(a.text || ''));
          events.push(`fill#${i} ${a.text}`);
        } else if (a.type === 'click') {
          const t = await loc(a.selector, a.text, a.index ?? 0);
          await t.click();
          events.push(`click#${i} ${a.selector || a.text}`);
          await sleep(Number(a.wait ?? params.delayMs ?? 800));
        } else if (a.type === 'wait') {
          await sleep(Number(a.ms ?? 1000));
          events.push(`wait#${i} ${a.ms}ms`);
        } else if (a.type === 'scroll') {
          await page.evaluate((h) => window.scrollBy(0, h), Number(a.px ?? 600));
          events.push(`scroll#${i}`);
          await sleep(400);
        }
      }
    } else if (params.click && !(params.click.submit && params.input)) {
      const c = params.click;
      const target = await loc(c.selector, c.text, c.index ?? 0);
      await target.click();
      events.push(`click ${c.selector || c.text}`);
    }

    // 等待结果：若刚触发了导航（提交/点击跳转），先等新页 DOM ready，避免
    // "Execution context was destroyed"（旧 context 被新导航销毁时 evaluate 必炸）
    if (params.waitFor) {
      try {
        await page.waitForLoadState('domcontentloaded', { timeout: 10000 });
      } catch { /* 非导航类忽略 */ }
      await page
        .waitForSelector(String(params.waitFor), { timeout: 15000 })
        .catch((e) => {
          ctx.log('warn', `等待 ${params.waitFor} 超时: ${e.message}`);
        });
    } else {
      await sleep(Number(params.delayMs ?? 800));
      // 点击/提交后常有跳转：稳妥等 DOM 就绪（非导航时立即返回）
      await page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
    }

    // 捕获结果
    const cap = params.capture || {};
    const capType = cap.type || 'list';
    const capLimit = Number(cap.limit ?? 20);
    let data = {};
    const finalUrl = page.url();

    if (capType === 'urls') {
      const urls = await page.evaluate((root) => {
        const scope = root ? document.querySelector(root) : document;
        return [...scope.querySelectorAll('a[href]')].map((a) => ({ 文本: (a.innerText || '').trim().slice(0, 80), url: a.href })).filter((x) => x.url && !x.url.startsWith('javascript'));
      }, cap.root);
      data = { urls: urls.slice(0, capLimit), total: urls.length };
    } else if (capType === 'text') {
      const text = await page.evaluate((root) => (root ? (document.querySelector(root)?.innerText || '') : document.body.innerText), cap.root);
      data = { text: text.slice(0, 4000) };
    } else if (capType === 'html') {
      const html = await page.evaluate((root) => (root ? (document.querySelector(root)?.outerHTML || '') : document.body.innerHTML), cap.root);
      data = { html: html.slice(0, 6000) };
    } else {
      // list 模式
      const items = await page.evaluate(({ root, rule, fields, limit }) => {
        const scope = root ? document.querySelector(root) : document;
        if (!scope) return { error: 'root 选择器未匹配到容器' };
        let nodes = [];
        if (rule) {
          nodes = [...scope.querySelectorAll(rule)].slice(0, limit).map((el) => {
            const out = { _el: el, html: el.outerHTML.slice(0, 400) };
            if (fields && typeof fields === 'object') {
              for (const [k, sel] of Object.entries(fields)) {
                const sub = el.querySelector(sel);
                out[k] = sub ? (sub.href || sub.innerText || sub.getAttribute('src') || '').trim() : '';
              }
            }
            out.文本 = (el.innerText || '').trim().slice(0, 200);
            delete out._el;
            return out;
          });
        } else {
          nodes = [...(rule ? scope.querySelectorAll(rule) : scope.querySelectorAll('li,article,.item,.result,.card'))]
            .slice(0, limit)
            .map((el) => ({ 文本: (el.innerText || '').trim().slice(0, 200), html: el.outerHTML.slice(0, 300) }));
        }
        return { items: nodes, total: nodes.length };
      }, { root: cap.root || null, rule: cap.rule || null, fields: cap.fields || null, limit: capLimit });
      data = { items: items.items || [], total: items.total || 0, ...(items.error ? { error: items.error } : {}) };
    }

    return {
      ok: true,
      data: {
        起始URL: url,
        跳转后URL: finalUrl,
        弹窗URL: popupUrls.length ? popupUrls : undefined,
        操作日志: events,
        ...data,
      },
      meta: { captured: capType, popupCount: popupUrls.length },
    };
  },
};
