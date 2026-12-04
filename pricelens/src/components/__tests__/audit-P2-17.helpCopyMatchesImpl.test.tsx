// ============================================================
// 2026-11-29 审计修复 P2-17：「数据口径说明」弹窗与渠道浮层的取价规则文案仍是旧回退链。
// 页头问号弹窗是全站取价规则的唯一说明——文案与实现对不上，用户会按错误的口径理解价格。
// 只改不实的句子：
//  · 取价链：旧「优先默认店铺 → 未设置取预填主店 → 仍无取默认平台」；实际 effectiveChannelIds
//    = 产品级默认店铺覆盖 → 国家级默认店铺覆盖 → 国家默认平台的全部渠道内每周最低价
//    （没有「预填主店」这一步）。
//  · 时间一节：仍在描述已退役的「已固定时间范围」提示条与「回自动」按钮。
//  · 质量一节：仍在描述已删除（2026-11-28）的异常价格「只标记不剔除」三规则；现行是
//    「零 / 负价、低于参照价 5% 的行不参与取最低」。
//  · RRP 一句「不随版本」：多版本组现为逐 SKU RRP 均值（P1-6）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import DataHelpModal from '../DataHelpModal';
import { effectiveChannelIds } from '../../dataModel/aggregate';

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: false, media: query, onchange: null,
      addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    })),
  });
});
afterEach(() => {
  cleanup();
});

// antd Modal 把内容渲染在 document.body 的 portal 里
const helpText = (): string => document.body.textContent ?? "";

describe('P2-17 · 口径说明与实现一致', () => {
  it('取价链：说明与 effectiveChannelIds 的实际结果一致——默认口径 = 国家默认平台', () => {
    render(<DataHelpModal open onClose={() => undefined} />);
    // 默认口径 = 国家默认平台（2026-12-01：渠道 = 国家 × 平台，一个平台一个渠道；
    // 2026-12-04 审计 D-12：说明按真实层级写——「国家默认平台的最低在架价」，不再提「全部渠道 / 默认店铺」）
    const mx = effectiveChannelIds('MX', null);
    expect(mx.length).toBeGreaterThanOrEqual(1);
    expect(new Set(mx.map((id) => id.split(':')[1])).size).toBe(1);
    const text = helpText();
    expect(text).toContain('默认平台');
    expect(text).toContain('国家默认平台的最低在架价');
    expect(text).not.toContain('预填主店');
    expect(text).not.toContain('默认店铺');
  });

  it('不再描述已退役的「已固定时间范围」提示条与「回自动」按钮', () => {
    render(<DataHelpModal open onClose={() => undefined} />);
    const text = helpText();
    expect(text).not.toContain('已固定时间范围');
    expect(text).not.toContain('回自动');
  });

  it('质量一节：描述现行行级剔除，不再描述已删除的「只标记不剔除」三规则', () => {
    render(<DataHelpModal open onClose={() => undefined} />);
    const text = helpText();
    expect(text).not.toContain('只标记');
    expect(text).not.toContain('中位价 40%');
    expect(text).not.toContain('单周异常跳变');
    expect(text).toContain('不参与取价');
    expect(text).toContain('5%');
  });

  it('RRP：不再说「不随版本」——多版本组是逐 SKU 划线价的均值', () => {
    render(<DataHelpModal open onClose={() => undefined} />);
    const text = helpText();
    expect(text).not.toContain('不随渠道 / 版本 / 筛选变化');
    expect(text).toContain('均值');
  });

  it('业务语义表述不含工程细节：口径说明里不出现变更日期（独立评审 n5）', () => {
    render(<DataHelpModal open onClose={() => undefined} />);
    const text = helpText();
    expect(text).not.toMatch(/20\d\d-\d\d(?:-\d\d)?\s*起/);
    expect(text).not.toMatch(/（20\d\d-\d\d/);
  });
});
