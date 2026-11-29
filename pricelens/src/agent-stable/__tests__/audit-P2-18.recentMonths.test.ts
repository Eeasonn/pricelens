// ============================================================
// 2026-11-29 审计修复 P2-18：快速筛选里「最近 N 月」= 最近 N 周；月 / 季粒度下还把
// 周桶塞进月 / 季状态。recentRange 恒返回周桶；`if (recent[2] !== '月')` 把月这一支
// 显式跳过了粒度对齐——「最近3月」@周 → 202646..202648（3 周）；@月 → 周 id 进月状态，
// 预览显示「时间起点 202605 → 202646」。而「最近三个月 / 最近3个月 / 最近半年」解析
// 不出，走澄清并引导用户改写成会出错的写法。
// 契约：recentRange 按单位产出对应粒度的桶（月 → YYYYMM + granularity 'month'；
// 季 → YYYYQn + 'quarter'；范围 = 数据末尾 N 个桶）；正则放宽「个 / 中文数字 / 半年」；
// 「最近 N 周」既有用例不变。
// ============================================================
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { dimTime } from '../../data';
import { defaultFilters } from '../../state/FiltersContext';
import type { FiltersState } from '../../state/filtersTypes';
import { buildCards } from '../../state/mainSelection';
import { buildAgentContext, buildFilterPatch, clarificationReasonForQuery, runAgent } from '../core';

const NOVA: FiltersState['mains'][number]['main'] = { modelId: 'own-huawei-nova-15', romram: '12+256 GB', skuIds: ['own-huawei-nova-15__12-256gb__black'] };

/** 周 / 月 / 季三种粒度下的真实看板状态（手动范围桶与粒度自洽，nova 15 主品 + RU 矩阵对比区） */
function stateWithGranularity(granularity: 'week' | 'month' | 'quarter'): FiltersState {
  return {
    ...defaultFilters,
    countryCode: 'RU',
    granularity,
    adaptive: false,
    rangeStart: granularity === 'week' ? '202636' : granularity === 'month' ? '202605' : '2026Q2',
    rangeEnd: granularity === 'week' ? '202643' : granularity === 'month' ? '202610' : '2026Q3',
    mains: buildCards([NOVA!], { auto: true, countryCode: 'RU' }),
  };
}

const WEEKS = dimTime.map((t) => t.week_id);
const MONTHS = [...new Set(dimTime.map((t) => t.month_id))].sort();
const QUARTERS = [...new Set(dimTime.map((t) => t.quarter_id))].sort();
/** 数据末尾 n 个桶的首尾 id */
const tail = (ids: readonly string[], n: number): [string, string] => [ids[Math.max(0, ids.length - n)], ids[ids.length - 1]];
const rangeOf = (patch: { rangeStart?: string; rangeEnd?: string }): [string | undefined, string | undefined] => [patch.rangeStart, patch.rangeEnd];

