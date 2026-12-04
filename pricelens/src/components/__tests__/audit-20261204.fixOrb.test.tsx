// @vitest-environment jsdom
// ============================================================
// 2026-12-04 审计修复 D-07 · 纠错开着时切到摆位视图：Dashboard 把 fixMode 遮成 false 传给快捷球——
// 球上写「纠错模式」像没开一样，点了又提示「请切回折线趋势图后再开启」，退不出来。
// 现在传真实状态：已开启时任何视图下点一下就退出；没开启且当前视图没有价格点时照旧提示。
// （Dashboard.tsx 当时在另一会话手里，它的改动进 main 之后才补。）
// ============================================================
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import FloatingQuickMenu from '../FloatingQuickMenu';
import { startAuthSession } from '../../auth/session';

// 本包没有 @types/node：源码原文经变量说明符动态取 node:fs 读取（与 scrollbarTokens.test.ts 同法）
interface FsLike {
  readFileSync(path: string, encoding: 'utf8'): string;
}
const fsOf = async (): Promise<FsLike> => (await import(/* @vite-ignore */ 'node:fs' as string)) as FsLike;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('D-07 · 快捷球的纠错状态', () => {
  it('纠错开着 + 当前视图没有价格点：按钮名称是「退出纠错模式」，点了就回调，不弹提示', () => {
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'server' });
    const onToggle = vi.fn();
    render(
      <AntdApp>
        <FloatingQuickMenu fixMode fixAvailable={false} onToggleFixMode={onToggle} />
      </AntdApp>,
    );
    fireEvent.click(screen.getByTestId('floating-quick-trigger'));
    const fix = screen.getByTestId('floating-quick-fix');
    expect(fix.getAttribute('aria-label')).toBe('退出纠错模式');
    expect(fix.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(fix);
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/请切回折线趋势图后再开启纠错模式/)).toBeNull();
  });

  it('纠错没开 + 当前视图没有价格点：照旧提示，不回调', () => {
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'server' });
    const onToggle = vi.fn();
    render(
      <AntdApp>
        <FloatingQuickMenu fixMode={false} fixAvailable={false} onToggleFixMode={onToggle} />
      </AntdApp>,
    );
    fireEvent.click(screen.getByTestId('floating-quick-trigger'));
    expect(screen.getByTestId('floating-quick-fix').getAttribute('aria-label')).toContain('纠错模式：点击图上价格点直达修复');
    fireEvent.click(screen.getByTestId('floating-quick-fix'));
    expect(screen.getByText(/请切回折线趋势图后再开启纠错模式/)).toBeTruthy();
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('Dashboard 把真实状态传给快捷球（不再按摆位视图遮掉）', async () => {
    // .tsx 用例里 import.meta.url 不是 file: 地址，按测试进程的工作目录（pricelens/）定位
    const cwd = (globalThis as { process?: { cwd(): string } }).process?.cwd() ?? '.';
    const fs = await fsOf();
    const src = fs.readFileSync(`${cwd}/src/pages/Dashboard.tsx`, 'utf8');
    const wired = src.match(/<FloatingQuickMenu[\s\S]*?\/>/)?.[0] ?? '';
    expect(wired).toContain('fixMode={fixMode}');
    expect(wired).not.toContain('fixMode && !placementActive');
    expect(wired).toContain('fixAvailable={!placementActive}');
  });
});
