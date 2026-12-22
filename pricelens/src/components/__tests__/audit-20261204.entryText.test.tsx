// ============================================================
// 2026-12-04 审计修复 D-15 · 「产业与产品」入口多组时，没有主品的组在可见文字里被静默丢弃。
// 修复前：mainNames = mains.filter((m) => m.main).map(...)——多组时入口只拼有主品的组；若所有组都是
// 「空对」（main == null），入口文字为空，只剩产业名与下拉箭头。单组分支对空对有专门文案，多组分支没有。
// 期望：入口如实反映每个组（空对显示「未选主分析产品」）。
// 空对卡在会话里可达：显示切到「品牌」后把一组的行用行首 × 全部移除（审计 D-32），这里直接写入状态。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { FiltersProvider, useFilters } from '../../state/FiltersContext';
import type { FiltersActions, FiltersState } from '../../state/filtersTypes';
import { EMPTY_MAIN_LABEL } from '../../state/mainSelection';
import { buildProductTree, modelNameOf, ownBrand } from '../ProductCascader/tree';
import FilterBar from '../FilterBar';
import { SlotUiProvider } from '../ProductPicker/slotUi';

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard&i=phone');
  sessionStorage.clear();
});
afterEach(cleanup);

let latest: FiltersState | null = null;
let actions: FiltersActions | null = null;
function Probe(): null {
  const ctx = useFilters();
  latest = ctx.state;
  actions = ctx.actions;
  return null;
}
const mountBar = () =>
  render(
    <FiltersProvider>
      <SlotUiProvider>
        <Probe />
        <FilterBar />
      </SlotUiProvider>
    </FiltersProvider>,
  );
const emptyCard = { id: 'e1', main: null, compares: [], auto: false };
const entryText = (): string => within(screen.getByTestId('product-picker-entry')).getByTestId('entry-multi').textContent ?? '';

describe('D-15 · 入口多组时的可见文字', () => {
  it('两组都是空对：每组都写「未选主分析产品」，入口文字不再是空的', async () => {
    mountBar();
    actions!.setMains([emptyCard, { ...emptyCard, id: 'e2' }]);
    await screen.findByTestId('entry-multi');
    // 修复前：空字符串（两组都被滤掉）
    expect(entryText()).toBe(`${EMPTY_MAIN_LABEL}、${EMPTY_MAIN_LABEL}`);
    expect(screen.getByTestId('product-picker-entry').getAttribute('title')).toContain(`第 1 组：${EMPTY_MAIN_LABEL}`);
  });

  it('一组有主品、一组空对：两个组都列出，空对写「未选主分析产品」', async () => {
    mountBar();
    const tree = buildProductTree(latest!.industry, latest!.countryCode);
    const model = (tree.find((b) => b.key === ownBrand()) ?? tree[0]).series[0].models[0];
    const withMain = { id: 'g1', main: { modelId: model.modelId, romram: model.romrams[0].romram, skuIds: [] as string[] }, compares: [], auto: false };
    actions!.setMains([withMain, { ...emptyCard, id: 'e2' }]);
    await screen.findByTestId('entry-multi');
    expect(entryText()).toBe(`${modelNameOf(model.modelId)}、${EMPTY_MAIN_LABEL}`);
  });
});
