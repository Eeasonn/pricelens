// @vitest-environment jsdom
// 2026-12-04 审计回归：PromoPage 的 C-52 / C-53（主控接手 C 批余项后补）
//  · 甘特里的档数、已配 / 未配筛选、批量下发的「未配」都按当前年份算（此前按全部年份）；
//  · 国家行键盘可达（回车 / 空格打开单国维护抽屉）；
//  · 批量下发：页脚按实际会写入的国家数显示（已有相同档期的计入「跳过」），全是重复时不可写入；
//  · layoutGanttBars / promoTouchesYear 导出为纯函数可直接测。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type { TableRow } from '../../../data/adminApi';

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: vi.fn(() => true) };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    fetchAllRows: vi.fn(async () => ({ total: 0, rows: [], columns: [] })),
    writeRows: vi.fn(async () => ({ results: [], summary: { update: 1, new: 0, unchanged: 0, error: 0 }, backupId: 'BK-M-1' })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
    importFile: vi.fn(),
  };
});

import PromoPage, { layoutGanttBars, promoTouchesYear } from '../PromoPage';
import { dimRegion } from '../../../data';
import { fetchAllRows } from '../../../data/adminApi';
import { countryNameOf } from '../adminUi';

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

const enabled = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort);
const firstCc = enabled[0]?.country_code ?? 'AE';
const secondCc = enabled[1]?.country_code ?? 'AE';

let rows: TableRow[] = [];
beforeEach(() => {
  vi.clearAllMocks();
  rows = [
    { 行ID: 'M0000001', 国家: firstCc, 促销名: '2026 黑五', 开始: '2026-11-20', 结束: '2026-11-30', 关联平台: '' },
    { 行ID: 'M0000002', 国家: firstCc, 促销名: '2027 新年', 开始: '2027-01-01', 结束: '2027-01-05', 关联平台: '' },
    { 行ID: 'M0000003', 国家: firstCc, 促销名: '2026 圣诞', 开始: '2026-12-20', 结束: '2026-12-26', 关联平台: '' },
    { 行ID: 'M0000004', 国家: secondCc, 促销名: '2027 斋月', 开始: '2027-02-18', 结束: '2027-03-19', 关联平台: '' },
    { 行ID: 'M0000005', 国家: firstCc, 促销名: '2026 开学季', 开始: '2026/8/15', 结束: '2026-08-31', 关联平台: '' },
  ];
  vi.mocked(fetchAllRows).mockImplementation(async () => ({ total: rows.length, rows: [...rows], columns: [] }));
});

afterEach(() => cleanup());

const renderPage = async (): Promise<void> => {
  render(
    <AntdApp>
      <PromoPage canEdit />
    </AntdApp>,
  );
  await waitFor(() => expect(screen.getByText('国家（2026 年）')).toBeTruthy());
};

const switchYear = async (y: number): Promise<void> => {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: '年份' }));
  fireEvent.click(await screen.findByTitle(`${y} 年`));
  await waitFor(() => expect(screen.getByText(`国家（${y} 年）`)).toBeTruthy());
};

describe('C-53 · 纯函数', () => {
  it('promoTouchesYear：落在该年内算，跨年档期两年都算，日期不合法不算', () => {
    expect(promoTouchesYear({ 开始: '2026-11-20', 结束: '2026-11-30' }, 2026)).toBe(true);
    expect(promoTouchesYear({ 开始: '2026-11-20', 结束: '2026-11-30' }, 2027)).toBe(false);
    expect(promoTouchesYear({ 开始: '2025-12-26', 结束: '2026-01-05' }, 2025)).toBe(true);
    expect(promoTouchesYear({ 开始: '2025-12-26', 结束: '2026-01-05' }, 2026)).toBe(true);
    expect(promoTouchesYear({ 开始: '', 结束: '' }, 2026)).toBe(false);
    expect(promoTouchesYear({ 开始: '2026-02-30', 结束: '' }, 2026)).toBe(false);
    // 斜杠写法与表里的日期规范化同口径
    expect(promoTouchesYear({ 开始: '2026/8/15', 结束: '2026-08-31' }, 2026)).toBe(true);
  });

  it('layoutGanttBars：重叠档期分到不同子轨，跨年档期钳到年首 / 年尾，日期不合法的行不排', () => {
    const list: TableRow[] = [
      { 行ID: '1', 开始: '2026-11-20', 结束: '2026-11-30' },
      { 行ID: '2', 开始: '2026-11-25', 结束: '2026-12-05' },
      { 行ID: '3', 开始: '2025-12-20', 结束: '2026-01-05' },
      { 行ID: '4', 开始: '', 结束: '' },
      { 行ID: '5', 开始: '2026-03-01', 结束: '2026-03-02' },
    ];
    const { bars, tracks } = layoutGanttBars(list, 2026, new Set(['__x']));
    expect(bars.map((b) => b.row['行ID'])).toEqual(['3', '5', '1', '2']);
    expect(tracks).toBe(2);
    expect(bars[0].leftPct).toBe(0);
    // 5 天不足最小宽 1.8% → 取最小宽（与实现一致）
    expect(bars[0].widthPct).toBeGreaterThanOrEqual(1.8);
    expect(bars[0].widthPct).toBeLessThan(3);
    expect(new Set([bars[2].track, bars[3].track]).size).toBe(2);
    expect(bars.every((b) => b.leftPct + b.widthPct <= 100.0001)).toBe(true);
  });
});

