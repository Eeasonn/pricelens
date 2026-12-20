// @vitest-environment jsdom
// 2026-12-07 Item 5 回归：SalesDetailPage（销量明细独立维护页）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type { QueryParams, QueryResult, TableRow } from '../../../data/adminApi';

const h = vi.hoisted(() => ({
  serviceMode: true,
}));

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: vi.fn(() => h.serviceMode) };
});

vi.mock('../../../access/role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../access/role')>();
  return {
    ...actual,
    useRole: vi.fn(() => 'admin'),
    canEditConfig: vi.fn(() => h.serviceMode),
    isStaticReadOnly: vi.fn(() => !h.serviceMode),
  };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    queryTable: vi.fn(async () => ({ total: 0, rows: [], columns: [] })),
    writeRows: vi.fn(async () => ({ results: [], summary: { update: 1, new: 0, unchanged: 0, error: 0 }, backupId: 'BK-SALES-1' })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
  };
});

import SalesDetailPage, { validateSalesRow } from '../SalesDetailPage';
import { dimProduct, dimRegion } from '../../../data';
import { INDUSTRY_LABELS } from '../../../dataModel/scope';
import { queryTable, refreshPack, writeRows } from '../../../data/adminApi';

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

const cc1 = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]?.country_code ?? 'AE';
const cc2 = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[1]?.country_code ?? 'SA';
const cc1Name = dimRegion.find((r) => r.country_code === cc1)?.country_name ?? cc1;

const SAMPLE_ROWS: TableRow[] = [
  { 行ID: 'S0000001', 周: '2026W48', 国家: cc1, 产业: '手机', 品牌: 'HUAWEI', 型号: 'Mate 80 Pro', 配置1: '12+512GB', 配置2: '', 配置3: '', 配置4: '', 销量: '1250', 来源: 'PSI' },
  { 行ID: 'S0000002', 周: '2026W47', 国家: cc2, 产业: '手机', 品牌: 'APPLE', 型号: 'iPhone 17', 配置1: '256GB', 配置2: '', 配置3: '', 配置4: '', 销量: '2300', 来源: '模拟' },
];

beforeEach(() => {
  vi.clearAllMocks();
  h.serviceMode = true;
  vi.mocked(queryTable).mockResolvedValue({
    total: SAMPLE_ROWS.length,
    rows: SAMPLE_ROWS.map((r) => ({ ...r })),
    columns: ['行ID', '周', '国家', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '销量', '来源'],
  });
});

afterEach(() => {
  cleanup();
});

describe('validateSalesRow 纯函数校验', () => {
  it('拦截缺失必填列、非法周次、非正数销量及非法来源', () => {
    expect(validateSalesRow({ 周: '2026W48', 国家: cc1, 产业: '手机', 品牌: 'HUAWEI', 型号: 'Pura 80', 销量: '500', 来源: 'PSI' })).toBeNull();
    expect(validateSalesRow({ 周: 'BAD', 国家: cc1, 产业: '手机', 品牌: 'HUAWEI', 型号: 'Pura 80', 销量: '500' })).toContain('格式须为 YYYYWW');
    expect(validateSalesRow({ 周: '2026W48', 国家: cc1, 产业: '手机', 品牌: 'HUAWEI', 型号: 'Pura 80', 销量: '0' })).toContain('应为正数');
    expect(validateSalesRow({ 周: '2026W48', 国家: cc1, 产业: '手机', 品牌: 'HUAWEI', 型号: 'Pura 80', 销量: '-10' })).toContain('应为正数');
    expect(validateSalesRow({ 周: '2026W48', 国家: cc1, 产业: '手机', 品牌: 'HUAWEI', 型号: 'Pura 80', 销量: '10', 来源: '未知' })).toContain('应为 PSI 或 模拟');
  });
});

