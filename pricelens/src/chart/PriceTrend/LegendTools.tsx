// ============================================================
// 图例与图表显隐控制中心（2026-12-07 整合）：
// · 产品组显示模式：按「产品组」分组（标「主」主关注品 + 组内竞品），不再按品牌拆散；
// · 品牌分列模式：按「品牌」分组；
// · 合并模式 / 独立传 series 时：按品牌分组；
// · 图表显隐按图控制直接合入图例：支持单图隐藏 / 恢复、只看本组（或本列）、
//   顶部「已隐藏图表」快捷逐张恢复及「全部恢复 / 全部显示」。
// ============================================================
import { useMemo, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { Input, Popover, Tooltip } from 'antd';
import { SearchOutlined, EyeInvisibleOutlined, EyeOutlined, ScanOutlined } from '@ant-design/icons';
import BrandDot, { brandLabelOf, modelNameWithoutBrand } from '../../components/BrandMark';
import { productRowBySku } from '../../data';
import type { Series } from '../../dataModel/types';
import { curveNameOf, seriesPillMetaOf } from './chartModel';
import { seriesKeyMatches } from './tableModel';
import { brandColorOf, color, font, radius, selectAccent, selectSoft, selectSoftInk } from '../../theme/tokens';
import { useTopEscClose } from '../../components/ProductPicker/pickerBits';
import { dismissLegendToast, flyToLegend } from './flyToLegend';

const compact = (s: string): string => s.toLowerCase().replace(/\s+/g, '');
const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;

export interface LegendSection {
  key: string;
  title: string;
  subtitle?: string;
  brand?: string;
  items: Series[];
  mainSeriesKey?: string | null;
  chartHidden?: boolean;
  chartHideDisabled?: boolean;
}

/** 提取图例条目的纯型号名（不含品牌前缀与配置容量后缀），供只搜型号使用 */
function seriesModelNameOf(s: Series): string {
  const row = s.skuIds.length ? productRowBySku(s.skuIds[0]) : undefined;
  if (row) return seriesPillMetaOf(s).name;
  const noBrand = modelNameWithoutBrand(s.brand, s.label);
  return noBrand.replace(/\s+(?:\d+\s*\+\s*)?\d+\s*(?:GB|TB|mm)\b.*$/i, '').trim() || noBrand;
}

/** 图例搜索命中：仅按型号名匹配（大小写不敏感、忽略空白）。空查询 = 全部命中。 */
export function legendSearchMatch(s: Series, query: string): boolean {
  const q = compact(query);
  if (!q) return true;
  return compact(seriesModelNameOf(s)).includes(q);
}

/** 行尾小图标钮（隔离 / 隐藏）：24px 方形描边，命中区经 .lpl-hit 外扩 */
const ROW_ICON_BTN: CSSProperties = {
  position: 'relative',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 24,
  height: 24,
  borderRadius: radius.control,
  border: `1px solid ${color.hairline}`,
  background: color.canvas,
  color: color.mute,
  cursor: 'pointer',
  flexShrink: 0,
};

export default function LegendTools({
  series,
  sections,
  sectionKind,
  hiddenKeys,
  onSetHidden,
  onToggleChartHidden,
  onIsolateChart,
  onShowAllCharts,
  onUnhideCharts,
  onHover,
  onlyMainActive,
  onToggleOnlyMain,
}: {
  /** 图上（含被隐藏者）的全部系列；分离模式 = 各面板系列并集 */
  series: Series[];
  /** 可选分图截面：传时按截面（产品组 / 品牌列）归类，否则按品牌归类 */
  sections?: LegendSection[];
  sectionKind?: 'group' | 'brand';
  hiddenKeys: Set<string>;
  /** 写入新的隐藏集（隔离 / 逐条隐藏 / 全部显示的唯一出口） */
  onSetHidden: (next: Set<string>) => void;
  /** 单张图表显示 / 隐藏切换 */
  onToggleChartHidden?: (sectionKey: string) => void;
  /** 隔离查看单张图表 */
  onIsolateChart?: (sectionKey: string) => void;
  /** 一键恢复全部被隐藏的图表 */
  onShowAllCharts?: () => void;
  /** 匹配筛选高亮「只看匹配」时一并恢复对应被隐藏图表 */
  onUnhideCharts?: (sectionKeys: string[]) => void;
  /** 悬停行 = 图内高亮该系列；null = 清除 */
  onHover: (key: string | null, sectionKey?: string | null) => void;
  /** 可选「隐藏对比产品」快捷切换（产品组 / 合并单图有对比产品时传入，位于图例顶部操作行） */
  onlyMainActive?: boolean;
  onToggleOnlyMain?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const closeLegend = (): void => {
    setOpen(false);
    setQuery('');
    onHover(null, null);
  };
  useTopEscClose(open, closeLegend);

  const uniqueSeries = useMemo(() => {
    const seen = new Set<string>();
    const out: Series[] = [];
    for (const s of series) {
      if (seen.has(s.key)) continue;
      seen.add(s.key);
      out.push(s);
    }
    return out;
  }, [series]);

  // 截面（未传 sections 时退回品牌分组，顺序 = 系列出现序）
  const fallbackGroups = useMemo<LegendSection[]>(() => {
    if (sections != null) return [];
    const order: string[] = [];
    const byBrand = new Map<string, Series[]>();
    for (const s of uniqueSeries) {
      if (!byBrand.has(s.brand)) {
        byBrand.set(s.brand, []);
        order.push(s.brand);
      }
      byBrand.get(s.brand)!.push(s);
    }
    return order.map((b) => ({
      key: `brand|${b}`,
      title: brandLabelOf(b),
      brand: b,
      items: byBrand.get(b)!,
    }));
  }, [sections, uniqueSeries]);

  const activeSections = sections ?? fallbackGroups;
  const usingSections = sections != null;
  const hiddenCharts = useMemo(() => (sections ?? []).filter((s) => s.chartHidden), [sections]);
  const hiddenChartsCount = hiddenCharts.length;

  const qNorm = compact(query);
  const allMatchKeys = useMemo(() => {
    if (!qNorm) return uniqueSeries.map((s) => s.key);
    if (!usingSections) return uniqueSeries.filter((s) => legendSearchMatch(s, query)).map((s) => s.key);
    const keys = new Set<string>();
    for (const sec of activeSections) {
      for (const s of sec.items) {
        if (legendSearchMatch(s, query)) keys.add(s.key);
      }
    }
    return [...keys];
  }, [qNorm, usingSections, activeSections, uniqueSeries, query]);

  const matchCount = allMatchKeys.length;
  const hiddenSeriesCount = uniqueSeries.filter((s) => hiddenKeys.has(s.key)).length;
  const hasHidden = hiddenChartsCount > 0 || hiddenSeriesCount > 0;
  const allKeys = useMemo(() => uniqueSeries.map((s) => s.key), [uniqueSeries]);

  /** 隐藏 keep 之外的全部系列（keep 为空 = 不动，避免一键全黑） */
  const isolate = (keep: Iterable<string>): void => {
    const keepSet = new Set(keep);
    if (!keepSet.size) return;
    onSetHidden(new Set(allKeys.filter((k) => !keepSet.has(k))));
  };

  const rowBtn = (ariaLabel: string, title: string, icon: ReactNode, onClick: (e: ReactMouseEvent<HTMLButtonElement>) => void, extra?: CSSProperties) => (
    <button
      type="button"
      aria-label={ariaLabel}
      title={title}
      className="lpl-pk-ghost lpl-hit"
      onClick={(e) => {
        e.stopPropagation();
        onClick(e);
      }}
      style={{ ...ROW_ICON_BTN, ...extra }}
    >
      {icon}
    </button>
  );

  const triggerAriaLabel =
    hiddenChartsCount > 0 && hiddenSeriesCount > 0
      ? `图例，已隐藏 ${hiddenChartsCount} 张图表与 ${hiddenSeriesCount} 条折线`
      : hiddenChartsCount > 0
        ? `图例，已隐藏 ${hiddenChartsCount} 张图表`
        : hiddenSeriesCount > 0
          ? `图例，已隐藏 ${hiddenSeriesCount} 条`
          : '图例';

  const triggerBadge =
    hiddenChartsCount > 0 && hiddenSeriesCount > 0
      ? `隐藏 ${hiddenChartsCount} 图 · ${hiddenSeriesCount} 线`
      : hiddenChartsCount > 0
        ? `隐藏 ${hiddenChartsCount} 图`
        : hiddenSeriesCount > 0
          ? `已隐藏 ${hiddenSeriesCount}`
          : String(uniqueSeries.length);

  const renderSectionRow = (s: Series, sec: LegendSection) => {
    const meta = seriesPillMetaOf(s);
    const hidden = hiddenKeys.has(s.key);
    const isMainItem = usingSections && sectionKind === 'group' && sec.mainSeriesKey != null && seriesKeyMatches(s.key, sec.mainSeriesKey);
    return (
      <div
        key={`${sec.key}::${s.key}`}
        data-testid="legend-row"
        onMouseEnter={hidden ? undefined : () => onHover(s.key, usingSections ? sec.key : null)}
        onMouseLeave={hidden ? undefined : () => onHover(null, null)}
        onFocus={hidden ? undefined : () => onHover(s.key, usingSections ? sec.key : null)}
        onBlur={hidden ? undefined : (e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onHover(null, null);
        }}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '3px 4px 3px 6px',
          borderRadius: radius.control,
          fontSize: 12,
          opacity: hidden ? 0.5 : undefined,
        }}
      >
        <span
          aria-hidden
          style={{ width: 14, height: 2, flexShrink: 0, background: s.color }}
        />
        {isMainItem && (
          <span
            data-testid="legend-main-tag"
            style={{ fontSize: 10, fontWeight: 700, lineHeight: '14px', padding: '0 4px', borderRadius: 4, background: selectSoft, color: selectSoftInk, flexShrink: 0 }}
          >
            主
          </span>
        )}
        <span
          title={curveNameOf(s)}
          style={{
            flex: '1 1 auto',
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            color: hidden ? color.mute : color.ink,
            textDecoration: hidden ? 'line-through' : undefined,
          }}
        >
          {meta.name ?? curveNameOf(s)}
          {meta.cfg ? <span style={{ color: color.mute }}> {meta.cfg}</span> : null}
        </span>
        {rowBtn(`隔离 ${curveNameOf(s)}`, '只显示这一条折线，其余全部隐藏', <ScanOutlined style={{ fontSize: 11 }} />, (e) => {
          onHover(null, null);
          if (allKeys.length > 1) {
            flyToLegend({
              sourceEl: e.currentTarget,
              label: `其余 ${allKeys.length - 1} 条折线`,
              dotColor: color.link,
              showToast: false,
            });
          }
          isolate([s.key]);
        })}
        {rowBtn(
          hidden ? `显示 ${curveNameOf(s)}` : `隐藏 ${curveNameOf(s)}`,
          hidden ? '恢复显示该产品' : '隐藏该产品',
          hidden ? <EyeOutlined style={{ fontSize: 11 }} /> : <EyeInvisibleOutlined style={{ fontSize: 11 }} />,
          (e) => {
            onHover(null, null);
            const next = new Set(hiddenKeys);
            if (hidden) {
              next.delete(s.key);
            } else {
              flyToLegend({
                sourceEl: e.currentTarget,
                label: meta.name ?? curveNameOf(s),
                dotColor: s.color,
                showToast: false,
              });
              next.add(s.key);
            }
            onSetHidden(next);
          },
          hidden ? { border: `1px solid ${selectAccent}`, color: selectSoftInk, background: selectSoft } : undefined,
        )}
      </div>
    );
  };

  return (
    <span data-testid="legend-tools" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
      <Popover
        trigger="click"
        open={open}
        onOpenChange={(next) => {
          if (!next) closeLegend();
          else {
            dismissLegendToast();
            setOpen(true);
          }
        }}
        placement="bottomRight"
        arrow={false}
        // 关闭即卸载内容（2026-12-04 审计 B-30）：搜索框的 autoFocus 只在挂载时生效
        destroyOnHidden
        styles={{ body: { padding: 10, width: usingSections ? 368 : 340 } }}
        content={
          <div role="group" aria-label="图例">
            <Input
              allowClear
              size="small"
              autoFocus
              prefix={<SearchOutlined style={{ color: color.mute }} />}
              placeholder="搜索型号"
              aria-label="搜索型号"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {hiddenChartsCount > 0 && onToggleChartHidden && (
              <div
                data-testid="legend-hidden-charts"
                style={{
                  marginTop: 8,
                  padding: '6px 8px',
                  borderRadius: radius.card,
                  border: '1px solid rgba(0, 112, 243, 0.25)',
                  background: selectSoft,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span className="tnum" style={{ ...NUM, fontSize: 11, fontWeight: 600, color: selectSoftInk }}>
                    已隐藏图表（{hiddenChartsCount}）
                  </span>
                  {onShowAllCharts && (
                    <button
                      type="button"
                      data-testid="legend-restore-all-charts"
                      onClick={onShowAllCharts}
                      style={{ border: 'none', background: 'transparent', padding: 0, font: 'inherit', fontSize: 11, fontWeight: 600, color: selectSoftInk, cursor: 'pointer' }}
                    >
                      全部恢复
                    </button>
                  )}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 5 }}>
                  {hiddenCharts.map((sec) => (
                    <button
                      key={sec.key}
                      type="button"
                      data-testid={`legend-restore-chart-${sec.key}`}
                      aria-label={`恢复显示图表 ${sec.title}`}
                      title={`点击恢复显示「${sec.title}」`}
                      className="lpl-pk-ghost"
                      onClick={() => onToggleChartHidden(sec.key)}
                      style={{
                        height: 22,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '0 8px',
                        borderRadius: radius.pill,
                        border: `1px solid ${selectAccent}`,
                        background: color.canvas,
                        font: 'inherit',
                        fontSize: 11,
                        fontWeight: 500,
                        color: selectSoftInk,
                        cursor: 'pointer',
                        maxWidth: '100%',
                      }}
                    >
                      <EyeOutlined aria-hidden style={{ fontSize: 10 }} />
                      {sec.brand && <BrandDot brand={sec.brand} size={6} />}
                      <span className="lpl-ellipsis">{sec.title}</span>
                      {sec.subtitle && <span style={{ color: color.mute, flexShrink: 0 }}>{sec.subtitle}</span>}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, margin: '8px 0 6px', fontSize: 12 }}>
              {query.trim() && (
                <button
                  type="button"
                  className="lpl-pk-ghost"
                  disabled={matchCount === 0}
                  onClick={() => {
                    onHover(null, null);
                    isolate(allMatchKeys);
                    if (usingSections && onUnhideCharts) {
                      const matched = new Set(allMatchKeys);
                      const hiddenMatchingCharts = activeSections
                        .filter((sec) => sec.chartHidden && sec.items.some((it) => matched.has(it.key)))
                        .map((sec) => sec.key);
                      if (hiddenMatchingCharts.length > 0) onUnhideCharts(hiddenMatchingCharts);
                    }
                  }}
                  style={{ height: 22, padding: '0 9px', borderRadius: radius.pill, border: `1px solid ${color.hairline}`, background: color.canvas, font: 'inherit', fontSize: 11, fontWeight: 600, color: matchCount ? selectSoftInk : color.mute, cursor: matchCount ? 'pointer' : 'not-allowed', whiteSpace: 'nowrap' }}
                >
                  只看匹配（{matchCount}）
                </button>
              )}
              {onToggleOnlyMain && (
                <button
                  type="button"
                  data-testid="legend-only-main-toggle"
                  aria-pressed={Boolean(onlyMainActive)}
                  title={onlyMainActive ? '已隐藏对比产品，点击恢复显示' : '隐藏全部组的对比产品，只看主产品'}
                  className={onlyMainActive ? 'lpl-only-main' : 'lpl-pk-ghost'}
                  onClick={(e) => {
                    onHover(null, null);
                    if (!onlyMainActive) {
                      flyToLegend({
                        sourceEl: e.currentTarget,
                        label: '全部对比产品',
                        dotColor: color.link,
                        showToast: false,
                      });
                    }
                    onToggleOnlyMain();
                  }}
                  style={{
                    height: 22,
                    padding: '0 9px',
                    borderRadius: radius.pill,
                    border: `1px solid ${onlyMainActive ? selectAccent : color.hairline}`,
                    background: onlyMainActive ? selectSoft : color.canvas,
                    font: 'inherit',
                    fontSize: 11,
                    fontWeight: onlyMainActive ? 600 : 500,
                    color: onlyMainActive ? selectSoftInk : color.body,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    transition: 'border-color 140ms ease, background-color 140ms ease, color 140ms ease',
                  }}
                >
                  隐藏对比产品
                </button>
              )}
              <button
                type="button"
                data-testid="legend-show-all"
                className="lpl-pk-ghost"
                disabled={!hasHidden}
                onClick={() => {
                  onHover(null, null);
                  onSetHidden(new Set());
                  onShowAllCharts?.();
                }}
                style={{ height: 22, padding: '0 9px', borderRadius: radius.pill, border: `1px solid ${color.hairline}`, background: color.canvas, font: 'inherit', fontSize: 11, color: hasHidden ? color.body : color.mute, cursor: hasHidden ? 'pointer' : 'not-allowed', whiteSpace: 'nowrap' }}
              >
                全部显示
              </button>
              <span className="tnum" style={{ ...NUM, marginLeft: 'auto', fontSize: 11, color: color.mute }}>
                {usingSections && sectionKind === 'group' && activeSections.length > 1
                  ? `${activeSections.length} 组 · 共 ${uniqueSeries.length} 条${hiddenSeriesCount ? ` · 隐藏 ${hiddenSeriesCount}` : ''}`
                  : `共 ${uniqueSeries.length} 条${hiddenSeriesCount ? ` · 已隐藏 ${hiddenSeriesCount}` : ''}`}
              </span>
            </div>
            {/* 清单只纵向滚动，避免横向滚动条 */}
            <div className="lpl-card-scroll" style={{ maxHeight: 340, overflowY: 'auto', overflowX: 'hidden' }}>
              {usingSections ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {activeSections.flatMap((sec) => {
                    const items = !qNorm ? sec.items : sec.items.filter((s) => legendSearchMatch(s, query));
                    if (!items.length && (qNorm !== '' || sec.items.length > 0)) return [];
                    const isoLabel = sectionKind === 'group' ? '只看本组' : '只看本列';
                    const showRows = !sec.chartHidden || qNorm !== '';
                    return [
                      <div
                        key={sec.key}
                        data-testid="legend-section"
                        data-section-key={sec.key}
                        data-chart-hidden={sec.chartHidden ? 'true' : undefined}
                        style={{
                          border: `1px solid ${sec.chartHidden ? 'rgba(0, 112, 243, 0.28)' : color.hairline}`,
                          borderRadius: radius.card,
                          background: sec.chartHidden ? color.canvasSoft : color.canvas,
                          padding: '4px 6px',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '3px 2px', minWidth: 0 }}>
                          {sec.brand && <BrandDot brand={sec.brand} />}
                          <span
                            title={sec.subtitle ? `${sec.title} · ${sec.subtitle}` : sec.title}
                            style={{ fontSize: 12, fontWeight: 600, color: sec.chartHidden ? color.mute : color.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}
                          >
                            {sec.title}
                          </span>
                          {sec.subtitle && (
                            <span className="lpl-ellipsis" style={{ fontSize: 11, color: color.mute, maxWidth: 160, flexShrink: 1 }}>
                              {sec.subtitle}
                            </span>
                          )}
                          <span className="tnum" style={{ ...NUM, fontSize: 11, color: color.mute, flexShrink: 0 }}>
                            {items.length} 条
                          </span>
                          {sec.chartHidden && (
                            <span style={{ fontSize: 10, fontWeight: 600, lineHeight: '16px', padding: '0 5px', borderRadius: 4, background: selectSoft, color: selectSoftInk, flexShrink: 0 }}>
                              已隐藏
                            </span>
                          )}
                          <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                            {onIsolateChart && activeSections.length > 1 ? (
                              <button
                                type="button"
                                data-testid={`legend-chart-isolate-${sec.key}`}
                                aria-label={`只看图表 ${sec.title}`}
                                title={sectionKind === 'group' ? '隐藏其他产品组图表，只保留本组' : '隐藏其他品牌列，只保留本列'}
                                className="lpl-pk-ghost"
                                onClick={(e) => {
                                  flyToLegend({
                                    sourceEl: e.currentTarget,
                                    label: sectionKind === 'group' ? '其他产品组' : '其他品牌列',
                                    dotColor: color.link,
                                    showToast: false,
                                  });
                                  onIsolateChart(sec.key);
                                }}
                                style={{ height: 20, padding: '0 8px', borderRadius: radius.pill, border: `1px solid ${color.hairline}`, background: color.canvas, font: 'inherit', fontSize: 11, color: color.body, cursor: 'pointer', whiteSpace: 'nowrap' }}
                              >
                                {isoLabel}
                              </button>
                            ) : !onToggleChartHidden && activeSections.length > 1 ? (
                              <button
                                type="button"
                                className="lpl-pk-ghost"
                                aria-label={`只看 ${sec.title}`}
                                onClick={(e) => {
                                  flyToLegend({
                                    sourceEl: e.currentTarget,
                                    label: `其他${sectionKind === 'group' ? '产品组' : '品牌'}`,
                                    dotColor: color.link,
                                    showToast: false,
                                  });
                                  isolate(sec.items.map((s) => s.key));
                                }}
                                style={{ height: 20, padding: '0 8px', borderRadius: radius.pill, border: `1px solid ${color.hairline}`, background: color.canvas, font: 'inherit', fontSize: 11, color: color.body, cursor: 'pointer', whiteSpace: 'nowrap' }}
                              >
                                {isoLabel}
                              </button>
                            ) : null}
                            {onToggleChartHidden && (
                              <Tooltip title={sec.chartHideDisabled ? '至少保留一张图表' : sec.chartHidden ? '恢复显示该图表' : '隐藏该图表'}>
                                <button
                                  type="button"
                                  data-testid={`legend-chart-toggle-${sec.key}`}
                                  aria-label={sec.chartHidden ? `显示图表 ${sec.title}` : `隐藏图表 ${sec.title}`}
                                  disabled={sec.chartHideDisabled}
                                  className="lpl-pk-ghost lpl-hit"
                                  onClick={(e) => {
                                    if (!sec.chartHidden && !sec.chartHideDisabled) {
                                      flyToLegend({
                                        sourceEl: e.currentTarget,
                                        label: sec.title,
                                        dotColor: sec.brand ? brandColorOf(sec.brand) : color.link,
                                        showToast: false,
                                      });
                                    }
                                    onToggleChartHidden(sec.key);
                                  }}
                                  style={{
                                    ...ROW_ICON_BTN,
                                    width: 22,
                                    height: 22,
                                    opacity: sec.chartHideDisabled ? 0.35 : 1,
                                    cursor: sec.chartHideDisabled ? 'not-allowed' : 'pointer',
                                    ...(sec.chartHidden ? { border: `1px solid ${selectAccent}`, color: selectSoftInk, background: selectSoft } : {}),
                                  }}
                                >
                                  {sec.chartHidden ? <EyeOutlined style={{ fontSize: 11 }} /> : <EyeInvisibleOutlined style={{ fontSize: 11 }} />}
                                </button>
                              </Tooltip>
                            )}
                          </span>
                        </div>
                        {showRows && items.length > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, marginTop: 2 }}>
                            {items.map((s) => renderSectionRow(s, sec))}
                          </div>
                        )}
                      </div>,
                    ];
                  })}
                </div>
              ) : (
                activeSections.flatMap((g) => {
                  const items = !qNorm ? g.items : g.items.filter((s) => legendSearchMatch(s, query));
                  if (!items.length) return [];
                  return [
                    <div
                      key={`h-${g.key}`}
                      style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '5px 4px 3px', position: 'sticky', top: 0, background: color.canvas, zIndex: 1 }}
                    >
                      {g.brand && <BrandDot brand={g.brand} />}
                      <span style={{ fontSize: 12, fontWeight: 600, color: color.ink }}>{g.title}</span>
                      <span className="tnum" style={{ ...NUM, fontSize: 11, color: color.mute }}>{items.length} 条</span>
                      <button
                        type="button"
                        className="lpl-pk-ghost"
                        aria-label={`只看 ${g.title} 全部产品`}
                        title="隐藏其他品牌，只保留本品牌全部产品"
                        onClick={(e) => {
                          flyToLegend({
                            sourceEl: e.currentTarget,
                            label: '其他品牌',
                            dotColor: color.link,
                            showToast: false,
                          });
                          isolate(g.items.map((s) => s.key));
                        }}
                        style={{ marginLeft: 'auto', height: 20, padding: '0 8px', borderRadius: radius.pill, border: `1px solid ${color.hairline}`, background: color.canvas, font: 'inherit', fontSize: 11, color: color.body, cursor: 'pointer', whiteSpace: 'nowrap' }}
                      >
                        只看本品牌
                      </button>
                    </div>,
                    ...items.map((s) => renderSectionRow(s, g)),
                  ];
                })
              )}
              {usingSections && activeSections.every((sec) => {
                const items = !qNorm ? sec.items : sec.items.filter((s) => legendSearchMatch(s, query));
                return !items.length && (qNorm !== '' || sec.items.length > 0);
              }) && (
                <div role="status" style={{ padding: 12, fontSize: 12, color: color.mute, textAlign: 'center' }}>
                  没有匹配的折线
                </div>
              )}
              {!usingSections && matchCount === 0 && (
                <div role="status" style={{ padding: 12, fontSize: 12, color: color.mute, textAlign: 'center' }}>
                  没有匹配的折线
                </div>
              )}
            </div>
          </div>
        }
      >
        <button
          type="button"
          data-testid="legend-tools-trigger"
          aria-label={triggerAriaLabel}
          aria-haspopup="dialog"
          aria-expanded={open}
          title={usingSections ? '按图表显隐控制，搜索或隔离折线' : '搜索、隔离或隐藏折线'}
          className={hasHidden ? 'lpl-only-main' : undefined}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            height: 28,
            padding: '0 10px',
            borderRadius: radius.control,
            border: `1px solid ${hasHidden ? selectAccent : color.hairline}`,
            background: hasHidden ? selectSoft : color.canvas,
            color: hasHidden ? selectSoftInk : color.body,
            font: 'inherit',
            fontSize: 12,
            fontWeight: 600,
            lineHeight: '13px',
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          }}
        >
          图例
          <span className="tnum" style={{ ...NUM, fontWeight: 400 }}>
            {triggerBadge}
          </span>
        </button>
      </Popover>
    </span>
  );
}
