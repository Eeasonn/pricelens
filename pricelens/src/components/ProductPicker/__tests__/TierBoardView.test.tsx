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
import type { ProductSelection } from '../../../state/filtersTypes';
import TierBoardView, { COMP_PAGE_SIZE, bandsOf, boardModelsOf, buildTierBoard } from '../TierBoardView';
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
    expect(G.panelW).toBe(888);
    expect(G.recCardW).toBe(396);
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
    const handlers = { onPickMain: vi.fn(), onToggleComp: vi.fn(), onSwapConfig: vi.fn(), onAssignBrand: vi.fn(), onClearSearch: vi.fn() };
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
          onPickMain={handlers.onPickMain}
          onToggleComp={handlers.onToggleComp}
          onSwapConfig={handlers.onSwapConfig}
          onAssignBrand={handlers.onAssignBrand}
          onClearSearch={handlers.onClearSearch}
          {...extra}
        />
      </FiltersProvider>,
    );
    return handlers;
  };

  it('主列固定最左（单选 radio），竞品列全在横向轨上（勾选框，一屏两列）；每列都能换品牌；档位分界线跨列对齐（同档位同高、少的留空）；栏头无说明文字；未选行不显示配置 chip，价格在右', () => {
    renderBoard(emptyDraft());
    const board = screen.getByTestId('tier-board');
    const cols = within(board).getAllByTestId('tier-col');
    expect(cols.length).toBeGreaterThanOrEqual(3);
    expect(within(cols[0]).getAllByRole('radio').length).toBeGreaterThan(0);
    const track = within(board).getByTestId('tier-comp-track');
    expect(track.contains(cols[0])).toBe(false);
    expect(cols.slice(1).every((col) => track.contains(col))).toBe(true);
    expect(within(cols[1]).queryByRole('radio')).toBeNull();
    expect(within(cols[1]).getAllByRole('checkbox').length).toBeGreaterThan(0);
    // 仅主列支持品牌切换；竞品列只静态展示品牌，不提供切换下拉
    const heads = within(board).getAllByTestId('tier-col-head');
    expect(heads.length).toBe(cols.length);
    expect(within(heads[0]).getByRole('button', { name: /点击切换/ })).toBeTruthy();
    for (const compHead of heads.slice(1)) {
      expect(within(compHead).queryByRole('button', { name: /点击切换/ })).toBeNull();
      expect(within(compHead).getByTestId('tier-comp-brand')).toBeTruthy();
    }
    // 每列都按同一档位序列排（2026-12-02 Eason：档位分界线跨列对齐——1000+ / 800~1000 的位置每列都一样）；
    // 段内有型号的段落至少 1 行；某列在该档位没有型号的段落留空（高度仍按各列最大行数占位），每段第一行是档位小标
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
        if (rowsHere === 0) expect(within(section).queryByTestId('tier-board-config-chip')).toBeNull(); // 留空的段里什么都没有
      }
    }
    expect([...heightsByBand.values()].every((set) => set.size === 1)).toBe(true); // 同一档位在所有列高度相同
    // 栏头不再写「主关注品 · 单选」「竞品 · 多选」，只在竞品列有已选时写「已选 N」
    expect(heads[0].textContent).not.toMatch(/单选|多选/);
    expect(heads[1].textContent ?? '').not.toMatch(/竞品 · 多选/);
    expect(within(board).queryByTestId('tier-board-config-chip')).toBeNull();
    const price = within(cols[1]).getAllByTestId('tier-row-price')[0];
    expect(price.style.textAlign).toBe('right');
    expect(price.style.fontSize).toBe('11px');
    // 价格格 = 最小宽 40 + 不折行（2026-12-04 审计修复 D-23：不再定宽，本币价与「暂无价格」都单行完整）
    expect(price.style.minWidth).toBe('40px');
    expect(price.style.width).toBe('');
    expect(price.style.whiteSpace).toBe('nowrap');
  });

  it('点第 1 列行 → onPickMain(该行显示配置)；点后 2 列行 → onToggleComp；已选行出现配置 chip（多配置型号）', () => {
    const { models, brands } = ctx();
    const mainModel = models.find((m) => m.brand === brands[0])!;
    const draft: Draft = { main: { ...mainModel.configs[0].sel }, comps: [], src: {} };
    const h = renderBoard(draft);
    const board = screen.getByTestId('tier-board');
    const cols = within(board).getAllByTestId('tier-col');
    const other = within(cols[0]).getAllByTestId('tier-row').find((r) => r.getAttribute('aria-selected') !== 'true')!;
    fireEvent.click(other);
    expect(h.onPickMain).toHaveBeenCalledTimes(1);
    const comp = within(cols[1]).getAllByTestId('tier-row')[0];
    fireEvent.click(comp);
    expect(h.onToggleComp).toHaveBeenCalledTimes(1);
    // 已选主品行：多配置型号才有 tier-board-config-chip
    const selectedRow = within(cols[0]).getAllByTestId('tier-row').find((r) => r.getAttribute('aria-selected') === 'true')!;
    if (mainModel.configs.length > 1) expect(within(selectedRow).getByTestId('tier-board-config-chip')).toBeTruthy();
    else expect(within(selectedRow).queryByTestId('tier-board-config-chip')).toBeNull();
    expect(selectedRow.getAttribute('aria-label')!.startsWith(mainModel.name)).toBe(true);
    void selKey;
  });

  it('单行多规格常驻纯 [⌄] 触发器；未选行点击展开可一步挑指定规格，对标规格在下拉标明「对标」', () => {
    const { models, brands } = ctx();
    const multiComp = models.find((m) => m.brand === brands[1] && m.configs.length > 1 && m.configs.every((c) => c.usd != null))!;
    const secondSpec = multiComp.configs[1];
    const matrixByModelId = new Map<string, ProductSelection>([[multiComp.modelId, { ...secondSpec.sel }]]);
    const matrixSelKeys = new Set<string>([secondSpec.selKey]);
    const h = renderBoard(emptyDraft(), {
      matrixModelIds: new Set([multiComp.modelId]),
      matrixByModelId,
      matrixSelKeys,
    });
    const compCol = within(screen.getByTestId('tier-board')).getAllByTestId('tier-col')[1];
    const targetRow = within(compCol).getAllByTestId('tier-row').find((r) => (r.getAttribute('aria-label') ?? '').startsWith(multiComp.name))!;
    // 单行：纯箭头 [⌄] 按钮文本为空，说明与当前规格在 aria-label / title，旁带蓝底「对标」标识
    const trigger = within(targetRow).getByTestId('tier-board-config-trigger');
    expect(trigger.textContent?.trim()).toBe('');
    expect(trigger.getAttribute('aria-label')).toContain('选择或更换规格');
    expect(within(targetRow).getByTestId('tier-price-match-badge').textContent).toBe('对标');

    // 直接展开未选行下拉：对标规格旁带「对标」徽标；点击另一规格可直接按该规格勾选
    fireEvent.click(trigger);
    const options = screen.getAllByTestId('tier-board-config-option');
    expect(options.length).toBeGreaterThan(1);
    const benchOpt = options.find((o) => within(o).queryByTestId('tier-board-config-matrix-badge') != null)!;
    expect(benchOpt.textContent).toContain(secondSpec.sel.romram);
    const otherOpt = options.find((o) => within(o).queryByTestId('tier-board-config-matrix-badge') == null && !(o as HTMLButtonElement).disabled)!;
    fireEvent.click(otherOpt);
    expect(h.onToggleComp).toHaveBeenCalledWith(expect.objectContaining({ modelId: multiComp.modelId, romram: expect.not.stringMatching(new RegExp(`^${secondSpec.sel.romram.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)) }));
  });

  it('搜索无结果：提示 + 清除搜索；点清除 → onClearSearch', () => {
    const h = renderBoard(emptyDraft(), { query: 'zzzz-不存在' });
    expect(screen.getByText('没有匹配的型号')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(h.onClearSearch).toHaveBeenCalledTimes(1);
  });
});
