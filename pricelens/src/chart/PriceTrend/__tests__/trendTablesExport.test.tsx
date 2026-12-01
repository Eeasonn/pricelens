// ============================================================
// 价差与明细 · 直接导出 Excel（2026-12-01，Eason：价格明细要支持直接导出而不是复制）：
// ① 不再有「复制价差 / 复制明细」按钮，只有「导出 Excel」；② 导出的工作簿两个 sheet（价差、明细），
// 表头与表内列序一致（时间正序），价格 / 折扣率 / 价差是数值单元格（Excel 里按 0.0% / #,##0.00 显示）；
// ③ 多组时首列带组号；④ 文件名带国家 / 粒度 / 时间范围。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { unzipSync } from 'fflate';
import TrendTables from '../TrendTables';
import type { DetailBucket, TableGroup } from '../tableModel';
import type { CurrencyMode, Granularity, Series, SeriesPoint } from '../../../dataModel/types';
import { buildXlsx, safeSheetName, safeFileName } from '../../../dataModel/xlsx';

const calls: { sheets: { name: string; rows: unknown[][] }[]; file: string }[] = [];
vi.mock('../../../dataModel/xlsx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/xlsx')>();
  return { ...actual, downloadXlsx: (sheets: { name: string; rows: unknown[][] }[], file: string) => { calls.push({ sheets, file }); } };
});

const gift = { kind: 'gift', promoName: '平台促销', headline: '赠品', detail: '赠品', endDate: '2026-02-20', remainingDays: 5 } as unknown as SeriesPoint['offer'] extends infer T ? NonNullable<T> extends { gift?: infer G } ? G : never : never;
const mkPoint = (n: number, price: number | null, rrp: number | null): SeriesPoint => ({
  bucketId: `20262${n}`, xLabel: `0${n}-15`, anchorDate: `2026-0${n}-15`, rrp, price, missing: price == null, offer: n === 2 ? ({ gift } as unknown as SeriesPoint['offer']) : null, url: '', shopName: '样例店铺', channelName: 'DNS',
});
const own: Series = { key: 'own-huawei-pura-90s-pro-max__12+256gb', isOwn: true, brand: 'HUAWEI', label: 'Pura 90s Pro Max 12+256', skuIds: ['s-own'], color: '#c7000b', points: [mkPoint(1, 1000, 1200), mkPoint(2, 1100, null), mkPoint(3, 1050, 1200), mkPoint(4, 990, 1200)] };
const cmp: Series = { key: 'cmp-apple-iphone-17-pro__12+256gb', isOwn: false, brand: 'APPLE', label: 'iPhone 17 Pro 12+256', skuIds: ['s-cmp'], color: '#1d1d1f', points: [mkPoint(1, 1200, 1300), mkPoint(2, 1210, 1300), mkPoint(3, 1190, 1300), mkPoint(4, null, 1300)] };
const groups: TableGroup[] = [{ id: 'g1', mainKey: own.key, series: [own, cmp] }];
const buckets: DetailBucket[] = own.points.map((p) => ({ id: p.bucketId, xLabel: p.xLabel, anchorDate: p.anchorDate }));

afterEach(() => { cleanup(); calls.length = 0; });

