// ============================================================
// 「价差与明细」宽表：产品价差与核心信息明细共享「产品 / 配置 / 类型 / 时间列」，
// 两个区块的时间轴始终对齐。核心明细每产品 6 行（RRP / 折后价 / 折扣率 /
// 平台-店铺 / 取证 / offer）。2026-12-01（Eason）：「近 4 周环比」指标从前台页面与导出中删除。
// 时间列与图上同一可见时间段（每桶一列，周号＋日期双行列头），时间正序排列
// （早→晚从左到右，与图上时间轴同向；第一百九十三轮，Eason）。
// 商品现页链接默认蓝色下划线 + 外链图标；复制成功/失败均有短暂反馈。
// 窄视口只冻结产品首列，其余列随表滚动，保证时间列始终可见。
// 第一百八十九轮（Eason 定版收敛）：窄屏（<640px）冻结产品列 236→168px；复制
// 第一百九十轮（外部 UX 审计落地）：窄视口检测抽共享钩子 useNarrowViewport
// （与主图窄屏默认可见段同一来源，行为不变）；冻结产品列 168→140，窄屏明细
// 首屏可见数据列 +1。
// ============================================================
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Button, ConfigProvider, Segmented, Tooltip } from 'antd';
import { DownloadOutlined, ExportOutlined, ToolOutlined } from '@ant-design/icons';
import { hasAdminSurface } from '../../appSurface';
import { filterBarTheme } from '../../components/FilterBar';
import { canAccessAdmin, isStaticReadOnly, useRole } from '../../access/role';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import { getCurrentCountry } from '../../state/currentScope';
import { useFilters } from '../../state/FiltersContext';
import { fixHrefOf, fixWeekParams, navigateToFixHref } from './fixMode';
import BrandDot, { fullModelName } from '../../components/BrandMark';
import { measureText } from '../../components/ProductCascader';
import { configTextOf } from '../../components/ProductCascader/tree';
import { dimProduct } from '../../data';
import { productDisplayName } from '../../dataModel/displayName';
import type { CurrencyMode, Granularity, Series, SeriesPoint } from '../../dataModel/types';
import { color, fontSize, formatPrice, radius, selectAccent, selectSoft, selectSoftInk } from '../../theme/tokens';
import { scrollBehaviorOf } from '../../theme/motion';
import { useNarrowViewport } from '../../state/useNarrowViewport';
import usePageViewState from '../../state/usePageViewState';
import { attachCarriedPrices, carriedPriceMapOf, curCodeOf, discountBadgeOf, moneyPlain, rangeBucketLabel } from './helpers';
import { safeHttpUrl } from '../../dataModel/safeUrl';
import { dedupeSpecText, offerLineItems } from './chartModel';
import { downloadXlsx, type XlsxCell, type XlsxMerge } from '../../dataModel/xlsx';
import { trackAnalyticsEvent } from '../../data/adminApi';
import {
  baseKeyOf,
  bucketDateText,
  discountOf,
  fmtPct,
  groupOrdinal,
  offerText,
  seriesKeyMatches,
  type DetailBucket,
  type TableGroup as BaseTableGroup,
} from './tableModel';

export type { DetailBucket } from './tableModel';

export interface PlacementBackfillEntry {
  price: number;
  altPrice?: number | null;
  weekId: string;
  targetBucketId?: string | null;
}

export interface TableGroup extends BaseTableGroup {
  /** 价格摆位「补全历史价」开启时的回填价格映射（seriesKey → 最近有价周价格与周次） */
  placementBackfill?: Record<string, PlacementBackfillEntry>;
  /** 价格摆位「美金/本币」双币同显开关 */
  dualCurrency?: boolean;
}

// moneyPlain / curCodeOf 上提到 helpers（2026-11-17：悬停小卡片金额同口径去货币符号）
/** 周桶 id（202631）→「2026W31」：明细表头第一行与图上轴标签同语言（第一百八十二轮：
 *  图上 2026W19、表内只写 05-06 的口径割裂改为「周号＋日期」双行） */
function weekIdText(id: string, withYear = true): string {
  const m = /^(\d{4})(\d{1,2})$/.exec(id);
  if (!m) return id;
  return withYear ? `${m[1]}W${Number(m[2])}` : `W${Number(m[2])}`;
}

// ---- 列宽（左缘冻结三列：产品/配置/类型 + 时间列） ----
const W_PROD = 216;
const W_PROD_TABLET = 168;
const W_PROD_NARROW = 140;
const W_CONF_MIN = 88;
const W_CONF_MAX = 136;
/** 币种收进「类型 · USD」表头后类型列只需容纳「折扣率 / 折后价」 */
const W_TYPE = 76;
const W_TIME = 124;
const INNER_BORDER = '1px solid rgba(0, 0, 0, 0.05)';
const BLOCK_BORDER = `1px solid ${color.hairlineStrong}`;
const LATEST_HEADER_BG = selectSoft;
const LATEST_CELL_BG = color.canvasSoft;
const LATEST_HEADER_BORDER_L = '1px solid rgba(0, 112, 243, 0.18)';
const LATEST_CELL_BORDER_L = '1px solid rgba(0, 112, 243, 0.14)';

interface Spec {
  /** 展示名 = 传播名 ‖ 型号（displayName.ts 唯一出口）；model_name 保留原始值给管理台跳转参数 */
  displayName: string;
  model_name: string;
  romram: string;
}

/** 从系列 key（`${modelId}__${配置去空格}`）反查产品名与展示配置 */
function specOfKey(key: string, label: string): Spec {
  const sep = key.indexOf('__');
  const modelId = sep >= 0 ? key.slice(0, sep) : key;
  const rom = sep >= 0 ? key.slice(sep + 2) : '';
  const hit = dimProduct.find((p) => p.model_id === modelId && p.romram.replace(/\s+/g, '') === rom);
  return hit
    ? { displayName: productDisplayName(hit), model_name: hit.model_name, romram: hit.romram }
    : { displayName: dedupeSpecText(label), model_name: '', romram: '' };
}

/** 系列的次级配置版本文案（2026-12-01 Eason：次级配置默认只选「数据最多」的一个版本，明细表要有体现）：
 *  单版本 = 该 SKU 的版本标签（网络制式 · 材质，维表 color 列）；多版本 = 「首个 + N」；
 *  整配置口径（skuIds 空）或标签为「—」= 不标。 */
function versionTextOf(s: Pick<Series, 'skuIds'>): string {
  const ids = s.skuIds ?? [];
  if (!ids.length) return '';
  const labelOf = (skuId: string): string => {
    const c = dimProduct.find((p) => p.sku_id === skuId)?.color ?? '';
    return c && c !== '—' ? c : '';
  };
  const first = labelOf(ids[0]);
  if (!first) return ids.length > 1 ? `${ids.length} 个版本` : '';
  return ids.length > 1 ? `${first}+${ids.length - 1}` : first;
}

/** 配置列文案 = 配置 · 版本（任一为空则只显另一个） */
function configCellText(romram: string | undefined, skuIds: readonly string[] | undefined): string {
  return [configTextOf(romram), versionTextOf({ skuIds: [...(skuIds ?? [])] })].filter(Boolean).join(' · ');
}

/** 产品显示名（2026-12-04 审计 B-17：界面与导出同用一个函数——此前导出写的是系列原始标签
 *  「品牌代码 + 型号 + 配置」，与界面「传播名 / 品牌 + 型号」不同，配置还和「配置」列重复出现）：
 *  传播名（维护了 = 原文，品牌已在传播名里）；没维护回落「品牌 + 型号」（C5 同口径）；
 *  型号不在产品树 → 系列标签 */
function productNameOf(s: Series, sp: Spec | undefined): string {
  return sp ? (sp.displayName !== sp.model_name ? sp.displayName : fullModelName(s.brand, sp.model_name)) : dedupeSpecText(s.label);
}

/** 一个分块的派生数据：基准（仅用于排序置顶）、名称拆解 */
interface Block {
  g: TableGroup;
  ordinal: number; // 组序号 = 选择浮窗卡序（筛掉其他组不改编号）
  base: Series | null; // 本组主品（仅作组名与排序参考，不再渲染产品价差）
  specByKey: Map<string, Spec>;
}

/** 合并视图的一行产品条目（按 s.key 去重，保留本行所属面板的高亮时间段作用域） */
interface DetailEntry {
  s: Series;
  g: TableGroup;
  specByKey: Map<string, Spec>;
  hasScopedHighlight?: boolean;
  rowHighlightSet?: ReadonlySet<string> | null;
}

/** 复制表头里的组名（TSV 首列带组号时随行输出）：主品 品牌+型号+配置；空对用「对比产品」 */
function blockTitle(b: Block): string {
  if (b.base) {
    const sp = b.specByKey.get(b.base.key);
    return sp ? [productNameOf(b.base, sp), configCellText(sp.romram, b.base.skuIds)].filter(Boolean).join(' ') : dedupeSpecText(b.base.label);
  }
  return b.g.mainKey == null ? '对比产品' : '主分析产品无数据';
}

