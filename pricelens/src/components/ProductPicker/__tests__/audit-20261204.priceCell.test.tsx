// ============================================================
// 2026-12-04 审计修复 D-23 · 价格格放不下实际价格文本（真实选品浮窗 + 真实数据）。
// 修复前六处价格格都是定宽（看板行 40 / 按产品四列 40 / 列表行 56 / 多选预览 52 / 推荐浮框 48 /
// 按档位配置切换浮层 72），其中看板行、多选预览、推荐浮框、配置切换浮层四处还不禁止折行：
// 本币价（「SAR 3,799」约 53px、「IDR 45,249,000」约 82px）折成两行或溢出行框，四列里被列的 overflowX 裁掉；
// 任何币种下「暂无价格」（4 个汉字 ≈ 44px）在看板行里都折成两行。
// 期望（GroupCardList 文件头 / DESIGN.md）：价格单行、完整、贴右缘——价格格 = 最小宽 + 不折行，
// 放不下时让名称收缩（名称有省略号与悬停全称）；四列的列宽按当前币种的真实价格串留足。
// jsdom 量不了文字宽度：这里断言内联样式契约（不定宽 / 有 min-width / nowrap）与列宽预算，像素结果需真机目测。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersActions, FiltersState } from '../../../state/filtersTypes';
import { buildProductTree, type BrandNode, type ModelNode, type RomramNode } from '../../ProductCascader/tree';
import { formatPrice } from '../../../theme/tokens';
import ProductPickerFlyout from '../ProductPickerModal';
import { PRICE_MIN_W, cascadeFrameOf, priceCellW } from '../ProductCascade';
import { G } from '../pickerGeometry';
import { SlotUiProvider } from '../slotUi';

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard');
  sessionStorage.clear();
  // 持久化的筛选状态（LPL3.filters）也要清：同文件「按档位看板行」那条会切到本币，不清的话后面的用例
  // 从本币起步。测试环境不一定有 localStorage（CI 的 Node 22 有、本机 Node 26 没有）：有就清，没有等同已清。
  try {
    (window as { localStorage?: Storage }).localStorage?.clear();
  } catch {
    /* 存储不可用：等同已清空 */
  }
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

/** 价格格的样式契约：不定宽、有最小宽、不收缩、不折行；对齐方式调用方给（配置切换浮层里的价格居左） */
const expectPriceCell = (cell: HTMLElement, minW: number, align: 'right' | null = 'right'): void => {
  expect(cell.style.width, '价格格不能定宽').toBe('');
  expect(cell.style.minWidth, '价格格最小宽').toBe(`${minW}px`);
  expect(cell.style.flexShrink, '价格格不收缩').toBe('0');
  expect(cell.style.whiteSpace, '价格不折行').toBe('nowrap');
  if (align) expect(cell.style.textAlign, '价格对齐').toBe(align);
};

const openList = async (): Promise<void> => {
  await screen.findByTestId('group-card-list');
};
/** 点第一张组卡空白 → 编辑态 · 按档位 */
const openTierBoard = async (): Promise<HTMLElement> => {
  await openList();
  fireEvent.click(screen.getAllByTestId('group-card')[0]);
  return screen.findByTestId('tier-board');
};

