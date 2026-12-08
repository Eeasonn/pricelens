// 「产业与产品」统一入口交互回归：真实 <App /> 组装 + 真实数据 + localStorage 持久化断言。
// echarts 在 jsdom 无 canvas，仅 mock 图表模块，验证状态流转与 DOM 语义，不验证像素。
// 当前契约（2026-12-01 Figma 方案 A v3）：产品组是同构产品集合；浮窗 800 宽、列表 ⇄ 编辑两态；
// 编辑态六条定高横带，按档位（品牌分列 × 档位分行）与按产品（四列）共用同一内容区；
// 推荐浮框在两种方式下共用、加入才进草稿；来源标记跟着竞品走（对标 / 价格 / 手动）；
// 应用、新建、删除都可撤销（Kimi #2）；平台选择器单层。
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
import { groupsFromBenchmark } from '../../state/benchmark';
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
/** 点产品行默认先进入「按档位」，再手动切到「按产品」四列级联 */
const openManualTree = async (row = 0): Promise<HTMLElement> => {
  const triggers = await screen.findAllByTestId('product-group-select-trigger');
  fireEvent.click(triggers[row + 1]);
  await screen.findByTestId('tier-board');
  clickSegmented(screen.getByRole('radiogroup', { name: '筛选方式' }), '按产品');
  return await screen.findByTestId('product-cascade');
};
/** 点组卡空白 → 编辑态 · 按档位 */
const openTierBoardAt = async (index = 0): Promise<HTMLElement> => {
  fireEvent.click(screen.getAllByTestId('group-card')[index]);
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

/** 四列里走到目标配置并勾选（detailed=false 只定位到型号行，不勾） */
const chooseTarget = async (target: ReturnType<typeof firstTargetOutside>, detailed = true): Promise<void> => {
  const tree = await screen.findByRole('tree', { hidden: true });
  fireEvent.click(within(tree).getByText(brandLabelOf(target.targetBrand.key), { exact: true }));
  fireEvent.click(within(tree).getByText(target.targetSeries.title, { exact: true }));
  fireEvent.click(within(tree).getByText(target.targetModel.label, { exact: true }));
  if (detailed) {
    fireEvent.click(within(tree).getByText(configTextOf(target.target.romram), { exact: true }));
  }
};

const addMainGroup = async (): Promise<string> => {
  const before = persisted().mains.length;
  const panel = await openEntry();
  const used = new Set(persisted().mains.flatMap((group) => group.main ? [group.main.modelId] : []));
  fireEvent.click(within(panel).getByRole('button', { name: '添加产品组' }));
  clickSegmented(screen.getByRole('radiogroup', { name: '筛选方式' }), '按产品');
  const targetBrand = buildProductTree('phone', 'RU')[0];
  const targetModel = targetBrand.series.flatMap((series) => series.models).find((model) => !used.has(model.modelId))!;
  const targetSeries = targetBrand.series.find((series) => series.models.some((model) => model.modelId === targetModel.modelId))!;
  await chooseTarget({ targetBrand, targetSeries, targetModel, target: targetModel.romrams[0] });
  fireEvent.click(screen.getByTestId('picker-apply'));
  await screen.findByTestId('group-card-list');
  expect(persisted().mains.length).toBe(before);
  fireEvent.click(screen.getByTestId('picker-list-apply'));
  await waitFor(() => expect(persisted().mains.length).toBe(before + 1));
  return targetModel.modelId;
};

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard');
  Object.defineProperty(window, 'localStorage', { value: makeStorage(), configurable: true, writable: true });
  Object.defineProperty(window, 'sessionStorage', { value: makeStorage(), configurable: true, writable: true });
});
afterEach(cleanup);

