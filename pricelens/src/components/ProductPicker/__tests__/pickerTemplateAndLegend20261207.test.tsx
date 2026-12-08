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
    fireEvent.click(screen.getAllByTestId('group-card')[0]);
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

  it('模板栏：无编辑按钮，支持多组大模板保存、单行自适应折叠/展开、芯片直接删除及重存替换', async () => {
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

    // 点模板栏「存为模板」→ 默认全选 2 组存成一个大模板
    fireEvent.click(await screen.findByTestId('template-save-current'));
    const groupList = await screen.findByTestId('save-template-group-list');
    expect(within(groupList).getAllByTestId('save-template-group-item')).toHaveLength(2);
    fireEvent.change(screen.getByPlaceholderText('模板名称'), { target: { value: '双组大模板' } });
    fireEvent.click(screen.getByRole('button', { name: /保\s*存/ }));

    expect(await screen.findByText('已存为模板「双组大模板」')).toBeTruthy();
    expect(storedCombos()[0].cards).toHaveLength(2);
    expect(within(screen.getByTestId('template-row')).getByTestId('template-chip-count').textContent).toBe('2组');
    // 只有 1 个模板时放得下，不渲染展开按钮；且无任何编辑模板按钮
    expect(screen.queryByTestId('template-row-toggle')).toBeNull();
    expect(screen.queryByLabelText(/^编辑模板/)).toBeNull();

    // 清空产品组 → 点击大模板先暂存，再点底栏「应用」一次性加入两组
    actions!.setMains([]);
    await waitFor(() => expect(latest!.mains).toHaveLength(0));
    fireEvent.click(screen.getByLabelText('加入模板 双组大模板'));
    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(2));
    expect(latest!.mains).toHaveLength(0);
    fireEvent.click(screen.getByTestId('picker-list-apply'));
    await waitFor(() => expect(latest!.mains).toHaveLength(2));

    // 再写入 4 个单组模板（总宽超过 DEFAULT_TEMPLATE_TRACK_W）→ 仅展示单行可容纳个数 + 展开 +N
    const baseKeySet = new Set<string>();
    const extras: StoredCombo[] = [];
    for (const p of inRu) {
      const k = `${p.model_id}|${p.romram.replace(/\s+/g, '')}`;
      if (baseKeySet.has(k)) continue;
      baseKeySet.add(k);
      extras.push({ label: `模板-${extras.length + 1}`, industry: latest!.industry, cards: [{ id: `t-${extras.length}`, main: { modelId: p.model_id, romram: p.romram, skuIds: [p.sku_id] }, compares: [] }] });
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

    expect(screen.queryByLabelText(/^编辑模板/)).toBeNull();
    const rowEl = screen.getByTestId('template-row');
    expect(rowEl.style.height).toBe('38px');
    expect(within(rowEl).getAllByTestId('template-chip')).toHaveLength(expectedCollapsed);
    const toggle = screen.getByTestId('template-row-toggle');
    expect(toggle.textContent).toContain('展开');
    expect(toggle.textContent).toContain(`+${5 - expectedCollapsed}`);

    // 点击展开：模板行本身维持单行定高且无滚动条，全部模板通过挂在 body 的下拉浮窗展示（免受面板 overflowX:hidden 裁剪）
    fireEvent.click(toggle);
    const dropdown = await screen.findByTestId('template-dropdown');
    expect(rowEl.style.height).toBe('38px');
    expect(within(rowEl).getAllByTestId('template-chip')).toHaveLength(expectedCollapsed);
    expect(within(dropdown).getAllByTestId('template-chip')).toHaveLength(5);
    expect(toggle.textContent).toContain('收起');
    expect(dropdown.closest('[data-lpl-picker-panel]')).toBeNull();

    // 点击面板其他区域可收起下拉浮窗而不关选品面板，再次点击展开可重新打开
    fireEvent.mouseDown(screen.getByTestId('group-card-list'));
    await waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('false'));
    expect(toggle.textContent).toContain('展开');
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('true'));
    const reopenedDropdown = screen.getByTestId('template-dropdown');

    // 在展开下拉浮窗里直接用芯片删除按钮删掉一个模板，随后重新存为新模板
    const firstDeleteBtn = within(reopenedDropdown).getAllByTestId('template-chip-delete')[0];
    const remainingBefore = storedCombos().length;
    fireEvent.click(firstDeleteBtn);
    fireEvent.click(await screen.findByRole('button', { name: /^删\s*除$/ }));
    await waitFor(() => expect(storedCombos().length).toBe(remainingBefore - 1));

    // 收起浮窗后再存为新模板
    if (screen.queryByTestId('template-dropdown')) fireEvent.click(toggle);
    fireEvent.click(screen.getByTestId('template-save-current'));
    fireEvent.change(await screen.findByPlaceholderText('模板名称'), { target: { value: '重存新版模板' } });
    fireEvent.click(screen.getByRole('button', { name: /保\s*存/ }));
    expect(await screen.findByText('已存为模板「重存新版模板」')).toBeTruthy();
    expect(storedCombos().some((c) => c.label === '重存新版模板')).toBe(true);
  });

  it('多选添加模式只提供「按档位」，不提供「按产品」；单选/编辑模式仍保留「筛选方式」两档', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');

    // 进入多选模式
    fireEvent.click(screen.getByTestId('picker-add-group-multi'));
    const board = await screen.findByTestId('tier-board');
    expect(screen.getByTestId('picker-title').textContent).toBe('添加产品组 · 多选');
    const toolbar = screen.getByTestId('selector-toolbar');
    expect(within(toolbar).queryByRole('radiogroup', { name: '筛选方式' })).toBeNull();
    expect(within(toolbar).queryByText('按产品')).toBeNull();
    expect(screen.queryByRole('tree')).toBeNull();

    // 检查多选左卡片与滑动块同排结构：栏头与列表同在 tier-multi-card 内，滑动块在卡片外侧
    const multiCard = within(board).getByTestId('tier-multi-card');
    expect(multiCard.contains(within(board).getByTestId('tier-col-head'))).toBe(true);
    expect(multiCard.contains(within(board).getAllByTestId('tier-col')[0])).toBe(true);
    expect(multiCard.parentElement?.classList.contains('lpl-vbar-row')).toBe(true);

    // 返回并进入已有产品组编辑 → 仍保留「筛选方式」（按档位 / 按产品）
    fireEvent.click(screen.getByTestId('picker-back'));
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getAllByTestId('group-card')[0]);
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
});
