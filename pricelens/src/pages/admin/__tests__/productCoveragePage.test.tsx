// 产品覆盖页组件回归：真实数据包 + 内置链接运营表（mock adminApi.fetchAllRows 的链接表来源）。
// 验证：矩阵格子计数与模型一致、点格子出明细、「只看没有链接的产品」筛选、产业 Segmented 切换。
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { gunzipSync, strFromU8 } from 'fflate';
import tablesB64 from '../../../data/tables_static_gzip.b64.txt?raw';

const unb64 = (b64: string): Uint8Array => Uint8Array.from(atob(b64.trim()), (ch) => ch.charCodeAt(0));
const staticTables = JSON.parse(strFromU8(gunzipSync(unb64(tablesB64)))) as { tables: Record<string, { columns: string[]; rows: string[][] }> };
const lt = staticTables.tables['链接运营表'];
const linkRows = lt.rows.map((line) => Object.fromEntries(lt.columns.map((c, i) => [c, line[i] ?? ''])));

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    fetchAllRows: vi.fn(async (table: string) => {
      if (table === '链接运营表') return { total: linkRows.length, rows: linkRows, columns: lt.columns };
      return actual.fetchAllRows(table as Parameters<typeof actual.fetchAllRows>[0]);
    }),
  };
});

import ProductTreePage from '../ProductTreePage';
import { brandLabelOf } from '../../../components/BrandMark';
import { buildCoverageMatrix, coverageDetail } from '../productTreeModel';
import { dimChannel, dimProduct, dimRegion, factPriceWeekly } from '../../../data';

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

/** 等矩阵表渲染完（链接运营表 fetch 为 mock，但要过一帧） */
const waitMatrix = async (): Promise<void> => {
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

describe('产品覆盖页', () => {
  const matrix = buildCoverageMatrix({ regions: dimRegion, products: dimProduct, channels: dimChannel, facts: factPriceWeekly, linkRows, industry: '' });

  itPage('矩阵渲染：格子计数与模型一致，点品牌格出明细', async () => {
    render(<ProductTreePage />);
    await waitMatrix();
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
    render(<ProductTreePage />);
    await waitMatrix();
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
    render(<ProductTreePage />);
    await waitMatrix();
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
    render(<ProductTreePage />);
    await waitMatrix();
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