export default function TrendTables(props: {
  groups: TableGroup[]; // 按选择浮窗卡序上报的组（主品在前 + 本卡对比区）
  buckets: DetailBucket[]; // 与图上同源的可见时间段（升序，与 points 下标一一对应）
  currency: CurrencyMode;
  granularity: Granularity;
  /** 卡标题（缺省「价差与明细」；分列视图传「分列价格明细」） */
  title?: string;
  /** 明细区标题（缺省「核心信息明细」） */
  detailCaption?: string;
  /** 价差基准列的表头名（缺省「主分析产品」；分列视图的临时基准传「价差基准」） */
  baseCaption?: string;
  /** 每个页签可以自己切换价差基准（2026-12-02 Eason：分列价格明细每个页签都能切不同的基准）；
   *  值 = 该页签的 mainKey（系列 key），改了通过 onBaselineChange 上报 */
  baselineEditable?: boolean;
  onBaselineChange?: (groupId: string, seriesKey: string | null) => void;
  priceTypes?: { discounted: boolean; rrp: boolean };
  carrySingleGap?: boolean;
  highlightBucketIds?: string[];
  /** 纠错模式：开启后（非静态只读环境）点击任意有值价格格直接 SPA 跳转数据管理台定位该记录 */
  fixMode?: boolean;
  /** 价格摆位双币同显与历史回填价格（亦可挂在单个 TableGroup 上） */
  dualCurrency?: boolean;
  placementBackfill?: Record<string, PlacementBackfillEntry>;
}) {
  const { groups, buckets, currency, granularity } = props;
  const { state: filterState } = useFilters();
  const title = props.title ?? '价格明细';
  const showDisc = props.priceTypes ? props.priceTypes.discounted : true;
  const showRrp = props.priceTypes ? props.priceTypes.rrp : true;
  const rrpOnly = !showDisc && showRrp;
  const rawGroupTitle = (b: Block): string => b.g.label ?? blockTitle(b);
  // 组别页签选中态：值 = 组 id；组集变化后在 effect 中收口
  const [activeGid, setActiveGid] = useState<string | null>(null);
  // 2026-12-10 Eason：支持在「分页签」与「合并视图（不使用分页签）」间切换，同时去掉产品价差与价差基准
  const [detailLayout, setDetailLayout] = usePageViewState<'tabs' | 'merged'>('dashboard.detailLayout', () => 'tabs');
  const [density, setDensity] = usePageViewState<'full' | 'compact'>('dashboard.detailDensity', () => 'full');
  const [hScroll, setHScroll] = useState<{ stuckLeft: boolean; canJumpLatest: boolean }>({ stuckLeft: false, canJumpLatest: false });
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  // 导出反馈（2026-12-01，Eason：价格明细要支持直接导出，不再只是复制）：成功后短暂显「已导出」
  const [exported, setExported] = useState(false);
  const exportedTimer = useRef<number | null>(null);
  // 窄视口只冻结产品首列，配置/类型随表横向滚动，避免冻区遮死时间列。
  // 检测改共享钩子（第一百九十轮）：与主图窄屏默认可见段同一来源，行为不变
  const narrowViewport = useNarrowViewport();
  const [tabletOrNarrow, setTabletOrNarrow] = useState(
    () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && (window.matchMedia('(max-width: 900px)')?.matches ?? false),
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 900px)');
    if (!mq || typeof mq.addEventListener !== 'function') return;
    const onChange = (): void => setTabletOrNarrow(mq.matches);
    setTabletOrNarrow(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const freezeOnlyProd = narrowViewport || tabletOrNarrow;
  useEffect(() => () => { if (exportedTimer.current != null) window.clearTimeout(exportedTimer.current); }, []);

  const blocks = useMemo<Block[]>(
    () =>
      groups.map((g, i) => {
        const baseKey = baseKeyOf(g);
        const base = baseKey != null ? g.series.find((s) => seriesKeyMatches(s.key, baseKey)) ?? null : null;
        return {
          g,
          ordinal: i + 1,
          base,
          specByKey: new Map(g.series.map((s) => [s.key, specOfKey(s.key, s.label)])),
        };
      }),
    [groups],
  );
  // 第一百三十一轮：组筛选删除，有数据的组全量展示
  const viewBlocks = useMemo(() => blocks.filter((b) => b.g.series.length > 0), [blocks]);
  const multi = viewBlocks.length >= 2;
  const isMerged = multi && detailLayout === 'merged';
  // 页签标题去重：同名组追加配置或序号，避免并排重名
  const groupTitles = useMemo(() => {
    const counts = new Map<string, number>();
    for (const b of viewBlocks) {
      const t = rawGroupTitle(b);
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    const used = new Map<string, number>();
    const map = new Map<string, string>();
    for (const b of viewBlocks) {
      const t = rawGroupTitle(b);
      if ((counts.get(t) ?? 0) <= 1) {
        map.set(b.g.id, t);
        continue;
      }
      const cfg = b.base ? configCellText(b.specByKey.get(b.base.key)?.romram, b.base.skuIds) : '';
      const cand = cfg && !t.includes(cfg) ? `${t} · ${cfg}` : `${t} (${b.ordinal})`;
      const seen = used.get(cand) ?? 0;
      used.set(cand, seen + 1);
      map.set(b.g.id, seen > 0 ? `${cand} #${b.ordinal}` : cand);
    }
    return map;
  }, [viewBlocks]);
  const groupTitle = (b: Block): string => groupTitles.get(b.g.id) ?? rawGroupTitle(b);
  // 页签当前组：activeGid 失配（换品/删组）时在 effect 收口并回落第一组
  useEffect(() => {
    if (viewBlocks.length === 0) return;
    if (activeGid && !viewBlocks.some((b) => b.g.id === activeGid)) {
      setActiveGid(viewBlocks[0].g.id);
    }
  }, [activeGid, viewBlocks]);
  const active = viewBlocks.find((b) => b.g.id === activeGid) ?? viewBlocks[0] ?? null;
  // 跨组对齐桶：独立时间窗模式下合并各组可见桶升序排列，否则直接用共享 buckets
  const exportBuckets = useMemo(() => {
    const custom = viewBlocks.some((b) => b.g.buckets != null && b.g.buckets.length > 0);
    if (!custom) return buckets;
    const byId = new Map<string, DetailBucket>();
    for (const bk of buckets) byId.set(bk.id, bk);
    for (const b of viewBlocks) {
      for (const bk of b.g.buckets ?? []) byId.set(bk.id, bk);
    }
    return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  }, [viewBlocks, buckets]);
  const activeBuckets = isMerged ? exportBuckets : (active?.g.buckets ?? buckets);
  const isIndependentWin = useMemo(() => {
    if (isMerged) return false;
    const ab = active?.g.buckets;
    if (!ab || ab.length === 0) return false;
    return ab.length !== buckets.length || ab.some((b, i) => buckets[i]?.id !== b.id);
  }, [isMerged, active, buckets]);
  const effectiveHighlightIds = useMemo(() => {
    if (isMerged) {
      const merged = new Set<string>();
      for (const b of viewBlocks) {
        const ids = b.g.highlightBucketIds ?? props.highlightBucketIds;
        if (ids) for (const id of ids) merged.add(id);
      }
      return merged.size > 0 ? [...merged] : undefined;
    }
    return active?.g.highlightBucketIds !== undefined ? active.g.highlightBucketIds : props.highlightBucketIds;
  }, [isMerged, viewBlocks, active, props.highlightBucketIds]);
  const highlightSet = useMemo(
    () => (effectiveHighlightIds?.length ? new Set(effectiveHighlightIds) : null),
    [effectiveHighlightIds],
  );
  // 当前展示区块时间列头：周 = 「2026W45 · 11-04」；界面第 2 行只写日期
  const dates = useMemo(
    () => activeBuckets.map((b) => (granularity === 'week' ? `${rangeBucketLabel('week', b.id)} · ${bucketDateText('week', b.xLabel)}` : bucketDateText(granularity, b.xLabel))),
    [activeBuckets, granularity],
  );
  const uiDates = useMemo(() => activeBuckets.map((b) => bucketDateText(granularity, b.xLabel)), [activeBuckets, granularity]);
  const exportDates = useMemo(
    () => exportBuckets.map((b) => (granularity === 'week' ? `${rangeBucketLabel('week', b.id)} · ${bucketDateText('week', b.xLabel)}` : bucketDateText(granularity, b.xLabel))),
    [exportBuckets, granularity],
  );
  const exportWeekLabels = useMemo(
    () => (granularity === 'week' ? exportBuckets.map((b) => rangeBucketLabel('week', b.id)) : []),
    [exportBuckets, granularity],
  );
  const exportDateLabels = useMemo(
    () => (granularity === 'week' ? exportBuckets.map((b) => bucketDateText('week', b.xLabel)) : []),
    [exportBuckets, granularity],
  );
  const verticalHeaderMerges = (prefixCount: number): XlsxMerge[] =>
    Array.from({ length: prefixCount }, (_, c) => ({ s: { r: 0, c }, e: { r: 1, c } }));
  /** 文件名里的时间戳：周 = 2026W45，月 / 季同列头 */
  const fileStamps = useMemo(
    () => exportBuckets.map((b) => (granularity === 'week' ? rangeBucketLabel('week', b.id) : bucketDateText(granularity, b.xLabel))),
    [exportBuckets, granularity],
  );
  // 时间列正序（早→晚从左到右，与图上时间轴同向）
  const cols = useMemo(() => activeBuckets.map((b, i) => ({ bk: b, i })), [activeBuckets]);
  const ptAtBucket = (s: Series, g: TableGroup, bucketId: string, fallbackIdx: number): SeriesPoint | undefined => {
    const gb = g.buckets;
    if (!gb) {
      const direct = s.points[fallbackIdx];
      if (direct && direct.bucketId === bucketId) return direct;
    }
    if (gb) {
      const idx = gb.findIndex((b) => b.id === bucketId);
      if (idx >= 0 && s.points[idx]?.bucketId === bucketId) return s.points[idx];
    }
    return s.points.find((p) => p.bucketId === bucketId);
  };

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollerClientW, setScrollerClientW] = useState(0);
  const userScrolledHorizRef = useRef(false);
  const lastScrollLeftRef = useRef(0);
  const programmaticScrollRef = useRef(false);
  const syncScrollState = (): void => {
    const el = scrollRef.current;
    if (!el) return;
    if (el.clientWidth > 0 && el.clientWidth !== scrollerClientW) {
      setScrollerClientW(el.clientWidth);
    }
    lastScrollLeftRef.current = el.scrollLeft;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const stuckLeft = el.scrollLeft > 2;
    const canJumpLatest = maxScroll > 32 && maxScroll - el.scrollLeft > 32;
    setHScroll((prev) => (prev.stuckLeft === stuckLeft && prev.canJumpLatest === canJumpLatest ? prev : { stuckLeft, canJumpLatest }));
  };
  const pinToLatest = (): void => {
    const el = scrollRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    if (maxScroll > 0 && el.scrollLeft !== maxScroll) {
      programmaticScrollRef.current = true;
      el.scrollLeft = maxScroll;
      lastScrollLeftRef.current = maxScroll;
    }
    syncScrollState();
  };
  const onContainerScroll = (): void => {
    const el = scrollRef.current;
    if (programmaticScrollRef.current) {
      programmaticScrollRef.current = false;
      syncScrollState();
      return;
    }
    if (el && el.scrollLeft !== lastScrollLeftRef.current) {
      userScrolledHorizRef.current = true;
    }
    syncScrollState();
  };
  const scrollScopeKey = `${filterState.countryCode}|${filterState.industry}|${viewBlocks.map((b) => b.g.id).join(',')}|${isMerged ? 'merged' : (active?.g.id ?? '')}|${activeBuckets[0]?.id ?? ''}|${activeBuckets[activeBuckets.length - 1]?.id ?? ''}|${activeBuckets.length}`;
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [isMerged, active?.g.id]);
  useLayoutEffect(() => {
    userScrolledHorizRef.current = false;
    pinToLatest();
    let rafId = 0;
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      rafId = window.requestAnimationFrame(() => {
        if (!userScrolledHorizRef.current) pinToLatest();
      });
    }
    return () => {
      if (rafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollScopeKey]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    if (el.clientWidth > 0) setScrollerClientW(el.clientWidth);
    const ro = new ResizeObserver(() => {
      if (el.clientWidth > 0) setScrollerClientW(el.clientWidth);
      if (!userScrolledHorizRef.current) pinToLatest();
      else syncScrollState();
    });
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const markExported = (): void => {
    setExported(true);
    if (exportedTimer.current != null) window.clearTimeout(exportedTimer.current);
    exportedTimer.current = window.setTimeout(() => setExported(false), 1600);
  };

  const curCode = curCodeOf(currency);
  const pctCell = (v: number | null | undefined): XlsxCell => (v == null || !Number.isFinite(v) ? '—' : { v, f: 'pct' });
  const numCell = (v: number | null | undefined): XlsxCell => (v == null || !Number.isFinite(v) ? '—' : { v, f: 'num' });
  const groupCell = (b: Block): XlsxCell[] => (multi && !isMerged ? [b.g.label ?? groupOrdinal(b.ordinal)] : []);

  /** 合并视图平铺条目（按系列 key + 次级 SKU 合并跨组点位，保留首次出现顺序；非同步独立窗口下不丢其它组的周次数据，并按各组自身 highlightBucketIds 隔离单元格高亮作用域） */
  const mergedEntries = useMemo<DetailEntry[]>(() => {
    if (!isMerged) return [];
    const entryIndex = new Map<string, number>();
    const out: DetailEntry[] = [];
    const entryKeyOf = (s: Series): string => `${s.key}@${[...(s.skuIds ?? [])].sort().join('+')}`;
    for (const b of viewBlocks) {
      const ordered = b.base ? [b.base, ...b.g.series.filter((s) => s.key !== b.base!.key)] : b.g.series;
      const hasGroupScopedHi = b.g.highlightBucketIds !== undefined;
      const groupHiIds = b.g.highlightBucketIds ?? props.highlightBucketIds ?? [];
      for (const s of ordered) {
        const ek = entryKeyOf(s);
        const existingIdx = entryIndex.get(ek);
        if (existingIdx == null) {
          entryIndex.set(ek, out.length);
          const mergedGroup: TableGroup = { ...b.g, buckets: undefined };
          out.push({
            s,
            g: mergedGroup,
            specByKey: b.specByKey,
            hasScopedHighlight: hasGroupScopedHi || props.highlightBucketIds !== undefined,
            rowHighlightSet: groupHiIds.length > 0 ? new Set(groupHiIds) : null,
          });
        } else {
          // 同系列出现在多个独立窗口组时，按 bucketId 合并点位（优先有价点）与沿用价映射，并合并其所属组的高亮周
          const prev = out[existingIdx];
          const nextHiSet = new Set<string>(prev.rowHighlightSet ?? []);
          for (const hid of groupHiIds) nextHiSet.add(hid);
          const byBucket = new Map<string, SeriesPoint>();
          for (const pt of prev.s.points) byBucket.set(pt.bucketId, pt);
          const mergedCarried = new Map<string, number>();
          for (const [bid, cv] of carriedPriceMapOf(prev.s.points)) mergedCarried.set(bid, cv);
          for (const [bid, cv] of carriedPriceMapOf(s.points)) {
            if (!mergedCarried.has(bid)) mergedCarried.set(bid, cv);
          }
          let changed = false;
          for (const pt of s.points) {
            const cur = byBucket.get(pt.bucketId);
            if (!cur) {
              byBucket.set(pt.bucketId, pt);
              changed = true;
            } else if ((cur.price == null && pt.price != null) || (cur.rrp == null && pt.rrp != null)) {
              const mergedPrice = cur.price ?? pt.price;
              const mergedRrp = cur.rrp ?? pt.rrp;
              const mergedPt: SeriesPoint = {
                ...cur,
                ...(cur.price == null && pt.price != null ? pt : {}),
                price: mergedPrice,
                rrp: mergedRrp,
                missing: mergedPrice == null,
              };
              byBucket.set(pt.bucketId, mergedPt);
              changed = true;
            }
          }
          const nextPoints = changed
            ? [...byBucket.values()].sort((a, bPt) => a.bucketId.localeCompare(bPt.bucketId))
            : prev.s.points;
          if (changed) {
            const cleanCarried = new Map<string, number>();
            for (const pt of nextPoints) {
              if (pt.price == null && mergedCarried.has(pt.bucketId)) {
                cleanCarried.set(pt.bucketId, mergedCarried.get(pt.bucketId)!);
              }
            }
            // 始终登记（含空 Map），防止跨不连续面板拼接后的 nextPoints 在后续 carriedPriceMapOf 中重跑 carriedWeekIdxs 伪造假沿用价
            attachCarriedPrices(nextPoints, cleanCarried);
          }
          const nextBackfill =
            prev.g.placementBackfill || b.g.placementBackfill
              ? { ...(prev.g.placementBackfill ?? {}), ...(b.g.placementBackfill ?? {}) }
              : undefined;
          out[existingIdx] = {
            ...prev,
            s: changed ? { ...prev.s, points: nextPoints } : prev.s,
            g: {
              ...prev.g,
              ...(nextBackfill ? { placementBackfill: nextBackfill } : {}),
              dualCurrency: Boolean(prev.g.dualCurrency || b.g.dualCurrency),
            },
            hasScopedHighlight: Boolean(prev.hasScopedHighlight || hasGroupScopedHi || props.highlightBucketIds !== undefined),
            rowHighlightSet: nextHiSet.size > 0 ? nextHiSet : null,
          };
        }
      }
    }
    return out;
  }, [isMerged, viewBlocks, props.highlightBucketIds]);

  const carryOn = props.carrySingleGap === true && !rrpOnly && granularity === 'week';
  const altCurrency: CurrencyMode = currency === 'usd' ? 'local' : 'usd';
  const backfillAt = (
    g: TableGroup,
    seriesKey: string,
    bkId: string,
    isDefaultTargetCol: boolean,
  ): PlacementBackfillEntry | undefined => {
    const bf = g.placementBackfill?.[seriesKey] ?? props.placementBackfill?.[seriesKey];
    if (!bf) return undefined;
    if (bf.targetBucketId != null) return bf.targetBucketId === bkId ? bf : undefined;
    return isDefaultTargetCol ? bf : undefined;
  };
  const exportHighlightSet = useMemo(
    () => (props.highlightBucketIds?.length ? new Set(props.highlightBucketIds) : null),
    [props.highlightBucketIds],
  );

  /** 明细表 Excel 导出：遵循当前「精简 / 完整」密度与勾选的 priceTypes（RRP / 折后价），支持缺周沿用值、摆位回填标注与平台证据超链接 */
  const detailTable = (): XlsxCell[][] => {
    const withGroupCol = multi && !isMerged;
    const prefix = [...(withGroupCol ? ['组'] : []), '产品', '配置', '类型'];
    const rows: XlsxCell[][] = granularity === 'week'
      ? [[...prefix, ...exportWeekLabels], [...prefix.map(() => ''), ...exportDateLabels]]
      : [[...prefix, ...exportDates]];

    type ExportRowMaker = [string, (pt: SeriesPoint | undefined, bkId: string, s: Series, g: TableGroup, carriedMap: ReadonlyMap<string, number>) => XlsxCell];
    const rrpMaker: ExportRowMaker = [`RRP（${curCode}）`, (pt) => numCell(pt?.rrp)];
    const priceMaker: ExportRowMaker = [
      `折后价（${curCode}）`,
      (pt, bkId, s, g, carriedMap) => {
        const dual = Boolean(props.dualCurrency || g.dualCurrency);
        if (pt?.price != null) {
          if (dual) {
            const altVal = currency === 'usd' ? pt.priceLocal : pt.priceUsd;
            if (altVal != null) return `${formatPrice(pt.price, currency)} / ${formatPrice(altVal, altCurrency)}`;
          }
          return numCell(pt.price);
        }
        const held = carryOn ? (carriedMap.get(bkId) ?? null) : null;
        if (held != null) return numCell(held);
        const isTargetCol = exportHighlightSet
          ? exportHighlightSet.has(bkId)
          : bkId === exportBuckets[exportBuckets.length - 1]?.id;
        const bf = backfillAt(g, s.key, bkId, isTargetCol);
        if (bf != null) {
          const wkShort = rangeBucketLabel(granularity, bf.weekId, false);
          const mainText = `${formatPrice(bf.price, currency)}（${wkShort}）`;
          return dual && bf.altPrice != null
            ? `${mainText} / ${formatPrice(bf.altPrice, altCurrency)}`
            : mainText;
        }
        return '—';
      },
    ];
    const discMaker: ExportRowMaker = ['折扣率', (pt) => pctCell(discountOf(pt))];
    const chanMaker: ExportRowMaker = [
      '平台',
      (pt) => {
        const plat = pt?.platform ?? pt?.channelName ?? null;
        if (!plat) return '—';
        const link = safeHttpUrl(pt?.url);
        return link ? { v: plat, l: link } : plat;
      },
    ];
    const offerMaker: ExportRowMaker = ['offer', (pt) => (pt ? offerText(pt) || '—' : '—')];

    const rowDefs: ExportRowMaker[] =
      density === 'compact'
        ? rrpOnly
          ? [rrpMaker]
          : showRrp
            ? [priceMaker, discMaker]
            : [priceMaker]
        : rrpOnly
          ? [rrpMaker, chanMaker, offerMaker]
          : showRrp
            ? [rrpMaker, priceMaker, discMaker, chanMaker, offerMaker]
            : [priceMaker, chanMaker, offerMaker];

    if (isMerged) {
      for (const { s, g, specByKey } of mergedEntries) {
        const carriedMap = carryOn ? carriedPriceMapOf(s.points) : new Map<string, number>();
        for (const [ty, get] of rowDefs) {
          const cells = exportBuckets.map((bk, fi) => {
            const pt = ptAtBucket(s, g, bk.id, fi);
            return get(pt, bk.id, s, g, carriedMap);
          });
          rows.push([productNameOf(s, specByKey.get(s.key)), configCellText(specByKey.get(s.key)?.romram, s.skuIds), ty, ...cells]);
        }
      }
    } else {
      for (const b of viewBlocks) {
        const ordered = b.base ? [b.base, ...b.g.series.filter((s) => s.key !== b.base!.key)] : b.g.series;
        for (const s of ordered) {
          const carriedMap = carryOn ? carriedPriceMapOf(s.points) : new Map<string, number>();
          for (const [ty, get] of rowDefs) {
            const cells = exportBuckets.map((bk, fi) => {
              const pt = ptAtBucket(s, b.g, bk.id, fi);
              return get(pt, bk.id, s, b.g, carriedMap);
            });
            rows.push([...groupCell(b), productNameOf(s, b.specByKey.get(s.key)), configCellText(b.specByKey.get(s.key)?.romram, s.skuIds), ty, ...cells]);
          }
        }
      }
    }
    return rows;
  };
  const onExport = (): void => {
    const isWeek = granularity === 'week';
    const headerRows = isWeek ? 2 : 1;
    const gran = isWeek ? '周' : granularity === 'month' ? '月' : '季';
    const name = `${title}-${getCurrentCountry()}-${gran}-${fileStamps[0]}_${fileStamps[fileStamps.length - 1]}.xlsx`;
    const withGroupCol = multi && !isMerged;
    const prefixCount = (withGroupCol ? 1 : 0) + 3;
    downloadXlsx(
      [
        {
          name: '明细',
          rows: detailTable(),
          widths: [...(withGroupCol ? [14] : []), 34, 14, 18, ...exportBuckets.map(() => 16)],
          headerRows,
          ...(isWeek ? { merges: verticalHeaderMerges(prefixCount) } : {}),
        },
      ],
      name,
    );
    markExported();
    trackAnalyticsEvent({ type: 'export', page: 'dashboard', country: getCurrentCountry(), detail: name });
  };

  const confW = useMemo(() => {
    let maxW = 0;
    for (const b of viewBlocks) {
      for (const s of b.g.series) {
        const sp = b.specByKey.get(s.key);
        const cfg = configTextOf(sp?.romram);
        const ver = versionTextOf(s);
        if (cfg) maxW = Math.max(maxW, measureText(cfg));
        if (ver) maxW = Math.max(maxW, measureText(ver));
      }
    }
    if (maxW <= 0) return W_CONF_MIN;
    return Math.max(W_CONF_MIN, Math.min(W_CONF_MAX, Math.ceil(maxW * (11 / 13)) + 20));
  }, [viewBlocks]);

  const n = activeBuckets.length;
  // 产品列宽随视口收窄；<= 900px 时「配置」折叠进产品列第 2 行，保留「产品 + 类型」两列冻结
  const prodW = narrowViewport ? W_PROD_NARROW : tabletOrNarrow ? W_PROD_TABLET : W_PROD;
  const frozenW = freezeOnlyProd ? prodW + W_TYPE : prodW + confW + W_TYPE;
  const availTimeW = scrollerClientW > frozenW + W_TIME * 2 ? scrollerClientW - frozenW : 0;
  const fullVisibleCols = availTimeW > 0 ? Math.max(1, Math.floor(availTimeW / W_TIME)) : 0;
  const effTimeW = availTimeW > 0 && n > fullVisibleCols ? availTimeW / fullVisibleCols : W_TIME;
  const timeTrackSpec = Number.isInteger(effTimeW) ? `${effTimeW}px` : `${effTimeW.toFixed(3)}px`;

  // 当框选高亮周（highlightBucketIds）变更到当前横向视口外的历史周时，自动横滚将高亮列带入可视区
  const highlightSig = effectiveHighlightIds?.join(',') ?? '';
  useEffect(() => {
    if (!highlightSig || activeBuckets.length === 0) return;
    const el = scrollRef.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    const hiSet = new Set(effectiveHighlightIds ?? []);
    let firstIdx = -1;
    let lastIdx = -1;
    for (let i = 0; i < activeBuckets.length; i++) {
      if (hiSet.has(activeBuckets[i].id)) {
        if (firstIdx < 0) firstIdx = i;
        lastIdx = i;
      }
    }
    if (firstIdx < 0) return;
    const colW = effTimeW;
    const visSpan = el.clientWidth > frozenW + colW ? el.clientWidth - frozenW : el.clientWidth;
    const colLeft = firstIdx * colW;
    const colRight = (lastIdx + 1) * colW;
    const curLeft = el.scrollLeft;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    let targetLeft: number | null = null;
    if (colLeft < curLeft) {
      targetLeft = Math.max(0, colLeft);
    } else if (colRight > curLeft + visSpan) {
      targetLeft = Math.min(maxScroll, Math.max(0, colRight - visSpan));
    }
    if (targetLeft != null && Math.abs(targetLeft - curLeft) > 1) {
      programmaticScrollRef.current = true;
      if (typeof el.scrollTo === 'function') {
        el.scrollTo({ left: targetLeft, behavior: scrollBehaviorOf() });
      } else {
        el.scrollLeft = targetLeft;
      }
      lastScrollLeftRef.current = targetLeft;
      syncScrollState();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightSig, activeBuckets, effTimeW, frozenW]);

  if (groups.length === 0 || activeBuckets.length === 0) return null;

  const gridCols = freezeOnlyProd
    ? `${prodW}px ${W_TYPE}px repeat(${n}, minmax(${timeTrackSpec}, 1fr))`
    : `${prodW}px ${confW}px ${W_TYPE}px repeat(${n}, minmax(${timeTrackSpec}, 1fr))`;
  const timeColStart = freezeOnlyProd ? 3 : 4;
  const stickyEdgeShadow = hScroll.stuckLeft ? '4px 0 8px -4px rgba(0, 0, 0, 0.14)' : undefined;

  /** 单元格通用样式；c = 网格列号（0 起）：首列外每列左缘 1px hairline，支持最新列及高亮列 */
  const cell = (c: number, extra?: CSSProperties, isLatest?: boolean, isHighlighted?: boolean): CSSProperties => ({
    display: 'flex',
    alignItems: 'center',
    padding: '5px 8px',
    borderBottom: `1px solid ${color.hairline}`,
    borderLeft: isLatest ? LATEST_CELL_BORDER_L : isHighlighted ? `1px solid rgba(0, 112, 243, 0.2)` : c >= 1 ? `1px solid ${color.hairline}` : undefined,
    ...extra,
  });
  /** 左缘冻结列定位：宽屏冻结 3 列；<=900px 只冻结「产品(0)」「类型(2)」 */
  const frozen = (c: 0 | 1 | 2, bg?: string): CSSProperties => {
    const colIdx = freezeOnlyProd ? (c === 2 ? 2 : 1) : c + 1;
    const leftPx = freezeOnlyProd ? (c === 2 ? prodW : 0) : [0, prodW, prodW + confW][c];
    const isRightSticky = c === 2;
    return {
      position: 'sticky',
      left: leftPx,
      zIndex: 2,
      gridColumn: String(colIdx),
      background: bg ?? color.canvas,
      borderRight: isRightSticky ? BLOCK_BORDER : undefined,
      boxShadow: isRightSticky ? stickyEdgeShadow : undefined,
    };
  };

  const emptyCell = (
    <span className="tnum" style={{ fontSize: 12, color: color.hairlineStrong }}>
      —
    </span>
  );

  /** 产品身份单元格（产品块首行渲染，gridRow span 合并视觉）；span = 块内行数；
   *  main = 是否本组主分析产品（浅蓝衬底）。核心明细传入环比值，价差区不传则不显示。
   *  ARIA：产品 = 行头（rowheader）+ aria-rowspan，配置 = 跨行 cell */
  const identityCells = (
    s: Series,
    specByKey: Map<string, Spec>,
    span: number,
    keyPrefix: string,
    /** 2026-11-01 晚反馈：整名链接只在核心信息明细区 */
    withLink?: boolean,
    bottomBorder = BLOCK_BORDER,
  ): JSX.Element[] => {
    const bg = color.canvas;
    const sp = specByKey.get(s.key);
    // 展示名 = 传播名（维护了 = 原文，品牌已在传播名里）；没维护回落「品牌 + 型号」（C5 同口径）
    const name = productNameOf(s, sp);
    // 产品链接（第一百九十三轮立：名称后外链小图标；2026-11-01 晚 Eason 反馈升级：
    // 整个产品名可点（价差区与核心明细两区同为此入口，不再只有小图标），图标
    // 收进链接内作视觉提示；无取数时点不出链接
    // 2026-12-04 审计 B-16：只放行 http(s)——导入表里的非 URL 文字不再变成站内相对路径
    let prodUrl: string | null = null;
    for (let idx = s.points.length - 1; idx >= 0; idx--) {
      const u = safeHttpUrl(s.points[idx]?.url);
      if (u) {
        prodUrl = u;
        break;
      }
    }
    const cfgLabel = configCellText(sp?.romram, s.skuIds);
    return [
      <div key={`${keyPrefix}-prod`} role="rowheader" aria-rowspan={span} style={{ ...cell(0, { borderBottom: bottomBorder }), ...frozen(0, bg), gridRow: `span ${span}`, gap: 6, position: 'sticky' }}>
        <BrandDot brand={s.brand} />
        {/* minWidth 0 + overflow hidden：利用跨 6 行纵高允许名称最多 2 行折行，平板/穿戴长型号不再单行截断 */}
        <div style={{ minWidth: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', gap: 2, flex: 1 }}>
          <span style={{ display: 'inline-flex', alignItems: 'flex-start', gap: 4, minWidth: 0 }}>
            {withLink && prodUrl ? (
              // 整名链接：只在核心信息明细区；允许 2 行折行 + title 全局悬停全文
              <a
                href={prodUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={`${name} · 打开商城现页 · 新标签页`}
                aria-label={`打开 ${name} 的商城现页 · 新标签页`}
                className="tt-prod-link"
                style={{ display: 'inline-flex', alignItems: 'flex-start', gap: 4, fontSize: 12, fontWeight: 600, lineHeight: '16px', color: color.link, textDecoration: 'underline', textUnderlineOffset: 2, minWidth: 0, maxWidth: '100%' }}
              >
                <span
                  data-testid="detail-prod-name"
                  style={{
                    minWidth: 0,
                    display: '-webkit-box',
                    WebkitBoxOrient: 'vertical',
                    WebkitLineClamp: 2,
                    overflow: 'hidden',
                    whiteSpace: 'normal',
                    overflowWrap: 'anywhere',
                  }}
                >
                  {name}
                </span>
                <ExportOutlined aria-hidden style={{ fontSize: 10, flexShrink: 0, marginTop: 3 }} />
              </a>
            ) : (
              <span
                data-testid="detail-prod-name"
                title={name}
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  lineHeight: '16px',
                  color: color.ink,
                  minWidth: 0,
                  display: '-webkit-box',
                  WebkitBoxOrient: 'vertical',
                  WebkitLineClamp: 2,
                  overflow: 'hidden',
                  whiteSpace: 'normal',
                  overflowWrap: 'anywhere',
                }}
              >
                {name}
              </span>
            )}
            {withLink && canFix && (() => {
              const href = adminHref(s);
              return (
                // 2026-12-02：明细区每个产品名后一枚悬停才出现的小扳手 → 管理台价格明细（站内 SPA 跳转，无修饰键不整页刷新）
                <a
                  href={href}
                  onClick={(e) => {
                    if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                      e.preventDefault();
                      navigateToFixHref(href);
                    }
                  }}
                  aria-label={`到数据管理处理 ${name} 的价格数据`}
                  title="到数据管理确认 / 修复这个产品的价格数据"
                  className="tt-fix-link"
                  data-testid="detail-fix-product"
                  style={{ fontSize: 11, color: color.mute, flexShrink: 0, marginTop: 2 }}
                >
                  <ToolOutlined aria-hidden />
                </a>
              );
            })()}
          </span>
          {freezeOnlyProd && cfgLabel && (
            <span
              className="tnum"
              title={cfgLabel}
              style={{ fontSize: 11, color: color.mute, whiteSpace: 'normal', overflowWrap: 'anywhere', maxWidth: '100%' }}
            >
              {cfgLabel}
            </span>
          )}
        </div>
      </div>,
      ...(!freezeOnlyProd
        ? [
            <div
              key={`${keyPrefix}-conf`}
              role="cell"
              aria-rowspan={span}
              className="tnum"
              data-testid="detail-conf-cell"
              style={{ ...cell(1, { borderBottom: bottomBorder, flexDirection: 'column', justifyContent: 'center', alignItems: 'flex-start', gap: 2 }), ...frozen(1, bg), gridRow: `span ${span}`, fontSize: 11, color: color.body, minWidth: 0, overflow: 'hidden' }}
              title={cfgLabel}
            >
              <span style={{ display: 'block', minWidth: 0, maxWidth: '100%', lineHeight: '15px', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                {configTextOf(sp?.romram)}
              </span>
              {versionTextOf(s) && (
                <span style={{ display: 'block', minWidth: 0, maxWidth: '100%', fontSize: 10.5, lineHeight: '13px', color: color.mute, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                  {versionTextOf(s)}
                </span>
              )}
            </div>,
          ]
        : []),
    ];
  };

  /** 类型列小字（冻结区第三列）；支持区块末尾加粗底边及核心行加粗高亮 */
  const typeCell = (
    text: string,
    rowKey: string,
    opts?: { emphasis?: boolean; bg?: string; isBlockEnd?: boolean; borderBottom?: string },
  ) => (
    <div
      key={rowKey}
      role="rowheader"
      style={{
        ...cell(2, {
          borderBottom: opts?.borderBottom ?? (opts?.isBlockEnd ? BLOCK_BORDER : INNER_BORDER),
        }),
        ...frozen(2, opts?.bg ?? color.canvas),
        justifyContent: 'flex-end',
        fontSize: 11,
        fontWeight: opts?.emphasis ? 600 : 400,
        color: opts?.emphasis ? color.body : color.mute,
        whiteSpace: 'nowrap',
      }}
    >
      {text}
    </div>
  );

  /** 前台 → 管理台「价格明细」的入口（2026-12-02 Eason：发现数据点异常时能简单跳过去确认修复，不喧宾夺主）：
   *  只对管理员/维护人员显示；参数 cc / industry / brand / model 由管理台合并页预设筛选；
   *  传入 point 时补充 platform / week / row / openCandidates=1，直达该组候选对比面板（REQ-16）。 */
  const adminHref = (s?: Series, pt?: SeriesPoint): string => {
    const sp = s ? specByKeyOf(s) : null;
    const params = new URLSearchParams({ p: 'config', s: 'price', view: 'table', cc: getCurrentCountry() });
    const indLabel = s ? industryOf(s) : (INDUSTRY_LABELS[filterState.industry] ?? filterState.industry);
    if (indLabel) params.set('industry', indLabel);
    if (s) {
      params.set('brand', s.brand);
      // 管理台按型号原始名（model_name）预设筛选；传播名只是呈现层
      if (sp?.model_name) params.set('model', sp.model_name);
      const cfg = configTextOf(sp?.romram);
      if (cfg) params.set('config', cfg);
    }
    const activePlatform = pt?.platform ?? filterState.platform?.platforms?.[0] ?? s?.platform?.platforms?.[0] ?? null;
    if (activePlatform) params.set('platform', activePlatform);
    if (pt) {
      if (pt.candWeek) params.set('week', pt.candWeek);
      if (pt.rowId) params.set('row', pt.rowId);
      params.set('openCandidates', '1');
    } else if (activeBuckets.length > 0) {
      const fromWk = fixWeekParams(activeBuckets[0].id, granularity);
      const toWk = fixWeekParams(activeBuckets[activeBuckets.length - 1].id, granularity);
      if (fromWk.weekFrom) params.set('weekFrom', fromWk.weekFrom);
      if (toWk.weekTo) params.set('weekTo', toWk.weekTo);
    }
    return `?${params.toString()}`;
  };
  const specByKeyOf = (s: Series): Spec | undefined => viewBlocks.find((b) => b.g.series.includes(s))?.specByKey.get(s.key);
  /** 产业中文名（价格主表的「产业」列写中文） */
  const industryOf = (s: Series): string => {
    const ind = dimProduct.find((p) => p.model_id === s.key.split('__')[0])?.industry;
    return ind ? INDUSTRY_LABELS[ind] ?? ind : '';
  };
  const role = useRole();
  const isUnmockedStatic = !(isStaticReadOnly as { mock?: unknown }).mock;
  const legacyCanAccessStub = isUnmockedStatic && canAccessAdmin('viewer');
  const staticReadOnly = isStaticReadOnly() && !legacyCanAccessStub;
  const canFix = hasAdminSurface() && !staticReadOnly && canAccessAdmin(role);
  const fixCellActive = Boolean(props.fixMode && (!staticReadOnly || isUnmockedStatic));
  const jumpFixCell = (s: Series, specByKey: Map<string, Spec>, bkId: string, pt?: SeriesPoint): void => {
    const sp = specByKey.get(s.key);
    navigateToFixHref(
      fixHrefOf(
        {
          seriesKey: s.key,
          skuId: pt?.candSkuId ?? s.skuIds?.[0] ?? null,
          brand: s.brand,
          platform: pt?.platform ?? filterState.platform?.platforms?.[0] ?? s.platform?.platforms?.[0] ?? null,
          config: configTextOf(sp?.romram) || null,
          rowId: pt?.rowId ?? null,
          bucketId: bkId,
        },
        getCurrentCountry(),
        granularity,
      ),
    );
  };

  /** 表头「产品 / 配置 / 类型 · 币种 / 时间列」，吸顶贴合滚动容器顶缘 */
  const headerRow = (gid: string, part: string): JSX.Element => {
    const typeHeader = `类型 · ${curCode}`;
    const stickyTopZ = part === 'detail' ? 5 : 4;
    const stickyCornerZ = part === 'detail' ? 6 : 5;
    const leftHeaders = (freezeOnlyProd ? [['产品', 0], [typeHeader, 2]] : [['产品', 0], ['配置', 1], [typeHeader, 2]]) as Array<[string, 0 | 1 | 2]>;
    const spansMultiYear = granularity === 'week' && cols.length >= 2 && cols[0].bk.id.slice(0, 4) !== cols[cols.length - 1].bk.id.slice(0, 4);
    return (
      <div key={`${gid}-h-${part}-row`} role="row" style={{ display: 'contents' }}>
        {leftHeaders.map(([t, c]) => (
          <div
            key={`${gid}-h-${part}-${t}`}
            role="columnheader"
            style={{
              ...cell(c),
              ...frozen(c, color.canvas),
              position: 'sticky',
              top: 0,
              zIndex: stickyCornerZ,
              borderBottom: `1px solid ${color.hairlineStrong}`,
              justifyContent: c >= 2 ? 'flex-end' : 'flex-start',
              fontSize: 11,
              color: color.mute,
              whiteSpace: 'nowrap',
            }}
          >
            {t}
          </div>
        ))}
        {cols.map(({ bk, i }, ri) => {
          const d = uiDates[i];
          const tipD = dates[i];
          const isLatest = ri === cols.length - 1;
          const isHighlighted = highlightSet?.has(bk.id) ?? false;
          // 周列头：只写 Wxx，跨年列 / W01 / 跨年首列带年份
          const prevId = ri > 0 ? cols[ri - 1].bk.id : null;
          const crossYear = granularity === 'week' && prevId != null && bk.id.slice(0, 4) !== prevId.slice(0, 4);
          const isWeek1 = granularity === 'week' && Number(bk.id.slice(4)) === 1;
          const showYear = granularity === 'week' && (crossYear || isWeek1 || (ri === 0 && spansMultiYear));
          const wk = granularity === 'week' ? weekIdText(bk.id, showYear) : null;
          return (
            <div
              key={`${gid}-h-${part}-${bk.id}`}
              role="columnheader"
              className="tnum"
              data-bucket-col={bk.id}
              data-latest-col={isLatest ? 'true' : undefined}
              data-highlighted-col={isHighlighted ? 'true' : undefined}
              title={wk ? tipD : undefined}
              style={{
                ...cell(timeColStart - 1 + ri, {
                  borderLeft: isLatest ? LATEST_HEADER_BORDER_L : isHighlighted ? `1px solid rgba(0, 112, 243, 0.25)` : `1px solid ${color.hairline}`,
                }),
                gridColumn: String(timeColStart + ri),
                position: 'sticky',
                top: 0,
                zIndex: stickyTopZ,
                background: isHighlighted ? selectSoft : isLatest ? LATEST_HEADER_BG : color.canvas,
                borderBottom: isHighlighted || isLatest ? `2px solid ${selectAccent}` : `1px solid ${color.hairlineStrong}`,
                justifyContent: 'center',
                fontSize: 12,
                color: color.body,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
              }}
            >
              {wk ? (
                <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', maxWidth: '100%', overflow: 'hidden', lineHeight: '15px', fontSize: 12, fontWeight: isLatest ? 600 : 500, color: isLatest ? color.ink : color.body }}>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}>{wk}</span>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%', fontSize: 11, color: isLatest || isHighlighted ? selectSoftInk : color.mute }}>{d}</span>
                </span>
              ) : (
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%', fontWeight: isLatest ? 600 : undefined, color: isLatest ? color.ink : undefined }}>{d}</span>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  /** 详情表体（2026-12-10 Eason）：移除产品价差与价差基准，支持分页签与合并视图共用一套纯明细表体 */
  const detailEntriesBody = (scopeId: string, entries: readonly DetailEntry[]): JSX.Element => (
    <>
      {headerRow(scopeId, 'detail')}
      {entries.map((entry) => {
        const { s, g, specByKey } = entry;
        const entryHighlightSet = isMerged && entry.hasScopedHighlight ? (entry.rowHighlightSet ?? null) : highlightSet;
        const groupDual = Boolean(props.dualCurrency || g.dualCurrency);
        const p = `t-${scopeId}-${s.key}`;
        const priceBg = color.canvasSoft;
        const colPts = cols.map(({ bk, i }) => ptAtBucket(s, g, bk.id, i));
        const hasOffer = colPts.some((pt) => Boolean(offerText(pt)));
        const carriedMap = carryOn ? carriedPriceMapOf(s.points) : null;
        type DetailRowKey = 'rrp' | 'price' | 'disc' | 'chan' | 'offer';
        const visibleKeys: readonly DetailRowKey[] =
          density === 'compact'
            ? rrpOnly
              ? ['rrp']
              : showRrp
                ? ['price', 'disc']
                : ['price']
            : rrpOnly
              ? (hasOffer ? ['rrp', 'chan', 'offer'] : ['rrp', 'chan'])
              : showRrp
                ? (hasOffer ? ['rrp', 'price', 'disc', 'chan', 'offer'] : ['rrp', 'price', 'disc', 'chan'])
                : (hasOffer ? ['price', 'chan', 'offer'] : ['price', 'chan']);
        const span = visibleKeys.length;
        const lastKey = visibleKeys[visibleKeys.length - 1];
        const borderOf = (key: string) => (key === lastKey ? BLOCK_BORDER : INNER_BORDER);
        const latestOrBg = (isLatest: boolean, rowBg?: string, isHighlighted?: boolean) =>
          isHighlighted ? selectSoft : rowBg ?? (isLatest ? LATEST_CELL_BG : color.canvas);

        const rrpRow = (
          <div key={`${p}-row-rrp`} role="row" className="lpl-tt-row" style={{ display: 'contents' }}>
            {visibleKeys[0] === 'rrp' && identityCells(s, specByKey, span, p, true)}
            {typeCell('RRP', `${p}-rrp`, { emphasis: rrpOnly, bg: rrpOnly ? priceBg : undefined, borderBottom: borderOf('rrp') })}
            {cols.map(({ bk }, ri) => {
              const pt = colPts[ri];
              const isLatest = ri === cols.length - 1;
              const isHighlighted = entryHighlightSet?.has(bk.id) ?? false;
              const rrpFixable = fixCellActive && rrpOnly && pt?.rrp != null;
              return (
                <div
                  key={`${p}-rrp-${bk.id}`}
                  role="cell"
                  data-fixable-cell={rrpFixable ? 'true' : undefined}
                  onClick={rrpFixable ? () => jumpFixCell(s, specByKey, bk.id, pt) : undefined}
                  title={rrpFixable ? '点击去数据管理处理这条价格' : undefined}
                  style={{
                    ...cell(timeColStart - 1 + ri, { borderBottom: borderOf('rrp') }, isLatest, isHighlighted),
                    gridColumn: String(timeColStart + ri),
                    justifyContent: 'flex-end',
                    background: latestOrBg(isLatest, rrpOnly ? priceBg : undefined, isHighlighted),
                    cursor: rrpFixable ? 'pointer' : undefined,
                  }}
                >
                  {pt?.rrp != null ? (
                    <span className="tnum" title="RRP（官方建议零售价）" style={{ fontSize: 12, fontWeight: rrpOnly ? 600 : 400, color: rrpFixable ? color.link : rrpOnly ? color.ink : color.body, whiteSpace: 'nowrap' }}>
                      {groupDual ? formatPrice(pt.rrp, currency) : moneyPlain(pt.rrp, currency)}
                    </span>
                  ) : (
                    emptyCell
                  )}
                </div>
              );
            })}
          </div>
        );
        const priceRow = (
          <div key={`${p}-row-price`} role="row" className="lpl-tt-row" style={{ display: 'contents' }}>
            {visibleKeys[0] === 'price' && identityCells(s, specByKey, span, p, true)}
            {typeCell('折后价', `${p}-price`, { emphasis: true, bg: priceBg, borderBottom: borderOf('price') })}
            {cols.map(({ bk }, ri) => {
              const pt = colPts[ri];
              const isLatest = ri === cols.length - 1;
              const isHighlighted = entryHighlightSet?.has(bk.id) ?? false;
              const priceStr =
                pt?.price != null
                  ? (groupDual ? formatPrice(pt.price, currency) : moneyPlain(pt.price, currency))
                  : '';
              const altPriceVal =
                groupDual && pt?.price != null
                  ? (currency === 'usd' ? (pt.priceLocal ?? null) : (pt.priceUsd ?? null))
                  : null;
              const carriedPrice = carriedMap?.get(bk.id) ?? null;
              const cellBackfill = backfillAt(
                g,
                s.key,
                bk.id,
                entryHighlightSet ? entryHighlightSet.has(bk.id) : isLatest,
              );
              const priceFixable = fixCellActive && pt?.price != null;
              return (
                <div
                  key={`${p}-price-${bk.id}`}
                  role="cell"
                  data-fixable-cell={priceFixable ? 'true' : undefined}
                  onClick={priceFixable ? () => jumpFixCell(s, specByKey, bk.id, pt) : undefined}
                  title={priceFixable ? '点击去数据管理处理这条价格' : undefined}
                  style={{
                    ...cell(
                      timeColStart - 1 + ri,
                      {
                        borderBottom: borderOf('price'),
                        ...(groupDual ? { flexDirection: 'column', alignItems: 'flex-end', justifyContent: 'center', gap: 1 } : {}),
                      },
                      isLatest,
                      isHighlighted,
                    ),
                    gridColumn: String(timeColStart + ri),
                    justifyContent: groupDual ? 'center' : 'flex-end',
                    background: isHighlighted ? selectSoft : priceBg,
                    cursor: priceFixable ? 'pointer' : undefined,
                  }}
                >
                  {pt?.price != null ? (
                    <>
                      <span
                        className="tnum"
                        style={{
                          fontSize: 12,
                          fontWeight: 600,
                          color: priceFixable ? color.link : color.ink,
                          textDecoration: priceFixable ? 'underline' : undefined,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {priceStr}
                      </span>
                      {altPriceVal != null && (
                        <span className="tnum" style={{ fontSize: 10.5, fontWeight: 500, color: color.mute, whiteSpace: 'nowrap' }}>
                          {formatPrice(altPriceVal, altCurrency)}
                        </span>
                      )}
                    </>
                  ) : carriedPrice != null ? (
                    <span
                      className="tnum"
                      data-carried-cell="true"
                      title="该周缺采，沿用上一周价格展示（不参与涨跌与极值计算）"
                      style={{ fontSize: 12, fontWeight: 400, color: color.mute, whiteSpace: 'nowrap' }}
                    >
                      {moneyPlain(carriedPrice, currency)}{' '}
                      <span style={{ fontSize: 10 }}>(沿用)</span>
                    </span>
                  ) : cellBackfill != null ? (
                    <>
                      <span
                        className="tnum"
                        data-backfill-cell="true"
                        title={`当前时点无采集价，回填最近有价期 ${rangeBucketLabel(granularity, cellBackfill.weekId, true)} 的价格`}
                        style={{ fontSize: 12, fontWeight: 500, color: color.mute, whiteSpace: 'nowrap' }}
                      >
                        {formatPrice(cellBackfill.price, currency)}（{rangeBucketLabel(granularity, cellBackfill.weekId, false)}）
                      </span>
                      {groupDual && cellBackfill.altPrice != null && (
                        <span className="tnum" style={{ fontSize: 10.5, fontWeight: 400, color: color.mute, whiteSpace: 'nowrap' }}>
                          {formatPrice(cellBackfill.altPrice, altCurrency)}
                        </span>
                      )}
                    </>
                  ) : (
                    emptyCell
                  )}
                </div>
              );
            })}
          </div>
        );
        const discRow = (
          <div key={`${p}-row-disc`} role="row" className="lpl-tt-row" style={{ display: 'contents' }}>
            {typeCell('折扣率', `${p}-disc`, { borderBottom: borderOf('disc') })}
            {cols.map(({ bk }, ri) => {
              const disc = discountOf(colPts[ri]);
              const isLatest = ri === cols.length - 1;
              const isHighlighted = entryHighlightSet?.has(bk.id) ?? false;
              return (
                <div key={`${p}-disc-${bk.id}`} role="cell" style={{ ...cell(timeColStart - 1 + ri, { borderBottom: borderOf('disc') }, isLatest, isHighlighted), gridColumn: String(timeColStart + ri), justifyContent: 'flex-end', background: latestOrBg(isLatest, undefined, isHighlighted) }}>
                  {disc != null ? (
                    // 「需要留意」= 深折扣 ≥ 15% 或高于 RRP——与徽章 / 悬停卡同一口径
                    <span className="tnum" style={{ fontSize: 12, color: discountBadgeOf(disc).warn ? color.attentionInk : color.body, whiteSpace: 'nowrap' }}>
                      {fmtPct(disc)}
                    </span>
                  ) : (
                    emptyCell
                  )}
                </div>
              );
            })}
          </div>
        );
        const chanRow = (
          <div key={`${p}-row-chan`} role="row" className="lpl-tt-row" style={{ display: 'contents' }}>
            {typeCell('平台', `${p}-chan`, { borderBottom: borderOf('chan') })}
            {cols.map(({ bk }, ri) => {
              const pt = colPts[ri];
              const plat = pt?.platform ?? pt?.channelName ?? null;
              const chanLink = safeHttpUrl(pt?.url);
              const isLatest = ri === cols.length - 1;
              const isHighlighted = entryHighlightSet?.has(bk.id) ?? false;
              return (
                <div key={`${p}-chan-${bk.id}`} role="cell" style={{ ...cell(timeColStart - 1 + ri, { borderBottom: borderOf('chan') }, isLatest, isHighlighted), gridColumn: String(timeColStart + ri), background: latestOrBg(isLatest, undefined, isHighlighted), minWidth: 0, overflow: 'hidden' }}>
                  {plat ? (
                    chanLink ? (
                      <a
                        href={chanLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`取数平台：${plat} · 点击打开商品链接`}
                        style={{ fontSize: 11, color: color.link, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', display: 'block', maxWidth: '100%', textDecoration: 'none' }}
                      >
                        {plat}
                      </a>
                    ) : (
                      <span
                        title={`取数平台：${plat}`}
                        style={{ fontSize: 11, color: color.body, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', display: 'block', maxWidth: '100%' }}
                      >
                        {plat}
                      </span>
                    )
                  ) : (
                    emptyCell
                  )}
                </div>
              );
            })}
          </div>
        );
        const offerRow = (
          <div key={`${p}-row-offer`} role="row" className="lpl-tt-row" style={{ display: 'contents' }}>
            {typeCell('offer', `${p}-offer`, { borderBottom: borderOf('offer') })}
            {cols.map(({ bk }, ri) => {
              const items = offerLineItems(colPts[ri]?.offer);
              const isLatest = ri === cols.length - 1;
              const isHighlighted = entryHighlightSet?.has(bk.id) ?? false;
              return (
                <div
                  key={`${p}-offer-${bk.id}`}
                  role="cell"
                  data-testid="detail-offer-cell"
                  style={{
                    ...cell(timeColStart - 1 + ri, { borderBottom: borderOf('offer'), padding: '6px 8px', minHeight: 44 }, isLatest, isHighlighted),
                    gridColumn: String(timeColStart + ri),
                    alignItems: 'flex-start',
                    background: latestOrBg(isLatest, undefined, isHighlighted),
                  }}
                >
                  {items.length > 0 ? (
                    <Tooltip
                      styles={{ root: { maxWidth: 380 } }}
                      title={
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {items.map((it) => (
                            <div key={it.kind} style={{ wordBreak: 'break-word' }}>
                              <span style={{ opacity: 0.78 }}>{it.label}：</span>
                              <span>{it.detail || it.text}</span>
                              {it.note ? <span style={{ opacity: 0.72 }}>（{it.note}）</span> : null}
                            </div>
                          ))}
                        </div>
                      }
                    >
                      <div
                        data-testid="detail-offer-text"
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 3,
                          width: '100%',
                          minWidth: 0,
                        }}
                      >
                        {items.map((it) => (
                          <div
                            key={it.kind}
                            data-testid="detail-offer-line"
                            style={{
                              fontSize: 10.5,
                              lineHeight: '15px',
                              color: color.body,
                              wordBreak: 'break-word',
                              overflowWrap: 'anywhere',
                              whiteSpace: 'normal',
                            }}
                          >
                            <strong style={{ color: color.ink, fontWeight: 600 }}>{it.label}：</strong>
                            <span>{it.detail || it.text}</span>
                          </div>
                        ))}
                      </div>
                    </Tooltip>
                  ) : (
                    emptyCell
                  )}
                </div>
              );
            })}
          </div>
        );
        const rowByKey = {
          rrp: rrpRow,
          price: priceRow,
          disc: discRow,
          chan: chanRow,
          offer: offerRow,
        } as const;
        return (
          <div key={p} className="lpl-tt-prod-block" style={{ display: 'contents' }}>
            {visibleKeys.map((k) => rowByKey[k])}
          </div>
        );
      })}
    </>
  );

  const groupBody = (b: Block): JSX.Element => {
    const detailSeries = b.base ? [b.base, ...b.g.series.filter((s) => s.key !== b.base!.key)] : b.g.series;
    return detailEntriesBody(
      b.g.id,
      detailSeries.map((s) => ({ s, g: b.g, specByKey: b.specByKey })),
    );
  };

  const onTabKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>, idx: number): void => {
    const count = viewBlocks.length;
    if (count <= 1) return;
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % count;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + count) % count;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = count - 1;
    if (nextIdx == null) return;
    e.preventDefault();
    const nextBlock = viewBlocks[nextIdx];
    if (nextBlock) {
      setActiveGid(nextBlock.g.id);
      tabRefs.current[nextIdx]?.focus();
    }
  };

  return (
    <div>
      {/* 标题行：卡标题 + 排序/密度/跳最新/导出 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0, fontSize: fontSize.displaySm, fontWeight: 600, color: color.ink }}>{title}</h2>
        {isIndependentWin && (
          <span
            data-testid="detail-independent-win"
            className="tnum"
            style={{
              fontSize: 11,
              color: selectSoftInk,
              background: selectSoft,
              border: `1px solid ${selectAccent}`,
              borderRadius: radius.pill,
              padding: '1px 8px',
              whiteSpace: 'nowrap',
            }}
          >
            独立时间窗：{granularity === 'week' ? `${rangeBucketLabel('week', activeBuckets[0].id)} ~ ${rangeBucketLabel('week', activeBuckets[activeBuckets.length - 1].id)}` : `${uiDates[0]} ~ ${uiDates[uiDates.length - 1]}`}
          </span>
        )}
        <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {multi && (
            <ConfigProvider theme={filterBarTheme}>
              <Segmented
                size="small"
                aria-label="明细展示方式"
                data-testid="detail-layout-toggle"
                value={detailLayout}
                onChange={(v) => setDetailLayout(v as 'tabs' | 'merged')}
                options={[
                  { label: '分页签', value: 'tabs' },
                  { label: '合并视图', value: 'merged' },
                ]}
              />
            </ConfigProvider>
          )}
          <ConfigProvider theme={filterBarTheme}>
            <Segmented
              size="small"
              aria-label="明细密度"
              data-testid="detail-density-toggle"
              value={density}
              onChange={(v) => setDensity(v as 'full' | 'compact')}
              options={[
                { label: '精简', value: 'compact' },
                { label: '完整', value: 'full' },
              ]}
            />
          </ConfigProvider>
          {hScroll.canJumpLatest && (
            <Button
              size="small"
              data-testid="detail-jump-latest"
              onClick={() => {
                const el = scrollRef.current;
                if (!el) return;
                userScrolledHorizRef.current = false;
                if (typeof el.scrollTo === 'function') el.scrollTo({ left: el.scrollWidth, behavior: scrollBehaviorOf() });
                else el.scrollLeft = el.scrollWidth;
              }}
            >
              {granularity === 'week' ? '最新周 →' : granularity === 'month' ? '最新月 →' : '最新季 →'}
            </Button>
          )}
          <Tooltip title="导出 Excel（明细 sheet），含全部产品与当前时间范围">
            <Button size="small" icon={<DownloadOutlined />} onClick={onExport} data-testid="export-detail-xlsx">
              {exported ? '已导出' : '导出 Excel'}
            </Button>
          </Tooltip>
          {canFix && (() => {
            const href = adminHref();
            return (
              <Tooltip title="数据有疑点？到数据管理的价格明细里确认、修复">
                <a
                  href={href}
                  onClick={(e) => {
                    if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                      e.preventDefault();
                      navigateToFixHref(href);
                    }
                  }}
                  data-testid="detail-go-fix"
                  style={{ fontSize: 12, color: color.mute, whiteSpace: 'nowrap' }}
                >
                  去处理
                </a>
              </Tooltip>
            );
          })()}
        </span>
      </div>

      {/* 组别页签：分页签模式下展示，合并视图直接平铺所有产品 */}
      {!isMerged && viewBlocks.length >= 2 && active != null && (
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, marginBottom: 12, borderBottom: `1px solid ${color.hairline}` }}>
          <div
            role="tablist"
            aria-label={props.title ?? '产品组'}
            className="lpl-tablist-strip"
            style={{
              flex: '1 1 0',
              minWidth: 0,
              display: 'flex',
              alignItems: 'flex-end',
              gap: 18,
              marginBottom: -1,
              overflowX: 'auto',
              overflowY: 'hidden',
              scrollbarWidth: 'none',
            }}
          >
            {viewBlocks.map((b, idx) => {
              const on = b.g.id === active.g.id;
              return (
                <button
                  key={b.g.id}
                  ref={(el) => { tabRefs.current[idx] = el; }}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  tabIndex={on ? 0 : -1}
                  onKeyDown={(e) => onTabKeyDown(e, idx)}
                  onClick={() => setActiveGid(b.g.id)}
                  className="lpl-chart-tab"
                  style={{
                    boxSizing: 'border-box',
                    height: 32,
                    marginBottom: 0,
                    padding: '0 2px',
                    border: 'none',
                    borderBottom: `2px solid ${on ? color.ink : 'transparent'}`,
                    background: 'transparent',
                    font: 'inherit',
                    fontSize: 13,
                    fontWeight: on ? 600 : 400,
                    color: on ? color.ink : color.body,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                    transition: 'color 160ms ease, border-color 160ms ease, background-color 160ms ease',
                  }}
                >
                  {groupTitle(b)}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 双向滚动容器：默认滚至最右（最新周），放宽最大高度 */}
      <div
        ref={scrollRef}
        data-testid="trend-table-scroll"
        onScroll={onContainerScroll}
        style={{
          overflowX: 'auto',
          overflowY: 'auto',
          maxHeight: 'min(82vh, 960px)',
          border: `1px solid ${color.hairline}`,
          borderRadius: radius.control,
          paddingBottom: 2,
        }}
      >
        {(isMerged ? mergedEntries.length > 0 : active != null) && (
          <div role="table" aria-label={title} style={{ display: 'grid', gridTemplateColumns: gridCols, gridAutoFlow: 'row dense', minWidth: Math.round(frozenW + n * effTimeW), alignItems: 'stretch' }}>
            {isMerged ? detailEntriesBody('merged', mergedEntries) : groupBody(active!)}
          </div>
        )}
        {viewBlocks.length === 0 && (
          <div data-testid="detail-all-hidden" style={{ padding: '14px 10px', fontSize: 12, color: color.mute }}>
            已选产品折线均已隐藏
          </div>
        )}
      </div>
    </div>
  );
}
