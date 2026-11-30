// 「产业与产品」统一入口交互回归：真实 <App /> 组装 + 真实数据 + localStorage 持久化断言。
// echarts 在 jsdom 无 canvas，仅 mock 图表模块，验证状态流转与 DOM 语义，不验证像素。
// 当前契约：产品组是同构产品集合；整行进入持久整组多选；药丸独立编辑配置与颜色；
// 按档位建组并列全部品牌；品牌投影按成员重分类并写回正确源组；应用、新建与组级删除均无撤销。
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('echarts/core', () => ({
  use: vi.fn(),
  init: vi.fn(() => ({ setOption: vi.fn(), resize: vi.fn(), clear: vi.fn(), dispose: vi.fn() })),
}));
vi.mock('echarts/charts', () => ({ BarChart: {}, LineChart: {}, ScatterChart: {} }));
vi.mock('echarts/components', () => ({
  GridComponent: {},
  TooltipComponent: {},
  LegendComponent: {},
  MarkAreaComponent: {},
  MarkLineComponent: {},
  MarkPointComponent: {},
  DataZoomComponent: {},
  BrushComponent: {},
  VisualMapComponent: {},
}));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: {} }));

import App from '../../App';
import type { MainProduct } from '../../state/filtersTypes';
import { brandOfModel, buildProductTree, configTextOf, filterProductTreeByTier, modelNameOf, referencePriceOf, tiersOfScope } from '../../components/ProductCascader/tree';
import { brandLabelOf } from '../../components/BrandMark';
import { formatPrice } from '../../theme/tokens';
import { TIER_LABELS } from '../../dataModel/aggregate';
import { tierLabelShort } from '../../chart/PriceTrend/helpers';

type Persisted = { mains: MainProduct[]; industry?: string; viewMode?: string; columns?: { groupBy?: string; sharedY?: boolean; baselineKey?: string | null } };
const persisted = (): Persisted => JSON.parse(window.localStorage.getItem('LPL3.filters') ?? '{}') as Persisted;

/** 本项目 jsdom 环境不带可用的 localStorage（既有测试一律 try/catch 兜底）；本测试要读
 *  筛选持久化来断言状态，故装一份内存实现（只在渲染前装，应用侧读写照常走 try/catch） */
const makeStorage = (): Storage => {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
  };
};

/** 真实 <App /> + 真实数据 + 多张图的重组件测试：单测 2~3s，全量并行负载下会超过
 *  vitest 默认 5s（与 agentux-core.test.tsx 同款处理：整文件按 30s 上限计时） */
const itApp = (name: string, fn: () => void | Promise<void>): void => it(name, fn, 30000);

const openEntry = async (): Promise<HTMLElement> => {
  const trigger = screen.getByRole('button', { name: '产业与产品' });
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger);
  return await screen.findByTestId('product-picker-dropdown');
};
const openManualTree = async (): Promise<HTMLElement> => {
  const triggers = await screen.findAllByTestId('product-group-select-trigger');
  fireEvent.click(triggers[0]);
  return await screen.findByTestId('inline-cascade');
};
const openTierBoardAt = async (index = 0): Promise<HTMLElement> => {
  fireEvent.click(screen.getAllByTestId('group-slot')[index]);
  return await screen.findByTestId('tier-board');
};
const clickSegmented = (root: HTMLElement, text: string): void => {
  const item = within(root).getByText(text).closest('.ant-segmented-item');
  if (!item) throw new Error(`segmented item not found: ${text}`);
  fireEvent.click(within(item as HTMLElement).getByRole('radio'));
};

const firstTargetOutside = (excluded: ReadonlySet<string>) => {
  for (const targetBrand of buildProductTree('phone', 'RU')) {
    for (const targetSeries of targetBrand.series) {
      for (const targetModel of targetSeries.models) {
        const target = targetModel.romrams[0];
        if (!excluded.has(`${targetModel.modelId}|${target.romram.replace(/\s+/g, '')}`)) {
          return { targetBrand, targetSeries, targetModel, target };
        }
      }
    }
  }
  throw new Error('没有可用于测试的产品配置');
};

const firstModelOutside = (excluded: ReadonlySet<string>) => {
  for (const targetBrand of buildProductTree('phone', 'RU')) {
    for (const targetSeries of targetBrand.series) {
      for (const targetModel of targetSeries.models) {
        if (!excluded.has(targetModel.modelId)) {
          return { targetBrand, targetSeries, targetModel, target: targetModel.romrams[0] };
        }
      }
    }
  }
  throw new Error('没有可用于测试的其他型号');
};

const chooseTarget = async (target: ReturnType<typeof firstTargetOutside>, detailed = false): Promise<void> => {
  const tree = await screen.findByRole('tree', { hidden: true });
  fireEvent.click(within(tree).getByText(brandLabelOf(target.targetBrand.key), { exact: true }));
  fireEvent.click(within(tree).getByText(target.targetSeries.title, { exact: true }));
  fireEvent.click(within(tree).getByText(target.targetModel.label, { exact: true }));
  if (detailed) {
    fireEvent.click(within(tree).getByText(configTextOf(target.target.romram), { exact: true }));
  }
};

const addMainGroup = async (): Promise<string> => {
  const panel = await openEntry();
  const used = new Set(persisted().mains.flatMap((group) => group.main ? [group.main.modelId] : []));
  fireEvent.click(within(panel).getByText('添加产品组'));
  clickSegmented(screen.getByRole('radiogroup', { name: '筛选方式' }), '按产品');
  const targetBrand = buildProductTree('phone', 'RU')[0];
  const targetModel = targetBrand.series.flatMap((series) => series.models).find((model) => !used.has(model.modelId))!;
  const targetSeries = targetBrand.series.find((series) => series.models.some((model) => model.modelId === targetModel.modelId))!;
  await chooseTarget({ targetBrand, targetSeries, targetModel, target: targetModel.romrams[0] });
  expect(screen.queryByTestId('create-group-preview')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '确认添加 1 个产品组' }));
  await waitFor(() => expect(persisted().mains.length).toBeGreaterThan(1));
  return targetModel.modelId;
};

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard');
  Object.defineProperty(window, 'localStorage', { value: makeStorage(), configurable: true, writable: true });
  Object.defineProperty(window, 'sessionStorage', { value: makeStorage(), configurable: true, writable: true });
});
afterEach(cleanup);

describe('新名称与国家位置', () => {
  itApp('页头与标题是 PriceAgent（带 P 标），徽标已删，页面上不再出现 PriceLens', () => {
    render(<App />);
    const header = document.querySelector('header.lpl-page-header') as HTMLElement;
    expect(header.querySelector('svg')).not.toBeNull(); // 墨色圆角方块 + 白 P
    expect(header.textContent).toContain('PriceAgent');
    expect(screen.getByRole('button', { name: /打开 PriceAgent/ })).toBeTruthy();
    expect(document.title.startsWith('PriceAgent')).toBe(true);
    expect(document.body.textContent).not.toContain('单国家分析');
    expect(document.body.textContent).not.toContain('PriceLens');
  });

  itApp('国家选择器在筛选条首槽，产业不再作为独立筛选控件；入口 chip 显示产业 + 选择摘要', () => {
    render(<App />);
    const bar = document.querySelector('[data-lpl-filter-bar]') as HTMLElement;
    const scope = within(bar).getByRole('group', { name: '分析范围' });
    expect(within(scope).queryByText('国家', { exact: true })).toBeNull();
    expect(within(scope).getByRole('combobox', { name: '国家' })).toBeTruthy();
    expect(scope.querySelector('#scope-country')).not.toBeNull();
    expect(scope.textContent).toContain('R国');
    // 页头不再承载国家选择器；「产业」下拉不在任何地方渲染
    expect(document.querySelector('header.lpl-page-header #scope-country')).toBeNull();
    expect(document.querySelector('#scope-industry')).toBeNull();
    const entry = within(bar).getByRole('button', { name: '产业与产品' });
    expect(entry.textContent).toContain('手机'); // 产业在入口上可见
    expect(entry.textContent).toContain('款对比'); // 选择摘要
  });

  itApp('国家、平台、币种、粒度只保留控件，不再显示外部文字标题', () => {
    render(<App />);
    const bar = document.querySelector('[data-lpl-filter-bar]') as HTMLElement;
    for (const label of ['国家', '平台', '币种', '粒度']) {
      expect(within(bar).queryByText(label, { exact: true })).toBeNull();
    }
    expect(within(bar).getByRole('combobox', { name: '国家' })).toBeTruthy();
    const platform = within(bar).queryByTestId('channel-scope-trigger');
    if (platform) expect(platform.getAttribute('aria-label')).toBe('平台');
    expect(within(bar).getByLabelText('币种')).toBeTruthy();
    expect(within(bar).getByLabelText('时间粒度')).toBeTruthy();
  });

  itApp('国家二级菜单按实际内容展开，菜单高度完整且禁止滚动', async () => {
    render(<App />);
    fireEvent.mouseDown((document.querySelector('[data-lpl-filter-bar]') as HTMLElement).querySelector('#scope-country') as HTMLElement);
    const dropdown = await screen.findByTestId('country-cascader-dropdown');
    fireEvent.click(within(dropdown).getByText('欧洲', { exact: true }));
    await waitFor(() => expect(dropdown.querySelectorAll('.ant-cascader-menu').length).toBeGreaterThan(1));
    const expanded = await screen.findByTestId('country-cascader-dropdown');
    for (const menu of Array.from(expanded.querySelectorAll<HTMLElement>('.ant-cascader-menu'))) {
      await waitFor(() => {
        expect(menu.style.overflowY).toBe('visible');
        expect(Number.parseFloat(menu.style.height)).toBe(menu.scrollHeight);
      });
    }
  });
});

