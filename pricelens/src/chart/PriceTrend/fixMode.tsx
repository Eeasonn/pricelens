// ============================================================
// 纠错模式（2026-12-02 第六轮整改10，Eason；标注「开发中」）：合并图 / 分图 / 分列视图共用的三样东西——
//  · fixHrefOf：图上某个价格点 → 管理台「价格明细」深链（与 TrendTables 的「去处理」同一套参数：
//    cc / industry 中文 / brand / model=model_name + 该点所在时间）。周粒度带 week=2026Wxx；
//    月 / 季粒度该点是多个周的聚合，按时间表换成这一桶覆盖的周区间 weekFrom / weekTo（管理台按周区间预设筛选）。
//  · FixModeRail：图区右缘一枚常显的小按钮（仅管理员可见，由页面层决定渲不渲染）——2026-12-02 Eason：
//    「纠错模式应该在右侧边有一个小按钮，点了之后才出现纠错模式」，不再悬停淡入、不压图面和工具行；
//  · FixModeBar：进入后工具行下方的一条状态条（条内占位；Esc 或「退出」结束）。
// 入口可见性（canAccessAdmin）与跳转方式（当前页）由页面层决定；Chart 只负责把价格点画成可点。
// ============================================================
import { EditOutlined } from '@ant-design/icons';
import { color, radius, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { dimProduct, dimTime } from '../../data';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import type { Granularity } from '../../dataModel/types';

export interface FixTarget {
  seriesKey?: string;
  /** 系列首个 SKU（多条 SKU 聚合的系列取第一条定位产品键） */
  skuId?: string | null;
  brand?: string | null;
  bucketId: string;
}

const weekLabel = (weekId: string): string => `${weekId.slice(0, 4)}W${weekId.slice(4)}`;

/** 某粒度下一个时间桶覆盖的周区间（周粒度 = 自己；月 / 季按时间表 dimTime；查不到 = 空对象） */
export function fixWeekParams(bucketId: string, granularity: Granularity): { week?: string; weekFrom?: string; weekTo?: string } {
  if (!bucketId) return {};
  if (granularity === 'week') {
    const w = /^\d{6}$/.test(bucketId) ? weekLabel(bucketId) : bucketId;
    return { week: w, weekFrom: w, weekTo: w };
  }
  const weeks = dimTime
    .filter((t) => (granularity === 'month' ? t.month_id : t.quarter_id) === bucketId)
    .map((t) => t.week_id)
    .sort();
  if (weeks.length === 0) return {};
  return { weekFrom: weekLabel(weeks[0]), weekTo: weekLabel(weeks[weeks.length - 1]) };
}

/** 价格点 → 管理台价格明细深链（当前筛选国家；产品键取系列首 SKU 的产业 / 品牌 / 型号原文） */
export function fixHrefOf(target: FixTarget, cc: string, granularity: Granularity): string {
  const row = target.skuId ? dimProduct.find((p) => p.sku_id === target.skuId) : undefined;
  const params = new URLSearchParams({ p: 'config', s: 'price' });
  if (cc) params.set('cc', cc);
  if (row?.industry) params.set('industry', INDUSTRY_LABELS[row.industry] ?? row.industry);
  const brand = target.brand ?? row?.brand;
  if (brand) params.set('brand', brand);
  const model = row?.model_name;
  if (model) params.set('model', model);
  const wk = fixWeekParams(target.bucketId, granularity);
  if (wk.week) params.set('week', wk.week);
  if (wk.weekFrom) params.set('weekFrom', wk.weekFrom);
  if (wk.weekTo) params.set('weekTo', wk.weekTo);
  return `?${params.toString()}`;
}

/** 图区右缘的小按钮：作为图表行的最后一列（28px 竖条，按钮垂直居中），常显；点击进入 / 退出 */
export function FixModeRail({ active, onToggle }: { active: boolean; onToggle: () => void }): JSX.Element {
  return (
    <div data-testid="fix-mode-rail" style={{ flex: '0 0 28px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <button
        type="button"
        data-testid="fix-mode-enter"
        aria-label="纠错模式（开发中）"
        aria-pressed={active}
        title="纠错模式（开发中）：点击图上价格点去价格明细处理"
        onClick={onToggle}
        className="lpl-hit"
        style={{
          position: 'relative',
          display: 'inline-grid',
          placeItems: 'center',
          width: 24,
          height: 24,
          padding: 0,
          borderRadius: radius.control,
          border: `1px solid ${active ? selectAccent : color.hairlineStrong}`,
          background: active ? selectSoft : color.canvas,
          color: active ? selectSoftInk : color.mute,
          cursor: 'pointer',
        }}
      >
        <EditOutlined aria-hidden style={{ fontSize: 12 }} />
      </button>
    </div>
  );
}

/** 状态条：进入纠错模式后工具行下方一条（条内占位，不压任何内容） */
export function FixModeBar({ onExit }: { onExit: () => void }): JSX.Element {
  return (
    <div
      data-testid="fix-mode-bar"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        marginBottom: space.sm,
        padding: '4px 6px 4px 12px',
        background: color.canvasSoft,
        border: `1px solid ${color.hairline}`,
        borderRadius: radius.control,
        fontSize: 12,
        color: color.body,
      }}
    >
      <span>纠错模式（开发中）：点击图上价格点去价格明细处理</span>
      <span style={{ marginLeft: 'auto', fontSize: 11, color: color.mute, whiteSpace: 'nowrap' }}>Esc 退出</span>
      <button
        type="button"
        data-testid="fix-mode-exit"
        onClick={onExit}
        style={{
          height: 22,
          padding: '0 8px',
          borderRadius: radius.control,
          border: `1px solid ${color.hairline}`,
          background: color.canvas,
          color: color.body,
          font: 'inherit',
          fontSize: 11,
          fontWeight: 600,
          cursor: 'pointer',
        }}
      >
        退出
      </button>
    </div>
  );
}
