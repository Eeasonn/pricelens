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
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Button, ConfigProvider, Segmented, Select, Tooltip } from 'antd';
import { DownloadOutlined, ExportOutlined, QuestionCircleOutlined, ToolOutlined } from '@ant-design/icons';
import { filterBarTheme } from '../../components/FilterBar';
import { canAccessAdmin, isStaticReadOnly } from '../../access/role';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import { getCurrentCountry } from '../../state/currentScope';
import BrandDot, { fullModelName } from '../../components/BrandMark';
import { configTextOf } from '../../components/ProductCascader/tree';
import { dimProduct } from '../../data';
import { productDisplayName } from '../../dataModel/displayName';
import type { CurrencyMode, Granularity, Series, SeriesPoint } from '../../dataModel/types';
import { color, fontSize, motion, radius, selectAccent, selectSoft, selectSoftInk } from '../../theme/tokens';
import { EMPTY_MAIN_LABEL } from '../../state/mainSelection';
import { useNarrowViewport } from '../../state/useNarrowViewport';
import { curCodeOf, diffPct, discountBadgeOf, moneyPlain, rangeBucketLabel } from './helpers';
import { safeHttpUrl } from '../../dataModel/safeUrl';
import { dedupeSpecText } from './chartModel';
import { downloadXlsx, type XlsxCell } from '../../dataModel/xlsx';
import { trackAnalyticsEvent } from '../../data/adminApi';
import {
  baseKeyOf,
  bucketDateText,
  discountOf,
  fmtPct,
  groupOrdinal,
  latestIdxOf,
  offerText,
  seriesKeyMatches,
  type DetailBucket,
  type TableGroup,
} from './tableModel';

export type { DetailBucket, TableGroup } from './tableModel';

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
const W_CONF = 84;
/** 币种收进「类型 · USD」表头后类型列只需容纳「折扣率 / 折后价」 */
const W_TYPE = 76;
const W_TIME = 100;
/** 主分析产品行底色（浅蓝）；折后价主行与对比行按主/副底色微阶分化 */
const MAIN_TINT = '#f3f8ff';
const INNER_BORDER = '1px solid rgba(0, 0, 0, 0.05)';
const BLOCK_BORDER = '1px solid #d9d9d9';
const LATEST_HEADER_BG = '#f5f9ff';
const LATEST_CELL_BG = '#fafcff';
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

