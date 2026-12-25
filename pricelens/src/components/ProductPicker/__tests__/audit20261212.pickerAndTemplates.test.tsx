// ============================================================
// 2026-12-12 深度回归测试（Engineer B）：
// · [P-P0-1] 模板平台口径可用性校验（防 0 数据幽灵组）+ 纯竞品卡 planAppend 去重追加
// · [P-P2-4] parseStoredList 按 (scopeKey, label) 自动去重同层级重名模板
// · [P-P0-2] 选品浮窗切换产业 Tab 不提前提交未应用草稿、不将 M2 模板编辑态写入看板
// · [P-P1-2] 工作区新增/保存同主品无自定义名产品组自动赋 #2 区分名防重载塌缩
// · [C-P2-2] slotUi 有效产品组 <= 1 时自动复位 mergeView=false
// · [P-P1-5] & [P-P2-1] exitWorkspaceToList 清草稿 + <140ms 极速重开复位 list 态
// · [P-P2-2] 无规格型号在按档位与按产品级联统一展示「标准版」
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App as AntdApp } from 'antd';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { dimChannel, dimProduct } from '../../../data';
import { pricedSkuSetForScope } from '../../../dataModel/aggregate';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersActions, FiltersState, MainProduct, PlatformSelection, ProductSelection } from '../../../state/filtersTypes';
import { LPL } from '../../../state/lplKeys';
import { selKey } from '../../../state/mainSelection';
import ProductPickerFlyout, { PICKER_TOUR_STATE_EVENT, type PickerTourStateDetail } from '../ProductPickerModal';
import { SlotUiProvider, useSlotUi } from '../slotUi';
import { comboCountryAvailability, parseStoredList, planAppend, saveScopedCombo, type StoredCombo } from '../combos';
import TierBoardView from '../TierBoardView';
import ProductCascade, { cascadeFrameOf } from '../ProductCascade';
import { emptyDraft } from '../recommend';
import { buildProductTree, type BrandNode } from '../../ProductCascader/tree';
import type { GroupPriceEntry } from '../../../dataModel/tierPrice';

const installStorage = (): void => {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    const w = window as unknown as Record<string, Storage | undefined>;
    if (w[name] && typeof w[name]!.setItem === 'function') continue;
    const mem = new Map<string, string>();
    const shim: Storage = {
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => void mem.set(k, String(v)),
      removeItem: (k) => void mem.delete(k),
      clear: () => void mem.clear(),
      key: (i) => [...mem.keys()][i] ?? null,
      get length() {
        return mem.size;
      },
    };
    Object.defineProperty(window, name, { configurable: true, writable: true, value: shim });
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: shim });
  }
};

