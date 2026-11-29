// ============================================================
// 配置同步到服务器（src/state/configImportExport.ts 底部的 syncConfigToServer）：
// 2026-11-29 审计修复 P2-3——POST /api/config 会让服务器同步重派生（现网实测 15 s），
// 前端此前 10 s 就放弃并把配置落进待发队列：每次导入配置都「假失败」，下次启动再重发
// 一遍（服务器共做两次全量派生，启动白屏约 18 s）。
// 只 mock fetch 与服务模式探测；假时钟推进超时。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../data/serviceMode', () => ({ isServiceMode: () => true }));

import { applyImportPayload, exportConfigSnapshot } from '../configImportExport';

const SYNC_PENDING_KEY = 'LPL3.config.syncPending';

// 本仓库 vitest jsdom 不带 localStorage：装内存桩（Map 实现）
beforeAll(() => {
  const w = window as unknown as { localStorage?: Storage };
  if (w.localStorage) return;
  const mem = new Map<string, string>();
  const shim: Storage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => void mem.set(k, String(v)),
    removeItem: (k) => void mem.delete(k),
    clear: () => void mem.clear(),
    key: (i) => [...mem.keys()][i] ?? null,
    get length() {
      return mem.size;
    },
  };
  Object.defineProperty(w, 'localStorage', { configurable: true, value: shim });
});

interface Post {
  url: string;
  body: unknown;
  abortedAt: number | null;
  resolve: (res: Response) => void;
}

let posts: Post[];

/** fetch 桩：挂起直到被中止（记下中止时刻）或用例主动回执 */
const installFetch = (): void => {
  posts = [];
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    const post: Post = { url: String(input), body: init?.body, abortedAt: null, resolve };
    posts.push(post);
    init?.signal?.addEventListener('abort', () => {
      post.abortedAt = Date.now();
      reject(new DOMException('Aborted', 'AbortError'));
    });
  })));
};

/** 让 applyImportPayload 之后的微任务（动态 import、取信号、挂定时器）跑完 */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

/** 导入一份配置（= 触发一次同步）并等到 POST 发出 */
const importAndPost = async (): Promise<Post> => {
  expect(applyImportPayload(exportConfigSnapshot()).applied).toBe(true);
  await flush();
  expect(posts).toHaveLength(1);
  expect(posts[0].url).toBe('/api/config');
  return posts[0];
};

const pendingSync = (): string | null => localStorage.getItem(SYNC_PENDING_KEY);

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  installFetch();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('配置同步超时（2026-11-29 审计修复 P2-3）', () => {
  it('派生耗时 15 s（现网实测）：同步不放弃、不落待发队列', async () => {
    const post = await importAndPost();

    await vi.advanceTimersByTimeAsync(15_000);

    expect(post.abortedAt, '15 s 时请求已被中止——服务器还在派生，这次同步被判成失败').toBeNull();
    expect(pendingSync()).toBeNull();
  });

  it('服务器 16 s 回执 → 同步成功，不落待发队列', async () => {
    const post = await importAndPost();
    await vi.advanceTimersByTimeAsync(16_000);

    post.resolve({ ok: true, status: 200 } as Response);
    await flush();

    expect(post.abortedAt).toBeNull();
    expect(pendingSync()).toBeNull();
  });

  it('超过 120 s 仍无回执 → 中止并落待发队列（下次启动重发同一份配置）', async () => {
    const post = await importAndPost();
    const armedAt = Date.now(); // 中止定时器已挂上（importAndPost 里 flush 过）

    await vi.advanceTimersByTimeAsync(119_000);
    expect(post.abortedAt).toBeNull(); // 上限之内一直等
    await vi.advanceTimersByTimeAsync(2_000);
    expect(post.abortedAt! - armedAt).toBe(120_000);
    await flush();

    expect(pendingSync()).toBe(String(post.body));
  });

  it('网络错误（服务器不可达）→ 立即落待发队列，不等超时', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }));

    expect(applyImportPayload(exportConfigSnapshot()).applied).toBe(true);
    await flush(); // 没有推进任何时间

    expect(pendingSync()).not.toBeNull();
  });
});
