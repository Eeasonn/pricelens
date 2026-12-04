// ============================================================
// 市场摆位（原市场摆位概要）。双模式（用户定版）：
// 【竞品对比】= 分段带摆位图：我司列 sticky 最左 + 竞品品牌列（拖拽调序），
//   卡片左上角灰色走势图标点击 = 跳看板只看该产品；悬停我司卡片 → 仅其对标竞品
//   保持高亮、其余置灰；我司卡片后三分之一滑入「查看详情」→ 对比浮窗
//   （我司各型号 vs 竞品各型号：型号/RRP/折后价/折扣四列横向对齐），浮窗右侧
//   通栏「查看价格走势」→ 内容右收动画后跳看板并展开时点摘要。
// 【在售产品】= 零间距表格：一行一产品（首列浅蓝底：产品名 + 采集周 + 现价），
//   后续列 = 该产品各配置从小到大（配置名 + 现价 + 折扣 + 划线价），
//   仍按价格档位分段带纵向分组。
// 轴：USD = 档位分段带（带高随档内产品数伸缩，摆位与档位必然对齐）；
//     本币 = 线性刻度轴（仅竞品模式）。
// ============================================================
import { CloseOutlined, HolderOutlined, ExclamationCircleFilled, LineChartOutlined, SwapOutlined } from '@ant-design/icons';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent as ReactDragEvent, ReactNode } from 'react';
import { Segmented, Tooltip } from 'antd';
import type { CurrencyMode, Industry } from '../../dataModel/types';
import { tierBandsOf, type OverviewModel, type OverviewRow } from '../../dataModel/aggregate';
import { bucketLatestWeekLabel, diffPct, tierLabelShort } from '../../chart/PriceTrend/helpers';
import { DiscountBadge } from '../../chart/PriceTrend/PriceSummary';
import BrandDot, { brandLabelOf } from '../../components/BrandMark';
import { ownBrand } from '../../components/ProductCascader/tree';
import { brandOrderFor, brandRankOf } from '../../dataModel/brandOrder';
import { useFilters } from '../../state/FiltersContext';
import { usePage } from '../../state/PageContext';
import type { ProductSelection } from '../../state/filtersTypes';
import { buildCards, representativeSkuOf } from '../../state/mainSelection';
import { getCurrentCountry } from '../../state/currentScope';
import { brandColorOf, color, font, formatPrice, motion, radius, selectSoft, selectSoftInk, space } from '../../theme/tokens';

export interface MarketMapProps {
  /** 全市场型号（我司+竞品矩阵全量）：摆位只看真实现价，不依赖竞品匹配关系（第七十七轮）。 */
  models: OverviewModel[];
  currency: CurrencyMode;
  /** 产业显示名（标题前段：手机 · 市场摆位） */
  industryLabel: string;
  /** 产业（第一百二十五轮：档位带随产业阶梯 tierBandsOf 取值，不再硬编码手机档） */
  industry: Industry;
}

type MapMode = 'table' | 'market';

/** 品牌全名：品牌标签 + 型号名（modelName 已含品牌时不重复拼接） */
function brandFullName(brand: string, modelName: string): string {
  const label = brandLabelOf(brand);
  return modelName.toLowerCase().startsWith(`${label.toLowerCase()} `) ? modelName : `${label} ${modelName}`;
}

/** 型号现价：current = 型号最新有价周里价格最高的那个配置的价（多配置型号取最贵配置）；
 *  min / max / mid = 各配置各自最新价的区间与中点（落档与本币刻度摆位用 mid）；asOf = 最新有价周（YYYYWW）。 */
function modelPrice(model: OverviewModel): {
  min: number | null;
  max: number | null;
  mid: number | null;
  current: number | null;
  asOf: string;
} {
  const rows = model.rows;
  const values = rows.map((row) => row.price).filter((value): value is number => value != null);
  // 现价锚周 = 最新「有价」行的采集周：从未有价的兜底周（= 全数据最后一周）不算——
  // 否则锚到无价周会让现价顶成 '—' 且日期错（第一百二十五轮）
  const weeks = rows.filter((row) => row.price != null).map((row) => row.asOfWeek).sort();
  const asOf = weeks.length > 0 ? weeks[weeks.length - 1] : '';
  const freshest = rows.find((row) => row.asOfWeek === asOf && row.price != null);
  if (values.length === 0) return { min: null, max: null, mid: null, current: null, asOf };
  const min = Math.min(...values);
  const max = Math.max(...values);
  return { min, max, mid: (min + max) / 2, current: freshest?.price ?? null, asOf };
}

function modelOnly(brand: string, modelName: string): string {
  const label = brandLabelOf(brand);
  return modelName.toLowerCase().startsWith(`${label.toLowerCase()} `) ? modelName.slice(label.length + 1) : modelName;
}

/** 用户开启「减少动态效果」时退化为瞬时滚动 */
const scrollBehavior = (): ScrollBehavior => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

/** 金额一律走全站统一格式（tokens.formatPrice：RUB「74 990 ₽」、其余本币「MXN 10,499」、USD「$1,234」）。
 *  2026-12-04 审计修复 E-38：此前本币一律「符号前置 + 逗号千分位」（₽74,990 / MXN10,499），与走势图对不上。 */
const fmtPrice = (value: number, currency: CurrencyMode): string => formatPrice(Math.round(value), currency);

/** 型号从小到大排序键：容量为主（1TB=1024）、RAM 为辅 */
function romramSizeKey(romram: string): number {
  const tb = romram.match(/(\d+)\s*TB/i);
  const gb = romram.match(/(\d+)\s*GB/i);
  const pair = romram.match(/(\d+)\s*\+\s*(\d+)/);
  const storage = tb ? Number(tb[1]) * 1024 : gb ? Number(gb[1]) : 0;
  const ram = pair ? Number(pair[1]) : 0;
  return storage * 100 + ram;
}

function brandKeyOf(brand: string): string {
  return brand.trim().toUpperCase();
}

/** 某口径（国家.产业）下手动拖出来的竞品列序的存储键 */
const manualOrderKeyOf = (scope: string): string => `LPL3.map.brandOrder.${scope}`;

/** 某口径下手动拖出来的竞品列序（没拖过 = 空数组 = 用「对比品牌顺序」表的顺序） */
function readManualOrder(scope: string): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(manualOrderKeyOf(scope)) ?? '[]');
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** 表头品牌名 = 品牌显示名（统一规则，不按品牌开例外） */
function brandHeaderLabel(brand: string): string {
  return brandLabelOf(brand);
}

/** 走势跳转小图标（用户定版：每块左上角灰色折线小图标，点击跳看板只看该产品） */
function TrendDot({ onClick, title, right }: { onClick: () => void; title: string; right?: boolean }) {
  return (
    <button
      type="button"
      aria-label={title}
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      style={{
        appearance: 'none',
        border: 0,
        background: 'transparent',
        padding: 0,
        font: 'inherit',
        position: 'absolute',
        top: 3,
        ...(right ? { right: 4 } : { left: 4 }),
        lineHeight: 0,
        color: color.hairlineStrong,
        zIndex: 2,
        cursor: 'pointer',
      }}
      onMouseEnter={(e) => (e.currentTarget.style.color = color.link)}
      onMouseLeave={(e) => (e.currentTarget.style.color = color.hairlineStrong)}
    >
      <LineChartOutlined style={{ fontSize: 10 }} />
    </button>
  );
}

/** 我司小卡（竞品对比模式）：白底细蓝描边（浮在我司列浅蓝底上，避免整卡重蓝）；
 *  悬停后三分之一滑入「查看详情」（不透明浅蓝，盖住底下内容） */
