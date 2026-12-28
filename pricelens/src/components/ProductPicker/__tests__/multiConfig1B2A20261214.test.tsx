// ============================================================
// 2026-12-14 多配置选品（首屏 6A 统一右对齐胶囊 + 独立 + 按钮 + 首屏显示价格开关 + 按档位 2A 双粒度与竞品左移）回归测试：
// 1. 首屏 6A & Item 4：单/多配置共用同一右对齐柔和胶囊家族 + 独立 22×22「+」按钮（无拼接框/无「调整」字样）；
//    单 SKU 型号同样以柔和胶囊呈现且无「+」按钮；纯复选框多选 + 顶部左对齐「只选最低价」（无「仅主力」）；
//    首屏 meta bar 内提供独立「显示价格」开关（默认开启，关闭隐藏全部行价与区间价，与按配置默认关解耦）；
// 2. 按档位 Items 1/2/3：工具行「按型号 | 按配置」双粒度切换；按型号下「竞品」钮位于型号名区右侧、规格下拉左侧（零重叠）；
//    规格下拉浮层与触发器彻底去除琥珀色跨档徽标与提示；按配置下「竞品」钮位于规格胶囊左侧，隐藏价格时规格胶囊严格贴右缘无空尾；
// 3. 按对标拆组：同华为型号多配置聚入同一组，不拆出重名组。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersState, MainProduct, ProductSelection } from '../../../state/filtersTypes';
import { writeSpecSync } from '../../../state/specSync';
import { currentPricesByGroup } from '../../../dataModel/tierPrice';
import { buildProductTree, ownBrand } from '../../ProductCascader/tree';
import { groupsFromBenchmark } from '../../../state/benchmark';
import ProductPickerFlyout from '../ProductPickerModal';
import { SlotUiProvider } from '../slotUi';
import { boardModelsOf, buildTierBoardByConfig } from '../TierBoardView';
import { emptyDraft } from '../recommend';
import { splitCardByBenchmark } from '../groupSplit';

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard&c=MY&i=phone');
  sessionStorage.clear();
  try {
    localStorage.clear();
  } catch { /* ignore */ }
  writeSpecSync(false);
});

afterEach(() => {
  cleanup();
  writeSpecSync(false);
});

let latestState: FiltersState | null = null;
function Probe(): null {
  latestState = useFilters().state;
  return null;
}

