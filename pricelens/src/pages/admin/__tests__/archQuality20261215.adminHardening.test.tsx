// @vitest-environment jsdom
// 2026-12-15 Track C — 管理台健壮性与代码质量加固回归测试
// 覆盖：
// 1. useDraftRows 同步双提交互斥锁 & discard() 使在途 save 基线回写失效（P0-4）
// 2. ReadOnlyEditCell / EditableCell / SalesQtyCell：Esc 后触发 blur 不误提交；Enter 后触发 blur 不重复提交（P0-3）
// 3. SalesDetailPage / PriceDetailPage：跨筛选切换后丢弃陈旧 selectAllFiltered 异步响应（P0-1 / P0-2）

import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { App as AntApp } from 'antd';
import {
  DEFAULT_CLEAN_CONFIG,
  DISPLAY_PRICE_COLUMNS,
  DISPLAY_PRICE_TABLE,
  PRICE_COLUMNS,
  type QueryParams,
  type QueryResult,
  type TableRow,
  type WriteResult,
} from '../../../data/adminApi';

const h = vi.hoisted(() => ({
  serviceMode: true,
  queryImpl: null as null | ((table: string, params: QueryParams) => Promise<QueryResult>),
  fetchAllImpl: null as null | ((table: string, params: QueryParams) => Promise<{ total: number; rows: TableRow[]; columns: string[] }>),
  writeImpl: null as null | ((table: string, rows: TableRow[], deletes: string[], reason: string) => Promise<WriteResult>),
  draftEdit: null as null | ((key: string, patch: TableRow) => void),
}));

if (typeof window !== 'undefined' && !window.matchMedia) {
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
}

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

vi.mock('../../../components/PageHeader', () => ({ default: () => null }));

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    queryTable: vi.fn(async (table: string, params: QueryParams = {}) => {
      if (h.queryImpl) return h.queryImpl(table, params);
      return { total: 0, rows: [], columns: [] };
    }),
    fetchAllRows: vi.fn(async (table: string, params: QueryParams = {}) => {
      if (h.fetchAllImpl) return h.fetchAllImpl(table, params);
      if (h.queryImpl) {
        const r = await h.queryImpl(table, { ...params, offset: 0, limit: 5000 });
        return { total: r.total, rows: r.rows, columns: r.columns };
      }
      return { total: 0, rows: [], columns: [] };
    }),
    writeRows: vi.fn(async (table: string, rows: TableRow[], deletes: string[] = [], reason = '') => {
      if (h.writeImpl) return h.writeImpl(table, rows, deletes, reason);
      return {
        results: [],
        summary: { update: rows.length, new: 0, unchanged: 0, error: 0 },
        backupId: 'BK-HARDEN-1',
      };
    }),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
    fetchCleanCheck: vi.fn(async () => ({
      total: 0,
      counts: {},
      issues: [],
      config: { ...DEFAULT_CLEAN_CONFIG },
      defaults: { ...DEFAULT_CLEAN_CONFIG },
    })),
    fetchRawCommitStatus: vi.fn(async () => ({
      rawRows: 0,
      displayRows: 0,
      hasPendingRawCommit: false,
      preview: {
        rawRows: 0,
        dashboardRows: 0,
        collapsedVersions: 0,
        manualTrusted: 0,
        willInsert: 0,
        willUpdate: 0,
        willRemoveOnReplace: 0,
      },
    })),
    commitRawToDisplay: vi.fn(async () => ({
      ok: true,
      mode: 'upsert' as const,
      changed: false,
      rawRows: 0,
      displayRows: 0,
      collapsedVersions: 0,
      manualTrusted: 0,
      inserted: 0,
      updated: 0,
      removed: 0,
      backupId: null,
    })),
  };
});

vi.mock('../useDraftRows', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../useDraftRows')>();
  return {
    ...actual,
    useDraftRows: (...args: Parameters<typeof actual.useDraftRows>): ReturnType<typeof actual.useDraftRows> => {
      const draft = actual.useDraftRows(...args);
      return {
        ...draft,
        edit: (key: string, patch: TableRow) => {
          h.draftEdit?.(key, patch);
          draft.edit(key, patch);
        },
      };
    },
  };
});

