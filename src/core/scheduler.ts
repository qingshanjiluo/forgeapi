/**
 * 批量任务调度器
 *
 * 任务文件两种格式：
 *   1) JSON 数组   [{ plugin, params, command? }, ...]
 *   2) JSONL       每行一个任务对象
 *
 * 能力：限并发、失败重试（指数退避）、可选限速（每秒最多 N 个）、
 *       结果落盘（JSONL 追加）、逐条进度回调。
 */
import fs from 'node:fs';
import path from 'node:path';

export interface BatchTask {
  plugin: string;
  command?: string;
  params?: Record<string, unknown>;
  /** 任务标签，便于在结果里对齐 */
  id?: string;
  /**
   * 任务备注（来自任务文件的 `_note`）。
   * 任务文件里 `_note` 常被写成字符串或数组两种形态，这里统一归一为字符串，
   * 绝不把字符串当数组逐字符遍历 —— 那是历史上出现过的一类错误。
   */
  note?: string;
  /** 任务文件里其余 `_` 前缀元数据字段，原样保留供审计/对齐（不传给插件） */
  meta?: Record<string, unknown>;
}

export interface BatchOptions {
  concurrency?: number;
  /** 每个任务最多尝试次数（含首次） */
  retry?: number;
  /** 两次尝试之间的基础退避毫秒（指数增长） */
  retryDelayMs?: number;
  /** 每秒最多启动多少个任务（0 = 不限） */
  ratePerSec?: number;
  /** 单个任务超时毫秒 */
  timeoutMs?: number;
  /** 结果落盘路径（JSONL 追加） */
  outFile?: string;
  onProgress?: (ev: { index: number; total: number; task: BatchTask; state: 'start' | 'ok' | 'fail' | 'retry' }) => void;
}

export interface BatchResult {
  index: number;
  task: BatchTask;
  ok: boolean;
  data?: unknown;
  error?: string;
  ms: number;
  attempts: number;
}

/** 读任务文件：自动识别 JSON 数组 / JSONL / 带 tasks 的包装对象 */
export function readTasks(file: string): BatchTask[] {
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const trimmed = raw.trim();
  if (!trimmed) return [];

  // JSON 数组
  if (trimmed.startsWith('[')) {
    const arr = JSON.parse(trimmed);
    if (!Array.isArray(arr)) throw new Error('任务文件应是 JSON 数组或 JSONL');
    return arr.map(normalizeTask);
  }

  // 单个对象：可能是 ① 单任务 ② { _note, tasks: [...] } 包装
  if (trimmed.startsWith('{')) {
    try {
      const one = JSON.parse(trimmed);
      if (one && typeof one === 'object' && !Array.isArray(one)) {
        // 包装格式：{ _note?, tasks: [...] } —— 旧版会落到 JSONL 分支报
        // 「第 N 行不是合法 JSON」，错误信息完全指不到真正原因
        const list = one.tasks ?? one.items ?? one.batch;
        if (Array.isArray(list)) {
          return list.map(normalizeTask);
        }
        if (one.plugin || one.name) return [normalizeTask(one)];
        // 既不是包装也不是单任务 —— 给出能直接照做的提示
        throw new Error(
          '任务文件是单个对象但既没有 plugin 字段、也没有 tasks 数组。'
          + `当前字段：${Object.keys(one).join(', ') || '(空)'}。`
          + '应为 JSON 数组 [{plugin,...}]、JSONL、或 { tasks: [...] } 包装格式。',
        );
      }
    } catch (e) {
      // JSON.parse 失败 → 落到 JSONL；normalizeTask/结构错误 → 直接抛（别被 JSONL 掩盖）
      if (!(e instanceof SyntaxError)) throw e;
    }
  }

  // JSONL
  const out: BatchTask[] = [];
  for (const [i, line] of trimmed.split('\n').entries()) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    try {
      out.push(normalizeTask(JSON.parse(s)));
    } catch (e) {
      if (e instanceof SyntaxError) throw new Error(`第 ${i + 1} 行不是合法 JSON: ${e.message}`);
      throw new Error(`第 ${i + 1} 行任务无效: ${(e as Error).message}`);
    }
  }
  return out;
}

