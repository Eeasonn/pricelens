// ============================================================
// chunk 自愈刷新回归（2026-12-02 第六轮①，Eason）：
// 「首次点击进入数据管理经常失效，必须刷新页面才行」——旧构建标签页拉新构建已换 hash
// 的 chunk 失败。锁定：
//  · isChunkLoadError 识别四类 chunk 加载错误（其余错误不触发自愈）；
//  · selfHealReload 的 sessionStorage 守卫（10 秒内最多自动刷新一次，防死循环）；
//  · AppErrorBoundary 遇 chunk 错 → 「页面已更新，正在为你刷新…」并自动 reload；
//    守卫拦下（刚自动刷新过又失败）→ 维持原错误卡；其他错误维持现状；
//  · lazyAdmin 包装的页面加载失败 → 触发自愈 reload；成功加载清守卫。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { Suspense } from 'react';
import AppErrorBoundary from '../../components/AppErrorBoundary';
import { canSelfHealReload, clearSelfHealGuard, isChunkLoadError, lazyAdmin, selfHealReload } from '../../pages/admin/adminChunks';

const reloadMock = vi.fn();

beforeEach(() => {
  // jsdom 的 window.location.reload 会走「Not implemented: navigation」；整个 location 换桩
  Object.defineProperty(window, 'location', {
    value: { ...window.location, reload: reloadMock },
    writable: true,
    configurable: true,
  });
  sessionStorage.clear();
  reloadMock.mockClear();
  clearSelfHealGuard(); // 真机里触发 reload 后页面即卸载；测试里 reload 是桩，模块级「reload 已触发」标记要手动清
});

afterEach(cleanup);

function Boom({ message }: { message: string }): never {
  throw new Error(message);
}

describe('isChunkLoadError', () => {
  it('识别四类 chunk 加载错误；普通渲染错误不是 chunk 错', () => {
    expect(isChunkLoadError(new Error('Failed to fetch dynamically imported module: /assets/ProductTreePage-abc.js'))).toBe(true);
    expect(isChunkLoadError(new Error('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('error loading dynamically imported module /assets/x.js'))).toBe(true);
    expect(isChunkLoadError(new Error('ChunkLoadError: Loading chunk 5 failed'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Cannot read properties of undefined'))).toBe(false);
    expect(isChunkLoadError('normal failure')).toBe(false);
  });
});

describe('selfHealReload 守卫', () => {
  it('第一次自愈刷新被放行并登记；10 秒内第二次被拦；超 10 秒后放行', () => {
    const t0 = 1_700_000_000_000;
    expect(selfHealReload(t0)).toBe(true);
    expect(reloadMock).toHaveBeenCalledTimes(1);
    expect(canSelfHealReload(t0 + 5_000)).toBe(false);
    expect(selfHealReload(t0 + 5_000)).toBe(false);
    expect(reloadMock).toHaveBeenCalledTimes(1);
    expect(canSelfHealReload(t0 + 10_001)).toBe(true);
    expect(selfHealReload(t0 + 10_001)).toBe(true);
    expect(reloadMock).toHaveBeenCalledTimes(2);
  });

  it('任一管理台 chunk 成功加载即清守卫（下一轮发布又能自愈一次）', async () => {
    const t0 = 1_700_000_000_000;
    expect(selfHealReload(t0)).toBe(true);
    const Ok = lazyAdmin(async () => ({ default: () => <div data-testid="lazy-ok">ok</div> }));
    render(
      <Suspense fallback={null}>
        <Ok />
      </Suspense>,
    );
    await screen.findByTestId('lazy-ok');
    // 成功加载 → 守卫被清 → 立刻又能自愈
    expect(canSelfHealReload(t0 + 1)).toBe(true);
  });
});

describe('AppErrorBoundary · chunk 错自愈', () => {
  it('chunk 加载错：显示「页面已更新，正在为你刷新…」并自动 reload 一次', async () => {
    render(
      <AppErrorBoundary>
        <Boom message="Failed to fetch dynamically imported module: /assets/ProductTreePage-abc.js" />
      </AppErrorBoundary>,
    );
    expect(await screen.findByText('页面已更新，正在为你刷新…')).toBeTruthy();
    expect(reloadMock).toHaveBeenCalledTimes(1);
  });

  it('守卫拦下（刚自动刷新过又失败）：维持原错误卡，不无限刷新', async () => {
    sessionStorage.setItem('LPL3.chunkSelfHeal', String(Date.now() - 1_000)); // 1 秒前刚刷过
    render(
      <AppErrorBoundary>
        <Boom message="Failed to fetch dynamically imported module: /assets/ProductTreePage-abc.js" />
      </AppErrorBoundary>,
    );
    expect(await screen.findByText('页面暂时无法显示')).toBeTruthy();
    expect(reloadMock).not.toHaveBeenCalled();
  });

  it('其他错误维持现状：原错误卡 + 不自动 reload', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      render(
        <AppErrorBoundary>
          <Boom message="Cannot read properties of undefined (reading 'map')" />
        </AppErrorBoundary>,
      );
      expect(await screen.findByText('页面暂时无法显示')).toBeTruthy();
      expect(reloadMock).not.toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
  });
});

describe('lazyAdmin', () => {
  it('页面 chunk 加载失败：触发自愈 reload，并把错误抛给错误边界', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const Failing = lazyAdmin(async () => {
      throw new Error('Importing a module script failed.');
    });
    try {
      render(
        <AppErrorBoundary>
          <Suspense fallback={null}>
            <Failing />
          </Suspense>
        </AppErrorBoundary>,
      );
      await waitFor(() => expect(reloadMock).toHaveBeenCalledTimes(1));
      // React.lazy 缓存 rejection → 错误边界接管：reload 已由 lazy 包装触发，边界不再重复触发，
      // 显示「正在刷新」卡（不闪错误卡）
      expect(await screen.findByText('页面已更新，正在为你刷新…')).toBeTruthy();
      expect(reloadMock).toHaveBeenCalledTimes(1);
    } finally {
      errSpy.mockRestore();
    }
  });
});