import { dimChannel, dimRegion } from '../../../data';
import { fetchAllRows, refreshPack, writeRows } from '../../../data/adminApi';
import { useDraftRows } from '../useDraftRows';
import { ReadOnlyEditCell } from '../adminUi';
import SalesDetailPage from '../SalesDetailPage';
import PriceDetailPage, { type PriceFilters } from '../PriceDetailPage';
import MasterTablesPage from '../MasterTablesPage';

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const cc1 = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]?.country_code ?? 'AE';
const cc2 = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[1]?.country_code ?? 'SA';

const makePriceRow = (id: string, country: string, price: string, promo = ''): TableRow => ({
  行ID: id,
  周: '2026W48',
  采集日期: '2026-11-25',
  国家编码: country,
  国家名: country === 'RU' ? '俄罗斯' : '沙特',
  区域: '',
  币种: country === 'RU' ? 'RUB' : 'SAR',
  '汇率(本币/美元)': country === 'RU' ? '90' : '3.75',
  产业: '手机',
  品牌: 'HUAWEI',
  型号: 'Mate 80 Pro',
  配置1: '12+512GB',
  配置2: '',
  配置3: '',
  配置4: '',
  网络制式: '',
  材质: '',
  平台: country === 'RU' ? 'OZON' : 'NOON',
  平台成交价: price,
  平台划线价: '',
  折扣率: '',
  '平台成交价(美元)': '',
  '平台划线价(美元)': '',
  是否套装: '否',
  分期: '',
  促销权益: promo,
  链接: '',
  截图: '',
});

