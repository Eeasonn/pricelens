// ============================================================
// 价差与明细 · 直接导出 Excel（2026-12-01，Eason：价格明细要支持直接导出而不是复制）：
// ① 不再有「复制价差 / 复制明细」按钮，只有「导出 Excel」；② 导出的工作簿两个 sheet（价差、明细），
// 表头与表内列序一致（时间正序），价格 / 折扣率 / 价差是数值单元格（Excel 里按 0.0% / #,##0.00 显示）；
// ③ 多组时首列带组号；④ 文件名带国家 / 粒度 / 时间范围。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { unzipSync } from 'fflate';
import TrendTables from '../TrendTables';
import type { DetailBucket, TableGroup } from '../tableModel';
import type { CurrencyMode, Granularity, Series, SeriesPoint } from '../../../dataModel/types';
import type { XlsxMerge, XlsxSheet } from '../../../dataModel/xlsx';
import { buildXlsx, safeSheetName, safeFileName } from '../../../dataModel/xlsx';

const calls: { sheets: XlsxSheet[]; file: string }[] = [];
vi.mock('../../../dataModel/xlsx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/xlsx')>();
  return { ...actual, downloadXlsx: (sheets: XlsxSheet[], file: string) => { calls.push({ sheets, file }); } };
});

const gift = { kind: 'gift', promoName: '平台促销', headline: '赠品', detail: '赠品', endDate: '2026-02-20', remainingDays: 5 } as unknown as SeriesPoint['offer'] extends infer T ? NonNullable<T> extends { gift?: infer G } ? G : never : never;
const mkPoint = (n: number, price: number | null, rrp: number | null): SeriesPoint => ({
  bucketId: `20262${n}`,
  xLabel: `0${n}-15`,
  anchorDate: `2026-0${n}-15`,
  rrp,
  price,
  priceUsd: price,
  priceLocal: price != null ? price * 80 : null,
  rrpUsd: rrp,
  rrpLocal: rrp != null ? rrp * 80 : null,
  missing: price == null,
  offer: n === 2 ? ({ gift } as unknown as SeriesPoint['offer']) : null,
  url: '',
  shopName: '样例店铺',
  channelName: 'DNS',
});
const own: Series = { key: 'own-huawei-pura-90s-pro-max__12+256gb', isOwn: true, brand: 'HUAWEI', label: 'Pura 90s Pro Max 12+256', skuIds: ['s-own'], color: '#c7000b', points: [mkPoint(1, 1000, 1200), mkPoint(2, 1100, null), mkPoint(3, 1050, 1200), mkPoint(4, 990, 1200)] };
const cmp: Series = { key: 'cmp-apple-iphone-17-pro__12+256gb', isOwn: false, brand: 'APPLE', label: 'iPhone 17 Pro 12+256', skuIds: ['s-cmp'], color: '#1d1d1f', points: [mkPoint(1, 1200, 1300), mkPoint(2, 1210, 1300), mkPoint(3, 1190, 1300), mkPoint(4, null, 1300)] };
const groups: TableGroup[] = [{ id: 'g1', mainKey: own.key, series: [own, cmp] }];
const buckets: DetailBucket[] = own.points.map((p) => ({ id: p.bucketId, xLabel: p.xLabel, anchorDate: p.anchorDate }));

afterEach(() => { cleanup(); calls.length = 0; sessionStorage.clear(); });

