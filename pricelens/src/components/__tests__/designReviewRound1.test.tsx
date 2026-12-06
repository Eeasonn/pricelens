// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface FsLike {
  readFileSync(path: string, encoding: 'utf8'): string;
}
const readSrcFile = async (relPathFromPricelens: string): Promise<string> => {
  const fs = (await import(/* @vite-ignore */ ('node:fs' as string))) as FsLike;
  const cwd = (globalThis as unknown as { process: { cwd: () => string } }).process.cwd();
  return fs.readFileSync(`${cwd}/${relPathFromPricelens}`, 'utf8');
};
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { PageProvider } from '../../state/PageContext';
import { FiltersProvider } from '../../state/FiltersContext';
import PageHeader from '../PageHeader';
import FloatingQuickMenu from '../FloatingQuickMenu';
import { startAuthSession } from '../../auth/session';
import { errorSoft, errorSoftInk } from '../../theme/tokens';

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
}

describe('Neon Design Review Round 1 回归守卫', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'server' });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('tokens 导出 errorSoft / errorSoftInk 且满足深红对比色语义', () => {
    expect(errorSoft).toBe('#fef3f2');
    expect(errorSoftInk).toBe('#c20000');
  });

  it('PageHeader 使用 PriceAgentMark 且不再渲染 RobotOutlined', () => {
    const { container } = render(
      <AntdApp>
        <PageProvider>
          <FiltersProvider>
            <PageHeader />
          </FiltersProvider>
        </PageProvider>
      </AntdApp>,
    );
    const entry = document.querySelector('[data-coming-soon="问 PriceAgent"]') as HTMLElement;
    expect(entry).toBeTruthy();
    expect(entry.querySelector('.anticon-robot')).toBeNull();
    expect(container.querySelector('.anticon-robot')).toBeNull();
    expect(entry.querySelector('svg')).not.toBeNull();
  });

  it('保留 :where(.lpl-hit) 定位防遮挡', async () => {
    const idxCss = await readSrcFile('src/index.css');
    expect(idxCss).toMatch(/:where\(\.lpl-hit\)\s*\{\s*position:\s*relative;/);
  });

  it('FloatingQuickMenu 挂载至 body 且不裹 Tooltip span，常规点击主球即可展开', () => {
    render(
      <AntdApp>
        <FloatingQuickMenu fixMode={false} onToggleFixMode={vi.fn()} />
      </AntdApp>,
    );
    const dock = screen.getByTestId('floating-quick-menu');
    const fixBtn = screen.getByTestId('floating-quick-fix') as HTMLButtonElement;
    expect(dock.parentElement).toBe(document.body);
    expect(dock.getAttribute('data-open')).toBe('false');
    expect(fixBtn.disabled).toBe(true);
    expect(fixBtn.parentElement?.classList.contains('lpl-mb-actions')).toBe(true);

    fireEvent.click(screen.getByTestId('floating-quick-trigger'));
    expect(dock.getAttribute('data-open')).toBe('true');
    expect(screen.getByTestId('floating-quick-fix')).toBe(fixBtn);
    expect(fixBtn.disabled).toBe(false);

    fireEvent.click(screen.getByTestId('floating-quick-trigger'));
    expect(dock.getAttribute('data-open')).toBe('false');
    expect(screen.getByTestId('floating-quick-fix')).toBe(fixBtn);
    expect(fixBtn.disabled).toBe(true);
  });
});
