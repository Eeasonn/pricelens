// ============================================================
// 数据管理台 · 国家产业默认呈现页（2026-12-07 Item 6）单元测试
// @vitest-environment jsdom
// ============================================================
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
    writeRows: vi.fn(async () => ({ results: [], summary: { update: 1, new: 1, unchanged: 0, error: 0 }, backupId: 'BK-DP-1' })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
  };
});

import DefaultPresentationPage, {
  computeAutoInitPresentation,
  ownSpecKeyOfRow,
} from '../DefaultPresentationPage';
import { ADMIN_INDUSTRY_ENTRIES, DEFAULT_ADMIN_INDUSTRY_CODE } from '../adminIndustries';
import { dimProduct, dimRegion } from '../../../data';
import { fetchAllRows, refreshPack, writeRows } from '../../../data/adminApi';
import { isServiceMode } from '../../../data/serviceMode';
import { INDUSTRY_LABELS } from '../../../dataModel/scope';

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

const firstCc = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]?.country_code ?? 'AE';
const firstInd =
  ADMIN_INDUSTRY_ENTRIES.find(([code]) => dimProduct.some((p) => p.is_own && p.industry === code && p.countries.includes(firstCc)))?.[0] ??
  DEFAULT_ADMIN_INDUSTRY_CODE;
const firstIndZh = INDUSTRY_LABELS[firstInd] ?? '手机';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(isServiceMode).mockReturnValue(true);
  vi.mocked(refreshPack).mockResolvedValue({ ok: true, reason: null });
});

afterEach(() => {
  cleanup();
});

describe('computeAutoInitPresentation · 按规则一键初始化算法', () => {
  it('按华为系列聚合生成多系列默认组，组序 1..N 递增且不含默认竞品列', () => {
    const rows = computeAutoInitPresentation('RU', 'phone');
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.map((r) => r['组序'])).toEqual(rows.map((_, i) => String(i + 1)));
    for (const r of rows) {
      expect(r['国家编码']).toBe('RU');
      expect(r['产业']).toBe('手机');
      expect(r['主品牌']).toBe('HUAWEI');
      expect(r['主型号'].trim()).not.toBe('');
      expect(ownSpecKeyOfRow(r)).toContain(r['主型号']);
      expect('默认竞品' in r).toBe(false);
    }
    // 同一华为系列只出现一次
    const seriesNotes = rows.map((r) => r['备注']);
    expect(new Set(seriesNotes).size).toBe(seriesNotes.length);
  });

  it('支持不带国家（国家编码为空）生成产业默认呈现', () => {
    const rows = computeAutoInitPresentation('', 'phone');
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.every((r) => r['国家编码'] === '' && r['产业'] === '手机')).toBe(true);
  });
});

