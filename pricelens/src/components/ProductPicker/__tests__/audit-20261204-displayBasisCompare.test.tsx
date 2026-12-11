// @vitest-environment jsdom
// 2026-12-04 审计修复 B-02：在多平台对比里点「显示」的任一档 = 退出多平台对比、落到所选的图。
// 此前只写 viewMode / mergeView、不碰子视图——「产品组」与当前值相同直接 return，主图区仍是
// 多平台对比；经「品牌」切出去、再切回「产品组 / 合并」还会重新落回多平台对比。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import DisplayBasisSwitch from '../DisplayBasisSwitch';

const h = vi.hoisted(() => ({
  subview: 'platforms' as 'products' | 'platforms',
  setPriceSubview: vi.fn(),
  setViewMode: vi.fn(),
  setColumns: vi.fn(),
  setMergeView: vi.fn(),
  setActiveId: vi.fn(),
}));
vi.mock('../../../state/FiltersContext', () => ({
  useFilters: () => ({
    state: { mains: [{ id: 'g1', main: { modelId: 'm-a' } }, { id: 'g2', main: { modelId: 'm-b' } }], viewMode: 'compare', columns: { groupBy: 'brand' } },
    actions: { setViewMode: h.setViewMode, setColumns: h.setColumns },
  }),
}));
vi.mock('../slotUi', () => ({
  useSlotUi: () => ({ activeId: 'g1', targetGroupId: 'g1', setActiveId: h.setActiveId, mergeView: false, setMergeView: h.setMergeView }),
}));
vi.mock('../../../state/chartContent', () => ({
  useChartContent: () => ({ priceSubview: h.subview, setPriceSubview: h.setPriceSubview }),
}));
vi.mock('../ProductCascader/tree', () => ({ brandOfModel: () => 'HUAWEI' }));

const pick = (text: string): void => {
  fireEvent.click(within(within(screen.getByTestId('display-basis-switch')).getByText(text).closest('.ant-segmented-item') as HTMLElement).getByRole('radio'));
};

beforeEach(() => {
  for (const f of [h.setPriceSubview, h.setViewMode, h.setColumns, h.setMergeView, h.setActiveId]) f.mockClear();
});
afterEach(cleanup);

describe('B-02 · 多平台对比下点「视图」档位 = 退出多平台对比', () => {
  it('点多平台对比里当前显示的「按组对比」：退出多平台对比（此前直接 return，停在原地）', () => {
    h.subview = 'platforms';
    render(<DisplayBasisSwitch />);
    // 多平台对比不属于这四档：不高亮任何档，点「按组对比」可触发
    expect(screen.queryByRole('radio', { checked: true })).toBeNull();
    pick('按组对比');
    expect(h.setPriceSubview).toHaveBeenCalledWith('products');
    expect(h.setViewMode).toHaveBeenCalledWith('compare');
  });

  it('点「按品牌」/「价格摆位」/「合并单图」：同样退出多平台对比，并照常切视图档', () => {
    h.subview = 'platforms';
    render(<DisplayBasisSwitch />);
    pick('按品牌');
    expect(h.setPriceSubview).toHaveBeenCalledWith('products');
    expect(h.setViewMode).toHaveBeenCalledWith('columns');
    expect(h.setColumns).toHaveBeenCalledWith({ groupBy: 'brand', layout: 'trend' });
    cleanup();
    render(<DisplayBasisSwitch />);
    pick('价格摆位');
    expect(h.setViewMode).toHaveBeenCalledWith('columns');
    expect(h.setColumns).toHaveBeenCalledWith({ groupBy: 'brand', layout: 'placement' });
    cleanup();
    render(<DisplayBasisSwitch />);
    pick('合并单图');
    expect(h.setPriceSubview).toHaveBeenCalledTimes(3);
    expect(h.setMergeView).toHaveBeenCalledWith(true);
  });

  it('不在多平台对比时：当前档高亮；点当前档位不动作、不写子视图', () => {
    h.subview = 'products';
    render(<DisplayBasisSwitch />);
    expect(within(screen.getByText('按组对比').closest('.ant-segmented-item') as HTMLElement).getByRole('radio')).toHaveProperty('checked', true);
    cleanup();
    h.subview = 'products';
    render(<DisplayBasisSwitch />);
    pick('按组对比');
    expect(h.setPriceSubview).not.toHaveBeenCalled();
    expect(h.setViewMode).not.toHaveBeenCalled();
  });

  it('悬停任一视图按钮弹出对应微型 SVG 示意图，点击切换立即关闭', async () => {
    vi.useFakeTimers();
    try {
      h.subview = 'products';
      render(<DisplayBasisSwitch />);
      const brandLabel = screen.getByText('按品牌');
      fireEvent.mouseEnter(brandLabel);
      act(() => {
        vi.advanceTimersByTime(200);
      });
      const preview = screen.getByTestId('view-preview-brand');
      expect(preview.querySelector('svg')).toBeTruthy();
      expect(preview.textContent).toContain('每品牌 1 列趋势');
      // 点击切换后悬停示意图立即收起（受控态归空）
      pick('按品牌');
      expect(screen.getByTestId('display-basis-switch').getAttribute('data-preview-open')).toBe('');
      expect(h.setViewMode).toHaveBeenCalledWith('columns');
    } finally {
      vi.useRealTimers();
    }
  });
});