function OwnChip({
  model,
  price,
  currency,
  dimmed,
  hovered,
  onHover,
  onOpenTrend,
  onOpenDetail,
}: {
  model: OverviewModel;
  price: { min: number | null; max: number | null; current: number | null; asOf: string };
  currency: CurrencyMode;
  dimmed: boolean;
  hovered: boolean;
  onHover: (id: string | null) => void;
  onOpenTrend: () => void;
  onOpenDetail: () => void;
}) {
  const label = modelOnly(model.brand, model.modelName);
  const dateText = price.asOf ? bucketLatestWeekLabel('week', price.asOf) ?? '' : '';
  const priceText = price.current != null ? fmtPrice(price.current, currency) : '—';
  return (
    <span
      data-own-chip={model.modelId}
      title={`${model.modelName} · 现价 ${priceText}${dateText ? `（${dateText} 采集）` : ''} · 悬停查看对标竞品`}
      onMouseEnter={() => onHover(model.modelId)}
      onMouseLeave={() => onHover(null)}
      /* 键盘：焦点进到卡片里的按钮（走势图标 / 查看详情）时与悬停同态，「查看详情」才会滑出来 */
      onFocus={() => onHover(model.modelId)}
      onBlur={() => onHover(null)}
      style={{
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        minWidth: 0,
        maxWidth: '100%',
        width: '100%',
        height: 38,
        boxSizing: 'border-box',
        padding: '3px 9px 3px 18px',
        background: color.canvas,
        border: '1px solid rgba(0, 112, 243, 0.35)',
        borderRadius: radius.control,
        overflow: 'hidden',
        cursor: 'pointer',
        opacity: dimmed ? 0.22 : 1,
        transition: `opacity ${motion.fast}ms ease, border-color ${motion.fast}ms ease, box-shadow ${motion.fast}ms ease`,
        boxShadow: hovered ? '0 2px 8px rgba(0, 112, 243, 0.16)' : 'none',
        textAlign: 'left' as const,
        font: 'inherit',
      }}
    >
      <TrendDot title={`只看 ${model.modelName} 的价格走势`} onClick={onOpenTrend} />
      <span style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
        <BrandDot brand={model.brand} size={6} />
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: brandColorOf(model.brand), fontSize: 12, fontWeight: 650 }}>{label}</span>
      </span>
      {price.current != null && (
        <span style={{ flexShrink: 0, marginLeft: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
          <span className="tnum" style={{ fontSize: 10, lineHeight: '11px', color: color.mute, whiteSpace: 'nowrap' }}>{dateText}</span>
          <span className="tnum" style={{ fontSize: 12, lineHeight: '15px', fontWeight: 700, color: color.ink, whiteSpace: 'nowrap' }}>{priceText}</span>
        </span>
      )}
      {/* 后三分之一滑入「查看详情」（从右到左；不透明浅蓝，避免与底下文字叠影） */}
      <button
        type="button"
        aria-label={`查看 ${model.modelName} 的竞品对比详情`}
        onClick={(e) => {
          e.stopPropagation();
          onOpenDetail();
        }}
        style={{
          appearance: 'none',
          padding: 0,
          border: 0,
          font: 'inherit',
          position: 'absolute',
          top: 0,
          right: 0,
          bottom: 0,
          width: '34%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#e3efff',
          borderLeft: '1px solid rgba(0, 112, 243, 0.25)',
          color: selectSoftInk,
          fontSize: 11,
          fontWeight: 650,
          whiteSpace: 'nowrap',
          transform: hovered ? 'translateX(0)' : 'translateX(100%)',
          transition: `transform ${motion.base}ms ${motion.enter}`,
        }}
      >
        查看详情
      </button>
    </span>
  );
}

/** 竞品小卡（竞品对比模式）：白底；走势图标可点，卡片本身不交互 */
function CompChip({
  model,
  price,
  currency,
  dimmed,
  onOpenTrend,
}: {
  model: OverviewModel;
  price: { min: number | null; max: number | null; current: number | null; asOf: string };
  currency: CurrencyMode;
  dimmed: boolean;
  onOpenTrend: () => void;
}) {
  const label = modelOnly(model.brand, model.modelName);
  const dateText = price.asOf ? bucketLatestWeekLabel('week', price.asOf) ?? '' : '';
  const priceText = price.current != null ? fmtPrice(price.current, currency) : '—';
  return (
    <span
      data-comp-chip={model.modelId}
      title={`${model.modelName} · 现价 ${priceText}${dateText ? `（${dateText} 采集）` : ''}`}
      style={{
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        minWidth: 0,
        maxWidth: '100%',
        width: '100%',
        height: 38,
        boxSizing: 'border-box',
        padding: '3px 9px 3px 18px',
        background: color.canvas,
        border: `1px solid ${color.hairline}`,
        borderRadius: radius.control,
        boxShadow: '0 1px 2px rgba(0, 0, 0, 0.05)',
        opacity: dimmed ? 0.22 : 1,
        transition: `opacity ${motion.fast}ms ease`,
        textAlign: 'left' as const,
        font: 'inherit',
      }}
    >
      <TrendDot title={`只看 ${model.modelName} 的价格走势`} onClick={onOpenTrend} />
      <span style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
        <BrandDot brand={model.brand} size={6} />
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: brandColorOf(model.brand), fontSize: 12, fontWeight: 650 }}>{label}</span>
      </span>
      {price.current != null && (
        <span style={{ flexShrink: 0, marginLeft: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
          <span className="tnum" style={{ fontSize: 10, lineHeight: '11px', color: color.mute, whiteSpace: 'nowrap' }}>{dateText}</span>
          <span className="tnum" style={{ fontSize: 12, lineHeight: '15px', fontWeight: 700, color: color.ink, whiteSpace: 'nowrap' }}>{priceText}</span>
        </span>
      )}
    </span>
  );
}

/** 配置 → 跳看板用的选品：代表色 = 全站同一规则（representativeSkuOf，2026-12-04 审计修复 E-07）；
 *  该配置在默认平台池里没有价 = 整配置口径（skuIds 为空）。此前写 skuIds: ['']——走势层把它当「查不到的
 *  SKU」滤掉按整配置解析，合法性校验却判它非法，同一个哨兵两套解释（E-41）。 */
const selOf = (modelId: string, romram: string): ProductSelection => {
  const skuId = representativeSkuOf(modelId, romram, getCurrentCountry());
  return { modelId, romram, skuIds: skuId ? [skuId] : [] };
};

/** 对比明细浮层（用户定版：不再弹窗）——锚定我司卡片，浮层在卡片**正下方、与卡片
 *  左对齐**（下方放不下自动上翻）；打开后触发一次位置自适应：卡片+浮层整体平滑
 *  滚动到画面垂直居中。列宽 = 表头品牌产品名实测宽度（保证每列都放得下，超宽才
 *  退化 fr 均分）；数据行 = 行带式单元格；右侧通栏「查看价格走势」→ 内容右收
 *  动画后跳看板并展开时点摘要。 */
