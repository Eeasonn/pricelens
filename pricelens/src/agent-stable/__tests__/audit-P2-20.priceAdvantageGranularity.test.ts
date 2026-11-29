// ============================================================
// 2026-11-29 审计修复 P2-20：Agent「价格优势」卡在月 / 季粒度下：行是月 / 季桶却写「周」，
// 回看落地只剩 1 周。`weekId = bucketId`、补丁恒写 `granularity:'week'`，范围却是月桶 id
// （如 202608–202610）→ normalizeWindow 把起止都钳到 0。
// 契约：补丁粒度与行桶同形（月粒度 → granularity 'month' + 月桶范围；季同理）；
// 文案「按 国家 × 渠道 × 周 对齐」随粒度变化；周粒度下既有行为不变。
// ============================================================
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { defaultFilters } from '../../state/FiltersContext';
import type { FiltersState } from '../../state/filtersTypes';
import { buildCards } from '../../state/mainSelection';
import { buildAgentContext, runAgent } from '../core';
import { calculatePriceAdvantage, priceAdvantageSteps } from '../priceAdvantage';
import type { AgentCardAction, PriceAdvantageResultCard } from '../contracts';

const NOVA15: FiltersState['mains'][number]['main'] = { modelId: 'own-huawei-nova-15', romram: '12+256 GB', skuIds: ['own-huawei-nova-15__12-256gb__black'] };

function stateOf(granularity: 'week' | 'month' | 'quarter', rangeStart: string, rangeEnd: string): FiltersState {
  return {
    ...defaultFilters,
    countryCode: 'RU',
    granularity,
    adaptive: false,
    rangeStart,
    rangeEnd,
    mains: buildCards([NOVA15!], { auto: true, countryCode: 'RU' }),
  };
}

function openActionOf(card: PriceAdvantageResultCard): AgentCardAction {
  const open = card.actions?.find((action) => action.id === 'price-advantage-open');
  expect(open).toBeTruthy();
  expect(open!.target?.filterPatch).toBeTruthy();
  return open!;
}

const bucketIdsOf = (card: PriceAdvantageResultCard): string[] => [...new Set(card.rows.map((row) => row.weekId))].sort();

describe('P2-20 · 月粒度：价格优势卡的行桶、补丁粒度、文案三者同形', () => {
  it('202608–202610：行是月桶，回看补丁 = month + 参与对比的月桶范围（修复前恒写 week）', () => {
    const card = calculatePriceAdvantage(stateOf('month', '202608', '202610'));
    expect(card).not.toBeNull();
    const ids = bucketIdsOf(card!);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((id) => /^\d{6}$/.test(id) && id >= '202608' && id <= '202610')).toBe(true);
    const patch = openActionOf(card!).target!.filterPatch!;
    expect(patch.granularity).toBe('month');
    expect([patch.rangeStart, patch.rangeEnd]).toEqual([ids[0], ids[ids.length - 1]]);
    // 「打开价格预警」动作携带同一份补丁
    const alertsAction = card!.actions?.find((action) => action.id === 'price-advantage-alerts');
    expect(alertsAction?.target?.filterPatch?.granularity).toBe('month');
  });

  it('文案随粒度变化：对齐口径 / 判断边界 / 证据 / 步骤都写「月」', () => {
    const card = calculatePriceAdvantage(stateOf('month', '202608', '202610'))!;
    expect(card.note).toContain('按 RU × 渠道 × 月对齐折后价');
    expect(card.note).not.toContain('周');
    expect(card.boundaries?.join(' | ') ?? '').toContain('仅统计同一月内我司与竞品都有有效折后价的对比');
    expect(card.evidence?.[0]?.detail ?? '').toContain('条国家 × 渠道 × 月对比');
    expect(priceAdvantageSteps(card).find((step) => step.id === 'advantage-calc')?.detail).toBe('按国家 × 渠道 × 月对齐我司与竞品');
  });

  it('空卡文案同样随粒度：没有同时具备我司与竞品价格事实的月（不再写「的周」）', () => {
    const card = calculatePriceAdvantage(stateOf('month', '202601', '202602'))!;
    expect(card.rows).toHaveLength(0);
    expect(card.note).toBe('当前国家、渠道和时间范围没有同时具备我司与竞品价格事实的月。');
    expect(card.boundaries?.join(' | ') ?? '').toContain('仅统计同一月内');
    // 空卡回看保持原粒度 + 原月桶（既有契约不回归）
    const patch = openActionOf(card).target!.filterPatch!;
    expect([patch.granularity, patch.rangeStart, patch.rangeEnd]).toEqual(['month', '202601', '202602']);
  });
});

describe('P2-20 · 季粒度同形', () => {
  it('2026Q2–2026Q4：行是季桶，补丁 = quarter + 季桶范围，文案写「季」', () => {
    const card = calculatePriceAdvantage(stateOf('quarter', '2026Q2', '2026Q4'));
    expect(card).not.toBeNull();
    const ids = bucketIdsOf(card!);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((id) => /^\d{4}Q[1-4]$/.test(id))).toBe(true);
    const patch = openActionOf(card!).target!.filterPatch!;
    expect(patch.granularity).toBe('quarter');
    expect([patch.rangeStart, patch.rangeEnd]).toEqual([ids[0], ids[ids.length - 1]]);
    expect(card!.note).toContain('按 RU × 渠道 × 季对齐折后价');
    expect(card!.note).not.toContain('周');
    expect(priceAdvantageSteps(card!).find((step) => step.id === 'advantage-calc')?.detail).toBe('按国家 × 渠道 × 季对齐我司与竞品');
  });
});

describe('P2-20 · 周粒度既有行为不变 + 端到端', () => {
  it('周粒度：补丁仍是 week + 周桶，文案仍写「周」', () => {
    const card = calculatePriceAdvantage(stateOf('week', '202636', '202643'))!;
    const ids = bucketIdsOf(card);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((id) => /^\d{6}$/.test(id))).toBe(true);
    const patch = openActionOf(card).target!.filterPatch!;
    expect(patch.granularity).toBe('week');
    expect([patch.rangeStart, patch.rangeEnd]).toEqual([ids[0], ids[ids.length - 1]]);
    expect(card.note).toContain('按 RU × 渠道 × 周对齐折后价');
    expect(card.boundaries?.join(' | ') ?? '').toContain('仅统计同一周内我司与竞品都有有效折后价的对比');
    expect(card.evidence?.[0]?.detail ?? '').toContain('条国家 × 渠道 × 周对比');
  });

  it('runAgent「价格优势」@月粒度：结果卡回看补丁是 month，步骤文案写「月」', async () => {
    const response = await runAgent('价格优势', buildAgentContext('dashboard', stateOf('month', '202608', '202610'), []));
    const card = response.cards.find((item) => item.kind === 'price_advantage');
    expect(card?.kind).toBe('price_advantage');
    if (card?.kind !== 'price_advantage') return;
    expect(card.rows.length).toBeGreaterThan(0);
    expect(openActionOf(card).target!.filterPatch!.granularity).toBe('month');
    expect(response.steps.some((step) => step.detail === '按国家 × 渠道 × 月对齐我司与竞品')).toBe(true);
  });
});
