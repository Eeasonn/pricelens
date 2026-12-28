// @vitest-environment jsdom
// ============================================================
// 按档位看板 v3（TierBoardView）测试：几何常量（内容区高 228–312 取整行）、三列组装
// （档位分段跨列对齐 / 显示配置随草稿 / 搜索只滤未选行）、组件交互（主品单选、竞品多选、
// 配置 chip 只在已选行出现、搜索无结果给清除入口）。真实数据 RU × 平板。
// ============================================================
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { FiltersProvider } from '../../../state/FiltersContext';
import { currentPricesByGroup } from '../../../dataModel/tierPrice';
import { buildProductTree, type BrandNode } from '../../ProductCascader/tree';
import { selKey } from '../../../state/mainSelection';
import ProductCascade, { cascadeFrameOf } from '../ProductCascade';
import TierBoardView, { COMP_PAGE_SIZE, bandsOf, boardModelsOf, buildTierBoard, groupConfigRows } from '../TierBoardView';
import { tierColumnBrands } from '../tierBoard';
import { G, contentHeightOf, workspaceHeight, WS_FIXED_H } from '../pickerGeometry';
import { emptyDraft } from '../recommend';
import type { Draft } from '../recommend';

afterEach(cleanup);

const ctx = () => {
  const byGroup = currentPricesByGroup('tablet', 'RU');
  const fullTree = buildProductTree('tablet', 'RU');
  const models = boardModelsOf(byGroup, 'RU', 'tablet');
  const brandOrder = fullTree.map((b: BrandNode) => b.key);
  const brands = brandOrder.filter((b) => models.some((m) => m.brand === b)).slice(0, 3);
  return { byGroup, fullTree, models, brands };
};

describe('pickerGeometry', () => {
  it('内容区高 = 32 + 28 × clamp(7, ⌊(vh − 顶 − 144 − 24 − 32) / 28⌋, 15)：1440×900 下 452，矮视口不小于 228，恒为整行', () => {
    expect(G.panelW).toBe(980);
    expect(G.recCardW).toBe(420);
    expect(contentHeightOf(128, 900)).toBe(452);
    expect(contentHeightOf(128, 1080)).toBe(452);
    const low = contentHeightOf(128, 600);
    expect(low).toBeGreaterThanOrEqual(G.contentMinH);
    expect(low).toBeLessThanOrEqual(G.contentH);
    expect((low - G.brandHeadH) % G.rowH).toBe(0);
    expect(WS_FIXED_H).toBe(144); // 216 − 24（来源说明行删）− 48（编辑态不显示顶栏）
    expect(workspaceHeight(452)).toBe(596);
  });

  it('tierColumnBrands：主列非华为时华为自动置于后续第 1 列（index=1）', () => {
    const order = ['HUAWEI', 'APPLE', 'SAMSUNG', 'XIAOMI'];
    expect(tierColumnBrands(order, 'HUAWEI', 'HUAWEI')).toEqual(['HUAWEI', 'APPLE', 'SAMSUNG', 'XIAOMI']);
    expect(tierColumnBrands(order, 'SAMSUNG', 'HUAWEI')).toEqual(['SAMSUNG', 'HUAWEI', 'APPLE', 'XIAOMI']);
    expect(tierColumnBrands(order, 'APPLE', 'HUAWEI')).toEqual(['APPLE', 'HUAWEI', 'SAMSUNG', 'XIAOMI']);
  });
});