beforeEach(() => {
  vi.clearAllMocks();
  h.serviceMode = true;
  h.queryImpl = null;
  h.fetchAllImpl = null;
  h.writeImpl = null;
  h.draftEdit = null;
  window.history.replaceState(null, '', '/?p=config&s=price');
  if (!Element.prototype.scrollIntoView) {
    (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
  }
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('P0-4 useDraftRows 同步双提交锁与基线纪元保护', () => {
  it('同一同步帧连续触发两次 save()：仅发出一次 writeRows，第二次立即被拦截', async () => {
    const gate = deferred<WriteResult>();
    h.writeImpl = () => gate.promise;

    const { result } = renderHook(() => useDraftRows('国家默认平台'));
    act(() => {
      result.current.setBase([{ 行ID: 'C1', 国家编码: 'AE', 默认平台: 'Amazon' }]);
    });
    act(() => {
      result.current.edit('C1', { 默认平台: 'Noon' });
    });
    expect(result.current.count).toBe(1);

    let p1!: ReturnType<typeof result.current.save>;
    let p2!: ReturnType<typeof result.current.save>;
    act(() => {
      p1 = result.current.save('保存1');
      p2 = result.current.save('保存2');
    });

    const secondOut = await p2;
    expect(secondOut).toEqual({ ok: false, backupId: null });
    expect(writeRows).toHaveBeenCalledTimes(1);

    await act(async () => {
      gate.resolve({
        results: [],
        summary: { update: 1, new: 0, unchanged: 0, error: 0 },
        backupId: 'BK-LOCK-1',
      });
      const firstOut = await p1;
      expect(firstOut.ok).toBe(true);
      expect(firstOut.backupId).toBe('BK-LOCK-1');
    });

    expect(writeRows).toHaveBeenCalledTimes(1);
    expect(refreshPack).toHaveBeenCalledTimes(1);
    expect(result.current.count).toBe(0);
  });

  it('save() 在途时执行 discard()（或切换 setBase）：旧提交返回后不覆盖已重置的基线状态', async () => {
    const gate = deferred<WriteResult>();
    h.writeImpl = () => gate.promise;

    const { result } = renderHook(() => useDraftRows('国家默认平台'));
    act(() => {
      result.current.setBase([{ 行ID: 'C1', 国家编码: 'AE', 默认平台: 'Amazon' }]);
    });
    act(() => {
      result.current.edit('C1', { 默认平台: 'Noon' });
    });

    let savePromise!: ReturnType<typeof result.current.save>;
    act(() => {
      savePromise = result.current.save('在途保存');
    });

    // 在 writeRows 尚未完成前，外部重置了新基线并弃改
    act(() => {
      result.current.setBase([{ 行ID: 'C2', 国家编码: 'SA', 默认平台: 'Jarir' }]);
      result.current.discard();
    });

    await act(async () => {
      gate.resolve({
        results: [],
        summary: { update: 1, new: 0, unchanged: 0, error: 0 },
        backupId: 'BK-EPOCH-1',
      });
      await savePromise;
    });

    // 陈旧的 C1 提交不得污染新基线 C2
    expect(result.current.rows).toEqual([{ 行ID: 'C2', 国家编码: 'SA', 默认平台: 'Jarir' }]);
    expect(result.current.count).toBe(0);
  });
});

describe('P0-3 行内编辑 Esc 取消后触发 blur 不误提交 & Enter 后 blur 不重复提交', () => {
  it('ReadOnlyEditCell：Esc 取消后紧跟 blur 不会调用 onChange；Enter 提交后紧跟 blur 仅调用一次 onChange', () => {
    const onChange = vi.fn();
    render(
      <ReadOnlyEditCell
        value="Amazon"
        canEdit
        ariaLabel="默认平台"
        onChange={onChange}
      />,
    );

    // 1) Esc + blur -> 0 次提交
    fireEvent.click(screen.getByRole('button', { name: /编辑默认平台/ }));
    const input1 = screen.getByLabelText('默认平台') as HTMLInputElement;
    fireEvent.change(input1, { target: { value: 'NoonCancelled' } });
    fireEvent.keyDown(input1, { key: 'Escape', code: 'Escape' });
    fireEvent.blur(input1);
    expect(onChange).not.toHaveBeenCalled();

    // 2) Enter + blur -> 严格 1 次提交
    fireEvent.click(screen.getByRole('button', { name: /编辑默认平台/ }));
    const input2 = screen.getByLabelText('默认平台') as HTMLInputElement;
    fireEvent.change(input2, { target: { value: 'NoonCommitted' } });
    fireEvent.keyDown(input2, { key: 'Enter', code: 'Enter', keyCode: 13 });
    fireEvent.blur(input2);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('NoonCommitted');
  });

  it('PriceDetailPage EditableCell：IME/229 与 Esc 零草稿，普通 Enter+blur 仅提交一次', async () => {
    const editSpy = vi.fn();
    h.draftEdit = editSpy;
    const rows = [makePriceRow('D1', 'RU', '69990', '无权益')];
    h.queryImpl = async (table) => ({
      total: table === DISPLAY_PRICE_TABLE ? rows.length : 0,
      rows: table === DISPLAY_PRICE_TABLE ? rows.map((r) => ({ ...r })) : [],
      columns: table === DISPLAY_PRICE_TABLE ? DISPLAY_PRICE_COLUMNS : PRICE_COLUMNS,
    });

    render(
      <AntApp>
        <PriceDetailPage canEdit filters={{ 国家编码: 'RU' }} onFiltersChange={() => {}} />
      </AntApp>,
    );

    await screen.findByText('Mate 80 Pro');
    const tr = document.querySelector('tr[data-row-key="D1"]') as HTMLElement;
    expect(tr).toBeTruthy();

    const promoCell = tr.querySelector('[aria-label^="促销权益："]') as HTMLElement;
    fireEvent.doubleClick(promoCell);
    const input1 = within(tr).getByLabelText('促销权益') as HTMLInputElement;
    fireEvent.change(input1, { target: { value: '组合中的权益' } });
    fireEvent.keyDown(input1, { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: true });
    fireEvent.keyDown(input1, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: false });
    expect(editSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();
    fireEvent.keyDown(input1, { key: 'Escape', code: 'Escape' });
    fireEvent.blur(input1);
    expect(editSpy).not.toHaveBeenCalled();
    expect(screen.queryByText('组合中的权益')).toBeNull();

    const promoCell2 = tr.querySelector('[aria-label^="促销权益："]') as HTMLElement;
    fireEvent.doubleClick(promoCell2);
    const input2 = within(tr).getByLabelText('促销权益') as HTMLInputElement;
    fireEvent.change(input2, { target: { value: '赠碎屏险' } });
    fireEvent.keyDown(input2, { key: 'Enter', code: 'Enter', keyCode: 13 });
    fireEvent.blur(input2);

    expect(await screen.findByText('赠碎屏险')).toBeTruthy();
    expect(editSpy).toHaveBeenCalledTimes(1);
    expect(editSpy).toHaveBeenCalledWith('D1', { 促销权益: '赠碎屏险' });
    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    expect(dirtyBar.textContent).toContain('待保存 1 处');
  });

  it('SalesDetailPage SalesQtyCell：IME/229 与 Esc 零草稿，普通 Enter+blur 仅写入一次', async () => {
    const editSpy = vi.fn();
    h.draftEdit = editSpy;
    const salesRows: TableRow[] = [
      {
        行ID: 'S0000001',
        周: '2026W48',
        国家: cc1,
        产业: '手机',
        品牌: 'HUAWEI',
        型号: 'Mate 80 Pro',
        配置1: '12+512GB',
        配置2: '',
        配置3: '',
        配置4: '',
        销量: '1250',
        来源: 'PSI',
      },
    ];
    h.queryImpl = async () => ({
      total: salesRows.length,
      rows: salesRows.map((r) => ({ ...r })),
      columns: ['行ID', '周', '国家', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '销量', '来源'],
    });

    render(
      <AntApp>
        <SalesDetailPage canEdit />
      </AntApp>,
    );

    await screen.findByText('Mate 80 Pro');
    const row = document.querySelector('tr[data-row-key="S0000001"]') as HTMLElement;
    expect(row).toBeTruthy();

    fireEvent.click(within(row).getByRole('button', { name: '编辑销量' }));
    const qtyInput1 = within(row).getByLabelText('销量') as HTMLInputElement;
    fireEvent.change(qtyInput1, { target: { value: '9999' } });
    fireEvent.keyDown(qtyInput1, { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: true });
    fireEvent.keyDown(qtyInput1, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: false });
    expect(editSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();
    fireEvent.keyDown(qtyInput1, { key: 'Escape', code: 'Escape' });
    fireEvent.blur(qtyInput1);
    expect(editSpy).not.toHaveBeenCalled();
    expect(within(row).queryByText('9,999')).toBeNull();
    expect(within(row).getByText('1,250')).toBeTruthy();

    fireEvent.click(within(row).getByRole('button', { name: '编辑销量' }));
    const qtyInput2 = within(row).getByLabelText('销量') as HTMLInputElement;
    fireEvent.change(qtyInput2, { target: { value: '1888' } });
    fireEvent.keyDown(qtyInput2, { key: 'Enter', code: 'Enter', keyCode: 13 });
    fireEvent.blur(qtyInput2);

    expect(await within(row).findByText('1,888')).toBeTruthy();
    expect(editSpy).toHaveBeenCalledTimes(1);
    expect(editSpy).toHaveBeenCalledWith('S0000001', { 销量: '1888' });
    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    expect(dirtyBar.textContent).toContain('待保存 1 处');
  });

  it('SalesDetailPage 五格配置：编辑中仅本地暂存，IME/Esc 不写草稿，Enter 与区域外 blur 各合并写一次', async () => {
    const editSpy = vi.fn();
    h.draftEdit = editSpy;
    const salesRows: TableRow[] = [{
      行ID: 'S0000001', 周: '2026W48', 国家: cc1, 产业: '手机', 品牌: 'HUAWEI', 型号: 'Mate 80 Pro',
      配置1: '12+512GB', 配置2: '', 配置3: '', 配置4: '', 配置5: '', 销量: '1250', 来源: 'PSI',
    }];
    h.queryImpl = async () => ({
      total: 1,
      rows: salesRows.map((r) => ({ ...r })),
      columns: ['行ID', '周', '国家', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5', '销量', '来源'],
    });
    render(
      <AntApp>
        <SalesDetailPage canEdit />
      </AntApp>,
    );
    await screen.findByText('Mate 80 Pro');
    const row = document.querySelector('tr[data-row-key="S0000001"]') as HTMLElement;

    fireEvent.click(within(row).getByRole('button', { name: '编辑配置' }));
    const composingInput = within(row).getByLabelText('配置1');
    fireEvent.change(composingInput, { target: { value: '16+512GB' } });
    fireEvent.change(within(row).getByLabelText('配置2'), { target: { value: '5G' } });
    fireEvent.keyDown(composingInput, { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: true });
    fireEvent.keyDown(composingInput, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: false });
    expect(editSpy).not.toHaveBeenCalled();
    fireEvent.keyDown(composingInput, { key: 'Escape', code: 'Escape' });
    fireEvent.blur(composingInput, { relatedTarget: document.body });
    expect(editSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();
    expect(within(row).getByText('12+512GB')).toBeTruthy();
    expect(within(row).queryByText(/16\+512GB/)).toBeNull();

    fireEvent.click(within(row).getByRole('button', { name: '编辑配置' }));
    const enterInput = within(row).getByLabelText('配置1');
    fireEvent.change(enterInput, { target: { value: '16+512GB' } });
    fireEvent.change(within(row).getByLabelText('配置2'), { target: { value: '5G' } });
    fireEvent.keyDown(enterInput, { key: 'Enter', code: 'Enter', keyCode: 13 });
    fireEvent.blur(enterInput, { relatedTarget: document.body });
    expect(editSpy).toHaveBeenCalledTimes(1);
    expect(editSpy).toHaveBeenLastCalledWith('S0000001', { 配置1: '16+512GB', 配置2: '5G', 配置3: '', 配置4: '', 配置5: '' });

    fireEvent.click(within(row).getByRole('button', { name: '编辑配置' }));
    const config1 = within(row).getByLabelText('配置1');
    const config2 = within(row).getByLabelText('配置2');
    fireEvent.change(config1, { target: { value: '16+1TB' } });
    fireEvent.blur(config1, { relatedTarget: config2 });
    expect(editSpy).toHaveBeenCalledTimes(1);
    fireEvent.change(config2, { target: { value: 'LTE' } });
    fireEvent.blur(config2, { relatedTarget: document.body });
    expect(editSpy).toHaveBeenCalledTimes(2);
    expect(editSpy).toHaveBeenLastCalledWith('S0000001', { 配置1: '16+1TB', 配置2: 'LTE', 配置3: '', 配置4: '', 配置5: '' });
  });
});

describe('阶段4A fix1：真实 AutoComplete 活动选项的 IME 事件边界', () => {
  const activateOption = async (input: HTMLElement, value: string): Promise<void> => {
    fireEvent.mouseDown(input);
    fireEvent.change(input, { target: { value } });
    fireEvent.keyDown(input, { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 });
    await waitFor(() => {
      const active = document.querySelector('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-active');
      expect(active).not.toBeNull();
      expect(active!.textContent).toContain(value);
    });
  };

  const renderPrice = async (): Promise<{ row: HTMLElement; editSpy: ReturnType<typeof vi.fn> }> => {
    const editSpy = vi.fn();
    h.draftEdit = editSpy;
    const rows = [makePriceRow('D1', 'RU', '69990', '无权益')];
    h.queryImpl = async (table) => ({
      total: table === DISPLAY_PRICE_TABLE ? rows.length : 0,
      rows: table === DISPLAY_PRICE_TABLE ? rows.map((r) => ({ ...r })) : [],
      columns: table === DISPLAY_PRICE_TABLE ? DISPLAY_PRICE_COLUMNS : PRICE_COLUMNS,
    });
    render(
      <AntApp>
        <PriceDetailPage canEdit filters={{ 国家编码: 'RU' }} onFiltersChange={() => {}} />
      </AntApp>,
    );
    await screen.findByText('Mate 80 Pro');
    const row = document.querySelector('tr[data-row-key="D1"]') as HTMLElement;
    expect(row).toBeTruthy();
    return { row, editSpy };
  };

  const renderSales = async (): Promise<{ row: HTMLElement; editSpy: ReturnType<typeof vi.fn> }> => {
    const editSpy = vi.fn();
    h.draftEdit = editSpy;
    const rows: TableRow[] = [{
      行ID: 'S0000001', 周: '2026W48', 国家: cc1, 产业: '手机', 品牌: 'HUAWEI', 型号: 'Mate 80 Pro',
      配置1: '12+512GB', 配置2: '', 配置3: '', 配置4: '', 配置5: '', 销量: '1250', 来源: 'PSI',
    }];
    h.queryImpl = async () => ({
      total: 1,
      rows: rows.map((r) => ({ ...r })),
      columns: ['行ID', '周', '国家', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5', '销量', '来源'],
    });
    render(
      <AntApp>
        <SalesDetailPage canEdit />
      </AntApp>,
    );
    await screen.findByText('Mate 80 Pro');
    const row = document.querySelector('tr[data-row-key="S0000001"]') as HTMLElement;
    expect(row).toBeTruthy();
    return { row, editSpy };
  };

  it('PriceDetail AutoComplete 周选项：IME/229 不经 onSelect 提交或关闭，普通 Enter 仍选择一次', async () => {
    const { row, editSpy } = await renderPrice();
    fireEvent.doubleClick(row.querySelector('[aria-label^="周："]')!);
    const input = within(row).getByLabelText('周');
    await activateOption(input, '2026W47');

    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: true });
    fireEvent.keyUp(input, { key: 'Enter', code: 'Enter', keyCode: 13 });
    expect(editSpy).not.toHaveBeenCalled();
    expect(within(row).getByLabelText('周')).toBe(input);
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: false });
    fireEvent.keyUp(input, { key: 'Enter', code: 'Enter', keyCode: 229 });
    expect(editSpy).not.toHaveBeenCalled();
    expect(within(row).getByLabelText('周')).toBe(input);

    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: false });
    fireEvent.keyUp(input, { key: 'Enter', code: 'Enter', keyCode: 13 });
    expect(editSpy).toHaveBeenCalledTimes(1);
    expect(editSpy).toHaveBeenCalledWith('D1', { 周: '2026W47', 采集日期: '2026-11-18' });

    fireEvent.doubleClick(row.querySelector('[aria-label^="周："]')!);
    const escaped = within(row).getByLabelText('周');
    fireEvent.keyDown(escaped, { key: 'Escape', code: 'Escape' });
    fireEvent.blur(escaped);
    expect(editSpy).toHaveBeenCalledTimes(1);
  });

  it('PriceDetail CanonicalModelSelect：IME/229 不经 onAdopt 提交或关闭，普通 Enter 仍采纳一次', async () => {
    const { row, editSpy } = await renderPrice();
    fireEvent.doubleClick(row.querySelector('[aria-label^="型号："]')!);
    const input = within(row).getByLabelText('型号');
    await activateOption(input, 'Mate XT');

    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: true });
    fireEvent.keyUp(input, { key: 'Enter', code: 'Enter', keyCode: 13 });
    expect(editSpy).not.toHaveBeenCalled();
    expect(within(row).getByLabelText('型号')).toBe(input);
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: false });
    fireEvent.keyUp(input, { key: 'Enter', code: 'Enter', keyCode: 229 });
    expect(editSpy).not.toHaveBeenCalled();
    expect(within(row).getByLabelText('型号')).toBe(input);

    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: false });
    fireEvent.keyUp(input, { key: 'Enter', code: 'Enter', keyCode: 13 });
    expect(editSpy).toHaveBeenCalledTimes(1);
    expect(editSpy).toHaveBeenCalledWith('D1', { 型号: 'Mate XT' });

    fireEvent.doubleClick(row.querySelector('[aria-label^="型号："]')!);
    const escaped = within(row).getByLabelText('型号');
    fireEvent.keyDown(escaped, { key: 'Escape', code: 'Escape' });
    fireEvent.blur(escaped);
    expect(editSpy).toHaveBeenCalledTimes(1);
  });

  it('SalesDetail 共享 renderEditor 一参 commitNow：IME/229 不经 onSelect 提交，普通 Enter 仍选择一次', async () => {
    const { row, editSpy } = await renderSales();
    fireEvent.click(within(row).getByRole('button', { name: '编辑周' }));
    const input = within(row).getByLabelText('周');
    await activateOption(input, '2026W47');

    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: true });
    fireEvent.keyUp(input, { key: 'Enter', code: 'Enter', keyCode: 13 });
    expect(editSpy).not.toHaveBeenCalled();
    expect(within(row).getByLabelText('周')).toBe(input);
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: false });
    fireEvent.keyUp(input, { key: 'Enter', code: 'Enter', keyCode: 229 });
    expect(editSpy).not.toHaveBeenCalled();
    expect(within(row).getByLabelText('周')).toBe(input);

    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: false });
    fireEvent.keyUp(input, { key: 'Enter', code: 'Enter', keyCode: 13 });
    expect(editSpy).toHaveBeenCalledTimes(1);
    expect(editSpy).toHaveBeenCalledWith('S0000001', { 周: '2026W47' });

    fireEvent.click(within(row).getByRole('button', { name: '编辑周' }));
    const escaped = within(row).getByLabelText('周');
    fireEvent.keyDown(escaped, { key: 'Escape', code: 'Escape' });
    fireEvent.blur(escaped);
    expect(editSpy).toHaveBeenCalledTimes(1);
  });
});