describe('产业切换：直接执行且按产业恢复', () => {
  itApp('切产业不弹确认条；切回原产业恢复原产品草稿', async () => {
    render(<App />);
    const before = persisted().mains;
    const panel = await openEntry();
    clickSegmented(panel, '平板');
    await waitFor(() => expect(persisted().industry).toBe('tablet'));
    expect(within(panel).queryByRole('alert', { name: '确认切换产业' })).toBeNull();
    expect(persisted().mains).not.toEqual(before);

    clickSegmented(panel, '手机');
    await waitFor(() => expect(persisted().industry).toBe('phone'));
    expect(within(panel).queryByRole('alert', { name: '确认切换产业' })).toBeNull();
    expect(persisted().mains).toEqual(before);
  });
});

describe('统一入口：选择方式（2026-11-27 二轮：「分析结构」开关随品牌全景退场）', () => {
  itApp('面板顶栏保留产业选择；全局选择方式退场，按产品展示当前组编辑区', async () => {
    render(<App />);
    const panel = await openEntry();
    expect(within(panel).getByText('产业')).toBeTruthy();
    expect(within(panel).queryByText('选择方式')).toBeNull();
    expect(within(panel).queryByText('按产品')).toBeNull();
    expect(within(panel).queryByText('按档位')).toBeNull();
    expect(within(panel).queryByText('分析结构')).toBeNull(); // 退场
    expect(within(panel).getAllByTestId('product-group-select-trigger').length).toBeGreaterThan(0); // 整组编辑入口
    // 顶栏的产业开关只列该国可选产业，当前产业选中
    const industryItems = within(panel).getAllByText(/^(手机|平板|穿戴|音频)$/).map((el) => el.textContent);
    expect(industryItems).toContain('手机');
  });

  itApp('产品下拉保留「分图依据：产品组 | 品牌」；切到品牌出分列图，切回产品组复原——选择草稿不动', async () => {
    render(<App />);
    await openEntry();
    const row = screen.getByTestId('view-switch-row');
    expect(within(row).getByText('分图依据')).toBeTruthy();
    expect(within(row).queryByText('分列依据')).toBeNull(); // 对标视图不出分列依据
    const mainsBefore = persisted().mains.map((c) => c.main?.modelId);

    clickSegmented(row, '品牌');
    await screen.findByTestId('columns-view');
    expect(persisted().viewMode).toBe('columns');
    expect(within(row).getByText('分列依据')).toBeTruthy(); // 分列视图出依据下拉
    expect(persisted().mains.map((c) => c.main?.modelId)).toEqual(mainsBefore); // 草稿不动

    clickSegmented(row, '产品组');
    await waitFor(() => expect(screen.queryByTestId('columns-view')).toBeNull());
    expect(persisted().viewMode).toBe('compare');
    expect(persisted().mains.map((c) => c.main?.modelId)).toEqual(mainsBefore);
  });
});

describe('视图往返不丢选择', () => {
  itApp('产品组 ↔ 品牌往返：mains 原样保留；入口摘要不因摆位变化（恒描述 mains）', async () => {
    render(<App />);
    const mainBefore = persisted().mains.map((c) => c.main?.modelId);
    expect(mainBefore.length).toBeGreaterThan(0);
    const entryText = (): string => screen.getByRole('button', { name: '产业与产品' }).textContent ?? '';
    const summaryBefore = entryText();
    await openEntry();

    const row = screen.getByTestId('view-switch-row');
    clickSegmented(row, '品牌');
    await screen.findByTestId('columns-view');
    expect(persisted().mains.map((c) => c.main?.modelId)).toEqual(mainBefore);
    expect(entryText()).toBe(summaryBefore); // 视图不进摘要

    clickSegmented(row, '产品组');
    await waitFor(() => expect(screen.queryByTestId('columns-view')).toBeNull());
    expect(persisted().mains.map((c) => c.main?.modelId)).toEqual(mainBefore);
    expect(entryText()).toBe(summaryBefore);
  });
});

describe('统一产品选择器与自动匹配', () => {
  itApp('档位只在同一产品树内筛选配置，不再存在独立档位模式或同档推荐', async () => {
    render(<App />);
    const panel = await openEntry();
    expect(within(panel).queryByTestId('picker-select-mode')).toBeNull();
    expect(within(panel).queryByTestId('tier-board')).toBeNull();
    expect(within(panel).queryByRole('button', { name: '按档位选竞品' })).toBeNull();
    expect(within(panel).queryByTestId('match-dropdown-entry')).toBeNull();
    fireEvent.click(screen.getAllByTestId('product-group-select-trigger')[0]);
    const cascade = await screen.findByTestId('inline-cascade');
    const fullTree = buildProductTree('phone', 'RU');
    const fullCount = fullTree.flatMap((b) => b.series).flatMap((s) => s.models).flatMap((m) => m.romrams).length;
    const tier = tiersOfScope('phone', 'RU').find((code) => {
      const count = filterProductTreeByTier(fullTree, code, 'RU').flatMap((b) => b.series).flatMap((s) => s.models).flatMap((m) => m.romrams).length;
      return count > 0 && count < fullCount;
    })!;
    const label = tierLabelShort(TIER_LABELS[tier] ?? tier).replace(/^(入门|旗舰)\s*·\s*/, '');
    const tierSelect = within(cascade).getByRole('combobox', { name: '价格档位' });
    fireEvent.mouseDown(tierSelect.closest('.ant-select-selector') ?? tierSelect);
    const option = await screen.findByRole('option', { name: label });
    const externalLayer = document.createElement('div');
    externalLayer.className = 'ant-select-dropdown';
    document.body.appendChild(externalLayer);
    fireEvent.mouseDown(externalLayer);
    expect(screen.getByRole('button', { name: '产业与产品' }).getAttribute('aria-expanded')).toBe('true');
    externalLayer.remove();
    fireEvent.mouseDown(option);
    fireEvent.click(option);
    await waitFor(() => {
      const tree = screen.getByRole('tree', { hidden: true });
      const columns = tree.querySelectorAll(':scope > [role=group]');
      const activeLabel = columns[2]?.querySelector('[aria-selected=true]')?.getAttribute('aria-label');
      const activeModel = filterProductTreeByTier(fullTree, tier, 'RU')
        .flatMap((b) => b.series).flatMap((s) => s.models).find((m) => m.label === activeLabel);
      expect(activeModel).toBeTruthy();
      const configs = [...columns[3].querySelectorAll('[role=treeitem]')].map((row) => row.getAttribute('aria-label'));
      expect(configs).toEqual(activeModel!.romrams.map((r) => r.romram));
    });
  });

  itApp('自动匹配收在组级菜单，产品组不额外渲染添加按钮', async () => {
    render(<App />);
    await openEntry();
    const editor = await screen.findByTestId('slot-group-editor');
    const slot = editor.closest('[data-testid="group-slot"]') as HTMLElement;
    expect(within(editor).queryByRole('button', { name: '添加产品' })).toBeNull();
    expect(within(editor).queryByRole('button', { name: '按档位匹配' })).toBeNull();
    expect(within(editor).queryByRole('button', { name: /^自动匹配 / })).toBeNull();
    const menuTrigger = within(slot).getByRole('button', { name: /^图位操作 / });
    fireEvent.click(menuTrigger);
    fireEvent.click(await screen.findByRole('menuitem', { name: /自动匹配/ }));
    await waitFor(() => expect(persisted().mains[0].auto).toBe(false));
    fireEvent.click(menuTrigger);
    fireEvent.click(await screen.findByRole('menuitem', { name: /自动匹配/ }));
    await waitFor(() => expect(persisted().mains[0].auto).toBe(true));
  });

  itApp('产品组空白默认进入按档位，可切按产品往返并再次点击卡片收起', async () => {
    render(<App />);
    await openEntry();
    await openTierBoardAt();
    expect(await screen.findByTestId('tier-board')).toBeTruthy();
    clickSegmented(screen.getByRole('radiogroup', { name: '筛选方式' }), '按产品');
    expect(await screen.findByTestId('inline-cascade')).toBeTruthy();
    expect(screen.getByTestId('tier-board').parentElement?.hasAttribute('hidden')).toBe(true);
    clickSegmented(screen.getByRole('radiogroup', { name: '筛选方式' }), '按档位');
    expect(await screen.findByTestId('tier-board')).toBeTruthy();
    fireEvent.click(screen.getAllByTestId('group-slot')[0]);
    expect(screen.queryByTestId('tier-board')).toBeNull();
    expect(screen.queryByTestId('inline-cascade')).toBeNull();
    fireEvent.click(screen.getAllByTestId('group-slot')[0]);
    expect(await screen.findByTestId('tier-board')).toBeTruthy();
    fireEvent.click(screen.getAllByTestId('group-slot')[0]);
    expect(screen.queryByTestId('tier-board')).toBeNull();
    fireEvent.click(screen.getAllByTestId('product-group-row')[0]);
    expect(await screen.findByTestId('inline-cascade')).toBeTruthy();
  });
});

