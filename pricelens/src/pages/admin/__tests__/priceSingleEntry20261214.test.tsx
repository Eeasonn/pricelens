// @vitest-environment jsdom
// 2026-12-14 单条价格录入引导弹窗 + 行内全枚举可选回归测试（Eason Item 5）：
//  a) 点击 add-row 弹出 price-add-modal，清晰区分「必填信息（*）」与「选填信息（选填）」，自动预填周/周三/国家/默认平台/汇率；
//  b) 输入全新型号即时呈现软蓝引导框，内置「所属系列（选填，留空 = 不指定系列）」与「传播名（选填）」，无需先报错再弹窗；
//  c) 成交价等必填项为空时就地拦截并提示，不调用 writeRows；
//  d) 填完价格点「保存并入库」一次性携带 新增型号=是 / 系列 / 传播名 / 新增配置=是 写入看板价格表并刷新看板，同时支持「加入草稿」；
//  e) 切产业到 PC 时「配置1 *」移入必填区并强校验；切到音频时隐藏配置与制式；切周次自动联动周三采集日期；新国家 / 新平台内联引导；
//  f) 行内编辑升级：表头必填列标 data-required="true" 且不污染 textContent；改国家同步回填汇率；改周自动联动采集日期；是否套装 / 网络制式 / 配置1 / 配置2 可选。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { DISPLAY_PRICE_COLUMNS, DISPLAY_PRICE_TABLE, type QueryParams, type TableRow } from '../../../data/adminApi';
import { dimFx, dimRegion, dimTime } from '../../../data';

const h = vi.hoisted(() => ({
  rows: [] as TableRow[],
  writeRows: vi.fn(),
  refreshPack: vi.fn(),
}));

if (typeof window !== 'undefined' && !window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: () => true };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    queryTable: vi.fn(async (table: string, _params: QueryParams = {}) => ({
      total: table === actual.DISPLAY_PRICE_TABLE ? h.rows.length : 0,
      rows: table === actual.DISPLAY_PRICE_TABLE ? h.rows : [],
      columns: actual.DISPLAY_PRICE_COLUMNS,
    })),
    fetchAllRows: vi.fn(async (table: string) => ({
      total: table === actual.DISPLAY_PRICE_TABLE ? h.rows.length : 0,
      rows: table === actual.DISPLAY_PRICE_TABLE ? h.rows : [],
      columns: actual.DISPLAY_PRICE_COLUMNS,
    })),
    fetchCleanCheck: vi.fn(async () => ({
      total: 0,
      counts: {},
      issues: [],
      config: { ...actual.DEFAULT_CLEAN_CONFIG },
      defaults: { ...actual.DEFAULT_CLEAN_CONFIG },
    })),
    fetchRawCommitStatus: vi.fn(async () => ({
      rawRows: 0,
      displayRows: h.rows.length,
      hasPendingRawCommit: false,
      preview: {
        rawRows: 0,
        dashboardRows: h.rows.length,
        collapsedVersions: 0,
        manualTrusted: 0,
        willInsert: 0,
        willUpdate: 0,
        willRemoveOnReplace: 0,
      },
    })),
    writeRows: (...args: unknown[]) => h.writeRows(...args),
    refreshPack: (...args: unknown[]) => h.refreshPack(...args),
  };
});

vi.mock('../../../components/PageHeader', () => ({ default: () => null }));

import PriceDetailPage, { isoWeekOfDate, isoWeekWednesday, type PriceFilters } from '../PriceDetailPage';

const sampleRow = (extra: TableRow = {}): TableRow => ({
  ...Object.fromEntries(DISPLAY_PRICE_COLUMNS.map((c) => [c, ''])),
  行ID: 'D0000001',
  周: '2026W48',
  采集日期: '2026-11-25',
  国家编码: 'RU',
  国家名: 'R国',
  区域: '欧亚',
  币种: 'RUB',
  '汇率(本币/美元)': '90',
  产业: '手机',
  品牌: 'HUAWEI',
  型号: 'Mate XT',
  配置1: '16+512GB',
  平台: 'OZON',
  平台成交价: '189990',
  是否套装: '否',
  ...extra,
});

function renderPage(initialFilters: PriceFilters = {}) {
  function Host() {
    const [filters, setFilters] = useState<PriceFilters>(initialFilters);
    return <PriceDetailPage canEdit filters={filters} onFiltersChange={setFilters} />;
  }
  return render(
    <AntdApp>
      <Host />
    </AntdApp>,
  );
}

