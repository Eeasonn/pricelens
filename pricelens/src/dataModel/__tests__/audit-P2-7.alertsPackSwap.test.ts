// ============================================================
// 2026-11-29 审计修复 P2-7：运行期 applyDataPack（不刷新）后，预警时间维与来源覆盖
// 快照不重建。alerts.ts 的模块级 timeAsc、priceProvenance.ts 的 weeklyPriceProvenanceOf
// 只在建模块时算一次、不监听 CONFIG_CHANGED_EVENT——隐私模式 / 配额下导入（提示
// 「仅本次会话生效」）后，新包里比旧包更晚的周永远不会被扫描：当次会话最新周的
// 预警和看板铃铛全缺，来源覆盖也停在旧包的末周。
// 修复：两处改为监听 CONFIG_CHANGED_EVENT（applyDataPack 末尾已派发）后重建，
// 与 aggregate.ts / volume.ts 的装载索引同一通道。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dimTime, factPriceWeekly } from '../../data';
import { CONFIG_CHANGED_EVENT } from '../../state/lplKeys';
import { buildAlerts, type AlertCfg } from '../alerts';
import { weeklyPriceProvenanceOf } from '../priceProvenance';
import type { FactPriceWeekly } from '../types';

const SCOPE = { countryCode: 'RU', industry: 'phone' } as const;
const MODEL = 'own-huawei-nova-14';
const ROMRAM = '12+256 GB';
const SERIES_KEY = 'own-huawei-nova-14__12+256GB';
const SKU = 'own-huawei-nova-14__12-256gb__black';
/** 旧包之外的下一周（内置周维表止于 202648） */
const NEW_WEEK = '202649';

const cfg: AlertCfg = {
  subs: [SERIES_KEY],
  enabled: { 'price-change': true, promo: true, 'platform-gap': true, 'own-gap': true },
  thresholds: { 'price-change': 0.05, promo: 0.05, 'platform-gap': 0.05, 'own-gap': 0.05 },
  currency: 'usd',
  scope: SCOPE,
};

const ORIGINAL_ROWS = factPriceWeekly.slice();
const ORIGINAL_TIME = dimTime.slice();
const dispatch = (): void => {
  window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
};

/** 模拟运行期换包：维表与事实原位置换（引用不变）+ 广播重建事件——applyDataPack 同款 */
const swapData = (timeRows: typeof dimTime, factRows: FactPriceWeekly[]): void => {
  dimTime.length = 0;
  for (const r of timeRows) dimTime.push(r);
  factPriceWeekly.length = 0;
  for (const r of factRows) factPriceWeekly.push(r);
  dispatch();
};

/** 新包多出的一周：该 SKU 在默认渠道的价从 W48 水位暴跌（必触发调价预警） */
const newWeekRows = (): FactPriceWeekly[] => {
  const template = ORIGINAL_ROWS.find((r) => r.sku_id === SKU && r.country_code === 'RU' && r.channel_id === 'RU:dns:独立站' && r.week_id === '202648');
  expect(template).toBeDefined();
  const { week_id: _w, ...rest } = template!;
  return [{
    ...rest,
    week_id: NEW_WEEK,
    price_local: Math.round(template!.price_local! * 0.5),
    price_usd: Math.round(template!.price_usd! * 0.5 * 100) / 100,
  } as FactPriceWeekly];
};

beforeEach(() => {
  swapData(ORIGINAL_TIME, ORIGINAL_ROWS);
});
afterEach(() => {
  swapData(ORIGINAL_TIME, ORIGINAL_ROWS);
});

describe('P2-7 · 运行期换包后预警时间维 / 来源快照重建', () => {
  it('基线：内置包末周 = 202648', () => {
    expect(dimTime[dimTime.length - 1].week_id).toBe('202648');
    const provenance = weeklyPriceProvenanceOf(SCOPE);
    expect(provenance.asOf).toBe('2026-W48');
    expect(provenance.coverage!.to).toBe('2026-W48');
  });

  it('换入含 202649 的包后：buildAlerts 扫描到新末周（此前 timeAsc 停在旧包的 202648，新周预警全缺）', () => {
    const before = buildAlerts(cfg);
    expect(before.some((a) => a.weekId === NEW_WEEK)).toBe(false);
    swapData(
      [...ORIGINAL_TIME, { week_id: NEW_WEEK, week_wed_date: '2026-12-02', month_id: '202612', quarter_id: '2026Q4', week_start_date: '2026-11-30' }],
      [...ORIGINAL_ROWS, ...newWeekRows()],
    );
    const alerts = buildAlerts(cfg);
    const atNewWeek = alerts.filter((a) => a.weekId === NEW_WEEK);
    expect(atNewWeek.map((a) => a.type)).toContain('price-change');
    // 现价 = 新包那一周的价（约 W48 的一半），不是旧包末周的价
    const change = atNewWeek.find((a) => a.type === 'price-change')!;
    expect(change.wowPct!).toBeLessThan(-0.4);
    expect(change.weekLabel).toBe('12-02');
    // 预警条数增加：新周此前完全不产出（多出调价预警，通常还多出促销 / 平台价差预警）
    expect(alerts.length).toBeGreaterThan(before.length);
  });

  it('换入含 202649 的包后：来源覆盖快照跟到新末周（asOf / coverage.to / records）', () => {
    const before = weeklyPriceProvenanceOf(SCOPE);
    const added = newWeekRows();
    swapData([...ORIGINAL_TIME, { week_id: NEW_WEEK, week_wed_date: '2026-12-02', month_id: '202612', quarter_id: '2026Q4', week_start_date: '2026-11-30' }], [
      ...ORIGINAL_ROWS,
      ...added,
    ]);
    const after = weeklyPriceProvenanceOf(SCOPE);
    expect(after.asOf).toBe('2026-W49');
    expect(after.coverage!.to).toBe('2026-W49');
    expect(after.coverage!.records!).toBe(before.coverage!.records! + added.length);
    // buildAlertResult 等入口默认取的也是重建后的快照
    expect(buildAlerts({ ...cfg, provenance: undefined }).find((a) => a.weekId === NEW_WEEK)?.provenance.asOf).toBe('2026-W49');
  });

  it('换回旧包后回到基线（重建可逆，不留新包残留）', () => {
    swapData(
      [...ORIGINAL_TIME, { week_id: NEW_WEEK, week_wed_date: '2026-12-02', month_id: '202612', quarter_id: '2026Q4', week_start_date: '2026-11-30' }],
      [...ORIGINAL_ROWS, ...newWeekRows()],
    );
    swapData(ORIGINAL_TIME, ORIGINAL_ROWS);
    expect(weeklyPriceProvenanceOf(SCOPE).asOf).toBe('2026-W48');
    expect(buildAlerts(cfg).some((a) => a.weekId === NEW_WEEK)).toBe(false);
  });
});