describe('TrendTables · 导出 Excel', () => {
  it('只有「导出 Excel」按钮，复制按钮不再出现', () => {
    render(<TrendTables groups={groups} buckets={buckets} currency={'usd' as CurrencyMode} granularity={'week' as Granularity} />);
    expect(screen.getByTestId('export-detail-xlsx').textContent).toContain('导出 Excel');
    expect(screen.queryByText(/复制价差|复制明细/)).toBeNull();
  });

  it('点击导出：单组/分页签输出「价差、明细」两个 sheet，周粒度时间表头分两行写周与日期并纵向合并其余表头', () => {
    render(<TrendTables groups={groups} buckets={buckets} currency={'usd' as CurrencyMode} granularity={'week' as Granularity} />);
    fireEvent.click(screen.getByTestId('export-detail-xlsx'));
    expect(calls.length).toBe(1);
    const { sheets, file } = calls[0];
    expect(sheets.map((s) => s.name)).toEqual(['价差', '明细']);
    expect(file).toMatch(/^价差与明细-[A-Z]{2}-周-2026W21_2026W24\.xlsx$/);
    const expectedMerges: XlsxMerge[] = [
      { s: { r: 0, c: 0 }, e: { r: 1, c: 0 } },
      { s: { r: 0, c: 1 }, e: { r: 1, c: 1 } },
      { s: { r: 0, c: 2 }, e: { r: 1, c: 2 } },
    ];
    expect(sheets[0].headerRows).toBe(2);
    expect(sheets[0].merges).toEqual(expectedMerges);
    expect(sheets[1].headerRows).toBe(2);
    expect(sheets[1].merges).toEqual(expectedMerges);

    // 价差 sheet：双行表头 + 基准行 + 对比产品行
    const diff = sheets[0].rows;
    expect(diff[0].slice(0, 4)).toEqual(['主分析产品', '产品', '配置', '2026W21']);
    expect(diff[1].slice(0, 4)).toEqual(['', '', '', '01-15']);
    expect(diff).toHaveLength(4);
    expect(diff[2][0]).toContain('Pura 90s Pro Max');
    expect(diff[2][1]).toContain('基准折后价');
    expect(diff[2][3]).toEqual({ v: 1000, f: 'num' });
    expect(diff[3][1]).toBe('iPhone 17 Pro 12+256');
    expect(diff[3][3]).toEqual({ v: 0.2, f: 'pct' }); // 第 1 周：1200 vs 1000
    expect(diff[3][4]).toEqual({ v: 0.1, f: 'pct' }); // 第 2 周：1210 vs 1100
    expect(diff[3][6]).toBe('—'); // 对比产品第 4 周无价

    // 明细：双行表头 + 每个产品 5 行
    const detail = sheets[1].rows;
    expect(detail[0].slice(0, 4)).toEqual(['产品', '配置', '类型', '2026W21']);
    expect(detail[1].slice(0, 4)).toEqual(['', '', '', '01-15']);
    expect(detail[0].some((c) => String(c).includes('近4周'))).toBe(false);
    expect(detail).toHaveLength(2 + 10);
    // 列序：产品(0) 配置(1) 类型(2) 时间列从 3 起
    expect(detail[2][2]).toBe('RRP（USD）');
    expect(detail[2][3]).toEqual({ v: 1200, f: 'num' });
    expect(detail[2][4]).toBe('—'); // 主品第 2 周 RRP 为空
    expect(detail[3][2]).toBe('折后价（USD）');
    expect(detail[3][4]).toEqual({ v: 1100, f: 'num' });
    expect(detail[4][2]).toBe('折扣率');
    expect(detail[4][3]).toEqual({ v: 1000 / 1200 - 1, f: 'pct' });
    expect(detail[5][2]).toBe('平台');
    expect(detail[5][3]).toBe('DNS');
    expect(detail[6][2]).toBe('offer');
    expect(detail[6][4]).toBe('是否绑赠：赠品');
    expect(detail[6][3]).toBe('—');
  });

  it('多组下「分页签」导出含「价差、明细」两个 sheet 且带组列；切至「合并视图」只导出去重后的「明细」sheet（不含价差）', () => {
    const other: Series = {
      key: 'cmp-samsung-galaxy-s26__12+256gb',
      isOwn: false,
      brand: 'SAMSUNG',
      label: 'Galaxy S26 12+256',
      skuIds: ['s-other'],
      color: '#0000cc',
      points: [mkPoint(1, 900, 1000), mkPoint(2, 910, 1000), mkPoint(3, 920, 1000), mkPoint(4, 930, 1000)],
    };
    const multiGroups: TableGroup[] = [
      { id: 'g1', label: '第一组', mainKey: own.key, series: [own, cmp] },
      { id: 'g2', label: '第二组', mainKey: cmp.key, series: [cmp, other] },
    ];
    render(<TrendTables groups={multiGroups} buckets={buckets} currency={'usd' as CurrencyMode} granularity={'week' as Granularity} />);

    // 分页签模式导出：价差 + 明细，首列带「组」
    fireEvent.click(screen.getByTestId('export-detail-xlsx'));
    expect(calls[0].sheets.map((s) => s.name)).toEqual(['价差', '明细']);
    expect(calls[0].sheets[0].rows[0][0]).toBe('组');
    expect(calls[0].sheets[1].rows[0][0]).toBe('组');

    // 切换至合并视图导出：仅「明细」sheet，文件名「价格明细-...」，无「组」列且去重（3 款产品 × 5 行 = 15 行 + 2 行表头）
    fireEvent.click(within(screen.getByTestId('detail-layout-toggle')).getByText('合并视图'));
    fireEvent.click(screen.getByTestId('export-detail-xlsx'));
    expect(calls[1].sheets.map((s) => s.name)).toEqual(['明细']);
    expect(calls[1].file).toMatch(/^价格明细-[A-Z]{2}-周-2026W21_2026W24\.xlsx$/);
    expect(calls[1].sheets[0].rows[0][0]).toBe('产品');
    expect(calls[1].sheets[0].rows).toHaveLength(2 + 15);
  });

  it('缺周沿用（carrySingleGap）不参与页面产品价差与 Excel 价差 sheet 计算', () => {
    const cmpWithGap: Series = {
      ...cmp,
      points: [mkPoint(1, 1200, 1300), mkPoint(2, null, 1300), mkPoint(3, 1190, 1300), mkPoint(4, 1180, 1300)],
    };
    const { container } = render(
      <TrendTables
        groups={[{ id: 'g1', mainKey: own.key, series: [own, cmpWithGap] }]}
        buckets={buckets}
        currency={'usd' as CurrencyMode}
        granularity={'week' as Granularity}
        carrySingleGap
      />,
    );
    // 明细区展示 (沿用) 单元格
    expect(container.querySelectorAll('[data-carried-cell="true"]').length).toBe(1);
    // 导出 Excel 的价差 sheet 在第 2 周（沿用周）必须为 —（不拿沿用价算价差）
    fireEvent.click(screen.getByTestId('export-detail-xlsx'));
    const diffSheet = calls[0].sheets[0];
    expect(diffSheet.name).toBe('价差');
    expect(diffSheet.rows[3][3]).toEqual({ v: 0.2, f: 'pct' }); // 第 1 周实采：1200 vs 1000
    expect(diffSheet.rows[3][4]).toBe('—'); // 第 2 周仅沿用：不参与价差
  });

  it('开启明细表「美金 / 本币」双币开关后导出 Excel：明细 sheet 的 RRP 与折后价均写双币格式', () => {
    render(<TrendTables groups={groups} buckets={buckets} currency={'usd' as CurrencyMode} granularity={'week' as Granularity} />);
    fireEvent.click(screen.getByTestId('detail-dual-currency-toggle'));
    fireEvent.click(screen.getByTestId('export-detail-xlsx'));
    const detailRows = calls[0].sheets[1].rows;
    expect(detailRows[2][2]).toBe('RRP（USD）');
    expect(detailRows[2][3]).toBe('$1,200 / 96 000 ₽');
    expect(detailRows[3][2]).toBe('折后价（USD）');
    expect(detailRows[3][3]).toBe('$1,000 / 80 000 ₽');
  });
});

