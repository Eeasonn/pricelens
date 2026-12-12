import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { buildXlsx, isFormulaTriggerString, safeSheetName } from '../xlsx';

const decode = (bytes: Uint8Array): string => strFromU8(bytes);

describe('dataModel/xlsx · 客户端 Excel 导出安全与规范加固 [R-P1-8]', () => {
  it('safeSheetName 剥离首尾单引号、避让 Excel 保留字 History、码点级截断不拆代理对', () => {
    expect(safeSheetName("'沙特手机'")).toBe('沙特手机');
    expect(safeSheetName("'''")).toBe('Sheet');
    expect(safeSheetName('History')).toBe('History_1');
    expect(safeSheetName('history')).toBe('History_1');
    expect(safeSheetName("'HISTORY'")).toBe('History_1');

    // 第 31 个字符恰好是单引号时，截断后二次剥离尾引号
    expect(safeSheetName(`${'a'.repeat(30)}'b`)).toBe('a'.repeat(30));

    // Emoji 代理对（增补平面字符）按码点截断，绝不产生孤立代理项
    const emojiSheet = safeSheetName('😀'.repeat(40));
    expect([...emojiSheet]).toHaveLength(31);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(emojiSheet)).toBe(false);
  });

  it('buildXlsx 大小写不敏感去重，且 k >= 10 时总码点长度严格 ≤ 31、不拆代理对', () => {
    const longEmojiBase = `${'测'.repeat(28)}😀😀😀`;
    const sheets = [
      { name: 'Saudi', rows: [['A']] },
      { name: 'saudi', rows: [['B']] },
      { name: 'SAUDI', rows: [['C']] },
      ...Array.from({ length: 12 }, () => ({ name: longEmojiBase, rows: [['X']] })),
    ];

    const files = unzipSync(buildXlsx(sheets));
    const wb = decode(files['xl/workbook.xml']);

    const names = Array.from(wb.matchAll(/<sheet name="([^"]+)"/g), (m) => m[1]);
    expect(names.slice(0, 3)).toEqual(['Saudi', 'saudi-2', 'SAUDI-3']);
    expect(names).toHaveLength(15);

    const lowerSet = new Set(names.map((n) => n.toLowerCase()));
    expect(lowerSet.size).toBe(names.length);

    for (const n of names) {
      expect([...n].length).toBeLessThanOrEqual(31);
      expect(n.startsWith("'")).toBe(false);
      expect(n.endsWith("'")).toBe(false);
      expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(n)).toBe(false);
    }
    expect(names[names.length - 1]).toMatch(/-12$/);
  });

  it('公式触发字符串（= + - @ \\t \\r）挂载 quotePrefix="1" 样式，合法有符号数字保持普通文本样式', () => {
    expect(isFormulaTriggerString('=CMD|\' /C calc\'!A0')).toBe(true);
    expect(isFormulaTriggerString('-200元券')).toBe(true);
    expect(isFormulaTriggerString('+赠耳机')).toBe(true);
    expect(isFormulaTriggerString('@official')).toBe(true);
    expect(isFormulaTriggerString('\t=SUM(A1)')).toBe(true);
    expect(isFormulaTriggerString('\r=1+1')).toBe(true);

    expect(isFormulaTriggerString('-12.5')).toBe(false);
    expect(isFormulaTriggerString('+100')).toBe(false);
    expect(isFormulaTriggerString('2026')).toBe(false);
    expect(isFormulaTriggerString('—')).toBe(false);

    const files = unzipSync(
      buildXlsx([
        {
          name: '促销测试',
          rows: [
            ['=危险表头', '正常表头', '金额'],
            ['-200元券', '=SUM(A1:A2)', '-12.5'],
          ],
        },
      ]),
    );
    const stylesXml = decode(files['xl/styles.xml']);
    expect(stylesXml).toContain('quotePrefix="1"');

    const sheetXml = decode(files['xl/worksheets/sheet1.xml']);
    // 表头公式前缀走 s="5"，正常表头走 s="3"
    expect(sheetXml).toContain('<c r="A1" t="inlineStr" s="5">');
    expect(sheetXml).toContain('<c r="B1" t="inlineStr" s="3">');
    // 正文公式触发串走 s="4"，合法负数字串 "-12.5" 走普通 s="0"
    expect(sheetXml).toContain('<c r="A2" t="inlineStr" s="4"><is><t xml:space="preserve">-200元券</t></is></c>');
    expect(sheetXml).toContain('<c r="B2" t="inlineStr" s="4"><is><t xml:space="preserve">=SUM(A1:A2)</t></is></c>');
    expect(sheetXml).toContain('<c r="C2" t="inlineStr" s="0"><is><t xml:space="preserve">-12.5</t></is></c>');
  });

  it('buildXlsx([]) 自动兜底空 Sheet1，且仅当 rows.length > headerRows && headerRows > 0 时输出冻结窗格', () => {
    const emptyFiles = unzipSync(buildXlsx([]));
    const emptyWb = decode(emptyFiles['xl/workbook.xml']);
    const emptySheet = decode(emptyFiles['xl/worksheets/sheet1.xml']);
    expect(emptyWb).toContain('<sheet name="Sheet1" sheetId="1"');
    expect(emptySheet).not.toContain('state="frozen"');

    const headerOnlyFiles = unzipSync(buildXlsx([{ name: '仅表头', rows: [['列1', '列2']], headerRows: 1 }]));
    expect(decode(headerOnlyFiles['xl/worksheets/sheet1.xml'])).not.toContain('state="frozen"');

    const zeroHeaderFiles = unzipSync(buildXlsx([{ name: '无表头', rows: [['a'], ['b']], headerRows: 0 }]));
    expect(decode(zeroHeaderFiles['xl/worksheets/sheet1.xml'])).not.toContain('state="frozen"');

    const withBodyFiles = unzipSync(buildXlsx([{ name: '含数据', rows: [['列1'], ['值1']], headerRows: 1 }]));
    expect(decode(withBodyFiles['xl/worksheets/sheet1.xml'])).toContain('state="frozen"');
  });
});