describe('新名称与国家位置', () => {
  itApp('页头与标题是 PriceAgent（带 P 标），52px 紧凑顶栏，2.0 置灰占位在位、无单国家分析徽标', () => {
    render(<App />);
    const header = document.querySelector('header.lpl-page-header') as HTMLElement;
    expect(header.querySelector('svg')).not.toBeNull(); // 墨色圆角方块 + 白 P
    expect(header.style.minHeight).toBe('52px');
    expect(header.textContent).toContain('PriceAgent');
    // 「问 PriceAgent」与「预警」入口保留但置灰为 2.0 功能（2026-12-01 C1-4）
    expect(header.querySelector('[data-coming-soon="问 PriceAgent"]')?.getAttribute('aria-disabled')).toBe('true');
    expect(header.querySelector('[data-coming-soon="预警"]')?.getAttribute('aria-disabled')).toBe('true');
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
    expect(entry.textContent).toMatch(/vs \d+ 款|、/); // 1 组「vs N 款」或多系列默认呈现「A、B、C」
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
    // 2026-12-04 Eason：顶栏左上角「产业」二字去掉（面板宽收缩到刚好容纳顶部筛选空间），产业分段器本身保留
    expect(within(panel).queryByText('产业')).toBeNull();
    expect(within(screen.getByTestId('view-switch-row')).getByRole('radiogroup', { name: '产业' })).toBeTruthy();
    expect(within(panel).queryByText('选择方式')).toBeNull();
    expect(within(panel).queryByText('按产品')).toBeNull();
    expect(within(panel).queryByText('按档位')).toBeNull();
    expect(within(panel).queryByText('分析结构')).toBeNull(); // 退场
    expect(within(panel).getAllByTestId('product-group-select-trigger').length).toBeGreaterThan(0); // 整组编辑入口
    // 顶栏的产业开关只列该国可选产业，当前产业选中
    const industryItems = within(panel).getAllByText(/^(手机|平板|穿戴|音频)$/).map((el) => el.textContent);
    expect(industryItems).toContain('手机');
  });

  itApp('产品下拉「显示：产品组 | 品牌 | 合并」一个控件（2026-12-02 系列 / 档位退役、合并并入）；切到品牌出分列图，切回产品组复原——选择草稿不动', async () => {
    render(<App />);
    await openEntry();
    const row = screen.getByTestId('view-switch-row');
    expect(within(row).getByText('显示')).toBeTruthy();
    expect(within(row).queryByText('分图依据')).toBeNull(); // 2026-12-01 深夜 Eason：头部太挤，合并成「显示」
    expect(within(row).queryByText('分列依据')).toBeNull();
    for (const label of ['产品组', '品牌', '合并']) expect(within(row).getByText(label)).toBeTruthy();
    for (const gone of ['系列', '档位']) expect(within(row).queryByText(gone)).toBeNull();
    expect(within(row).queryByTestId('slot-merge')).toBeNull(); // 原独立的「合并展示」按钮由「合并」档取代
    const mainsBefore = persisted().mains.map((c) => c.main?.modelId);

    clickSegmented(row, '品牌');
    await screen.findByTestId('columns-view');
    expect(persisted().viewMode).toBe('columns');
    expect(within(row).getByText('品牌').closest('.ant-segmented-item')!.className).toContain('ant-segmented-item-selected'); // 「显示」停在品牌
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
describe('统一产品选择器（2026-12-01 Figma 方案 A v3）', () => {
  itApp('浮窗骨架：宽 = 顶栏内容宽、顶行 48；列表态只有产品组卡与添加入口，没有竖排轨道、没有编辑态横带', async () => {
    render(<App />);
    const panel = await openEntry();
    // 列表态下拉窗口宽 = 顶栏内容的宽（2026-12-04 Eason：整个产品筛选器宽度收缩到刚好容纳顶部筛选空间）；
    // 编辑态仍是 max(744, 四列内容宽)，窄视口一律让位给 100vw − 48（Eason 12-01 深夜：宽度指下拉窗口）
    expect(panel.style.width).toBe('max-content');
    expect(screen.getByTestId('view-switch-row').style.height).toBe('48px');
    expect(screen.getAllByTestId('group-card').length).toBe(persisted().mains.length);
    expect(screen.queryByTestId('slot-add-rail')).toBeNull();
    expect(screen.getByTestId('picker-add-group').textContent).toContain('添加产品组');
    expect(screen.queryByTestId('picker-footer')).toBeNull();
    expect(screen.queryByTestId('selector-toolbar')).toBeNull();
    expect(screen.queryByTestId('tier-board')).toBeNull();
    // 2026-12-01 晚 Eason：产品组上不要多余信息——组级标签、行级来源标记、主关注品字样都没有
    expect(within(panel).queryByTestId('group-source-tag')).toBeNull();
    expect(within(panel).queryByTestId('row-source-mark')).toBeNull();
    expect(within(panel).queryByText('主关注品', { exact: true })).toBeNull();
    // 组名 = 主关注品的名称（标题行直接承载主品：没有单独的第一行），不再写「产品组 N」
    const main = persisted().mains[0].main!;
    const card = screen.getAllByTestId('group-card')[0];
    expect(within(card).getAllByTestId('product-group-select-trigger').length).toBe(persisted().mains[0].compares.length + 1);
    expect(within(card).getAllByTestId('product-group-select-trigger')[0].textContent).toContain(modelNameOf(main.modelId));
    expect(within(panel).queryByText(/^产品组 \d+$/)).toBeNull();
    // 模板行回到最上方占一行（Eason 12-01 深夜）；没有 ⋮ 菜单，存为模板在标题行
    expect(within(panel).getByTestId('template-row').textContent).toContain('模板');
    expect(within(card).queryByTestId('group-menu')).toBeNull();
    expect(within(card).getByTestId('group-save-template')).toBeTruthy();
  });

  itApp('入口触发器三态：1 组 = 品牌 + 型号 + vs N 款；多组 = 只列各组主产品名（Eason 2026-12-02 第六轮）；入口文字不带配置（Eason 2026-12-04）', async () => {
    window.history.replaceState(null, '', '/?p=dashboard&main=own-huawei-pura-90s-pro-max__12%2B256GB');
    render(<App />);
    const entry = (): HTMLElement => screen.getByRole('button', { name: '产业与产品' });
    const main = persisted().mains[0].main!;
    expect(entry().textContent).toContain('手机');
    expect(entry().textContent).toContain(modelNameOf(main.modelId));
    expect(entry().textContent).toMatch(/vs \d+ 款/);
    // 2026-12-04 Eason「上面这里显示的时候不要带规格」：入口可见文字只写到型号，配置（12+512GB）不上入口
    const spec = /\d+\s*\+\s*\d+\s*(GB|TB)/i;
    expect(main.romram).toMatch(spec); // 前置：这组主品确实带配置
    expect(entry().textContent).not.toMatch(spec);
    await addMainGroup();
    const mains = persisted().mains;
    for (const m of mains) expect(entry().textContent).toContain(modelNameOf(m.main!.modelId));
    expect(entry().textContent).toContain('、');
    expect(entry().textContent).not.toMatch(/个产品组|共 \d+ 款/);
    expect(entry().textContent).not.toMatch(spec);
  });

  itApp('点组卡空白或产品行均默认进入编辑态·按档位，手动可切按产品；「返回产品组」回到列表', async () => {
    render(<App />);
    await openEntry();
    await openTierBoardAt();
    expect(screen.getByTestId('picker-footer')).toBeTruthy();
    fireEvent.click(screen.getByTestId('picker-back'));
    expect(screen.queryByTestId('tier-board')).toBeNull();
    expect(screen.getAllByTestId('group-card').length).toBeGreaterThan(0);
    // 点竞品产品行同样默认进入按档位，可手动切换按产品
    fireEvent.click(screen.getAllByTestId('product-group-select-trigger')[1]);
    expect(await screen.findByTestId('tier-board')).toBeTruthy();
    expect(screen.queryByTestId('product-cascade')).toBeNull();
    clickSegmented(screen.getByRole('radiogroup', { name: '筛选方式' }), '按产品');
    expect(await screen.findByTestId('product-cascade')).toBeTruthy();
    expect(screen.queryByTestId('tier-board')).toBeNull();
    fireEvent.click(screen.getByTestId('picker-back'));
    expect(screen.queryByTestId('product-cascade')).toBeNull();
  });

  itApp('编辑态定高横带（40 / 44 / 52，提示行已删）；两种模式渲染在同一内容区容器，切换时横带不重挂', async () => {
    render(<App />);
    await openEntry();
    await openTierBoardAt();
    const toolbar = screen.getByTestId('selector-toolbar');
    const footer = screen.getByTestId('picker-footer');
    const back = screen.getByTestId('picker-back');
    expect(back.parentElement!.style.height).toBe('40px');
    expect(toolbar.style.height).toBe('44px');
    expect(screen.queryByTestId('selector-source-note')).toBeNull(); // Eason 12-01 晚：不要提示信息
    expect(footer.style.minHeight).toBe('52px');
    const host = screen.getByTestId('tier-board').parentElement!;
    clickSegmented(screen.getByRole('radiogroup', { name: '筛选方式' }), '按产品');
    const cascade = await screen.findByTestId('product-cascade');
    expect(cascade.parentElement).toBe(host);
    expect(screen.getByTestId('picker-footer')).toBe(footer);
    expect(screen.getByTestId('selector-toolbar')).toBe(toolbar);
    clickSegmented(screen.getByRole('radiogroup', { name: '筛选方式' }), '按档位');
    expect((await screen.findByTestId('tier-board')).parentElement).toBe(host);
    expect(screen.getByTestId('picker-footer')).toBe(footer);
  });

  itApp('按档位：三张列卡、档位分段跨列对齐；第 1 列单选主关注品，后 2 列多选竞品，应用才写回', async () => {
    render(<App />);
    const before = persisted().mains[0];
    await openEntry();
    const board = await openTierBoardAt();
    // 主关注品列固定在最左；竞品列全部在横向轨上（一屏两列，翻页 / 触控板横滚）
    const cols = within(board).getAllByTestId('tier-col');
    expect(cols.length).toBeGreaterThanOrEqual(3);
    expect(cols[0].getAttribute('data-col')).toBe('0');
    expect(within(board).getByTestId('tier-comp-track').contains(cols[1])).toBe(true);
    // 仅主列支持切换品牌，竞品列只静态展示品牌；档位分界线跨列对齐：每列同一档位序列、同一档位同高（2026-12-02 Eason）
    const heads = within(board).getAllByTestId('tier-col-head');
    expect(heads.length).toBe(cols.length);
    expect(within(heads[0]).getByRole('button', { name: /点击切换/ })).toBeTruthy();
    expect(heads.slice(1).every((h) => within(h).queryByRole('button', { name: /点击切换/ }) === null && within(h).getByTestId('tier-comp-brand') != null)).toBe(true);
    const seqOf = (col: HTMLElement) => within(col).getAllByTestId('tier-section').map((sec) => `${sec.getAttribute('data-band')}:${sec.style.height}`);
    expect(cols.every((col) => seqOf(col).join('|') === seqOf(cols[0]).join('|'))).toBe(true);
    expect(heads[0].textContent).not.toMatch(/单选|多选/); // 栏头不写说明性用语
    expect(heads[1].textContent ?? '').not.toMatch(/竞品 · 多选/);
    // 第 1 列（主品牌）换一个主关注品：草稿 chip 的首个随之变化，mains 未写回
    const mainRows = within(cols[0]).getAllByTestId('tier-row');
    const other = mainRows.find((row) => row.getAttribute('aria-selected') !== 'true')!;
    const pickedLabel = other.getAttribute('aria-label')!;
    const allRuModels = [...buildProductTree('phone', 'RU')]
      .flatMap((b) => b.series)
      .flatMap((sr) => sr.models)
      .sort((a, b) => b.label.length - a.label.length);
    const pickedModel = allRuModels.find((m) => pickedLabel.startsWith(m.label))!;
    fireEvent.click(other);
    await waitFor(() => expect(screen.getAllByTestId('draft-chip')[0].textContent).toContain(pickedModel.label));
    expect(persisted().mains[0]).toEqual(before);
    // 后 2 列勾一个竞品：草稿多一条，应用后写进对比区
    const compRow = within(cols[1]).getAllByTestId('tier-row').find((row) => row.getAttribute('aria-selected') !== 'true')!;
    const compLabel = compRow.getAttribute('aria-label')!;
    const compModel = allRuModels.find((m) => compLabel.startsWith(m.label))!;
    const chipsBefore = screen.getAllByTestId('draft-chip').length;
    fireEvent.click(compRow);
    await waitFor(() => expect(screen.getAllByTestId('draft-chip').length).toBe(chipsBefore + 1));
    fireEvent.click(screen.getByTestId('picker-apply'));
    await screen.findByTestId('group-card-list');
    expect(persisted().mains[0]).toEqual(before); // 编辑态应用只进暂存
    fireEvent.click(screen.getByTestId('picker-list-apply'));
    await waitFor(() => expect(persisted().mains[0].main!.modelId).toBe(pickedModel.modelId));
    await waitFor(() => expect(persisted().mains[0].compares.some((c) => c.modelId === compModel.modelId)).toBe(true));
    await waitFor(() => expect(screen.queryByTestId('product-picker-dropdown')).toBeNull());
  });

  itApp('对标竞品浮窗：点选有对标配置的华为产品立即动画弹出确认，右下角无推荐按钮，关闭不改草稿，「加入」写进草稿', async () => {
    render(<App />);
    await openEntry();
    const board = await openTierBoardAt();
    expect(screen.queryByTestId('recommend-entry')).toBeNull();
    const cols = within(board).getAllByTestId('tier-col');
    const allRuModels = [...buildProductTree('phone', 'RU')]
      .flatMap((b) => b.series)
      .flatMap((sr) => sr.models)
      .sort((a, b) => b.label.length - a.label.length);
    const other = within(cols[0]).getAllByTestId('tier-row').find((row) => {
      if (row.getAttribute('aria-selected') === 'true') return false;
      const lbl = row.getAttribute('aria-label') ?? '';
      const mod = allRuModels.find((m) => lbl.startsWith(m.label));
      return mod != null && groupsFromBenchmark([{ modelId: mod.modelId, romram: mod.romrams[0].romram, skuIds: [] }], 'RU').length > 0;
    })!;
    expect(other).toBeTruthy();
    fireEvent.click(other);
    const popover = await screen.findByTestId('recommend-popover');
    expect(screen.queryByTestId('recommend-entry')).toBeNull();
    const chipsBefore = screen.getAllByTestId('draft-chip').length;
    fireEvent.click(within(popover).getByRole('button', { name: '关闭推荐' }));
    expect(screen.queryByTestId('recommend-popover')).toBeNull();
    expect(screen.getAllByTestId('draft-chip').length).toBe(chipsBefore); // 关闭不改草稿

    // 再换另一款有对标矩阵的华为产品：浮窗再次立即弹出并可点击「加入」写进草稿
    const another = within(cols[0]).getAllByTestId('tier-row').find((row) => {
      if (row === other || row.getAttribute('aria-selected') === 'true') return false;
      const lbl = row.getAttribute('aria-label') ?? '';
      const mod = allRuModels.find((m) => lbl.startsWith(m.label));
      return mod != null && groupsFromBenchmark([{ modelId: mod.modelId, romram: mod.romrams[0].romram, skuIds: [] }], 'RU').length > 0;
    })!;
    expect(another).toBeTruthy();
    fireEvent.click(another);
    const again = await screen.findByTestId('recommend-popover');
    const beforeSecond = screen.getAllByTestId('draft-chip').length;
    const applyBtn = within(again).getByTestId('recommend-apply');
    const addN = Number(applyBtn.textContent!.replace(/\D/g, ''));
    expect(addN).toBeGreaterThan(0);
    fireEvent.click(applyBtn);
    await waitFor(() => expect(screen.getAllByTestId('draft-chip').length).toBe(Math.min(3, beforeSecond + addN)));
    expect(screen.queryByTestId('recommend-popover')).toBeNull();
  });

  itApp('Esc 分层：对标浮窗开着时第一次 Esc 只关浮窗，第二次回列表，第三次关浮窗', async () => {
    render(<App />);
    await openEntry();
    const board = await openTierBoardAt();
    const cols = within(board).getAllByTestId('tier-col');
    const allRuModels = [...buildProductTree('phone', 'RU')].flatMap((b) => b.series).flatMap((sr) => sr.models);
    const other = within(cols[0]).getAllByTestId('tier-row').find((row) => {
      if (row.getAttribute('aria-selected') === 'true') return false;
      const lbl = row.getAttribute('aria-label') ?? '';
      const mod = allRuModels.find((m) => lbl.startsWith(m.label));
      return mod != null && groupsFromBenchmark([{ modelId: mod.modelId, romram: mod.romrams[0].romram, skuIds: [] }], 'RU').length > 0;
    })!;
    fireEvent.click(other);
    await screen.findByTestId('recommend-popover');
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('recommend-popover')).toBeNull());
    expect(screen.getByTestId('tier-board')).toBeTruthy(); // 编辑态还在
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('tier-board')).toBeNull());
    expect(screen.getByTestId('group-card-list')).toBeTruthy(); // 回列表，浮窗未关
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('product-picker-dropdown')).toBeNull());
  });

  itApp('标题行「存为模板」弹名称窗；删除组不再二次确认且可撤销；编辑态不显示顶栏', async () => {
    render(<App />);
    await openEntry();
    const card = screen.getAllByTestId('group-card')[0];
    fireEvent.click(within(card).getByTestId('group-save-template'));
    expect(await screen.findByText('存为模板', { selector: '.ant-modal-title' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '取 消' }));
    // 删除组：无二次确认，暂存立即删卡且撤销条出现，点应用才写回
    const before = persisted().mains;
    fireEvent.click(within(card).getByRole('button', { name: /删除产品组/ }));
    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(before.length - 1));
    expect(persisted().mains.length).toBe(before.length);
    const undo = await screen.findByTestId('mains-undo');
    fireEvent.click(within(undo).getByRole('button', { name: '撤销' }));
    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(before.length));
    expect(persisted().mains[0].id).toBe(before[0].id);
    // 编辑产品组时顶栏（产业 / 分图依据 / 对标矩阵）不显示
    await openTierBoardAt();
    expect(screen.queryByTestId('view-switch-row')).toBeNull();
    expect(screen.getByTestId('picker-title').textContent).toBe('编辑产品组');
    expect(screen.getAllByTestId('draft-chip')[0].textContent).toContain(modelNameOf(before[0].main!.modelId));
    expect(screen.getByRole('button', { name: '关闭产业与产品' })).toBeTruthy();
  });

  itApp('顶栏「竞品对标矩阵」+「自动」开关：默认关（每次选华为产品弹对标浮窗确认）；勾选后换主品直接带入矩阵竞品、不弹浮窗', async () => {
    render(<App />);
    await openEntry();
    const row = screen.getByTestId('view-switch-row');
    expect(within(row).getByText('竞品对标矩阵')).toBeTruthy();
    for (const gone of ['自动带出', '每次确认']) expect(within(row).queryByText(gone)).toBeNull(); // 原分段器退役
    const auto = within(row).getByRole('checkbox', { name: '自动' });
    expect(auto).toHaveProperty('checked', false); // 默认关 = 每次点选主品弹浮窗确认
    fireEvent.click(auto);
    expect(auto).toHaveProperty('checked', true); // 可勾选开启自动带出
    expect(sessionStorage.getItem('LPL3.view.picker.autoBring')).toBe('true');
    fireEvent.click(auto);
    expect(auto).toHaveProperty('checked', false); // 可取消
    expect(sessionStorage.getItem('LPL3.view.picker.autoBring')).toBe('false');
    fireEvent.click(auto); // 再开启自动，测自动带出
    expect(auto).toHaveProperty('checked', true);
    await openTierBoardAt();
    const board = screen.getByTestId('tier-board');
    const cols = within(board).getAllByTestId('tier-col');
    const allRuModels = [...buildProductTree('phone', 'RU')].flatMap((b) => b.series).flatMap((sr) => sr.models);
    const other = within(cols[0]).getAllByTestId('tier-row').find((r) => {
      if (r.getAttribute('aria-selected') === 'true') return false;
      const lbl = r.getAttribute('aria-label') ?? '';
      const mod = allRuModels.find((m) => lbl.startsWith(m.label));
      return mod != null && groupsFromBenchmark([{ modelId: mod.modelId, romram: mod.romrams[0].romram, skuIds: [] }], 'RU').length > 0;
    })!;
    fireEvent.click(other);
    await waitFor(() => expect(screen.getAllByTestId('draft-chip').length).toBeGreaterThan(1));
    expect(screen.queryByTestId('recommend-popover')).toBeNull(); // 自动开 → 直接带入，不弹浮窗
  });
});

