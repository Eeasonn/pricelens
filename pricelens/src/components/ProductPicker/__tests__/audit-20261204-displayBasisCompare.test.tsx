// @vitest-environment jsdom
// 2026-12-04 审计修复 B-02：在多平台对比里点「显示」的任一档 = 退出多平台对比、落到所选的图。
// 此前只写 viewMode / mergeView、不碰子视图——「产品组」与当前值相同直接 return，主图区仍是
// 多平台对比；经「品牌」切出去、再切回「产品组 / 合并」还会重新落回多平台对比。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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
  fireEvent.click(within(screen.getByText(text).closest('.ant-segmented-item') as HTMLElement).getByRole('radio'));
};

beforeEach(() => {
  for (const f of [h.setPriceSubview, h.setViewMode, h.setColumns, h.setMergeView, h.setActiveId]) f.mockClear();
});
afterEach(cleanup);

describe('B-02 · 多平台对比下点「显示」档位 = 退出多平台对比', () => {
  it('点多平台对比里当前显示的「产品组」：退出多平台对比（此前直接 return，停在原地）', () => {
    h.subview = 'platforms';
    render(<DisplayBasisSwitch />);
    // 多平台对比不属于这三档：不高亮任何档，点「产品组」可触发
    expect(screen.queryByRole('radio', { checked: true })).toBeNull();
    pick('产品组');
    expect(h.setPriceSubview).toHaveBeenCalledWith('products');
    expect(h.setViewMode).toHaveBeenCalledWith('compare');
  });

  it('点「品牌」/「合并」：同样退出多平台对比，并照常切显示档', () => {
    h.subview = 'platforms';
    render(<DisplayBasisSwitch />);
    pick('品牌');
    expect(h.setPriceSubview).toHaveBeenCalledWith('products');
    expect(h.setViewMode).toHaveBeenCalledWith('columns');
    cleanup();
    render(<DisplayBasisSwitch />);
    pick('合并');
    expect(h.setPriceSubview).toHaveBeenCalledTimes(2);
    expect(h.setMergeView).toHaveBeenCalledWith(true);
  });

  it('不在多平台对比时：当前档高亮；点当前档位不动作、不写子视图', () => {
    h.subview = 'products';
    render(<DisplayBasisSwitch />);
    expect(screen.getByRole('radio', { name: '产品组' })).toHaveProperty('checked', true);
    cleanup();
    h.subview = 'products';
    render(<DisplayBasisSwitch />);
    pick('产品组');
    expect(h.setPriceSubview).not.toHaveBeenCalled();
    expect(h.setViewMode).not.toHaveBeenCalled();
  });
});