const mountPicker = (): ReturnType<typeof render> => render(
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

describe('首屏 6A 多配置交互与显示价格开关：统一右对齐胶囊、22×22 + 按钮、首屏显示价格', () => {
  it('6A：单配置与多配置共用同一右对齐柔和胶囊与独立 22×22「+」按钮，纯复选框多选、顶部只选最低价与单药丸 × 删除', async () => {
    window.history.replaceState(null, '', '/?p=dashboard&c=MY&i=phone&main=own-huawei-pura-90s-pro__12%2B256GB');
    mountPicker();
    const list = await screen.findByTestId('group-card-list');
    const card = within(list).getAllByTestId('group-card')[0];
    const mainRow = card.querySelector('[data-testid="product-group-row"][data-main="true"]') as HTMLElement;
    expect(mainRow).toBeTruthy();

    // 1) 单配置多规格态：独立柔和胶囊 + 右侧 22×22 「+」按钮（不再渲染拼接框 group-config-plus-hint），整体右对齐且列表最大宽放宽至 920px、配置簇无 68% 截断上限、型号名 flexBasis 为 auto 避免 max-content 二次排版挤压折行
    expect(screen.getByTestId('product-picker-dropdown').style.maxWidth).toContain('920px');
    expect(within(mainRow).getByTestId('product-group-name').style.flexBasis).toBe('auto');
    const cluster = within(mainRow).getByTestId('product-group-config-pills');
    expect(cluster.style.justifyContent).toBe('flex-end');
    expect(cluster.style.maxWidth).toBe('');
    const homeShowPriceBefore = screen.getByTestId('picker-home-show-price') as HTMLInputElement;
    expect(homeShowPriceBefore.checked).toBe(true);
    const trigger = within(cluster).getByTestId('group-config-trigger');
    expect(within(trigger).queryByTestId('group-config-plus-hint')).toBeNull();
    expect(trigger.style.height).toBe('22px');
    const addBtn = within(cluster).getByTestId('group-config-add-pill');
    expect(addBtn.style.width).toBe('22px');
    expect(addBtn.style.height).toBe('22px');
    expect(addBtn.textContent?.trim()).toBe('');
    expect(addBtn.getAttribute('title')).toBe('增减配置');
    expect(addBtn.querySelector('.anticon-plus')).not.toBeNull();

    // 2) 点开浮层：顶部首行左对齐「只选最低价」复选框，无「仅主力」按钮
    fireEvent.click(trigger);
    const lowestBtn = await screen.findByTestId('group-config-lowest');
    expect(lowestBtn.textContent).toContain('只选最低价');
    expect(screen.queryByText('仅主力')).toBeNull();

    const opts = screen.getAllByTestId('group-config-option');
    expect(opts.length).toBeGreaterThanOrEqual(2);
    const secondOpt = opts.find((o) => o.getAttribute('aria-selected') !== 'true')!;
    fireEvent.click(secondOpt);

    // 3) 多选后原地归并为右对齐多药丸，同时自动取消勾选首屏「显示价格」以腾出「+」同排空间（且用户仍可手动再勾回）
    await waitFor(() => {
      const updatedMain = screen.getAllByTestId('group-card')[0].querySelector('[data-testid="product-group-row"][data-main="true"]') as HTMLElement;
      expect(updatedMain.getAttribute('data-multi-config')).toBe('true');
      const updatedCluster = within(updatedMain).getByTestId('product-group-config-pills');
      expect(updatedCluster.style.justifyContent).toBe('flex-end');
      expect(within(updatedCluster).getAllByTestId('product-group-config-pill').length).toBe(2);
      const multiAddBtn = within(updatedCluster).getByTestId('group-config-add-pill');
      expect(multiAddBtn.style.width).toBe('22px');
      expect(multiAddBtn.style.height).toBe('22px');
      expect(multiAddBtn.textContent?.trim()).toBe('');
      expect((screen.getByTestId('picker-home-show-price') as HTMLInputElement).checked).toBe(false);
      expect(within(list).queryByTestId('product-group-price')).toBeNull();
    });
    expect(screen.getByTestId('picker-list-config-count').textContent).toContain('个配置');
    expect(screen.getByTestId('group-config-lowest')).toBeTruthy();

    // 只选最低价不会清空型号，重复点击也不会全选。
    fireEvent.click(screen.getByTestId('group-config-lowest'));
    await waitFor(() => expect(screen.getByTestId('group-config-lowest').getAttribute('aria-pressed')).toBe('true'));
    fireEvent.click(screen.getByTestId('group-config-lowest'));
    await waitFor(() => {
      const collapsed = screen.getAllByTestId('group-card')[0].querySelector('[data-testid="product-group-row"][data-main="true"]') as HTMLElement;
      expect(collapsed.getAttribute('data-multi-config')).toBeNull();
    });
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      const collapsedTrigger = within(
        screen.getAllByTestId('group-card')[0].querySelector('[data-testid="product-group-row"][data-main="true"]') as HTMLElement,
      ).getByTestId('group-config-trigger');
      expect(collapsedTrigger.getAttribute('aria-expanded')).toBe('false');
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('.ant-popover'))) {
        if (/-leave/.test(el.className)) fireEvent.transitionEnd(el);
      }
      expect(screen.queryByTestId('group-config-lowest')).toBeNull();
    });
    expect(screen.getByTestId('group-card-list')).toBeTruthy();

    // 5) 点击独立「+」按钮也可直接打开浮层，手动加选并验证应用提交到全局 state
    fireEvent.click(within(screen.getAllByTestId('group-card')[0].querySelector('[data-testid="product-group-row"][data-main="true"]') as HTMLElement).getByTestId('group-config-add-pill'));
    const manualOptions = await screen.findAllByTestId('group-config-option');
    fireEvent.click(manualOptions.find((o) => o.getAttribute('aria-selected') !== 'true')!);
    await waitFor(() => {
      const expanded = screen.getAllByTestId('group-card')[0].querySelector('[data-testid="product-group-row"][data-main="true"]') as HTMLElement;
      expect(within(expanded).getAllByTestId('product-group-config-pill').length).toBeGreaterThanOrEqual(2);
    });
    fireEvent.click(screen.getByTestId('picker-list-apply'));
    await waitFor(() => {
      const card0 = latestState!.mains[0];
      const allSels = [card0.main, ...card0.compares].filter((s): s is ProductSelection => s != null);
      expect(allSels.filter((s) => s.modelId === card0.main!.modelId).length).toBeGreaterThanOrEqual(2);
    });
  });

  it('Item 4 & 6A：首屏「显示价格」开关位于统计栏、默认开启且与工作区按配置解耦；单 SKU 行也采用柔和胶囊无 + 按钮', async () => {
    const tree = buildProductTree('phone', 'MY');
    const singleSkuModel = tree.flatMap((b) => b.series).flatMap((s) => s.models).find((m) => m.romrams.length === 1 && m.romrams[0].romram.trim() !== '');
    window.history.replaceState(
      null,
      '',
      singleSkuModel
        ? `/?p=dashboard&c=MY&i=phone&main=${encodeURIComponent(`${singleSkuModel.modelId}__${singleSkuModel.romrams[0].romram}`)}`
        : '/?p=dashboard&c=MY&i=phone',
    );
    mountPicker();
    const list = await screen.findByTestId('group-card-list');
    const metaBar = within(list).getByTestId('picker-list-meta-bar');
    const homeShowPrice = within(metaBar).getByTestId('picker-home-show-price') as HTMLInputElement;
    const clearBtn = within(screen.getByTestId('view-switch-row')).getByTestId('picker-list-clear');
    expect(homeShowPrice.checked).toBe(true);
    // 清空在首行，开关位于下方统计栏
    expect(clearBtn.compareDocumentPosition(homeShowPrice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(list).getAllByTestId('product-group-price').length).toBeGreaterThan(0);

    // 单 SKU 型号：仍以统一柔和胶囊渲染且不带「+」按钮
    if (singleSkuModel) {
      const mainRow = list.querySelector('[data-testid="product-group-row"][data-main="true"]') as HTMLElement;
      const singlePill = within(mainRow).getByTestId('product-group-config-pill');
      expect(singlePill.style.height).toBe('22px');
      expect(singlePill.style.borderStyle).toBe('solid');
      expect(within(mainRow).queryByTestId('group-config-add-pill')).toBeNull();
    }

    // 取消勾选「显示价格」→ 隐藏全部行价，进入工作区切按配置仍独立保持默认关闭，返回首屏仍保持隐藏
    fireEvent.click(homeShowPrice);
    await waitFor(() => expect(within(list).queryByTestId('product-group-price')).toBeNull());
    expect((within(metaBar).getByTestId('picker-home-show-price') as HTMLInputElement).checked).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    fireEvent.click(screen.getByRole('radio', { name: '按档位' }));
    const granSwitch = await screen.findByTestId('tier-granularity-switch');
    fireEvent.click(within(granSwitch).getByRole('button', { name: '按配置' }));
    await waitFor(() => expect((screen.getByTestId('picker-show-price-toggle') as HTMLInputElement).checked).toBe(false));
    fireEvent.click(screen.getByTestId('picker-show-price-toggle'));
    await waitFor(() => expect((screen.getByTestId('picker-show-price-toggle') as HTMLInputElement).checked).toBe(true));

    // 返回列表：首屏开关保持之前关闭态（互不污染），再勾回即恢复价格显示
    fireEvent.click(screen.getByTestId('picker-back'));
    const listBack = await screen.findByTestId('group-card-list');
    expect((within(listBack).getByTestId('picker-home-show-price') as HTMLInputElement).checked).toBe(false);
    expect(within(listBack).queryByTestId('product-group-price')).toBeNull();
    fireEvent.click(within(listBack).getByTestId('picker-home-show-price'));
    await waitFor(() => expect(within(listBack).getAllByTestId('product-group-price').length).toBeGreaterThan(0));
  });
});