describe('按产品四列（F5）', () => {
  itApp('列宽按内容自适应；品牌 / 系列 / 型号每一层级都带勾选框（半选态）；「已选 N」弱化成灰点', async () => {
    render(<App />);
    await openEntry();
    const cascade = await openManualTree(0);
    const tree = within(cascade).getByRole('tree');
    expect(tree.style.gridTemplateColumns.split(' ').length).toBe(4); // 品牌 / 系列 / 型号 / 配置（型号无配置时 3）
    expect(tree.style.gridTemplateColumns).not.toMatch(/minmax/); // 固定像素列宽 = 内容宽（余量给型号列）
    expect(tree.style.overflowX).toBe('hidden');
    const cols = [...tree.querySelectorAll(':scope > [role=group]')];
    expect(cols.length).toBeGreaterThanOrEqual(3);
    // 每一层级都有勾选框；默认主品的华为品牌行是半选态
    for (const col of cols.slice(0, 3)) expect(within(col as HTMLElement).getAllByRole('checkbox').length).toBeGreaterThan(0);
    // 品牌勾选态按规则判定（每个系列价格最高型号的最低配置）：默认主品不在其中 → 未勾，但行尾有「已选 1」灰点
    const huaweiRow = within(cols[0] as HTMLElement).getAllByRole('treeitem')[0];
    expect(huaweiRow.getAttribute('aria-checked')).toBe('false');
    expect(within(huaweiRow).getByLabelText(/^已选 \d+$/).textContent).toBe('1');
    // 「已选 N」= 灰点（不是蓝底徽标）
    expect(within(cols[0] as HTMLElement).queryAllByLabelText(/^已选 \d+$/).length).toBeGreaterThan(0);
    // 叶子（配置或无配置型号）有勾选框
    // 面板内没有任何横向滚动容器
    expect(within(screen.getByTestId('product-picker-dropdown')).queryAllByTestId('inline-cascade')).toHaveLength(0);
    // 2026-12-01 晚 Eason：列头不写「价格由低到高」；价格倒序（入门现价从高到低，无价殿后）
    expect(within(tree).queryByText(/价格由低到高/)).toBeNull();
    const prices = [...cols[2].querySelectorAll('[role=treeitem]')].map((row) => {
      const m = (row.textContent ?? '').match(/\$([\d,.]+)/);
      return m ? Number(m[1].replace(/,/g, '')) : Number.NEGATIVE_INFINITY;
    });
    expect(prices).toEqual([...prices].sort((a, b) => b - a));
  });

  itApp('勾选配置进草稿、应用才写回；取消勾选移出草稿', async () => {
    render(<App />);
    const before = persisted().mains[0];
    await openEntry();
    await openManualTree(0);
    const tree = await screen.findByRole('tree', { hidden: true });
    const used = new Set([before.main, ...before.compares].filter((s) => s).map((s) => s!.modelId));
    const targetBrand = buildProductTree('phone', 'RU')[0];
    const targetModel = targetBrand.series.flatMap((series) => series.models).find((model) => !used.has(model.modelId))!;
    const targetSeries = targetBrand.series.find((series) => series.models.some((model) => model.modelId === targetModel.modelId))!;
    const pickedCount = (): number => Number((screen.getByTestId('picker-footer').textContent ?? '').match(/已选 (\d+) 款/)?.[1]);
    expect(pickedCount()).toBe(before.compares.length + 1);
    await chooseTarget({ targetBrand, targetSeries, targetModel, target: targetModel.romrams[0] });
    await waitFor(() => expect(pickedCount()).toBe(before.compares.length + 2));
    expect(persisted().mains[0].compares.length).toBe(before.compares.length); // 未应用不写回
    fireEvent.click(screen.getByTestId('picker-apply'));
    await screen.findByTestId('group-card-list');
    expect(persisted().mains[0].compares.length).toBe(before.compares.length); // 未点列表「应用」仍暂存
    fireEvent.click(screen.getByTestId('picker-list-apply'));
    await waitFor(() => expect(persisted().mains[0].compares.length).toBe(before.compares.length + 1));
    expect(persisted().mains[0].compares.some((c) => c.modelId === targetModel.modelId)).toBe(true);
  });

  itApp('档位筛选在工具行右槽，筛后配置列只列该档配置；搜索无结果给「清除搜索」', async () => {
    render(<App />);
    await openEntry();
    await openManualTree(0);
    const cascade = await screen.findByTestId('product-cascade');
    const fullTree = buildProductTree('phone', 'RU');
    const fullCount = fullTree.flatMap((b) => b.series).flatMap((s) => s.models).flatMap((m) => m.romrams).length;
    const tier = tiersOfScope('phone', 'RU').find((code) => {
      const count = filterProductTreeByTier(fullTree, code, 'RU').flatMap((b) => b.series).flatMap((s) => s.models).flatMap((m) => m.romrams).length;
      return count > 0 && count < fullCount;
    })!;
    const label = tierLabelShort(TIER_LABELS[tier] ?? tier).replace(/^(入门|旗舰)\s*·\s*/, '');
    const tierSelect = within(cascade.parentElement!.parentElement!).getByRole('combobox', { name: '价格档位' });
    fireEvent.mouseDown(tierSelect.closest('.ant-select-selector') ?? tierSelect);
    const option = await screen.findByRole('option', { name: label });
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
    const search = within(screen.getByTestId('selector-toolbar')).getByRole('textbox', { name: '搜索型号' });
    fireEvent.change(search, { target: { value: 'zzzz-不存在' } });
    await waitFor(() => expect(within(screen.getByTestId('product-picker-dropdown')).getByRole('button', { name: '清除搜索' })).toBeTruthy());
  });
});

