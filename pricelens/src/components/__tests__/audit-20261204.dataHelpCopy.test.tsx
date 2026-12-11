// ============================================================
// 2026-12-04 审计修复 D 批 · 「数据口径说明」与实现对齐（D-01 / D-02 / D-03 / D-24 / D-12）：
// 页头问号弹窗是全站取价规则唯一的说明。审计发现四类问题——
//  · D-01：大段描述已下线的功能（预警中心 / 铃铛 / 量价走势 / 成本销毛带 / 销量上限编辑 / 已退役的「自动时间」）；
//  · D-02：「图下轨道是查看窗口…不改变筛选范围」与现行时间轨语义相反（轨道 = 筛选范围编辑器）；
//  · D-03：表数写死 10（实际 11）、大促档期写成「只读维表」、「配置页」已改名「数据管理」；
//  · D-24：「默认取价格最低的版本」与实现相反（现行 = 有价周数最多，mostDataColorSku）；
//  · D-12：取价说明仍写「设了默认店铺…」「平台 → 渠道 → 卖家」，数据重构后只剩平台一层。
// 只锁文案事实，不锁版式。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import DataHelpModal from '../DataHelpModal';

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
const helpText = (): string => document.body.textContent ?? '';

describe('D-01 · 口径说明不再描述已下线的功能', () => {
  it('预警中心 / 铃铛 / 量价走势 / 成本销毛带 / 销量上限编辑：已下线功能的词一律不出现', () => {
    render(<DataHelpModal open onClose={() => undefined} />);
    const text = helpText();
    for (const gone of ['预警中心', '铃铛', '量价走势', '量价面板', '成本与销毛', '经典呈现', '本组对比', '超出当前上限', '可显示，当前无数据', '定位预警', '价格优势']) {
      expect(text, `不应出现「${gone}」`).not.toContain(gone);
    }
  });

  it('「价格预警」一节连同顶部锚点一并撤下', () => {
    render(<DataHelpModal open onClose={() => undefined} />);
    const nav = screen.getByRole('navigation', { name: '口径说明章节' });
    expect(within(nav).queryByRole('button', { name: '预警' })).toBeNull();
    const headings = Array.from(document.body.querySelectorAll('h4')).map((h) => h.textContent ?? '');
    expect(headings.some((h) => h.includes('价格预警'))).toBe(false);
    expect(headings.some((h) => h.includes('销量口径'))).toBe(true);
  });

  it('「自动时间」按钮已退役：不再写「打开自动时」「可随时改回」，默认窗口按现行 周 8 / 月 6 / 季 4', () => {
    render(<DataHelpModal open onClose={() => undefined} />);
    const text = helpText();
    expect(text).not.toContain('打开「自动」时');
    expect(text).not.toContain('可随时改回');
    expect(text).not.toContain('周 8 桶 / 月 3 桶 / 季 2 桶');
    expect(text).toContain('周 8 周 / 月 6 个月 / 季 4 个季度');
    // 同一段文字不出现两遍：销量「不随取价渠道变化」只保留一处
    expect(text.match(/不随取价/g) ?? []).toHaveLength(1);
  });
});

describe('D-02 · 图下时间轨的语义与实现一致', () => {
  it('不再写「不改变筛选范围」；写明合并图轨道 = 筛选范围、地址栏同步；分图轨道随「时间轨同步」', () => {
    render(<DataHelpModal open onClose={() => undefined} />);
    const text = helpText();
    expect(text).not.toContain('不改变筛选范围');
    expect(text).toContain('地址栏同步');
    expect(text).toContain('时间轨同步');
    // 多平台对比里的轨道仍是查看窗口
    expect(text).toContain('多平台对比');
  });
});

describe('D-03 · 事实性数字与叫法不过期', () => {
  it('表数不写死；大促档期由「数据管理」维护；不再出现「配置页」「只读维表」', () => {
    render(<DataHelpModal open onClose={() => undefined} />);
    const text = helpText();
    expect(text).not.toMatch(/\d+ 张表/);
    expect(text).not.toContain('只读维表');
    expect(text).not.toContain('配置页');
    expect(text).toContain('数据管理');
    expect(text).toContain('大促档期');
    // 界面上的入口叫「多平台对比」，不叫「多平台比价」
    expect(text).not.toContain('多平台比价');
  });
});

describe('D-24 · 默认次级配置 = 有价周数最多的次级配置（前端无颜色粒度）', () => {
  it('不再写「价格最低的一项」「最新有价周内最低价的版本」，并说明穿戴材质与穿戴/平板网络制式口径', () => {
    render(<DataHelpModal open onClose={() => undefined} />);
    const text = helpText();
    expect(text).not.toContain('价格最低的一项');
    expect(text).not.toContain('最新有价周内最低价的版本');
    expect(text).toContain('默认取其中有价周数最多的一项');
    expect(text).toContain('系统代表次级配置（默认勾选、多平台对比所用）= 有价周数最多的次级配置');
    expect(text).toContain('前端看板不含颜色粒度');
    expect(text).toContain('采集日期');
  });
});

describe('D-12 · 取价说明只描述真实存在的层级（平台）', () => {
  it('不再出现「默认店铺」「卖家」「渠道」级联；自动 = 国家默认平台的最低在架价', () => {
    render(<DataHelpModal open onClose={() => undefined} />);
    const text = helpText();
    expect(text).not.toContain('默认店铺');
    expect(text).not.toContain('卖家');
    expect(text).not.toContain('→ 渠道');
    expect(text).toContain('自动 = 国家默认平台的最低在架价');
    // 明细表只显示到「平台」粒度（不显示店铺与候选），说明里点名要与表格一致
    expect(text).toContain('明细表「平台」');
    expect(text).not.toContain('平台-店铺');
  });
});