describe('D-23 · 价格格：最小宽 + 不折行（真实选品浮窗）', () => {
  it('列表行：价格格最小宽 56、不定宽、不折行', async () => {
    mountFlyout();
    await openList();
    const cells = screen.getAllByTestId('product-group-price');
    expect(cells.length).toBeGreaterThan(2); // 前置：列表里有主品与竞品行
    for (const cell of cells) expectPriceCell(cell, 56);
  });

  it('按档位看板行：价格格最小宽 40、不定宽、不折行（「暂无价格」与本币价都单行）', async () => {
    mountFlyout();
    const board = await openTierBoard();
    const cells = within(board).getAllByTestId('tier-row-price');
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) expectPriceCell(cell, 40);
    // 本币模式下同一批格子仍是同一套契约（金额变了，格子规则不变）
    actions!.set({ currency: 'local' });
    await waitFor(() => {
      // 本币价既不是「$」开头也不是「暂无价格」；国家不同前缀 / 后缀不同，不写死币种
      if (!cells.some((cell) => { const t = cell.textContent ?? ''; return t !== '暂无价格' && !t.startsWith('$'); })) throw new Error('本币价格还没渲染出来');
    });
    for (const cell of within(board).getAllByTestId('tier-row-price')) expectPriceCell(cell, 40);
  });

  it('按档位配置切换浮层：选项紧凑排列，价格格不设过宽下限、不折行', async () => {
    mountFlyout();
    const board = await openTierBoard();
    const mainCol = within(board).getAllByTestId('tier-col')[0];
    // 勾选一个多配置的型号 → 已选行出现配置 chip（默认型号不一定多配置）
    let chip: HTMLElement | null = null;
    for (const row of within(mainCol).getAllByTestId('tier-row')) {
      const box = within(row).getByRole('checkbox') as HTMLInputElement;
      if (!box.checked) fireEvent.click(box);
      chip = within(row).queryByTestId('tier-board-config-chip');
      if (chip) break;
    }
    expect(chip, '前置：主列里有多配置的型号').not.toBeNull();
    fireEvent.click(chip!);
    const options = await screen.findAllByTestId('tier-board-config-option');
    expect(options.length).toBeGreaterThan(1);
    for (const option of options) {
      const cell = within(option).getByTestId('tier-board-config-price');
      expect(cell.style.width).toBe('');
      expect(cell.style.minWidth).toBe('');
      expect(cell.style.whiteSpace).toBe('nowrap');
    }
  });

  it('对标竞品浮窗：价格格最小宽 48、不定宽、不折行；已移除价差列', async () => {
    mountFlyout();
    const board = await openTierBoard();
    const mainCol = within(board).getAllByTestId('tier-col')[0];
    let recBtn: HTMLElement | null = null;
    for (const row of within(mainCol).getAllByTestId('tier-row')) {
      if (row.getAttribute('aria-selected') === 'true') continue;
      if (!within(row).queryByTestId('tier-row-bring-bench')) continue;
      fireEvent.click(within(row).getByRole('checkbox'));
      recBtn = screen.queryByTestId('picker-rec-toggle');
      if (recBtn) break;
    }
    expect(recBtn).not.toBeNull();
    fireEvent.mouseEnter(recBtn!);
    const pop = await screen.findByTestId('recommend-popover');
    const rows = within(pop).getAllByTestId('recommend-row');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expectPriceCell(within(row).getByTestId('recommend-price'), 48);
      expect(within(row).queryByTestId('recommend-delta')).toBeNull();
    }
  });

  it('多选预览小框：主品行价格格最小宽 52、不定宽、不折行', async () => {
    mountFlyout();
    await openList();
    fireEvent.click(screen.getByTestId('picker-add-group-multi'));
    const board = await screen.findByTestId('tier-board');
    const mainCol = within(board).getAllByTestId('tier-col')[0];
    fireEvent.click(within(mainCol).getAllByRole('checkbox', { name: /^主品 / })[0]);
    const box = await within(board).findByTestId('multi-trail-box');
    const mainRow = within(box).getByTestId('multi-trail-main');
    expectPriceCell(within(mainRow).getByTestId('multi-trail-price-cell'), 52);
  });

  it('按产品四列：价格格最小宽 40、不定宽、不折行；配置列宽与面板宽按当前币种的真实价格串留足', async () => {
    mountFlyout();
    // 前置：从美元起步。同文件前面的用例切过本币，这里显式切回，不依赖「存储里没留下状态」
    actions!.set({ currency: 'usd' });
    await openList();
    const triggers = screen.getAllByTestId('product-group-select-trigger');
    expect(triggers.length).toBeGreaterThan(1); // 前置：第一张卡有竞品行
    fireEvent.click(triggers[1]); // 点产品行默认进入按档位，再切按产品验证四列
    await screen.findByTestId('tier-board');
    fireEvent.click(within(screen.getByRole('radiogroup', { name: '筛选方式' })).getByText('按产品'));
    const cascade = await screen.findByTestId('product-cascade');
    const cells = within(cascade).getAllByTestId('cascade-price');
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) expectPriceCell(cell, 40);

    const tree = buildProductTree(latest!.industry, latest!.countryCode);
    const panel = screen.getByTestId('product-picker-dropdown');
    /** 面板宽 = min(panelW, 100vw − 48)；jsdom 把 calc(100vw - 48px) 改写成别的等价串，只取第一个数 */
    const panelPx = (): number => Number(/^min\((\d+)px/.exec(panel.style.width)?.[1]);
    const grid = (): string[] => (cascade.querySelector('[role="tree"]') as HTMLElement).style.gridTemplateColumns.split(' ');
    const configColW = (): string => grid()[grid().length - 1];
    expect(grid().length).toBe(4); // 前置：四列都在
    const usd = cascadeFrameOf(tree, 'usd');
    expect(configColW()).toBe(`${usd.romram}px`);
    expect(panelPx()).toBe(Math.max(G.panelW, usd.total + 32));

    actions!.set({ currency: 'local' });
    const local = cascadeFrameOf(tree, 'local');
    await waitFor(() => {
      if (configColW() !== `${local.romram}px`) throw new Error('切到本币后配置列宽没有按本币价格放宽');
    });
    expect(local.romram).toBeGreaterThan(usd.romram); // 前置：本币价更长，列宽确实该变
    expect(panelPx()).toBe(Math.max(G.panelW, local.total + 32));
  });
});