describe('平台选择器 · 与国家筛选器同款的纯下拉（2026-12-01 晚 Eason）', () => {
  itApp('只列平台名、没有自动取价选项和任何说明；默认选中价格最多的平台', async () => {
    render(<App />);
    const trigger = screen.getByTestId('channel-scope-trigger');
    expect(trigger.textContent).not.toMatch(/自动取价|默认池|周有价/);
    // R国价格最多的平台 = DNS（事实表直算）
    expect(trigger.textContent).toContain('DNS');
    fireEvent.mouseDown(trigger.querySelector('.ant-select-selector') ?? trigger);
    const options = await screen.findAllByRole('option');
    const names = options.map((o) => o.textContent ?? '');
    expect(names.sort()).toEqual(['DNS', 'M.Video', 'OZON'].sort());
    expect(names.some((n) => /自动|默认池|周有价/.test(n))).toBe(false);
  });

  itApp('点一个平台 = 只看该平台；默认态（state.platform 为 null）显示的是引擎的默认平台', async () => {
    render(<App />);
    const persistedPlatform = (): unknown => (JSON.parse(window.localStorage.getItem('LPL3.filters') ?? '{}') as { platform?: unknown }).platform;
    expect(persistedPlatform() ?? null).toBeNull(); // 默认不写 platform，引擎按国家默认平台取数
    const trigger = screen.getByTestId('channel-scope-trigger');
    fireEvent.mouseDown(trigger.querySelector('.ant-select-selector') ?? trigger);
    const option = (await screen.findAllByRole('option')).find((o) => o.textContent === 'OZON')!;
    fireEvent.click(option);
    await waitFor(() => expect(screen.getByTestId('channel-scope-trigger').textContent).toContain('OZON'));
    expect(JSON.stringify(persistedPlatform())).toContain('OZON');
  });
});