describe('buildTierBoard / bandsOf', () => {
  it('三列共用同一档位序列（高 → 低），短列用空行补齐；显示配置 = 已选配置，否则最低价配置', () => {
    const { byGroup, models, brands } = ctx();
    const cols = buildTierBoard(models, brands, emptyDraft(), 'tablet', 'price', null);
    expect(cols.length).toBe(3);
    const bands = bandsOf(cols, 'tablet');
    for (const col of cols) {
      expect(col.sections.map((s) => s.band ?? '')).toEqual(bands.filter((b) => col.sections.some((s) => (s.band ?? '') === b)));
      for (const row of col.sections.flatMap((s) => s.rows)) {
        expect(row.shown.selKey).toBe(row.model.entryKey);
        expect(row.selected).toBe(false);
      }
    }
    // 已选配置优先于最低价配置
    const model = models.find((m) => m.configs.length > 1 && m.configs.every((c) => c.usd != null))!;
    const chosen = model.configs.find((c) => c.selKey !== model.entryKey)!;
    const draft: Draft = { main: { ...chosen.sel }, comps: [], src: {} };
    const withPick = buildTierBoard(models, brands, draft, 'tablet', 'price', null);
    const row = withPick.flatMap((c) => c.sections.flatMap((s) => s.rows)).find((r) => r.model.modelId === model.modelId)!;
    expect(row.shown.selKey).toBe(chosen.selKey);
    expect(row.isMain).toBe(true);
    expect(row.selected).toBe(true);
    // 档位归属与排序由默认最低规格（startBand / startUsd）固定决定：切换高规格只就地改价，不改变行所在档位与排序位置
    const priced = models.filter((m) => m.configs.filter((c) => c.usd != null).length > 1);
    if (priced.length > 0) {
      const m = priced[0];
      const baseCols = buildTierBoard(models, brands, emptyDraft(), 'tablet', 'price', null);
      const baseBand = baseCols.flatMap((c) => c.sections).find((s) => s.rows.some((r) => r.model.modelId === m.modelId))!;
      const baseIdx = baseBand.rows.findIndex((r) => r.model.modelId === m.modelId);

      const hi = [...m.configs].filter((c) => c.usd != null).sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0))[0];
      const hiDraft: Draft = { main: { ...hi.sel }, comps: [], src: {} };
      const hiCols = buildTierBoard(models, brands, hiDraft, 'tablet', 'price', null);
      const hiBand = hiCols.flatMap((c) => c.sections).find((s) => s.rows.some((r) => r.model.modelId === m.modelId))!;
      const hiIdx = hiBand.rows.findIndex((r) => r.model.modelId === m.modelId);
      expect(hiBand.band).toBe(baseBand.band);
      expect(hiIdx).toBe(baseIdx);
      expect(hiBand.rows[hiIdx].shown.selKey).toBe(hi.selKey);
      for (const col of baseCols) {
        for (const sec of col.sections) {
          for (let k = 1; k < sec.rows.length; k++) {
            const prev = sec.rows[k - 1].model.startUsd;
            const cur = sec.rows[k].model.startUsd;
            if (prev != null && cur != null) expect(prev).toBeGreaterThanOrEqual(cur);
          }
        }
      }
    }
    void byGroup;
  });

  it('搜索过滤只作用于未选行；已选行始终保留', () => {
    const { models, brands } = ctx();
    const target = models.find((m) => brands.includes(m.brand) && m.configs.length > 0)!;
    const draft: Draft = { main: null, comps: [{ ...target.configs[0].sel }], src: {} };
    const allowed = new Map<string, Set<string>>();
    const cols = buildTierBoard(models, brands, draft, 'tablet', 'price', allowed);
    const row = cols.flatMap((c) => c.sections.flatMap((s) => s.rows)).find((r) => r.model.modelId === target.modelId)!;
    expect(row).toBeTruthy();
    expect(cols.flatMap((c) => c.sections.flatMap((s) => s.rows)).length).toBe(1);
  });

  it('竞品品牌每页 2 个', () => {
    expect(COMP_PAGE_SIZE).toBe(2);
  });
});