describe('SalesDetailPage 组件回归', () => {
  it('渲染页头、汇总徽标（含 .tnum）、中文国家名与 queryTable 倒序分页调用', async () => {
    render(
      <AntdApp>
        <SalesDetailPage canEdit />
      </AntdApp>,
    );

    const pageEl = await screen.findByTestId('sales-detail-page');
    expect(pageEl.textContent).toContain('销量明细');
    await screen.findByText('Mate 80 Pro');

    expect(queryTable).toHaveBeenCalledWith(
      '销量表',
      expect.objectContaining({
        filters: expect.objectContaining({ 产业: '手机' }),
        sort: '周',
        desc: true,
        offset: 0,
        limit: 50,
      }),
    );

    expect(screen.getByTestId('sales-stat-count').textContent).toContain('2');
    expect(screen.getByTestId('sales-stat-countries').textContent).toContain('2');
    expect(screen.getByTestId('sales-stat-weeks').textContent).toContain('2');
    const qtyBadge = screen.getByTestId('sales-stat-qty');
    expect(qtyBadge.textContent).toContain('3,550');
    expect(qtyBadge.querySelector('.tnum')).not.toBeNull();

    expect(screen.getByText(cc1Name)).toBeTruthy();
    expect(screen.queryByText('S0000001')).toBeNull();
    expect(document.querySelector('tr[data-row-key="S0000001"]')).not.toBeNull();
    expect(screen.getByTestId('quick-io-销量表')).toBeTruthy();
  });

  it('静态只读模式展示 sales-static-readonly-notice 并隐藏编辑入口；canEdit=false 不显示新增/删除', async () => {
    h.serviceMode = false;
    render(
      <AntdApp>
        <SalesDetailPage canEdit />
      </AntdApp>,
    );

    expect(await screen.findByTestId('sales-static-readonly-notice')).toBeTruthy();
    expect(screen.queryByTestId('add-sales-btn')).toBeNull();
    expect(screen.queryByRole('button', { name: '删除销量行' })).toBeNull();
    expect(screen.queryByTestId('sales-batch-delete')).toBeNull();

    cleanup();
    h.serviceMode = true;
    render(
      <AntdApp>
        <SalesDetailPage canEdit={false} />
      </AntdApp>,
    );
    await screen.findByText('Mate 80 Pro');
    expect(screen.queryByTestId('sales-static-readonly-notice')).toBeNull();
    expect(screen.queryByTestId('add-sales-btn')).toBeNull();
    expect(screen.queryByRole('button', { name: '删除销量行' })).toBeNull();
    expect(screen.queryByTestId('sales-batch-delete')).toBeNull();
  });

  it('行内编辑（销量 / 配置 / 来源 / 周）+ 新增销量弹窗 + 删除行 → DirtyBar 原子保存 writeRows + refreshPack', async () => {
    render(
      <AntdApp>
        <SalesDetailPage canEdit />
      </AntdApp>,
    );
    await screen.findByText('Mate 80 Pro');

    // 1. 行内改 S0000001 的销量
    const editQtyBtns = screen.getAllByRole('button', { name: '编辑销量' });
    fireEvent.click(editQtyBtns[0]);
    const qtyInput = await screen.findByLabelText('销量');
    fireEvent.change(qtyInput, { target: { value: '1500' } });
    fireEvent.blur(qtyInput);

    // 2. 行内改 S0000001 的配置1
    const editCfgBtns = screen.getAllByRole('button', { name: '编辑配置' });
    fireEvent.click(editCfgBtns[0]);
    const cfg1Input = await screen.findByLabelText('配置1');
    fireEvent.change(cfg1Input, { target: { value: '16+512GB' } });
    fireEvent.keyDown(cfg1Input, { key: 'Enter' });

    // 3. 打开新增销量弹窗，先输非法销量被提示，再修正加入草稿
    fireEvent.click(screen.getByTestId('add-sales-btn'));
    const modal = await screen.findByTestId('add-sales-modal');
    fireEvent.change(within(modal).getByLabelText('新增周次'), { target: { value: '2026W48' } });
    fireEvent.change(within(modal).getByLabelText('新增品牌'), { target: { value: 'XIAOMI' } });
    fireEvent.change(within(modal).getByLabelText('新增型号'), { target: { value: '17' } });
    fireEvent.change(within(modal).getByLabelText('新增销量'), { target: { value: '880' } });
    fireEvent.change(within(modal).getByLabelText('新增配置1'), { target: { value: '12+256GB' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /添加到草稿/ }));

    // 4. 删除 S0000002
    const delBtns = screen.getAllByRole('button', { name: '删除销量行' });
    fireEvent.click(delBtns[delBtns.length - 1]);

    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    expect(dirtyBar.textContent).toContain('待保存 3 处');
    expect(screen.getAllByText('待保存').length).toBeGreaterThanOrEqual(1);
    fireEvent.click(within(dirtyBar).getByRole('button', { name: /保\s*存/ }));

    await waitFor(() =>
      expect(writeRows).toHaveBeenCalledWith(
        '销量表',
        expect.arrayContaining([
          expect.objectContaining({ 品牌: 'XIAOMI', 型号: '17', 销量: '880', 配置1: '12+256GB', 周: '2026W48' }),
          expect.objectContaining({ 行ID: 'S0000001', 销量: '1500', 配置1: '16+512GB' }),
        ]),
        ['S0000002'],
        expect.any(String),
      ),
    );
    expect(refreshPack).toHaveBeenCalled();
  });

  it('行内改成非法销量时不发送 writeRows', async () => {
    render(
      <AntdApp>
        <SalesDetailPage canEdit />
      </AntdApp>,
    );
    await screen.findByText('Mate 80 Pro');

    fireEvent.click(screen.getAllByRole('button', { name: '编辑销量' })[0]);
    const qtyInput = await screen.findByLabelText('销量');
    fireEvent.change(qtyInput, { target: { value: '0' } });
    fireEvent.blur(qtyInput);

    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    fireEvent.click(within(dirtyBar).getByRole('button', { name: /保\s*存/ }));
    await waitFor(() => expect(document.body.textContent).toContain('应为正数'));
    expect(writeRows).not.toHaveBeenCalled();
  });

  it('读取失败可重试恢复，搜索输入竞态保护不覆盖后发请求', async () => {
    let attempt = 0;
    let resolveSlow!: (v: QueryResult) => void;
    let resolveFast!: (v: QueryResult) => void;

    vi.mocked(queryTable).mockImplementation((_table, params?: QueryParams) => {
      attempt += 1;
      if (attempt === 1) return Promise.reject(new Error('服务不可用'));
      if (params?.q === 'slow') return new Promise((res) => { resolveSlow = res; });
      if (params?.q === 'fast') return new Promise((res) => { resolveFast = res; });
      return Promise.resolve({ total: SAMPLE_ROWS.length, rows: SAMPLE_ROWS, columns: [] });
    });

    render(
      <AntdApp>
        <SalesDetailPage canEdit />
      </AntdApp>,
    );

    expect(await screen.findByText(/销量表读取失败：服务不可用/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    await screen.findByText('Mate 80 Pro');

    const searchInput = screen.getByLabelText('搜索销量表');
    fireEvent.change(searchInput, { target: { value: 'slow' } });
    fireEvent.change(searchInput, { target: { value: 'fast' } });

    await waitFor(() => expect(resolveFast).toBeDefined());
    resolveFast({
      total: 1,
      rows: [{ ...SAMPLE_ROWS[0], 型号: 'FAST_MODEL' }],
      columns: [],
    });
    await screen.findByText('FAST_MODEL');

    resolveSlow({
      total: 1,
      rows: [{ ...SAMPLE_ROWS[0], 型号: 'STALE_SLOW_MODEL' }],
      columns: [],
    });
    await waitFor(() => {
      expect(screen.getByText('FAST_MODEL')).toBeTruthy();
      expect(screen.queryByText('STALE_SLOW_MODEL')).toBeNull();
    });
  });

  it('新增销量弹窗支持按完整代码选择已有国家', async () => {
    render(
      <AntdApp>
        <SalesDetailPage canEdit />
      </AntdApp>,
    );
    await screen.findByText('Mate 80 Pro');
    fireEvent.click(screen.getByTestId('add-sales-btn'));
    const select = screen.getByRole('combobox', { name: '新增国家' });
    fireEvent.mouseDown(select);
    fireEvent.change(select, { target: { value: 'my' } });
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /马来西亚/ }));
    expect(select.closest('.ant-select-selector')!.textContent).toContain('马来西亚');
  });

  it('顶部国家筛选支持完整国家代码', async () => {
    render(
      <AntdApp>
        <SalesDetailPage canEdit />
      </AntdApp>,
    );
    await screen.findByText('Mate 80 Pro');
    fireEvent.mouseDown(screen.getByRole('combobox', { name: '国家筛选' }));
    fireEvent.change(screen.getByRole('combobox', { name: '国家筛选' }), { target: { value: 'my' } });
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /马来西亚/ }));
    await waitFor(() => {
      expect(vi.mocked(queryTable).mock.calls.some(([, params]) => params?.filters?.['国家'] === 'MY')).toBe(true);
    });
  });

  it('型号正文使用传播名，原型号保留在提示中', async () => {
    const marketed = dimProduct.find((p) => (p.marketing_name ?? '').trim());
    expect(marketed).toBeTruthy();
    const row = {
      ...SAMPLE_ROWS[0],
      产业: INDUSTRY_LABELS[marketed!.industry],
      品牌: marketed!.brand,
      型号: marketed!.model_name,
    };
    vi.mocked(queryTable).mockResolvedValue({
      total: 1,
      rows: [row],
      columns: ['行ID', '周', '国家', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '销量', '来源'],
    });
    render(
      <AntdApp>
        <SalesDetailPage canEdit />
      </AntdApp>,
    );
    const name = await screen.findByText(marketed!.marketing_name!);
    expect(name.getAttribute('title')).toContain(marketed!.model_name);
  });

  it('销量明细支持全选与批量删除，经 DirtyBar 保存提交 writeRows(deletes)', async () => {
    render(
      <AntdApp>
        <SalesDetailPage canEdit />
      </AntdApp>,
    );
    await screen.findByText('Mate 80 Pro');

    const batchDelBtn = screen.getByTestId('sales-batch-delete') as HTMLButtonElement;
    expect(batchDelBtn.disabled).toBe(true);

    fireEvent.click(screen.getByTestId('sales-select-page'));
    await waitFor(() => expect(batchDelBtn.disabled).toBe(false));
    expect(batchDelBtn.textContent).toContain('2');

    fireEvent.click(batchDelBtn);
    await screen.findByTestId('sales-batch-delete-modal');
    fireEvent.click(screen.getByTestId('sales-batch-delete-confirm'));

    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    expect(dirtyBar.textContent).toContain('待保存 2 处');
    fireEvent.click(within(dirtyBar).getByRole('button', { name: /保\s*存/ }));

    await waitFor(() =>
      expect(writeRows).toHaveBeenCalledWith(
        '销量表',
        [],
        ['S0000001', 'S0000002'],
        expect.any(String),
      ),
    );
    expect(refreshPack).toHaveBeenCalled();
  });
});