describe('分列视图分图（按品牌：在册选择涉及的品牌各一张图）', () => {
  itApp('默认对比区跨品牌 → 分列图按品牌逐组一列、Y 轴默认共享、无默认基准；加进第四个品牌后可横向浏览，不限制组数', async () => {
    render(<App />);
    await openEntry();
    const row = screen.getByTestId('view-switch-row');
    clickSegmented(row, '品牌');
    const view = await screen.findByTestId('columns-view');
    await waitFor(() => expect(screen.getAllByTestId('columns-card').length).toBeGreaterThanOrEqual(2));
    const titles = (): string[] => screen.getAllByTestId('columns-card').map((el) => el.getAttribute('aria-label') ?? '');
    expect(titles()[0]).toMatch(/^Huawei 价格走势/);
    expect(screen.getAllByTestId('columns-card')[0].parentElement!.style.overflowX).toBe('auto');
    // 2026-12-01 深夜 Eason：按品牌分图不允许切换 Y 轴（独立分图一定共享）——切换按钮不显示
    expect(within(view).queryByText('Y 轴')).toBeNull();
    expect(persisted().columns?.sharedY ?? true).toBe(true);
    expect(persisted().columns?.baselineKey ?? null).toBeNull();

    const brandsPresent = new Set(titles().map((t) => t.replace(' 价格走势', '')));
    const presentModelIds = new Set(persisted().mains.flatMap((c) => [c.main?.modelId, ...c.compares.map((x) => x.modelId)]));
    const treeData = buildProductTree('phone', 'RU');
    const targetRow = treeData.flatMap((b) => b.series.flatMap((sr) => sr.models.flatMap((m) => m.romrams)))
      .find((r) => !brandsPresent.has(brandLabelOf(brandOfModel(r.modelId))));
    expect(targetRow).toBeTruthy();
    expect(presentModelIds.has(targetRow!.modelId)).toBe(false);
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
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getByTestId('picker-list-apply'));
    await waitFor(() => expect(screen.queryByTestId('product-picker-dropdown')).toBeNull());
    await openEntry();
    clickSegmented(screen.getByTestId('slot-basis-switch'), '品牌');
    await screen.findByTestId('columns-view');
    await waitFor(() => expect(screen.getAllByTestId('columns-card').length).toBeGreaterThan(countBefore), { timeout: 10000 });
    expect(titles()).toContain(`${brandLabel} 价格走势`);
    expect(screen.getAllByTestId('columns-card')[0].parentElement!.style.overflowX).toBe('auto');
    // 按品牌分图：Y 轴固定共享、没有切换按钮（Eason 2026-12-01 深夜）；药丸里不显示品牌名
    expect(screen.queryByText('Y 轴')).toBeNull();
    expect(persisted().columns?.sharedY ?? true).toBe(true);
    expect(document.querySelectorAll('[data-testid="name-pill-brand"]').length).toBe(0);
    expect(screen.queryByRole('button', { name: '刷新页面' })).toBeNull();
  });
});