describe('TrendTables · 导出口径（2026-12-04 审计 B-17 / B-25）', () => {
  it('文件名随卡片标题；无价差基准（只看价格）时不输出只有表头的空「价差」sheet', () => {
    const noBase: TableGroup[] = [{ id: 'g1', mainKey: null, series: [own, cmp] }];
    render(<TrendTables groups={noBase} buckets={buckets} currency={'usd' as CurrencyMode} granularity={'week' as Granularity} title="分列价格明细" baseCaption="价差基准" />);
    fireEvent.click(screen.getByTestId('export-detail-xlsx'));
    expect(calls[0].file).toBe('分列价格明细-XX-周-2026W21_2026W24.xlsx'.replace('XX', calls[0].file.split('-')[1]));
    expect(calls[0].sheets.map((s) => s.name)).toEqual(['明细']);
    // 产品名与界面同一个函数（productNameOf）：型号不在产品树 → 与界面一样保留系列标签原样
    expect(calls[0].sheets[0].rows[2].slice(0, 3)).toEqual(['Pura 90s Pro Max 12+256', expect.any(String), 'RRP（USD）']);
  });

  it('产品组导出 Excel：「组」列写组名（Mate XT / 自定义旗舰组），「价差基准」列仍保留基准产品名；mergedOnly 只导出去重「明细」sheet', () => {
    const other: Series = {
      key: 'cmp-samsung-galaxy-s26__12+256gb',
      isOwn: false,
      brand: 'SAMSUNG',
      label: 'Galaxy S26 12+256',
      skuIds: ['s-other'],
      color: '#0000cc',
      points: [mkPoint(1, 900, 1000), mkPoint(2, 910, 1000), mkPoint(3, 920, 1000), mkPoint(4, 930, 1000)],
    };
    const namedGroups: TableGroup[] = [
      { id: 'g1', label: 'Mate XT', mainKey: own.key, series: [own, cmp] },
      { id: 'g2', label: '自定义旗舰组', mainKey: cmp.key, series: [cmp, other] },
    ];
    const r = render(
      <TrendTables
        groups={namedGroups}
        buckets={buckets}
        currency={'usd' as CurrencyMode}
        granularity={'week' as Granularity}
        baseCaption="价差基准"
      />,
    );
    fireEvent.click(screen.getByTestId('export-detail-xlsx'));
    expect(calls[0].sheets.map((s) => s.name)).toEqual(['价差', '明细']);
    // 价差 sheet：组列 = 准确组名；价差基准列 = 基准产品名
    expect(calls[0].sheets[0].rows[2][0]).toBe('Mate XT');
    expect(calls[0].sheets[0].rows[2][1]).toContain('Pura 90s Pro Max');
    expect(calls[0].sheets[0].rows[4][0]).toBe('自定义旗舰组');
    expect(calls[0].sheets[0].rows[4][1]).toContain('iPhone 17 Pro');
    // 明细 sheet：组列 = 准确组名
    expect(calls[0].sheets[1].rows[2][0]).toBe('Mate XT');
    expect(calls[0].sheets[1].rows[2 + 10][0]).toBe('自定义旗舰组');

    // mergedOnly=true：仅导出「明细」sheet，无「价差」sheet、无「组」列
    r.rerender(
      <TrendTables
        groups={namedGroups}
        buckets={buckets}
        currency={'usd' as CurrencyMode}
        granularity={'week' as Granularity}
        title="价格明细"
        mergedOnly
      />,
    );
    fireEvent.click(screen.getByTestId('export-detail-xlsx'));
    expect(calls[1].sheets.map((s) => s.name)).toEqual(['明细']);
    expect(calls[1].sheets[0].rows[0][0]).toBe('产品');
    expect(calls[1].sheets[0].rows).toHaveLength(2 + 15);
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
    expect(dec(files['xl/styles.xml'])).toContain('<xf numFmtId="3" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/>');
    const s1 = dec(files['xl/worksheets/sheet1.xml']);
    expect(s1).toContain('<c r="A1" t="inlineStr" s="3"><is><t xml:space="preserve">产品</t></is></c>');
    expect(s1).toContain('A &amp; B &lt;x&gt;');
    expect(s1).toContain('<c r="B2" s="1"><v>0.2</v></c>');
    expect(s1).toContain('<c r="C2" s="2"><v>1282</v></c>');
    expect(s1).toContain('<c r="B3" s="8"><v>3.5</v></c>');
    expect(s1).not.toContain('<c r="C3"'); // 空单元格不输出
    expect(s1).not.toContain('<mergeCells'); // 单行表头不生成 mergeCells
    expect(dec(files['xl/worksheets/sheet2.xml'])).toContain('只有文本');
    expect(files['[Content_Types].xml']).toBeDefined();
  });
  it('双行表头与纵向 mergeCells：前 headerRows 行带表头样式、冻结 A3、并按 A1:A2 格式写出 mergeCells', () => {
    const bytes = buildXlsx([{
      name: '明细',
      rows: [
        ['产品', '配置', '类型', '2026W41'],
        ['', '', '', '10-07'],
        ['Pura 90s', '12+256', '折后价', { v: 818, f: 'num' }],
      ],
      headerRows: 2,
      merges: [
        { s: { r: 0, c: 0 }, e: { r: 1, c: 0 } },
        { s: { r: 0, c: 1 }, e: { r: 1, c: 1 } },
        { s: { r: 0, c: 2 }, e: { r: 1, c: 2 } },
      ],
    }]);
    const s1 = dec(unzipSync(bytes)['xl/worksheets/sheet1.xml']);
    expect(s1).toContain('<pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/>');
    expect(s1).toContain('<c r="D1" t="inlineStr" s="3"><is><t xml:space="preserve">2026W41</t></is></c>');
    expect(s1).toContain('<c r="A2" s="3"/>');
    expect(s1).toContain('<c r="D2" t="inlineStr" s="3"><is><t xml:space="preserve">10-07</t></is></c>');
    expect(s1).toContain('<mergeCells count="3"><mergeCell ref="A1:A2"/><mergeCell ref="B1:B2"/><mergeCell ref="C1:C2"/></mergeCells>');
    expect(s1.indexOf('</sheetData>')).toBeLessThan(s1.indexOf('<mergeCells'));
  });
  it('2026-12-04 审计：单元格里的 XML 非法字符（控制字符 / 孤立代理项 / U+FFFF）被剔除，文件不损坏；制表换行与 emoji 保留', () => {
    const bytes = buildXlsx([{ name: 'S', rows: [['\u0001赠品\u0007\u000B一\u0000', `孤立代理\uD83D`, `emoji 😀 正常`, 'a\tb\nc\rd', '\uFFFF']] }]);
    const s1 = dec(unzipSync(bytes)['xl/worksheets/sheet1.xml']);
    expect(s1).toContain('<t xml:space="preserve">赠品一</t></is></c>');
    expect(s1).toContain('孤立代理</t>');
    expect(s1).toContain('emoji 😀 正常');
    expect(s1).toContain('a\tb\nc\rd');
    expect(s1).toContain('<t xml:space="preserve"></t></is></c>');
    // 整个 sheet 里不再有 XML 非法字符
    // eslint-disable-next-line no-control-regex
    expect(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/.test(s1)).toBe(false);
  });
  it('sheet 名 / 文件名收敛', () => {
    expect(safeSheetName('a:b\\c/d?e*f[g]')).toBe('a b c d e f g');
    expect(safeSheetName('x'.repeat(40))).toHaveLength(31);
    expect(safeSheetName('')).toBe('Sheet');
    expect(safeFileName('价差与明细/ZA:周 10-07_10-28.xlsx')).toBe('价差与明细-ZA-周-10-07_10-28.xlsx');
  });
});
