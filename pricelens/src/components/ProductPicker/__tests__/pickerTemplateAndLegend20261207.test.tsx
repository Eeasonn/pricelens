// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App as AntdApp } from 'antd';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useRef, useState } from 'react';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersActions, FiltersState, MainProduct, ProductSelection } from '../../../state/filtersTypes';
import { dimProduct } from '../../../data';
import { selKey } from '../../../state/mainSelection';
import { LPL } from '../../../state/lplKeys';
import ProductPickerFlyout from '../ProductPickerModal';
import { SlotUiProvider } from '../slotUi';
import { G } from '../pickerGeometry';
import { type StoredCombo } from '../combos';
import {
  DEFAULT_TEMPLATE_TRACK_W,
  TEMPLATE_CHIP_GAP,
  TEMPLATE_DROPDOWN_WIDTH,
  TEMPLATE_ROW_SAFETY_PX,
  estimateTemplateChipWidth,
  singleRowVisibleCount,
} from '../TemplateRow';
import PickerListScrollBar from '../PickerListScrollBar';

let latest: FiltersState | null = null;
let actions: FiltersActions | null = null;
function Probe(): null {
  const ctx = useFilters();
  latest = ctx.state;
  actions = ctx.actions;
  return null;
}

const mountFlyout = () =>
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

const installStorage = (): void => {
  const w = window as unknown as { localStorage?: Storage };
  if (w.localStorage && typeof w.localStorage.setItem === 'function' && (() => { try { w.localStorage.setItem('__probe', '1'); w.localStorage.removeItem('__probe'); return true; } catch { return false; } })()) return;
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
  Object.defineProperty(w, 'localStorage', { configurable: true, value: shim });
};

const storedCombos = (): StoredCombo[] => JSON.parse(window.localStorage.getItem(LPL.uiMainCombos) ?? '[]') as StoredCombo[];