function DetailFloat({
  model,
  currency,
  onClose,
}: {
  model: OverviewModel;
  currency: CurrencyMode;
  onClose: () => void;
}) {
  const { actions } = useFilters();
  const { go } = usePage();
  // 价差方向（第五十二轮追补同款）：竞品比我司（默认）/ 我司比竞品，全矩阵同步
  const [diffDir, setDiffDir] = useState<'comp' | 'own'>('comp');
  const [collapsing, setCollapsing] = useState(false);
  // 几何（挂载后测算一次）：上翻/下展、面板宽、矩阵列模板
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [geom, setGeom] = useState<{ place: 'up' | 'down'; width: number; cols: string } | null>(null);
  // 入场延后：先让居中平滑滚动落位，再播浮层入场，动作成套
  const [entered, setEntered] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setEntered(true), 360);
    return () => window.clearTimeout(t);
  }, []);

  const compGroups = useMemo(() => {
    const groups: { modelId: string; name: string; brand: string; byOwnRom: (OverviewRow & { ownRomrams: string[] })[] }[] = [];
    const seen = new Map<string, number>();
    for (const c of model.comps ?? []) {
      const id = c.skuId.split('__')[0];
      const row: OverviewRow & { ownRomrams: string[] } = {
        skuId: c.skuId,
        ownRomrams: c.ownRomrams,
        brand: c.brand,
        modelName: c.modelName,
        romram: c.romram,
        isOwn: false,
        lineColor: c.lineColor,
        price: c.price,
        rrp: c.rrp,
        discountPct: c.price != null && c.rrp != null && c.rrp > 0 ? c.price / c.rrp - 1 : null,
        // 该竞品最后有价周的采集周（OverviewCompRow.asOfWeek）：sparkPoints 含缺价周、
        // 末点不恒有价，采集行日期不能直接取末点（会恒显示数据集最后一周）
        asOfWeek: c.asOfWeek,
        colors: c.colors,
        points: c.points,
        maxV: c.maxV,
        maxIdx: c.maxIdx,
        minV: c.minV,
        minIdx: c.minIdx,
      };
      const at = seen.get(id);
      if (at != null) {
        groups[at].byOwnRom.push(row);
      } else {
        seen.set(id, groups.length);
        groups.push({ modelId: id, name: c.modelName, brand: c.brand, byOwnRom: [row] });
      }
    }
    return groups;
  }, [model]);

  const ownSorted = useMemo(
    () => [...model.rows].sort((a, b) => romramSizeKey(a.romram) - romramSizeKey(b.romram)),
    [model],
  );

  // 「查看价格走势」的收起动画句柄：卸载（含 Esc 收起）时终止，不再跳看板
  const collapseTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (collapseTimerRef.current != null) window.clearTimeout(collapseTimerRef.current);
  }, []);

  /** 「查看价格走势」：内容右收动画 → 跳看板（第112轮：时点摘要改为看板内手动展开） */
  const collapseAndGo = (): void => {
    if (collapsing) return;
    setCollapsing(true);
    collapseTimerRef.current = window.setTimeout(() => {
      const comps = model.comps ?? [];
      const compSels: ProductSelection[] = [];
      const seenComp = new Set<string>();
      for (const c of comps) {
        const key = `${c.skuId.split('__')[0]}|${c.romram}`;
        if (seenComp.has(key)) continue;
        seenComp.add(key);
        compSels.push({ modelId: c.skuId.split('__')[0], romram: c.romram, skuIds: [c.skuId] });
      }
      // 第一百二十轮：整组进看板 = 每配置一张主分析卡（唯一主品卡形）。落地时各卡都是「手动、
      // 对比区空」：首卡继承浮层里的对标并集（firstCompares），其余卡对比区保持空；刷新后持久化
      // 恢复才会把华为主品卡翻成自动匹配——落地是否就该自动匹配，见 2026-12-04 审计 E-40（待 Eason 定）
      actions.setMains(
        buildCards(
          model.rows.map((r) => selOf(model.modelId, r.romram)),
          { firstCompares: compSels },
        ),
      );
      go('dashboard');
      onClose();
    }, 340);
  };

  const frCols = compGroups.length > 0 ? `56px minmax(0, 1.15fr) repeat(${compGroups.length}, minmax(0, 1fr))` : '56px minmax(0, 1fr)';

  // 打开时测算：①每列宽 = 表头产品名实测（都放得下）②上翻/下展 ③卡片+浮层整体居中画面
  useLayoutEffect(() => {
    const root = rootRef.current;
    const wrap = root?.parentElement;
    if (!root || !wrap) return;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    // 量宽的字体必须与实际渲染一致（界面字体），否则列宽量偏（E-43）
    ctx.font = `700 14px ${font.family}`;
    const nameW = (text: string): number => Math.ceil(ctx.measureText(text).width);
    const colPad = 12 * 2 + 7 + 6 + 2; // 左右 padding + 色点 + 间距 + 余量
    const ownW = Math.max(210, nameW(brandFullName(model.brand, model.modelName)) + colPad);
    const compWs = compGroups.map((g) => Math.max(150, nameW(g.name) + colPad));
    const zoneW = 54; // 「查看价格走势」通栏
    const chromeW = 14 + 14 + 2; // 左区内 padding + 边框
    const needed = 56 + ownW + compWs.reduce((a, b) => a + b, 0) + zoneW + chromeW; // 56 = 公共标签列
    const scroller = root.closest('[data-map-scroll]');
    const srect = scroller instanceof HTMLElement ? scroller.getBoundingClientRect() : null;
    const wr = wrap.getBoundingClientRect();
    const availRight = Math.max((srect?.right ?? window.innerWidth - 16) - wr.left - 12, 380);
    const clamped = needed > availRight;
    const width = clamped ? availRight : needed;
    const cols = clamped ? frCols : `56px ${ownW}px${compWs.map((w) => ` ${w}px`).join('')}`;
    const h = root.offsetHeight; // 内容不换行，高度与列宽无关
    const place: 'up' | 'down' = wr.bottom + 8 + h + 16 > (srect?.bottom ?? window.innerHeight) ? 'up' : 'down';
    setGeom({ place, width, cols });
    // 位置自适应：卡片+浮层整体中心 → 画面垂直居中（平滑滚动，取纵向可滚祖先）
    const combinedTop = place === 'down' ? wr.top : wr.top - 8 - h;
    const combinedBottom = place === 'down' ? wr.bottom + 8 + h : wr.top - 8;
    const delta = (combinedTop + combinedBottom) / 2 - window.innerHeight / 2;
    if (Math.abs(delta) > 8) {
      // 直接执行平滑滚动（不包 rAF：部分内嵌浏览环境 rAF 冻结会整段不跑）
      let node: HTMLElement | null = wrap.parentElement;
      while (node && node !== document.body) {
        const st = getComputedStyle(node);
        if (/(auto|scroll)/.test(st.overflowY) && node.scrollHeight > node.clientHeight + 4) {
          node.scrollBy({ top: delta, behavior: scrollBehavior() });
          return;
        }
        node = node.parentElement;
      }
      window.scrollBy({ top: delta, behavior: scrollBehavior() });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model]);

  const matrixCols = geom?.cols ?? frCols;

  return (
    <div
      ref={rootRef}
      style={{
        position: 'absolute',
        left: 0,
        ...(geom?.place === 'up' ? { bottom: 'calc(100% + 8px)' } : { top: 'calc(100% + 8px)' }),
        zIndex: 40,
        display: 'flex',
        alignItems: 'stretch',
        width: geom?.width ?? 690,
        maxWidth: 'calc(100vw - 240px)',
        maxHeight: 'min(620px, 72vh)',
        boxSizing: 'border-box',
        background: color.canvas,
        border: `1px solid ${color.hairlineStrong}`,
        borderRadius: 12,
        boxShadow: '0 16px 40px rgba(15, 27, 61, 0.16)',
        overflow: 'hidden',
        textAlign: 'left',
        transformOrigin: geom?.place === 'up' ? 'bottom left' : 'top left',
        opacity: entered ? (collapsing ? 0 : 1) : 0,
        animation: entered ? `lplPanelIn ${motion.fast}ms ease` : 'none',
        transform: collapsing ? 'translateX(60px)' : 'translateX(0)',
        transition: `transform ${motion.slow}ms ${motion.exit}, opacity ${motion.slow}ms ${motion.exit}`,
      }}
    >
      <div style={{ flex: 1, minWidth: 0, minHeight: 0, overflowY: 'auto', padding: '12px 14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
          <span style={{ fontSize: 11, color: color.mute }}>型号从小到大 · 价差方向可在下方切换</span>
          <span style={{ flex: 1 }} />
          <button
            type="button"
            aria-label="收起对比明细"
            title="收起"
            onClick={onClose}
            style={{
              appearance: 'none',
              border: 0,
              padding: 0,
              font: 'inherit',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 22,
              height: 22,
              borderRadius: 6,
              color: color.mute,
              cursor: 'pointer',
            }}
            onMouseEnter={(e) => (e.currentTarget.style.background = color.canvasSoft2)}
            onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
          >
            <CloseOutlined style={{ fontSize: 11 }} />
          </button>
        </div>
        <div style={{ border: `1px solid ${color.hairline}`, borderRadius: radius.card, overflow: 'hidden' }}>
          {/* 细表：最左公共标签列（整表一份）+ 每行指标一条贯穿行线 + 产品列竖线加重区隔 */}
          <div style={{ display: 'grid', gridTemplateColumns: matrixCols, background: color.canvasSoft, borderBottom: `1px solid ${color.hairline}` }}>
            <div style={{ borderRight: `1px solid ${color.hairlineStrong}` }} />
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, padding: '9px 12px', borderRight: `1px solid ${color.hairlineStrong}` }}>
              <BrandDot brand={model.brand} size={7} />
              <span style={{ flex: '1 1 0', minWidth: 0, fontSize: 14, lineHeight: '18px', fontWeight: 700, color: brandColorOf(model.brand), whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{brandFullName(model.brand, model.modelName)}</span>
            </div>
            {compGroups.map((g, gi) => (
              <div key={g.modelId} style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, padding: '9px 12px', borderRight: gi === compGroups.length - 1 ? 0 : `1px solid ${color.hairlineStrong}` }}>
                <BrandDot brand={g.brand} size={7} />
                <span style={{ flex: '1 1 0', minWidth: 0, fontSize: 14, lineHeight: '18px', fontWeight: 700, color: brandColorOf(g.brand), whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{g.name}</span>
              </div>
            ))}
          </div>
          {ownSorted.map((row, ri) => {
            const last = ri === ownSorted.length - 1;
            const pairs = compGroups.map((g) => {
              const comp = g.byOwnRom.find((x) => x.ownRomrams.some((r: string) => r.replace(/\s+/g, '') === row.romram.replace(/\s+/g, ''))) ?? null;
              // 价差 =（分子侧−分母侧）/ 分母侧（方向随切换互换），全站价差格式同源
              const ownP = row.price;
              const compP = comp?.price ?? null;
              const diff = compP != null && ownP != null
                ? (diffDir === 'own' ? diffPct(ownP, compP) : diffPct(compP, ownP))
                : null;
              return { g, comp, diff };
            });
            const dateOf = (r: OverviewRow | null): string => {
              if (!r) return '';
              // 采集周优先取「最后有价周」（与正上方卡片口径一致）；旧数据兜底才回落末点
              const w = r.asOfWeek || (r.points.length > 0 ? r.points[r.points.length - 1].weekId : '');
              return w ? bucketLatestWeekLabel('week', w) ?? '' : '';
            };
            const labelCell = (label: string): ReactNode => (
              <div style={{ padding: '5px 12px', background: color.canvasSoft, borderRight: `1px solid ${color.hairlineStrong}`, fontSize: 10, lineHeight: '18px', color: color.mute, whiteSpace: 'nowrap' }}>{label}</div>
            );
            const ownCell = (node: ReactNode): ReactNode => (
              <div style={{ padding: '5px 12px', background: '#f3f8ff', borderRight: `1px solid ${color.hairlineStrong}`, display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>{node}</div>
            );
            const compCell = (gi: number, node: ReactNode): ReactNode => (
              <div key={pairs[gi].g.modelId} style={{ padding: '5px 12px', borderRight: gi === compGroups.length - 1 ? 0 : `1px solid ${color.hairlineStrong}`, display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>{node}</div>
            );
            const rowLine = `1px solid ${color.hairline}`;
            const strongLine = `1px solid ${color.hairlineStrong}`;
            const metricRow = (label: string, ownNode: ReactNode, compNode: (comp: OverviewRow & { ownRomrams?: string[] }, diff: { text: string; tone: 'rich' | 'cheap' } | null) => ReactNode, withLine: boolean): ReactNode => (
              <div style={{ display: 'grid', gridTemplateColumns: matrixCols, borderBottom: withLine ? rowLine : 0 }}>
                {labelCell(label)}
                {ownCell(ownNode)}
                {pairs.map((p, gi) => compCell(gi, p.comp ? compNode(p.comp, p.diff) : null))}
              </div>
            );
            return (
              <div key={row.skuId}>
                {metricRow(
                  '型号',
                  <span style={{ fontSize: 13, lineHeight: '18px', fontWeight: 700, color: color.ink, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{row.romram}</span>,
                  (comp) => <span style={{ fontSize: 13, lineHeight: '18px', fontWeight: 700, color: color.ink, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{comp.romram}</span>,
                  true,
                )}
                {metricRow(
                  '折后价',
                  <>
                    <span className="tnum" style={{ fontSize: 13, fontWeight: 700, color: color.ink, whiteSpace: 'nowrap' }}>{row.price != null ? fmtPrice(row.price, currency) : '—'}</span>
                    {row.discountPct != null && <DiscountBadge discount={row.discountPct} />}
                  </>,
                  (comp) => (
                    <>
                      <span className="tnum" style={{ fontSize: 13, fontWeight: 700, color: color.ink, whiteSpace: 'nowrap' }}>{comp.price != null ? fmtPrice(comp.price, currency) : '—'}</span>
                      {comp.discountPct != null && <DiscountBadge discount={comp.discountPct} />}
                    </>
                  ),
                  true,
                )}
                {metricRow(
                  'RRP',
                  <span className="tnum" style={{ fontSize: 11, color: color.mute, whiteSpace: 'nowrap' }}>{row.rrp != null ? fmtPrice(row.rrp, currency) : '—'}</span>,
                  (comp) => <span className="tnum" style={{ fontSize: 11, color: color.mute, whiteSpace: 'nowrap' }}>{comp.rrp != null ? fmtPrice(comp.rrp, currency) : '—'}</span>,
                  true,
                )}
                {metricRow(
                  '价差',
                  <button
                    type="button"
                    title={`切换价差方向（${ownBrand()}比竞品 / 竞品比${ownBrand()}）`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setDiffDir((d) => (d === 'comp' ? 'own' : 'comp'));
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '2px 8px',
                      borderRadius: radius.pill,
                      border: '1px solid rgba(0, 112, 243, 0.40)',
                      background: selectSoft,
                      color: selectSoftInk,
                      font: 'inherit',
                      fontSize: 10,
                      fontWeight: 600,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <SwapOutlined style={{ fontSize: 10 }} />
                    {diffDir === 'own' ? `${ownBrand()}比竞品` : `竞品比${ownBrand()}`}
                  </button>,
                  (comp, diff) => diff != null ? (
                    <span className="tnum" style={{ fontSize: 11, fontWeight: 700, color: diff.text === '±0.0%' ? color.mute : (diffDir === 'own' ? diff.tone === 'rich' : diff.tone === 'cheap') ? color.error : color.link, whiteSpace: 'nowrap' }}>
                      {diff.text}
                    </span>
                  ) : (
                    <span style={{ color: color.mute, fontSize: 11 }}>—</span>
                  ),
                  false,
                )}
                {/* 采集行：无标签，日期右对齐；下边线 = 配置分界（加重） */}
                <div style={{ display: 'grid', gridTemplateColumns: matrixCols, borderBottom: last ? 0 : strongLine }}>
                  {labelCell('')}
                  <div style={{ padding: '3px 12px 7px', background: '#f3f8ff', borderRight: `1px solid ${color.hairlineStrong}`, display: 'flex', justifyContent: 'flex-end' }}>
                    <span className="tnum" style={{ fontSize: 10, lineHeight: '14px', color: color.mute, whiteSpace: 'nowrap' }}>{dateOf(row)}</span>
                  </div>
                  {pairs.map((p, gi) => (
                    <div key={p.g.modelId} style={{ padding: '3px 12px 7px', borderRight: gi === compGroups.length - 1 ? 0 : `1px solid ${color.hairlineStrong}`, display: 'flex', justifyContent: 'flex-end' }}>
                      <span className="tnum" style={{ fontSize: 10, lineHeight: '14px', color: color.mute, whiteSpace: 'nowrap' }}>{dateOf(p.comp)}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <button
        type="button"
        aria-label="查看价格走势"
        title="跳转价格看板"
        onClick={collapseAndGo}
        style={{
          appearance: 'none',
          border: 0,
          padding: 0,
          font: 'inherit',
          width: 54,
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 9,
          background: 'linear-gradient(180deg, #f0f6ff 0%, #e3efff 100%)',
          borderLeft: `1px solid ${color.hairline}`,
          cursor: 'pointer',
        }}
        onMouseEnter={(e) => (e.currentTarget.style.background = 'linear-gradient(180deg, #e3efff 0%, #d5e7ff 100%)')}
        onMouseLeave={(e) => (e.currentTarget.style.background = 'linear-gradient(180deg, #f0f6ff 0%, #e3efff 100%)')}
      >
        <LineChartOutlined style={{ fontSize: 17, color: selectSoftInk }} />
        <span style={{ fontSize: 12, fontWeight: 700, color: selectSoftInk, writingMode: 'vertical-rl', letterSpacing: 3 }}>查看价格走势</span>
      </button>
    </div>
  );
}

export default function MarketMap({ models, currency, industryLabel, industry }: MarketMapProps) {
  const { state, actions } = useFilters();
  const { go } = usePage();
  const [mode, setMode] = useState<MapMode>('market');
  // 档位带 = 产业阶梯（低→高；开区间上界转 Infinity），label 已是 '200~400' 形式
  const marketTiers = useMemo<[number, number, string][]>(
    () => tierBandsOf(industry).map((b) => [b.min, b.max ?? Number.POSITIVE_INFINITY, b.label]),
    [industry],
  );
  // 标题括号内 = 全图最新采集周锚日（与卡片右上角采集日期同口径）。
  // 只累计「有价」行的采集周：从未有价的型号其采集周兜底为全数据最后一周
  // （latestOf 无价回退），计进来会把标题锚到无价周、与卡片日期互相矛盾
  const latestDate = useMemo(() => {
    let w = '';
    for (const m of models) for (const r of m.rows) if (r.price != null && r.asOfWeek > w) w = r.asOfWeek;
    return w ? bucketLatestWeekLabel('week', w) ?? '' : '';
  }, [models]);
  const market = useMemo(
    () => models
      .map((model) => ({ model, price: modelPrice(model) }))
      .sort((a, b) => (b.price.mid ?? -1) - (a.price.mid ?? -1) || a.model.modelName.localeCompare(b.model.modelName)),
    [models],
  );
  const ownItems = useMemo(() => market.filter(({ model }) => model.isOwn), [market]);
  const ownCount = ownItems.length;
  const compCount = market.length - ownCount;
  const allValues = market.flatMap(({ model }) => model.rows.map((row) => row.price)).filter((value): value is number => value != null);
  // 价位轴（第八十一轮）：域 = 数据范围 ±4%，不再从 0 拉到整档——顶部不再有空档。
  const vMax = allValues.length ? Math.max(...allValues) : 3000;
  const vMin = allValues.length ? Math.min(...allValues) : 0;
  const vSpan = Math.max(1, vMax - vMin);
  const axisTop = vMax + vSpan * 0.02;
  const axisBottom = Math.max(0, vMin - vSpan * 0.02);
  const plotTop = 34;
  const vToY = (value: number): number => {
    const plotHeight = Math.max(market.length * 26, 320);
    return plotTop + ((axisTop - value) / (axisTop - axisBottom)) * plotHeight;
  };
  const fmtTick = (value: number): string => {
    const trim = (n: number): string => String(+(n.toFixed(1)));
    if (value >= 1e6) return `${trim(value / 1e6)}M`;
    if (value >= 1000) return `${trim(value / 1000)}K`;
    return String(Math.round(value));
  };
  const usd = currency === 'usd';
  const CARD_H = 38; // 卡片高（走势图标让位后的统一行高）
  const BAND_GAP = 2;
  const BAND_PAD = 5;
  const ROW_H = 62; // 在售产品表：行高（配置格三行堆叠：型号/折后价/RRP）
  const TABLE_GAP = 10;

  // —— 分段带：竞品模式 = 全市场；在售产品模式 = 仅我司产品 ——
  const activeItems = mode === 'table' ? ownItems : market;
  const bandRects = useMemo(() => {
    if (!usd) return [];
    let top = plotTop;
    const rects: { label: string; lo: number; top: number; h: number; items: typeof activeItems }[] = [];
    for (const [lo, hi, label] of [...marketTiers].reverse()) {
      const items = activeItems.filter(({ price }) => {
        const v = price.mid ?? price.min;
        return v != null && v >= lo && v < hi;
      });
      if (items.length === 0) continue;
      const h = mode === 'table'
        ? items.length * (ROW_H + TABLE_GAP)
        : Math.max(76, items.length * (CARD_H + BAND_GAP) + BAND_PAD * 2);
      rects.push({ label, lo, top, h, items });
      top += h;
    }
    return rects;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeItems, usd, mode, marketTiers]);

  const tierBoxes = usd
    ? bandRects.map((b) => ({ label: b.label, top: b.top, h: b.h, empty: false }))
    : (mode === 'market'
      ? marketTiers
        .map(([lo, hi, label]) => {
          const lo2 = Math.max(lo, axisBottom);
          const hi2 = Math.min(hi, axisTop);
          if (lo2 >= hi2) return null;
          const top = vToY(hi2);
          return { label, top, h: vToY(lo2) - top, empty: !allValues.some((v) => v >= lo && v < hi) };
        })
        .filter((b): b is { label: string; top: number; h: number; empty: boolean } => b != null && b.h >= 8)
      : []);
  const ticks: number[] = useMemo(() => {
    if (usd) return [];
    const tickStep = (() => {
      const raw = (axisTop - axisBottom) / 5;
      const pow = 10 ** Math.floor(Math.log10(Math.max(1e-9, raw)));
      for (const m of [1, 2, 2.5, 5, 10]) if (raw <= m * pow) return m * pow;
      return 10 * pow;
    })();
    const out: number[] = [];
    for (let i = Math.ceil(axisBottom / tickStep); i <= Math.floor(axisTop / tickStep); i++) out.push(i * tickStep);
    return out;
  }, [usd, axisTop, axisBottom]);
  const axisMarks: { y: number; label: string | null }[] = usd
    ? bandRects.map((b) => ({ y: b.top + b.h, label: b.lo > 0 ? fmtTick(b.lo) : null }))
    : ticks.map((tick) => ({ y: vToY(tick), label: fmtTick(tick) }));
  const axisWidth = (usd ? 84 : 44) + 6;

  // —— 卡片纵向位置 ——
  const rowTops = new Map<string, number>();
  // 行块拉伸高：槽位之间的空隙归入上一行——竞品模式我司列底色借此连续不断点
  const rowHeights = new Map<string, number>();
  let lastBottom: number;
  if (usd) {
    for (const band of bandRects) {
      const pitch = mode === 'table' ? ROW_H + TABLE_GAP : CARD_H + BAND_GAP;
      const pad = mode === 'table' ? 0 : BAND_PAD;
      band.items.forEach((item, index) => {
        const top = band.top + pad + index * pitch;
        rowTops.set(item.model.modelId, top);
        const bottom = index < band.items.length - 1 ? band.top + pad + (index + 1) * pitch : band.top + band.h;
        rowHeights.set(item.model.modelId, Math.max(CARD_H, bottom - top));
      });
    }
    lastBottom = bandRects.length > 0 ? bandRects[bandRects.length - 1].top + bandRects[bandRects.length - 1].h : plotTop;
    // 第一百二十五轮：完全无价的型号不属任何档位带——按原顺序追加到最后一档下方
    // （与本币模式把无价型号排到最底部一致；否则 rowTops 缺位全部堆到图顶）
    const unplaced = activeItems.filter(({ model }) => !rowTops.has(model.modelId));
    if (unplaced.length > 0) {
      const extraPitch = mode === 'table' ? ROW_H + TABLE_GAP : CARD_H + BAND_GAP;
      unplaced.forEach((item, index) => {
        rowTops.set(item.model.modelId, lastBottom + index * extraPitch);
        rowHeights.set(item.model.modelId, extraPitch);
      });
      lastBottom += unplaced.length * extraPitch;
    }
  } else if (mode === 'table') {
    // 本币下表格无档位带：按顺序等距排列（与 USD 表格一致，只是没有档位带底纹）
    activeItems.forEach((item, index) => {
      rowTops.set(item.model.modelId, plotTop + index * (ROW_H + TABLE_GAP));
      rowHeights.set(item.model.modelId, ROW_H);
    });
    lastBottom = plotTop + activeItems.length * (ROW_H + TABLE_GAP);
  } else {
    // 本币线性刻度：价位邻接的卡片逐张下移防重叠（cursor 逐张累积，旧版只对比首值会整列重叠）
    let cursor = plotTop + 2;
    const ladder = activeItems.map((item) => {
      const rawTop = vToY(item.price.mid ?? item.price.min ?? axisBottom) - CARD_H / 2;
      const top = Math.max(rawTop, cursor);
      cursor = top + CARD_H + 2;
      return { modelId: item.model.modelId, top };
    });
    ladder.forEach((slot, index) => {
      rowTops.set(slot.modelId, slot.top);
      const nextTop = index < ladder.length - 1 ? ladder[index + 1].top : slot.top + CARD_H;
      rowHeights.set(slot.modelId, nextTop - slot.top);
    });
    lastBottom = ladder.length > 0 ? ladder[ladder.length - 1].top + CARD_H : plotTop + 2;
  }
  const totalHeight = usd ? lastBottom + 10 : Math.max(plotTop + Math.max(market.length * 26, 320) + 12, lastBottom + 12);

  // —— 竞品模式：品牌列（我司 sticky 最左；竞品列手动拖拽序） ——
  const ownBrands = useMemo(() => [...new Set(models.filter((m) => m.isOwn).map((m) => brandKeyOf(m.brand)))], [models]);
  const compBrands = useMemo(() => [...new Set(models.filter((m) => !m.isOwn).map((m) => brandKeyOf(m.brand)))], [models]);
  // 竞品列默认顺序 = 「对比品牌配置」表里当前国家 × 产业的规则（2026-12-01 Eason：前端不写死品牌名）
  const DEFAULT_BRAND_ORDER = useMemo(() => brandOrderFor(state.countryCode, industry), [industry, state.countryCode]);
  const MAX_VISIBLE_BRAND_COLUMNS = 4;
  // 手动拖出来的列序按「国家 × 产业」各存各的（2026-12-04 审计修复 E-46：此前存一个全局键，在一个口径
  // 拖一次，其它所有口径的「对比品牌顺序」配置都不再生效）。旧的全局键不再读。
  const orderScope = `${state.countryCode}.${industry}`;
  const [manualState, setManualState] = useState<{ scope: string; order: string[] }>(() => ({ scope: orderScope, order: readManualOrder(orderScope) }));
  // 当前口径的手动序：换国家 / 产业后按新口径重新读
  const manualOrder = useMemo(
    () => (manualState.scope === orderScope ? manualState.order : readManualOrder(orderScope)),
    [manualState, orderScope],
  );
  useEffect(() => {
    try {
      localStorage.setItem(manualOrderKeyOf(orderScope), JSON.stringify(manualOrder));
    } catch {
      /* 隐私模式等场景写入失败不阻塞 */
    }
  }, [manualOrder, orderScope]);
  const brandColumns = useMemo(() => {
    const rank = (brand: string): number => {
      const index = DEFAULT_BRAND_ORDER.indexOf(brand);
      return index >= 0 ? index : DEFAULT_BRAND_ORDER.length;
    };
    const base = [...compBrands]
      .sort((a, b) => rank(a) - rank(b) || brandHeaderLabel(a).localeCompare(brandHeaderLabel(b), 'en'))
      .map((key) => ({ key, label: brandHeaderLabel(key) }));
    if (manualOrder.length === 0) return base;
    const pos = (key: string): number => {
      const i = manualOrder.indexOf(key);
      return i >= 0 ? i : manualOrder.length;
    };
    return [...base].sort((a, b) => pos(a.key) - pos(b.key));
  }, [compBrands, manualOrder, DEFAULT_BRAND_ORDER]);
  const flipPrevRef = useRef<Map<string, number> | null>(null);
  const [draggingBrand, setDraggingBrand] = useState<string | null>(null);
  const [dropBrand, setDropBrand] = useState<string | null>(null);
  const moveBrandTo = (dragKey: string, targetKey: string): void => {
    if (dragKey === targetKey) return;
    const keys = brandColumns.map((c) => c.key);
    const from = keys.indexOf(dragKey);
    const to = keys.indexOf(targetKey);
    if (from < 0 || to < 0) return;
    // FLIP 前半段：记录换序前各品牌列的位置
    const prev = new Map<string, number>();
    document.querySelectorAll('[data-brand-flip]').forEach((el) => {
      const k = el.getAttribute('data-brand-flip');
      if (k && !prev.has(k)) prev.set(k, el.getBoundingClientRect().left);
    });
    flipPrevRef.current = prev;
    keys.splice(to, 0, keys.splice(from, 1)[0]);
    setManualState({ scope: orderScope, order: keys });
  };
  // FLIP 后半段：换序渲染完成后把位移差平移动画回位（同步 FLIP，不依赖 rAF）
  useLayoutEffect(() => {
    const prev = flipPrevRef.current;
    if (!prev) return;
    flipPrevRef.current = null;
    document.querySelectorAll('[data-brand-flip]').forEach((el) => {
      const k = el.getAttribute('data-brand-flip');
      if (!k || !prev.has(k)) return;
      const dx = (prev.get(k) as number) - el.getBoundingClientRect().left;
      if (Math.abs(dx) < 1) return;
      const html = el as HTMLElement;
      html.style.transition = 'none';
      html.style.transform = `translateX(${dx}px)`;
      void html.offsetWidth;
      html.style.transition = `transform ${motion.fast}ms ease`;
      html.style.transform = 'translateX(0)';
    });
  }, [brandColumns]);

  // —— 交互：悬停我司 → 仅对标竞品高亮；详情浮窗；走势跳转 ——
  const [hoverOwnId, setHoverOwnId] = useState<string | null>(null);
  const litKeys = useMemo(() => {
    if (!hoverOwnId) return null;
    const own = models.find((m) => m.modelId === hoverOwnId);
    const keys = new Set<string>([hoverOwnId]);
    for (const c of own?.comps ?? []) keys.add(c.skuId.split('__')[0]);
    return keys;
  }, [hoverOwnId, models]);
  const [detailModelId, setDetailModelId] = useState<string | null>(null);
  const mapScrollRef = useRef<HTMLDivElement | null>(null);
  const detailOpen = (id: string): void => {
    setDetailModelId((cur) => (cur === id ? null : id));
  };
  // 悬停连线：我司卡片 → 各对标竞品卡片的贝塞尔曲线。四重测量保障：悬停立即测
  // 一次 + 容器/页面滚动与 resize 监听 + 250ms 兜底定时器 + rAF 循环（部分内嵌
  // 浏览环境 rAF 会被冻结，不能只依赖它）；坐标变化小于 0.5px 不重渲染。
  const [links, setLinks] = useState<{ d: string; x1: number; y1: number; x2: number; y2: number }[]>([]);
  useEffect(() => {
    const scroller = mapScrollRef.current;
    if (!hoverOwnId || mode !== 'market' || !scroller) {
      setLinks([]);
      return;
    }
    let prev = '';
    const measure = (): void => {
      // 坐标系 = 连线 SVG 所在的内容层（data-map-content，左缘已含轴宽偏移）；
      // 若误用外层模式容器，所有线会整体右移一个轴宽
      const layer = scroller.querySelector('[data-map-content]') as HTMLElement | null;
      // 按数据属性比对，不把型号 id 拼进选择器（id 含引号 / 反斜杠时 querySelector 会抛错，E-50）
      const ownEl = Array.from(layer?.querySelectorAll<HTMLElement>('[data-own-chip]') ?? [])
        .find((el) => el.getAttribute('data-own-chip') === hoverOwnId);
      if (!layer || !ownEl) return;
      const cRect = layer.getBoundingClientRect();
      const own = ownEl.getBoundingClientRect();
      const model = models.find((m) => m.modelId === hoverOwnId);
      const ids = [...new Set((model?.comps ?? []).map((c) => c.skuId.split('__')[0]))];
      const next: { d: string; x1: number; y1: number; x2: number; y2: number }[] = [];
      for (const id of ids) {
        const el = Array.from(layer.querySelectorAll<HTMLElement>('[data-comp-chip]')).find((node) => node.getAttribute('data-comp-chip') === id);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        const x1 = own.right - cRect.left;
        const y1 = own.top + own.height / 2 - cRect.top;
        const x2 = r.left - cRect.left;
        const y2 = r.top + r.height / 2 - cRect.top;
        const dx = Math.max(28, (x2 - x1) * 0.45);
        next.push({ d: `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + dx).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - dx).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`, x1, y1, x2, y2 });
      }
      const sig = next.map((l) => l.d).join('|');
      if (sig !== prev) {
        prev = sig;
        setLinks(next);
      }
    };
    measure();
    const scrollOpts: AddEventListenerOptions = { capture: true, passive: true };
    scroller.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('scroll', measure, scrollOpts);
    window.addEventListener('resize', measure);
    const timer = window.setInterval(measure, 250);
    let raf = 0;
    const tick = (): void => {
      measure();
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearInterval(timer);
      scroller.removeEventListener('scroll', measure);
      window.removeEventListener('scroll', measure, scrollOpts);
      window.removeEventListener('resize', measure);
    };
  }, [hoverOwnId, mode, models]);
  // 点击浮层与锚点卡片以外区域 / Esc = 收起
  useEffect(() => {
    if (!detailModelId) return;
    const onDocMouseDown = (e: MouseEvent): void => {
      if (e.target instanceof Element && e.target.closest('[data-own-anchor]')) return;
      setDetailModelId(null);
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setDetailModelId(null);
    };
    document.addEventListener('mousedown', onDocMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [detailModelId]);

  /** 跳看板只看该产品：逐配置一张主分析卡（唯一主品卡形；其他品牌 = 该配置成卡） */
  const openTrend = (model: OverviewModel, row?: OverviewRow): void => {
    if (model.isOwn) {
      const sels = row ? [selOf(model.modelId, row.romram)] : model.rows.map((r) => selOf(model.modelId, r.romram));
      // 逐配置建卡（对比区由用户在「选择产品」浮窗按需带出或开启自动匹配）
      actions.setMains(buildCards(sels));
    } else {
      const rep = row ?? model.rows[0];
      if (rep) {
        actions.setMains(buildCards([{ modelId: model.modelId, romram: rep.romram, skuIds: [rep.skuId] }]));
      }
    }
    go('dashboard');
  };

  // —— 在售产品表：列 = 型号从小到大；列数 = 全场最多配置数 ——
  const tableProducts = useMemo(
    () => ownItems.map(({ model, price }) => ({
      model,
      price,
      rows: [...model.rows].sort((a, b) => romramSizeKey(a.romram) - romramSizeKey(b.romram)),
    })),
    [ownItems],
  );
  const maxConfigCols = Math.max(1, ...tableProducts.map((p) => p.rows.length));
  const tableTemplate = `minmax(240px, 1.15fr) repeat(${maxConfigCols}, minmax(0, 1fr))`;
  const tableWidth = 240 + maxConfigCols * 176;

  return (
    <section aria-label="市场摆位概要" style={{ marginTop: space.md, padding: space.md, border: `1px solid ${color.hairline}`, borderRadius: radius.card, background: color.canvas }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0, fontSize: 18, lineHeight: '24px', color: color.ink }}>
          {industryLabel} · 市场摆位
          {latestDate && <span style={{ fontWeight: 400 }}>（{latestDate}）</span>}
        </h2>
        {/* 操作提示收进警示图标（用户反馈：两行常驻文案太吵） */}
        <Tooltip title={<span>拖动列头调整品牌顺序（自动记住）<br />每屏最多 {MAX_VISIBLE_BRAND_COLUMNS + 1} 列，更多可横向滚动<br />左上角折线图标跳转该产品走势</span>}>
          <ExclamationCircleFilled style={{ color: color.warning, fontSize: 14, cursor: 'help', transform: 'translateY(-1px)' }} />
        </Tooltip>
        <span style={{ flex: 1 }} />
        {/* 视角切换（用户定版）：圆角分段控件，与币种切换同语言 */}
        <Segmented
          value={mode}
          onChange={(v) => {
            setDetailModelId(null);
            setMode(v as MapMode);
          }}
          options={[
            { label: '在售产品', value: 'table' },
            { label: '竞品对比', value: 'market' },
          ]}
        />
        <span style={{ flex: 1 }} />
        <span className="tnum" style={{ fontSize: 12, color: color.body }}>{ownBrand()} <strong style={{ color: color.ink, fontSize: 16 }}>{ownCount}</strong></span>
        <span style={{ color: color.hairlineStrong }}>·</span>
        <span className="tnum" style={{ fontSize: 12, color: color.body }}>其他品牌 <strong style={{ color: color.ink, fontSize: 16 }}>{compCount}</strong></span>
      </div>

      <div ref={mapScrollRef} data-map-scroll="1" style={{ marginTop: 10, overflowX: 'auto', border: `1px solid ${color.hairline}`, borderRadius: radius.control, background: color.canvasSoft }}>
        <div key={`${mode}-${currency}`} className="lpl-mode-fade" style={{ position: 'relative', minWidth: mode === 'table' ? tableWidth : undefined, height: totalHeight, background: color.canvas }}>
          {/* 左侧价位轴：美元显示档位带，本币只显示刻度 */}
          <div style={{ position: 'sticky', zIndex: 8, left: 0, width: axisWidth, height: totalHeight, boxSizing: 'border-box', background: color.canvas }}>
            {tierBoxes.map((box, index) => (
              <div
                key={`${box.label}-${index}`}
                title={`价格档位 ${tierLabelShort(box.label)}（USD）`}
                style={{ position: 'absolute', left: 0, top: box.top, width: usd ? 84 : 44, height: box.h, boxSizing: 'border-box', border: box.empty ? `1px dashed ${color.hairline}` : `1px solid ${color.hairline}`, background: box.empty ? 'transparent' : index % 2 === 0 ? color.canvasSoft2 : color.canvasSoft, display: 'flex', alignItems: 'center', overflow: 'hidden', pointerEvents: 'none' }}
              >
                {usd && (
                  <span style={{ width: 40, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', fontSize: 10, lineHeight: '13px', color: box.empty ? color.mute : color.body, whiteSpace: 'nowrap' }}>
                    {(() => {
                      const parts = tierLabelShort(box.label).split('~');
                      const lines = parts.length === 2 ? [parts[0], '~', parts[1]] : [tierLabelShort(box.label)];
                      return lines.map((ln, k) => <span key={`${ln}-${k}`}>{ln}</span>);
                    })()}
                  </span>
                )}
              </div>
            ))}
            {axisMarks.map((mark, index) => (
              <span key={`tick-${index}`} className="tnum" style={{ position: 'absolute', right: 6, top: mark.y - 9, width: 44, paddingRight: 3, boxSizing: 'border-box', textAlign: 'right', fontSize: 10, lineHeight: '18px', color: color.mute, whiteSpace: 'nowrap', zIndex: 1 }}>{mark.label}</span>
            ))}
            {axisMarks.map((mark, index) => (
              <span key={`dash-${index}`} style={{ position: 'absolute', right: 0, top: mark.y, width: 6, height: 1, background: color.hairlineStrong, pointerEvents: 'none', zIndex: 1 }} />
            ))}
          </div>

          {mode === 'table' ? (
            /* —— 在售产品：零间距表格（一行一产品，列 = 型号从小到大） —— */
            <div style={{ position: 'absolute', left: axisWidth, right: 0, top: 0, height: totalHeight, overflow: 'visible' }}>
              {/* 列头：与竞品对比模式同款表头条（产品 | 配置从小到大） */}
              <div
                title="各产品的在售配置按容量从小到大排列"
                style={{ position: 'absolute', zIndex: 4, top: 0, left: 0, right: 0, height: plotTop, display: 'grid', gridTemplateColumns: tableTemplate, boxSizing: 'border-box', borderBottom: `1px solid ${color.hairline}`, background: color.canvas }}
              >
                <div style={{ position: 'sticky', zIndex: 6, left: axisWidth, boxSizing: 'border-box', padding: '0 14px', color: color.ink, fontSize: 13, lineHeight: '18px', fontWeight: 600, borderRight: `1px solid ${color.hairline}`, height: '100%', display: 'flex', alignItems: 'center', background: '#f3f8ff', boxShadow: '2px 0 3px rgba(0,0,0,.03)' }}>{ownBrands.length === 1 ? brandHeaderLabel(ownBrands[0]) : '产品'}</div>
                {Array.from({ length: maxConfigCols }, (_, i) => (
                  <div key={i} style={{ boxSizing: 'border-box', padding: '0 12px', color: color.body, fontSize: 12, lineHeight: '18px', fontWeight: 600, borderRight: i === maxConfigCols - 1 ? 0 : `1px solid ${color.hairline}`, height: '100%', display: 'flex', alignItems: 'center', whiteSpace: 'nowrap' }}>
                    配置 {i + 1}
                  </div>
                ))}
              </div>
              {tableProducts.map(({ model, price, rows }) => {
                const top = rowTops.get(model.modelId) ?? 0;
                const dateText = price.asOf ? bucketLatestWeekLabel('week', price.asOf) ?? '' : '';
                const priceText = price.current != null ? fmtPrice(price.current, currency) : '—';
                return (
                  <div key={model.modelId} style={{ position: 'absolute', left: 0, right: 0, top, height: ROW_H + TABLE_GAP, display: 'grid', gridTemplateColumns: tableTemplate, background: color.canvas }}>
                    {/* 产品卡：与竞品对比模式同款样式（高度压缩） */}
                    <div style={{ position: 'sticky', zIndex: 5, left: axisWidth, height: '100%', boxSizing: 'border-box', padding: '5px 12px 5px 10px', display: 'flex', alignItems: 'center', minWidth: 0, background: '#f3f8ff', borderRight: `1px solid ${color.hairline}` }}>
                      <div style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, width: '100%', height: '100%', boxSizing: 'border-box', padding: '3px 9px 3px 18px', background: color.canvas, border: '1px solid rgba(0, 112, 243, 0.32)', borderRadius: radius.control, overflow: 'hidden' }}>
                        <TrendDot title={`只看 ${model.modelName} 的价格走势`} onClick={() => openTrend(model)} />
                        <span style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                          <BrandDot brand={model.brand} size={6} />
                          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: brandColorOf(model.brand), fontSize: 12, fontWeight: 650 }}>{modelOnly(model.brand, model.modelName)}</span>
                        </span>
                        <span style={{ flexShrink: 0, marginLeft: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
                          <span className="tnum" style={{ fontSize: 10, lineHeight: '11px', color: color.mute, whiteSpace: 'nowrap' }}>{dateText}</span>
                          <span className="tnum" style={{ fontSize: 12, lineHeight: '15px', fontWeight: 700, color: color.ink, whiteSpace: 'nowrap' }}>{priceText}</span>
                        </span>
                      </div>
                    </div>
                    {Array.from({ length: maxConfigCols }, (_, i) => {
                      const row = rows[i] ?? null;
                      return (
                        <div key={i} style={{ position: 'relative', height: '100%', boxSizing: 'border-box', padding: '5px 10px 5px 20px', borderRight: i === maxConfigCols - 1 ? 0 : `1px solid ${color.hairline}`, overflow: 'hidden' }}>
                          {row && (
                            <>
                              {row.price != null && (
                                <TrendDot right title={`只看 ${model.modelName} ${row.romram} 的价格走势`} onClick={() => openTrend(model, row)} />
                              )}
                              <div style={{ fontSize: 12, lineHeight: '17px', fontWeight: 650, color: color.ink, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{row.romram}</div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                                <span className="tnum" style={{ fontSize: 12, lineHeight: '17px', fontWeight: 700, color: color.ink, whiteSpace: 'nowrap' }}>{row.price != null ? fmtPrice(row.price, currency) : '—'}</span>
                                {row.discountPct != null && <DiscountBadge discount={row.discountPct} />}
                              </div>
                              <div className="tnum" style={{ fontSize: 11, lineHeight: '15px', color: color.mute, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{row.rrp != null ? fmtPrice(row.rrp, currency) : ''}</div>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
              {/* 分隔线：每个产品行底部一条，从最左贯穿到最右（行间空隙内，不压卡片） */}
              {/* 产品分隔线：行间弱线；档位分界加重（比产品线更醒目）。本币无档位带：全部弱线 */}
              {(bandRects.length > 0
                ? bandRects.flatMap((band) =>
                    band.items.map((item, index) => ({
                      key: `divider-${item.model.modelId}`,
                      top: (rowTops.get(item.model.modelId) ?? 0) + ROW_H + TABLE_GAP,
                      h: index === band.items.length - 1 ? 1.5 : 1,
                      bg: index === band.items.length - 1 ? color.hairlineStrong : color.hairline,
                    })),
                  )
                : tableProducts.slice(0, -1).map(({ model }) => ({
                    key: `divider-${model.modelId}`,
                    top: (rowTops.get(model.modelId) ?? 0) + ROW_H + TABLE_GAP,
                    h: 1,
                    bg: color.hairline,
                  }))
              ).map((d) => (
                <div key={d.key} style={{ position: 'absolute', left: 0, right: 0, top: d.top, height: d.h, background: d.bg, zIndex: 6, pointerEvents: 'none' }} />
              ))}
            </div>
          ) : (
            /* —— 竞品对比：分段带摆位 + 品牌列 —— */
            <div data-map-content="1" style={{ position: 'absolute', left: axisWidth, right: 0, top: 0, height: totalHeight, overflow: 'visible' }}>
              <div style={{ position: 'absolute', zIndex: 4, top: 0, left: 0, right: 0, height: plotTop, boxSizing: 'border-box', display: 'grid', gridTemplateColumns: `minmax(250px, 1.05fr) repeat(${Math.max(brandColumns.length, 1)}, minmax(180px, 1fr))`, alignItems: 'center', borderBottom: `1px solid ${color.hairline}`, background: color.canvas, overflow: 'visible' }}>
                <div style={{ position: 'sticky', zIndex: 6, left: axisWidth, boxSizing: 'border-box', padding: '0 14px', color: color.ink, fontSize: 13, lineHeight: '18px', fontWeight: 600, borderRight: `1px solid ${color.hairline}`, height: '100%', display: 'flex', alignItems: 'center', background: '#f3f8ff', boxShadow: '2px 0 3px rgba(0,0,0,.03)' }}>{ownBrands.map((b) => brandHeaderLabel(b)).join(' / ') || '产品'}</div>
                {brandColumns.map((brand, index) => (
                  <div
                    key={brand.key}
                    data-brand-flip={brand.key}
                    draggable
                    title="拖动调整品牌列顺序（键盘：聚焦后按 ← / →）"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      const delta = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
                      const neighbor = brandColumns[index + delta];
                      if (delta === 0 || !neighbor) return;
                      e.preventDefault();
                      moveBrandTo(brand.key, neighbor.key);
                    }}
                    onDragStart={(e: ReactDragEvent<HTMLDivElement>) => {
                      setDraggingBrand(brand.key);
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', brand.key);
                    }}
                    onDragOver={(e: ReactDragEvent<HTMLDivElement>) => {
                      if (!draggingBrand || draggingBrand === brand.key) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      setDropBrand(brand.key);
                    }}
                    onDragLeave={() => setDropBrand((t) => (t === brand.key ? null : t))}
                    onDrop={(e: ReactDragEvent<HTMLDivElement>) => {
                      e.preventDefault();
                      if (draggingBrand) moveBrandTo(draggingBrand, brand.key);
                      setDraggingBrand(null);
                      setDropBrand(null);
                    }}
                    onDragEnd={() => {
                      setDraggingBrand(null);
                      setDropBrand(null);
                    }}
                    style={{ boxSizing: 'border-box', padding: '0 12px', color: brandColorOf(brand.key), fontSize: 13, lineHeight: '18px', fontWeight: 700, borderRight: index === brandColumns.length - 1 ? 0 : `1px solid ${color.hairline}`, height: '100%', display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap', cursor: 'grab', opacity: draggingBrand === brand.key ? 0.4 : undefined, background: dropBrand === brand.key && draggingBrand !== brand.key ? '#edf5ff' : undefined, boxShadow: dropBrand === brand.key && draggingBrand !== brand.key ? 'inset 0 0 0 2px rgba(0, 112, 243, 0.35)' : undefined }}
                  >
                    <HolderOutlined style={{ fontSize: 11, color: draggingBrand === brand.key ? color.link : color.mute }} />
                    {brand.label}
                  </div>
                ))}
              </div>
              {axisMarks.map((mark, index) => (
                <div key={`line-${index}`} style={{ position: 'absolute', left: 0, right: 0, top: mark.y, borderTop: `1px solid ${color.hairlineStrong}`, pointerEvents: 'none' }} />
              ))}
              {market.map(({ model, price }) => {
                const isOwn = model.isOwn;
                // 悬停聚光：仅悬停我司行 + 其对标竞品行保持，其余行（含其他我司）整体置灰
                const dimmed = litKeys != null && !litKeys.has(model.modelId);
                const compIndex = brandColumns.findIndex((b) => b.key === brandKeyOf(model.brand));
                return (
                  <div key={model.modelId} style={{ position: 'absolute', left: 0, right: 0, top: rowTops.get(model.modelId) ?? 0, height: rowHeights.get(model.modelId) ?? CARD_H, display: 'grid', gridTemplateColumns: `minmax(250px, 1.05fr) repeat(${Math.max(brandColumns.length, 1)}, minmax(180px, 1fr))`, alignItems: 'center', zIndex: detailModelId === model.modelId ? 30 : 1 }}>
                    <div style={{ position: 'sticky', zIndex: 5, left: axisWidth, display: 'flex', alignItems: 'flex-start', minWidth: 0, height: '100%', padding: '0 10px 0 14px', borderRight: `1px solid ${color.hairline}`, background: '#f3f8ff' }}>
                      {isOwn && (
                        <div data-own-anchor="1" style={{ position: 'relative', width: '100%' }}>
                          <OwnChip
                            model={model}
                            price={price}
                            currency={currency}
                            dimmed={hoverOwnId != null && hoverOwnId !== model.modelId}
                            hovered={hoverOwnId === model.modelId}
                            onHover={setHoverOwnId}
                            onOpenTrend={() => openTrend(model)}
                            onOpenDetail={() => detailOpen(model.modelId)}
                          />
                          {detailModelId === model.modelId && (
                            <DetailFloat model={model} currency={currency} onClose={() => setDetailModelId(null)} />
                          )}
                        </div>
                      )}
                    </div>
                    {brandColumns.map((brand, index) => {
                      const here = brandKeyOf(model.brand) === brand.key && !isOwn;
                      return (
                        <div key={brand.key} data-brand-flip={brand.key} style={{ minWidth: 0, height: '100%', display: 'flex', alignItems: 'flex-start', padding: '0 10px', borderRight: index === brandColumns.length - 1 ? 0 : `1px solid ${color.hairline}` }}>
                          {here && compIndex >= 0 && (
                            <CompChip model={model} price={price} currency={currency} dimmed={dimmed} onOpenTrend={() => openTrend(model)} />
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
              {/* 悬停连线：我司卡片 → 对标竞品卡片（贝塞尔曲线，置于灰行之上、浮层之下） */}
              {links.length > 0 && (
                <svg key={hoverOwnId} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 20 }}>
                  {links.map((l, index) => (
                    <g key={index} style={{ animation: `lplFadeIn ${motion.fast}ms ease` }}>
                      <path d={l.d} fill="none" stroke="rgba(0, 112, 243, 0.42)" strokeWidth={1.5} strokeLinecap="round" />
                      <circle cx={l.x1} cy={l.y1} r={2.5} fill="rgba(0, 112, 243, 0.55)" />
                      <circle cx={l.x2} cy={l.y2} r={2.5} fill="rgba(0, 112, 243, 0.55)" />
                    </g>
                  ))}
                </svg>
              )}
            </div>
          )}
        </div>
      </div>

    </section>
  );
}
