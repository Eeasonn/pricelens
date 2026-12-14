// @vitest-environment jsdom
// 2026-12-14 数据管理台全模块批量处理回归测试：
//  1) ImportPanel + EntityReconciliationCard：多项采用/确认本地零延迟暂存，清空暂存完整回滚，最终一次 dryRun 提交全部变更；
//  2) SpecGovernancePanel：多选卡片批量执行推荐清理，仅刷新一次 pack；
//  3) UsersPage：多选普通账号批量停用，锁住当前登录账号与最后一个管理员；
//  4) BrandOrderPage：多选规则一键批量删除进草稿。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type {
  ImportResult,
  SpecFragmentsScanResult,
  TableRow,
  UserAccount,
} from '../../../data/adminApi';

const h = vi.hoisted(() => ({
  importFile: vi.fn(),
  queryTable: vi.fn(),
  fetchAllRows: vi.fn(),
  writeRows: vi.fn(),
  refreshPack: vi.fn(),
  fetchSpecFragmentsScan: vi.fn(),
  applySpecGovernance: vi.fn(),
  listUsers: vi.fn(),
  updateUser: vi.fn(),
  deleteUser: vi.fn(),
}));

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: () => true };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    importFile: (...args: unknown[]) => h.importFile(...args),
    queryTable: (...args: unknown[]) => h.queryTable(...args),
    fetchAllRows: (...args: unknown[]) => h.fetchAllRows(...args),
    writeRows: (...args: unknown[]) => h.writeRows(...args),
    refreshPack: (...args: unknown[]) => h.refreshPack(...args),
    fetchSpecFragmentsScan: (...args: unknown[]) => h.fetchSpecFragmentsScan(...args),
    applySpecGovernance: (...args: unknown[]) => h.applySpecGovernance(...args),
    listUsers: (...args: unknown[]) => h.listUsers(...args),
    updateUser: (...args: unknown[]) => h.updateUser(...args),
    deleteUser: (...args: unknown[]) => h.deleteUser(...args),
    detectPriceUploadFormat: vi.fn(async () => ({ kind: 'display', targetTable: '看板价格表', matchedColumns: [] })),
    fetchImportReviewBatches: vi.fn(async () => []),
  };
});

import { ImportPanel } from '../ImportExportPage';
import SpecGovernancePanel from '../SpecGovernancePanel';
import UsersPage from '../UsersPage';
import BrandOrderPage from '../BrandOrderPage';
import PriceDetailPage from '../PriceDetailPage';
import { AdminApiError } from '../../../data/adminApi';
import { dimProduct, dimRegion } from '../../../data';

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

beforeEach(() => {
  vi.clearAllMocks();
  h.queryTable.mockResolvedValue({ total: 10, rows: [], columns: [] });
  h.refreshPack.mockResolvedValue({ ok: true, reason: null });
  h.writeRows.mockResolvedValue({ results: [], summary: { update: 0, new: 0, unchanged: 0, error: 0 }, backupId: 'BK-BATCH' });
});

afterEach(() => cleanup());

