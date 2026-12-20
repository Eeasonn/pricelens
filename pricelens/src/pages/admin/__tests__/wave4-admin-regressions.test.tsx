// Wave 4 回归：SalesDetailPage 周归一与 page>1 保草稿 / BrandOrderPage 脏态免疫刷新 / ImportExportPage replace 仅删提交
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type { QueryParams, TableRow } from '../../../data/adminApi';

const h = vi.hoisted(() => ({
  serviceMode: true,
}));

vi.mock('../../../data/serviceMode', async (orig) => ({
  ...(await orig<typeof import('../../../data/serviceMode')>()),
  isServiceMode: vi.fn(() => h.serviceMode),
}));

vi.mock('../../../access/role', async (orig) => ({
  ...(await orig<typeof import('../../../access/role')>()),
  useRole: vi.fn(() => 'admin'),
  canEditConfig: vi.fn(() => true),
  canRestoreBackups: vi.fn(() => true),
  isStaticReadOnly: vi.fn(() => false),
}));

vi.mock('../../../data/adminApi', async (orig) => ({
  ...(await orig<typeof import('../../../data/adminApi')>()),
  queryTable: vi.fn(),
  fetchAllRows: vi.fn(),
  writeRows: vi.fn(async () => ({ results: [], summary: { update: 1, new: 0, unchanged: 0, error: 0 }, backupId: 'BK-W4' })),
  refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
  importFile: vi.fn(),
}));

import SalesDetailPage from '../SalesDetailPage';
import BrandOrderPage from '../BrandOrderPage';
import { ImportPanel } from '../ImportExportPage';
import { dimProduct, dimRegion, dimTime, factSalesWeekly } from '../../../data';
import { fetchAllRows, importFile, queryTable, refreshPack, writeRows } from '../../../data/adminApi';
import { CONFIG_CHANGED_EVENT } from '../../../state/lplKeys';
import { brandLabelOf } from '../../../components/BrandMark';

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
const compBrands = [...new Set(dimProduct.filter((p) => !p.is_own && p.industry === 'phone').map((p) => p.brand))].sort();

beforeEach(() => {
  vi.clearAllMocks();
  h.serviceMode = true;
  vi.mocked(refreshPack).mockResolvedValue({ ok: true, reason: null });
});

afterEach(() => {
  cleanup();
});