/** 一个分块的派生数据：基准（主分析产品）、价差行、名称拆解 */
interface Block {
  g: TableGroup;
  ordinal: number; // 组序号 = 选择浮窗卡序（筛掉其他组不改编号）
  base: Series | null; // 价差基准 = 本组主分析产品；无主品/主品无数据为 null
  diffRows: Series[]; // 对比产品（主品行不列）
  specByKey: Map<string, Spec>;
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
}) {
  const { groups, buckets, currency, granularity } = props;
  const title = props.title ?? '价差与明细';
  const detailCaption = props.detailCaption ?? '核心信息明细';
  const baseCaption = props.baseCaption ?? '主分析产品';
  // 组名：分列视图组带 label（组名）；对标视图卡 = 主品 品牌+型号+配置
  const groupTitle = (b: Block): string => b.g.label ?? blockTitle(b);
  // 组别页签选中态（本轮）：值 = 组 id；组集变化后找不到时回落第一组
  const [activeGid, setActiveGid] = useState<string | null>(null);
  const [density, setDensity] = useState<'full' | 'compact'>('full');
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
          diffRows: base ? g.series.filter((s) => s.key !== base.key) : [],
          specByKey: new Map(g.series.map((s) => [s.key, specOfKey(s.key, s.label)])),
        };
      }),
    [groups],
  );
  const multi = groups.length >= 2;
  // 第一百三十一轮：组筛选删除，有数据的组全量展示
  const viewBlocks = useMemo(() => blocks.filter((b) => b.g.series.length > 0), [blocks]);
  // 页签当前组：activeGid 失配（换品/删组）时回落第一组
  const active = viewBlocks.find((b) => b.g.id === activeGid) ?? viewBlocks[0] ?? null;
  // 时间列头（2026-12-04 审计 B-15）：周粒度写「2026W45 · 11-04」（与悬停卡头同一写法）——此前只有
  // 「11-04」，跨年数据、或两份导出之间分不清是哪一年第几周；月粒度已是 YYYY-MM
  const dates = useMemo(
    () => buckets.map((b) => (granularity === 'week' ? `${rangeBucketLabel('week', b.id)} · ${bucketDateText('week', b.xLabel)}` : bucketDateText(granularity, b.xLabel))),
    [buckets, granularity],
  );
  // 界面周列表头第 2 行只写日期（MM-DD），避免把 2026W41 · 10-07 整个导出串塞进 100px 窄列里互相碰撞
  const uiDates = useMemo(() => buckets.map((b) => bucketDateText(granularity, b.xLabel)), [buckets, granularity]);
  /** 文件名里的时间戳：周 = 2026W45，月 / 季同列头 */
  const fileStamps = useMemo(
    () => buckets.map((b) => (granularity === 'week' ? rangeBucketLabel('week', b.id) : bucketDateText(granularity, b.xLabel))),
    [buckets, granularity],
  );
  // 时间列正序（第一百九十三轮，Eason）：早→晚从左到右，与图上时间轴同向；
  // ci.i = 升序内容下标（points 对位）
  const cols = useMemo(() => buckets.map((b, i) => ({ bk: b, i })), [buckets]);

  const scrollRef = useRef<HTMLDivElement | null>(null);

  const markExported = (): void => {
    setExported(true);
    if (exportedTimer.current != null) window.clearTimeout(exportedTimer.current);
    exportedTimer.current = window.setTimeout(() => setExported(false), 1600);
  };

  const curCode = curCodeOf(currency);
  const pctCell = (v: number | null | undefined): XlsxCell => (v == null || !Number.isFinite(v) ? '—' : { v, f: 'pct' });
  const numCell = (v: number | null | undefined): XlsxCell => (v == null || !Number.isFinite(v) ? '—' : { v, f: 'num' });
  const groupCell = (b: Block): XlsxCell[] => (multi ? [b.g.label ?? groupOrdinal(b.ordinal)] : []);

  /** 价差表：每个对比产品一行 × 时间列；值 = 相对基准的价差（小数，Excel 里按 0.0% 显示） */
  const diffTable = (): XlsxCell[][] => {
    const rows: XlsxCell[][] = [[...(multi ? ['组'] : []), baseCaption, '产品', '配置', ...dates]];
    for (const b of viewBlocks) {
      if (!b.base) continue;
      const base = b.base;
      for (const s of b.diffRows) {
        const cells = cols.map(({ i }) => {
          const pa = s.points[i]?.price ?? null;
          const pb = base.points[i]?.price ?? null;
          // 与图上价差文案同一口径：一位小数（0.05% 以内按 0）
          return pa != null && pb != null && pb > 0 ? pctCell(Math.round(((pa - pb) / pb) * 1000) / 1000) : '—';
        });
        rows.push([...groupCell(b), blockTitle(b), productNameOf(s, b.specByKey.get(s.key)), configCellText(b.specByKey.get(s.key)?.romram, s.skuIds), ...cells]);
      }
    }
    return rows;
  };

  /** 明细表：每个产品 5 行（RRP / 折后价 / 折扣率 / 平台-店铺 / offer）× 时间列 */
  const detailTable = (): XlsxCell[][] => {
    const rows: XlsxCell[][] = [[...(multi ? ['组'] : []), '产品', '配置', '类型', ...dates]];
    const rowDefs: Array<[string, (pt: SeriesPoint) => XlsxCell]> = [
      [`RRP（${curCode}）`, (pt) => numCell(pt.rrp)],
      [`折后价（${curCode}）`, (pt) => numCell(pt.price)],
      ['折扣率', (pt) => pctCell(discountOf(pt))],
      ['平台', (pt) => pt.platform ?? pt.channelName ?? '—'],
      ['offer', (pt) => offerText(pt) || '—'],
    ];
    for (const b of viewBlocks) {
      for (const s of b.g.series) {
        for (const [ty, get] of rowDefs) {
          const cells = cols.map(({ i }) => {
            const pt = s.points[i];
            return pt ? get(pt) : '—';
          });
          rows.push([...groupCell(b), productNameOf(s, b.specByKey.get(s.key)), configCellText(b.specByKey.get(s.key)?.romram, s.skuIds), ty, ...cells]);
        }
      }
    }
    return rows;
  };
  const onExport = (): void => {
    const gran = granularity === 'week' ? '周' : granularity === 'month' ? '月' : '季';
    // 2026-12-04 审计 B-25：文件名随卡片标题（分列视图导出的是「分列价格明细」）；
    // 所有页签都选了「无基准（只看价格）」时不输出只有表头的空「价差」sheet
    const name = `${title}-${getCurrentCountry()}-${gran}-${fileStamps[0]}_${fileStamps[fileStamps.length - 1]}.xlsx`;
    const diffRows = diffTable();
    const hasDiff = diffRows.length > 1;
    downloadXlsx(
      [
        ...(hasDiff ? [{ name: '价差', rows: diffRows, widths: [...(multi ? [14] : []), 34, 34, 14, ...dates.map(() => 12)] }] : []),
        { name: '明细', rows: detailTable(), widths: [...(multi ? [14] : []), 34, 14, 18, ...dates.map(() => 16)] },
      ],
      name,
    );
    markExported();
    trackAnalyticsEvent({ type: 'export', page: 'dashboard', country: getCurrentCountry(), detail: name });
  };

  if (groups.length === 0 || buckets.length === 0) return null;

  const n = buckets.length;
  // 产品列宽随视口收窄（第一百八十九轮）；两区块在同一张 grid 上，列宽单一来源
  // 天然逐列对齐。宽屏 prodW = W_PROD，行为逐像素不变
  const prodW = narrowViewport ? W_PROD_NARROW : tabletOrNarrow ? W_PROD_TABLET : W_PROD;
  // 时间列 minmax(100px, 1fr)：容器宽于自然宽时均分拉伸填满（2026-11-11 Eason），
  // 窄于 minWidth 时照常横向滚动（minWidth = 冻结三列 + n×100 为地板）
  const gridCols = `${prodW}px ${W_CONF}px ${W_TYPE}px repeat(${n}, minmax(${W_TIME}px, 1fr))`;
  const frozenW = prodW + W_CONF + W_TYPE;

  /** 单元格通用样式；c = 网格列号（0 起）：首列外每列左缘 1px hairline，支持最新列竖向微强调 */
  const cell = (c: number, extra?: CSSProperties, isLatest?: boolean): CSSProperties => ({
    display: 'flex',
    alignItems: 'center',
    padding: '5px 8px',
    borderBottom: `1px solid ${color.hairline}`,
    borderLeft: isLatest ? LATEST_CELL_BORDER_L : c >= 1 ? `1px solid ${color.hairline}` : undefined,
    ...extra,
  });
  /** 左缘冻结列定位（sticky left 随列累计）。
   *  gridColumn 显式指定——否则自动排布会把下一行的单元格补进整行区块的空位。
   *  窄视口（<=900px）只冻结产品首列，配置/类型取消 sticky 随表滚动，时间列始终可见 */
  const frozen = (c: 0 | 1 | 2, bg?: string): CSSProperties => ({
    ...(freezeOnlyProd && c > 0
      ? {}
      : {
          position: 'sticky',
          left: [0, prodW, prodW + W_CONF][c],
          zIndex: 2,
        }),
    gridColumn: String(c + 1),
    background: bg ?? color.canvas,
  });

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
    main: boolean,
    /** 2026-11-01 晚反馈：整名链接只在核心信息明细区；价差区纯展示 */
    withLink?: boolean,
    bottomBorder = BLOCK_BORDER,
  ): JSX.Element[] => {
    const bg = main ? MAIN_TINT : color.canvas;
    const sp = specByKey.get(s.key);
    // 展示名 = 传播名（维护了 = 原文，品牌已在传播名里）；没维护回落「品牌 + 型号」（C5 同口径）
    const name = productNameOf(s, sp);
    // 产品链接（第一百九十三轮立：名称后外链小图标；2026-11-01 晚 Eason 反馈升级：
    // 整个产品名可点（价差区与核心明细两区同为此入口，不再只有小图标），图标
    // 收进链接内作视觉提示；无取数时点不出链接
    // 2026-12-04 审计 B-16：只放行 http(s)——导入表里的非 URL 文字不再变成站内相对路径
    const prodUrl = safeHttpUrl(s.points[latestIdxOf(s, s.points.length)]?.url);
    return [
      <div key={`${keyPrefix}-prod`} role="rowheader" aria-rowspan={span} style={{ ...cell(0, { borderBottom: bottomBorder }), ...frozen(0, bg), gridRow: `span ${span}`, gap: 6, position: 'sticky' }}>
        <BrandDot brand={s.brand} />
        {/* minWidth 0 + overflow hidden：窄屏产品列收窄后名称省略、不外溢破格 */}
        <div style={{ minWidth: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', gap: 4, flex: 1 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
            {withLink && canFix && (
              // 2026-12-02：明细区每个产品名后一枚悬停才出现的小扳手 → 管理台价格明细（已预设该产品）
              <a
                href={adminHref(s)}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`到数据管理处理 ${name} 的价格数据`}
                title="到数据管理确认 / 修复这个产品的价格数据"
                className="tt-fix-link"
                data-testid="detail-fix-product"
                style={{ fontSize: 11, color: main ? color.body : color.mute, flexShrink: 0 }}
              >
                <ToolOutlined aria-hidden />
              </a>
            )}
            {withLink && prodUrl ? (
              // 整名链接（2026-11-01 晚反馈定稿）：只在核心信息明细区；内部名称 span 负责省略号与全局悬停全文
              <a
                href={prodUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={`${name} · 打开商城现页 · 新标签页`}
                aria-label={`打开 ${name} 的商城现页 · 新标签页`}
                className={main ? 'tt-prod-link tt-prod-link-main' : 'tt-prod-link'}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 600, color: color.link, textDecoration: 'underline', textUnderlineOffset: 2, minWidth: 0, maxWidth: '100%' }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
                  {name}
                </span>
                <ExportOutlined aria-hidden style={{ fontSize: 10, flexShrink: 0 }} />
              </a>
            ) : (
              <span
                title={name}
                style={{ fontSize: 12, fontWeight: 600, color: color.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}
              >
                {name}
              </span>
            )}
          </span>
        </div>
      </div>,
      <div
        key={`${keyPrefix}-conf`}
        role="cell"
        aria-rowspan={span}
        className="tnum"
        style={{ ...cell(1, { borderBottom: bottomBorder }), ...frozen(1, bg), gridRow: `span ${span}`, fontSize: 11, color: color.body, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
        title={configCellText(sp?.romram, s.skuIds)}
      >
        {configTextOf(sp?.romram)}
        {versionTextOf(s) && <span style={{ color: color.mute }}> · {versionTextOf(s)}</span>}
      </div>,
    ];
  };

  /** 类型列小字（冻结区第三列）；支持区块末尾加粗底边及核心行加粗高亮 */
  const typeCell = (
    text: string,
    main: boolean,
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
        ...frozen(2, opts?.bg ?? (main ? MAIN_TINT : color.canvas)),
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

  /** 页签的价差基准切换（分列价格明细）：无基准 + 本组在图上的全部产品；值 = 本组 mainKey */
  const baselinePicker = (b: Block): JSX.Element | null => {
    if (!props.baselineEditable || !props.onBaselineChange) return null;
    const current = baseKeyOf(b.g);
    const options = [
      { value: '__none__', label: '无（只看价格）' },
      ...b.g.series.map((s) => {
        const sp = b.specByKey.get(s.key);
        const name = productNameOf(s, sp);
        return { value: s.key, label: [name, configCellText(sp?.romram, s.skuIds)].filter(Boolean).join(' ') };
      }),
    ];
    return (
      <ConfigProvider theme={filterBarTheme}>
        <span data-testid="detail-baseline" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <span style={{ fontSize: 12, color: color.mute }}>价差基准</span>
          <Select
            size="small"
            aria-label={`价差基准 ${groupTitle(b)}`}
            value={current ?? '__none__'}
            options={options}
            popupMatchSelectWidth={false}
            showSearch
            optionFilterProp="label"
            onChange={(v) => props.onBaselineChange!(b.g.id, v === '__none__' ? null : String(v))}
            style={{ minWidth: 250, width: 'auto', maxWidth: 360 }}
          />
        </span>
      </ConfigProvider>
    );
  };

  /** 前台 → 管理台「价格明细」的入口（2026-12-02 Eason：发现数据点异常时能简单跳过去确认修复，不喧宾夺主）：
   *  只对管理员/维护人员显示；参数 cc / industry / brand / model 由管理台合并页预设筛选；
   *  传入 point 时补充 platform / week / row / openCandidates=1，直达该组候选对比面板（REQ-16）。 */
  const adminHref = (s?: Series, pt?: SeriesPoint): string => {
    const sp = s ? specByKeyOf(s) : null;
    const params = new URLSearchParams({ p: 'config', s: 'price', cc: getCurrentCountry() });
    if (s) {
      params.set('industry', industryOf(s));
      params.set('brand', s.brand);
      // 管理台按型号原始名（model_name）预设筛选；传播名只是呈现层
      if (sp?.model_name) params.set('model', sp.model_name);
    }
    if (pt) {
      if (pt.platform) params.set('platform', pt.platform);
      if (pt.candWeek) params.set('week', pt.candWeek);
      if (pt.rowId) params.set('row', pt.rowId);
      params.set('openCandidates', '1');
    }
    return `?${params.toString()}`;
  };
  const specByKeyOf = (s: Series): Spec | undefined => viewBlocks.find((b) => b.g.series.includes(s))?.specByKey.get(s.key);
  /** 产业中文名（价格主表的「产业」列写中文） */
  const industryOf = (s: Series): string => {
    const ind = dimProduct.find((p) => p.model_id === s.key.split('__')[0])?.industry;
    return ind ? INDUSTRY_LABELS[ind] ?? ind : '';
  };
  const canFix = canAccessAdmin();

  /** 整行区块（组头 / 区块标题）：外层整行占位（阻断自动排布补位，底色/分隔线满行），
   *  内层内容盒钉在左缘、横向滚动始终可见。ARIA：外层 = row、内层 = 跨全列的列头 */
  const fullRow = (key: string, outer: CSSProperties, inner: JSX.Element) => (
    <div key={key} role="row" style={{ gridColumn: '1 / -1', ...outer }}>
      <div role="columnheader" aria-colspan={3 + n} style={{ position: 'sticky', left: 0, width: 'max-content', maxWidth: '100%', zIndex: 3 }}>{inner}</div>
    </div>
  );

  /** 区块标题行（产品价差 / 核心信息明细） */
  const captionRow = (title: string, key: string) =>
    fullRow(
      key,
      { background: color.canvas, borderBottom: `1px solid ${color.hairlineStrong}` },
      <div style={{ padding: '6px 10px', fontSize: 13, fontWeight: 600, color: color.ink, whiteSpace: 'nowrap' }}>{title}</div>,
    );

  /** 两个区块共用「产品 / 配置 / 类型 · 币种 / 时间列」，吸顶贴合滚动容器顶缘 */
  const headerRow = (gid: string, part: string): JSX.Element => {
    const typeHeader = `类型 · ${curCode}`;
    const stickyTopZ = part === 'detail' ? 5 : 4;
    const stickyCornerZ = part === 'detail' ? 6 : 5;
    return (
      <div key={`${gid}-h-${part}-row`} role="row" style={{ display: 'contents' }}>
        {(['产品', '配置', typeHeader] as const).map((t, c) => (
          <div
            key={`${gid}-h-${part}-${t}`}
            role="columnheader"
            style={{
              ...cell(c),
              ...frozen(c as 0 | 1 | 2, color.canvas),
              position: 'sticky',
              top: 0,
              zIndex: freezeOnlyProd && c > 0 ? stickyTopZ : stickyCornerZ,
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
          // 周列头（2026-11-17 Eason）：只写 Wxx，跨年列才带年份（与图上时间轨同规则）
          const prevId = ri > 0 ? cols[ri - 1].bk.id : null;
          const crossYear = granularity === 'week' && prevId != null && bk.id.slice(0, 4) !== prevId.slice(0, 4);
          const wk = granularity === 'week' ? weekIdText(bk.id, crossYear) : null;
          return (
            <div
              key={`${gid}-h-${part}-${bk.id}`}
              role="columnheader"
              className="tnum"
              data-bucket-col={bk.id}
              data-latest-col={isLatest ? 'true' : undefined}
              title={wk ? tipD : undefined}
              style={{
                ...cell(3 + ri, {
                  borderLeft: isLatest ? LATEST_HEADER_BORDER_L : `1px solid ${color.hairline}`,
                }),
                gridColumn: String(4 + ri),
                position: 'sticky',
                top: 0,
                zIndex: stickyTopZ,
                background: isLatest ? LATEST_HEADER_BG : color.canvas,
                borderBottom: isLatest ? `2px solid ${selectAccent}` : `1px solid ${color.hairlineStrong}`,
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
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%', fontSize: 11, color: isLatest ? selectSoftInk : color.mute }}>{d}</span>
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

  /** 组表体：产品价差（标题 + 列头 + 主品基准实价行 + 对比行）+ 核心信息明细 */
  const groupBody = (b: Block): JSX.Element => {
    const hasDiff = b.base != null && b.diffRows.length > 0;
    return (
      <>
        {/* —— 产品价差：本组相对主分析产品；基准行展示主品各周实价作对照锚点 —— */}
        {hasDiff && (
          <>
            {captionRow('产品价差', `cap-diff-${b.g.id}`)}
            {headerRow(b.g.id, 'diff')}
            {b.base != null && (
              <div key={`d-${b.g.id}-base`} role="row" className="lpl-tt-row" style={{ display: 'contents' }}>
                {identityCells(b.base, b.specByKey, 1, `d-${b.g.id}-base`, true, false, `1px solid ${color.hairline}`)}
                {typeCell('基准', true, `d-${b.g.id}-base-t`, { borderBottom: `1px solid ${color.hairline}` })}
                {cols.map(({ bk, i }, ri) => {
                  const pb = b.base?.points[i]?.price ?? null;
                  const isLatest = ri === cols.length - 1;
                  return (
                    <div
                      key={`d-${b.g.id}-base-${bk.id}`}
                      role="cell"
                      style={{
                        ...cell(3 + ri, undefined, isLatest),
                        gridColumn: String(4 + ri),
                        justifyContent: 'flex-end',
                        background: MAIN_TINT,
                      }}
                    >
                      {pb != null ? (
                        <span
                          data-testid="diff-base-price"
                          className="tnum"
                          title={`基准折后价（${curCode}）`}
                          style={{ fontSize: 12, fontWeight: 500, color: selectSoftInk, whiteSpace: 'nowrap' }}
                        >
                          {moneyPlain(pb, currency)}
                        </span>
                      ) : (
                        emptyCell
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {b.diffRows.map((s, rowIdx) => {
              const isLastDiff = rowIdx === b.diffRows.length - 1;
              const diffBorder = isLastDiff ? BLOCK_BORDER : `1px solid ${color.hairline}`;
              return (
                <div key={`d-${b.g.id}-${s.key}`} role="row" className="lpl-tt-row" style={{ display: 'contents' }}>
                  {identityCells(s, b.specByKey, 1, `d-${b.g.id}-${s.key}`, false, false, diffBorder)}
                  {typeCell('价差', false, `d-${b.g.id}-${s.key}-t`, { borderBottom: diffBorder })}
                  {cols.map(({ bk, i }, ri) => {
                    const pa = s.points[i]?.price ?? null;
                    const pb = b.base?.points[i]?.price ?? null;
                    const d = pa != null && pb != null ? diffPct(pa, pb) : null;
                    const tone = !d || d.text.startsWith('±') ? color.body : d.tone === 'rich' ? color.link : color.error;
                    const isLatest = ri === cols.length - 1;
                    return (
                      <div
                        key={`d-${b.g.id}-${s.key}-${bk.id}`}
                        role="cell"
                        className="tnum"
                        style={{
                          ...cell(3 + ri, { borderBottom: isLastDiff ? BLOCK_BORDER : `1px solid ${color.hairline}` }, isLatest),
                          gridColumn: String(4 + ri),
                          justifyContent: 'flex-end',
                          background: isLatest ? LATEST_CELL_BG : color.canvas,
                          fontSize: 12,
                          fontWeight: 600,
                          color: tone,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {d == null ? emptyCell : d.text}
                      </div>
                    );
                  })}
                </div>
              );
            })}
            {/* 价差区与明细区之间的间隔 */}
            <div aria-hidden style={{ gridColumn: '1 / -1', height: 14, background: color.canvas }} />
          </>
        )}
        {/* 核心信息明细：按密度与是否有 offer 动态显隐行（导出始终保留全 5 行） */}
        {captionRow(detailCaption, `cap-detail-${b.g.id}`)}
        {headerRow(b.g.id, 'detail')}
        {b.g.series.map((s) => {
          const p = `t-${b.g.id}-${s.key}`;
          const main = b.base != null && s.key === b.base.key;
          const bg = main ? MAIN_TINT : undefined;
          const priceBg = main ? selectSoft : color.canvasSoft;
          const hasOffer = cols.some(({ i }) => Boolean(offerText(s.points[i])));
          type DetailRowKey = 'rrp' | 'price' | 'disc' | 'chan' | 'offer';
          const visibleKeys: readonly DetailRowKey[] =
            density === 'compact'
              ? ['price', 'disc']
              : hasOffer
                ? ['rrp', 'price', 'disc', 'chan', 'offer']
                : ['rrp', 'price', 'disc', 'chan'];
          const span = visibleKeys.length;
          const lastKey = visibleKeys[visibleKeys.length - 1];
          const borderOf = (key: string) => (key === lastKey ? BLOCK_BORDER : INNER_BORDER);
          const latestOrBg = (isLatest: boolean, rowBg?: string) => rowBg ?? (isLatest ? LATEST_CELL_BG : color.canvas);

          const rrpRow = (
            <div key={`${p}-row-rrp`} role="row" className="lpl-tt-row" style={{ display: 'contents' }}>
              {visibleKeys[0] === 'rrp' && identityCells(s, b.specByKey, span, p, main, true)}
              {typeCell('RRP', main, `${p}-rrp`, { borderBottom: borderOf('rrp') })}
              {cols.map(({ bk, i }, ri) => {
                const pt = s.points[i];
                const isLatest = ri === cols.length - 1;
                return (
                  <div key={`${p}-rrp-${bk.id}`} role="cell" style={{ ...cell(3 + ri, { borderBottom: borderOf('rrp') }, isLatest), gridColumn: String(4 + ri), justifyContent: 'flex-end', background: latestOrBg(isLatest, bg) }}>
                    {pt?.rrp != null ? (
                      <span className="tnum" title="RRP（官方建议零售价）" style={{ fontSize: 12, color: color.body, whiteSpace: 'nowrap' }}>
                        {moneyPlain(pt.rrp, currency)}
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
              {visibleKeys[0] === 'price' && identityCells(s, b.specByKey, span, p, main, true)}
              {typeCell('折后价', main, `${p}-price`, { emphasis: true, bg: priceBg, borderBottom: borderOf('price') })}
              {cols.map(({ bk, i }, ri) => {
                const pt = s.points[i];
                const isLatest = ri === cols.length - 1;
                const priceStr = pt?.price != null ? moneyPlain(pt.price, currency) : '';
                return (
                  <div
                    key={`${p}-price-${bk.id}`}
                    role="cell"
                    style={{
                      ...cell(3 + ri, { borderBottom: borderOf('price') }, isLatest),
                      gridColumn: String(4 + ri),
                      justifyContent: 'flex-end',
                      background: priceBg,
                    }}
                  >
                    {pt?.price != null ? (
                      <span className="tnum" style={{ fontSize: 12, fontWeight: 600, color: color.ink, whiteSpace: 'nowrap' }}>
                        {priceStr}
                      </span>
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
              {typeCell('折扣率', main, `${p}-disc`, { borderBottom: borderOf('disc') })}
              {cols.map(({ bk, i }, ri) => {
                const disc = discountOf(s.points[i]);
                const isLatest = ri === cols.length - 1;
                return (
                  <div key={`${p}-disc-${bk.id}`} role="cell" style={{ ...cell(3 + ri, { borderBottom: borderOf('disc') }, isLatest), gridColumn: String(4 + ri), justifyContent: 'flex-end', background: latestOrBg(isLatest, bg) }}>
                    {disc != null ? (
                      // 「需要留意」= 深折扣 ≥ 15% 或高于 RRP——与徽章 / 悬停卡同一口径（2026-12-04 审计 B-25）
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
              {typeCell('平台', main, `${p}-chan`, { borderBottom: borderOf('chan') })}
              {cols.map(({ bk, i }, ri) => {
                const pt = s.points[i];
                const plat = pt?.platform ?? pt?.channelName ?? null;
                const isLatest = ri === cols.length - 1;
                return (
                  <div key={`${p}-chan-${bk.id}`} role="cell" style={{ ...cell(3 + ri, { borderBottom: borderOf('chan') }, isLatest), gridColumn: String(4 + ri), background: latestOrBg(isLatest, bg) }}>
                    {plat ? (
                      <span
                        title={`取数平台：${plat}`}
                        style={{ fontSize: 11, color: color.body, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                      >
                        {plat}
                      </span>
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
              {typeCell('offer', main, `${p}-offer`, { borderBottom: borderOf('offer') })}
              {cols.map(({ bk, i }, ri) => {
                const text = offerText(s.points[i]);
                const isLatest = ri === cols.length - 1;
                return (
                  <div key={`${p}-offer-${bk.id}`} role="cell" style={{ ...cell(3 + ri, { borderBottom: borderOf('offer') }, isLatest), gridColumn: String(4 + ri), alignItems: 'flex-start', background: latestOrBg(isLatest, bg) }}>
                    {text ? (
                      <Tooltip title={text}>
                        <span
                          style={{
                            fontSize: 10,
                            lineHeight: '13px',
                            color: color.body,
                            wordBreak: 'break-word',
                            whiteSpace: 'normal',
                            display: '-webkit-box',
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden',
                          }}
                        >
                          {text}
                        </span>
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
            <div key={p} style={{ display: 'contents' }}>
              {visibleKeys.map((k) => rowByKey[k])}
            </div>
          );
        })}
      </>
    );
  };

  return (
    <div>
      {/* 标题行：卡标题 + 导出 Excel（含全部组；页签只管看哪一组）。2026-12-01 Eason：价格明细要支持直接导出 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
        <h2 style={{ margin: 0, fontSize: fontSize.displaySm, fontWeight: 600, color: color.ink }}>{title}</h2>
        <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 8 }}>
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
          <Tooltip title="导出 Excel（价差、明细两个 sheet），含全部产品组与当前时间范围">
            <Button size="small" icon={<DownloadOutlined />} onClick={onExport} data-testid="export-detail-xlsx">
              {exported ? '已导出' : '导出 Excel'}
            </Button>
          </Tooltip>
          {canFix && (
            <Tooltip title={isStaticReadOnly() ? '静态预览版仅支持只读查看价格明细' : '数据有疑点？到数据管理的价格明细里确认、修复'}>
              <a href={adminHref()} target="_blank" rel="noopener noreferrer" data-testid="detail-go-fix" style={{ fontSize: 12, color: color.mute, whiteSpace: 'nowrap' }}>
                去处理
              </a>
            </Tooltip>
          )}
          {active && viewBlocks.length < 2 && baselinePicker(active)}
        </span>
      </div>

      {/* 组别页签（本轮，Eason）：一次看一组，替代原纵向堆叠；风格 = 图表卡页签
          （文字 + 当前组墨色下划线）。单组不渲染页签 */}
      {viewBlocks.length >= 2 && active != null && (
        <div role="tablist" aria-label={props.title ?? '产品组'} style={{ display: 'flex', alignItems: 'flex-end', gap: 18, marginBottom: 12, borderBottom: `1px solid ${color.hairline}` }}>
          {viewBlocks.map((b) => {
            const on = b.g.id === active.g.id;
            return (
              <button
                key={b.g.id}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => setActiveGid(b.g.id)}
                className="lpl-chart-tab"
                style={{
                  height: 32,
                  marginBottom: -1,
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
                  transition: 'color 160ms ease, border-color 160ms ease, background-color 160ms ease',
                }}
              >
                {groupTitle(b)}
              </button>
            );
          })}
          {active && baselinePicker(active) && <span style={{ marginLeft: 'auto', paddingBottom: 6 }}>{baselinePicker(active)}</span>}
        </div>
      )}

      {/* 双向滚动容器：竖向限高 72vh 以支持表头吸顶；保留边框圆角边界 */}
      <div
        ref={scrollRef}
        data-testid="trend-table-scroll"
        style={{
          overflowX: 'auto',
          overflowY: 'auto',
          maxHeight: '72vh',
          border: `1px solid ${color.hairline}`,
          borderRadius: radius.control,
          paddingBottom: 2,
        }}
      >
        {active != null && (
          <div role="table" aria-label={title} style={{ display: 'grid', gridTemplateColumns: gridCols, gridAutoFlow: 'row dense', minWidth: frozenW + n * W_TIME, alignItems: 'stretch' }}>
            {groupBody(active)}
          </div>
        )}
        {viewBlocks.length === 0 && (
          <div style={{ padding: '14px 10px', fontSize: 12, color: color.mute }}>暂无可展示的数据</div>
        )}
      </div>
    </div>
  );
}