describe('第四轮意见（2026-12-01 深夜）：添加入口 / 底栏 / 组名 / 价格贴右 / 模板框 / 分卡与图一致 / 浮框 / 多选 / 列顶悬停卡', () => {
  const pickedCount = (): number => Number(screen.getByTestId('picker-footer').textContent!.match(/已选 (\d+) 款/)![1]);

  itApp('列表：「添加产品组」一个主按钮 + 小框「多选」；模板区框出来；组栏左上角 = 组名；价格是行内最后一个元素、× 在行首槽位', async () => {
    render(<App />);
    const panel = await openEntry();
    const add = screen.getByTestId('picker-add-group');
    expect(within(add).getAllByRole('button').map((b) => b.textContent!.trim())).toEqual(['添加产品组', '多选', '清空', '应用']);
    expect(within(panel).getByTestId('template-row').style.borderStyle).toBe('solid');
    const card = screen.getAllByTestId('group-card')[0];
    const main = persisted().mains[0].main!;
    // 2026-12-04 Eason：去掉 1 / 2 / 3 序号——组卡顶部只留一个小圆角「耳」（存为模板 / 删除），
    // 耳的左缘内凹弧线接到卡身顶边、右缘沿卡身拐下来包住产品行（卡身右上角不再单独圆角）
    expect(within(card).queryByTestId('group-title')).toBeNull();
    expect(within(card).getByTestId('group-strip').getAttribute('aria-label')).toBe('产品组操作');
    expect(within(card).getByTestId('group-save-template')).toBeTruthy();
    expect(within(card).getByRole('button', { name: /删除产品组/ })).toBeTruthy();
    expect(card.style.borderRadius).toBe('8px 0 8px 8px');
    expect(card.getAttribute('aria-label')).toBe(modelNameOf(main.modelId));
    void main;
    const rows = within(card).getAllByTestId('product-group-row');
    // 主产品字体加粗（2026-12-04 Eason）
    expect(within(rows[0]).getByTestId('group-main-name').style.fontWeight).toBe('700');
    expect(within(rows[1]).queryByTestId('group-main-name')).toBeNull();
    for (const row of rows) expect(row.lastElementChild).toBe(within(row).getByTestId('product-group-price'));
    // 标题行（主品）不可删；竞品行的 × 在行首槽位里（悬停时替换色点），行尾不再留位
    expect(rows[0].firstElementChild!.querySelector('.lpl-row-delete')).toBeNull();
    expect(rows[1].firstElementChild!.querySelector('.lpl-row-delete')).toBeTruthy();
    expect(rows[1].firstElementChild!.className).toContain('has-delete');
  });

  itApp('编辑态底栏只留「已选 N 款」', async () => {
    render(<App />);
    await openEntry();
    await openTierBoardAt();
    const footer = screen.getByTestId('picker-footer');
    expect(within(footer).getByTestId('picker-count').textContent).toMatch(/^已选 \d+ 款$/);
    expect(footer.textContent).not.toMatch(/对标 \d|手动 \d|应用后|先选/);
  });

  itApp('按档位：每段一行档位小标；栏头与列体之间不留缝（各画三边）', async () => {
    render(<App />);
    await openEntry();
    const board = await openTierBoardAt();
    for (const col of within(board).getAllByTestId('tier-col')) {
      for (const section of within(col).getAllByTestId('tier-section')) expect(within(section).getByTestId('tier-band').textContent!.trim().length).toBeGreaterThan(0);
    }
    const head = within(board).getAllByTestId('tier-col-head')[0];
    const body = within(board).getAllByTestId('tier-col')[0];
    expect(head.style.boxShadow.split(',').length).toBe(3);
    expect(body.style.boxShadow.split(',').length).toBe(3);
    expect(head.style.boxShadow).not.toMatch(/inset 0 -1px/);
    expect(body.style.boxShadow).not.toMatch(/inset 0 1px/);
  });

  itApp('对标竞品浮窗（极简版）：去分段线/星标/重复计数，标题显示「型号 对标」，整行可点切换', async () => {
    render(<App />);
    await openEntry();
    const board = await openTierBoardAt();
    const cols = within(board).getAllByTestId('tier-col');
    const allRuModels = [...buildProductTree('phone', 'RU')].flatMap((b) => b.series).flatMap((sr) => sr.models);
    const targetRow = within(cols[0]).getAllByTestId('tier-row').find((r) => {
      if (r.getAttribute('aria-selected') === 'true') return false;
      const lbl = r.getAttribute('aria-label') ?? '';
      const mod = allRuModels.find((m) => lbl.startsWith(m.label));
      return mod != null && groupsFromBenchmark([{ modelId: mod.modelId, romram: mod.romrams[0].romram, skuIds: [] }], 'RU').length > 0;
    })!;
    fireEvent.click(targetRow);
    const pop = await screen.findByTestId('recommend-popover');
    expect(pop.style.borderRadius).toBe('8px');
    expect(within(pop).getByTestId('recommend-scroll').style.overflowY).toBe('auto');
    expect(within(pop).queryByTestId('recommend-tol')).toBeNull();
    expect(within(pop).queryByLabelText('全选价格相近')).toBeNull();
    expect(within(pop).queryByRole('button', { name: '跳过' })).toBeNull();
    expect(pop.textContent).not.toContain('待加入');
    expect(pop.textContent).toContain('对标');
    expect(pop.querySelector('.anticon-star')).toBeNull();
    const rows = within(pop).getAllByTestId('recommend-row');
    const firstRow = rows[0];
    expect(firstRow.querySelectorAll('[aria-hidden][style*="width: 1px"]').length).toBe(0);
    expect(within(firstRow).queryByTestId('recommend-delta')).toBeNull();
    expect(within(pop).queryByRole('link', { name: '编辑对标矩阵' })).toBeNull();
    expect(within(pop).getAllByTestId('recommend-name')[0].style.fontSize).toBe('11px');
    const applyBefore = Number(within(pop).getByTestId('recommend-apply').textContent!.replace(/\D/g, ''));
    expect(applyBefore).toBe(rows.length);
    expect(within(pop).queryByRole('checkbox')).toBeNull();
    expect(within(pop).queryByRole('button', { name: '全选对标矩阵' })).toBeNull();
    expect(within(pop).queryByTestId('recommend-row-status')).toBeNull();
  });

  itApp('多选模式：选品区在左、小框列在右；说明性用语已删；勾主品出小框；没配置的主品可一键「按价格相近」补竞品（可再点取消）；「清空」真的清空', async () => {
    render(<App />);
    const panel = await openEntry();
    fireEvent.click(within(panel).getByTestId('picker-add-group-multi'));
    const board = await screen.findByTestId('tier-board');
    const trail = within(board).getByTestId('tier-trail-col');
    const mainCol = within(board).getAllByTestId('tier-col')[0];
    // 2026-12-02 Eason：左右互换——选品区（主品列）在左、收窄；已勾主品小框在右、放大
    expect(mainCol.compareDocumentPosition(trail) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(board).queryByText(/主品 · 多选|单品牌/)).toBeNull(); // 说明性用语已删
    expect(within(trail).queryByText(/自动带出/)).toBeNull();
    expect(screen.queryByText(/单品牌 · /)).toBeNull();
    let priceBtn: HTMLElement | null = null;
    for (const box of within(mainCol).getAllByRole('checkbox')) {
      fireEvent.click(box);
      priceBtn = within(trail).queryByTestId('multi-trail-price');
      if (priceBtn) break;
    }
    expect(within(trail).getAllByTestId('multi-trail-box').length).toBeGreaterThan(0);
    expect(within(trail).getAllByTestId('multi-trail-main').length).toBeGreaterThan(0);
    if (priceBtn) {
      fireEvent.click(priceBtn);
      await waitFor(() => expect(within(trail).getAllByTestId('multi-trail-comp').length).toBeGreaterThan(0));
      // Eason 2026-12-02 第六轮：选了还能取消——按钮留在小框底部、选中态，再点一次回到「暂无竞品配置」
      const active = within(trail).getByTestId('multi-trail-price');
      expect(active.getAttribute('aria-pressed')).toBe('true');
      expect(within(trail).getByTestId('multi-trail-price-on')).toBeTruthy();
      fireEvent.click(active);
      await waitFor(() => expect(within(trail).queryByTestId('multi-trail-comp')).toBeNull());
      expect(within(trail).queryByTestId('multi-trail-empty')).toBeTruthy();
    }
    // Eason 2026-12-02 第六轮：「清空」此前只清单组草稿，多选勾选没动 → 现在连小框一起清
    const clearBtn = screen.getByTestId('picker-clear');
    expect(clearBtn).toHaveProperty('disabled', false);
    fireEvent.click(clearBtn);
    await waitFor(() => expect(within(trail).queryAllByTestId('multi-trail-box').length).toBe(0));
    expect(screen.getByTestId('picker-clear')).toHaveProperty('disabled', true);
    const existingMainNames = new Set(persisted().mains.map((c) => (c.main ? modelNameOf(c.main.modelId) : '')));
    for (const box of within(mainCol).getAllByRole('checkbox')) {
      const lbl = (box.getAttribute('aria-label') ?? '').replace(/^主品\s+/, '');
      if (existingMainNames.has(lbl)) continue;
      fireEvent.click(box);
      if (within(trail).queryAllByTestId('multi-trail-box').length >= 2) break;
    }
    const beforeLen = persisted().mains.length;
    fireEvent.click(screen.getByTestId('picker-apply'));
    await screen.findByTestId('group-card-list');
    expect(persisted().mains.length).toBe(beforeLen);
    fireEvent.click(screen.getByTestId('picker-list-apply'));
    await waitFor(() => expect(screen.queryByTestId('product-picker-dropdown')).toBeNull());
    expect(persisted().mains.length).toBe(beforeLen + 2);
  });

  itApp('显示切到品牌：列表按品牌重排成小卡片（左上角品牌名、与分列图同序同内容）；浮窗带特殊编辑态；主图左上角同一个控件两处同步', async () => {
    render(<App />);
    const panel = await openEntry();
    expect(panel.getAttribute('data-split-basis')).toBeNull();
    clickSegmented(screen.getByTestId('slot-basis-switch'), '品牌');
    await screen.findByTestId('columns-view');
    await waitFor(() => expect(screen.getByTestId('grouped-card-list')).toBeTruthy());
    expect(screen.getByTestId('product-picker-dropdown').getAttribute('data-split-basis')).toBe('brand');
    const cards = screen.getAllByTestId('group-card');
    const titles = screen.getAllByTestId('columns-card').map((el) => (el.getAttribute('aria-label') ?? '').replace(' 价格走势', ''));
    expect(cards.map((c) => c.getAttribute('aria-label'))).toEqual(titles.slice(0, cards.length));
    expect(cards[0].getAttribute('data-basis')).toBe('brand');
    expect(within(cards[0]).getByTestId('group-title').textContent).toBe(titles[0]);
    expect(within(cards[0]).queryByTestId('group-save-template')).toBeNull(); // 分卡模式没有产品组级动作
    expect(within(cards[0]).getAllByTestId('product-group-row').length).toBeGreaterThan(0);
    const chartSwitch = screen.getByTestId('chart-display-basis');
    expect(within(chartSwitch).getByText('品牌').closest('.ant-segmented-item')!.className).toContain('ant-segmented-item-selected');
    clickSegmented(chartSwitch, '产品组');
    await waitFor(() => expect(screen.queryByTestId('columns-view')).toBeNull());
    expect(within(screen.getByTestId('slot-basis-switch')).getByText('产品组').closest('.ant-segmented-item')!.className).toContain('ant-segmented-item-selected');
    expect(screen.getByTestId('product-picker-dropdown').getAttribute('data-split-basis')).toBeNull();
    expect(screen.queryByTestId('grouped-card-list')).toBeNull();
  });

  itApp('分列视图：每列顶部一张固定悬停卡（未悬停 = 最新一周），列内产品按价格从高到低；卡头不再有来源标签', async () => {
    // jsdom 无布局：给 Chart 一个固定宽度（与 chartTestUtils 同款 RO 桩），分列图才有几何、列顶带才渲染
    class ROStub {
      cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) { this.cb = cb; }
      observe(el: Element): void { setTimeout(() => this.cb([{ target: el, contentRect: { width: 900 } } as ResizeObserverEntry], this as unknown as ResizeObserver), 0); }
      unobserve(): void {}
      disconnect(): void {}
    }
    const prevRO = globalThis.ResizeObserver;
    globalThis.ResizeObserver = ROStub as unknown as typeof ResizeObserver;
    try {
      render(<App />);
      await openEntry();
      clickSegmented(screen.getByTestId('slot-basis-switch'), '品牌');
      await screen.findByTestId('columns-view');
      await waitFor(() => expect(screen.getAllByTestId('columns-card').length).toBeGreaterThanOrEqual(2));
      const bands = await screen.findAllByTestId('tip-top-band', {}, { timeout: 8000 });
      expect(bands.length).toBe(screen.getAllByTestId('columns-card').length);
      for (const band of bands) {
        const prices = within(band).getAllByTestId('tip-row').map((r) => Number(r.getAttribute('data-price')));
        expect(prices.length).toBeGreaterThan(0);
        expect(prices).toEqual([...prices].sort((a, b) => b - a));
        expect(band.getAttribute('data-live')).toBeNull(); // 未悬停 = 窗口内最新一桶
        expect(within(band).queryByTestId('group-source-tag')).toBeNull();
      }
      expect(screen.queryByTestId('group-source-tag')).toBeNull();
    } finally {
      globalThis.ResizeObserver = prevRO;
    }
  });
});