describe('TrendTables · 导出 Excel', () => {
  it('只有「导出 Excel」按钮，复制按钮不再出现', () => {
    render(<TrendTables groups={groups} buckets={buckets} fourWeekChanges={new Map([[own.key, 0.05]])} currency={'usd' as CurrencyMode} granularity={'week' as Granularity} />);
    expect(screen.getByTestId('export-detail-xlsx').textContent).toContain('导出 Excel');
    expect(screen.queryByText(/复制价差|复制明细/)).toBeNull();
  });

  it('点击导出：两个 sheet（价差、明细），数值单元格，列序与表一致，文件名带国家 / 粒度 / 时间', () => {
    render(<TrendTables groups={groups} buckets={buckets} fourWeekChanges={new Map([[own.key, 0.05]])} currency={'usd' as CurrencyMode} granularity={'week' as Granularity} />);
    fireEvent.click(screen.getByTestId('export-detail-xlsx'));
    expect(calls.length).toBe(1);
    const { sheets, file } = calls[0];
    expect(sheets.map((s) => s.name)).toEqual(['价差', '明细']);
    expect(file).toMatch(/^价差与明细-[A-Z]{2}-周-.+_.+\.xlsx$/);
    // 价差：表头 = 基准 / 产品 / 配置 / 时间（正序）；只有对比产品行；第 1 周 1200 vs 1000 = +20%
    const diff = sheets[0].rows;
    expect(diff[0].slice(0, 4)).toEqual(['主分析产品', '产品', '配置', expect.any(String)]);
    expect(diff).toHaveLength(2);
    expect(diff[1][1]).toBe('iPhone 17 Pro 12+256'); // 测试夹具的型号不在产品树里，产品名保留原样（真实数据会拆成 品牌+型号 / 配置两列）
    expect(diff[1][3]).toEqual({ v: 0.2, f: 'pct' }); // 第 1 周：1200 vs 1000
    expect(diff[1][4]).toEqual({ v: 0.1, f: 'pct' }); // 第 2 周：1210 vs 1100
    expect(diff[1][6]).toBe('—'); // 对比产品第 4 周无价
    // 明细：每个产品 5 行；RRP 行带近 4 周环比（数值）；价格为数值单元格；平台 / offer 为文本
    const detail = sheets[1].rows;
    expect(detail[0].slice(0, 5)).toEqual(['产品', '配置', '类型', '近4周环比', expect.any(String)]);
    expect(detail).toHaveLength(1 + 10);
    // 列序：产品(0) 配置(1) 类型(2) 近4周环比(3) 时间列从 4 起
    expect(detail[1][2]).toBe('RRP（USD）');
    expect(detail[1][3]).toEqual({ v: 0.05, f: 'pct' });
    expect(detail[1][4]).toEqual({ v: 1200, f: 'num' });
    expect(detail[1][5]).toBe('—'); // 主品第 2 周 RRP 为空
    expect(detail[2][2]).toBe('折后价（USD）');
    expect(detail[2][3]).toBe(''); // 近 4 周环比只在 RRP 行输出
    expect(detail[2][5]).toEqual({ v: 1100, f: 'num' });
    expect(detail[3][2]).toBe('折扣率');
    expect(detail[3][4]).toEqual({ v: 1000 / 1200 - 1, f: 'pct' });
    expect(detail[4][2]).toBe('平台-店铺');
    expect(detail[4][4]).toBe('DNS');
    expect(detail[5][2]).toBe('offer');
    expect(detail[5][5]).toBe('赠品');
    expect(detail[5][4]).toBe('—');
  });
});

describe('dataModel/xlsx · 最小 OOXML 写出器', () => {
  const dec = (b: Uint8Array) => new TextDecoder().decode(b);
  it('两个 sheet 的 zip 结构完整：workbook 列出 sheet、样式含 0.0% 自定义格式、单元格类型与样式对应', () => {
    const bytes = buildXlsx([
      { name: '价差: 测试/一', rows: [['产品', 'W41', 'W42'], ['A & B <x>', { v: 0.2, f: 'pct' }, { v: 1282, f: 'num' }], ['', 3.5, null]] },
      { name: '价差: 测试/一', rows: [['只有文本']] },
    ]);
    const files = unzipSync(bytes);
    const wb = dec(files['xl/workbook.xml']);
    expect(wb).toContain('<sheet name="价差 测试 一" sheetId="1"');
    expect(wb).toContain('<sheet name="价差 测试 一-2" sheetId="2"');
    expect(dec(files['xl/styles.xml'])).toContain('<numFmt numFmtId="164" formatCode="0.0%"/>');
    const s1 = dec(files['xl/worksheets/sheet1.xml']);
    expect(s1).toContain('<c r="A1" t="inlineStr" s="3"><is><t xml:space="preserve">产品</t></is></c>');
    expect(s1).toContain('A &amp; B &lt;x&gt;');
    expect(s1).toContain('<c r="B2" s="1"><v>0.2</v></c>');
    expect(s1).toContain('<c r="C2" s="2"><v>1282</v></c>');
    expect(s1).toContain('<c r="B3" s="2"><v>3.5</v></c>');
    expect(s1).not.toContain('<c r="C3"'); // 空单元格不输出
    expect(dec(files['xl/worksheets/sheet2.xml'])).toContain('只有文本');
    expect(files['[Content_Types].xml']).toBeDefined();
  });
  it('sheet 名 / 文件名收敛', () => {
    expect(safeSheetName('a:b\\c/d?e*f[g]')).toBe('a b c d e f g');
    expect(safeSheetName('x'.repeat(40))).toHaveLength(31);
    expect(safeSheetName('')).toBe('Sheet');
    expect(safeFileName('价差与明细/ZA:周 10-07_10-28.xlsx')).toBe('价差与明细-ZA-周-10-07_10-28.xlsx');
  });
});
