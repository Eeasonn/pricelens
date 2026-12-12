// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import StackedPlatformPills from '../StackedPlatformPills';
import ElasticSplitPane from '../ElasticSplitPane';
import BorderBeamBox from '../BorderBeamBox';
import ShareViewCapsule from '../ShareViewCapsule';
import FluidRailTooltip from '../FluidRailTooltip';

if (typeof window !== 'undefined' && !window.matchMedia) {
  window.matchMedia = ((query: string): MediaQueryList => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

afterEach(cleanup);

describe('LeiBox 一期 6 项共享动效原语', () => {
  it('1. StackedPlatformPills：多平台默认叠放，点击/悬停展开，单平台直接平铺', () => {
    render(
      <StackedPlatformPills
        testId="pills-sa"
        items={[
          { name: 'Jarir', isDefault: true, modelCount: 336, tooltip: 'Jarir 336' },
          { name: 'eXtra', isDefault: false, modelCount: 290, tooltip: 'eXtra 290' },
          { name: 'Amazon', isDefault: false, modelCount: 215, tooltip: 'Amazon 215' },
        ]}
      />,
    );
    const box = screen.getByTestId('pills-sa');
    expect(box.getAttribute('data-open')).toBe('false');
    expect(box.textContent).toContain('+2');
    fireEvent.click(box);
    expect(box.getAttribute('data-open')).toBe('true');
  });

  it('1b. StackedPlatformPills（带 onSelect）：叠放未展开时首次触按/点击先展开而不盲触发 onSelect，展开后再点才触发 onSelect', () => {
    const selected: string[] = [];
    render(
      <StackedPlatformPills
        testId="pills-select"
        onSelect={(name) => selected.push(name)}
        items={[
          { name: 'Jarir', isDefault: true, modelCount: 336, tooltip: 'Jarir 336' },
          { name: 'eXtra', isDefault: false, modelCount: 290, tooltip: 'eXtra 290' },
        ]}
      />,
    );
    const box = screen.getByTestId('pills-select');
    const pills = box.querySelectorAll('.lpl-stacked-pill');
    expect(box.getAttribute('data-open')).toBe('false');

    // 未悬停（触屏首点）：点击首枚胶囊仅展开，不盲触发 onSelect
    fireEvent.click(pills[0]);
    expect(box.getAttribute('data-open')).toBe('true');
    expect(selected).toEqual([]);

    // 已展开后点击第二枚胶囊：正常触发 onSelect
    fireEvent.click(pills[1]);
    expect(selected).toEqual(['eXtra']);
  });

  it('2. FluidRailTooltip：渲染收起态侧栏流体胶囊并随 activeIndex 切换可见态', () => {
    render(
      <FluidRailTooltip
        items={[
          { key: 'tree', label: '产品覆盖' },
          { key: 'price', label: '价格明细' },
        ]}
        activeIndex={1}
        anchorRects={[
          { top: 100, left: 0, height: 34 },
          { top: 138, left: 0, height: 34 },
        ]}
        visible
      />,
    );
    const tip = screen.getByTestId('admin-fluid-tooltip');
    expect(tip.getAttribute('aria-hidden')).toBe('false');
    expect(tip.textContent).toContain('价格明细');
  });

  it('3. ElasticSplitPane：中缝把手支持键盘左右微调比例', () => {
    render(
      <ElasticSplitPane
        initialRatio={0.42}
        minRatio={0.28}
        maxRatio={0.6}
        left={<div>左栏</div>}
        right={<div>右栏</div>}
      />,
    );
    const handle = screen.getByTestId('elastic-split-handle');
    expect(handle.getAttribute('aria-valuenow')).toBe('42');
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(handle.getAttribute('aria-valuenow')).toBe('45');
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(handle.getAttribute('aria-valuenow')).toBe('42');
  });

  it('4. BorderBeamBox：静默态 active=false，异步运行态 active=true', () => {
    const { rerender } = render(
      <BorderBeamBox active={false} testId="beam">
        <span>规则栏</span>
      </BorderBeamBox>,
    );
    expect(screen.getByTestId('beam').getAttribute('data-active')).toBe('false');
    rerender(
      <BorderBeamBox active testId="beam">
        <span>规则栏</span>
      </BorderBeamBox>,
    );
    expect(screen.getByTestId('beam').getAttribute('data-active')).toBe('true');
  });

  it('6. ShareViewCapsule：点击「分享」展开面板并展示当前地址与账号角色', () => {
    render(
      <AntdApp>
        <ShareViewCapsule user="admin" role="admin" viewLabel="覆盖总览" />
      </AntdApp>,
    );
    expect(screen.queryByTestId('header-share-popover')).toBeNull();
    fireEvent.click(screen.getByTestId('header-share-btn'));
    const pop = screen.getByTestId('header-share-popover');
    expect(pop.textContent).toContain('分享当前视角');
    expect(pop.textContent).toContain('覆盖总览');
    expect(pop.textContent).toContain('admin');
  });
});
