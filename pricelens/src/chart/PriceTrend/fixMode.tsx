// ============================================================
// 纠错模式（2026-12-03 回归：入口升级为图右侧液态融合悬浮球，不占图表宽度）：
//  · fixHrefOf：图上某个价格点 → 管理台「价格明细」深链（与 TrendTables「去处理」同一套参数：
//    cc / industry 中文 / brand / model=model_name + 该点所在时间）。周粒度带 week=2026Wxx；
//    月 / 季粒度按时间表换成这一桶覆盖的周区间 weekFrom / weekTo。
//  · FixModeBar：进入纠错模式后在工具行下方提示（条内占位；Esc 或「退出」结束）。
// ============================================================
import { color, radius, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { dimProduct, dimTime } from '../../data';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import type { Granularity } from '../../dataModel/types';

export interface FixTarget {
  seriesKey?: string;
  /** 系列首个 SKU（多条 SKU 聚合的系列取第一条定位产品键） */
  skuId?: string | null;
  brand?: string | null;
  platform?: string | null;
  /** 产品配置（如 12+256GB）；仅在提供非空值时写入 query 参数 config */
  config?: string | null;
  /** 事实表行主键（row_id）；仅在提供非空值时写入 query 参数 row 供管理台精准定位 */
  rowId?: string | null;
  bucketId: string;
}

export type FixPointInfo = FixTarget;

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
  const params = new URLSearchParams({ p: 'config', s: 'price', view: 'table' });
  if (cc) params.set('cc', cc);
  if (row?.industry) params.set('industry', INDUSTRY_LABELS[row.industry] ?? row.industry);
  const brand = target.brand ?? row?.brand;
  if (brand) params.set('brand', brand);
  const model = row?.model_name;
  if (model) params.set('model', model);
  if (target.platform) params.set('platform', target.platform);
  if (target.config) params.set('config', target.config);
  if (target.rowId) params.set('row', target.rowId);
  const wk = fixWeekParams(target.bucketId, granularity);
  if (wk.week) params.set('week', wk.week);
  if (wk.weekFrom) params.set('weekFrom', wk.weekFrom);
  if (wk.weekTo) params.set('weekTo', wk.weekTo);
  return `?${params.toString()}`;
}

/** 纠错深链 SPA 站内跳转：通过 pushState + popstate 驱动 PageProvider 切至数据管理台并交由 PriceTable 读取筛选参数，杜绝整页刷新 */
export function navigateToFixHref(href: string, goConfig?: () => boolean): void {
  if (typeof window === 'undefined' || !href) return;
  if (goConfig && goConfig() === false) return;
  const nextUrl = href.startsWith('?') ? `${window.location.pathname}${href}${window.location.hash}` : href;
  window.history.pushState(null, '', nextUrl);
  window.dispatchEvent(new PopStateEvent('popstate'));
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
        padding: '5px 8px 5px 12px',
        background: selectSoft,
        border: `1px solid ${selectAccent}`,
        borderRadius: radius.control,
        fontSize: 12,
        color: selectSoftInk,
      }}
    >
      <span style={{ fontWeight: 500 }}>纠错模式已开启：点击图上任意价格点直接跳转价格明细修复</span>
      <span style={{ marginLeft: 'auto', fontSize: 11, color: selectSoftInk, whiteSpace: 'nowrap' }}>按 Esc 退出</span>
      <button
        type="button"
        data-testid="fix-mode-exit"
        onClick={onExit}
        style={{
          height: 22,
          padding: '0 8px',
          borderRadius: radius.control,
          border: `1px solid ${color.hairlineStrong}`,
          background: color.canvas,
          color: color.ink,
          font: 'inherit',
          fontSize: 11,
          fontWeight: 600,
          cursor: 'pointer',
        }}
      >
        退出纠错
      </button>
    </div>
  );
}