describe('第五轮意见（2026-12-02）：悬停带推广到产品组 / 字号统一 / 去品牌 / 药丸瘦身 / 每页签价差基准', () => {
  /** jsdom 无布局：给 Chart 一个固定宽度，分列图 / 合并图才有几何 */
  class ROStub {
    cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) { this.cb = cb; }
    observe(el: Element): void { setTimeout(() => this.cb([{ target: el, contentRect: { width: 900 } } as ResizeObserverEntry], this as unknown as ResizeObserver), 0); }
    unobserve(): void {}
    disconnect(): void {}
  }
  const withRO = async (fn: () => Promise<void>): Promise<void> => {
    const prev = globalThis.ResizeObserver;
    globalThis.ResizeObserver = ROStub as unknown as typeof ResizeObserver;
    try { await fn(); } finally { globalThis.ResizeObserver = prev; }
  };
  const pickOption = async (combobox: HTMLElement, text: string | RegExp): Promise<void> => {
    fireEvent.mouseDown(combobox.closest('.ant-select-selector') ?? combobox);
    const option = (await screen.findAllByRole('option')).find((o) => (typeof text === 'string' ? o.textContent === text : text.test(o.textContent ?? '')));
    expect(option).toBeTruthy();
    fireEvent.click(option!);
  };

  itApp('第六轮 E5/E3/E4：合并图回到跟随鼠标的图内浮卡（无列顶带）；卡头右上角币种、数字统一 12、数值右对齐、周环比无底色', async () => withRO(async () => {
    window.history.replaceState(null, '', '/?p=dashboard&main=own-huawei-pura-90s-pro-max__12%2B256GB');
    render(<App />);
    // 等几何就绪（DOM 刻度格出现）
    await waitFor(() => expect(document.querySelectorAll('div.tnum').length).toBeGreaterThan(0), { timeout: 8000 });
    // 列顶固定带撤出合并图（Eason 第六轮 E5：改回跟随鼠标浮卡）
    expect(screen.queryByTestId('tip-top-band')).toBeNull();
    // 悬停合并图：浮卡经 portal 出现在 document.body
    const pill = (await screen.findAllByTestId('name-pill-text', {}, { timeout: 8000 }))[0];
    const chartRoot = pill.closest('button')!.parentElement!.parentElement!;
    // 使用 800px 命中窗口末端有数周（2026W48）：去品牌冗余留白后绘图区左扩，旧 400px 坐标恰好落入 2026W43 无采数周
    fireEvent.mouseMove(chartRoot, { clientX: 800, clientY: 300 });
    const row = await waitFor(() => {
      const el = document.querySelector('[data-testid="tip-row"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    }, { timeout: 8000 });
    const card = row.closest('[data-testid="tip-table"]')!.parentElement!; // 表头 + 数据行外层 → 卡体（2026-12-02 起行外包了一层贯通竖线容器）
    // 卡头右上角币种（mute 同字号），列标题不带括号币种
    expect(within(card).getByText('USD')).toBeTruthy();
    expect(within(card).queryByText((_, el) => el?.textContent === 'RRP（USD）')).toBeNull();
    // 2026-12-02 Eason：RRP / 折后价 / 周环比之间的竖线贯通（表头顶 → 最后一行底），表头下有一行分界线
    const table = within(card).getByTestId('tip-table');
    const rules = Array.from(table.children).filter((el) => el.tagName === 'SPAN' && (el as HTMLElement).style.position === 'absolute');
    expect(rules.length).toBeGreaterThanOrEqual(2); // RRP | 折后价 | 周环比 两条；带基准的卡（分图）再加一条到价差
    for (const r of rules) {
      expect((r as HTMLElement).style.top).toBe('0px');
      expect((r as HTMLElement).style.bottom).toBe('0px');
    }
    expect(within(table).getByText('折后价').parentElement!.style.borderBottomWidth).toBe('1px');
    // 数字与产品名同字号（浮卡统一 12）
    const priceCell = within(row).getAllByText(/^\d[\d,]*$/)[0];
    expect(getComputedStyle(priceCell).fontSize).toBe('12px');
    // 数值列右对齐（表头同列右对齐）
    const priceHeader = within(card).getByText('折后价');
    expect(priceHeader.style.textAlign).toBe('right');
    // 周环比只用文字颜色（涨蓝 / 跌琥珀 / 中性），底色胶囊退役
    const colored = Array.from(row.querySelectorAll<HTMLElement>('span.tnum')).filter((el) => /%$/.test(el.textContent ?? ''));
    expect(colored.length).toBeGreaterThan(0);
    expect(colored.every((el) => !el.style.background)).toBe(true);
  }));

  itApp('按品牌分图：药丸不显示品牌名（第六轮 E7；2026-12-02 系列 / 档位分图已删除）', async () => withRO(async () => {
    render(<App />);
    clickSegmented(screen.getByTestId('chart-display-basis'), '品牌');
    await screen.findByTestId('columns-view');
    await waitFor(() => expect(screen.queryAllByTestId('columns-card').length).toBeGreaterThan(0), { timeout: 8000 });
    await waitFor(() => expect(screen.queryAllByTestId('name-pill-text').length).toBeGreaterThan(0), { timeout: 8000 });
    await waitFor(() => expect(screen.queryAllByTestId('name-pill-brand').length).toBe(0));
  }));

  itApp('分列价格明细：页签旁「价差基准」默认 = 该列第一个产品（第六轮 E2，不再默认「无」）；显式选「无」写进 columns.baselineByGroup', async () => withRO(async () => {
    render(<App />);
    clickSegmented(screen.getByTestId('chart-display-basis'), '品牌');
    await screen.findByTestId('columns-view');
    await screen.findAllByTestId('columns-card', {}, { timeout: 8000 });
    const picker = await screen.findByTestId('detail-baseline', {}, { timeout: 8000 });
    // 卡标题「分列价格明细」只出现一次；明细区标题为「核心信息明细」
    expect(screen.getAllByText('分列价格明细')).toHaveLength(1);
    expect(screen.getAllByText('核心信息明细').length).toBeGreaterThan(0);
    // 品牌分列图：每个卡片内不再重复「价格 USD」，只在共享 Y 轴列顶部渲染唯一一枚
    expect(document.querySelectorAll('[data-testid="pane-label-price"]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-testid="axis-price-header"]')).toHaveLength(1);
    const baselineMap = (): Record<string, string | null> => (persisted() as unknown as { columns?: { baselineByGroup?: Record<string, string | null> } }).columns?.baselineByGroup ?? {};
    expect(Object.keys(baselineMap()).length).toBe(0);
    // 默认基准 = 该列第一个产品：选择器当前值已是产品名（不再是「无（只看价格）」）
    const combobox = within(picker).getByRole('combobox');
    const current = combobox.closest('.ant-select')?.textContent ?? '';
    expect(current).not.toBe('');
    expect(current).not.toBe('无（只看价格）');
    // 显式选「无（只看价格）」→ 记录 null（用户显式选过「无」才无基准）
    fireEvent.mouseDown(combobox.closest('.ant-select-selector') ?? combobox);
    const none = (await screen.findAllByRole('option')).find((o) => o.textContent === '无（只看价格）');
    expect(none).toBeTruthy();
    fireEvent.click(none!);
    await waitFor(() => {
      const map = baselineMap();
      expect(Object.keys(map).length).toBeGreaterThan(0);
      expect(Object.values(map).every((v) => v === null)).toBe(true);
    });
    await waitFor(() => expect(within(picker).getByRole('combobox').closest('.ant-select')?.textContent).toBe('无（只看价格）'));
  }));

  itApp('单产品组时禁用「合并」档且空模板行紧凑显示「暂无」；筛选条产品入口 minWidth 240 防挤压', async () => {
    window.history.replaceState(null, '', '/?p=dashboard&main=own-huawei-pura-90s-pro-max__12%2B256GB');
    render(<App />);
    const entry = screen.getByTestId('product-picker-entry');
    expect(entry.style.minWidth).toBe('240px');
    // 默认仅 1 组产品组：「合并」应禁用并带提示
    const chartSwitch = screen.getByTestId('chart-display-basis');
    const mergeItem = within(chartSwitch).getByText('合并').closest('.ant-segmented-item') as HTMLElement;
    expect(mergeItem.className).toContain('ant-segmented-item-disabled');
    expect(within(chartSwitch).getByText('合并').getAttribute('title')).toBe('选择 2 组以上产品组可用');
    // 打开选品面板：空模板行紧凑、显示「暂无」
    const panel = await openEntry();
    const tplRow = within(panel).getByTestId('template-row');
    expect(tplRow.style.padding).toBe('4px 10px 4px 14px');
    expect(tplRow.textContent).toContain('暂无');
    expect(tplRow.textContent).not.toContain('还没有模板');
  });
});