beforeEach(() => {
  installStorage();
  window.history.replaceState(null, '', '/?p=dashboard&c=RU&i=phone');
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('[P-P0-1] & [P-P2-4] 模板平台可用性、纯竞品卡追加与同层级去重', () => {
  it('comboCountryAvailability 传入 platform 时剔除该平台 0 事实产品并对漂移规格自动自愈', () => {
    // 寻找某国家×平台下：型号在 dimProduct 登记了该国，但在特定平台下无价格事实（或某规格无事实而同型号另一规格有事实）
    let zeroOnPlat: { cc: string; ind: (typeof dimProduct)[number]['industry']; plat: PlatformSelection; sel: ProductSelection } | null = null;
    for (const ch of dimChannel) {
      const cc = ch.country_code;
      const plat: PlatformSelection = { platforms: [ch.platform], shopIds: [] };
      const priced = pricedSkuSetForScope(cc, plat);
      if (!priced || priced.size === 0) continue;
      const absentRow = dimProduct.find(
        (p) =>
          p.countries.includes(cc)
          && !dimProduct.some((sib) => sib.model_id === p.model_id && sib.countries.includes(cc) && priced.has(sib.sku_id)),
      );
      if (absentRow) {
        zeroOnPlat = {
          cc,
          ind: absentRow.industry,
          plat,
          sel: { modelId: absentRow.model_id, romram: absentRow.romram, skuIds: [absentRow.sku_id] },
        };
        break;
      }
    }
    expect(zeroOnPlat).toBeTruthy();
    const combo: StoredCombo = {
      label: '平台空事实测试',
      industry: zeroOnPlat!.ind,
      cards: [{ id: 'c-zero', main: zeroOnPlat!.sel, compares: [] }],
    };
    // 不传 platform（兼容裸单测）：仅校验维表国家归属
    const bare = comboCountryAvailability(combo, zeroOnPlat!.cc, zeroOnPlat!.ind);
    expect(bare.available).toBe(1);
    // 传入当前平台口径：0 事实型号不可用，防止生成幽灵空图组
    const scoped = comboCountryAvailability(combo, zeroOnPlat!.cc, zeroOnPlat!.ind, zeroOnPlat!.plat);
    expect(scoped.available).toBe(0);
    expect(scoped.remappedCards).toEqual([]);
  });

  it('planAppend 保留纯竞品无主品组（!card.main && compares.length > 0）并按对比签名去重', () => {
    const cmps = dimProduct
      .filter((p) => !p.is_own && p.industry === 'phone' && p.countries.includes('RU'))
      .slice(0, 2)
      .map((p) => ({ modelId: p.model_id, romram: p.romram, skuIds: [p.sku_id] }));
    expect(cmps).toHaveLength(2);

    const compOnlyCard: MainProduct = { id: 'empty-main-1', main: null, compares: cmps };
    const plan1 = planAppend([], [compOnlyCard]);
    expect(plan1.fresh).toHaveLength(1);
    expect(plan1.fresh[0].main).toBeNull();
    expect(plan1.fresh[0].id).not.toBe('empty-main-1');
    expect(plan1.fresh[0].compares.map(selKey)).toEqual(cmps.map(selKey));

    // 再次套用相同纯竞品卡：精确签名命中，不重复生成空主品卡
    const plan2 = planAppend(plan1.fresh, [compOnlyCard]);
    expect(plan2.fresh).toHaveLength(0);
    expect(plan2.merges).toHaveLength(0);
  });

  it('parseStoredList 按 (scopeKey, label) 去重同层级重复模板，保留跨层级同名模板', () => {
    const row = dimProduct.find((p) => p.industry === 'phone' && p.countries.includes('RU'))!;
    const card: MainProduct = { id: 'c1', main: { modelId: row.model_id, romram: row.romram, skuIds: [row.sku_id] }, compares: [] };
    const raw = JSON.stringify([
      { id: '1', label: '旗舰组', industry: 'phone', scope: 'country', countryCode: 'RU', cards: [card] },
      { id: '2', label: '旗舰组', industry: 'phone', scope: 'country', countryCode: 'RU', cards: [card] },
      { id: '3', label: '旗舰组', industry: 'phone', scope: 'public', cards: [card] },
      { id: '4', label: '旗舰组', industry: 'phone', scope: 'country', countryCode: 'SA', cards: [card] },
    ]);
    const parsed = parseStoredList(raw);
    expect(parsed.map((c) => c.id)).toEqual(['1', '3', '4']);
  });
});

describe('[P-P0-2] 跨产业 Tab 切换草稿隔离与 M2 模板编辑保护', () => {
  it('切产业不泄漏未应用草稿（Esc 丢弃全部）；点应用同时落盘其他产业暂存草稿；M2 编辑中切产业不污染看板', async () => {
    let latest: FiltersState | null = null;
    let actions: FiltersActions | null = null;
    function Probe(): null {
      const ctx = useFilters();
      latest = ctx.state;
      actions = ctx.actions;
      return null;
    }
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <AntdApp>
          <FiltersProvider>
            <SlotUiProvider>
              <Probe />
              <ProductPickerFlyout open={open} onOpenChange={setOpen}>
                <button type="button" onClick={() => setOpen((v) => !v)}>
                  产业与产品
                </button>
              </ProductPickerFlyout>
            </SlotUiProvider>
          </FiltersProvider>
        </AntdApp>
      );
    }

    const row = dimProduct.find((p) => p.industry === 'phone' && p.countries.includes('RU') && p.is_own)!;
    saveScopedCombo({
      industry: 'phone',
      countryCode: 'RU',
      scope: 'country',
      label: '单组测试模板',
      cards: [{ id: 'tpl-only-1', main: { modelId: row.model_id, romram: row.romram, skuIds: [row.sku_id] }, compares: [] }],
    });

    render(<Harness />);
    await screen.findByTestId('group-card-list');
    const origPhoneLen = latest!.mains.length;
    expect(origPhoneLen).toBeGreaterThanOrEqual(2);

    // 1) 在手机删掉 1 组（仅暂存），切到平板：手机原快照不被未应用改动污染，按 Esc 关闭后再切回手机仍保持原组数
    fireEvent.click(screen.getAllByTestId('group-delete')[0]);
    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(origPhoneLen - 1));
    expect(latest!.mains).toHaveLength(origPhoneLen);

    const clickInd = (label: string) => {
      const seg = within(screen.getByTestId('view-switch-row')).getByRole('radiogroup', { name: '产业' });
      fireEvent.click(within(seg).getByText(label));
    };
    clickInd('平板');
    await waitFor(() => expect(latest!.industry).toBe('tablet'));

    // Esc 放弃关闭 → 切回手机应完全恢复未删之前的 origPhoneLen 组
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('product-picker-dropdown')).toBeNull());
    act(() => actions!.set({ industry: 'phone' }));
    expect(latest!.mains).toHaveLength(origPhoneLen);

    // 2) 重开浮窗：进入 M2 模板编辑（列表变为 1 组模板卡），此时直接切到平板，绝不能把模板的 1 组卡当成手机选品提交
    fireEvent.click(screen.getByRole('button', { name: '产业与产品' }));
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getByTestId('picker-template-toggle'));
    fireEvent.click(screen.getByLabelText('编辑模板 单组测试模板'));
    await screen.findByTestId('template-edit-banner');
    expect(screen.getAllByTestId('group-card')).toHaveLength(1);

    clickInd('平板');
    await waitFor(() => expect(latest!.industry).toBe('tablet'));
    expect(screen.queryByTestId('template-edit-banner')).toBeNull();
    clickInd('手机');
    await waitFor(() => expect(latest!.industry).toBe('phone'));
    expect(screen.getAllByTestId('group-card')).toHaveLength(origPhoneLen);

    // 3) 在手机删 1 组 → 切到平板 → 在平板点「应用」：手机的暂存草稿一并持久化生效
    fireEvent.click(screen.getAllByTestId('group-delete')[0]);
    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(origPhoneLen - 1));
    clickInd('平板');
    await waitFor(() => expect(latest!.industry).toBe('tablet'));
    fireEvent.click(screen.getByTestId('picker-list-apply'));
    await waitFor(() => expect(screen.queryByTestId('product-picker-dropdown')).toBeNull());

    act(() => actions!.set({ industry: 'phone' }));
    expect(latest!.mains).toHaveLength(origPhoneLen - 1);
  });
});