describe('阶段4A fix2：MasterTables searchable Select 的 OptionList 顺序边界', () => {
  it('活动选项 IME/229 不提交，普通 Enter 选择一次；Esc、模糊搜索与 initialEditing 新行保持', async () => {
    const editSpy = vi.fn();
    h.draftEdit = editSpy;
    h.fetchAllImpl = async (table) => {
      const rows = table === '国家默认平台'
        ? [{ 行ID: 'C0000001', 国家编码: cc1, 国家名: '测试国', 默认平台: 'NOON' }]
        : [];
      return { total: rows.length, rows: rows.map((r) => ({ ...r })), columns: [] };
    };
    render(
      <AntApp>
        <MasterTablesPage canEdit />
      </AntApp>,
    );
    await screen.findByText('测试国');
    fireEvent.click(screen.getByRole('button', { name: '编辑默认平台' }));
    const input = await screen.findByLabelText('默认平台');
    const target = dimChannel.find((c) => c.country_code === cc1 && c.platform !== 'NOON')!.platform;
    const query = target.toLowerCase();
    fireEvent.change(input, { target: { value: query } });
    fireEvent.keyDown(input, { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, which: 40 });
    await waitFor(() => {
      const active = document.querySelector('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-active');
      expect(active).not.toBeNull();
      expect(active!.textContent).toBe(target);
    });

    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, isComposing: true });
    fireEvent.keyUp(input, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13 });
    expect(editSpy).not.toHaveBeenCalled();
    expect(screen.getByLabelText('默认平台')).toBe(input);
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 229, which: 229, isComposing: false });
    fireEvent.keyUp(input, { key: 'Enter', code: 'Enter', keyCode: 229, which: 229 });
    expect(editSpy).not.toHaveBeenCalled();
    expect(screen.getByLabelText('默认平台')).toBe(input);

    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, isComposing: false });
    fireEvent.keyUp(input, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13 });
    await waitFor(() => expect(editSpy).toHaveBeenCalledTimes(1));
    expect(editSpy).toHaveBeenCalledWith('C0000001', { 默认平台: target });

    fireEvent.click(screen.getByRole('button', { name: '编辑默认平台' }));
    const escaped = screen.getByLabelText('默认平台');
    fireEvent.keyDown(escaped, { key: 'Escape', code: 'Escape' });
    fireEvent.blur(escaped);
    expect(editSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /新增国家/ }));
    const newRowInput = await screen.findByLabelText('默认平台');
    fireEvent.change(newRowInput, { target: { value: 'NOON' } });
    await waitFor(() => expect(editSpy).toHaveBeenCalledTimes(2));
    expect(editSpy).toHaveBeenLastCalledWith(expect.stringMatching(/^__new_/), { 默认平台: 'NOON' });
  });
});