describe('选品内容互斥', () => {
  itApp('按产品与按档位在同一整组工作区互斥，不同时占两块高度', async () => {
    render(<App />);
    await openEntry();
    fireEvent.click(screen.getAllByTestId('product-group-select-trigger')[1]);
    expect(await screen.findByTestId('inline-cascade')).toBeTruthy();
    clickSegmented(screen.getByRole('radiogroup', { name: '筛选方式' }), '按档位');
    expect(await screen.findByTestId('tier-board')).toBeTruthy();
    expect(screen.queryByTestId('inline-cascade')).toBeNull();
    clickSegmented(screen.getByRole('radiogroup', { name: '筛选方式' }), '按产品');
    expect(await screen.findByTestId('inline-cascade')).toBeTruthy();
    expect(screen.getByTestId('tier-board').parentElement?.hasAttribute('hidden')).toBe(true);
  });
});

describe('整组多选与批量起步', () => {
  itApp('卡片空白区默认进入按档位，切到按产品后保持多选并在应用时写回', async () => {
    render(<App />);
    await openEntry();
    const before = persisted().mains;
    const target = firstTargetOutside(new Set([before[0].main, ...before[0].compares].filter(Boolean).map((item) => `${item!.modelId}|${item!.romram.replace(/\s+/g, '')}`)));
    fireEvent.click(screen.getAllByTestId('group-slot')[0]);
    expect(await screen.findByTestId('tier-board')).toBeTruthy();
    expect(screen.queryByTestId('inline-cascade')).toBeNull();
    expect(screen.queryByText(/匹配基准：/)).toBeNull();
    expect(screen.queryByRole('button', { name: '返回产品组' })).toBeNull();
    clickSegmented(screen.getByRole('radiogroup', { name: '筛选方式' }), '按产品');
    const tree = await screen.findByRole('tree', { hidden: true });
    expect(tree.querySelectorAll(':scope > [role=group]')).toHaveLength(4);
    await chooseTarget(target);
    expect(screen.getByTestId('inline-cascade')).toBeTruthy();
    expect(persisted().mains).toEqual(before);
    fireEvent.click(screen.getByRole('button', { name: '应用产品组' }));
    await waitFor(() => expect([persisted().mains[0].main, ...persisted().mains[0].compares].some((item) => item?.modelId === target.targetModel.modelId)).toBe(true));
  });

  itApp('点击具体产品只定位整组编辑，不再单换内部锚点', async () => {
    render(<App />);
    await openEntry();
    const before = persisted().mains[0];
    const used = new Set([before.main, ...before.compares].filter(Boolean).map((item) => `${item!.modelId}|${item!.romram.replace(/\s+/g, '')}`));
    const target = firstTargetOutside(used);
    fireEvent.click(screen.getAllByTestId('product-group-select-trigger')[0]);
    expect(await screen.findByRole('region', { name: '编辑产品组' })).toBeTruthy();
    const tree = await screen.findByRole('tree', { hidden: true });
    expect(tree.querySelectorAll(':scope > [role=group]')).toHaveLength(4);
    await chooseTarget(target);
    expect(screen.getByTestId('inline-cascade')).toBeTruthy();
    expect(persisted().mains[0].main).toEqual(before.main);
    fireEvent.click(screen.getByRole('button', { name: '应用产品组' }));
    await waitFor(() => expect([persisted().mains[0].main, ...persisted().mains[0].compares].some((item) => item?.modelId === target.targetModel.modelId)).toBe(true));
    expect(persisted().mains[0].main).toEqual(before.main);
  });

  itApp('按产品添加默认配置后保持打开，点击应用才写回', async () => {
    render(<App />);
    await openEntry();
    const before = persisted().mains;
    const used = new Set([before[0].main, ...before[0].compares].filter(Boolean).map((item) => `${item!.modelId}|${item!.romram.replace(/\s+/g, '')}`));
    const target = firstTargetOutside(used);
    await openManualTree();
    await chooseTarget(target);
    expect(screen.getByTestId('inline-cascade')).toBeTruthy();
    expect(persisted().mains).toEqual(before);
    fireEvent.click(screen.getByRole('button', { name: '应用产品组' }));
    await waitFor(() => expect([persisted().mains[0].main, ...persisted().mains[0].compares].some((item) => item?.modelId === target.targetModel.modelId)).toBe(true));
    expect(screen.queryByRole('button', { name: '应用本组' })).toBeNull();
  });

  itApp('两种模式的切换、搜索和排序共用同一表头，按产品不再显示默认排序', async () => {
    render(<App />);
    await openEntry();
    fireEvent.click(screen.getAllByTestId('product-group-select-trigger')[0]);
    const cascade = await screen.findByTestId('inline-cascade');
    expect(screen.getByTestId('selector-overlay').contains(cascade)).toBe(true);
    expect((screen.getByTestId('group-multi-selector') as HTMLElement).style.display).toBe('contents');
    expect(cascade.style.marginTop).toBe('0px');
    expect(cascade.style.paddingTop).toBe('0px');
    expect(cascade.style.borderTopStyle).toBe('none');
    const productToolbar = within(cascade).getByTestId('selector-toolbar');
    expect(within(productToolbar).getByText('筛选方式', { exact: true })).toBeTruthy();
    expect(within(productToolbar).getByRole('radiogroup', { name: '筛选方式' })).toBeTruthy();
    const productSearch = within(productToolbar).getByRole('textbox', { name: '搜索品牌、系列、型号或容量' });
    const sort = within(productToolbar).getByRole('radiogroup', { name: '排序方式' });
    expect(within(productToolbar).getByText('排序方式', { exact: true })).toBeTruthy();
    expect(sort.compareDocumentPosition(productSearch) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(sort).queryByText('默认')).toBeNull();
    expect(within(sort).getByText('价格')).toBeTruthy();
    expect(within(sort).getByText('名称')).toBeTruthy();
    clickSegmented(productToolbar, '按档位');
    const tierToolbar = within(screen.getByTestId('tier-board')).getByTestId('selector-toolbar');
    expect(within(tierToolbar).getByText('筛选方式', { exact: true })).toBeTruthy();
    expect(within(tierToolbar).getByRole('radiogroup', { name: '筛选方式' })).toBeTruthy();
    const tierSearch = within(tierToolbar).getByRole('textbox', { name: '搜索品牌、系列、型号或容量' });
    const tierSort = within(tierToolbar).getByRole('radiogroup', { name: '排序方式' });
    expect(tierSort.compareDocumentPosition(tierSearch) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tierToolbar.compareDocumentPosition(screen.getByTestId('selector-overlay')) & Node.DOCUMENT_POSITION_CONTAINS).toBeTruthy();
  });

  itApp('无配置型号只显示三列，产品行显示左对齐实际价格且没有产品组小胶囊', async () => {
    render(<App />);
    await openEntry();
    clickSegmented(screen.getByTestId('view-switch-row'), '穿戴');
    await waitFor(() => expect(persisted().industry).toBe('wearable'));
    const targetBrand = buildProductTree('wearable', 'RU').find((brand) => brand.series.some((series) => series.models.some((model) => model.romrams.length === 1 && model.romrams[0].romram === '—' && referencePriceOf(model.romrams[0], 'usd') != null)))!;
    const targetSeries = targetBrand.series.find((series) => series.models.some((model) => model.romrams.length === 1 && model.romrams[0].romram === '—' && referencePriceOf(model.romrams[0], 'usd') != null))!;
    const targetModel = targetSeries.models.find((model) => model.romrams.length === 1 && model.romrams[0].romram === '—' && referencePriceOf(model.romrams[0], 'usd') != null)!;
    fireEvent.click(screen.getAllByTestId('product-group-select-trigger')[0]);
    const tree = await screen.findByRole('tree', { hidden: true });
    await chooseTarget({ targetBrand, targetSeries, targetModel, target: targetModel.romrams[0] });
    expect(tree.querySelectorAll(':scope > [role=group]')).toHaveLength(3);
    expect(screen.queryByText('该型号无配置层级，点型号行即选')).toBeNull();
    const modelItem = within(tree).getByRole('treeitem', { name: targetModel.label });
    const expectedPrice = formatPrice(Math.round(referencePriceOf(targetModel.romrams[0], 'usd')!), 'usd');
    const price = within(modelItem).getByText(expectedPrice) as HTMLElement;
    expect(price.style.textAlign).toBe('left');
    expect(within(modelItem).queryByText('产品组', { exact: true })).toBeNull();
  });

  itApp('产品组整块区域都是选品入口，不再渲染添加产品按钮', async () => {
    render(<App />);
    const panel = await openEntry();
    expect((panel.firstElementChild as HTMLElement).style.paddingTop).not.toBe('12px');
    expect(within(panel).queryByRole('button', { name: '添加产品' })).toBeNull();
    fireEvent.click(screen.getAllByTestId('group-slot')[0]);
    expect(await screen.findByTestId('tier-board')).toBeTruthy();
  });

  itApp('按产品与按档位共享编辑组草稿，往返切换不丢新增项', async () => {
    render(<App />);
    await openEntry();
    const before = persisted().mains[0];
    const target = firstModelOutside(new Set([before.main, ...before.compares].filter(Boolean).map((sel) => sel!.modelId)));
    fireEvent.click(screen.getAllByTestId('product-group-select-trigger')[0]);
    await screen.findByTestId('inline-cascade');
    await chooseTarget(target);
    clickSegmented(screen.getByRole('radiogroup', { name: '筛选方式' }), '按档位');
    const board = await screen.findByTestId('tier-board');
    const targetKey = `${target.targetModel.modelId}|${target.target.romram.replace(/\s+/g, '')}`;
    const row = within(board).getAllByTestId('tier-board-row').find((item) => item.getAttribute('data-config') === targetKey)!;
    await waitFor(() => expect((within(row).getByRole('checkbox') as HTMLInputElement).checked).toBe(true));
    clickSegmented(screen.getByRole('radiogroup', { name: '筛选方式' }), '按产品');
    await screen.findByTestId('inline-cascade');
    expect(within(screen.getByTestId('inline-cascade')).getByRole('status').textContent).toBe(`已选 ${before.compares.length + 2} 款`);
  });

  itApp('添加产品组的按产品再次选择会替换主品，最终只生成一组', async () => {
    render(<App />);
    await openEntry();
    const before = persisted().mains;
    const excluded = new Set(before.flatMap((group) => [group.main, ...group.compares].filter(Boolean).map((sel) => `${sel!.modelId}|${sel!.romram.replace(/\s+/g, '')}`)));
    const first = firstTargetOutside(excluded);
    excluded.add(`${first.targetModel.modelId}|${first.target.romram.replace(/\s+/g, '')}`);
    const second = firstTargetOutside(excluded);
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    clickSegmented(screen.getByRole('radiogroup', { name: '筛选方式' }), '按产品');
    await screen.findByTestId('inline-cascade');
    await chooseTarget(first);
    await chooseTarget(second);
    expect(persisted().mains).toEqual(before);
    expect(screen.queryByTestId('create-group-preview')).toBeNull();
    expect(within(screen.getByTestId('inline-cascade')).getByRole('status').textContent).toBe('已选 1 款主关注品');
    fireEvent.click(screen.getByRole('button', { name: '确认添加 1 个产品组' }));
    await waitFor(() => expect(persisted().mains).toHaveLength(before.length + 1));
    expect(persisted().mains[persisted().mains.length - 1].main?.modelId).toBe(second.targetModel.modelId);
    expect(screen.queryByRole('button', { name: '撤销' })).toBeNull();
  });

  itApp('清空选择后没有下方选择产品卡，可直接单选主品并添加一组且无撤销', async () => {
    render(<App />);
    await openEntry();
    fireEvent.click(screen.getByRole('button', { name: '清空选择' }));
    fireEvent.click(await screen.findByRole('button', { name: /^清\s*空$/ }));
    await waitFor(() => expect(persisted().mains).toHaveLength(0));
    expect(screen.queryByRole('button', { name: '选择产品' })).toBeNull();
    expect(screen.queryByTestId('compare-card-list')).toBeNull();
    const emptyAdd = within(screen.getByTestId('slot-add-empty')).getByRole('button', { name: '添加产品组' }) as HTMLButtonElement;
    expect(emptyAdd.style.backgroundColor).toBe('rgb(23, 23, 23)');
    expect(emptyAdd.style.minHeight).toBe('36px');
    fireEvent.click(emptyAdd);
    const board = await screen.findByTestId('tier-board');
    const anchor = within(board).getAllByTestId('tier-board-column').find((column) => column.getAttribute('data-anchor') === 'true')!;
    const candidates = within(anchor).getAllByTestId('tier-board-row');
    fireEvent.click(within(candidates[0]).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '选最近 2 个品牌' }));
    fireEvent.click(within(candidates[1]).getByRole('checkbox'));
    expect((within(candidates[0]).getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '确认添加 1 个产品组' }));
    await waitFor(() => expect(persisted().mains).toHaveLength(1));
    expect(persisted().mains[0].main?.modelId).toBe(candidates[1].getAttribute('data-model'));
    expect(persisted().mains[0].compares.length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: '撤销' })).toBeNull();
  });
});