function normalizeTask(t: any): BatchTask {
  if (!t || typeof t !== 'object' || Array.isArray(t)) throw new Error('任务必须是对象');

  // plugin：允许写成 plugin 或 name（历史写法），但必须是字符串
  const pluginRaw = t.plugin ?? t.name;
  if (!pluginRaw || typeof pluginRaw !== 'string') throw new Error('任务缺少 plugin 字段');
  const plugin = pluginRaw;

  // params：给了就必须是对象。历史上这里静默降级成 {}，把「传错类型」变成
  // 「插件少参数」的间接错误，排查成本极高 —— 现在直接报清楚。
  let params: Record<string, unknown> = {};
  if (t.params !== undefined && t.params !== null) {
    if (typeof t.params !== 'object' || Array.isArray(t.params)) {
      const actual = Array.isArray(t.params) ? 'array' : typeof t.params;
      throw new Error(`任务 ${plugin} 的 params 必须是对象，当前是 ${actual}`);
    }
    params = t.params;
  }

  // _note：字符串 / 数组 / 标量三种写法都归一成字符串。
  // 关键：绝不 `for (const c of note)` 逐字符遍历 —— 那正是「字符串被当数组」的坑。
  let note: string | undefined;
  const rawNote = t._note ?? t.note;
  if (typeof rawNote === 'string') {
    note = rawNote;
  } else if (Array.isArray(rawNote)) {
    note = rawNote.map((x) => (typeof x === 'string' ? x : String(x))).join(' / ');
  } else if (rawNote !== undefined && rawNote !== null) {
    note = String(rawNote);
  }

  // 其余 `_` 前缀字段原样保留（审计/对齐用），一律不传进 params
  const meta: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(t)) {
    if (k.startsWith('_') && k !== '_note') meta[k] = v;
  }

  return {
    plugin,
    command: typeof t.command === 'string' ? t.command : undefined,
    params,
    id: t.id === undefined || t.id === null ? undefined : String(t.id),
    ...(note === undefined ? {} : { note }),
    ...(Object.keys(meta).length ? { meta } : {}),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * 执行批量任务。
 * runner 由调用方提供（通常是 engine.run 的薄包装），便于测试注入假实现。
 */
export async function runBatch(
  tasks: BatchTask[],
  runner: (task: BatchTask) => Promise<{ ok: boolean; data?: unknown; error?: string; ms: number }>,
  opts: BatchOptions = {},
): Promise<BatchResult[]> {
  const concurrency = Math.max(1, Math.min(opts.concurrency ?? 3, tasks.length || 1));
  const maxAttempts = Math.max(1, opts.retry ?? 1);
  const baseDelay = opts.retryDelayMs ?? 400;
  const rate = opts.ratePerSec ?? 0;
  const minGap = rate > 0 ? 1000 / rate : 0;

  const results: BatchResult[] = new Array(tasks.length);
  let cursor = 0;
  let lastStart = 0;
  // 限速用串行链：并发的 worker 依次排队通过，避免同时放行
  let gateChain: Promise<void> = Promise.resolve();

  const outStream = opts.outFile
    ? (() => {
        fs.mkdirSync(path.dirname(opts.outFile!), { recursive: true });
        return fs.createWriteStream(opts.outFile!, { flags: 'a' });
      })()
    : null;

  const gate = (): Promise<void> => {
    if (!minGap) return Promise.resolve();
    gateChain = gateChain.then(async () => {
      const wait = lastStart + minGap - Date.now();
      if (wait > 0) await sleep(wait);
      lastStart = Date.now();
    });
    return gateChain;
  };

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor++;
      if (index >= tasks.length) return;
      const task = tasks[index];

      let attempt = 0;
      let lastErr = '';
      let lastMs = 0;

      while (attempt < maxAttempts) {
        attempt++;
        await gate();
        opts.onProgress?.({ index, total: tasks.length, task, state: attempt === 1 ? 'start' : 'retry' });

        const t0 = Date.now();
        try {
          const r = await withTimeout(runner(task), opts.timeoutMs);
          lastMs = r.ms || Date.now() - t0;
          if (r.ok) {
            const one: BatchResult = { index, task, ok: true, data: r.data, ms: lastMs, attempts: attempt };
            results[index] = one;
            opts.onProgress?.({ index, total: tasks.length, task, state: 'ok' });
            outStream?.write(JSON.stringify({ type: 'result', ...one }) + '\n');
            break;
          }
          lastErr = r.error || '未知错误';
        } catch (e) {
          lastErr = (e as Error).message;
          lastMs = Date.now() - t0;
        }

        if (attempt < maxAttempts) {
          await sleep(baseDelay * Math.pow(2, attempt - 1));
          continue;
        }
        const failed: BatchResult = { index, task, ok: false, error: lastErr, ms: lastMs, attempts: attempt };
        results[index] = failed;
        opts.onProgress?.({ index, total: tasks.length, task, state: 'fail' });
        outStream?.write(JSON.stringify({ type: 'result', ...failed }) + '\n');
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  if (outStream) {
    await new Promise<void>((r) => outStream.end(() => r()));
  }
  return results;
}

async function withTimeout<T>(p: Promise<T>, ms?: number): Promise<T> {
  if (!ms || ms <= 0) return p;
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`任务超时（${ms}ms）`)), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([p, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

/** 批量结果汇总 */
export function summarizeBatch(results: BatchResult[]): {
  total: number; ok: number; fail: number; ms: number;
  byPlugin: Record<string, { ok: number; fail: number }>;
  failures: { index: number; plugin: string; id?: string; note?: string; error: string }[];
} {
  let ok = 0;
  let fail = 0;
  let ms = 0;
  const byPlugin: Record<string, { ok: number; fail: number }> = {};
  const failures: { index: number; plugin: string; id?: string; note?: string; error: string }[] = [];

  for (const r of results) {
    if (!r) continue;
    ms += r.ms || 0;
    const bucket = (byPlugin[r.task.plugin] ||= { ok: 0, fail: 0 });
    if (r.ok) { ok++; bucket.ok++; }
    else {
      fail++; bucket.fail++;
      failures.push({ index: r.index, plugin: r.task.plugin, id: r.task.id, note: r.task.note, error: r.error || '' });
    }
  }
  return { total: results.filter(Boolean).length, ok, fail, ms, byPlugin, failures };
}