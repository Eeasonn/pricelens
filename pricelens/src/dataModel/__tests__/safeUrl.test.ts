// @vitest-environment node
// 外链协议白名单（2026-12-04 审计 B-16 / C-20）：链接来自人工录入 / 导入表，只放行 http(s)。
// 现网链接运营表里有 852 格「打开链接」（抓取时抓到了链接文字而不是地址）——此前原样进 href，
// 变成站内相对路径（点开 404）；现在不渲染成链接。
import { describe, expect, it } from 'vitest';
import { safeHttpUrl } from '../safeUrl';

describe('safeHttpUrl · 外链协议白名单', () => {
  it('放行 http / https 绝对地址（两端空白去掉）', () => {
    expect(safeHttpUrl('https://example.com/p/1?a=1&b=2')).toBe('https://example.com/p/1?a=1&b=2');
    expect(safeHttpUrl('  http://example.com/x ')).toBe('http://example.com/x');
    expect(safeHttpUrl('HTTPS://example.com')).toBe('HTTPS://example.com');
  });

  it('javascript: / data: / vbscript: 一律拦下（大小写、空白、控制字符变体都算）', () => {
    for (const bad of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      ' javascript:alert(1)',
      'java\tscript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
    ]) expect(safeHttpUrl(bad), bad).toBe('');
  });

  it('站内相对路径 / 协议相对地址 / 普通文字 / 空值 → 空串', () => {
    expect(safeHttpUrl('打开链接')).toBe('');
    expect(safeHttpUrl('/admin')).toBe('');
    expect(safeHttpUrl('//example.com/x')).toBe('');
    expect(safeHttpUrl('example.com')).toBe('');
    expect(safeHttpUrl('')).toBe('');
    expect(safeHttpUrl('   ')).toBe('');
    expect(safeHttpUrl('https://')).toBe('');
  });

  it('解析合法商品地址，保留路径、查询参数和片段之间的边界', () => {
    expect(safeHttpUrl('https://example.com/a /')).toBe('https://example.com/a/');
    expect(safeHttpUrl('https://example.com/a b?x=a+b#blue')).toBe('https://example.com/a%20b?x=a+b#blue');
    expect(safeHttpUrl('https://example.com/a?x=%7B%22id%22%3A1%7D\\')).toBe('https://example.com/a?x=%7B%22id%22%3A1%7D');
    for (const bad of ['https://?x=a', 'https://bad host', 'https://example.com:70000/x', 'http:link',
      'https://example.com/a https://example.com/b', 'https://example.com/a?x=a b',
      'https://example.com/a\nhttps://example.com/b', 'https://example.com/a?x=%7Bbad%7D\\']) {
      expect(safeHttpUrl(bad), bad).toBe('');
    }
  });

  it('非字符串（null / undefined / 数字）不抛错', () => {
    expect(safeHttpUrl(null)).toBe('');
    expect(safeHttpUrl(undefined)).toBe('');
    expect(safeHttpUrl(42)).toBe('');
  });
});