describe('按档位匹配', () => {
  itApp('从当前产品组进入，应用后返回统一产品卡且没有撤销', async () => {
    render(<App />);
    await addMainGroup();
    const before = persisted().mains;
    const slots = screen.getAllByTestId('group-slot');
    await openTierBoardAt(slots.length - 1);
    const board = await screen.findByTestId('tier-board');
    expect(screen.getAllByTestId('slot-group-editor')).toHaveLength(2);
    expect(screen.queryByTestId('slot-main-trigger')).toBeNull();
    expect(within(board).queryByRole('button', { name: '新建对比组' })).toBeNull();
    expect(within(board).queryByRole('button', { name: '创建对比组' })).toBeNull();
    expect(screen.queryByTestId('picker-select-mode')).toBeNull();
    fireEvent.click(within(board).getByRole('button', { name: '选最近 2 个品牌' }));
    fireEvent.click(within(board).getByRole('button', { name: '应用产品组' }));
    expect(screen.queryByTestId('tier-undo')).toBeNull();
    expect(screen.queryByRole('button', { name: '撤销' })).toBeNull();
    expect(screen.getAllByTestId('slot-group-editor')).toHaveLength(2);
    expect(persisted().mains).toHaveLength(before.length);
    expect(persisted().mains[0]).toEqual(before[0]);
    expect(persisted().mains[1].id).toBe(before[1].id);
    expect(persisted().mains[1].main).toEqual(before[1].main);
    expect(persisted().mains[1].auto).toBe(before[1].auto);
    expect(persisted().mains[1].compares.length).toBeGreaterThan(before[1].compares.length);
  });

  itApp('保留价格最近、同档与相邻档提示及三列品牌导航', async () => {
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 1000 });
    render(<App />);
    await openEntry();
    await openTierBoardAt();
    const board = await screen.findByTestId('tier-board');
    await waitFor(() => expect(board.querySelectorAll('[data-recommendation="nearest"]').length).toBeGreaterThan(0));
    for (const button of within(board).queryAllByRole('button', { name: /^展开其他候选/ })) fireEvent.click(button);
    expect(board.querySelectorAll('[data-testid="tier-outline-same"]').length).toBeGreaterThan(0);
    expect(board.querySelectorAll('[data-testid="tier-outline-adjacent"]').length).toBeGreaterThan(0);
    const total = within(board).getAllByTestId('tier-board-column').length;
    expect(total).toBeGreaterThan(3);
    expect(within(board).getByText(`1–3 / ${total}`)).toBeTruthy();
    fireEvent.click(within(board).getByTestId('slot-next'));
    expect(await within(board).findByText(`2–4 / ${total}`)).toBeTruthy();
  });
});

