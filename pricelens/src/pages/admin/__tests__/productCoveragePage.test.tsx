// 产品覆盖页组件回归：真实数据包 + 模拟服务端链接运营表（mock adminApi.fetchAllRows 的链接表来源）。
// 2026-12-02 第六轮②：默认「按国家」视角（国家 → 产业 → 品牌产品树），「按产品」= 覆盖矩阵。
// 验证：按国家树渲染（品牌 → 系列 → 型号〔传播名 ‖ 型号〕→ 配置 + 链接 + 价格行数 / 最新价）、
// 传播名就地编辑写回、按产品矩阵（格子计数与模型一致、点格子明细、无链接筛选、产业切换、搜索）。
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { linkRows } from '../../../test/coverageLinks';

/** 产品树表行（传播名就地编辑用；行内容按 品牌 / 型号 匹配真实产品树） */
const h = vi.hoisted(() => ({ writeCalls: [] as { table: string; upserts: Record<string, string>[]; deletes: string[]; reason: string }[] }));

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: vi.fn(() => true) };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  const { dimRegion } = await import('../../../data');
  const firstCc = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]?.country_code ?? '';
  // 产品树表行：给「按国家」树里的每个型号配一行（产业 / 品牌 / 型号 与 dimProduct 对齐）
  const { dimProduct } = await import('../../../data');
  const seen = new Set<string>();
  const treeRows: Record<string, string>[] = [];
  for (const p of dimProduct) {
    const industryLabel = ({ phone: '手机', tablet: '平板', wearable: '穿戴', audio: '音频', iot: 'IoT', pc: 'PC' } as Record<string, string>)[p.industry] ?? p.industry;
    const key = `${industryLabel}\u001f${p.brand}\u001f${p.model_name}`;
    if (seen.has(key) || !p.countries.includes(firstCc)) continue;
    seen.add(key);
    treeRows.push({ 行ID: `T${String(treeRows.length + 1).padStart(7, '0')}`, 产业: industryLabel, 品牌: p.brand, 型号: p.model_name, 系列: p.series, 传播名: p.marketing_name ?? '', 配置1: '', 配置2: '', 配置3: '', 配置4: '', 上一代产品: '', 是否我司: p.is_own ? '是' : '否', 在采国家: firstCc, 价格行数: '0' });
  }
  return {
    ...actual,
    fetchAllRows: vi.fn(async (table: string) => {
      if (table === '链接运营表') return { total: linkRows.length, rows: linkRows, columns: Object.keys(linkRows[0]) };
      if (table === '产品树') return { total: treeRows.length, rows: treeRows, columns: Object.keys(treeRows[0] ?? {}) };
      return actual.fetchAllRows(table as Parameters<typeof actual.fetchAllRows>[0]);
    }),
    writeRows: vi.fn(async (table: string, upserts: Record<string, string>[], deletes: string[], reason: string) => {
      h.writeCalls.push({ table, upserts: JSON.parse(JSON.stringify(upserts)) as Record<string, string>[], deletes: [...deletes], reason });
      return { results: [], summary: { update: upserts.length, new: 0, unchanged: 0, error: 0 }, backupId: 'BK-COV-1', deleted: deletes.length };
    }),
    refreshPack: vi.fn(async () => true),
  };
});

import ProductTreePage from '../ProductTreePage';
import { brandLabelOf } from '../../../components/BrandMark';
import { buildCoverageMatrix, buildCountryTree, coverageDetail } from '../productTreeModel';
import { dimChannel, dimProduct, dimRegion, factPriceWeekly } from '../../../data';
import { refreshPack, writeRows } from '../../../data/adminApi';
import { buildIndustryCountryPlatforms } from '../../../dataModel/coverageOverview';

const itPage = (name: string, fn: () => void | Promise<void>): void => it(name, fn, 30000);