describe('P0-1 & P0-2 跨筛选切换 selectAllFiltered 异步竞态防护', () => {
  it('SalesDetailPage：点击「全选全部筛选」后立即切换搜索筛选，延迟返回的旧筛选全量行不会污染当前选中集', async () => {
    const staleAllGate = deferred<{ total: number; rows: TableRow[]; columns: string[] }>();
    const cols = ['行ID', '周', '国家', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '销量', '来源'];
    const page1Rows: TableRow[] = Array.from({ length: 50 }, (_, idx) => ({
      行ID: `S-OLD-${idx + 1}`,
      周: '2026W48',
      国家: cc1,
      产业: '手机',
      品牌: 'HUAWEI',
      型号: `Mate-${idx + 1}`,
      配置1: '12+512GB',
      配置2: '',
      配置3: '',
      配置4: '',
      销量: '100',
      来源: 'PSI',
    }));
    const filteredRow: TableRow = {
      行ID: 'S-NEW-1',
      周: '2026W48',
      国家: cc2,
      产业: '手机',
      品牌: 'APPLE',
      型号: 'iPhone 17 Pro',
      配置1: '256GB',
      配置2: '',
      配置3: '',
      配置4: '',
      销量: '300',
      来源: 'PSI',
    };

    h.queryImpl = async (_table, params) => {
      if (params.q === 'iPhone') {
        return { total: 1, rows: [{ ...filteredRow }], columns: cols };
      }
      // total > PAGE_SIZE(50)，迫使 selectAllFiltered 走异步 fetchAllRows 分支
      return { total: 65, rows: page1Rows.map((r) => ({ ...r })), columns: cols };
    };
    h.fetchAllImpl = () => staleAllGate.promise;

    render(
      <AntApp>
        <SalesDetailPage canEdit />
      </AntApp>,
    );

    await screen.findByText('Mate-1');
    const selectAllBtn = screen.getByTestId('sales-select-all');
    fireEvent.click(selectAllBtn);
    expect(fetchAllRows).toHaveBeenCalledTimes(1);

    // 在旧 fetchAllRows 返回前切换搜索词
    const searchInput = screen.getByLabelText('搜索销量表');
    fireEvent.change(searchInput, { target: { value: 'iPhone' } });
    await screen.findByText('iPhone 17 Pro');

    // 让旧筛选的 65 行全量响应延迟到达
    await act(async () => {
      staleAllGate.resolve({
        total: 65,
        rows: [
          ...page1Rows,
          ...Array.from({ length: 15 }, (_, i) => ({
            ...page1Rows[0],
            行ID: `S-OLD-OFFPAGE-${i + 51}`,
          })),
        ],
        columns: cols,
      });
      await staleAllGate.promise;
    });

    // 当前筛选下选中数必须保持 0，不得混入 S-OLD-* 行 ID
    expect(screen.queryByTestId('sales-clear-selection')).toBeNull();
    const batchDelBtn = screen.getByTestId('sales-batch-delete') as HTMLButtonElement;
    expect(batchDelBtn.disabled).toBe(true);
    expect(batchDelBtn.textContent).not.toContain('65');
  });

  it('PriceDetailPage：在 RU 筛选下点击「全选全部筛选」后立即切到 SA，延迟返回的 RU 全量行不会混入 SA 勾选集', async () => {
    const stalePriceAllGate = deferred<{ total: number; rows: TableRow[]; columns: string[] }>();
    const ruRows = [makePriceRow('RU-1', 'RU', '69990'), makePriceRow('RU-2', 'RU', '71990')];
    const saRows = [makePriceRow('SA-1', 'SA', '3599')];

    h.queryImpl = async (table, params) => {
      if (table !== DISPLAY_PRICE_TABLE) return { total: 0, rows: [], columns: PRICE_COLUMNS };
      const cc = params.filters?.['国家编码'];
      const list = cc === 'SA' ? saRows : ruRows;
      return { total: list.length, rows: list.map((r) => ({ ...r })), columns: DISPLAY_PRICE_COLUMNS };
    };
    h.fetchAllImpl = () => stalePriceAllGate.promise;

    function Host() {
      const [filters, setFilters] = useState<PriceFilters>({ 国家编码: 'RU' });
      return (
        <AntApp>
          <button type="button" data-testid="switch-to-sa" onClick={() => setFilters({ 国家编码: 'SA' })}>
            切换到SA
          </button>
          <PriceDetailPage canEdit filters={filters} onFiltersChange={setFilters} />
        </AntApp>
      );
    }

    render(<Host />);
    await waitFor(() => {
      expect(document.querySelector('tr[data-row-key="RU-1"]')).not.toBeNull();
    });

    // 触发 RU 的异步全选全部筛选
    fireEvent.click(screen.getByTestId('table-select-all'));
    expect(fetchAllRows).toHaveBeenCalledTimes(1);

    // 立即切换到 SA
    fireEvent.click(screen.getByTestId('switch-to-sa'));
    await waitFor(() => {
      expect(document.querySelector('tr[data-row-key="SA-1"]')).not.toBeNull();
    });

    // 延迟结算 RU 的陈旧全量结果
    await act(async () => {
      stalePriceAllGate.resolve({
        total: ruRows.length,
        rows: ruRows.map((r) => ({ ...r })),
        columns: DISPLAY_PRICE_COLUMNS,
      });
      await stalePriceAllGate.promise;
    });

    // SA 视图下不得出现任何勾选（既无清空选择按钮，批量删除按钮也处于禁用 0 选状态）
    expect(screen.queryByTestId('table-clear-selection')).toBeNull();
    const batchDeleteBtn = screen.getByTestId('table-batch-delete-btn') as HTMLButtonElement;
    expect(batchDeleteBtn.disabled).toBe(true);
    expect(batchDeleteBtn.textContent).not.toContain('（2）');
  });
});