describe('C-52 · 大促页', () => {
  it('甘特里的档数与已配 / 未配筛选按当前年份算', async () => {
    await renderPage();
    // 2026 年：firstCc 3 档（含一条斜杠写法的日期）；secondCc 只有 2027 年的档期 → 未配
    const first = screen.getByTestId(`promo-country-row-${firstCc}`);
    const second = screen.getByTestId(`promo-country-row-${secondCc}`);
    expect(within(first).getByTestId('promo-year-count').textContent).toBe('3 档');
    expect(within(second).getByText('未配')).toBeTruthy();
    expect(first.getAttribute('aria-label')).toBe(`${countryNameOf(firstCc)}，2026 年 3 档，打开档期维护`);

    fireEvent.click(within(screen.getByLabelText('配置状态')).getByText('未配', { selector: '.ant-segmented-item-label' }));
    await waitFor(() => expect(screen.queryByTestId(`promo-country-row-${firstCc}`)).toBeNull());
    expect(screen.getByTestId(`promo-country-row-${secondCc}`)).toBeTruthy();

    // 切到 2027 年：两个国家各 1 档，「未配」筛选下都不该出现
    await switchYear(2027);
    await waitFor(() => expect(screen.queryByTestId(`promo-country-row-${secondCc}`)).toBeNull());
    fireEvent.click(within(screen.getByLabelText('配置状态')).getByText('全部', { selector: '.ant-segmented-item-label' }));
    expect(within(screen.getByTestId(`promo-country-row-${firstCc}`)).getByTestId('promo-year-count').textContent).toBe('1 档');
    expect(within(screen.getByTestId(`promo-country-row-${secondCc}`)).getByTestId('promo-year-count').textContent).toBe('1 档');
  });

  it('国家行键盘可达：回车 / 空格打开单国维护抽屉；行内复选框上的空格不打开抽屉', async () => {
    await renderPage();
    // 先验「不打开」：行内复选框上按空格只勾选，不冒泡到国家行
    const box = within(screen.getByTestId(`promo-country-row-${firstCc}`)).getByRole('checkbox');
    fireEvent.keyDown(box, { key: ' ' });
    expect(screen.queryByPlaceholderText(/输入促销名称/)).toBeNull();

    const second = screen.getByTestId(`promo-country-row-${secondCc}`);
    expect(second.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(second, { key: 'Enter' });
    expect((await screen.findAllByPlaceholderText(/输入促销名称/)).length).toBeGreaterThan(0);
  });

  it('批量下发：页脚按实际会写入的国家数显示，全是重复时不可写入', async () => {
    rows.push({ 行ID: 'M0000009', 国家: firstCc, 促销名: '11.11 大促', 开始: '2026-11-01', 结束: '2026-11-12', 关联平台: '' });
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: /按节日批量配多国/ }));
    const drawer = (await waitFor(() => document.querySelector('.ant-drawer-content') as HTMLElement))!;
    fireEvent.click(within(drawer).getByRole('button', { name: '全选' }));
    expect(within(drawer).getByTestId('promo-batch-count').textContent).toBe(`将写入 ${enabled.length} 个国家到草稿`);
    // 节日模板「双十一」= 11.11 大促 / 当年 11-01 ~ 11-12：firstCc 已有同档期 → 计入跳过
    fireEvent.click(within(drawer).getByRole('button', { name: '双十一 11.11' }));
    expect(within(drawer).getByTestId('promo-batch-count').textContent).toBe(`将写入 ${enabled.length - 1} 个国家到草稿（跳过 1 个已有相同档期）`);
    expect(within(drawer).getByTestId('promo-batch-apply').hasAttribute('disabled')).toBe(false);

    fireEvent.click(within(drawer).getByRole('button', { name: '清空' }));
    fireEvent.click(within(drawer).getByRole('button', { name: countryNameOf(firstCc) }));
    expect(within(drawer).getByTestId('promo-batch-count').textContent).toBe('将写入 0 个国家到草稿（跳过 1 个已有相同档期）');
    expect(within(drawer).getByTestId('promo-batch-apply').hasAttribute('disabled')).toBe(true);
  });
});