beforeEach(() => {
  installStorage();
  window.history.replaceState(null, '', '/?p=dashboard');
  sessionStorage.clear();
  try {
    window.localStorage.clear();
  } catch { /* ignore */ }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('2026-12-07 选品器与模板升级回归', () => {
  it('按档位主列切到非华为品牌（如 Apple / Samsung）时，华为自动置于后续第 1 列；竞品列无切换按钮', async () => {
    expect(G.panelW).toBe(980);
    expect(G.contentH).toBe(452);
    mountFlyout();
    await screen.findByTestId('group-card-list');
    fireEvent.click(within(screen.getAllByTestId('group-card')[0]).getByTestId('group-edit'));
    fireEvent.click(screen.getByRole('radio', { name: '按档位' }));
    const board = await screen.findByTestId('tier-board');

    // 仅主列可切品牌；竞品列只展示品牌文本
    expect(within(board).getAllByTestId('tier-main-brand')).toHaveLength(1);
    expect(within(board).getAllByTestId('tier-comp-brand').length).toBeGreaterThanOrEqual(2);

    // 切换主列品牌到非华为（Apple / Samsung）
    fireEvent.click(within(board).getByTestId('tier-main-brand'));
    const listBox = await screen.findByTestId('tier-main-brand-list');
    const nonOwnOption = within(listBox).getAllByRole('option').find((el) => {
      const txt = el.textContent ?? '';
      return txt.includes('Apple') || txt.includes('Samsung');
    })!;
    fireEvent.click(nonOwnOption);

    await waitFor(() => {
      const heads = within(board).getAllByTestId('tier-col-head');
      expect(within(heads[0]).getByTestId('tier-main-brand').textContent).not.toContain('Huawei');
      expect(within(heads[1]).getByTestId('tier-comp-brand').textContent).toContain('Huawei');
    });
  });

  it('singleRowVisibleCount：宽松单行不折叠、超过或临界一行即折叠并留出展开按钮', () => {
    // 272 <= 340 - 8 (332) → 全部放得下
    expect(singleRowVisibleCount([80, 90, 90], DEFAULT_TEMPLATE_TRACK_W)).toBe(3);
    // 150 + 6 + 150 = 306 > 300 - 8 (292) → 超过一行，至少折叠为 1 个
    expect(singleRowVisibleCount([150, 150], 300)).toBe(1);
    // 看似要超过一行（差值落入 TEMPLATE_ROW_SAFETY_PX=8 内）：140 + 6 + 150 = 296 > 300 - 8 → 提前展开
    expect(singleRowVisibleCount([140, 150], 300, TEMPLATE_CHIP_GAP, 80, TEMPLATE_ROW_SAFETY_PX)).toBe(1);
    // 超宽单标签也封顶 260px
    const longCombo: StoredCombo = { label: '超长模板名称测试一二三四五六七八九十', cards: [{ id: 'x', main: null, compares: [] }] };
    expect(estimateTemplateChipWidth(longCombo)).toBeLessThanOrEqual(260);
  });

  it('模板栏（T4+E1+M2）：支持本国/公共双层、多组大模板、行内独立换行展开与芯片编辑/删除', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');

    // 构造 2 个产品组
    const inRu = dimProduct.filter((p) => p.countries.includes(latest!.countryCode) && p.industry === latest!.industry && p.romram !== '—');
    const models = [...new Set(inRu.map((p) => p.model_id))];
    const pick = (modelId: string): ProductSelection => {
      const row = inRu.find((p) => p.model_id === modelId)!;
      return { modelId, romram: row.romram, skuIds: [row.sku_id] };
    };
    const cardA: MainProduct = { id: 'card-a', main: pick(models[0]), compares: [pick(models[1])] };
    const cardB: MainProduct = { id: 'card-b', main: pick(models[2]), compares: [] };
    actions!.setMains([cardA, cardB]);
    await waitFor(() => expect(latest!.mains).toHaveLength(2));

    // 点模板栏「全部存为模板」→ 默认本国、全选 2 组存成一个大模板
    fireEvent.click(await screen.findByTestId('template-save-current'));
    const groupList = await screen.findByTestId('save-template-group-list');
    expect(within(groupList).getAllByTestId('save-template-group-item')).toHaveLength(2);
    fireEvent.change(screen.getByPlaceholderText('模板名称'), { target: { value: '双组大模板' } });
    fireEvent.click(screen.getByRole('button', { name: /保\s*存/ }));

    expect(await screen.findByText('已存为模板「双组大模板」')).toBeTruthy();
    expect(storedCombos()[0].cards).toHaveLength(2);
    expect(storedCombos()[0].scope).toBe('country');
    fireEvent.click(screen.getByTestId('picker-template-toggle'));
    expect(within(screen.getByTestId('template-row-country')).getByTestId('template-chip-count').textContent).toBe('2组');
    // 只有 1 个模板时放得下，不渲染展开按钮；芯片提供 M2 编辑入口
    expect(screen.queryByTestId('template-row-toggle-country')).toBeNull();
    expect(screen.getByLabelText('编辑模板 双组大模板')).toBeTruthy();

    // 清空产品组 → 点击大模板先暂存，再点底栏「应用」一次性加入两组
    actions!.setMains([]);
    await waitFor(() => expect(latest!.mains).toHaveLength(0));
    fireEvent.click(screen.getByLabelText('加入模板 双组大模板'));
    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(2));
    expect(latest!.mains).toHaveLength(0);
    fireEvent.click(screen.getByTestId('picker-list-apply'));
    await waitFor(() => expect(latest!.mains).toHaveLength(2));

    // 再写入 4 个同国单组模板（总宽超过 DEFAULT_TEMPLATE_TRACK_W）→ 本国行单行折叠并出现 +N 按钮
    const baseKeySet = new Set<string>();
    const extras: StoredCombo[] = [];
    for (const p of inRu) {
      const k = `${p.model_id}|${p.romram.replace(/\s+/g, '')}`;
      if (baseKeySet.has(k)) continue;
      baseKeySet.add(k);
      extras.push({
        label: `模板-${extras.length + 1}`,
        industry: latest!.industry,
        scope: 'country',
        countryCode: latest!.countryCode,
        cards: [{ id: `t-${extras.length}`, main: { modelId: p.model_id, romram: p.romram, skuIds: [p.sku_id] }, compares: [] }],
      });
      if (extras.length === 4) break;
    }
    const allFive = [...storedCombos(), ...extras];
    const expectedCollapsed = singleRowVisibleCount(allFive.map(estimateTemplateChipWidth), DEFAULT_TEMPLATE_TRACK_W);
    expect(expectedCollapsed).toBeGreaterThanOrEqual(1);
    expect(expectedCollapsed).toBeLessThan(5);

    window.localStorage.setItem(LPL.uiMainCombos, JSON.stringify(allFive));
    cleanup();
    mountFlyout();
    await screen.findByTestId('group-card-list');

    fireEvent.click(screen.getByTestId('picker-template-toggle'));
    const countryRow = screen.getByTestId('template-row-country');
    expect(within(countryRow).getAllByTestId('template-chip')).toHaveLength(expectedCollapsed);
    const toggle = screen.getByTestId('template-row-toggle-country');
    expect(toggle.textContent).toContain(`+${5 - expectedCollapsed}`);

    // 超出一行时点击 +N 弹出固定宽度（TEMPLATE_DROPDOWN_WIDTH = 264px）下拉框，本国行保持单行不折行
    fireEvent.click(toggle);
    const dropdown = await screen.findByTestId('template-overflow-dropdown-country');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(countryRow.getAttribute('data-expanded')).toBeNull();
    expect(within(countryRow).getAllByTestId('template-chip')).toHaveLength(expectedCollapsed);
    const dropdownItems = within(dropdown).getAllByTestId('template-dropdown-item');
    expect(dropdownItems).toHaveLength(5 - expectedCollapsed);
    expect(dropdownItems[0].style.width).toBe('100%');
    expect(dropdown.style.width).toBe(`${TEMPLATE_DROPDOWN_WIDTH - 8}px`);
    const popInner = dropdown.closest('.ant-popover-inner') as HTMLElement | null;
    if (popInner) {
      expect(popInner.style.width).toBe(`${TEMPLATE_DROPDOWN_WIDTH}px`);
    }

    // 在溢出下拉框内直接删除一条模板，随后收起并重存新版
    const firstDropdownDeleteBtn = within(dropdown).getAllByTestId('template-chip-delete')[0];
    const remainingBefore = storedCombos().length;
    fireEvent.click(firstDropdownDeleteBtn);
    fireEvent.click(await screen.findByRole('button', { name: /^删\s*除$/ }));
    await waitFor(() => expect(storedCombos().length).toBe(remainingBefore - 1));

    if (screen.queryByTestId('template-row-toggle-country')?.getAttribute('aria-expanded') === 'true') {
      fireEvent.click(screen.getByTestId('template-row-toggle-country'));
    }
    fireEvent.click(screen.getByTestId('template-save-current'));
    fireEvent.change(await screen.findByPlaceholderText('模板名称'), { target: { value: '重存新版模板' } });
    fireEvent.click(screen.getByRole('button', { name: /保\s*存/ }));
    expect(await screen.findByText('已存为模板「重存新版模板」')).toBeTruthy();
    expect(storedCombos().some((c) => c.label === '重存新版模板')).toBe(true);

    // 简洁一键清空按钮：仅清空对应层级（本国）模板，不影响公共模板
    window.localStorage.setItem(
      LPL.uiMainCombos,
      JSON.stringify([
        ...storedCombos(),
        {
          id: 'pub-keep-1',
          label: '公共保留模板',
          industry: latest!.industry,
          scope: 'public',
          cards: allFive[0].cards,
        },
      ]),
    );
    window.dispatchEvent(new StorageEvent('storage', { key: LPL.uiMainCombos }));
    await waitFor(() => expect(screen.getByTestId('template-clear-public')).toBeTruthy());
    fireEvent.click(screen.getByTestId('template-clear-country'));
    fireEvent.click(await screen.findByRole('button', { name: /^清\s*空$/ }));
    await waitFor(() => {
      expect(screen.queryByTestId('template-clear-country')).toBeNull();
      expect(storedCombos().map((c) => c.label)).toEqual(['公共保留模板']);
    });
  });

  it('已移除独立「多选」入口；新建与编辑产品组统一保留「按档位 / 按产品」两档切换', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');
    expect(screen.queryByTestId('picker-add-group-multi')).toBeNull();

    // 新建产品组：保留「筛选方式」（按产品 / 按档位）与自动选中对标开关
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    await screen.findByTestId('product-cascade');
    expect(screen.getByTestId('picker-title').textContent).toBe('新建产品组');
    const toolbar = screen.getByTestId('selector-toolbar');
    const newModeSwitch = within(toolbar).getByRole('radiogroup', { name: '筛选方式' });
    expect(within(newModeSwitch).getByText('按档位')).toBeTruthy();
    expect(within(newModeSwitch).getByText('按产品')).toBeTruthy();
    expect(within(toolbar).queryByTestId('ws-auto-bench')).toBeNull();
    expect(within(screen.getByTestId('picker-footer')).getByTestId('ws-auto-bench')).toBeTruthy();

    // 返回并进入已有产品组编辑 → 同样保留「筛选方式」（按档位 / 按产品）
    fireEvent.click(screen.getByTestId('picker-back'));
    await screen.findByTestId('group-card-list');
    fireEvent.click(within(screen.getAllByTestId('group-card')[0]).getByTestId('group-edit'));
    const editToolbar = await screen.findByTestId('selector-toolbar');
    const modeSwitch = within(editToolbar).getByRole('radiogroup', { name: '筛选方式' });
    expect(within(modeSwitch).getByText('按档位')).toBeTruthy();
    expect(within(modeSwitch).getByText('按产品')).toBeTruthy();
  });

  it('PickerListScrollBar：flexShrink=0，子元素替换后重新监听并在滚动后保持进度同步', async () => {
    let clientH = 200;
    let scrollH = 200; // 初始刚好不溢出
    const tops = new WeakMap<HTMLElement, number>();
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => clientH);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('lpl-vbar') ? clientH : scrollH;
    });
    vi.spyOn(HTMLElement.prototype, 'scrollTop', 'get').mockImplementation(function (this: HTMLElement) {
      return tops.get(this) ?? 0;
    });
    vi.spyOn(HTMLElement.prototype, 'scrollTop', 'set').mockImplementation(function (this: HTMLElement, v: number) {
      tops.set(this, Math.max(0, Math.min(Math.max(0, scrollH - clientH), v)));
    });

    const obsList: { cb: ResizeObserverCallback; targets: Set<Element> }[] = [];
    class FakeRO {
      targets = new Set<Element>();
      cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
        obsList.push(this);
      }
      observe(el: Element) { this.targets.add(el); }
      unobserve(el: Element) { this.targets.delete(el); }
      disconnect() { this.targets.clear(); }
    }
    vi.stubGlobal('ResizeObserver', FakeRO);

    function BrandSwapHarness() {
      const ref = useRef<HTMLDivElement | null>(null);
      const [brand, setBrand] = useState<'HUAWEI' | 'APPLE'>('HUAWEI');
      return (
        <div>
          <button type="button" onClick={() => setBrand('APPLE')}>切换品牌</button>
          <div className="lpl-vbar-row">
            <div ref={ref} data-testid="swap-list">
              <div key={brand} data-testid={`child-${brand}`} />
            </div>
            <PickerListScrollBar listRef={ref} ariaLabel="测试纵向滑动块" />
          </div>
        </div>
      );
    }

    render(<BrandSwapHarness />);
    // 初始无溢出不显示
    expect(screen.queryByRole('scrollbar')).toBeNull();

    // 切品牌替换 firstElementChild 并出现溢出
    scrollH = 800;
    fireEvent.click(screen.getByText('切换品牌'));

    const bar = await screen.findByRole('scrollbar');
    expect(bar.style.flexShrink).toBe('0');
    const appleChild = screen.getByTestId('child-APPLE');
    await waitFor(() => {
      expect(obsList.some((inst) => inst.targets.has(appleChild) && inst.targets.has(bar))).toBe(true);
    });

    const listEl = screen.getByTestId('swap-list');
    listEl.scrollTop = 300;
    fireEvent.scroll(listEl);
    expect(bar.getAttribute('aria-valuenow')).toBe('50');
  });

  it('取消产品组内单品删除限制：仅剩 1 款产品或同型号多配置时均支持行内删除并自动清理空组（含工作区反选）', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');

    const inScope = dimProduct.filter(
      (p) => p.countries.includes(latest!.countryCode) && p.industry === latest!.industry && p.romram !== '—',
    );
    const byModel = new Map<string, typeof inScope>();
    for (const p of inScope) {
      const list = byModel.get(p.model_id) ?? [];
      if (!list.some((x) => x.romram === p.romram)) list.push(p);
      byModel.set(p.model_id, list);
    }
    const multiSpecEntry = [...byModel.entries()].find(([, list]) => list.length >= 2)!;
    const otherModelId = [...byModel.keys()].find((id) => id !== multiSpecEntry[0])!;
    const singleSel: ProductSelection = {
      modelId: otherModelId,
      romram: byModel.get(otherModelId)![0].romram,
      skuIds: [byModel.get(otherModelId)![0].sku_id],
    };
    const multiSel0: ProductSelection = {
      modelId: multiSpecEntry[0],
      romram: multiSpecEntry[1][0].romram,
      skuIds: [multiSpecEntry[1][0].sku_id],
    };
    const multiSel1: ProductSelection = {
      modelId: multiSpecEntry[0],
      romram: multiSpecEntry[1][1].romram,
      skuIds: [multiSpecEntry[1][1].sku_id],
    };

    const twoSoloCards: MainProduct[] = [
      { id: 'solo-1', main: singleSel, compares: [], auto: false },
      { id: 'solo-multi', main: multiSel0, compares: [multiSel1], auto: false },
    ];
    actions!.setMains(twoSoloCards);
    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(2));

    // 第 1 组仅含 1 款产品：行首依然提供 .lpl-row-delete，点击直接移除该唯一产品并清理空组
    const cardsBefore = screen.getAllByTestId('group-card');
    expect(cardsBefore).toHaveLength(2);
    const soloRow = within(cardsBefore[0]).getByTestId('product-group-row');
    const soloDelBtn = soloRow.querySelector<HTMLButtonElement>('.lpl-row-delete');
    expect(soloDelBtn).toBeTruthy();
    fireEvent.click(soloDelBtn!);

    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(1));

    // 第 2 组仅含 1 个型号的 2 个配置：逐个点胶囊 × 移除至 0 款时同样自动清理空组并进入空态
    const pillRemovesFirst = within(screen.getAllByTestId('group-card')[0]).getAllByTestId('product-group-config-pill-remove');
    expect(pillRemovesFirst).toHaveLength(2);
    fireEvent.click(pillRemovesFirst[0]);
    await waitFor(() => {
      const onlyRow = within(screen.getAllByTestId('group-card')[0]).getByTestId('product-group-row');
      expect(onlyRow.getAttribute('data-multi-config')).toBeNull();
    });
    const lastRowDel = within(screen.getAllByTestId('group-card')[0])
      .getByTestId('product-group-row')
      .querySelector<HTMLButtonElement>('.lpl-row-delete');
    expect(lastRowDel).toBeTruthy();
    fireEvent.click(lastRowDel!);
    expect(await screen.findByTestId('picker-empty')).toBeTruthy();

    // 工作区编辑已有单品组：取消勾选唯一已选产品后「应用产品组」保持可点，点击后移除该空组
    actions!.setMains([
      { id: 'ws-solo-1', main: singleSel, compares: [], auto: false },
      { id: 'ws-solo-2', main: multiSel0, compares: [], auto: false },
    ]);
    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(2));
    fireEvent.click(within(screen.getAllByTestId('group-card')[0]).getByTestId('group-edit'));
    fireEvent.click(screen.getByRole('radio', { name: '按档位' }));
    const board = await screen.findByTestId('tier-board');
    const checkedRow = within(board).getAllByTestId('tier-row').find((r) => r.getAttribute('aria-selected') === 'true')!;
    fireEvent.click(within(checkedRow).getByRole('checkbox'));
    expect(screen.getByTestId('picker-count').textContent).toContain('已选 0 款');
    const applyWsBtn = screen.getByTestId('picker-apply') as HTMLButtonElement;
    expect(applyWsBtn.disabled).toBe(false);
    fireEvent.click(applyWsBtn);
    await screen.findByTestId('group-card-list');
    expect(screen.getAllByTestId('group-card')).toHaveLength(1);
  });
});