describe('超过旧 8 线上限仍保留', () => {
  itApp('显式选择全部品牌后仍不截断，既有搭配保留', async () => {
    render(<App />);
    const before = persisted().mains[0];
    await openEntry();
    await openTierBoardAt();
    const board = await screen.findByTestId('tier-board');
    fireEvent.click(within(board).getByRole('button', { name: '更多价格相近选择' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '全部品牌各选 1 款' }));
    const existingKeys = new Set([before.main, ...before.compares].filter(Boolean).map((item) => `${item!.modelId}|${item!.romram.replace(/\s+/g, '')}`));
    const selectedKeys = new Set(within(board).getAllByTestId('tier-board-row').filter((row) => {
      return row.closest('[data-anchor="false"]') && (within(row).getByRole('checkbox') as HTMLInputElement).checked;
    }).map((row) => row.getAttribute('data-config')!).filter((key) => !existingKeys.has(key)));
    fireEvent.click(within(board).getByRole('button', { name: '应用产品组' }));
    await waitFor(() => expect(persisted().mains[0].compares.length).toBe(before.compares.length + selectedKeys.size));
    const after = persisted().mains[0];
    expect(after.auto).toBe(before.auto);
    expect(after.main).toEqual(before.main);
    expect(new Set(after.compares.map((c) => `${c.modelId}|${c.romram}`)).size).toBe(after.compares.length);
    for (const previous of before.compares) {
      expect(after.compares.some((item) => item.modelId === previous.modelId && item.romram === previous.romram)).toBe(true);
    }
    expect(document.body.textContent).not.toMatch(/最多 8|单图最多|已达 .* 上限/);
    await waitFor(() => expect(screen.getByTestId('legend-tools').textContent).toMatch(/图例/));
    expect(Number(screen.getByTestId('legend-tools').textContent!.replace(/\D/g, ''))).toBeGreaterThanOrEqual(after.compares.length);
  });
});