describe('[P-P1-2], [C-P2-2], [P-P1-5], [P-P2-1] & [P-P2-2] 选品器细节与边界一致性', () => {
  it('新建与已有产品组同主品的无自定义名组时自动追加 #2 区分标题，且工作区返回清草稿、极速重开回列表态', async () => {
    vi.useFakeTimers();
    const tourEvents: PickerTourStateDetail[] = [];
    const onTourState = (e: Event) => tourEvents.push((e as CustomEvent<PickerTourStateDetail>).detail);
    window.addEventListener(PICKER_TOUR_STATE_EVENT, onTourState);

    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <AntdApp>
          <FiltersProvider>
            <SlotUiProvider>
              <ProductPickerFlyout open={open} onOpenChange={setOpen}>
                <button type="button" data-testid="trigger-btn" onClick={() => setOpen((v) => !v)}>
                  产业与产品
                </button>
              </ProductPickerFlyout>
            </SlotUiProvider>
          </FiltersProvider>
        </AntdApp>
      );
    }

    try {
      render(<Harness />);
      expect(screen.getByTestId('group-card-list')).toBeTruthy();

      // 进入新建工作区（切到按档位勾选首列第 1 款产品），点返回产品组：draft 清零且广播 draftCount: 0
      fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
      fireEvent.click(screen.getByRole('radio', { name: '按档位' }));
      const board = screen.getByTestId('tier-board');
      const firstRow = within(board).getAllByTestId('tier-row')[0];
      fireEvent.click(within(firstRow).getByRole('checkbox'));
      expect(tourEvents[tourEvents.length - 1]?.draftCount).toBeGreaterThan(0);

      fireEvent.click(screen.getByTestId('picker-back'));
      expect(screen.getByTestId('group-card-list')).toBeTruthy();
      expect(tourEvents[tourEvents.length - 1]?.view).toBe('list');
      expect(tourEvents[tourEvents.length - 1]?.draftCount).toBe(0);

      // 再次进工作区，并在 <140ms 退场动画期间极速关→开：重开必须回到 list 态而非残留 ws 态
      fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
      expect(screen.getByTestId('product-cascade')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '关闭产业与产品' }));
      act(() => {
        vi.advanceTimersByTime(30); // < 140ms PANEL_EXIT_MS
      });
      fireEvent.click(screen.getByTestId('trigger-btn'));
      expect(screen.getByTestId('group-card-list')).toBeTruthy();
      expect(screen.queryByTestId('product-cascade')).toBeNull();
      expect(screen.queryByTestId('tier-board')).toBeNull();
    } finally {
      window.removeEventListener(PICKER_TOUR_STATE_EVENT, onTourState);
    }
  });

  it('新建同主品第 2 组自动赋予「#2」组名，避免重载与 URL 解码被合并塌缩', async () => {
    let latest: FiltersState | null = null;
    let actions: FiltersActions | null = null;
    function Probe(): null {
      const ctx = useFilters();
      latest = ctx.state;
      actions = ctx.actions;
      return null;
    }
    render(
      <AntdApp>
        <FiltersProvider>
          <SlotUiProvider>
            <Probe />
            <ProductPickerFlyout open onOpenChange={() => undefined}>
              <button type="button">产业与产品</button>
            </ProductPickerFlyout>
          </SlotUiProvider>
        </FiltersProvider>
      </AntdApp>,
    );
    await screen.findByTestId('group-card-list');
    // 先将看板收敛为单组，随后在工作区勾选同一款主品再建第 2 组
    const firstCard = latest!.mains[0];
    act(() => actions!.setMains([{ ...firstCard, label: undefined }]));
    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(1));

    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    const cascade = await screen.findByTestId('product-cascade');

    // 直接通过搜索定位该型号并勾选
    const targetRow = dimProduct.find((p) => p.model_id === firstCard.main!.modelId && p.countries.includes('RU'))!;
    const searchInput = screen.getByLabelText('搜索型号');
    fireEvent.change(searchInput, { target: { value: targetRow.model_name } });
    const checkboxes = await within(cascade).findAllByRole('checkbox');
    fireEvent.click(checkboxes[checkboxes.length - 1]);
    fireEvent.click(screen.getByTestId('picker-apply'));
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getByTestId('picker-list-apply'));

    await waitFor(() => expect(latest!.mains).toHaveLength(2));
    expect(latest!.mains[1].label).toMatch(/#2$/);
  });

  it('SlotUiProvider：当有效产品组数量降至 <= 1 时自动复位 mergeView=false', () => {
    let slotMerge = false;
    let setSlotMerge: ((v: boolean) => void) | null = null;
    let actions: FiltersActions | null = null;
    let state: FiltersState | null = null;
    function Probe(): null {
      const f = useFilters();
      const s = useSlotUi();
      actions = f.actions;
      state = f.state;
      slotMerge = s.mergeView;
      setSlotMerge = s.setMergeView;
      return null;
    }
    render(
      <FiltersProvider>
        <SlotUiProvider>
          <Probe />
        </SlotUiProvider>
      </FiltersProvider>,
    );
    expect(state!.mains.length).toBeGreaterThanOrEqual(2);
    act(() => setSlotMerge!(true));
    expect(slotMerge).toBe(true);

    // 删到只剩 1 组有效卡 → mergeView 自动退回 false
    act(() => actions!.setMains([state!.mains[0]]));
    expect(slotMerge).toBe(false);
  });

  it('无规格型号（romram="—" / 空规格）在按档位规格弹层与按产品级联统一显示「标准版」', () => {
    const emptySpecRow = dimProduct.find((p) => p.romram === '—' && p.countries.length > 0);
    if (!emptySpecRow) return;
    const cc = emptySpecRow.countries[0];
    const ind = emptySpecRow.industry;
    const sel: ProductSelection = { modelId: emptySpecRow.model_id, romram: '—', skuIds: [emptySpecRow.sku_id] };
    const selPro: ProductSelection = { modelId: emptySpecRow.model_id, romram: 'Pro', skuIds: [emptySpecRow.sku_id] };
    const fullBuilt = buildProductTree(ind, cc);
    const brandNode = fullBuilt.find((b) => b.key === emptySpecRow.brand);
    if (!brandNode) return;
    const tree: BrandNode[] = [brandNode];
    const byGroup = new Map<string, GroupPriceEntry>([
      [
        selKey(sel),
        {
          sel,
          tier: null,
          price: { usd: 199, local: 199, period: '202648', points: 5, dropped: [] },
        },
      ],
      [
        selKey(selPro),
        {
          sel: selPro,
          tier: null,
          price: { usd: 249, local: 249, period: '202648', points: 5, dropped: [] },
        },
      ],
    ]);

    const { unmount } = render(
      <TierBoardView
        byGroup={byGroup}
        fullTree={tree}
        draft={emptyDraft()}
        countryCode={cc}
        industry={ind}
        currency="usd"
        colBrands={[emptySpecRow.brand]}
        compPage={0}
        query=""
        sort="price"
        height={260}
        onToggleComp={() => {}}
        onSwapConfig={() => {}}
        onAssignBrand={() => {}}
        onClearSearch={() => {}}
      />,
    );
    const cfgBtns = screen.getAllByLabelText(/选择或更换规格/);
    expect(cfgBtns[0].getAttribute('aria-label')).toContain('标准版');
    expect(cfgBtns[0].getAttribute('aria-label')).not.toContain('默认配置');
    unmount();

    // 按产品级联：当某型号含空配置串（''）时第 4 列配置叶子展示「标准版」而非「无配置」
    const firstModel = brandNode.series[0].models[0];
    const baseRom = firstModel.romrams[0];
    const cascadeTree: BrandNode[] = [
      {
        ...brandNode,
        series: [
          {
            ...brandNode.series[0],
            models: [
              {
                ...firstModel,
                romrams: [
                  { ...baseRom, key: `${firstModel.modelId}|`, romram: '', shortRomram: '' },
                  { ...baseRom, key: `${firstModel.modelId}|Pro`, romram: 'Pro', shortRomram: 'Pro' },
                ],
              },
            ],
          },
        ],
      },
    ];
    render(
      <ProductCascade
        fullTree={cascadeTree}
        draft={emptyDraft()}
        countryCode={cc}
        industry={ind}
        currency="usd"
        query=""
        sort="price"
        tier=""
        height={260}
        onToggle={() => {}}
        onToggleMany={() => {}}
        onClearSearch={() => {}}
        frame={cascadeFrameOf(cascadeTree, 'usd')}
      />,
    );
    expect(screen.getByText('标准版')).toBeTruthy();
    expect(document.body.textContent).not.toContain('无配置');
  });

  it('[F-P2-2] M2 模板编辑态下点外部收起浮窗：恢复原选品且同步将 pickerMode 从 free 复位为 group', async () => {
    let latest: FiltersState | null = null;
    let actions: FiltersActions | null = null;
    function Probe(): null {
      const ctx = useFilters();
      latest = ctx.state;
      actions = ctx.actions;
      return null;
    }
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <AntdApp>
          <FiltersProvider>
            <SlotUiProvider>
              <Probe />
              <div data-testid="outside-blank">空白区</div>
              <ProductPickerFlyout open={open} onOpenChange={setOpen}>
                <button type="button" data-testid="open-picker-btn" onClick={() => setOpen((v) => !v)}>
                  产业与产品
                </button>
              </ProductPickerFlyout>
            </SlotUiProvider>
          </FiltersProvider>
        </AntdApp>
      );
    }

    const row = dimProduct.find((p) => p.industry === 'phone' && p.countries.includes('RU') && p.is_own)!;
    saveScopedCombo({
      industry: 'phone',
      countryCode: 'RU',
      scope: 'country',
      label: '外点复位测试模板',
      cards: [{ id: 'tpl-free-reset', main: { modelId: row.model_id, romram: row.romram, skuIds: [row.sku_id] }, compares: [] }],
    });

    render(<Harness />);
    const origMainsCount = latest!.mains.length;
    act(() => actions!.set({ pickerMode: 'free' }));
    expect(latest!.pickerMode).toBe('free');

    fireEvent.click(screen.getByTestId('open-picker-btn'));
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getByTestId('picker-template-toggle'));
    fireEvent.click(screen.getByLabelText('编辑模板 外点复位测试模板'));
    await screen.findByTestId('template-edit-banner');

    // 点击外部空白区域触发 commitAndClose：不得泄漏未保存模板卡片，且必须把 pickerMode 复位回 'group'
    fireEvent.mouseDown(screen.getByTestId('outside-blank'));
    await waitFor(() => {
      expect(latest!.pickerMode).toBe('group');
      expect(latest!.mains).toHaveLength(origMainsCount);
    });
  });

  it('无系列品牌（如 IoT 不指定系列）在按产品级联中自动折叠系列列，混合系列时显示「未分系列」', () => {
    const cc = 'DE';
    const ind = 'iot';
    const baseTree = buildProductTree(ind, cc);
    const firstBrand = baseTree[0];
    const firstModel = firstBrand.series[0].models[0];
    const noSeriesTree = [
      {
        ...firstBrand,
        series: [{ ...firstBrand.series[0], key: `${firstBrand.key}|`, title: '', models: [firstModel] }],
      },
    ];
    const noSeriesFrame = cascadeFrameOf(noSeriesTree, 'usd');
    expect(noSeriesFrame.series).toBe(0);

    const { unmount } = render(
      <ProductCascade
        fullTree={noSeriesTree}
        draft={emptyDraft()}
        countryCode={cc}
        industry={ind}
        currency="usd"
        query=""
        sort="price"
        tier=""
        height={260}
        onToggle={() => {}}
        onToggleMany={() => {}}
        onClearSearch={() => {}}
        frame={noSeriesFrame}
      />,
    );
    expect(document.body.textContent).not.toContain('系列 1');
    expect(document.body.textContent).toContain('品牌 1');
    expect(document.body.textContent).toContain('型号 1');
    unmount();

    const mixedTree = [
      {
        ...firstBrand,
        series: [
          { ...firstBrand.series[0], key: `${firstBrand.key}|Mesh`, title: 'Mesh', models: [firstModel] },
          { ...firstBrand.series[0], key: `${firstBrand.key}|`, title: '', models: [firstModel] },
        ],
      },
    ];
    const mixedFrame = cascadeFrameOf(mixedTree, 'usd');
    expect(mixedFrame.series).toBeGreaterThan(0);
    render(
      <ProductCascade
        fullTree={mixedTree}
        draft={emptyDraft()}
        countryCode={cc}
        industry={ind}
        currency="usd"
        query=""
        sort="price"
        tier=""
        height={260}
        onToggle={() => {}}
        onToggleMany={() => {}}
        onClearSearch={() => {}}
        frame={mixedFrame}
      />,
    );
    expect(screen.getByText('未分系列')).toBeTruthy();
  });
});