describe('TierBoardView 组件', () => {
  const renderBoard = (draft: Draft, extra: Partial<Parameters<typeof TierBoardView>[0]> = {}) => {
    const { byGroup, fullTree, brands } = ctx();
    const handlers = {
      onToggleComp: vi.fn(),
      onToggleMany: vi.fn(),
      onBringBenchmarks: vi.fn(),
      onRemoveBenchmarks: vi.fn(),
      onSwapConfig: vi.fn(),
      onAssignBrand: vi.fn(),
      onClearSearch: vi.fn(),
    };
    render(
      <FiltersProvider>
        <TierBoardView
          byGroup={byGroup}
          fullTree={fullTree}
          draft={draft}
          countryCode="RU"
          industry="tablet"
          currency="usd"
          colBrands={brands}
          compPage={0}
          query=""
          sort="price"
          height={G.contentH}
          onToggleComp={handlers.onToggleComp}
          onToggleMany={handlers.onToggleMany}
          onBringBenchmarks={handlers.onBringBenchmarks}
          onRemoveBenchmarks={handlers.onRemoveBenchmarks}
          onSwapConfig={handlers.onSwapConfig}
          onAssignBrand={handlers.onAssignBrand}
          onClearSearch={handlers.onClearSearch}
          {...extra}
        />
      </FiltersProvider>,
    );
    return handlers;
  };

  it('全列平权多选（均为 checkbox、无 radio）；第 1 列与竞品列栏头都带按品牌全选；档位分界线跨列对齐且带按档位全选；未选行不显示配置 chip，价格在右', () => {
    renderBoard(emptyDraft());
    const board = screen.getByTestId('tier-board');
    const cols = within(board).getAllByTestId('tier-col');
    expect(cols.length).toBeGreaterThanOrEqual(3);
    expect(within(cols[0]).queryByRole('radio')).toBeNull();
    expect(within(cols[0]).getAllByRole('checkbox').length).toBeGreaterThan(0);
    const track = within(board).getByTestId('tier-comp-track');
    expect(track.contains(cols[0])).toBe(false);
    expect(cols.slice(1).every((col) => track.contains(col))).toBe(true);
    expect(within(cols[1]).queryByRole('radio')).toBeNull();
    expect(within(cols[1]).getAllByRole('checkbox').length).toBeGreaterThan(0);
    // 每列栏头均提供按品牌全选；仅第 1 列支持切换列品牌
    const heads = within(board).getAllByTestId('tier-col-head');
    expect(heads.length).toBe(cols.length);
    for (const h of heads) expect(within(h).getByTestId('tier-col-select-all')).toBeTruthy();
    expect(within(heads[0]).getByRole('button', { name: /点击切换/ })).toBeTruthy();
    for (const compHead of heads.slice(1)) {
      expect(within(compHead).queryByRole('button', { name: /点击切换/ })).toBeNull();
      expect(within(compHead).getByTestId('tier-comp-brand')).toBeTruthy();
    }
    // 最左独立档位轴列提供「全部」与跨品牌整档全选按钮；各品牌列有模型的档位提供「品牌×档位」格内全选
    const axisCol = within(board).getByTestId('tier-axis-col');
    expect(within(board).getByTestId('tier-select-all')).toBeTruthy();
    expect(within(axisCol).getAllByTestId('tier-band-select-all').length).toBeGreaterThan(0);
    expect(within(cols[0]).getAllByTestId('tier-cell-select-all').length).toBeGreaterThan(0);
    // 每列都按同一档位序列排；同一档位在所有列高度相同
    const bandSeqs = cols.map((col) => within(col).getAllByTestId('tier-section').map((sec) => sec.getAttribute('data-band')));
    expect(bandSeqs.every((seq) => seq.join('|') === bandSeqs[0].join('|'))).toBe(true);
    const heightsByBand = new Map<string, Set<string>>();
    for (const col of cols) {
      for (const section of within(col).getAllByTestId('tier-section')) {
        expect(section.firstElementChild?.getAttribute('data-testid')).toBe('tier-band');
        const band = section.getAttribute('data-band')!;
        const set = heightsByBand.get(band) ?? new Set<string>();
        set.add(section.style.height);
        heightsByBand.set(band, set);
        const rowsHere = within(section).queryAllByTestId('tier-row').length;
        if (rowsHere === 0) expect(within(section).queryByTestId('tier-board-config-chip')).toBeNull();
      }
    }
    expect([...heightsByBand.values()].every((set) => set.size === 1)).toBe(true);
    expect(heads[0].textContent).not.toMatch(/单选|多选/);
    expect(heads[1].textContent ?? '').not.toMatch(/竞品 · 多选/);
    expect(within(board).queryByTestId('tier-board-config-chip')).toBeNull();
    const price = within(cols[1]).getAllByTestId('tier-row-price')[0];
    expect(price.style.textAlign).toBe('right');
    expect(price.style.fontSize).toBe('11px');
    expect(price.style.minWidth).toBe('40px');
    expect(price.style.width).toBe('');
    expect(price.style.whiteSpace).toBe('nowrap');
  });

  it('点第 1 列与后 2 列均触发 onToggleComp；点品牌全选 / 档位全选触发 onToggleMany；已选行出现配置 chip', () => {
    const { models, brands } = ctx();
    const mainModel = models.find((m) => m.brand === brands[0])!;
    const draft: Draft = { main: { ...mainModel.configs[0].sel }, comps: [], src: {} };
    const h = renderBoard(draft);
    const board = screen.getByTestId('tier-board');
    const cols = within(board).getAllByTestId('tier-col');
    const other = within(cols[0]).getAllByTestId('tier-row').find((r) => r.getAttribute('aria-selected') !== 'true')!;
    fireEvent.click(other);
    expect(h.onToggleComp).toHaveBeenCalledTimes(1);
    const comp = within(cols[1]).getAllByTestId('tier-row')[0];
    fireEvent.click(comp);
    expect(h.onToggleComp).toHaveBeenCalledTimes(2);
    // 点第 2 列品牌全选 → 触发 onToggleMany
    const compBrandSelectAll = within(within(board).getAllByTestId('tier-col-head')[1]).getByTestId('tier-col-select-all');
    fireEvent.click(compBrandSelectAll);
    expect(h.onToggleMany).toHaveBeenCalledTimes(1);
    // 点最左轴列首档位全选（整档跨品牌）→ 触发 onToggleMany
    const axisCol = within(board).getByTestId('tier-axis-col');
    fireEvent.click(within(axisCol).getAllByTestId('tier-band-select-all')[0]);
    expect(h.onToggleMany).toHaveBeenCalledTimes(2);
    // 点单品牌×单档位格内全选 → 触发 onToggleMany
    fireEvent.click(within(cols[0]).getAllByTestId('tier-cell-select-all')[0]);
    expect(h.onToggleMany).toHaveBeenCalledTimes(3);
    // 点左上角「全部」总控 → 触发 onToggleMany
    fireEvent.click(within(board).getByTestId('tier-select-all'));
    expect(h.onToggleMany).toHaveBeenCalledTimes(4);
    // 已选行：多配置型号才有 tier-board-config-chip
    const selectedRow = within(cols[0]).getAllByTestId('tier-row').find((r) => r.getAttribute('aria-selected') === 'true')!;
    if (mainModel.configs.length > 1) expect(within(selectedRow).getByTestId('tier-board-config-chip')).toBeTruthy();
    else expect(within(selectedRow).queryByTestId('tier-board-config-chip')).toBeNull();
    expect(selectedRow.getAttribute('aria-label')!.startsWith(mainModel.name)).toBe(true);
    void selKey;
  });

  it('单行多规格常驻紧凑圆形箭头触发器；未选行点击展开可一步挑指定规格，下拉顶部只选最低价且无「仅主力」', () => {
    const { models, brands } = ctx();
    const multiComp = models.find((m) => m.brand === brands[1] && m.configs.length > 1 && m.configs.every((c) => c.usd != null))!;
    const secondSpec = multiComp.configs[1];
    const h = renderBoard(emptyDraft());
    const compCol = within(screen.getByTestId('tier-board')).getAllByTestId('tier-col')[1];
    const targetRow = within(compCol).getAllByTestId('tier-row').find((r) => (r.getAttribute('aria-label') ?? '').startsWith(multiComp.name))!;
    // 2026-12-14 恢复紧凑圆形下拉箭头（≤1 选为空文本，≥2 选显示数量）
    const trigger = within(targetRow).getByTestId('tier-board-config-trigger');
    expect(trigger.textContent?.trim()).toBe('');
    expect(trigger.style.borderRadius).toBe('999px');
    expect(trigger.querySelector('.anticon-down')).not.toBeNull();
    expect(trigger.getAttribute('aria-label')).toContain('选择或更换规格');
    expect(within(targetRow).queryByTestId('tier-price-match-badge')).toBeNull();

    // 直接展开未选行下拉：顶部首行含「只选最低价」复选框、无「仅主力」；点击任意非禁规格可直接按该规格勾选
    fireEvent.click(trigger);
    fireEvent.click(screen.getByTestId('tier-board-config-lowest'));
    expect(h.onToggleComp).toHaveBeenCalledTimes(1);
    expect(h.onToggleComp).toHaveBeenCalledWith([...multiComp.configs].sort((a, b) => a.usd! - b.usd!)[0].sel);
    h.onToggleComp.mockClear();
    expect(screen.queryByText('仅主力')).toBeNull();
    const options = screen.getAllByTestId('tier-board-config-option');
    expect(options.length).toBeGreaterThan(1);
    expect(screen.queryByTestId('tier-board-config-matrix-badge')).toBeNull();
    const otherOpt = options.find((o) => !o.textContent?.includes(secondSpec.sel.romram) && !(o as HTMLButtonElement).disabled)!;
    fireEvent.click(otherOpt);
    expect(h.onToggleComp).toHaveBeenCalledWith(expect.objectContaining({ modelId: multiComp.modelId, romram: expect.not.stringMatching(new RegExp(`^${secondSpec.sel.romram.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)) }));
  });

  it('勾选未选中的多规格型号时自动展开规格列表方便确认，取消勾选不展开', () => {
    const { models, brands } = ctx();
    const multiComp = models.find((m) => m.brand === brands[1] && m.configs.length > 1 && m.configs.every((c) => c.usd != null))!;
    renderBoard(emptyDraft());
    const compCol = within(screen.getByTestId('tier-board')).getAllByTestId('tier-col')[1];
    const targetRow = within(compCol).getAllByTestId('tier-row').find((r) => (r.getAttribute('aria-label') ?? '').startsWith(multiComp.name))!;
    expect(screen.queryAllByTestId('tier-board-config-option')).toHaveLength(0);
    fireEvent.click(targetRow);
    expect(screen.getAllByTestId('tier-board-config-option').length).toBeGreaterThan(1);
  });

  it('搜索无结果：提示 + 清除搜索；点清除 → onClearSearch', () => {
    const h = renderBoard(emptyDraft(), { query: 'zzzz-不存在' });
    expect(screen.getByText('没有匹配的型号')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(h.onClearSearch).toHaveBeenCalledTimes(1);
  });
});

describe('多配置勾选', () => {
  it('按产品勾选型号、系列、品牌时只选最低价，手点某个配置仍选择该配置', () => {
    const brand = ctx().fullTree[0];
    const series = brand.series[0];
    const model = series.models[0];
    const cfg = model.romrams[0];
    const romrams = [510, 398, 398, null].map((price, i) => ({
      ...cfg, key: 'k' + i, romram: '8+' + (128 * (2 ** i)) + 'GB',
      colors: cfg.colors.map((c) => ({ ...c, latestUsd: price, latestLocal: price })),
    }));
    const fullTree = [{ ...brand, series: [{ ...series, title: '本系列', models: [{ ...model, label: '测试型号', romrams }] }] }];
    const onToggleMany = vi.fn();
    const onToggle = vi.fn();
    render(<ProductCascade fullTree={fullTree} frame={cascadeFrameOf(fullTree, 'usd')} onClearSearch={vi.fn()} draft={emptyDraft()} countryCode="RU" industry="tablet"
      currency="usd" query="" sort="name" tier="" height={260} onToggleMany={onToggleMany} onToggle={onToggle} />);
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes).toHaveLength(7);
    for (const checkbox of boxes.slice(0, 3)) {
      fireEvent.click(checkbox);
      expect(onToggleMany).toHaveBeenLastCalledWith([expect.objectContaining({ romram: '8+256GB' })], true);
    }
    expect(onToggleMany).toHaveBeenCalledTimes(3);
    fireEvent.click(boxes[3]);
    expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({ romram: '8+128GB' }));
  });

  it('按档位批量勾选按可见型号分组，排除缺价并保留手选，价格跟随币种', () => {
    const source = ctx().models.find((m) => m.configs.length > 1)!;
    const configs = source.configs.slice(0, 2).map((c, i) => ({ ...c, usd: i ? 40 : 70, local: i ? 101 : 100 }));
    const model = { ...source, configs };
    const rows = configs.map((config) => ({ model, config, isMain: false, selected: false }));
    expect(groupConfigRows(rows, 'usd').map((r) => r.shown)).toEqual([configs[1]]);
    expect(groupConfigRows(rows, 'local').map((r) => r.shown)).toEqual([configs[0]]);
    expect(groupConfigRows(rows.slice(0, 1), 'usd')[0].shown).toEqual(configs[0]);
    expect(groupConfigRows([{ ...rows[1], config: { ...configs[1], usd: null } }], 'usd')).toEqual([]);
    expect(groupConfigRows([{ ...rows[0], selected: true }, rows[1]], 'usd')[0].selectedConfigs).toEqual([configs[0]]);
  });
});
