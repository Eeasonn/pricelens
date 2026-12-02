// ============================================================
// 纠错模式（2026-12-02 第六轮整改10，Eason；标注「开发中」）：合并图 / 分图 / 分列视图共用的三样东西——
//  · fixHrefOf：图上某个价格点 → 管理台「价格明细」深链（与 TrendTables 的「去处理」同一套参数：
//    cc / industry 中文 / brand / model=model_name + 该点所在时间）。周粒度带 week=2026Wxx；
//    月 / 季粒度该点是多个周的聚合，按时间表换成这一桶覆盖的周区间 weekFrom / weekTo（管理台按周区间预设筛选）。
//  · FixModeEnter：图卡右上角悬停淡入的入口小按钮（仅管理员可见，由页面层决定渲不渲染）；
//  · FixModeBar：进入后顶部的窄状态条（Esc 或「退出」结束）。
// 入口可见性（canAccessAdmin）与跳转方式（当前页）由页面层决定；Chart 只负责把价格点画成可点。
// ============================================================
import { color, radius, selectAccent, selectSoftInk } from '../../theme/tokens';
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

/** 入口按钮：hot = 鼠标在图卡上（淡入）；不在图卡上时透明且不可点 */
export function FixModeEnter({ hot, onEnter }: { hot: boolean; onEnter: () => void }): JSX.Element {
  return (
    <button
      type="button"
      data-testid="fix-mode-enter"
      onClick={onEnter}
      style={{
        position: 'absolute',
        top: 4,
        right: 4,
        zIndex: 40,
        height: 22,
        padding: '0 9px',
        borderRadius: radius.control,
        border: `1px solid ${hot ? selectAccent : color.hairline}`,
        background: color.canvas,
        color: hot ? selectSoftInk : color.mute,
        font: 'inherit',
        fontSize: 11,
        fontWeight: 600,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
        opacity: hot ? 1 : 0,
        pointerEvents: hot ? 'auto' : 'none',
        transition: 'opacity 160ms ease',
      }}
    >
      纠错模式（开发中）
    </button>
  );
}

/** 状态条：进入纠错模式后顶部一行 */
export function FixModeBar({ onExit }: { onExit: () => void }): JSX.Element {
  return (
    <div
      data-testid="fix-mode-bar"
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        zIndex: 40,
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '4px 12px',
        background: color.canvas,
        borderBottom: `1px solid ${color.hairline}`,
        fontSize: 12,
        color: color.body,
      }}
    >
      <span>纠错模式（开发中）：点击图上价格点去价格明细处理</span>
      <button
        type="button"
        data-testid="fix-mode-exit"
        onClick={onExit}
        style={{
          marginLeft: 'auto',
          height: 20,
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