describe('A2 图位化筛选', () => {
  itApp('产品组全部成员使用同一产品行，不再把内部锚点投射成主产品卡头', async () => {
    render(<App />);
    await openEntry();
    const group = persisted().mains[0];
    const slot = screen.getByTestId('group-slot');
    const rows = within(slot).getAllByTestId('product-group-row');
    expect(rows).toHaveLength(1 + group.compares.length);
    expect(within(slot).queryByTestId('slot-main-trigger')).toBeNull();
    expect(slot.querySelector('[data-slot-main-host]')).toBeNull();
    expect(within(slot).queryByText('主产品')).toBeNull();
    expect(rows[0].textContent).toContain(modelNameOf(group.main!.modelId));
    for (const [index, row] of rows.entries()) {
      expect(within(row).getByTestId('product-group-select-trigger')).toBeTruthy();
      expect(row.querySelector('.lpl-row-delete')).not.toBeNull();
      if (index > 0) expect(row.textContent).toContain(modelNameOf(group.compares[index - 1].modelId));
    }
  });


  itApp('添加产品组使用实底实线次级按钮，不再使用虚线框', async () => {
    render(<App />);
    await openEntry();
    const button = screen.getByRole('button', { name: '添加产品组' });
    expect(button.style.borderStyle).toBe('solid');
    expect(button.style.backgroundColor).toBe('rgb(245, 245, 245)');
    expect(button.style.borderRadius).toBe('6px');
  });

  itApp('非图位页面也使用同一产品集合，不保留主分析产品与对比产品分栏', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '量价走势（施工中）' }));
    const panel = await openEntry();
    const group = persisted().mains[0];
    expect(within(panel).getAllByTestId('product-group-row')).toHaveLength(1 + group.compares.length);
    expect(within(panel).queryByText('主分析产品')).toBeNull();
    expect(within(panel).queryByText('对比产品')).toBeNull();
    fireEvent.click(within(panel).getAllByTestId('product-group-select-trigger')[0]);
    expect(await screen.findByRole('region', { name: '编辑产品组' })).toBeTruthy();
  });

  itApp('点击产品整行编辑整个产品组，按产品连续多选且应用前不写回', async () => {
    render(<App />);
    await openEntry();
    const before = persisted().mains;
    const selected = new Set(before.flatMap((group) => [group.main, ...group.compares].filter(Boolean).map((sel) => `${sel!.modelId}|${sel!.romram.replace(/\s+/g, '')}`)));
    const target = firstTargetOutside(selected);
    fireEvent.click(screen.getAllByTestId('product-group-row')[0]);
    expect(await screen.findByRole('region', { name: '编辑产品组' })).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: '筛选方式' })).toBeTruthy();
    await screen.findByTestId('inline-cascade');
    const treeRegion = await screen.findByRole('tree', { hidden: true });
    const applyButton = screen.getByRole('button', { name: '应用产品组' });
    expect(treeRegion.compareDocumentPosition(applyButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await chooseTarget(target);
    expect(screen.getByTestId('inline-cascade')).toBeTruthy();
    expect(persisted().mains).toEqual(before);
    fireEvent.click(screen.getByRole('button', { name: '应用产品组' }));
    await waitFor(() => {
      const group = persisted().mains[0];
      expect([group.main, ...group.compares].some((sel) => sel?.modelId === target.targetModel.modelId)).toBe(true);
    });
    const after = persisted().mains[0];
    for (const sel of [before[0].main, ...before[0].compares]) {
      expect([after.main, ...after.compares].some((item) => item?.modelId === sel?.modelId && item?.romram === sel?.romram)).toBe(true);
    }
  });
  itApp('产品行配置药丸独立切换 category1，不进入换品或整组选择器', async () => {
    render(<App />);
    await openEntry();
    const group = persisted().mains[0];
    const tree = buildProductTree('phone', 'RU');
    const selections = [group.main!, ...group.compares];
    const editable = selections.find((sel) => tree.some((brand) => brand.series.some((series) => series.models.some((model) => model.modelId === sel.modelId && model.romrams.length > 1))))!;
    const row = screen.getAllByTestId('product-group-row')[selections.indexOf(editable)];
    const chip = within(row).getByRole('button', { name: `更换配置：${modelNameOf(editable.modelId)} 当前 ${configTextOf(editable.romram)}` });
    fireEvent.click(chip);
    const listbox = await screen.findByRole('listbox', { name: `配置 ${modelNameOf(editable.modelId)}` });
    const target = within(listbox).getAllByRole('option').find((option) => option.getAttribute('aria-selected') === 'false')!;
    const targetConfig = target.textContent!;
    fireEvent.click(target);
    await waitFor(() => {
      const next = persisted().mains[0];
      expect([next.main, ...next.compares].some((sel) => sel?.modelId === editable.modelId && configTextOf(sel.romram) === targetConfig)).toBe(true);
    });
    expect(screen.queryByTestId('group-multi-selector')).toBeNull();
    expect([persisted().mains[0].main, ...persisted().mains[0].compares]).toHaveLength(selections.length);
  });

  itApp('图位与分图控制收进产品下拉，关闭时页面不常驻图位区域', async () => {
    render(<App />);
    expect(screen.queryByTestId('group-slot-strip')).toBeNull();
    const trigger = screen.getByRole('button', { name: '产业与产品' });
    fireEvent.click(trigger);
    const panel = await screen.findByTestId('product-picker-dropdown');
    expect(document.querySelector('[data-lpl-filter-bar]')?.contains(panel)).toBe(false);
    expect(panel.getAttribute('aria-modal')).toBeNull();
    expect(panel.getAttribute('role')).toBe('dialog');
    expect(panel.style.position).toBe('fixed');
    expect(panel.style.width).toContain('960px');
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
    expect(trigger.getAttribute('aria-controls')).toBe(panel.id);
    expect(within(panel).getByTestId('group-slot-strip')).toBeTruthy();
    expect(within(within(panel).getByTestId('group-slot-strip')).getByText('产业')).toBeTruthy();
    expect((within(panel).getByTestId('group-slot') as HTMLElement).style.boxSizing).toBe('border-box');
    fireEvent.click(within(within(panel).getByTestId('slot-add-rail')).getByRole('button', { name: '添加产品组' }));
    expect(await screen.findByTestId('tier-board')).toBeTruthy();
    clickSegmented(screen.getByRole('radiogroup', { name: '筛选方式' }), '按产品');
    expect(await screen.findByTestId('inline-cascade')).toBeTruthy();
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(screen.queryByTestId('product-picker-dropdown')).toBeNull());
    expect(screen.queryByTestId('group-slot-strip')).toBeNull();
  });

  itApp('点击组标题也能连续打开、关闭、再打开按档位工作区', async () => {
    render(<App />);
    await openEntry();
    fireEvent.click(screen.getByText('产品组 1'));
    expect(await screen.findByTestId('tier-board')).toBeTruthy();
    fireEvent.click(screen.getByText('产品组 1'));
    expect(screen.queryByTestId('tier-board')).toBeNull();
    fireEvent.click(screen.getByText('产品组 1'));
    expect(await screen.findByTestId('tier-board')).toBeTruthy();
  });

  itApp('选择器打开时外层弹窗不滚动，关闭后恢复内容高度', async () => {
    render(<App />);
    const panel = await openEntry();
    await openTierBoardAt();
    expect(panel.style.overflowY).toBe('hidden');
    expect(panel.style.height).not.toBe('');
    fireEvent.click(screen.getAllByTestId('group-slot')[0]);
    expect(screen.queryByTestId('tier-board')).toBeNull();
    expect(panel.style.overflowY).toBe('auto');
    expect(panel.style.height).toBe('');
  });

  itApp('量价页不混入价格图位控制，添加产品组入口仍留在编辑区', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '量价走势（施工中）' }));
    const panel = await openEntry();
    expect(within(panel).queryByTestId('group-slot-strip')).toBeNull();
    expect(within(panel).getByRole('button', { name: '添加产品组' })).toBeTruthy();
  });

  itApp('产业、分图依据、合并展示与图位导航共用同一工具行', async () => {
    render(<App />);
    await addMainGroup();
    const row = await screen.findByTestId('view-switch-row');
    expect(within(row).getByText('产业')).toBeTruthy();
    expect(within(row).getByText('分图依据')).toBeTruthy();
    expect(within(row).getByTestId('slot-merge')).toBeTruthy();
    expect(within(row).getByTestId('slot-previous')).toBeTruthy();
    expect(within(row).getByTestId('slot-next')).toBeTruthy();
  });

  itApp('桌面产品组每页固定两张，第三张通过箭头查看', async () => {
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 1000 });
    render(<App />);
    await openEntry();
    await addMainGroup();
    await addMainGroup();
    const strip = await screen.findByTestId('group-slot-strip');
    expect(screen.getAllByTestId('group-slot')).toHaveLength(3);
    expect(within(strip).getByText('1–2 / 3')).toBeTruthy();
    fireEvent.click(within(strip).getByTestId('slot-next'));
    expect(await within(strip).findByText('2–3 / 3')).toBeTruthy();
  });

  itApp('代际分图退役，旧代际链接回到产品组', async () => {
    window.history.replaceState(null, '', '/?p=dashboard&view=lineage');
    render(<App />);
    const panel = await openEntry();
    expect(within(panel).queryByText('代际')).toBeNull();
    expect(persisted().viewMode).toBe('compare');
    expect(screen.queryByTestId('lineage-no-prevgen-note')).toBeNull();
  });

  itApp('分图依据切到品牌时，上方图位与下方图表使用同一品牌组序，mains 不变', async () => {
    render(<App />);
    await openEntry();
    const before = persisted().mains;
    const switcher = await screen.findByTestId('slot-basis-switch');
    clickSegmented(switcher, '品牌');
    await screen.findByTestId('columns-view');
    expect(persisted().viewMode).toBe('columns');
    expect(persisted().columns?.groupBy).toBe('brand');
    expect(persisted().mains).toEqual(before);
    const slots = screen.getAllByTestId('group-slot').map((el) => el.getAttribute('aria-label'));
    const charts = screen.getAllByTestId('columns-card').map((el) => el.getAttribute('aria-label'));
    expect(slots.length).toBeGreaterThan(0);
    expect(slots.map((x) => x?.replace(' 图位', ''))).toEqual(charts.map((x) => x?.replace(' 价格走势', '')));
  });

  itApp('品牌分图仅按品牌成员重分类，全部行可编辑并写回正确源组', async () => {
    render(<App />);
    await addMainGroup();
    const before = persisted().mains;
    clickSegmented(screen.getByTestId('slot-basis-switch'), '品牌');
    await screen.findByTestId('columns-view');
    const expected = new Map<string, { modelId: string; romram: string }[]>();
    const seen = new Set<string>();
    for (const card of before) {
      for (const sel of [card.main, ...card.compares].filter(Boolean)) {
        const key = `${sel!.modelId}|${sel!.romram.replace(/\s+/g, '')}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const brand = brandOfModel(sel!.modelId);
        expected.set(brand, [...(expected.get(brand) ?? []), { modelId: sel!.modelId, romram: sel!.romram }]);
      }
    }
    const slots = screen.getAllByTestId('group-slot');
    expect(slots).toHaveLength(expected.size);
    for (const slot of slots) {
      const label = slot.getAttribute('aria-label')!.replace(' 图位', '');
      const brand = [...expected.keys()].find((item) => brandLabelOf(item) === label)!;
      const members = expected.get(brand)!;
      const rows = within(slot).getAllByTestId('projection-selection');
      expect(rows).toHaveLength(members.length);
      expect(rows.every((row) => row.getAttribute('data-brand') === brand)).toBe(true);
      expect(within(slot).getAllByRole('button', { name: /^编辑产品组：/ })).toHaveLength(members.length);
      expect(within(slot).queryByTestId('slot-group-editor')).toBeNull();
      expect(slot.textContent).not.toContain('另有');
    }
    expect(screen.queryByText('新增产品归入')).toBeNull();
    const target = before[0].compares[0];
    const targetSlot = slots.find((slot) => slot.getAttribute('aria-label') === `${brandLabelOf(brandOfModel(target.modelId))} 图位`)!;
    const removeLabel = `移除产品 ${[brandLabelOf(brandOfModel(target.modelId)), modelNameOf(target.modelId), configTextOf(target.romram)].filter(Boolean).join(' ')}`;
    fireEvent.click(within(targetSlot).getByRole('button', { name: removeLabel }));
    await waitFor(() => expect(persisted().mains[0].compares.some((sel) => sel.modelId === target.modelId && sel.romram === target.romram)).toBe(false));
    expect(persisted().mains[0].main).toEqual(before[0].main);
    expect(persisted().mains.slice(1)).toEqual(before.slice(1));
  });

  itApp('品牌分图合并为单图时保留上方品牌图位，恢复后仍按品牌分列', async () => {
    render(<App />);
    await addMainGroup();
    const switcher = await screen.findByTestId('slot-basis-switch');
    clickSegmented(switcher, '品牌');
    await screen.findByTestId('columns-view');
    const labels = screen.getAllByTestId('group-slot').map((el) => el.getAttribute('aria-label'));
    fireEvent.click(screen.getByTestId('slot-merge'));
    await waitFor(() => expect(screen.queryByTestId('columns-view')).toBeNull());
    expect(screen.getAllByTestId('group-slot').map((el) => el.getAttribute('aria-label'))).toEqual(labels);
    expect(screen.getByTestId('slot-merge').textContent).toBe('恢复分图');
    fireEvent.click(screen.getByTestId('slot-merge'));
    await screen.findByTestId('columns-view');
    expect(screen.getAllByTestId('group-slot').map((el) => el.getAttribute('aria-label'))).toEqual(labels);
  });

  itApp('多组图位以首个产品命名，新建产品组只有右侧一个入口', async () => {
    render(<App />);
    const firstBefore = persisted().mains[0];
    const targetModelId = await addMainGroup();
    const panel = await screen.findByTestId('product-picker-dropdown');
    const slots = screen.getAllByTestId('group-slot');
    expect(slots.some((el) => el.textContent?.includes(modelNameOf(targetModelId)))).toBe(true);
    fireEvent.click(slots[slots.length - 1]);
    expect(persisted().mains[0]).toEqual(firstBefore);
    expect(within(panel).getAllByRole('button', { name: '添加产品组' })).toHaveLength(1);
    expect(within(panel).queryByRole('button', { name: '新建产品组' })).toBeNull();
    expect(within(panel).getByTestId('tier-board')).toBeTruthy();
    fireEvent.click(slots[slots.length - 1]);
    expect(within(panel).queryByTestId('tier-board')).toBeNull();
  });

  itApp('当前图位只保留同构产品行，模板收进组级菜单', async () => {
    render(<App />);
    await openEntry();
    const editor = await screen.findByTestId('slot-group-editor');
    const slot = editor.closest('[data-testid="group-slot"]') as HTMLElement;
    const rowTrigger = within(slot).getAllByTestId('product-group-select-trigger')[0];
    expect(within(slot).queryByTestId('slot-main-trigger')).toBeNull();
    expect(within(editor).queryByRole('button', { name: '添加产品' })).toBeNull();
    expect(within(editor).queryByRole('button', { name: '按档位选竞品' })).toBeNull();
    expect(within(editor).queryByTestId('match-dropdown-entry')).toBeNull();
    expect(within(editor).queryByRole('button', { name: /^自动匹配 / })).toBeNull();
    expect(within(slot).getAllByRole('button', { name: /版本 .*点击切换/ }).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('compare-card-list')).toBeNull();
    fireEvent.click(within(slot).getByRole('button', { name: /^图位操作 / }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('存为模板')).toBeTruthy();
    fireEvent.click(rowTrigger);
    expect(await screen.findByTestId('inline-cascade')).toBeTruthy();
  });

  itApp('所有真实产品卡使用同一内容结构，当前高亮不再改变信息密度', async () => {
    render(<App />);
    const targetModelId = await addMainGroup();
    const slots = screen.getAllByTestId('group-slot');
    expect(slots).toHaveLength(2);
    const targetBrand = brandLabelOf(brandOfModel(targetModelId));
    const targetName = modelNameOf(targetModelId);
    for (const slot of slots) {
      expect(within(slot).getAllByTestId('product-group-row').length).toBeGreaterThan(0);
      expect(within(slot).getByTestId('slot-group-editor')).toBeTruthy();
      expect(within(slot).queryByRole('button', { name: '添加产品' })).toBeNull();
      expect(slot.textContent).not.toContain('编辑中');
      expect(slot.textContent).not.toContain('主品');
    }
    expect(within(slots[1]).getByText(targetBrand, { exact: true })).toBeTruthy();
    expect(within(slots[1]).getByText(targetName, { exact: true })).toBeTruthy();
    const actualGroup = persisted().mains[1];
    for (const sel of [actualGroup.main, ...actualGroup.compares].filter(Boolean)) {
      expect(within(slots[1]).getByText(brandLabelOf(brandOfModel(sel!.modelId)), { exact: true })).toBeTruthy();
      expect(within(slots[1]).getByText(modelNameOf(sel!.modelId), { exact: true })).toBeTruthy();
    }
  });

  itApp('点击任一真实卡编辑器都会移动当前高亮，卡片内容保持不变', async () => {
    render(<App />);
    await addMainGroup();
    const slots = screen.getAllByTestId('group-slot');
    fireEvent.click(slots[0]);
    expect(slots[0].getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(slots[1]).getByTestId('slot-group-editor'));
    expect(slots[0].getAttribute('aria-pressed')).toBe('false');
    expect(slots[1].getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByTestId('slot-group-editor')).toHaveLength(2);
    expect(within(slots[0]).getAllByTestId('product-group-row').length).toBeGreaterThan(0);
    expect(within(slots[1]).getAllByTestId('product-group-row').length).toBeGreaterThan(0);
  });

  itApp('添加产品组是图位轨道右侧的独立入口，不占顶部控制行', async () => {
    render(<App />);
    await openEntry();
    const track = screen.getByRole('region', { name: '图位列表，可使用左右方向键' });
    const rail = screen.getByTestId('slot-add-rail');
    expect(track.contains(rail)).toBe(false);
    expect(track.compareDocumentPosition(rail) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(rail).getByRole('button', { name: '添加产品组' })).toBeTruthy();
    expect((rail as HTMLElement).style.flex).toBe('0 0 44px');
    expect(within(screen.getByTestId('view-switch-row')).queryByRole('button', { name: '添加产品组' })).toBeNull();
  });

  itApp('多卡编辑时同时只展开一套产品树', async () => {
    render(<App />);
    await addMainGroup();
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    clickSegmented(screen.getByRole('radiogroup', { name: '筛选方式' }), '按产品');
    expect(await screen.findByTestId('inline-cascade')).toBeTruthy();
    fireEvent.click(screen.getAllByTestId('product-group-select-trigger')[0]);
    await waitFor(() => expect(screen.getAllByTestId('inline-cascade')).toHaveLength(1));
  });

  itApp('产品组与品牌卡在同一轨道内等高，当前卡与顶部入口不使用蓝色选中框', async () => {
    render(<App />);
    const trigger = await openEntry();
    const slot = screen.getAllByTestId('group-slot')[0] as HTMLElement;
    expect(slot.style.minHeight).toBe('');
    expect(slot.style.borderColor).toBe('rgb(235, 235, 235)');
    expect(slot.textContent).not.toMatch(/\d+ 款/);
    expect(slot.style.padding).toBe('14px');
    expect(within(slot).getByText('产品组 1')).toBeTruthy();
    const track = screen.getByRole('region', { name: '图位列表，可使用左右方向键' });
    expect(track.style.alignItems).toBe('stretch');
    const entry = screen.getByRole('button', { name: '产业与产品' }) as HTMLButtonElement;
    expect(entry.style.borderColor).toBe('rgb(235, 235, 235)');
    expect(entry.style.boxShadow).toBe('');
    expect(trigger).toBeTruthy();
  });

  itApp('产品名称固定独占一行且降为 13px，配置与颜色在下一行保持可编辑', async () => {
    render(<App />);
    await openEntry();
    const row = screen.getAllByTestId('product-group-row')[0] as HTMLElement;
    const modelId = persisted().mains[0].main!.modelId;
    const name = within(row).getByText(modelNameOf(modelId)) as HTMLElement;
    expect(name.style.textOverflow).not.toBe('ellipsis');
    const trigger = within(row).getByTestId('product-group-select-trigger') as HTMLElement;
    expect(trigger.style.fontSize).toBe('13px');
    expect(trigger.style.flexBasis).toBe('100%');
    expect(row.style.rowGap).toBe('8px');
    expect(within(row).getByRole('button', { name: /版本 .*点击切换/ })).toBeTruthy();
  });

  itApp('所有产品行可在卡内换色、多选均价并恢复默认', async () => {
    // 2026-11-29 审计修复 P1-2 后：URL 主品卡不再用新建空卡顶掉持久化 main——skuIds=[]
    //（整配置口径）刷新后原样存活，不再被重置成默认单色。本用例收窄到单色起点的换色契约，
    // 单色 = 默认最低价色（与首次成卡同口径）。
    render(<App />);
    await waitFor(() => expect(persisted().mains[0]?.main).toBeTruthy());
    cleanup();
    const scoped = persisted();
    scoped.mains[0].main!.skuIds = scoped.mains[0].main!.skuIds.slice(0, 1);
    scoped.mains[0].compares = scoped.mains[0].compares.map((sel) => ({ ...sel, skuIds: sel.skuIds.slice(0, 1) }));
    window.localStorage.setItem('LPL3.filters', JSON.stringify(scoped));
    render(<App />);
    await openEntry();
    const editor = await screen.findByTestId('slot-group-editor');
    const slot = editor.closest('[data-testid="group-slot"]') as HTMLElement;
    const triggers = within(slot).getAllByRole('button', { name: /版本 .*点击切换/ });
    expect(triggers.length).toBeGreaterThanOrEqual(2);
    expect(within(slot).queryByText(/^限定 /)).toBeNull();
    fireEvent.click(triggers[0]);
    const popup = (await screen.findByText('恢复默认')).closest('.ant-popover') as HTMLElement;
    const options = within(popup).getAllByRole('checkbox');
    const additional = options.find((option) => !(option as HTMLInputElement).checked)!;
    fireEvent.click(additional);
    await waitFor(() => expect(persisted().mains[0].main!.skuIds.length).toBeGreaterThan(1));
    fireEvent.click(screen.getByText('恢复默认'));
    await waitFor(() => expect(persisted().mains[0].main!.skuIds).toHaveLength(1));
  });

  itApp('拖柄、拖拽状态与隐藏键盘调序整体退场', async () => {
    render(<App />);
    await addMainGroup();
    const before = persisted().mains.map((card) => card.id);
    const slots = screen.getAllByTestId('group-slot');
    expect(within(slots[0]).queryByRole('button', { name: /拖动调整 .* 图位顺序/ })).toBeNull();
    expect(document.querySelector('[data-lpl-picker-panel] [draggable="true"]')).toBeNull();
    expect(screen.queryByTestId('slot-reorder-status')).toBeNull();
    expect(slots[0].getAttribute('aria-keyshortcuts')).toBeNull();
    fireEvent.keyDown(slots[0], { key: 'ArrowRight', altKey: true });
    expect(persisted().mains.map((card) => card.id)).toEqual(before);
  });

  itApp('删除当前组直接生效并关闭选择器，不出现撤销；品牌投影不直接删源组', async () => {
    render(<App />);
    const targetModelId = await addMainGroup();
    const before = persisted().mains;
    const panel = await screen.findByTestId('product-picker-dropdown');
    const strip = within(panel).getByTestId('group-slot-strip');
    await openTierBoardAt(1);
    const deleteName = `删除该组 ${modelNameOf(targetModelId)}`;
    expect(within(panel).getAllByRole('button', { name: deleteName })).toHaveLength(1);
    fireEvent.click(within(strip).getByRole('button', { name: deleteName }));
    const confirmDelete = await screen.findByText('删 除');
    fireEvent.click(confirmDelete.closest('button')!);
    await waitFor(() => expect(persisted().mains).toHaveLength(before.length - 1));
    expect(screen.queryByTestId('slot-delete-undo')).toBeNull();
    expect(screen.queryByRole('button', { name: '撤销删除产品组' })).toBeNull();
    expect(screen.queryByTestId('tier-board')).toBeNull();
    clickSegmented(within(strip).getByTestId('slot-basis-switch'), '品牌');
    await screen.findByTestId('columns-view');
    expect(within(strip).queryByRole('button', { name: /^删除该组/ })).toBeNull();
  });

  itApp('删除最后一组后收起所有选择器并显示醒目的空态入口', async () => {
    render(<App />);
    await openEntry();
    await openTierBoardAt();
    const group = persisted().mains[0];
    fireEvent.click(screen.getByRole('button', { name: `删除该组 ${modelNameOf(group.main!.modelId)}` }));
    const confirmDelete = await screen.findByText('删 除');
    fireEvent.click(confirmDelete.closest('button')!);
    await waitFor(() => expect(persisted().mains).toHaveLength(0));
    expect(screen.queryByTestId('tier-board')).toBeNull();
    expect(screen.queryByTestId('inline-cascade')).toBeNull();
    expect(screen.queryByTestId('slot-delete-undo')).toBeNull();
    expect(within(screen.getByTestId('slot-add-empty')).getByRole('button', { name: '添加产品组' })).toBeTruthy();
  });
});

describe('分列视图分图（按品牌：在册选择涉及的品牌各一张图）', () => {
  itApp('默认对比区跨品牌 → 分列图按品牌逐组一列、Y 轴默认共享、无默认基准；加进第四个品牌后可横向浏览，不限制组数', async () => {
    render(<App />);
    await openEntry();
    const row = screen.getByTestId('view-switch-row');
    clickSegmented(row, '品牌');
    const view = await screen.findByTestId('columns-view');
    // 默认主品卡 + 匹配竞品：在册选择已跨品牌 → 多张分列图，逐组一列
    await waitFor(() => expect(screen.getAllByTestId('columns-card').length).toBeGreaterThanOrEqual(2));
    const titles = (): string[] => screen.getAllByTestId('columns-card').map((el) => el.getAttribute('aria-label') ?? '');
    expect(titles()[0]).toMatch(/^Huawei 价格走势/); // 我司组在最前
    expect(screen.getAllByTestId('columns-card')[0].parentElement!.style.overflowX).toBe('auto');
    // 默认共享 Y 轴；没有默认价差基准（基准只能由用户显式选）
    const yCtl = within(view).getByText('Y 轴').parentElement!;
    expect(within(yCtl).getByText('共享').closest('.ant-segmented-item')!.className).toContain('ant-segmented-item-selected');
    expect(persisted().columns?.baselineKey ?? null).toBeNull();

    // 在按产品中选择产品并默认带出配置 → 该品牌新增一张分列图。
    // 挑选当前还没有分列图的品牌，数据驱动不断言具体品牌。
    const brandsPresent = new Set(titles().map((t) => t.replace(' 价格走势', '')));
    const presentModelIds = new Set(persisted().mains.flatMap((c) => [c.main?.modelId, ...c.compares.map((x) => x.modelId)]));
    const treeData = buildProductTree('phone', 'RU');
    const targetRow = treeData.flatMap((b) => b.series.flatMap((sr) => sr.models.flatMap((m) => m.romrams)))
      .find((r) => !brandsPresent.has(brandLabelOf(brandOfModel(r.modelId))));
    expect(targetRow).toBeTruthy();
    expect(presentModelIds.has(targetRow!.modelId)).toBe(false); // 该品牌整牌未在册
    const brandLabel = brandLabelOf(brandOfModel(targetRow!.modelId));
    const targetBrand = treeData.find((brand) => brand.series.some((series) => series.models.some((model) => model.romrams.includes(targetRow!))))!;
    const targetSeries = targetBrand.series.find((series) => series.models.some((model) => model.romrams.includes(targetRow!)))!;
    const targetModel = targetSeries.models.find((model) => model.romrams.includes(targetRow!))!;
    await openEntry();
    const countBefore = screen.getAllByTestId('columns-card').length;
    clickSegmented(screen.getByTestId('slot-basis-switch'), '产品组');
    await openManualTree();
    await chooseTarget({ targetBrand, targetSeries, targetModel, target: targetRow! });
    fireEvent.click(screen.getByRole('button', { name: '应用产品组' }));
    clickSegmented(screen.getByTestId('slot-basis-switch'), '品牌');
    const nextView = await screen.findByTestId('columns-view');
    const nextYCtl = within(nextView).getByText('Y 轴').parentElement!;
    await waitFor(() => expect(screen.getAllByTestId('columns-card').length).toBeGreaterThan(countBefore), { timeout: 10000 });
    expect(titles()).toContain(`${brandLabel} 价格走势`);
    expect(screen.getAllByTestId('columns-card')[0].parentElement!.style.overflowX).toBe('auto');

    // Y 轴切「独立」：各图各自带轴、仍逐组一张图，不崩；切回「共享」
    clickSegmented(nextYCtl, '独立');
    await waitFor(() => expect(within(nextYCtl).getByText('独立').closest('.ant-segmented-item')!.className).toContain('ant-segmented-item-selected'));
    expect(persisted().columns?.sharedY).toBe(false);
    expect(screen.queryByRole('button', { name: '刷新页面' })).toBeNull(); // 未落入错误边界
    clickSegmented(nextYCtl, '共享');
    await waitFor(() => expect(persisted().columns?.sharedY).toBe(true));
  });
});