describe('2026-12-14 · 数据管理台批量处理回归', () => {
  it('ImportPanel：批量暂存多个相似品名 + 确认新品 + 补配置 + 确认新平台，过程中 0 次 dryRun，最后一次应用提交', async () => {
    const firstDry: ImportResult = {
      columns: ['周', '国家编码', '产业', '品牌', '型号', '配置1', '平台', '平台成交价', '币种', '汇率(本币/美元)'],
      parsedRows: [
        { line: 2, row: { 周: '2026W49', 国家编码: 'SA', 产业: '手机', 品牌: 'HONOR', 型号: '600 Lite 5G', 配置1: '8+256GB', 平台: 'NewShop', 平台成交价: '999', 币种: 'SAR', '汇率(本币/美元)': '3.75' } },
        { line: 3, row: { 周: '2026W49', 国家编码: 'SA', 产业: '手机', 品牌: 'SAMSUNG', 型号: 'Galaxy A07 5G', 配置1: '6+128GB', 平台: 'Amazon', 平台成交价: '699', 币种: 'SAR', '汇率(本币/美元)': '3.75' } },
        { line: 4, row: { 周: '2026W49', 国家编码: 'SA', 产业: '手机', 品牌: 'HUAWEI', 型号: 'Mate X7', 配置1: '16+1TB', 平台: 'Amazon', 平台成交价: '7999', 币种: 'SAR', '汇率(本币/美元)': '3.75' } },
      ],
      results: [],
      summary: { update: 0, new: 3, unchanged: 0, error: 0 },
      backupId: null,
      entityCheck: {
        newCountries: [],
        similarProducts: [
          {
            industry: '手机',
            brand: 'HONOR',
            rawModel: '600 Lite 5G',
            rowCount: 1,
            sampleLines: [2],
            candidates: [
              {
                brand: 'HONOR',
                model: '600 Lite',
                marketingName: 'Honor 600 Lite',
                series: '数字系列',
                matchType: 'fuzzy',
                score: 0.88,
                diffDetail: '名称相近（88%，导入多出「5g」）',
              },
            ],
          },
          {
            industry: '手机',
            brand: 'SAMSUNG',
            rawModel: 'Galaxy A07 5G',
            rowCount: 1,
            sampleLines: [3],
            candidates: [
              {
                brand: 'SAMSUNG',
                model: 'Galaxy A08 5G',
                marketingName: '',
                series: 'Galaxy A',
                matchType: 'fuzzy',
                score: 0.91,
                isGenerationSibling: true,
              },
            ],
          },
        ],
        newProducts: [],
        newConfigs: [
          {
            industry: '手机',
            brand: 'HUAWEI',
            model: 'Mate X7',
            cfg1: '16+1TB',
            cfg2: '',
            cfg3: '',
            cfg4: '',
            cfgLabel: '16+1TB',
            existingConfigs: [{ cfg1: '16+512GB', cfg2: '', cfg3: '', cfg4: '', label: '16+512GB' }],
            rowCount: 1,
            sampleLines: [4],
          },
        ],
        newPlatforms: [{ country: 'SA', platform: 'NewShop', rowCount: 1 }],
        newWeeks: [],
        summary: {
          totalRows: 3,
          newCountryCount: 0,
          newProductCount: 0,
          similarProductCount: 2,
          newConfigCount: 1,
          newPlatformCount: 1,
          newWeekCount: 0,
        },
      },
    };
    const secondDry: ImportResult = {
      ...firstDry,
      entityCheck: {
        newCountries: [],
        similarProducts: [],
        newProducts: [],
        newConfigs: [],
        newPlatforms: [],
        newWeeks: [],
        summary: {
          totalRows: 3,
          newCountryCount: 0,
          newProductCount: 0,
          similarProductCount: 0,
          newConfigCount: 0,
          newPlatformCount: 0,
          newWeekCount: 0,
        },
      },
    };
    h.importFile.mockResolvedValueOnce(firstDry).mockResolvedValueOnce(secondDry);

    const { container } = render(
      <AntdApp>
        <ImportPanel tables={['看板价格表']} canEdit />
      </AntdApp>,
    );

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const f = new File(['周,国家编码,产业,品牌,型号\n2026W49,SA,手机,HONOR,600 Lite 5G'], 'w49.csv', { type: 'text/csv' });
    fireEvent.change(input, { target: { files: [f] } });

    await screen.findByTestId('entity-reconciliation-card');
    expect(h.importFile).toHaveBeenCalledTimes(1);

    // 一键采用高置信标准名（只命中 600 Lite 5G，不误伤相邻代际 Galaxy A07 5G）
    fireEvent.click(screen.getByTestId('entity-batch-adopt-similar'));
    // 其余一键暂存为全新产品（命中 Galaxy A07 5G）
    fireEvent.click(screen.getByTestId('entity-batch-confirm-new-products'));
    // 一键补入产品树（命中 Mate X7 16+1TB）
    fireEvent.click(screen.getByTestId('entity-batch-confirm-configs'));
    // 一键确认为新平台（命中 NewShop）
    fireEvent.click(screen.getByTestId('entity-batch-confirm-platforms'));

    // 全部为本地暂存：尚未发送第二次 dryRun
    expect(h.importFile).toHaveBeenCalledTimes(1);
    const bar = screen.getByTestId('entity-staged-bar');
    expect(bar.textContent).toContain('已暂存 4 项处理');
    expect(bar.textContent).toContain('标准名 1 · 全新产品 1 · 配置 1 · 平台 1');

    // 先验证清空暂存能彻底归零，再重新批量暂存
    fireEvent.click(screen.getByTestId('entity-clear-staged-batch'));
    expect(screen.queryByTestId('entity-staged-bar')).toBeNull();

    fireEvent.click(screen.getByTestId('entity-batch-adopt-similar'));
    fireEvent.click(screen.getByTestId('entity-batch-confirm-new-products'));
    fireEvent.click(screen.getByTestId('entity-batch-confirm-configs'));
    fireEvent.click(screen.getByTestId('entity-batch-confirm-platforms'));

    // 一次提交应用全部暂存变更
    fireEvent.click(screen.getByTestId('entity-apply-staged-batch'));
    await waitFor(() => expect(h.importFile).toHaveBeenCalledTimes(2));

    // 验证第二次 dryRun 传出的 CSV Blob 包含全部 4 项合并改写
    const sentBlob = h.importFile.mock.calls[1][1] as Blob;
    const csvText = await sentBlob.text();
    expect(csvText).toContain('600 Lite');
    expect(csvText).not.toContain('600 Lite 5G');
    expect(csvText).toContain('Galaxy A07 5G');
    expect(csvText).toContain('新增型号');
    expect(csvText).toContain('新增配置');
    expect(csvText).toContain('新增平台');
  });

  it('SpecGovernancePanel：多选 2 张碎片卡片并点击「批量执行推荐清理」，一次刷新 pack', async () => {
    const scan: SpecFragmentsScanResult = {
      totalModelsScanned: 24,
      flaggedCount: 2,
      summary: { timeRelayCount: 2, emptyMixedCount: 1, partialSubsetCount: 0 },
      rulesCount: 0,
      confirmedCount: 0,
      items: [
        {
          modelKey: '穿戴|APPLE|Watch Ultra 3',
          industry: '穿戴',
          brand: 'APPLE',
          model: 'Watch Ultra 3',
          specCount: 2,
          totalRows: 20,
          countries: ['SA'],
          weekRange: ['2026W30', '2026W49'],
          issueKinds: ['time_relay', 'empty_mixed'],
          severity: 6,
          confirmed: false,
          specs: [
            { spec: ['49mm', '', '', '', '', ''], label: '49mm', isEmpty: false, rowCount: 10, weekStart: '2026W40', weekEnd: '2026W49', weekCount: 10, countries: ['SA'], sampleColors: [], avgPriceUsd: 800 },
            { spec: ['49mm', '', '', '', '蓝牙', ''], label: '49mm / 蓝牙', isEmpty: false, rowCount: 10, weekStart: '2026W30', weekEnd: '2026W39', weekCount: 10, countries: ['SA'], sampleColors: [], avgPriceUsd: 805 },
          ],
          recommendations: [
            { action: 'strip_dim', dim: '网络制式', label: '去掉漂移维度「网络制式」', targetCount: 1 },
          ],
        },
        {
          modelKey: '穿戴|SAMSUNG|Galaxy Watch 8',
          industry: '穿戴',
          brand: 'SAMSUNG',
          model: 'Galaxy Watch 8',
          specCount: 2,
          totalRows: 20,
          countries: ['AE'],
          weekRange: ['2026W30', '2026W49'],
          issueKinds: ['time_relay'],
          severity: 5,
          confirmed: false,
          specs: [
            { spec: ['44mm', '', '', '', '', ''], label: '44mm', isEmpty: false, rowCount: 10, weekStart: '2026W40', weekEnd: '2026W49', weekCount: 10, countries: ['AE'], sampleColors: [], avgPriceUsd: 350 },
            { spec: ['44mm', '', '', '', '', '钛金属'], label: '44mm / 钛金属', isEmpty: false, rowCount: 10, weekStart: '2026W30', weekEnd: '2026W39', weekCount: 10, countries: ['AE'], sampleColors: [], avgPriceUsd: 355 },
          ],
          recommendations: [
            { action: 'strip_dim', dim: '材质', label: '去掉漂移维度「材质」', targetCount: 1 },
          ],
        },
      ],
    };
    h.fetchSpecFragmentsScan.mockResolvedValue(scan);
    h.applySpecGovernance.mockResolvedValue({ ok: true, action: 'strip_dim', updatedRows: 10, backupId: 'BK-S', message: 'ok' });

    render(
      <AntdApp>
        <SpecGovernancePanel
          canEdit
          countries={[{ value: 'SA', label: '沙特' }, { value: 'AE', label: '阿联酋' }]}
          reloadToken={0}
          onMutated={vi.fn()}
        />
      </AntdApp>,
    );

    await screen.findByTestId('spec-gov-batch-bar');
    fireEvent.click(screen.getByTestId('spec-gov-select-recommended'));
    fireEvent.click(screen.getByTestId('spec-gov-batch-apply-rec'));
    const okBtn = await screen.findByRole('button', { name: '确认批量执行' });
    fireEvent.click(okBtn);

    await waitFor(() => expect(h.applySpecGovernance).toHaveBeenCalledTimes(2));
    expect(h.refreshPack).toHaveBeenCalledTimes(1);
  });

  it('UsersPage：勾选多个普通账号批量停用，且当前管理员不可被勾选', async () => {
    const accounts: UserAccount[] = [
      { username: 'admin', displayName: '管理员', role: 'admin', disabled: false, lastLoginAt: null, createdAt: '2026-12-01' } as UserAccount,
      { username: 'op1', displayName: '运营1', role: 'operator', disabled: false, lastLoginAt: null, createdAt: '2026-12-01' } as UserAccount,
      { username: 'v1', displayName: '访客1', role: 'viewer', disabled: false, lastLoginAt: null, createdAt: '2026-12-01' } as UserAccount,
    ];
    h.listUsers.mockResolvedValue(accounts);
    h.updateUser.mockResolvedValue({ ok: true, user: accounts[1] });

    render(
      <AntdApp>
        <UsersPage />
      </AntdApp>,
    );

    await screen.findByText('op1');
    const checkboxes = screen.getAllByRole('checkbox');
    // 第一行表头全选 + 3 行数据；跳过表头全选，勾选 op1 与 v1
    const op1Row = document.querySelector<HTMLElement>('tr[data-row-key="op1"]')!;
    const v1Row = document.querySelector<HTMLElement>('tr[data-row-key="v1"]')!;
    const adminRow = document.querySelector<HTMLElement>('tr[data-row-key="admin"]')!;
    expect((within(adminRow).getByRole('checkbox') as HTMLInputElement).disabled).toBe(true);
    expect(checkboxes.length).toBeGreaterThanOrEqual(4);

    fireEvent.click(within(op1Row).getByRole('checkbox'));
    fireEvent.click(within(v1Row).getByRole('checkbox'));

    const batchBar = await screen.findByTestId('users-batch-bar');
    expect(batchBar.textContent).toContain('已选 2 个账号');

    fireEvent.click(screen.getByTestId('users-batch-disable-btn'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '确认执行' }));

    await waitFor(() => expect(h.updateUser).toHaveBeenCalledTimes(2));
    expect(h.updateUser).toHaveBeenCalledWith('op1', { disabled: true });
    expect(h.updateUser).toHaveBeenCalledWith('v1', { disabled: true });
  });

  it('BrandOrderPage：多选规则后批量删除全部进入草稿', async () => {
    const firstCc = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]?.country_code ?? 'AE';
    const compBrands = [...new Set(dimProduct.filter((p) => !p.is_own && p.industry === 'phone').map((p) => p.brand))].sort();
    const [b1, b2] = compBrands;
    const rows: TableRow[] = [
      { 行ID: 'D1', 国家编码: firstCc, 产业: '手机', 排序: '1', 品牌: b1, 备注: 'r1' },
      { 行ID: 'D2', 国家编码: '', 产业: '手机', 排序: '1', 品牌: b2, 备注: 'r2' },
    ];
    h.fetchAllRows.mockResolvedValue({ total: rows.length, rows, columns: [] });

    render(
      <AntdApp>
        <BrandOrderPage canEdit />
      </AntdApp>,
    );

    await screen.findByText('r1');
    const row1 = document.querySelector<HTMLElement>(`tr[data-row-key="scope:${firstCc}\u001f手机"]`)!;
    const row2 = document.querySelector<HTMLElement>('tr[data-row-key="scope:\u001f手机"]')!;
    fireEvent.click(within(row1).getByRole('checkbox'));
    fireEvent.click(within(row2).getByRole('checkbox'));

    const batchDelBtn = await screen.findByTestId('brand-order-batch-del-btn');
    fireEvent.click(batchDelBtn);
    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    expect(dirtyBar.textContent).toContain('2');
  });

  it('ImportPanel：展示明细行预览、只看错误行过滤、原地修改错误行、新增品牌一键确认与系列智能下拉', async () => {
    const dryWithErr: ImportResult = {
      columns: ['周', '国家编码', '产业', '品牌', '型号', '配置1', '平台', '平台成交价', '币种', '汇率(本币/美元)'],
      parsedRows: [
        { line: 2, row: { 周: '2026W50', 国家编码: 'MY', 产业: '手机', 品牌: 'HUAWEI', 型号: 'nova 16s', 配置1: '12+256GB', 平台: 'Shopee', 平台成交价: '2199', 币种: 'MYR', '汇率(本币/美元)': '4.5' } },
        { line: 3, row: { 周: '2026W50', 国家编码: 'MY', 产业: '手机', 品牌: 'TECNO', 型号: 'Camon 40', 配置1: '8+256GB', 平台: 'Shopee', 平台成交价: '999', 币种: 'MYR', '汇率(本币/美元)': '4.5' } },
      ],
      results: [
        { line: 2, rowId: '', status: 'new', reasons: [], suggestions: [] },
        { line: 3, rowId: '', status: 'error', reasons: ['品牌「TECNO」不在产品树（当前已登记 34 个品牌）'], suggestions: [] },
      ],
      summary: { update: 0, new: 1, unchanged: 0, error: 1 },
      backupId: null,
      entityCheck: {
        newCountries: [],
        newBrands: [{ industry: '手机', brand: 'TECNO', models: ['Camon 40'], rowCount: 1, sampleLines: [3], confirmed: false }],
        similarProducts: [],
        newProducts: [{ industry: '手机', brand: 'TECNO', model: 'Camon 40', suggestedSeries: 'Camon', rowCount: 1, sampleLines: [3] }],
        newConfigs: [],
        newPlatforms: [],
        newWeeks: [],
        seriesOptionsByKey: { '手机|TECNO': ['Camon', 'Spark'] },
        summary: { totalRows: 2, newCountryCount: 0, newBrandCount: 1, newProductCount: 1, similarProductCount: 0, newPlatformCount: 0 },
      },
    };
    const dryClean: ImportResult = {
      ...dryWithErr,
      results: [
        { line: 2, rowId: '', status: 'new', reasons: [], suggestions: [] },
        { line: 3, rowId: '', status: 'new', reasons: [], suggestions: [] },
      ],
      summary: { update: 0, new: 2, unchanged: 0, error: 0 },
      entityCheck: {
        newCountries: [],
        newBrands: [],
        similarProducts: [],
        newProducts: [],
        newConfigs: [],
        newPlatforms: [],
        newWeeks: [],
        summary: { totalRows: 2, newCountryCount: 0, newBrandCount: 0, newProductCount: 0, similarProductCount: 0, newPlatformCount: 0 },
      },
    };
    h.importFile.mockResolvedValueOnce(dryWithErr).mockResolvedValueOnce(dryClean);

    const { container } = render(
      <AntdApp>
        <ImportPanel tables={['看板价格表']} canEdit />
      </AntdApp>,
    );

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const f = new File(['周,国家编码,产业,品牌,型号\n2026W50,MY,手机,TECNO,Camon 40'], 'add.csv', { type: 'text/csv' });
    fireEvent.change(input, { target: { files: [f] } });

    await screen.findByTestId('entity-new-brand-row');
    // 明细行内容直观展示品牌 / 型号 / 配置 / 价格
    const previews = screen.getAllByTestId('import-row-preview');
    expect(previews.map((el) => el.textContent).join('\n')).toContain('Camon 40');
    expect(previews.map((el) => el.textContent).join('\n')).toContain('nova 16s');

    // 只看错误行开关过滤掉通过行
    fireEvent.click(screen.getByTestId('import-only-errors-toggle'));
    expect(screen.getAllByTestId('import-row-preview').length).toBe(1);

    // 原地修改错误行价格 + 一键确认新增品牌，均本地暂存，最后一次性提交
    fireEvent.click(screen.getByTestId('import-inline-edit-row'));
    const pxInput = await screen.findByLabelText('修改 平台成交价');
    fireEvent.change(pxInput, { target: { value: '1099' } });
    fireEvent.click(screen.getByRole('button', { name: '暂存修改' }));

    fireEvent.click(screen.getByTestId('entity-confirm-new-brand'));
    expect(h.importFile).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('entity-apply-staged-batch'));
    await waitFor(() => expect(h.importFile).toHaveBeenCalledTimes(2));
    const csvText = await (h.importFile.mock.calls[1][1] as Blob).text();
    expect(csvText).toContain('1099');
    expect(csvText).toContain('新增型号');
    expect(csvText).toContain('Camon 40');
  });

  it('PriceDetailPage：新增不存在的型号保存时，自动弹出快速建档确认窗并附带系列下拉，一键确认后原子入库', async () => {
    const existingRow: TableRow = {
      行ID: 'P0000001',
      周: '2026W50',
      采集日期: '2026-12-09',
      国家编码: 'MY',
      国家名: '马来西亚',
      区域: '亚太',
      币种: 'MYR',
      '汇率(本币/美元)': '4.5',
      产业: '手机',
      品牌: 'HONOR',
      型号: 'Magic V6',
      配置1: '16+512GB',
      配置2: '',
      配置3: '',
      配置4: '',
      网络制式: '',
      材质: '',
      平台: 'Shopee',
      平台成交价: '6999',
      平台划线价: '',
      折扣率: '',
      '平台成交价(美元)': '1555',
      '平台划线价(美元)': '',
      是否套装: '否',
      分期: '',
      促销权益: '',
      链接: '',
      截图: '',
    };
    h.queryTable.mockResolvedValue({ total: 1, rows: [existingRow], columns: Object.keys(existingRow) });
    h.fetchAllRows.mockResolvedValue({ total: 0, rows: [], columns: [] });
    // 第一次保存被拒（型号未在产品树定义）→ 弹出快捷建档窗；第二次带 新增型号=是 & 系列=Magic系列 成功
    h.writeRows
      .mockRejectedValueOnce(
        new AdminApiError(
          400,
          '1 行校验失败',
          [{ line: 1, rowId: '', status: 'error', reasons: ['型号未在产品树定义：可在上方核对区确认新增并选择所属系列，无需改原表'], suggestions: [] }],
        ),
      )
      .mockResolvedValueOnce({
        results: [{ line: 1, rowId: 'P0000002', status: 'new', reasons: [], suggestions: [] }],
        summary: { update: 0, new: 1, unchanged: 0, error: 0 },
        backupId: 'BK-QUICK-1',
      });

    render(
      <AntdApp>
        <PriceDetailPage
          canEdit
          filters={{ 国家编码: 'MY', 产业: '手机', 品牌: 'HONOR', 平台: 'Shopee', weekTo: '2026W50' }}
          onFiltersChange={vi.fn()}
        />
      </AntdApp>,
    );

    await screen.findByText('Magic V6');
    fireEvent.click(screen.getByTestId('add-row'));

    // 双击新行的型号格并输入全新型号 Magic 9 Pro Max
    const emptyModelBtn = screen.getAllByRole('button', { name: /型号：空/ })[0];
    const newRowEl = emptyModelBtn.closest('tr') as HTMLElement;
    fireEvent.doubleClick(emptyModelBtn);
    const modelInput = await within(newRowEl).findByRole('combobox');
    fireEvent.change(modelInput, { target: { value: 'Magic 9 Pro Max' } });
    fireEvent.keyDown(modelInput, { key: 'Enter' });

    // 填成交价
    const emptyPxBtn = within(newRowEl).getByRole('button', { name: /平台成交价：空/ });
    fireEvent.doubleClick(emptyPxBtn);
    const pxInput = await within(newRowEl).findByRole('spinbutton');
    fireEvent.change(pxInput, { target: { value: '5699' } });
    fireEvent.keyDown(pxInput, { key: 'Enter' });

    // 点击保存 → 触发快捷建档确认弹窗
    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    fireEvent.click(within(dirtyBar).getByRole('button', { name: /保\s*存/ }));

    const quickModal = await screen.findByTestId('price-quick-confirm-modal');
    expect(quickModal.textContent).toContain('Magic 9 Pro Max');
    const seriesInput = screen.getByTestId('price-quick-series-0') as HTMLInputElement;
    // 支持直接选择或调整系列
    fireEvent.change(seriesInput, { target: { value: 'Magic系列' } });

    fireEvent.click(screen.getByTestId('price-quick-confirm-submit'));
    await waitFor(() => expect(h.writeRows).toHaveBeenCalledTimes(2));
    const secondUpserts = h.writeRows.mock.calls[1][1] as TableRow[];
    expect(secondUpserts[0]['型号']).toBe('Magic 9 Pro Max');
    expect(secondUpserts[0]['新增型号']).toBe('是');
    expect(secondUpserts[0]['系列']).toBe('Magic系列');
    expect(secondUpserts[0]['新增配置']).toBe('是');
  });
});