describe('P2-18 · 「最近 N 个月」在周 / 月 / 季三种粒度下都得到 N 个月的窗口且粒度对齐', () => {
  expect(MONTHS).toEqual(['202605', '202606', '202607', '202608', '202609', '202610', '202611']);
  expect(QUARTERS).toEqual(['2026Q2', '2026Q3', '2026Q4']);

  for (const granularity of ['week', 'month', 'quarter'] as const) {
    it(`${granularity} 粒度：「最近3月」「最近 3 月」「最近三个月」→ 末尾 3 个月桶 + month`, () => {
      const state = stateWithGranularity(granularity);
      for (const text of ['最近3月', '最近 3 月', '最近三个月']) {
        const patch = buildFilterPatch(`${text}显示 USD`, state);
        expect(patch.granularity, text).toBe('month');
        expect(rangeOf(patch), text).toEqual(['202609', '202611']);
        expect(rangeOf(patch), text).toEqual(tail(MONTHS, 3));
        expect(patch.adaptive, text).toBe(false);
        expect(patch.currency, text).toBe('usd');
      }
    });

    it(`${granularity} 粒度：「最近 6 个月」「最近六个月」「最近半年」→ 末尾 6 个月桶 + month`, () => {
      const state = stateWithGranularity(granularity);
      for (const text of ['最近 6 个月', '最近六个月', '最近半年']) {
        const patch = buildFilterPatch(text, state);
        expect(patch.granularity, text).toBe('month');
        expect(rangeOf(patch), text).toEqual(tail(MONTHS, 6));
        expect(rangeOf(patch), text).toEqual(['202606', '202611']);
      }
    });
  }

  it('桶 id 与粒度同形（修复前「最近3月」@周 给的是 3 个周桶 202646..202648）', () => {
    const state = stateWithGranularity('week');
    const threeMonths = buildFilterPatch('最近3月', state);
    expect(rangeOf(threeMonths)).toEqual(['202609', '202611']);
    expect(rangeOf(threeMonths)).not.toEqual(tail(WEEKS, 3));
    const twoQuarters = buildFilterPatch('最近 2 季', state);
    expect(twoQuarters.granularity).toBe('quarter');
    expect(rangeOf(twoQuarters)).toEqual(['2026Q3', '2026Q4']);
    const oneQuarter = buildFilterPatch('最近一个季度', state);
    expect(oneQuarter.granularity).toBe('quarter');
    expect(rangeOf(oneQuarter)).toEqual(['2026Q4', '2026Q4']);
  });

  it('中文数字：两 → 2、十二 → 12；超出数据长度的月数钳到首桶', () => {
    const state = stateWithGranularity('month');
    expect(rangeOf(buildFilterPatch('最近两月', state))).toEqual(['202610', '202611']);
    expect(rangeOf(buildFilterPatch('最近 12 个月', state))).toEqual(['202605', '202611']);
    expect(rangeOf(buildFilterPatch('最近十二月', state))).toEqual(['202605', '202611']);
    const tenWeeks = buildFilterPatch('最近十周', state);
    expect(tenWeeks.granularity).toBe('week');
    expect(rangeOf(tenWeeks)).toEqual(tail(WEEKS, 10));
  });

  it('「最近 N 周」既有用例不变：周桶 + week（8 周 → 202641..202648，12 周 → 202637..202648）', () => {
    const state = stateWithGranularity('month');
    expect(buildFilterPatch('最近 8 周显示 USD', state)).toMatchObject({ granularity: 'week', rangeStart: '202641', rangeEnd: '202648', currency: 'usd' });
    expect(buildFilterPatch('用最近 12 周重新计算价格优势', state)).toMatchObject({ granularity: 'week', rangeStart: '202637', rangeEnd: '202648' });
    expect(rangeOf(buildFilterPatch('最近 4 星期', state))).toEqual(tail(WEEKS, 4));
  });

  it('端到端：月 / 季粒度下「查看最近 3 个月的价格趋势」产出卡是 month 口径且真实机型价格非空', async () => {
    for (const granularity of ['month', 'quarter'] as const) {
      const state = stateWithGranularity(granularity);
      const response = await runAgent('查看最近 3 个月的价格趋势', buildAgentContext('dashboard', state, []), undefined, 'query');
      const chart = response.cards.find((card) => card.kind === 'chart');
      expect(chart?.kind, granularity).toBe('chart');
      if (chart?.kind !== 'chart') continue;
      expect(chart.note, granularity).toContain('· month · 202609–202611');
      expect(chart.series.some((series) => series.values.some((point) => point.value != null)), granularity).toBe(true);
    }
  });

  it('端到端：「查看最近 2 季的价格趋势」产出卡是 quarter 口径', async () => {
    const state = stateWithGranularity('week');
    const response = await runAgent('查看最近 2 季的价格趋势', buildAgentContext('dashboard', state, []), undefined, 'query');
    const chart = response.cards.find((card) => card.kind === 'chart');
    expect(chart?.kind).toBe('chart');
    if (chart?.kind === 'chart') expect(chart.note).toContain('· quarter · 2026Q3–2026Q4');
  });
});

describe('P2-18 · 不再落到「时间范围」澄清；解析不出时澄清诚实', () => {
  it('「最近三个月的价格趋势」「最近半年价格趋势」是明确的显式范围，不再被要求澄清时间', () => {
    const state = stateWithGranularity('month');
    expect(clarificationReasonForQuery('最近三个月的价格趋势', state)).toBeNull();
    expect(clarificationReasonForQuery('最近半年价格趋势', state)).toBeNull();
    expect(clarificationReasonForQuery('查看最近 3 个月的价格趋势', state)).toBeNull();
    expect(clarificationReasonForQuery('查看最近 2 季的价格趋势', state)).toBeNull();
  });

  it('确实解析不出（「最近几周」）：如实澄清时间范围，给出的追问提示词都能产出同形的范围补丁', async () => {
    const state = stateWithGranularity('month');
    expect(clarificationReasonForQuery('最近几周的价格趋势', state)).toBe('时间范围');
    const response = await runAgent('最近几周的价格趋势', buildAgentContext('dashboard', state, []));
    expect(response.summary).toContain('时间范围');
    // 澄清卡给出的每一条「最近 …」提示词都必须解析得出、且桶与粒度同形
    //（修复前的陷阱：用户照提示改写成「最近3月」会得到周桶）
    // 建词条既可能是纯字符串，也可能是 { label, prompt }（契约 AgentSuggestion）
    const prompts = response.suggestions
      .map((item) => (typeof item === 'string' ? item : item.prompt))
      .filter((prompt) => /最近/.test(prompt));
    expect(prompts.length).toBeGreaterThan(0);
    for (const prompt of prompts) {
      const patch = buildFilterPatch(prompt, state);
      expect(patch.granularity, prompt).toBeTruthy();
      expect(/^\d{6}$/.test(patch.rangeStart ?? ''), prompt).toBe(patch.granularity === 'week');
      expect((patch.rangeStart ?? '') <= (patch.rangeEnd ?? ''), prompt).toBe(true);
    }
    // 澄清文案引导的写法（「最近几周/几个月」「最新有价周」）都必须是解析得出的写法
    expect(response.summary).toContain('最近几周/几个月');
    for (const sample of ['最近 3 个月', '最近 2 周', '最新有价周']) {
      expect(clarificationReasonForQuery(`查看${sample}的价格趋势`, state), sample).toBeNull();
    }
  });
});
