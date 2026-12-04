// ============================================================
// 2026-12-04 审计修复 D-09 · 错误边界的「重试」对确定性渲染崩溃无效，且没有重置视图态的出口。
// 修复前：「重试」只清 error 状态；若崩溃由持久化的会话态 / URL 参数引起（坏数据每次渲染都抛），
// 「重试」与「刷新页面」都回到同一张错误卡；卡片上也不显示当前地址参数，报障时说不清是哪条链接。
// 期望：有「重置视图状态后重试」的出口（清会话快照与持久化的筛选状态、去掉地址里的查询串后重载；
// 登录会话、模板等业务数据不动）；卡片上显示当前地址参数。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AppErrorBoundary from '../AppErrorBoundary';

const makeStorage = (): Storage => {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => (map.get(k) ?? null),
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
  };
};
const replaceMock = vi.fn();
const HREF = 'https://pricelens.test/?p=dashboard&c=AE';

beforeEach(() => {
  // jsdom 的 location 不可写、也不实现导航：整个 location 换桩（同 chunkSelfHeal.test 的手法）
  Object.defineProperty(window, 'location', {
    value: { origin: 'https://pricelens.test', pathname: '/', search: '?p=dashboard&c=AE', hash: '', href: HREF, replace: replaceMock, reload: vi.fn(), toString: () => HREF },
    writable: true,
    configurable: true,
  });
  Object.defineProperty(window, 'localStorage', { value: makeStorage(), configurable: true, writable: true });
  Object.defineProperty(window, 'sessionStorage', { value: makeStorage(), configurable: true, writable: true });
  replaceMock.mockClear();
});
afterEach(cleanup);

function Boom(): never {
  throw new Error('坏数据每次渲染都抛');
}

describe('D-09 · 错误卡的重置视图状态出口', () => {
  it('卡片上显示当前地址参数', () => {
    render(
      <AppErrorBoundary>
        <Boom />
      </AppErrorBoundary>,
    );
    expect(screen.getByRole('heading', { name: '页面暂时无法显示' })).toBeTruthy();
    // 修复前：卡片上没有地址参数
    const params = screen.getByTestId('error-boundary-search');
    expect(params.textContent).toBe('地址参数 ?p=dashboard&c=AE');
  });

  it('地址里没有查询串时不显示这一行', () => {
    Object.defineProperty(window, 'location', {
      value: { origin: 'https://pricelens.test', pathname: '/', search: '', hash: '', href: 'https://pricelens.test/', replace: replaceMock, reload: vi.fn() },
      writable: true,
      configurable: true,
    });
    render(
      <AppErrorBoundary>
        <Boom />
      </AppErrorBoundary>,
    );
    expect(screen.queryByTestId('error-boundary-search')).toBeNull();
  });

  it('「重置视图状态后重试」：清会话快照与持久化的筛选状态、不带查询串重载；登录会话与模板不动', async () => {
    sessionStorage.setItem('LPL3.filters.mainsOf.RU.phone', '{"mains":[]}');
    sessionStorage.setItem('LPL3.view.chart', '{"zoom":1}');
    sessionStorage.setItem('other.key', 'keep');
    localStorage.setItem('LPL3.filters', '{"mains":[]}');
    localStorage.setItem('LPL3.auth.session', '{"role":"admin"}');
    localStorage.setItem('LPL3.ui.mainCombos', '[]');
    render(
      <AppErrorBoundary>
        <Boom />
      </AppErrorBoundary>,
    );

    // 修复前：没有这个按钮
    fireEvent.click(await screen.findByRole('button', { name: '重置视图状态后重试' }));
    // 这一步会清掉已保存的产品选择：先确认（antd 给两字按钮自动插空格，名字按「重 置」匹配）
    fireEvent.click(await screen.findByRole('button', { name: /^重\s*置$/ }));

    await waitFor(() => {
      if (replaceMock.mock.calls.length !== 1) throw new Error('没有重载页面');
    });
    expect(replaceMock).toHaveBeenCalledWith('https://pricelens.test/');
    expect(sessionStorage.getItem('LPL3.filters.mainsOf.RU.phone')).toBeNull();
    expect(sessionStorage.getItem('LPL3.view.chart')).toBeNull();
    expect(sessionStorage.getItem('other.key')).toBe('keep'); // 不是本应用的键不动
    expect(localStorage.getItem('LPL3.filters')).toBeNull();
    expect(localStorage.getItem('LPL3.auth.session')).toBe('{"role":"admin"}'); // 登录会话保留
    expect(localStorage.getItem('LPL3.ui.mainCombos')).toBe('[]'); // 模板保留
  });

  it('点「取消」什么都不动', async () => {
    sessionStorage.setItem('LPL3.view.chart', '{"zoom":1}');
    localStorage.setItem('LPL3.filters', '{"mains":[]}');
    render(
      <AppErrorBoundary>
        <Boom />
      </AppErrorBoundary>,
    );
    fireEvent.click(await screen.findByRole('button', { name: '重置视图状态后重试' }));
    fireEvent.click(await screen.findByRole('button', { name: /^取\s*消$/ }));
    expect(replaceMock).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('LPL3.view.chart')).toBe('{"zoom":1}');
    expect(localStorage.getItem('LPL3.filters')).toBe('{"mains":[]}');
  });
});
