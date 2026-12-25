// ============================================================
// 折线样式上主屏（2026-11-28 Eason）：「阶梯 | 平滑」两档 Segmented 常驻工具行左簇、
// 齿轮旁，不必打开齿轮弹层；「自适应」档退役（任何粒度缺省平滑，齿轮不再标「已修改」）；
// 传 onLineShape 才渲染（无死控件）。另验缺周沿用开关的提交。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import ChartToolbar from '../ChartToolbar';

afterEach(cleanup);

const clickSegmented = (text: string): void => {
  const item = screen.getByText(text).closest('.ant-segmented-item');
  if (!item) throw new Error(`segmented item not found: ${text}`);
  fireEvent.click(within(item as HTMLElement).getByRole('radio'));
};
const isSelected = (text: string): boolean =>
  screen.getByText(text).closest('.ant-segmented-item')?.className.includes('ant-segmented-item-selected') ?? false;

describe('折线样式上主屏（2026-11-28 Eason）', () => {
  it('主屏直接出「阶梯 | 平滑」，缺省选中平滑；不用打开齿轮', () => {
    render(<ChartToolbar mode="cluster" currency="usd" compactLeft lineShape="smooth" onLineShape={vi.fn()} />);
    expect(screen.getByText('阶梯')).toBeTruthy();
    expect(screen.getByText('平滑')).toBeTruthy();
    expect(isSelected('平滑')).toBe(true);
    expect(isSelected('阶梯')).toBe(false);
  });

  it('点「平滑」→ onLineShape(smooth)；点「阶梯」→ onLineShape(step)', () => {
    // 受控组件：点「当前未选中」的那一档才触发提交（已选中的一档再点不触发）
    const onShape = vi.fn();
    const first = render(<ChartToolbar mode="all" currency="usd" lineShape="step" onLineShape={onShape} />);
    expect(isSelected('阶梯')).toBe(true);
    clickSegmented('平滑');
    expect(onShape).toHaveBeenCalledWith('smooth');
    first.unmount();
    const onStep = vi.fn();
    render(<ChartToolbar mode="all" currency="usd" lineShape="smooth" onLineShape={onStep} />);
    clickSegmented('阶梯');
    expect(onStep).toHaveBeenCalledWith('step');
  });

  it('「自适应」不再存在：主屏与齿轮弹层都没有；弹层也不再有折线样式行', () => {
    render(<ChartToolbar mode="cluster" currency="usd" compactLeft lineShape="step" onLineShape={vi.fn()} />);
    expect(screen.queryByText('自适应')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '图表显示设置' }));
    expect(screen.queryByText('自适应')).toBeNull();
    expect(screen.queryByText('折线样式')).toBeNull();
  });

  it('选了阶梯不算齿轮「已修改」：折线样式在主屏自显状态', () => {
    render(<ChartToolbar mode="cluster" currency="usd" compactLeft lineShape="step" onLineShape={vi.fn()} />);
    // RoundIconButton 蓝点 = active 态的 <i> 角标
    expect(screen.getByRole('button', { name: '图表显示设置' }).querySelector('i[aria-hidden]')).toBeNull();
  });

  it('不传 onLineShape（或 featureVisibility.lineShape=false）→ 不渲染切换', () => {
    const { unmount } = render(<ChartToolbar mode="all" currency="usd" />);
    expect(screen.queryByText('平滑')).toBeNull();
    expect(screen.queryByText('阶梯')).toBeNull();
    unmount();
    render(<ChartToolbar mode="all" currency="usd" lineShape="smooth" onLineShape={vi.fn()} featureVisibility={{ lineShape: false }} />);
    expect(screen.queryByText('平滑')).toBeNull();
  });

  it('量价页同款（mode=all、非 compactLeft）：切换在齿轮右侧', () => {
    const { container } = render(<ChartToolbar mode="all" currency="usd" lineShape="smooth" onLineShape={vi.fn()} />);
    const toolbar = container.querySelector('.lpl-toolbar')!;
    const texts = Array.from(toolbar.querySelectorAll('.ant-segmented-item-label')).map((el) => el.textContent);
    expect(texts).toEqual(['阶梯', '平滑']);
    // 齿轮在前、切换紧随其后（同一左簇）
    const gear = screen.getByRole('button', { name: 'Y 轴显示设置' });
    expect(gear.compareDocumentPosition(screen.getByText('平滑')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('缺周沿用外置开关：直接在主屏渲染 → 点击触发 onCarryGapOn(true)；开启时按钮自身 aria-pressed=true，不占用 ⋯ 也不触发 ⋯ 蓝点', () => {
    const onCarryGapOn = vi.fn();
    const { unmount } = render(
      <ChartToolbar mode="actions" currency="usd" promoBandsOn={false} onPromoBandsOn={vi.fn()} carryGapOn={false} onCarryGapOn={onCarryGapOn} /> as ReactElement,
    );
    const more = screen.getByRole('button', { name: '更多显示选项' });
    expect(more.getAttribute('title')).not.toContain('缺周沿用');
    expect(more.querySelector('i[aria-hidden]')).toBeNull();
    const carryBtn = screen.getByTestId('carry-gap-toggle');
    expect(carryBtn.getAttribute('aria-pressed')).toBe('false');
    // 缺周沿用排在 ⋯ 左侧
    expect(carryBtn.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(carryBtn);
    expect(onCarryGapOn).toHaveBeenCalledWith(true);
    unmount();
    render(<ChartToolbar mode="actions" currency="usd" promoBandsOn={false} onPromoBandsOn={vi.fn()} carryGapOn onCarryGapOn={vi.fn()} />);
    expect(screen.getByTestId('carry-gap-toggle').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: '更多显示选项' }).querySelector('i[aria-hidden]')).toBeNull();
  });
});

describe('方案 C1：统一「⚙ 设置」单栏 1.0 主面板 + 左侧「2.0 功能」二级菜单', () => {
  const fullUnifiedProps = {
    mode: 'unified' as const,
    compactLeft: true,
    currency: 'usd' as const,
    sliderScale: 1,
    onSliderScale: vi.fn(),
    showYTicks: true,
    onShowYTicks: vi.fn(),
    showTiers: false,
    onShowTiers: vi.fn(),
    tiersDefault: false,
    lineShape: 'smooth' as const,
    onLineShape: vi.fn(),
    yLimit: { min: null, max: null },
    onYLimit: vi.fn(),
    yRangeScale: { min: 500, max: 1500, interval: 200 },
    priceTypes: { discounted: true, rrp: false },
    onPriceTypeToggle: vi.fn(),
    tipMode: 'wow' as const,
    onTipMode: vi.fn(),
    labelMode: 'compact' as const,
    onLabelMode: vi.fn(),
    pointPanelOpen: false,
    onPointPanelToggle: vi.fn(),
    volumeOn: false,
    onVolumeOn: vi.fn(),
    promoBandsOn: false,
    onPromoBandsOn: vi.fn(),
    offersOn: false,
    onOffersOn: vi.fn(),
    carryGapOn: true,
    onCarryGapOn: vi.fn(),
    changeThreshold: null,
    onChangeThreshold: vi.fn(),
    onOpenPlatformCompare: vi.fn(),
  };

  it('主面板含曲线标价，悬停或点击「2.0 功能」展开其他二级功能', async () => {
    render(<ChartToolbar {...fullUnifiedProps} />);
    expect(screen.queryByTestId('chart-settings-badge')).toBeNull();

    fireEvent.click(screen.getByTestId('chart-settings-btn'));
    const panel = await screen.findByTestId('chart-unified-settings');
    expect(panel.style.width).toBe('276px');

    // 1.0 主面板仅包含 折后价 / RRP / 折线样式 / 促销权益 / 大促档期 / 销量 / 缺周沿用 / 2.0 功能
    for (const t of ['折后价', 'RRP', '折线样式', '曲线标价', '促销权益', '大促档期', '销量', '缺周沿用', '2.0 功能']) {
      expect(within(panel).getByText(t)).toBeTruthy();
    }
    // 缺周沿用默认勾选
    expect((within(panel).getByRole('checkbox', { name: /缺周沿用/ }) as HTMLInputElement).checked).toBe(true);
    // 不再出现「销量带」「销毛率」「每格高度」，且未展开前 2.0 项不占主面板
    for (const t of ['销量带', '销毛率', '每格高度', '悬停比率', 'Y 刻度线', '价格档位', '涨跌提醒', '时点摘要', 'Y 轴范围', '多平台对比 →']) {
      expect(within(panel).queryByText(t)).toBeNull();
    }

    // 悬停「2.0 功能」展开左侧二级浮层卡片，不重复曲线标价
    const v2Trigger = within(panel).getByTestId('chart-settings-v2-trigger');
    fireEvent.mouseEnter(v2Trigger);
    const v2 = await screen.findByTestId('chart-settings-v2-submenu');
    expect(v2.style.position).toBe('absolute');
    expect(within(v2).queryByText('曲线标价')).toBeNull();
    for (const t of ['悬停比率', 'Y 刻度线', '价格档位', '涨跌提醒', '时点摘要', 'Y 轴范围', '多平台对比 →']) {
      expect(within(v2).getByText(t)).toBeTruthy();
    }

    // 点击「2.0 功能」钉住后再点一次收起
    fireEvent.click(v2Trigger);
    expect(screen.getByTestId('chart-settings-v2-submenu')).toBeTruthy();
    fireEvent.click(v2Trigger);
    expect(screen.queryByTestId('chart-settings-v2-submenu')).toBeNull();
  });

  it('2.0 非默认项同时计入主「设置」角标与「2.0 功能」行尾角标', async () => {
    render(<ChartToolbar {...fullUnifiedProps} labelMode="detail" pointPanelOpen carryGapOn={false} />);
    // carryGapOn=false (1.0) + labelMode=detail (1.0) + pointPanelOpen (2.0) = 总计 3
    expect(screen.getByTestId('chart-settings-badge').textContent).toBe('3');
    fireEvent.click(screen.getByTestId('chart-settings-btn'));
    expect((await screen.findByTestId('chart-settings-v2-badge')).textContent).toBe('1');
  });

  it('窄屏（< 640px）自动降级为行内下方展开，避免左侧裁切', async () => {
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('639.98'),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia;
    try {
      render(<ChartToolbar {...fullUnifiedProps} />);
      fireEvent.click(screen.getByTestId('chart-settings-btn'));
      fireEvent.click(await screen.findByTestId('chart-settings-v2-trigger'));
      const v2 = await screen.findByTestId('chart-settings-v2-submenu');
      expect(v2.style.position).not.toBe('absolute');
      expect(within(v2).getByText('Y 轴范围')).toBeTruthy();
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });
});