describe('Wave 4 · SalesDetailPage 回归（P0-4）', () => {
  it('周次下拉去重归一化为 YYYYWww，按 2026W48 筛选时 summaryStats 正确命中 factSalesWeekly 的 YYYYWW', async () => {
    const origTime = [...dimTime];
    const origSales = [...factSalesWeekly];
    const sampleProd = dimProduct.find((p) => p.industry === 'phone')!;
    expect(sampleProd).toBeTruthy();
    dimTime.splice(
      0,
      dimTime.length,
      { week_id: '202648', week_wed_date: '2026-11-25', week_start_date: '2026-11-23', month_id: '202611', quarter_id: '2026Q4' },
      { week_id: '2026W48', week_wed_date: '2026-11-25', week_start_date: '2026-11-23', month_id: '202611', quarter_id: '2026Q4' },
    );
    factSalesWeekly.splice(0, factSalesWeekly.length, {
      week_id: '202648',
      country_code: firstCc,
      model_id: sampleProd.model_id,
      cat1: sampleProd.cat1 || '12+512GB',
      cat2: sampleProd.cat2 || '',
      qty: 4321,
      psiType: 'PSI',
    });

    // 返回满页 50 行且 total=100，确保 summaryStats 走 factSalesWeekly 全量聚合分支（验证 YYYYWww -> YYYYWW 转换）
    vi.mocked(queryTable).mockResolvedValue({
      total: 100,
      rows: Array.from({ length: 50 }, (_, idx) => ({
        行ID: `S${String(idx + 1).padStart(7, '0')}`,
        周: '2026W48',
        国家: firstCc,
        产业: '手机',
        品牌: sampleProd.brand,
        型号: sampleProd.model_name,
        配置1: sampleProd.cat1 || '12+512GB',
        配置2: '',
        配置3: '',
        配置4: '',
        销量: '10',
        来源: 'PSI',
      })),
      columns: ['行ID', '周', '国家', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '销量', '来源'],
    });

    try {
      render(
        <AntdApp>
          <SalesDetailPage canEdit />
        </AntdApp>,
      );
      await screen.findAllByText(sampleProd.model_name);

      const weekCombo = screen.getByRole('combobox', { name: '周次筛选' });
      fireEvent.mouseDown(weekCombo);
      const opts = await waitFor(() => {
        const list = Array.from(document.querySelectorAll('.ant-select-dropdown .ant-select-item-option'));
        expect(list.length).toBeGreaterThan(0);
        return list;
      });
      // 202648 与 2026W48 合并为唯一 2026W48 选项
      const w48Opts = opts.filter((el) => (el.textContent ?? '').includes('2026W48'));
      expect(w48Opts.length).toBe(1);
      expect(opts.some((el) => (el.textContent ?? '').trim() === '202648')).toBe(false);

      fireEvent.click(w48Opts[0]);
      // 命中 factSalesWeekly（week_id='202648', qty=4321）而不是仅汇总当前页的 10
      await waitFor(() => expect(screen.getByTestId('sales-stat-qty').textContent).toContain('4,321'));
      expect(screen.getByTestId('sales-stat-weeks').textContent).toContain('1');
    } finally {
      dimTime.splice(0, dimTime.length, ...origTime);
      factSalesWeekly.splice(0, factSalesWeekly.length, ...origSales);
    }
  });

  it('翻到第 2 页后新增行，不触发重拉也不清空未保存的新增草稿', async () => {
    const mkRow = (idx: number): TableRow => ({
      行ID: `S${String(idx).padStart(7, '0')}`,
      周: '2026W48',
      国家: firstCc,
      产业: '手机',
      品牌: 'HUAWEI',
      型号: `Model-${idx}`,
      配置1: '12+512GB',
      配置2: '',
      配置3: '',
      配置4: '',
      销量: '100',
      来源: 'PSI',
    });
    vi.mocked(queryTable).mockImplementation(async (_t, p?: QueryParams) => {
      const off = p?.offset ?? 0;
      const rows = Array.from({ length: off === 0 ? 50 : 10 }, (_, i) => mkRow(off + i + 1));
      return { total: 60, rows, columns: Object.keys(rows[0]) };
    });

    render(
      <AntdApp>
        <SalesDetailPage canEdit />
      </AntdApp>,
    );
    await screen.findByText('Model-1');

    // 翻到第 2 页
    fireEvent.click(screen.getByTitle('2'));
    await screen.findByText('Model-51');
    const callsBeforeAdd = vi.mocked(queryTable).mock.calls.length;

    // 在第 2 页通过新增弹窗添加记录
    fireEvent.click(screen.getByTestId('add-sales-btn'));
    const modal = await screen.findByTestId('add-sales-modal');
    fireEvent.change(within(modal).getByLabelText('新增周次'), { target: { value: '2026W48' } });
    fireEvent.change(within(modal).getByLabelText('新增品牌'), { target: { value: 'XIAOMI' } });
    fireEvent.change(within(modal).getByLabelText('新增型号'), { target: { value: 'NewOnPage2' } });
    fireEvent.change(within(modal).getByLabelText('新增销量'), { target: { value: '321' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /添加到草稿/ }));

    await screen.findByText('NewOnPage2');
    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    expect(dirtyBar.textContent).toContain('待保存 1 处');
    // 未重新触发 queryTable 覆盖草稿
    expect(vi.mocked(queryTable).mock.calls.length).toBe(callsBeforeAdd);
  });
});