// jsdom 不带 matchMedia：antd Table / Segmented 的响应式观察需要（loginGate.test.tsx 同款 mock）
Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  writable: true,
  value: vi.fn((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

const renderPage = async (): Promise<void> => {
  render(
    <AntdApp>
      <ProductTreePage />
    </AntdApp>,
  );
  await waitFor(() => {
    expect(document.querySelector('[data-testid="country-node"]')).not.toBeNull();
  }, { timeout: 8000 });
};

/** 切到「按产品」并等覆盖矩阵渲染完 */
const gotoProductView = async (): Promise<void> => {
  const seg = screen.getByLabelText('查看视角');
  fireEvent.click(within(seg).getByText('按产品'));
  await waitFor(() => {
    expect(document.querySelector('[data-testid="coverage-cell"]')).not.toBeNull();
  }, { timeout: 8000 });
};

const cellOf = (rowKey: string, cc: string): HTMLElement => {
  const el = document.querySelector<HTMLElement>(`[data-testid="coverage-cell"][data-node-key="${CSS.escape(rowKey)}"][data-country="${cc}"]`);
  expect(el, `应有 ${rowKey} × ${cc} 的格子`).not.toBeNull();
  return el!;
};

const detailCount = (): number => Number((screen.getByTestId('detail-count').textContent?.match(/([\d,]+) 个产品/) ?? [])[1]?.replace(/,/g, ''));

beforeEach(() => {
  h.writeCalls.length = 0;
  // 本项目 jsdom 环境不带可用 localStorage（既有测试同款兜底）；本页不依赖持久化
  try {
    window.localStorage.clear();
  } catch {
    /* ignore */
  }
});

afterEach(() => {
  cleanup();
});

describe('产品覆盖页 · 按国家视角（第六轮②）', () => {
  const firstCc = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]?.country_code ?? '';
  const countryTree = (industry = '手机') => buildCountryTree({ country: firstCc, industry, regions: dimRegion, products: dimProduct, channels: dimChannel, facts: factPriceWeekly, linkRows });

  itPage('默认按国家：无「全部产业」选项，顶部只显示当前选中单国家的平台小卡片（不出各国家矩阵）', async () => {
    await renderPage();
    // 顶部：视角 Segmented 默认按国家，国家选择器与产业 Segmented 在位且不含「全部」
    expect(screen.getByLabelText('查看视角').textContent).toContain('按国家');
    expect(document.querySelector('[data-testid="coverage-country-box"]')).not.toBeNull();
    const indSeg = screen.getByLabelText('产业');
    expect(indSeg.textContent).toContain('手机');
    expect(indSeg.textContent).not.toContain('全部');
    // 顶部平台小卡片：只有当前国家的一行（全部平台 + 该国每个有价平台各一张）；
    // 2026-12-03 Eason：上面已经选了国家，下面不出各国家 / 地区部矩阵，也没有展开 / 收起开关
    expect(screen.getByTestId('country-platform-overview')).toBeTruthy();
    expect(screen.getByTestId('active-country-platforms')).toBeTruthy();
    expect(screen.queryByTestId('all-countries-platform-strip')).toBeNull();
    expect(screen.queryByTestId('toggle-all-country-platforms')).toBeNull();
    expect(screen.queryByTestId(/^country-plat-card-/)).toBeNull();
    const overview = buildIndustryCountryPlatforms('手机').find((c) => c.countryCode === firstCc)!;
    expect(overview.platforms.length).toBeGreaterThan(0);
    const allCard = screen.getByTestId('country-platform-card-all');
    expect(allCard.getAttribute('aria-pressed')).toBe('true');
    expect(allCard.textContent).toContain(`${overview.platforms.length} 个平台`);
    expect(allCard.textContent).toContain(`${overview.modelCount.toLocaleString('en-US')} 款型号`);
    expect(screen.getAllByTestId(/^country-platform-card-/)).toHaveLength(overview.platforms.length + 1);
    for (const pf of overview.platforms) {
      const card = screen.getByTestId(`country-platform-card-${pf.name}`);
      expect(card.textContent).toContain(pf.name);
      expect(card.textContent).toContain(`${pf.modelCount.toLocaleString('en-US')} 款型号`);
      // 默认主力平台带「默认」标，其余没有
      expect(card.textContent.includes('默认')).toBe(pf.isDefault);
    }
    // 树：默认展开到系列层（品牌 + 系列可见，型号收起）
    const tree = countryTree();
    expect(tree.brands.length).toBeGreaterThan(0);
    const brand = tree.brands[0];
    const brandRow = document.querySelector<HTMLElement>(`[data-testid="country-node"][data-node-key="${CSS.escape(brand.key)}"]`);
    expect(brandRow, '品牌行应可见').not.toBeNull();
    expect(brandRow!.textContent).toContain(brandLabelOf(brand.name));
    if (brand.own) expect(brandRow!.textContent).toContain('主品牌');
    // 型号行：传播名 ‖ 型号（有传播名的型号显示传播名）；优先挑有价格数据的型号以便同时断言最新价与平台拆行
    const allModels = tree.brands.flatMap((b) => b.children.flatMap((s) => s.children));
    const model =
      allModels.find((m) => m.display !== m.name && m.units.some((u) => u.latestPrice != null)) ??
      allModels.find((m) => m.units.some((u) => u.latestPrice != null)) ??
      allModels[0];
    expect(model, '当前国家与产业下应有在采型号').toBeTruthy();
    await waitFor(() => {
      const modelRow = document.querySelector<HTMLElement>(`[data-testid="country-node"][data-node-key="${CSS.escape(model!.key)}"]`);
      expect(modelRow, '型号行应可见').not.toBeNull();
      expect(modelRow!.textContent).toContain(model!.display);
    });
    // 展开型号 → 配置行有链接 / 价格行数
    fireEvent.click(document.querySelector<HTMLElement>(`[data-testid="country-node"][data-node-key="${CSS.escape(model!.key)}"]`)!);
    await waitFor(() => {
      expect(screen.getAllByTestId('country-latest-price').length).toBeGreaterThan(0);
    });
    const unit = model!.units[0];
    const unitRow = document.querySelector<HTMLElement>(`[data-testid="country-node"][data-node-key="${CSS.escape(model!.key)}"]`)!.closest('tr')!.nextSibling as HTMLElement;
    expect(unitRow).toBeTruthy();
    expect(unitRow.textContent).toContain(`${unit.platformEntries.length} 平台`);
    // 平台在配置下方拆行显示（Eason 2026-12-03）
    const platRows = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="country-platform-row"]'));
    expect(platRows.length).toBeGreaterThanOrEqual(unit.platformEntries.length);
    if (unit.platformEntries.length) {
      expect(platRows.map((el) => el.closest('tr')?.textContent ?? '').join(' ')).toContain(unit.platformEntries[0].platform);
    }
  });

  itPage('平台小卡片与下方树联动：点平台卡片 → 树只看该平台（筛选条「平台筛选」同步），再点一次恢复全部', async () => {
    await renderPage();
    const overview = buildIndustryCountryPlatforms('手机').find((c) => c.countryCode === firstCc)!;
    const pf = overview.platforms.find((p) => !p.isDefault) ?? overview.platforms[0];
    const others = overview.platforms.filter((p) => p.name !== pf.name).map((p) => p.name);
    const card = screen.getByTestId(`country-platform-card-${pf.name}`);
    fireEvent.click(card);
    // 选中态：该平台卡片按下、「全部平台」弹起，筛选条「平台筛选」同步成同一平台
    await waitFor(() => expect(card.getAttribute('aria-pressed')).toBe('true'));
    expect(screen.getByTestId('country-platform-card-all').getAttribute('aria-pressed')).toBe('false');
    await waitFor(() => {
      expect(document.querySelector('.ant-select[aria-label="平台筛选"] .ant-select-selection-item')?.getAttribute('title')).toBe(pf.name);
    });
    // 树自动展开到型号，平台行只剩该平台
    await waitFor(() => {
      expect(document.querySelectorAll('[data-testid="country-platform-row"]').length).toBeGreaterThan(0);
    });
    const rowText = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="country-platform-row"]')).map((el) => el.textContent ?? '');
    expect(rowText.every((t) => t.includes(pf.name))).toBe(true);
    for (const other of others) expect(rowText.some((t) => t.includes(other))).toBe(false);
    // 再点一次：恢复全部平台（筛选条回「全部平台」，树回到默认展开层级——型号收起、平台行随之收起）
    fireEvent.click(card);
    await waitFor(() => expect(screen.getByTestId('country-platform-card-all').getAttribute('aria-pressed')).toBe('true'));
    await waitFor(() => {
      expect(document.querySelector('.ant-select[aria-label="平台筛选"] .ant-select-selection-item')?.getAttribute('title')).toBe('全部平台');
      expect(document.querySelectorAll('[data-testid="country-platform-row"]').length).toBe(0);
    });
  });

  itPage('传播名就地编辑：铅笔 → 输入 → 回车 = upsert 产品树整行 + refreshPack', async () => {
    await renderPage();
    const tree = countryTree();
    // 挑一个型号名在整个树里唯一的型号（编辑按钮按型号名定位）
    const allModels = tree.brands.flatMap((b) => b.children.flatMap((s) => s.children));
    const nameCounts = new Map<string, number>();
    for (const m of allModels) nameCounts.set(m.name, (nameCounts.get(m.name) ?? 0) + 1);
    const model = allModels.find((m) => nameCounts.get(m.name) === 1)!;
    
    const editBtn = await screen.findByRole('button', { name: `编辑传播名 ${model!.name}` });
    fireEvent.click(editBtn);
    const input = await screen.findByTestId('marketing-input');
    fireEvent.change(input, { target: { value: '测试传播名 X1' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(h.writeCalls.length).toBeGreaterThan(0));
    const call = h.writeCalls[0];
    expect(call.table).toBe('产品树');
    expect(call.upserts.length).toBeGreaterThan(0);
    for (const r of call.upserts) {
      expect(r['品牌']).toBe(model.key.split('\u001f')[0]);
      expect(r['型号']).toBe(model.name);
      expect(r['传播名']).toBe('测试传播名 X1');
      expect(r['行ID']).toBeTruthy(); // 整行提交
    }
    expect(refreshPack).toHaveBeenCalled();
  });

  itPage('切国家：换国家后树重建（标题带国家中文名）', async () => {
    await renderPage();
    // 打开国家双层筛选器（与主图同款「地区部 → 国家」），选第二个启用国家的路径
    const second = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[1];
    if (!second) return;
    fireEvent.mouseDown(document.querySelector('[data-testid="coverage-country-box"] .ant-select-selector')!);
    const dropdown = await screen.findByTestId('country-cascader-dropdown', {}, { timeout: 4000 });
    fireEvent.click(within(dropdown).getByText(second.region_name, { exact: true }));
    await waitFor(() => expect(dropdown.querySelectorAll('.ant-cascader-menu').length).toBeGreaterThan(1));
    fireEvent.click(within(dropdown).getByText(second.country_name, { exact: true }));
    await waitFor(() => {
      expect(screen.getByText(`品牌产品树 · ${second.country_name}`)).toBeTruthy();
    });
  });
});

describe('产品覆盖页 · 按产品视角（覆盖矩阵）', () => {
  const matrix = buildCoverageMatrix({ regions: dimRegion, products: dimProduct, channels: dimChannel, facts: factPriceWeekly, linkRows, industry: '手机' });

  itPage('矩阵渲染：格子计数与模型一致，点品牌格出明细', async () => {
    await renderPage();
    await gotoProductView();
    const brand = matrix.rows[0];
    const [cc, cell] = [...brand.cells.entries()][0];
    const target = cellOf(brand.key, cc);
    expect(target.dataset.count).toBe(String(cell.models));
    expect(within(target).getByTestId('coverage-count').textContent).toBe(cell.models.toLocaleString('en-US'));

    fireEvent.click(target);
    // 2026-12-02 Eason：不要 IT 键值——品牌按显示名（Huawei）而不是表里的键（HUAWEI）
    const label = brandLabelOf(brand.name);
    const heading = await screen.findByText((content, el) => el?.tagName === 'H2' && content.includes(label));
    expect(heading.textContent).toContain(label);
    expect(heading.textContent).toContain(dimRegion.find((r) => r.country_code === cc)?.country_name ?? cc);
    const detail = coverageDetail(matrix, brand.key, cc);
    await waitFor(() => {
      expect(detailCount()).toBe(detail.length);
    });
  });

  itPage('「只看没有链接的产品」：明细行数随之过滤再恢复', async () => {
    await renderPage();
    await gotoProductView();
    // 找一个「有无链接产品也有有链接产品」的品牌 × 国家；内置数据若全有链接则跳过
    let scope: { key: string; cc: string; noLink: number; total: number } | null = null;
    for (const b of matrix.rows) {
      for (const [cc] of b.cells) {
        const detail = coverageDetail(matrix, b.key, cc);
        const noLink = detail.filter((u) => (u.cells.get(cc)?.links.length ?? 0) === 0).length;
        if (detail.length > 1 && noLink > 0 && noLink < detail.length) {
          scope = { key: b.key, cc, noLink, total: detail.length };
          break;
        }
      }
      if (scope) break;
    }
    if (!scope) {
      const brand = matrix.rows[0];
      const [cc] = [...brand.cells.entries()][0];
      expect(coverageDetail(matrix, brand.key, cc).every((u) => (u.cells.get(cc)?.links.length ?? 0) > 0)).toBe(true);
      return;
    }
    fireEvent.click(cellOf(scope.key, scope.cc));
    await screen.findByText((content, el) => el?.tagName === 'H2' && content.includes('产品明细'));
    await waitFor(() => {
      expect(detailCount()).toBe(scope!.total);
    });
    const box = screen.getByRole('checkbox', { name: '只看没有链接的产品' });
    fireEvent.click(box);
    await waitFor(() => {
      expect(detailCount()).toBe(scope!.noLink);
    });
    fireEvent.click(box);
    await waitFor(() => {
      expect(detailCount()).toBe(scope!.total);
    });
  });

  itPage('产业 Segmented：切到手机后格子按手机事实行重算', async () => {
    await renderPage();
    await gotoProductView();
    const phoneMatrix = buildCoverageMatrix({ regions: dimRegion, products: dimProduct, channels: dimChannel, facts: factPriceWeekly, linkRows, industry: '手机' });
    const brand = phoneMatrix.rows[0];
    const [cc, cell] = [...brand.cells.entries()][0];
    const seg = screen.getByLabelText('产业');
    const item = within(seg).getByText('手机').closest('.ant-segmented-item');
    expect(item).not.toBeNull();
    fireEvent.click(within(item as HTMLElement).getByRole('radio'));
    const target = await waitFor(() => {
      const el = cellOf(brand.key, cc);
      expect(el.dataset.count).toBe(String(cell.models));
      return el;
    });
    fireEvent.click(target);
    await screen.findByText((content, el) => el?.tagName === 'H2' && content.includes(brandLabelOf(brand.name)));
    expect(detailCount()).toBe(coverageDetail(phoneMatrix, brand.key, cc).length);
  });

  itPage('搜索型号：命中型号行并自动展开祖先链', async () => {
    await renderPage();
    await gotoProductView();
    // 找一个矩阵里的型号（含空格），用去空格大写查询
    const model = matrix.rows.flatMap((b) => b.children.flatMap((s) => s.children)).find((m) => /\s/.test(m.name));
    if (!model) return;
    const brand = matrix.rows.find((b) => b.children.some((s) => s.children.includes(model)))!;
    const series = brand.children.find((s) => s.children.includes(model))!;
    fireEvent.change(screen.getByLabelText('搜索型号'), { target: { value: model.name.toUpperCase().replace(/\s+/g, '  ') } });
    await waitFor(() => {
      const row = document.querySelector<HTMLElement>(`[data-testid="coverage-node"][data-node-key="${CSS.escape(model.key)}"]`);
      expect(row, '命中型号行应可见').not.toBeNull();
      expect(document.querySelector<HTMLElement>(`[data-testid="coverage-node"][data-node-key="${CSS.escape(brand.key)}"]`)).not.toBeNull();
      expect(document.querySelector<HTMLElement>(`[data-testid="coverage-node"][data-node-key="${CSS.escape(series.key)}"]`)).not.toBeNull();
    });
  });
});

describe('产品覆盖页 · 明细表格', () => {
  itPage('国家筛选支持完整国家代码', async () => {
    await renderPage();
    fireEvent.click(within(screen.getByLabelText('查看视角')).getByText('明细表格'));
    const select = await screen.findByRole('combobox', { name: '国家筛选' });
    fireEvent.mouseDown(select);
    fireEvent.change(select, { target: { value: 'my' } });
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /马来西亚/ }));
    await waitFor(() => expect(document.body.textContent).toContain('马来西亚'));
  });
});