describe('D-23 · 四列列宽预算（cascadeFrameOf）', () => {
  const color = (skuId: string, usd: number | null, local: number | null) => ({ skuId, color: '黑', latestLocal: local, latestUsd: usd });
  const romram = (modelId: string, name: string, usd: number | null, local: number | null): RomramNode => {
    const c = color(`${modelId}__black`, usd, local);
    return { key: `${modelId}|${name}`, modelId, romram: name, shortRomram: name, label: `${modelId} ${name}`, colors: [c], selectableColors: [c] };
  };
  const model = (modelId: string, romrams: RomramNode[]): ModelNode => ({ key: modelId, modelId, label: `Model ${modelId}`, romrams, brand: '甲', launchDate: '2026-01-01', eol: false });
  /** 两个型号：美元价同宽；本币价一个是千万级（如 IDR / VND 量级）、一个四位数 */
  const tree = (): BrandNode[] => [{
    key: '甲', title: '甲', modelCount: 2,
    series: [{
      key: '甲|S', title: 'S', eol: false, latestLaunch: '2026-01-01',
      models: [model('m-a', [romram('m-a', '12+256 GB', 1299, 45249000)]), model('m-b', [romram('m-b', '12+512 GB', 1299, 3799)])],
    }],
  }];

  it('价格格最小宽是下限；更长的价格串给出更宽的格子', () => {
    expect(PRICE_MIN_W).toBe(40);
    expect(priceCellW('—')).toBe(PRICE_MIN_W);
    expect(priceCellW('$1,299')).toBeGreaterThanOrEqual(PRICE_MIN_W);
    expect(priceCellW(formatPrice(45249000, 'local'))).toBeGreaterThan(priceCellW('$1,299') + 20);
  });

  it('型号列与配置列按当前币种里最长的价格串留宽；品牌 / 系色列不受价格影响', () => {
    const usd = cascadeFrameOf(tree(), 'usd');
    const local = cascadeFrameOf(tree(), 'local');
    const grow = priceCellW(formatPrice(45249000, 'local')) - priceCellW('$1,299');
    expect(grow).toBeGreaterThan(20); // 前置：本币价确实更长
    expect(local.model - usd.model).toBe(grow);
    expect(local.romram - usd.romram).toBe(grow);
    expect(local.brand).toBe(usd.brand);
    expect(local.series).toBe(usd.series);
    expect(local.total).toBe(local.brand + local.series + local.model + local.romram);
  });

  it('没有任何有价产品时价格位按最小宽留；结果确定（两次调用相同）', () => {
    const noPrice = (): BrandNode[] => [{ ...tree()[0], series: [{ ...tree()[0].series[0], models: [model('m-c', [romram('m-c', '—', null, null)])] }] }];
    const a = cascadeFrameOf(noPrice(), 'local');
    const b = cascadeFrameOf(noPrice(), 'usd');
    expect(a).toEqual(b);
    expect(a).toEqual(cascadeFrameOf(noPrice(), 'usd'));
    expect(a.romram).toBe(150); // 配置列下限（无配置文本时）
  });
});