describe('按档位 2A 双粒度切换：按型号（默认）| 按配置（精准跨档落位）', () => {
  it('buildTierBoardByConfig 将跨档高配落入真实价格档位', () => {
    const byGroup = currentPricesByGroup('phone', 'MY');
    const models = boardModelsOf(byGroup, 'MY', 'phone');
    const crossModel = models.find((m) => {
      const bands = new Set(m.configs.filter((c) => c.usd != null && c.band != null).map((c) => c.band));
      return bands.size >= 2;
    })!;
    expect(crossModel).toBeTruthy();

    const cols = buildTierBoardByConfig(models, [crossModel.brand], emptyDraft(), 'phone', 'price', null);
    const placedBands = new Set<string>();
    for (const sec of cols[0].sections) {
      for (const r of sec.rows) {
        if (r.model.modelId === crossModel.modelId && sec.band) placedBands.add(sec.band);
      }
    }
    expect(placedBands.size).toBeGreaterThanOrEqual(2);
  });

  it('工作区默认「按产品 + 名称排序 + 无顶部已选胶囊」；切「按档位」展开内嵌「按型号 | 按配置」；按型号仅显示选中配置数；按配置默认隐藏价格并可勾选显示', async () => {
    mountPicker();
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));

    // (a) 进入工作区默认「按产品」+「名称」排序 + 无顶部 draft-chip + 按档位内嵌粒度未挂载
    const modeControl = screen.getByTestId('picker-mode-control');
    const modeRadios = within(modeControl).getAllByRole('radio');
    expect(modeRadios.map((r) => r.textContent?.trim())).toEqual(['按产品', '按档位']);
    expect(within(modeControl).getByRole('radio', { name: '按产品' }).getAttribute('aria-checked')).toBe('true');
    expect(within(modeControl).getByRole('radio', { name: '按档位' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('product-cascade')).toBeTruthy();
    expect(screen.queryByTestId('tier-board')).toBeNull();
    expect(screen.queryByTestId('tier-granularity-switch')).toBeNull();
    expect(screen.queryByTestId('draft-chip')).toBeNull();
    const sortGroup = screen.getByRole('radiogroup', { name: '排序方式' });
    expect(within(sortGroup).getByText('名称').closest('.ant-segmented-item')!.className).toContain('ant-segmented-item-selected');
    expect((screen.getByTestId('picker-show-price-toggle') as HTMLInputElement).checked).toBe(true);

    // (b) 切到「按档位」：按档位内嵌展开「按型号 | 按配置」（无独立「粒度」标签），排序切回「价格」，默认显示价格
    fireEvent.click(within(modeControl).getByRole('radio', { name: '按档位' }));
    const board = await screen.findByTestId('tier-board');
    expect(board.getAttribute('data-granularity')).toBe('model');
    expect(within(sortGroup).getByText('价格').closest('.ant-segmented-item')!.className).toContain('ant-segmented-item-selected');
    expect(within(screen.getByTestId('selector-toolbar')).queryByText('粒度')).toBeNull();

    // 关闭自动带出竞品以精确测多配置交互
    fireEvent.click(screen.getByTestId('ws-auto-bench'));
    const granSwitch = within(modeControl).getByTestId('tier-granularity-switch');
    expect(within(granSwitch).getByRole('button', { name: '按型号' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(granSwitch).getByRole('button', { name: '按配置' }).getAttribute('aria-pressed')).toBe('false');
    expect((screen.getByTestId('picker-show-price-toggle') as HTMLInputElement).checked).toBe(true);
    expect(within(board).getAllByTestId('tier-row-price').length).toBeGreaterThan(0);

    // 本品型号行保留竞品入口，配置下拉独立操作。
    expect(within(board).getAllByTestId('tier-row-bring-bench').length).toBeGreaterThan(0);
    const multiRow = within(board).getAllByTestId('tier-row').find((r) => within(r).queryByTestId('tier-board-config-trigger') != null)!;
    expect(multiRow).toBeTruthy();
    const compactTrigger = within(multiRow).getByTestId('tier-board-config-trigger');
    expect(compactTrigger.textContent?.trim()).toBe('');
    expect(compactTrigger.style.borderRadius).toBe('999px');
    expect(compactTrigger.querySelector('.anticon-down')).not.toBeNull();
    fireEvent.click(compactTrigger);
    const lowestOpt = await screen.findByTestId('tier-board-config-lowest');
    expect(screen.queryByText('仅主力')).toBeNull();
    // Item 2：按档位规格多选下拉框彻底移除跨档提示标签
    expect(screen.queryByTestId('tier-board-config-cross-tag')).toBeNull();
    fireEvent.click(lowestOpt);
    const options = () => screen.getAllByTestId('tier-board-config-option');
    const selected = () => options().filter((o) => o.getAttribute('aria-selected') === 'true');
    await waitFor(() => expect(selected()).toHaveLength(1));
    const lowestText = selected()[0].textContent;
    const selectAnother = () => fireEvent.click(options().find((o) => o.getAttribute('aria-selected') === 'false' && !(o as HTMLButtonElement).disabled)!);
    selectAnother();
    expect(selected()).toHaveLength(2);
    fireEvent.click(screen.getByTestId('tier-board-config-lowest'));
    expect(selected().map((o) => o.textContent)).toEqual([lowestText]);
    selectAnother();

    const rowWrap = multiRow.closest('[data-testid="tier-row-wrap"]') as HTMLElement;
    const count = await within(rowWrap).findByTestId('tier-board-config-multi-count');
    expect(Number(count.textContent)).toBeGreaterThanOrEqual(2);
    expect(within(rowWrap).queryByTestId('tier-row-subchips')).toBeNull();
    expect(within(multiRow).queryByTestId('tier-row-price')).toBeNull();
    expect(screen.queryByTestId('draft-chip')).toBeNull();
    const activeChip = within(multiRow).getByTestId('tier-board-config-chip');
    expect(activeChip.style.borderRadius).toBe('999px');
    expect(within(activeChip).getByTestId('tier-board-config-multi-count').textContent?.trim()).toMatch(/^\d+$/);
    const beforeBodyClickCount = within(rowWrap).getByTestId('tier-board-config-multi-count').textContent;

    // 点行身（非复选框）：不清空已选的多个配置！
    fireEvent.click(multiRow);
    expect(within(rowWrap).getByTestId('tier-board-config-multi-count').textContent).toBe(beforeBodyClickCount);

    // 点最左复选框：才整型号取消全部已选配置
    fireEvent.click(within(multiRow).getByRole('checkbox'));
    await waitFor(() => {
      expect(within(rowWrap).queryByTestId('tier-board-config-multi-count')).toBeNull();
      expect(within(multiRow).getByTestId('tier-row-price')).toBeTruthy();
    });
    // Item 2 专项：挑选一个存在跨档高配的型号，打开其规格下拉框与单选其高配，均不出现跨档琥珀角标或琥珀底色
    const crossModels = boardModelsOf(currentPricesByGroup('phone', 'MY'), 'MY', 'phone').filter((m) => {
      const bands = new Set(m.configs.filter((c) => c.usd != null && c.band != null).map((c) => c.band));
      return bands.size >= 2;
    });
    let checkedCrossModel = false;
    for (const cm of crossModels) {
      const targetRow = within(board).getAllByTestId('tier-row').find((r) => within(r).getByTestId('tier-row-name').getAttribute('data-full-name') === cm.name);
      if (!targetRow) continue;
      const trig = within(targetRow).queryByTestId('tier-board-config-trigger') ?? within(targetRow).queryByTestId('tier-board-config-chip');
      if (!trig) continue;
      fireEvent.click(trig);
      const cmLowest = await screen.findByLabelText(`只选 ${cm.name} 最低价配置`);
      const cmPop = cmLowest.closest('.ant-popover') as HTMLElement;
      expect(within(cmPop).queryByTestId('tier-board-config-cross-tag')).toBeNull();
      const crossCfg = cm.configs.find((c) => c.usd != null && c.band != null && c.band !== cm.startBand);
      if (crossCfg) {
        const crossOpt = within(cmPop).getAllByTestId('tier-board-config-option').find((o) => o.textContent?.includes(crossCfg.sel.romram));
        if (crossOpt) {
          fireEvent.click(crossOpt);
          const chipAfter = within(targetRow).getByTestId('tier-board-config-chip');
          expect(chipAfter.style.backgroundColor).not.toBe('rgb(255, 251, 235)');
          expect(chipAfter.getAttribute('title') ?? '').not.toContain('实际价格落');
        }
      }
      fireEvent.keyDown(document, { key: 'Escape' });
      checkedCrossModel = true;
      break;
    }
    expect(checkedCrossModel).toBe(true);

    // (c) 切换到「按配置」：默认关闭「显示价格」并隐藏 tier-row-price；Item 3 规格严格右对齐（无尾随空容器，竞品钮位于规格左侧）；勾选「显示价格」后恢复显示 tier-row-price
    fireEvent.click(within(granSwitch).getByRole('button', { name: '按配置' }));
    await waitFor(() => expect(screen.getByTestId('tier-board').getAttribute('data-granularity')).toBe('config'));
    const cfgRows = within(screen.getByTestId('tier-board')).getAllByTestId('tier-row');
    expect(cfgRows.length).toBeGreaterThan(0);
    expect(cfgRows.every((r) => r.getAttribute('data-granularity') === 'config')).toBe(true);
    expect(within(screen.getByTestId('tier-board')).getAllByTestId('tier-config-row-spec').length).toBe(cfgRows.length);

    const showPriceToggle = screen.getByTestId('picker-show-price-toggle') as HTMLInputElement;
    expect(showPriceToggle.checked).toBe(false);
    expect(within(screen.getByTestId('tier-board')).queryByTestId('tier-row-price')).toBeNull();
    // Item 3：showPrice=false 时，每一行的最后一个子节点都严格是 tier-config-row-spec（无空 .lpl-tier-tail），且带竞品钮的行其竞品钮位于规格左侧
    for (const r of cfgRows) {
      expect(r.lastElementChild?.getAttribute('data-testid')).toBe('tier-config-row-spec');
      const bench = within(r).queryByTestId('tier-row-bring-bench') ?? within(r).queryByTestId('tier-row-bench-done');
      if (bench) {
        const spec = within(r).getByTestId('tier-config-row-spec');
        expect(bench.compareDocumentPosition(spec) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
    }

    fireEvent.click(showPriceToggle);
    await waitFor(() => expect((screen.getByTestId('picker-show-price-toggle') as HTMLInputElement).checked).toBe(true));
    expect(within(screen.getByTestId('tier-board')).getAllByTestId('tier-row-price').length).toBe(cfgRows.length);
    for (const r of within(screen.getByTestId('tier-board')).getAllByTestId('tier-row')) {
      expect(r.lastElementChild?.getAttribute('data-testid')).toBe('tier-row-price');
      expect(r.lastElementChild?.previousElementSibling?.getAttribute('data-testid')).toBe('tier-config-row-spec');
    }
  });
});

describe('按对标拆组多配置口径：同华为型号多配置聚入同一组', () => {
  it('单华为型号选 2 个配置 + 命中竞品时不拆出重名组；双华为型号各多配置拆为 2 组且保留各自全部配置', () => {
    const tree = buildProductTree('phone', 'MY');
    const ownModels = tree.find((b) => b.key === ownBrand())!.series.flatMap((s) => s.models);
    const multiOwn = ownModels.find((m) => m.romrams.length >= 2 && groupsFromBenchmark([{ modelId: m.modelId, romram: m.romrams[0].romram, skuIds: [] }], 'MY').length > 0);
    const otherOwn = ownModels.find((m) => m.modelId !== multiOwn?.modelId && m.romrams.length >= 1);
    expect(multiOwn).toBeTruthy();
    expect(otherOwn).toBeTruthy();

    const s1: ProductSelection = { modelId: multiOwn!.modelId, romram: multiOwn!.romrams[0].romram, skuIds: [] };
    const s2: ProductSelection = { modelId: multiOwn!.modelId, romram: multiOwn!.romrams[1].romram, skuIds: [] };
    const bench = groupsFromBenchmark([s1, s2], 'MY');

    // 单华为型号双配置 + 对应竞品：无需拆成两个重名组
    const cleanMultiCard: MainProduct = { id: 'm1', main: s1, compares: [s2, ...bench], auto: false };
    expect(splitCardByBenchmark(cleanMultiCard, 'MY')).toBeNull();

    // 加入第二个华为型号：拆成 2 组，第 1 组完整保留 multiOwn 的 2 个配置
    const sOther: ProductSelection = { modelId: otherOwn!.modelId, romram: otherOwn!.romrams[0].romram, skuIds: [] };
    const mixedCard: MainProduct = { id: 'm2', main: s1, compares: [s2, sOther, ...bench], auto: false };
    const split = splitCardByBenchmark(mixedCard, 'MY');
    expect(split).not.toBeNull();
    expect(split!.length).toBe(2);
    const g0Sels = [split![0].main, ...split![0].compares].filter((x): x is ProductSelection => x != null);
    expect(g0Sels.filter((x) => x.modelId === multiOwn!.modelId).length).toBe(2);
  });
});