describe('DefaultPresentationPage · 国家产业默认呈现管理台页', () => {
  const firstOwnList = dimProduct.filter((p) => p.is_own && p.industry === firstInd && p.countries.includes(firstCc));
  const own1 = firstOwnList[0];
  const own2 = firstOwnList.find((p) => p.model_id !== own1?.model_id) ?? own1;
  const sampleRows: TableRow[] = [
    {
      行ID: 'DP000001',
      国家编码: firstCc,
      产业: firstIndZh,
      组序: '1',
      主品牌: own1?.brand ?? 'HUAWEI',
      主型号: own1?.model_name ?? 'Mate XT',
      主配置1: own1?.cat1 ?? '16+1TB',
      主配置2: own1?.cat2 ?? '',
      主配置3: own1?.cat3 ?? '',
      主配置4: '',
      备注: '首推折叠旗舰',
    },
    {
      行ID: 'V0000002',
      国家编码: firstCc,
      产业: firstIndZh,
      组序: '2',
      主品牌: own2?.brand ?? 'HUAWEI',
      主型号: own2?.model_name ?? 'Pura 80 Ultra',
      主配置1: own2?.cat1 ?? '16+512GB',
      主配置2: own2?.cat2 ?? '',
      主配置3: own2?.cat3 ?? '',
      主配置4: '',
      备注: '主推影像旗舰',
    },
    {
      行ID: 'V0000003',
      国家编码: '',
      产业: firstIndZh,
      组序: '1',
      主品牌: own1?.brand ?? 'HUAWEI',
      主型号: own1?.model_name ?? 'Mate XT',
      主配置1: own1?.cat1 ?? '16+1TB',
      主配置2: own1?.cat2 ?? '',
      主配置3: own1?.cat3 ?? '',
      主配置4: '',
      备注: '全产业默认旗舰',
    },
    {
      行ID: 'V0000099',
      国家编码: 'XX_OTHER',
      产业: '手机',
      组序: '1',
      主品牌: 'HUAWEI',
      主型号: 'Other Model',
      主配置1: '8+256GB',
      主配置2: '',
      主配置3: '',
      主配置4: '',
      备注: '他国记录',
    },
  ];

  it('加载「国家产业默认呈现」并按组序升序展示当前国家 × 产业记录', async () => {
    vi.mocked(fetchAllRows).mockResolvedValue({ total: sampleRows.length, rows: sampleRows, columns: [] });
    render(
      <AntdApp>
        <DefaultPresentationPage canEdit />
      </AntdApp>,
    );

    expect(await screen.findByTestId('default-presentation-page')).toBeTruthy();
    await waitFor(() => expect(fetchAllRows).toHaveBeenCalledWith('国家产业默认呈现'));
    await waitFor(() => expect(screen.getByText('首推折叠旗舰')).toBeTruthy());
    expect(screen.getByText('主推影像旗舰')).toBeTruthy();
    expect(screen.getAllByTestId('defaults-auto-competitors').length).toBe(2);
    expect(screen.queryByText('他国记录')).toBeNull();

    // 切换至「产业默认（不带国家）」显示国家编码为空的记录
    fireEvent.click(screen.getByText('产业默认（不带国家）'));
    await waitFor(() => expect(screen.getByText('全产业默认旗舰')).toBeTruthy());
    expect(screen.queryByText('首推折叠旗舰')).toBeNull();
  });

  it('支持组序上移 / 下移重排并触发 DirtyBar 保存与刷新数据包', async () => {
    vi.mocked(fetchAllRows).mockResolvedValue({ total: sampleRows.length, rows: sampleRows, columns: [] });
    render(
      <AntdApp>
        <DefaultPresentationPage canEdit />
      </AntdApp>,
    );

    await waitFor(() => expect(screen.getByText('主推影像旗舰')).toBeTruthy());

    // 将第 2 行「主推影像旗舰」上移到组序 1
    const upButtons = screen.getAllByRole('button', { name: '上移' });
    expect((upButtons[0] as HTMLButtonElement).disabled).toBe(true);
    expect((upButtons[1] as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(upButtons[1]);

    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    expect(dirtyBar.textContent).toContain('待保存 2 处');
    expect(screen.getAllByText('待保存').length).toBeGreaterThanOrEqual(1);
    fireEvent.click(within(dirtyBar).getByRole('button', { name: /保\s*存/ }));

    await waitFor(() => expect(writeRows).toHaveBeenCalledTimes(1));
    const [tableName, ops] = vi.mocked(writeRows).mock.calls[0];
    expect(tableName).toBe('国家产业默认呈现');
    expect(ops.length).toBeGreaterThanOrEqual(2);
    expect(refreshPack).toHaveBeenCalledTimes(1);
  });

  it('点击「按规则一键初始化本国本产业」生成草稿，支持 + 添加默认组与删除操作', async () => {
    vi.mocked(fetchAllRows).mockResolvedValue({ total: sampleRows.length, rows: sampleRows, columns: [] });
    render(
      <AntdApp>
        <DefaultPresentationPage canEdit />
      </AntdApp>,
    );

    await waitFor(() => expect(screen.getByText('首推折叠旗舰')).toBeTruthy());

    const initBtn = screen.getByTestId('defaults-auto-init-btn');
    fireEvent.click(initBtn);

    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    expect(dirtyBar).toBeTruthy();

    // 追加空默认组后可删除
    fireEvent.click(screen.getByTestId('defaults-add-group-btn'));
    const delButtons = screen.getAllByRole('button', { name: '删除' });
    expect(delButtons.length).toBeGreaterThan(0);
    fireEvent.click(delButtons[delButtons.length - 1]);
  });

  it('静态只读或无编辑权限时不展示编辑按钮并显示只读标签', async () => {
    vi.mocked(isServiceMode).mockReturnValue(false);
    vi.mocked(fetchAllRows).mockResolvedValue({ total: sampleRows.length, rows: sampleRows, columns: [] });
    render(
      <AntdApp>
        <DefaultPresentationPage canEdit />
      </AntdApp>,
    );

    await waitFor(() => expect(screen.getByText('首推折叠旗舰')).toBeTruthy());
    expect(screen.getByText('只读查看')).toBeTruthy();
    expect(screen.queryByTestId('defaults-auto-init-btn')).toBeNull();
    expect(screen.queryByTestId('defaults-add-group-btn')).toBeNull();
    expect(screen.queryByRole('button', { name: '上移' })).toBeNull();
    expect(screen.queryByRole('button', { name: '删除' })).toBeNull();
  });
});