const openSelectAndPick = async (selectRoot: HTMLElement, optionText: string): Promise<void> => {
  const selector = selectRoot.querySelector('.ant-select-selector') ?? selectRoot;
  fireEvent.mouseDown(selector);
  const opt = await waitFor(() => {
    const items = [...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')];
    const hit = items.find((el) => el.textContent?.trim() === optionText);
    if (!hit) throw new Error(`未找到选项 ${optionText}`);
    return hit as HTMLElement;
  });
  fireEvent.click(opt);
};

beforeEach(() => {
  vi.clearAllMocks();
  h.rows = [sampleRow()];
  h.writeRows.mockResolvedValue({
    results: [{ line: 1, rowId: 'D0000099', status: 'new', reasons: [], suggestions: [] }],
    summary: { update: 0, new: 1, unchanged: 0, error: 0 },
    backupId: 'BK-SINGLE-1',
  });
  h.refreshPack.mockResolvedValue({ ok: true, reason: null });
  window.history.replaceState(null, '', '/?p=config&s=price');
  if (!Element.prototype.scrollIntoView) (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('2026-12-14 · 单条价格录入引导弹窗与行内全选项可控', () => {
  it('ISO 周 ↔ 采集日期双向工具口径准确（优先读 dimTime，跨年边界精确）', () => {
    expect(isoWeekWednesday('2026W50')).toBe('2026-12-09');
    expect(isoWeekOfDate('2026-12-09')).toBe('2026W50');
    expect(isoWeekWednesday('2026W48')).toBe('2026-11-25');
    expect(isoWeekOfDate('2026-11-25')).toBe('2026W48');
    expect(isoWeekWednesday('2025W53')).toBeNull();
  });

  it('(a) 点击 add-row 打开 price-add-modal，明确区分必填(*)与选填，并按筛选/维表自动预填周/周三/国家/默认平台/汇率', async () => {
    const saReg = dimRegion.find((r) => r.country_code === 'SA')!;
    const latestTime = [...dimTime].sort((a, b) => b.week_id.localeCompare(a.week_id))[0]!;
    const latestWeek = `${latestTime.week_id.slice(0, 4)}W${latestTime.week_id.slice(4)}`;
    const sarFx = [...dimFx].filter((f) => f.currency === saReg.currency && f.per_usd > 0).sort((a, b) => b.month_id.localeCompare(a.month_id))[0]!;

    renderPage({ 国家编码: 'SA', 产业: '手机' });
    await screen.findByText('Mate XT');

    fireEvent.click(screen.getByTestId('add-row'));
    const modal = await screen.findByTestId('price-add-modal');

    // 清晰区分必填与选填两大区块
    const reqSec = within(modal).getByTestId('price-add-required-section');
    const optSec = within(modal).getByTestId('price-add-optional-section');
    expect(reqSec.textContent).toContain('必填信息');
    expect(reqSec.textContent).toContain('*');
    expect(optSec.textContent).toContain('选填信息');
    expect(optSec.textContent).toContain('选填');

    // 自动预填：国家=SA、默认平台、最新周与对应周三、最新汇率
    expect((within(modal).getByTestId('price-add-country') as HTMLInputElement).value).toBe('SA');
    expect((within(modal).getByTestId('price-add-platform') as HTMLInputElement).value).toBe(saReg.default_platform ?? '');
    expect((within(modal).getByTestId('price-add-week') as HTMLInputElement).value).toBe(latestWeek);
    expect((within(modal).getByTestId('price-add-date') as HTMLInputElement).value).toBe(latestTime.week_wed_date);
    expect((within(modal).getByTestId('price-add-fx') as HTMLInputElement).value).toBe(String(sarFx.per_usd));
  });

  it('(b)(c)(d) 输入全新型号即时展示内联所属系列框；空成交价就地拦截不调 writeRows；填价后点「保存并入库」单次原子提交', async () => {
    renderPage({ 国家编码: 'SA', 产业: '手机' });
    await screen.findByText('Mate XT');

    fireEvent.click(screen.getByTestId('add-row'));
    const modal = await screen.findByTestId('price-add-modal');

    // 填品牌 APPLE + 全新型号 test → 无需报错即刻出现内联新型号引导框
    fireEvent.change(within(modal).getByTestId('price-add-brand'), { target: { value: 'APPLE' } });
    const modelInput = within(modal).getByLabelText('型号') as HTMLInputElement;
    fireEvent.change(modelInput, { target: { value: 'test' } });

    const newModelBox = await within(modal).findByTestId('price-add-new-model-box');
    expect(newModelBox.textContent).toContain('检测到新型号「APPLE test」，保存时将同步写入产品树');
    expect(newModelBox.textContent).toContain('所属系列（选填，留空 = 不指定系列）');
    const seriesInput = within(newModelBox).getByTestId('price-add-series') as HTMLInputElement;
    expect(seriesInput).toBeTruthy();

    // 清空系列验证留空=不指定系列，同时填传播名
    fireEvent.change(seriesInput, { target: { value: '' } });
    fireEvent.change(within(newModelBox).getByTestId('price-add-marketing-name'), { target: { value: 'Apple Test Special' } });

    // (c) 成交价为空时点击「保存并入库」→ 就地标红报错且不发请求
    fireEvent.click(screen.getByTestId('price-add-save-btn'));
    const errAlert = await within(modal).findByTestId('price-add-error');
    expect(errAlert.textContent).toContain('平台成交价');
    expect(h.writeRows).not.toHaveBeenCalled();

    // (d) 填入成交价 → 实时计算折合美元预览，点「保存并入库」一次 writeRows 原子带出 新增型号/系列/传播名/新增配置
    fireEvent.change(within(modal).getByTestId('price-add-fx'), { target: { value: '3.75' } });
    fireEvent.change(within(modal).getByTestId('price-add-price'), { target: { value: '3750' } });
    expect(within(modal).getByTestId('price-add-usd-preview').textContent).toContain('$1,000.00');

    fireEvent.click(screen.getByTestId('price-add-save-btn'));
    await waitFor(() => expect(h.writeRows).toHaveBeenCalledTimes(1));

    const [table, upserts, deletes] = h.writeRows.mock.calls[0] as [string, TableRow[], string[], string];
    expect(table).toBe(DISPLAY_PRICE_TABLE);
    expect(deletes).toEqual([]);
    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toMatchObject({
      国家编码: 'SA',
      产业: '手机',
      品牌: 'APPLE',
      型号: 'test',
      平台成交价: '3750',
      '汇率(本币/美元)': '3.75',
      '平台成交价(美元)': '1000.00',
      新增型号: '是',
      系列: '',
      传播名: 'Apple Test Special',
      新增配置: '是',
    });
    expect(h.refreshPack).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId('price-add-modal')).toBeNull());
  });

  it('单条新增已保存但看板刷新失败：warning 披露原因，不宣称已刷新看板', async () => {
    renderPage({ 国家编码: 'RU', 产业: '手机' });
    await screen.findByText('Mate XT');
    fireEvent.click(screen.getByTestId('add-row'));
    const modal = await screen.findByTestId('price-add-modal');
    fireEvent.change(within(modal).getByTestId('price-add-brand'), { target: { value: 'HUAWEI' } });
    fireEvent.change(within(modal).getByLabelText('型号'), { target: { value: 'Mate XT' } });
    fireEvent.change(within(modal).getByTestId('price-add-price'), { target: { value: '189990' } });
    h.refreshPack.mockResolvedValue({ ok: false, reason: '看板构建失败' });
    fireEvent.click(screen.getByTestId('price-add-save-btn'));
    await waitFor(() => expect(h.refreshPack).toHaveBeenCalledTimes(1));
    expect(document.body.textContent).toContain('看板构建失败');
    expect(document.body.textContent).toContain('已保存，备份编号');
    expect(document.body.textContent).not.toContain('已保存并刷新看板');
  });

  it('(e) 切产业到 PC 时「配置2 *（处理器）」进必填区并强校验；切到音频隐藏存储/制式配置并保留配置5；切换周次自动同步周三采集日期；支持新国家/新平台引导', async () => {
    renderPage({ 国家编码: 'SA', 产业: '手机' });
    await screen.findByText('Mate XT');

    fireEvent.click(screen.getByTestId('add-row'));
    const modal = await screen.findByTestId('price-add-modal');
    const indSelect = within(modal).getByTestId('price-add-industry');

    // 切产业 → PC：配置2（处理器）移入必填区，配置1（内存+存储）在选填区
    await openSelectAndPick(indSelect, 'PC');
    const reqSec = within(modal).getByTestId('price-add-required-section');
    expect(within(reqSec).getByTestId('price-add-cfg2')).toBeTruthy();

    // 填好品牌/型号/成交价但留空 PC 配置2 → 拦截保存
    fireEvent.change(within(modal).getByTestId('price-add-brand'), { target: { value: 'HUAWEI' } });
    fireEvent.change(within(modal).getByLabelText('型号'), { target: { value: 'MateBook Test X' } });
    fireEvent.change(within(modal).getByTestId('price-add-price'), { target: { value: '4500' } });
    fireEvent.click(screen.getByTestId('price-add-save-btn'));
    expect((await within(modal).findByTestId('price-add-error')).textContent).toContain('配置2');
    expect(h.writeRows).not.toHaveBeenCalled();

    // 切产业 → 音频：隐藏存储/制式输入，开放可选特殊颜色配置5并给出清晰说明
    await openSelectAndPick(indSelect, '音频');
    expect(within(modal).queryByTestId('price-add-cfg1')).toBeNull();
    expect(within(modal).queryByTestId('price-add-cfg2')).toBeNull();
    expect(within(modal).queryByTestId('price-add-cfg3')).toBeNull();
    expect(within(modal).getByTestId('price-add-cfg5')).toBeTruthy();
    expect(within(modal).getByTestId('price-add-no-config-note').textContent).toContain('音频/IoT 默认无需填写存储与制式配置');

    // 切换周次 → 自动联动对应周三采集日期
    fireEvent.change(within(modal).getByTestId('price-add-week'), { target: { value: '2026W47' } });
    expect((within(modal).getByTestId('price-add-date') as HTMLInputElement).value).toBe('2026-11-18');

    // 输入新国家编码 + 新平台 → 出现内联新国家补全行与新平台提示
    fireEvent.change(within(modal).getByTestId('price-add-country'), { target: { value: 'ZZ' } });
    const newCcBox = await within(modal).findByTestId('price-add-new-country-box');
    fireEvent.change(within(newCcBox).getByTestId('price-add-new-country-name'), { target: { value: '测试国' } });
    fireEvent.change(within(newCcBox).getByTestId('price-add-new-country-currency'), { target: { value: 'ZZD' } });
    await openSelectAndPick(within(newCcBox).getByTestId('price-add-new-country-region'), '拉美');
    fireEvent.change(within(modal).getByTestId('price-add-platform'), { target: { value: 'SuperNewMall' } });
    expect(within(modal).getByTestId('price-add-new-platform-hint').textContent).toContain('将同步登记为新平台');

    // 点「加入草稿」→ 写入本地 draft（不立刻调 writeRows）并附带全部建档标记
    fireEvent.click(screen.getByTestId('price-add-draft-btn'));
    await waitFor(() => expect(screen.queryByTestId('price-add-modal')).toBeNull());
    expect(h.writeRows).not.toHaveBeenCalled();
    expect(await screen.findByTestId('admin-dirty-bar')).toBeTruthy();

    // 在表格点保存 → 一次性携带 新增国家/新增平台/新增型号/区域=拉美 写入
    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: /保\s*存/ }));
    await waitFor(() => expect(h.writeRows).toHaveBeenCalledTimes(1));
    const upserts = h.writeRows.mock.calls[0][1] as TableRow[];
    expect(upserts[0]).toMatchObject({
      周: '2026W47',
      采集日期: '2026-11-18',
      国家编码: 'ZZ',
      国家名: '测试国',
      区域: '拉美',
      币种: 'ZZD',
      新增国家: '是',
      平台: 'SuperNewMall',
      新增平台: '是',
      新增型号: '是',
    });
  });

  it('(f) 表格必填列带 data-required 标记且保留纯净表头文本；行内改国家同步回填汇率、改周同步采集日期、是否套装/配置1 可下拉选择', async () => {
    renderPage();
    await screen.findByText('Mate XT');

    // 表头必填标识：视觉用 ::after，不破坏 th.textContent 精确值
    const ths = [...document.querySelectorAll('.ant-table-thead th')];
    const reqHeaders = ths.filter((th) => th.querySelector('[data-required="true"]')).map((th) => th.textContent);
    expect(reqHeaders).toEqual(expect.arrayContaining(['周', '国家', '品牌', '型号', '平台', '平台成交价', '采集日期', '产业', '汇率(本币/美元)']));

    const tr = document.querySelector('tr[data-row-key="D0000001"]') as HTMLElement;

    // 1) 行内修改国家编码 RU → SA：同步更新 国家名 / 币种 / 汇率(本币/美元)
    const saReg = dimRegion.find((r) => r.country_code === 'SA')!;
    const sarFx = [...dimFx].filter((f) => f.currency === saReg.currency && f.per_usd > 0).sort((a, b) => b.month_id.localeCompare(a.month_id))[0]!;
    fireEvent.doubleClick(within(tr).getByRole('button', { name: /^国家编码：/ }));
    const ccInput = within(tr).getByLabelText('国家编码') as HTMLInputElement;
    fireEvent.change(ccInput, { target: { value: 'SA' } });
    fireEvent.keyDown(ccInput, { key: 'Enter' });
    await waitFor(() => {
      expect(within(tr).getByRole('button', { name: new RegExp(`^汇率\\(本币/美元\\)：${sarFx.per_usd}`) })).toBeTruthy();
    });

    // 2) 行内修改周 2026W48 → 2026W50：同步更新采集日期为 2026-12-09
    fireEvent.doubleClick(within(tr).getByRole('button', { name: /^周：/ }));
    const wkInput = within(tr).getByLabelText('周') as HTMLInputElement;
    fireEvent.change(wkInput, { target: { value: '2026W50' } });
    fireEvent.keyDown(wkInput, { key: 'Enter' });
    await waitFor(() => {
      expect(within(tr).getByRole('button', { name: /^采集日期：2026-12-09/ })).toBeTruthy();
    });

    // 3) 行内「是否套装」进入 Select 可选状态
    fireEvent.doubleClick(within(tr).getByRole('button', { name: /^是否套装：/ }));
    expect(tr.querySelector('.ant-select[aria-label="是否套装"]')).toBeTruthy();

    // 4) 行内「配置1」进入 AutoComplete 可选状态
    fireEvent.doubleClick(within(tr).getByRole('button', { name: /^配置1：/ }));
    expect(within(tr).getByLabelText('配置1')).toBeTruthy();
  });

  it('(g) 选中一行后点「新增一行（复制选中行）」预填该行字段并留空成交价；平板/穿戴在弹窗与行内均提供完整枚举下拉', async () => {
    h.rows = [
      sampleRow({
        行ID: 'D0000002',
        产业: '平板',
        品牌: 'HUAWEI',
        型号: 'MatePad Pro 13.2',
        配置1: '12+256GB',
        配置2: '柔光屏',
        配置3: 'WiFi',
        平台成交价: '59990',
      }),
    ];
    renderPage();
    await screen.findByText('MatePad Pro 13.2');

    // 行内：平板的 配置2（屏幕版本）与 配置3（网络制式）均为可下拉 Select
    const tr = document.querySelector('tr[data-row-key="D0000002"]') as HTMLElement;
    fireEvent.doubleClick(within(tr).getByRole('button', { name: /^配置2：/ }));
    expect(tr.querySelector('.ant-select[aria-label="配置2"]')).toBeTruthy();
    fireEvent.blur(tr.querySelector('.ant-select[aria-label="配置2"] input')!);
    fireEvent.doubleClick(within(tr).getByRole('button', { name: /^配置3：/ }));
    expect(tr.querySelector('.ant-select[aria-label="配置3"]')).toBeTruthy();
    fireEvent.blur(tr.querySelector('.ant-select[aria-label="配置3"] input')!);

    // 单击该行选中 → 按钮文案变为「新增一行（复制选中行）」→ 点开弹窗预填全部非价格字段并留空成交价
    fireEvent.click(tr);
    await waitFor(() => expect(screen.getByTestId('add-row').textContent).toBe('新增一行（复制选中行）'));
    fireEvent.click(screen.getByTestId('add-row'));

    const modal = await screen.findByTestId('price-add-modal');
    expect((within(modal).getByTestId('price-add-brand') as HTMLInputElement).value).toBe('HUAWEI');
    expect((within(modal).getByLabelText('型号') as HTMLInputElement).value).toBe('MatePad Pro 13.2');
    expect((within(modal).getByTestId('price-add-cfg1') as HTMLInputElement).value).toBe('12+256GB');
    expect((within(modal).getByTestId('price-add-price') as HTMLInputElement).value).toBe('');
    expect(within(modal).getByTestId('price-add-cfg2')).toBeTruthy();
    expect(within(modal).getByTestId('price-add-cfg3')).toBeTruthy();

    // 切到穿戴 → 显示配置2（网络制式）、配置3（材质）、配置5（特殊颜色）
    await openSelectAndPick(within(modal).getByTestId('price-add-industry'), '穿戴');
    expect(within(modal).getByTestId('price-add-cfg2')).toBeTruthy();
    expect(within(modal).getByTestId('price-add-cfg3')).toBeTruthy();
    expect(within(modal).getByTestId('price-add-cfg5')).toBeTruthy();
  });
});