describe('Wave 4 · BrandOrderPage 脏态防抹除与保存防双拉（P1）', () => {
  it('configVersion 刷新时保留未保存草稿，且保存后仅重拉一次', async () => {
    const [b1 = 'APPLE', b2 = 'SAMSUNG'] = compBrands;
    const rows: TableRow[] = [
      { 行ID: 'D0000001', 国家编码: firstCc, 产业: '手机', 排序: '1', 品牌: b1, 备注: '原备注' },
      { 行ID: 'D0000002', 国家编码: firstCc, 产业: '手机', 排序: '2', 品牌: b2, 备注: '原备注' },
    ];
    vi.mocked(fetchAllRows).mockResolvedValue({ total: rows.length, rows: rows.map((r) => ({ ...r })), columns: [] });

    render(
      <AntdApp>
        <BrandOrderPage canEdit />
      </AntdApp>,
    );
    await screen.findByText('原备注');
    const brandOrderFetches = () => vi.mocked(fetchAllRows).mock.calls.filter((c) => c[0] === '对比品牌配置').length;
    expect(brandOrderFetches()).toBe(1);

    // 调序制造未保存草稿
    const row1 = document.querySelector<HTMLElement>(`tr[data-row-key="scope:${firstCc}\u001f手机"]`)!;
    const chipB2 = within(row1).getByRole('listitem', { name: `${brandLabelOf(b2)}，拖动或按左右方向键调序` });
    fireEvent.keyDown(chipB2, { key: 'ArrowLeft' });
    await screen.findByTestId('admin-dirty-bar');

    // 广播 CONFIG_CHANGED_EVENT（bump configVersion）：绝不触发重新拉取、绝不抹掉未保存草稿
    act(() => {
      window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(brandOrderFetches()).toBe(1);
    expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy();

    // 保存：只额外重拉 1 次（总计 2 次，无双拉）
    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: /保\s*存/ }));
    await waitFor(() => expect(writeRows).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('admin-dirty-bar')).toBeNull());
    expect(brandOrderFetches()).toBe(2);
  });
});

describe('Wave 4 · ImportExportPage 整表替换纯删除提交（P1）', () => {
  it('replace 模式 passing === 0 且 willDelete > 0 时，勾选确认后可正常提交入库', async () => {
    vi.mocked(queryTable).mockResolvedValue({ total: 10, rows: [], columns: [] });
    vi.mocked(importFile)
      .mockResolvedValueOnce({
        dryRun: true,
        backupId: null,
        results: [{ line: 2, rowId: 'H1', status: 'unchanged', reasons: [], suggestions: [] }],
        summary: { update: 0, new: 0, unchanged: 1, error: 0 },
      })
      .mockResolvedValueOnce({
        backupId: 'BK-REP-DEL',
        results: [],
        summary: { update: 0, new: 0, unchanged: 1, error: 0 },
      });

    render(
      <AntdApp>
        <ImportPanel tables={['大促表']} canEdit />
      </AntdApp>,
    );

    fireEvent.click(screen.getByLabelText('整表替换'));
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [new File(['a,b\n1,2'], 'shrink.csv', { type: 'text/csv' })] } });

    const confirmCb = await screen.findByTestId('std-replace-confirm');
    const commitBtn = screen.getByRole('button', { name: /全部入库（删\s*9\s*行）/ }) as HTMLButtonElement;
    expect(commitBtn.disabled).toBe(true);

    fireEvent.click(confirmCb);
    expect(commitBtn.disabled).toBe(false);

    fireEvent.click(commitBtn);
    await waitFor(() =>
      expect(importFile).toHaveBeenLastCalledWith('大促表', expect.any(File), {
        mode: 'replace',
        dryRun: false,
        partial: false,
      }),
    );
    await waitFor(() => expect(document.body.textContent).toContain('数据导入完成'));
  });
});
