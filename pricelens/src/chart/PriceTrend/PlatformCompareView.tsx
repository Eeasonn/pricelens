// ============================================================
// 多平台对比次级视图（第一百六十四轮，Eason 三点）：价格走势卡的「多平台对比」
// 页签——页签主动进入（不带产品筛选，进来自己选）；图例药丸比价按钮进入则带上
// 该产品。退役原 PlatformCompareModal 弹窗形态（第一百四十九~一百五十轮）。
// 页内三层：
// ① 产品切换：只在顶部筛选器已选的产品之间换（主品在前），不再另开全量产品树。
// ② 平台多选 chips（概念同对比产品区，无主品）：默认 = 该国每个平台一条线；
//    热区分离（追补拍板）——chip 本体点击 = 屏蔽/恢复折线（虚线置灰，同主图产品药丸
//    语言），行尾常驻筛选小图标 = 改选该线的平台，✕ 移除该条；「＋ 添加平台」弹平台
//    单层面板（行尾 ＋/✓ 即加即撤、连点不关，可搜索）增减对比线。
//    2026-12-04 审计修复 D-12：数据重构后一个国家每个平台只有一条渠道、事实行没有店铺 /
//    卖家，原「平台 → 渠道 → 卖家」三级级联、店铺 / 卖家线与「N 店铺」小注一并收敛为平台单层。
// ③ 图表 = 主界面完全同款：Chart（工具行/大促档期底色/悬停明细/价格标签/端点
//    标记全部同参）+ 底部查看窗口毛刷（XBrush），时间窗/视图开关与主图共用
//    同一份状态（页签切换互不重置）。每条店铺线覆写 key/名称/线色（同产品
//    多条线，品牌键与品牌色都会撞），线色用低饱和平台色板（原弹窗色板沿用）。
// 第一百八十五轮（外部 UX 审计落地）：店铺线取数异常 ≠ 空态——不再静默回落
// 「暂无数据」，failed 标记走「数据加载异常 / 请刷新重试」（沿用空态排版）。
// ============================================================
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Button, Input, Popover } from 'antd';
import { CheckOutlined, DownloadOutlined, DownOutlined, FilterOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import usePageViewState from '../../state/usePageViewState';
import { writeUrlPatch } from '../../state/urlPatch';
import { useOptionalSlotUi } from '../../components/ProductPicker/slotUi';
import { fixHrefOf, navigateToFixHref } from './fixMode';
import { useConfigVersion } from '../../state/benchmark';
import { CONFIG_CHANGED_EVENT } from '../../state/lplKeys';
import { useChartContent } from '../../state/chartContent';
import { dimChannel, dimPromo, dimProduct } from '../../data';
import type { Series, SeriesPoint, SkuGroupQuery } from '../../dataModel/types';
import { buildSeries, lowestPriceColorSku } from '../../dataModel/aggregate';
import BrandDot, { brandLabelOf, fullModelName, modelNameWithoutBrand } from '../../components/BrandMark';
import { brandOfModel, configTextOf, modelNameOf } from '../../components/ProductCascader/tree';
import { autoColumnWidth, CascadePanel } from '../../components/ProductCascader';
import { searchPlatforms } from '../../components/shopSearch';
import { useNarrowViewport } from '../../state/useNarrowViewport';
import type { CascadeRowItem } from '../../components/ProductCascader';
import ChannelSelectPopover from '../../components/ChannelSelectPopover';
import type { PlatformSelection } from '../../state/filtersTypes';
import { color, fontSize, formatPrice, radius, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { DeleteX, useTopEscClose } from '../../components/ProductPicker/pickerBits';
import { preferredSelectedProduct, sameSelectedProduct, selectedProductKeyOf, selectedProductsOf, type SelectedProductPick } from './selectedProducts';
import Chart from './Chart';
import { usePendingHistory } from './HistoryStatus';
import SplitTimeTrack, { TRACK_LABELS } from './SplitTimeTrack';
import {
  bucketAnchorDate,
  bucketSpans,
  carriedPriceAt,
  computeYAxis,
  curCodeOf,
  dataBucketRange,
  estGridLeft,
  GRID,
  moneyPlain,
  perUsdOf,
  rangeBucketLabel,
  sliceSeriesWindow,
  type Bucket,
  type YScale,
} from './helpers';
import { bucketDateText, type DetailBucket, type TableGroup } from './tableModel';
import { downloadXlsx, type XlsxCell } from '../../dataModel/xlsx';
import { trackAnalyticsEvent } from '../../data/adminApi';
import { buildPromoBands, primaryPriceOf, type LineShapeChoice, type PromoBand } from './chartModel';

/** 店铺线色板（低饱和，原多平台比价弹窗六色沿用；超出循环取色）。
 *  2026-11-29 审计修复 P2-26：TR 有 7 个平台（内置包里 PL 也是），六色时第 7 条线与第 1 条
 *  同色——补深红、金黄两色，与原六色的 OKLab 色差都不小于原六色彼此之间的最小色差
 *  （0.081）；前六色逐位不变。 */
export const PLATFORM_PALETTE = ['#4c78a8', '#c78a4b', '#6f9e6a', '#a878a8', '#9d755d', '#4fa3a5', '#a84c58', '#c9ad4e'];

/** 第 i 条店铺线的颜色（折线与 chip 色条同源） */
export const platformColorOf = (i: number): string => PLATFORM_PALETTE[i % PLATFORM_PALETTE.length];

/** 取数异常占位（第一百八十五轮，外部 UX 审计）：异常 ≠ 空态——主句 + 副句，
 *  样式沿用 Chart 空态居中排版（灰字），与「暂无数据」明确区分 */
const LOAD_ERROR_HINT = (
  <>
    数据加载异常
    <div style={{ marginTop: 4, fontSize: fontSize.caption }}>请刷新重试</div>
  </>
);

/** 一条平台线 = chips 里的一项。2026-12-04 审计修复 D-12：数据重构后一个国家每个平台只有
 *  一条渠道、事实行没有店铺 / 卖家，原 channel / seller 两种线与 platform 线取到的是同一份
 *  数据，收敛为只按平台（名字与类型沿用 ShopLine，会话快照形状不变） */
export interface ShopLine {
  id: string;
  kind: 'platform';
  platform: string;
}

interface ProductPick {
  modelId: string;
  romram: string;
  skuIds?: string[];
}

interface StoredPlatformCompareState {
  cc: string;
  industry: string;
  picked: ProductPick | null;
  shops: ShopLine[];
  hiddenIds: string[];
}

const isStoredPlatformCompareState = (v: unknown): v is StoredPlatformCompareState | null => {
  if (v === null) return true;
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.cc === 'string' &&
    typeof o.industry === 'string' &&
    Array.isArray(o.shops) &&
    Array.isArray(o.hiddenIds)
  );
};

function readPlatformCompareUrlSeed(cc: string): {
  hasUrlSeed: boolean;
  picked: ProductPick | null;
  shops: ShopLine[] | null;
  hiddenIds: Set<string> | null;
} {
  if (typeof window === 'undefined') {
    return { hasUrlSeed: false, picked: null, shops: null, hiddenIds: null };
  }
  try {
    const q = new URLSearchParams(window.location.search);
    const rawPcp = q.get('pcp');
    const rawPcs = q.get('pcs');
    const rawPch = q.get('pch');
    const hasUrlSeed = rawPcp != null || rawPcs != null || rawPch != null;
    let picked: ProductPick | null = null;
    if (rawPcp) {
      const sep = rawPcp.indexOf('~');
      if (sep > 0) {
        picked = { modelId: rawPcp.slice(0, sep), romram: rawPcp.slice(sep + 1) };
      } else {
        picked = { modelId: rawPcp, romram: '—' };
      }
    }
    const validPlatforms = new Set(defaultShopsOf(cc).map((s) => s.platform));
    let shops: ShopLine[] | null = null;
    if (rawPcs != null) {
      if (rawPcs === '_' || rawPcs.trim() === '') {
        shops = [];
      } else {
        const parsed = rawPcs
          .split(',')
          .map((s) => s.trim())
          .filter((pf) => pf.length > 0 && (validPlatforms.size === 0 || validPlatforms.has(pf)));
        const uniq = [...new Set(parsed)];
        shops = uniq.map((pf) => ({ id: `pf:${pf}`, kind: 'platform' as const, platform: pf }));
      }
    }
    let hiddenIds: Set<string> | null = null;
    if (rawPch != null) {
      const ids = rawPch
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((pf) => (pf.startsWith('pf:') ? pf : `pf:${pf}`));
      hiddenIds = new Set(ids);
    }
    return { hasUrlSeed, picked, shops, hiddenIds };
  } catch {
    return { hasUrlSeed: false, picked: null, shops: null, hiddenIds: null };
  }
}

const normRom = (s: string): string => s.replace(/\s+/g, '');

function defaultShopsOf(cc: string): ShopLine[] {
  const set = new Set<string>();
  for (const c of dimChannel) if (c.country_code === cc) set.add(c.platform);
  return [...set].map((pf) => ({ id: `pf:${pf}`, kind: 'platform' as const, platform: pf }));
}

function shopLabelOf(sh: ShopLine): string {
  return sh.platform;
}

function shopQueryOf(sh: ShopLine): SkuGroupQuery['platform'] {
  return { platforms: [sh.platform], shopIds: [] };
}

/** chip 当前口径（chip 行尾改选入口的高亮依据，与 shopQueryOf 同构） */
function chipQueryOf(sh: ShopLine): PlatformSelection {
  return { platforms: [sh.platform], shopIds: [] };
}

// ---------------- ① 已选产品切换（只在顶部筛选器的产品之间换） ----------------

const samePick = (a: SelectedProductPick, b: SelectedProductPick): boolean =>
  sameSelectedProduct(a, b);

function variantBadgeOf(value: SelectedProductPick): string | null {
  if (!value.skuIds?.length) return null;
  const skuSet = new Set(value.skuIds);
  const colors = dimProduct
    .filter((p) => skuSet.has(p.sku_id) && p.color && p.color !== '—')
    .map((p) => p.color);
  const uniq = [...new Set(colors)];
  return uniq.length > 0 ? uniq.join(' + ') : null;
}

function ProductIdentity({ value, showVariant }: { value: SelectedProductPick; showVariant?: boolean }) {
  const cfg = configTextOf(value.romram);
  const variant = showVariant ? variantBadgeOf(value) : null;
  return (
    <>
      <BrandDot brand={brandOfModel(value.modelId)} />
      <span style={{ fontSize: 12, color: color.mute, whiteSpace: 'nowrap' }}>{brandLabelOf(brandOfModel(value.modelId))}</span>
      <span style={{ fontSize: fontSize.bodySm, fontWeight: 600, color: color.ink, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {modelNameWithoutBrand(brandOfModel(value.modelId), modelNameOf(value.modelId))}
      </span>
      {cfg && (
        <span style={{ fontSize: 10, lineHeight: '16px', padding: '0 6px', borderRadius: radius.pill, background: selectSoft, color: selectSoftInk, flexShrink: 0 }}>
          {value.romram}
        </span>
      )}
      {variant && (
        <span style={{ fontSize: 10, lineHeight: '16px', padding: '0 6px', borderRadius: radius.pill, background: color.canvasSoft, color: color.body, flexShrink: 0 }}>
          {variant}
        </span>
      )}
    </>
  );
}

function SelectedProductSwitch({
  options,
  value,
  onChange,
}: {
  options: SelectedProductPick[];
  value: SelectedProductPick | null;
  onChange: (p: SelectedProductPick) => void;
}) {
  const [open, setOpen] = useState(false);
  useTopEscClose(open, () => setOpen(false));
  if (options.length === 0 || !value) {
    return <span style={{ fontSize: fontSize.bodySm, color: color.mute }}>请先在上方选择产品</span>;
  }
  const canSwitch = options.length > 1;
  const hasVariantPeers = (target: SelectedProductPick): boolean =>
    options.filter((o) => o.modelId === target.modelId && normRom(o.romram) === normRom(target.romram)).length > 1;
  const face = (
    <span
      style={{
        height: 32,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '0 10px',
        borderRadius: radius.control,
        border: `1px solid ${open ? selectAccent : color.hairline}`,
        background: color.canvas,
        minWidth: 180,
        maxWidth: 420,
      }}
    >
      <ProductIdentity value={value} showVariant={hasVariantPeers(value)} />
      {canSwitch && <DownOutlined data-export-hide="true" style={{ marginLeft: 'auto', fontSize: 10, color: color.mute, flexShrink: 0 }} />}
    </span>
  );
  if (!canSwitch) return face;
  return (
    <Popover
      trigger="click"
      open={open}
      onOpenChange={setOpen}
      arrow={false}
      placement="bottomLeft"
      styles={{ body: { padding: 6, width: 'max-content', minWidth: 220, maxWidth: 440 } }}
      content={
        <div role="listbox" aria-label="已选产品" style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 320, overflowY: 'auto' }}>
          {options.map((opt) => {
            const on = samePick(opt, value);
            return (
              <button
                key={selectedProductKeyOf(opt)}
                type="button"
                role="option"
                aria-selected={on}
                onClick={() => {
                  onChange(opt);
                  setOpen(false);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  width: '100%',
                  minHeight: 32,
                  padding: '4px 8px',
                  border: 'none',
                  borderRadius: radius.control,
                  background: on ? selectSoft : 'transparent',
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                <ProductIdentity value={opt} showVariant={hasVariantPeers(opt)} />
              </button>
            );
          })}
        </div>
      }
    >
      <button
        type="button"
        aria-label={`对比产品：${[fullModelName(brandOfModel(value.modelId), modelNameOf(value.modelId)), configTextOf(value.romram)].filter(Boolean).join(' ')}，在已选产品间切换`}
        aria-haspopup="listbox"
        aria-expanded={open}
        title="在上方已选的产品间切换"
        style={{ padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }}
      >
        {face}
      </button>
    </Popover>
  );
}

// ---------------- ② 添加平台（平台单层：行尾 ＋/✓ 即加即撤、连点不关） ----------------

function AddShopPill({
  cc,
  shops,
  onToggle,
  onRestoreDefault,
}: {
  cc: string;
  shops: ShopLine[];
  onToggle: (line: ShopLine) => void;
  onRestoreDefault: () => void;
}) {
  const narrow = useNarrowViewport();
  const configVersion = useConfigVersion();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  useTopEscClose(open, () => {
    setOpen(false);
    setQuery('');
  });
  useEffect(() => {
    setQuery('');
  }, [cc, open]);

  const platforms = useMemo(() => searchPlatforms(cc, query), [cc, query, configVersion]);
  const defaults = useMemo(() => defaultShopsOf(cc), [cc, configVersion]);

  const has = (id: string): boolean => shops.some((s) => s.id === id);
  const addPillOf = (on: boolean): CSSProperties => ({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 3,
    height: 20,
    padding: '0 8px',
    borderRadius: radius.pill,
    fontSize: 11,
    fontWeight: 600,
    color: selectSoftInk,
    background: selectSoft,
    border: `1px solid ${on ? selectAccent : 'rgba(0, 112, 243, 0.35)'}`,
    cursor: 'pointer',
    flexShrink: 0,
  });
  // 行尾 ＋/✓ 胶囊宽（图标 11 + 左右 padding 16 + 边框 2）
  const addPillW = 29;

  const items: CascadeRowItem[] = platforms.map((p) => {
    const line: ShopLine = { id: `pf:${p}`, kind: 'platform', platform: p };
    const on = has(line.id);
    const toggle = (): void => onToggle(line);
    return {
      key: p,
      label: p,
      active: on,
      onLabelClick: toggle,
      trailing: (
        <button
          type="button"
          aria-label={`${on ? '移除' : '添加'}平台 ${p}`}
          title={on ? '点击移除该平台线' : '添加该平台线'}
          onClick={(e) => {
            e.stopPropagation();
            toggle();
          }}
          className="lpl-hit"
          style={{ position: 'relative', ...addPillOf(on) }}
        >
          {on ? <CheckOutlined style={{ fontSize: 11 }} /> : <PlusOutlined style={{ fontSize: 11 }} />}
        </button>
      ),
    };
  });
  const colWidth = autoColumnWidth(items, { extraW: addPillW + 6 + space.xs, min: 200, max: 380 });

  const isDefault = shops.length === defaults.length && defaults.every((d) => has(d.id));
  return (
    <Popover
      trigger="click"
      open={open}
      arrow={false}
      placement="bottomLeft"
      destroyOnHidden
      classNames={{ root: 'lpl-cascade-popover' }}
      styles={{ body: { padding: 0 } as const }}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
      content={
        <div style={narrow ? { width: 'min(420px, calc(100vw - 48px))', maxWidth: '100%' } : undefined}>
          <div style={{ padding: `8px ${space.md}px 6px`, borderBottom: `1px solid ${color.hairline}` }}>
            <Input
              allowClear
              size={narrow ? 'middle' : 'small'}
              prefix={<SearchOutlined style={{ color: color.mute }} />}
              placeholder="搜索平台"
              aria-label="搜索平台"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              style={{ width: '100%', height: narrow ? 44 : 24 }}
            />
          </div>
          {items.length > 0 ? (
            <CascadePanel open fill={narrow} rowHeight={narrow ? 44 : undefined} columns={[{ items, width: narrow ? undefined : colWidth }]} />
          ) : (
            <div role="status" style={{ display: 'flex', alignItems: 'center', gap: space.sm, padding: space.md, fontSize: fontSize.caption, color: color.mute }}>
              没有匹配的平台
              <button
                type="button"
                onClick={() => setQuery('')}
                style={{ display: 'inline-flex', alignItems: 'center', height: 20, padding: '0 6px', border: 'none', borderRadius: radius.control, background: 'transparent', color: color.link, fontSize: fontSize.caption, cursor: 'pointer' }}
              >
                清除搜索
              </button>
            </div>
          )}
          <div style={{ padding: `6px ${space.md}px`, borderTop: `1px solid ${color.hairline}` }}>
            <Button
              type="link"
              size={narrow ? 'middle' : 'small'}
              style={{ padding: 0, height: narrow ? 44 : 20, fontSize: 12 }}
              disabled={isDefault}
              aria-label="恢复默认"
              title="恢复为该国的全部平台"
              onClick={onRestoreDefault}
            >
              恢复默认
            </Button>
          </div>
        </div>
      }
    >
      <button
        type="button"
        aria-label="添加平台"
        title="添加平台对比线"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          height: 24,
          padding: '0 10px',
          borderRadius: radius.pill,
          fontSize: 12,
          fontWeight: 600,
          color: color.body,
          background: color.canvas,
          border: `1px dashed ${color.hairlineStrong}`,
          cursor: 'pointer',
          flexShrink: 0,
        }}
      >
        <PlusOutlined style={{ fontSize: 10 }} /> 添加平台
      </button>
    </Popover>
  );
}

// ---------------- ③ 次级视图主体 ----------------

export default function PlatformCompareView(props: {
  /** 药丸比价按钮带入的产品（页签主动进入 = null，进来自己选） */
  preset: ProductPick | null;
  buckets: Bucket[];
  win: { s: number; e: number };
  filterBounds: [number, number];
  adjusting: boolean;
  onWindowChange: (s: number, e: number) => void;
  onAdjusting: (v: boolean) => void;
  // 与主图共用的视图开关（页签切换不重置）
  sliderScale: number;
  onSliderScale: (v: number) => void;
  showYTicks: boolean;
  onShowYTicks: (v: boolean) => void;
  /** 价格档位带开关（第一百九十三轮，Eason）：与 Y 刻度线独立 */
  showTiers: boolean;
  onShowTiers: (v: boolean) => void;
  lineShape: LineShapeChoice;
  onLineShape: (v: LineShapeChoice) => void;
  /** 缺周沿用（2026-11-28 Eason）：与主图同一开关 */
  carrySingleGap: boolean;
  onCarryGapOn: (v: boolean) => void;
  labelMode: 'detail' | 'compact';
  onLabelMode: (v: 'detail' | 'compact') => void;
  tipMode: 'discount' | 'wow';
  onTipMode: (v: 'discount' | 'wow') => void;
  priceTypes: { discounted: boolean; rrp: boolean };
  onPriceTypeToggle: (key: 'discounted' | 'rrp', val: boolean) => void;
  promoBandsOn: boolean;
  onPromoBandsOn: (v: boolean) => void;
  offersOn: boolean;
  onOffersOn: (v: boolean) => void;
  changeThreshold: number | null;
  onChangeThreshold: (v: number | null) => void;
  /** 纠错模式（第 II 批放行：与主图共用右侧悬浮球控制） */
  fixMode?: boolean;
  onExitFixMode?: () => void;
  /** 外层已挂载统一 ChartToolRow（含视图切换 + ⚙ 设置）时传 false，关闭图内旧版重复工具行 */
  chrome?: boolean;
  /** 图下明细表 / F2 简报「图+表」「仅表」同步取数回调（仅暴露未隐藏的可见平台折线） */
  onPlatformWindow?: (
    groups: TableGroup[],
    buckets: DetailBucket[],
    meta: { productLabel: string; platforms: string[] },
  ) => void;
}) {
  const { state } = useFilters();
  const slotUi = useOptionalSlotUi();
  // 配置版本：配置保存后店铺线重算
  const configVersion = useConfigVersion();
  const { setPriceSubview, activeComparison } = useChartContent();
  const cc = state.countryCode;
  const industry = state.industry;

  const [storedPc, setStoredPc] = usePageViewState<StoredPlatformCompareState | null>(
    'dashboard.platformCompare',
    () => null,
    isStoredPlatformCompareState,
  );
  const urlSeed = useMemo(() => readPlatformCompareUrlSeed(cc), [cc]);
  const validStoredPc =
    storedPc && storedPc.cc === cc && storedPc.industry === industry ? storedPc : null;

  // 产品只在顶部已选清单里切换。手选优先；否则用进入时带入的主品；再否则清单里的主品。
  // 手选跨卸载与刷新保留（usePageViewState + URL pcp/pcs/pch 双通道同步）。
  const options = useMemo(() => selectedProductsOf(state.mains), [state.mains, configVersion]);
  const [picked, setPicked] = useState<ProductPick | null>(
    () => (urlSeed.hasUrlSeed ? urlSeed.picked : null) ?? validStoredPc?.picked ?? null,
  );
  const matchOption = (p: ProductPick | null): SelectedProductPick | undefined =>
    p ? options.find((o) => samePick(o, p)) : undefined;
  const product = matchOption(picked) ?? matchOption(props.preset) ?? preferredSelectedProduct(state.mains, options);
  const productKey = product ? selectedProductKeyOf(product) : '';

  // 平台多选：默认 = 该国全部平台；换国家重置（平台按国家各有一套），换产业重置已选单品；
  // 会话态 + URL 参数自动持久化与恢复。
  const [shops, setShops] = useState<ShopLine[]>(() => {
    if (urlSeed.shops != null) return urlSeed.shops;
    if (validStoredPc) return validStoredPc.shops;
    return defaultShopsOf(cc);
  });
  const [editId, setEditId] = useState<string | null>(null); // 正在改选的店铺 chip
  useTopEscClose(editId != null, () => setEditId(null));
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => {
    if (urlSeed.hiddenIds != null) return urlSeed.hiddenIds;
    if (validStoredPc) return new Set(validStoredPc.hiddenIds);
    return new Set();
  });

  useEffect(() => {
    const onCfgReset = (): void => {
      setStoredPc(null);
    };
    window.addEventListener(CONFIG_CHANGED_EVENT, onCfgReset);
    return () => window.removeEventListener(CONFIG_CHANGED_EVENT, onCfgReset);
  }, [setStoredPc]);

  const scopeSeenRef = useRef({ cc, industry });
  useEffect(() => {
    const prev = scopeSeenRef.current;
    if (prev.cc === cc && prev.industry === industry) return;
    scopeSeenRef.current = { cc, industry };
    setPicked(null);
    if (prev.cc !== cc) {
      setShops(defaultShopsOf(cc));
    }
    setEditId(null);
    setHiddenIds(new Set());
  }, [cc, industry]);

  const configSeenRef = useRef(configVersion);
  useEffect(() => {
    if (configSeenRef.current === configVersion) return;
    configSeenRef.current = configVersion;
    const valid = new Set(defaultShopsOf(cc).map((s) => s.id));
    setShops((prev) => {
      const kept = prev.filter((s) => valid.has(s.id));
      return kept.length > 0 ? kept : defaultShopsOf(cc);
    });
    setEditId(null);
  }, [cc, configVersion]);

  // 会话态（sessionStorage）+ 分享 URL 参数（pcp / pcs / pch）双向同步
  useEffect(() => {
    const activePick: ProductPick | null =
      picked ?? (product ? { modelId: product.modelId, romram: product.romram, skuIds: product.skuIds } : null);
    const nextStored: StoredPlatformCompareState = {
      cc,
      industry,
      picked: activePick,
      shops,
      hiddenIds: [...hiddenIds],
    };
    setStoredPc((prev) => {
      if (
        prev &&
        prev.cc === nextStored.cc &&
        prev.industry === nextStored.industry &&
        JSON.stringify(prev.picked) === JSON.stringify(nextStored.picked) &&
        JSON.stringify(prev.shops) === JSON.stringify(nextStored.shops) &&
        JSON.stringify(prev.hiddenIds) === JSON.stringify(nextStored.hiddenIds)
      ) {
        return prev;
      }
      return nextStored;
    });
    const defShops = defaultShopsOf(cc);
    const isDefShops =
      shops.length === defShops.length && shops.every((s, idx) => s.id === defShops[idx]?.id);
    const pcp = activePick ? `${activePick.modelId}~${activePick.romram}` : null;
    const pcs = isDefShops ? null : shops.length === 0 ? '_' : shops.map((s) => s.platform).join(',');
    const pch =
      hiddenIds.size > 0
        ? [...hiddenIds].map((id) => id.replace(/^pf:/, '')).join(',')
        : null;
    writeUrlPatch({ pcp, pcs, pch });
  }, [cc, industry, picked, product, shops, hiddenIds, setStoredPc]);

  const productSeenRef = useRef(productKey);
  useEffect(() => {
    if (productSeenRef.current === productKey) return;
    productSeenRef.current = productKey;
    setHiddenIds(new Set());
  }, [productKey]);

  const toggleShop = (line: ShopLine): void => {
    const exists = shops.some((s) => s.id === line.id);
    setShops((prev) => (prev.some((s) => s.id === line.id) ? prev.filter((s) => s.id !== line.id) : [...prev, line]));
    if (exists) {
      setHiddenIds((prev) => {
        if (!prev.has(line.id)) return prev;
        const next = new Set(prev);
        next.delete(line.id);
        return next;
      });
    }
  };
  const restoreDefault = (): void => {
    setShops(defaultShopsOf(cc));
    setHiddenIds(new Set());
  };
  const toggleHidden = (id: string): void =>
    setHiddenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  /** chip 行尾筛选图标改选：把该 chip 的线换成所选平台（原地替换，撞已有 chip 的去重；
   *  id 口径与「添加平台」一致：pf:）。浮层是平台单层，只会提交平台级口径 */
  const applyChipPick = (chip: ShopLine, sel: PlatformSelection | null): void => {
    const platform = sel?.platforms?.[0];
    if (!platform) return;
    const nextId = `pf:${platform}`;
    setShops((prev) => {
      const seen = new Set<string>();
      return prev
        .map((s) => (s.id === chip.id ? { id: nextId, kind: 'platform' as const, platform } : s))
        .filter((s) => (seen.has(s.id) ? false : (seen.add(s.id), true)));
    });
    setHiddenIds((prev) => {
      if (!prev.has(chip.id) && !prev.has(nextId)) return prev;
      const next = new Set(prev);
      next.delete(chip.id);
      next.delete(nextId);
      return next;
    });
  };

  // 全颜色 SKU 口径（§3.4）：未显式同时选定同一（型号 × 配置）的多个不同次要版本时，
  // 跨该国该（型号 × 配置）的全部颜色 SKU 取各平台各自最低在架价（wholeConfig = skuIds 传 []），
  // 解决「A 平台卖黑色、B 平台只卖白色」时锁定单色 SKU 导致 B 平台误判无数据的问题。
  const allColorSkuIds = useMemo<string[]>(() => {
    if (!product) return [];
    const matched = dimProduct
      .filter(
        (p) =>
          p.model_id === product.modelId &&
          normRom(p.romram) === normRom(product.romram) &&
          p.countries.includes(cc),
      )
      .map((p) => p.sku_id);
    if (matched.length > 0) return matched;
    if (product.skuIds?.length) {
      const fallback = product.skuIds.filter((sid) =>
        dimProduct.some((p) => p.sku_id === sid && p.countries.includes(cc)),
      );
      if (fallback.length > 0) return fallback;
    }
    const lowest = lowestPriceColorSku(product.modelId, product.romram, cc, state.currency);
    return lowest ? [lowest] : [];
  }, [product, cc, state.currency, configVersion]);

  const hasExplicitVariantPeer = useMemo<boolean>(() => {
    if (!product) return false;
    return (
      options.filter(
        (o) => o.modelId === product.modelId && normRom(o.romram) === normRom(product.romram),
      ).length > 1
    );
  }, [product, options]);

  const explicitVariantSkuIds = useMemo<string[]>(() => {
    if (!hasExplicitVariantPeer || !product?.skuIds?.length) return [];
    return product.skuIds.filter((sid) =>
      dimProduct.some((p) => p.sku_id === sid && p.countries.includes(cc)),
    );
  }, [hasExplicitVariantPeer, product, cc, configVersion]);

  const repSkuIds = useMemo<string[]>(
    () => (explicitVariantSkuIds.length > 0 ? explicitVariantSkuIds : allColorSkuIds),
    [explicitVariantSkuIds, allColorSkuIds],
  );

  // 每条店铺线一组：buildSeries 后覆写 key/名称/线色（同产品多线，品牌键/品牌色会撞）。
  // 第一百八十五轮（外部 UX 审计）：取数异常 ≠ 空态——failed 标记随结果上交，
  // 渲染层改显「数据加载异常」，不再静默伪装成「暂无数据」
  const shopSeriesRes = useMemo<{ series: Series[]; failed: boolean }>(() => {
    if (!product || !repSkuIds.length || shops.length === 0) return { series: [], failed: false };
    const [dataStart, dataEnd] = dataBucketRange(state.granularity);
    // 整配置多平台比价传空 skuIds 触发 resolveGroup wholeConfig（各平台独立在全颜色中取最低价），显式区分多变体时才锁特定 SKU
    const querySkuIds = explicitVariantSkuIds.length > 0 ? explicitVariantSkuIds : [];
    const groups = shops.map(
      (sh): SkuGroupQuery => ({
        modelId: product.modelId,
        romram: product.romram,
        skuIds: querySkuIds,
        isOwn: false,
        platform: shopQueryOf(sh),
      }),
    );
    let built: Series[] = [];
    let failed = false;
    try {
      built = buildSeries({
        groups,
        granularity: state.granularity,
        startBucket: dataStart,
        endBucket: dataEnd,
        currency: state.currency,
        agg: state.agg,
        scope: { countryCode: cc, industry: state.industry },
      });
    } catch {
      failed = true;
    }
    if (!failed && built.length !== shops.length) return { series: [], failed: false };
    return {
      series: built.map((s, i) => ({
        ...s,
        skuIds: s.skuIds?.length ? s.skuIds : repSkuIds,
        key: shops[i].id,
        label: shopLabelOf(shops[i]),
        color: platformColorOf(i),
      })),
      failed,
    };
  }, [product, repSkuIds, explicitVariantSkuIds, shops, state.granularity, state.currency, state.agg, cc, state.industry, configVersion]);
  const shopSeries = shopSeriesRes.series;

  // 窗口切片 + 边缘续接标记（复用 sliceSeriesWindow，保留窗口边缘单周缺口沿用价）
  const winSeries = useMemo<Series[]>(
    () => sliceSeriesWindow(shopSeries, props.win.s, props.win.e),
    [shopSeries, props.win.s, props.win.e],
  );
  const shownSeries = useMemo(() => winSeries.filter((s) => !hiddenIds.has(s.key)), [winSeries, hiddenIds]);

  // Y 轴自适应（与主图同参：刷选拖动中冻结 + 步长滞回）
  const scaleRef = useRef<YScale | null>(null);
  const yCfg = useMemo(() => {
    if (props.adjusting && scaleRef.current) return scaleRef.current;
    return computeYAxis({
      series: shownSeries,
      priceTypes: state.priceTypes,
      sliderScale: props.sliderScale,
      allowBreak: false,
      perUsd: perUsdOf(state.currency),
      prev: scaleRef.current,
    });
  }, [shownSeries, state.priceTypes, props.sliderScale, props.adjusting, state.currency]);
  useEffect(() => {
    if (!(props.adjusting && scaleRef.current)) scaleRef.current = yCfg;
  }, [yCfg, props.adjusting]);

  // 大促档期底色：按所选店铺线的平台并集过滤促销日历（与主图 scopedPromos 同参）
  const scopedPromos = useMemo(() => {
    const lower = new Set(shops.map((s) => s.platform.toLowerCase().replace(/[^a-z0-9]/g, '')));
    return dimPromo.filter(
      (p) => p.country_code === cc
        && (p.platforms == null || p.platforms.some((pl) => lower.has(pl.toLowerCase().replace(/[^a-z0-9]/g, '')))),
    );
  }, [shops, cc, configVersion]);
  const winBuckets = useMemo(() => props.buckets.slice(props.win.s, props.win.e + 1), [props.buckets, props.win.s, props.win.e]);
  const pendingHistory = usePendingHistory(winBuckets[0]?.id);
  const promoBands = useMemo<PromoBand[]>(
    () => (props.promoBandsOn ? buildPromoBands({ promos: scopedPromos, spans: bucketSpans(state.granularity, winBuckets) }) : []),
    [props.promoBandsOn, scopedPromos, state.granularity, winBuckets],
  );

  // chip 悬停/改选中 = 图上高亮该线（与主图例药丸同语义；弹层开着时该线保持高亮）
  const [hoverKey, setHoverKey] = useState<string | null>(null);

  const carryEffective =
    state.granularity === 'week' && state.priceTypes.discounted && props.carrySingleGap;
  const gridLeft = estGridLeft(state.currency, props.showYTicks, props.showTiers);
  const latestOf = (s: Series): number | null => {
    for (let i = s.points.length - 1; i >= 0; i--) {
      const pt = s.points[i];
      const v = pt ? primaryPriceOf(pt, state.priceTypes) : null;
      if (v != null) return v;
      if (carryEffective) {
        const held = carriedPriceAt(s.points, i);
        if (held != null) return held;
      }
    }
    return null;
  };
  const seriesById = useMemo(() => new Map(winSeries.map((s) => [s.key, s])), [winSeries]);
  const prodTitle = useMemo(
    () =>
      product
        ? [fullModelName(brandOfModel(product.modelId), modelNameOf(product.modelId)), configTextOf(product.romram)]
            .filter(Boolean)
            .join(' ')
        : '',
    [product],
  );
  const detailBuckets = useMemo<DetailBucket[]>(
    () =>
      winBuckets.map((b, i) => ({
        id: b.id,
        xLabel: b.xLabel,
        anchorDate:
          (winSeries[0] ?? shopSeries[0])?.points[i]?.anchorDate ??
          bucketAnchorDate(state.granularity, b.id) ??
          '',
      })),
    [winBuckets, winSeries, shopSeries, state.granularity],
  );
  useEffect(() => {
    if (!activeComparison) return;
    activeComparison.current = { productLabel: prodTitle, platforms: shops.map(shopLabelOf) };
    return () => { activeComparison.current = null; };
  }, [activeComparison, prodTitle, shops]);
  const onPlatformWindowRef = useRef(props.onPlatformWindow);
  onPlatformWindowRef.current = props.onPlatformWindow;
  useLayoutEffect(() => {
    const cb = onPlatformWindowRef.current;
    if (!cb) return;
    if (!product || detailBuckets.length === 0) {
      cb([], [], { productLabel: '', platforms: [] });
      return;
    }
    const groups: TableGroup[] = [
      {
        id: `platform-compare:${productKey}`,
        label: prodTitle ? `${prodTitle} · 多平台价格对比` : '多平台价格对比',
        mainKey: null,
        series: shownSeries,
        buckets: detailBuckets,
      },
    ];
    cb(groups, detailBuckets, {
      productLabel: prodTitle,
      platforms: shownSeries.map((s) => s.label),
    });
  }, [product, productKey, prodTitle, shownSeries, detailBuckets]);

  const openPickerForEmpty = (): void => {
    slotUi?.onOpenChange(true);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('lpl:picker-control', { detail: { open: true, startCreate: true } }),
      );
    }
  };

  const leavePlatformView = (): void => {
    writeUrlPatch({ pcp: null, pcs: null, pch: null });
    setPriceSubview('products');
  };

  // 空态/异常提示（第一百八十五轮：取数异常优先于全部空态文案）
  const emptyHint = shopSeriesRes.failed
    ? LOAD_ERROR_HINT
    : !product
      ? '尚未选择分析产品，点击上方「产业与产品」选择产品开始分析'
      : shops.length === 0
        ? '点击「＋ 添加平台」选择要对比的平台'
        : winSeries.length === 0
          ? '该产品在所选平台暂无价格数据'
          : shownSeries.length === 0
            ? '已选产品折线均已隐藏，点击上方平台标签恢复显示'
            : undefined;
  const emptyAction =
    !shopSeriesRes.failed && !product ? (
      <Button
        type="primary"
        size="small"
        data-testid="empty-select-product-btn"
        onClick={openPickerForEmpty}
      >
        选择产品
      </Button>
    ) : undefined;

  return (
    <div className="lpl-fade-in">
      {/* ① 单产品标题/切换器 + ② 平台图例药丸（截图导出时仅隐藏下拉箭头/筛选编辑/移除/添加/返回等交互Chrome，保留只读标题与可见平台图例） */}
      <div
        data-testid="platform-compare-header"
        data-export-hide={!product ? 'true' : undefined}
        style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}
      >
        {product ? (
          <>
            <span data-export-hide="true" style={{ fontSize: 12, color: color.mute, flexShrink: 0 }}>产品</span>
            <SelectedProductSwitch options={options} value={product} onChange={setPicked} />
            <span
              data-testid="platform-compare-subtitle"
              style={{ fontSize: 12, fontWeight: 600, color: color.mute, whiteSpace: 'nowrap', flexShrink: 0 }}
            >
              · 多平台价格对比
            </span>
            <span aria-hidden style={{ width: 1, height: 20, background: color.hairline, flexShrink: 0 }} />
            <div style={{ flex: '1 1 280px', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
              {shops.map((sh, i) => {
                const off = hiddenIds.has(sh.id);
                const line = seriesById.get(sh.id);
                const latest = line ? latestOf(line) : null;
                const hasData = shopSeries.some(
                  (s) =>
                    s.key === sh.id &&
                    s.points.some(
                      (p, pi) =>
                        primaryPriceOf(p, state.priceTypes) != null ||
                        (carryEffective && carriedPriceAt(s.points, pi) != null),
                    ),
                );
                return (
                  <span
                    key={sh.id}
                    role="button"
                    tabIndex={0}
                    data-export-hide={off ? 'true' : undefined}
                    aria-pressed={off}
                    aria-label={`取数平台：${shopLabelOf(sh)}，点击隐藏/恢复折线`}
                    title={off ? '点击恢复显示该平台折线' : '点击隐藏该平台折线'}
                    onMouseEnter={() => setHoverKey(sh.id)}
                    onMouseLeave={() => setHoverKey(null)}
                    onFocus={() => setHoverKey(sh.id)}
                    onBlur={() => setHoverKey(null)}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        toggleHidden(sh.id);
                      }
                    }}
                    onClick={() => toggleHidden(sh.id)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      height: 24,
                      padding: '0 6px 0 9px',
                      borderRadius: radius.pill,
                      fontSize: 12,
                      whiteSpace: 'nowrap',
                      cursor: 'pointer',
                      opacity: off ? 0.45 : undefined,
                      background: color.canvas,
                      border: `1px ${off ? 'dashed' : 'solid'} ${off ? color.hairlineStrong : color.hairline}`,
                      color: off || !hasData || latest == null ? color.mute : color.body,
                    }}
                  >
                    <i aria-hidden style={{ width: 12, height: 3, borderRadius: 2, background: platformColorOf(i), flexShrink: 0 }} />
                    <span style={{ maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis' }}>{shopLabelOf(sh)}</span>
                    {!hasData || latest == null ? (
                      <span style={{ fontSize: 11, color: color.mute }}>无数据</span>
                    ) : (
                      <span className="tnum" style={{ fontWeight: 600, color: off ? color.mute : color.ink }}>
                        · {formatPrice(latest, state.currency)}
                      </span>
                    )}
                    <span data-export-hide="true" aria-hidden style={{ width: 1, height: 12, background: color.hairline, flexShrink: 0 }} />
                    <span data-export-hide="true" onClick={(e) => e.stopPropagation()} style={{ display: 'inline-flex' }}>
                      <Popover
                        trigger="click"
                        open={editId === sh.id}
                        onOpenChange={(o) => setEditId(o ? sh.id : null)}
                        arrow={false}
                        placement="bottomLeft"
                        destroyOnHidden
                        classNames={{ root: 'lpl-cascade-popover' }}
                        styles={{ body: { padding: 0 } as const }}
                        content={
                          <ChannelSelectPopover
                            cc={cc}
                            skuIds={repSkuIds}
                            current={chipQueryOf(sh)}
                            onPick={(sel) => {
                              applyChipPick(sh, sel);
                              setEditId(null);
                            }}
                          />
                        }
                      >
                        <button
                          type="button"
                          aria-label={`改选平台：${shopLabelOf(sh)}`}
                          title="改选该线的平台"
                          className="lpl-hit"
                          style={{
                            position: 'relative',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            width: 18,
                            height: 18,
                            borderRadius: radius.pill,
                            color: color.mute,
                            cursor: 'pointer',
                            flexShrink: 0,
                          }}
                        >
                          <FilterOutlined style={{ fontSize: 11 }} />
                        </button>
                      </Popover>
                    </span>
                    <span data-export-hide="true" onClick={(e) => e.stopPropagation()} style={{ display: 'inline-flex' }}>
                      <DeleteX label={`移除 ${shopLabelOf(sh)}`} size={10} onClick={() => toggleShop(sh)} />
                    </span>
                  </span>
                );
              })}
              <span data-export-hide="true" style={{ display: 'inline-flex' }}>
                <AddShopPill cc={cc} shops={shops} onToggle={toggleShop} onRestoreDefault={restoreDefault} />
              </span>
            </div>
          </>
        ) : (
          <span style={{ fontSize: fontSize.bodySm, fontWeight: 600, color: color.ink }}>多平台价格对比</span>
        )}
        {/* 返回入口（189 定版）：按钮态显著可辨认，保留精确文案 */}
        <span data-export-hide="true" style={{ marginLeft: 'auto', alignSelf: 'flex-start', height: 32, flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="lpl-text-entry"
            title="回到多产品对比（多产品 × 主品基准）"
            onClick={leavePlatformView}
            style={{
              border: `1px solid ${color.hairline}`,
              borderRadius: radius.control,
              background: color.canvas,
              font: 'inherit',
              fontSize: 12,
              fontWeight: 500,
              color: color.ink,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              padding: '4px 10px',
              lineHeight: '20px',
            }}
          >
            ← 返回多产品对比
          </button>
        </span>
      </div>

      {/* ③ 图表 = 主界面完全同款（工具行随 Chart chrome 渲染，开关与主图共用） */}
      <Chart
        chrome={props.chrome}
        series={shownSeries}
        granularity={state.granularity}
        currency={state.currency}
        priceTypes={state.priceTypes}
        gridLeft={gridLeft}
        gridTop={props.chrome === false ? 24 : 48}
        showXLabels
        hideNamePills
        legendHoverKey={hoverKey ?? editId}
        showYTicks={props.showYTicks}
        onShowYTicks={props.onShowYTicks}
        showTiers={props.showTiers}
        onShowTiers={props.onShowTiers}
        windowKey={`pfcmp:${props.win.s}:${props.win.e}`}
        yScale={yCfg}
        sliderScale={props.sliderScale}
        onSliderScale={props.onSliderScale}
        lineShape={props.lineShape}
        onLineShape={props.onLineShape}
        carrySingleGap={props.carrySingleGap}
        onCarryGapOn={props.onCarryGapOn}
        labelMode={props.labelMode}
        onLabelMode={props.onLabelMode}
        tipMode={props.tipMode}
        onTipMode={props.onTipMode}
        promoBandsOn={props.promoBandsOn}
        onPromoBandsOn={props.onPromoBandsOn}
        promoBands={promoBands}
        changeThreshold={props.changeThreshold}
        onPriceTypeToggle={props.onPriceTypeToggle}
        offersOn={props.offersOn}
        onOffersOn={props.onOffersOn}
        // 促销徽章与主图同条件（2026-11-29 审计修复 P2-25：此前从不传，⋯ 里勾上后这个视图里不出现）
        enableOffer={state.granularity === 'week' && props.offersOn}
        onChangeThreshold={props.onChangeThreshold}
        fixMode={props.fixMode}
        onExitFixMode={props.onExitFixMode}
        onFixPointClick={(seriesKey, bucketId, ptInfo) => {
          if (!product) return;
          const shop = shops.find((sh) => sh.id === seriesKey);
          const s = seriesById.get(seriesKey);
          const pt = s?.points.find((p) => p.bucketId === bucketId);
          navigateToFixHref(
            fixHrefOf(
              {
                seriesKey,
                skuId: ptInfo?.skuId ?? pt?.candSkuId ?? s?.skuIds[0] ?? null,
                brand: brandOfModel(product.modelId),
                platform: ptInfo?.platform ?? pt?.platform ?? shop?.platform ?? null,
                config: configTextOf(product.romram) || null,
                rowId: ptInfo?.rowId ?? pt?.rowId ?? null,
                bucketId,
              },
              cc,
              state.granularity,
            ),
          );
        }}
        emptyHint={emptyHint}
        emptyAction={emptyAction}
      />
      {/* 查看窗口毛刷：与主图共用同一窗口（页签切换不重置）。语义 = 查看窗口（只改图上
          显示的时间段，不动筛选范围）——与主图合并态的筛选范围编辑器外观相同，文案按
          semantics 区分（2026-11-29 审计修复 P2-28） */}
      {props.buckets.length > 0 && winSeries.length > 0 && (
        // 2026-12-03 Eason「时间轴的调整在所有模式下都生效」：与主图同一条 SplitTimeTrack，
        // 左右缘对齐绘图区；语义仍是查看窗口（TRACK_LABELS.window）
        <div data-export-hide="true" style={{ margin: `0 ${GRID.right}px 6px ${gridLeft}px` }}>
          <SplitTimeTrack
            ids={props.buckets.map((b) => b.id)}
            lo={0}
            hi={Math.max(0, props.buckets.length - 1)}
            s={props.win.s}
            e={props.win.e}
            granularity={state.granularity}
            onChange={props.onWindowChange}
            onAdjusting={props.onAdjusting}
            labels={TRACK_LABELS.window}
          />
        </div>
      )}
      {!pendingHistory && shownSeries.length > 0 && winBuckets.length > 0 && (() => {
        const curCode = curCodeOf(state.currency);
        const rrpOnly = !state.priceTypes.discounted && state.priceTypes.rrp;
        const showBoth = state.priceTypes.discounted && state.priceTypes.rrp;
        const colHeaders = winBuckets.map((b, ri) => {
          const prev = ri > 0 ? winBuckets[ri - 1].id : null;
          const spansMultiYear = state.granularity === 'week' && winBuckets.length >= 2 && winBuckets[0].id.slice(0, 4) !== winBuckets[winBuckets.length - 1].id.slice(0, 4);
          const showYear = state.granularity === 'week' && ((prev != null && b.id.slice(0, 4) !== prev.slice(0, 4)) || Number(b.id.slice(4)) === 1 || (ri === 0 && spansMultiYear));
          return {
            top: state.granularity === 'week' ? rangeBucketLabel('week', b.id, showYear) : bucketDateText(state.granularity, b.xLabel),
            sub: state.granularity === 'week' ? bucketDateText('week', b.xLabel) : '',
            full: state.granularity === 'week' ? `${rangeBucketLabel('week', b.id, true)} · ${bucketDateText('week', b.xLabel)}` : bucketDateText(state.granularity, b.xLabel),
          };
        });
        const effDiscPriceOf = (s: Series, idx: number): { val: number | null; carried: boolean } => {
          const pt = s.points[idx];
          if (pt?.price != null) return { val: pt.price, carried: false };
          if (carryEffective) {
            const held = carriedPriceAt(s.points, idx);
            if (held != null) return { val: held, carried: true };
          }
          return { val: null, carried: false };
        };
        const onExportPlatform = (): void => {
          const isWeek = state.granularity === 'week';
          const gran = isWeek ? '周' : state.granularity === 'month' ? '月' : '季';
          const numOrDash = (v: number | null | undefined): XlsxCell => (v == null || !Number.isFinite(v) ? '—' : { v, f: 'num' });
          const headerRows = isWeek ? 2 : 1;
          const rows: XlsxCell[][] = isWeek
            ? [
                ['平台', '价格类型', ...winBuckets.map((b) => rangeBucketLabel('week', b.id, true))],
                ['', '', ...winBuckets.map((b) => bucketDateText('week', b.xLabel))],
              ]
            : [['平台', '价格类型', ...colHeaders.map((h) => h.full)]];
          for (const s of shownSeries) {
            if (state.priceTypes.discounted) {
              rows.push([
                s.label,
                `折后价（${curCode}）`,
                ...s.points.map((_, ci) => numOrDash(effDiscPriceOf(s, ci).val)),
              ]);
            }
            if (state.priceTypes.rrp) {
              rows.push([s.label, `RRP（${curCode}）`, ...s.points.map((pt) => numOrDash(pt.rrp))]);
            }
          }
          const stamps = winBuckets.map((b) => (isWeek ? rangeBucketLabel('week', b.id, true) : bucketDateText(state.granularity, b.xLabel)));
          const fileName = `多平台对比-${prodTitle || '产品'}-${cc}-${gran}-${stamps[0]}_${stamps[stamps.length - 1]}.xlsx`;
          downloadXlsx(
            [{
              name: '平台价格对比',
              rows,
              widths: [22, 16, ...winBuckets.map(() => 14)],
              headerRows,
              ...(isWeek ? { merges: [{ s: { r: 0, c: 0 }, e: { r: 1, c: 0 } }, { s: { r: 0, c: 1 }, e: { r: 1, c: 1 } }] } : {}),
            }],
            fileName,
          );
          trackAnalyticsEvent({ type: 'export', page: 'dashboard', country: cc, detail: fileName });
        };
        return (
          <div data-testid="platform-compare-table" data-export-hide="true" style={{ marginTop: 14, paddingTop: 12, borderTop: `1px solid ${color.hairline}` }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13, fontWeight: 600, color: color.ink }}>平台价格明细（{curCode}）</span>
              {prodTitle && <span style={{ fontSize: 12, color: color.mute }}>{prodTitle}</span>}
              <Button size="small" icon={<DownloadOutlined />} onClick={onExportPlatform} data-testid="export-platform-xlsx" style={{ marginLeft: 'auto' }}>
                导出 Excel
              </Button>
            </div>
            <div style={{ overflowX: 'auto', border: `1px solid ${color.hairline}`, borderRadius: radius.control }}>
              <div
                role="table"
                aria-label="多平台价格明细"
                style={{
                  display: 'grid',
                  gridTemplateColumns: `150px repeat(${winBuckets.length}, minmax(88px, 1fr))`,
                  minWidth: 150 + winBuckets.length * 88,
                }}
              >
                <div
                  role="columnheader"
                  style={{
                    position: 'sticky',
                    left: 0,
                    zIndex: 2,
                    background: color.canvas,
                    padding: '6px 10px',
                    borderBottom: `1px solid ${color.hairlineStrong}`,
                    fontSize: 11,
                    color: color.mute,
                    display: 'flex',
                    alignItems: 'center',
                  }}
                >
                  平台 · {curCode}
                </div>
                {colHeaders.map((h, ci) => {
                  const isLatest = ci === colHeaders.length - 1;
                  return (
                    <div
                      key={winBuckets[ci].id}
                      role="columnheader"
                      title={h.full}
                      className="tnum"
                      style={{
                        padding: '5px 8px',
                        borderLeft: `1px solid ${isLatest ? 'rgba(0, 112, 243, 0.18)' : color.hairline}`,
                        borderBottom: isLatest ? `2px solid ${selectAccent}` : `1px solid ${color.hairlineStrong}`,
                        background: isLatest ? selectSoft : color.canvas,
                        textAlign: 'center',
                        fontSize: 11,
                        lineHeight: '14px',
                        color: isLatest ? color.ink : color.body,
                        fontWeight: isLatest ? 600 : 500,
                      }}
                    >
                      <div>{h.top}</div>
                      {h.sub && <div style={{ color: isLatest ? selectSoftInk : color.mute, fontWeight: 400 }}>{h.sub}</div>}
                    </div>
                  );
                })}
                {shownSeries.map((s) => (
                  <div key={`pft-${s.key}`} role="row" className="lpl-tt-row" style={{ display: 'contents' }}>
                    <div
                      role="rowheader"
                      title={s.label}
                      style={{
                        position: 'sticky',
                        left: 0,
                        zIndex: 1,
                        background: color.canvas,
                        padding: '6px 10px',
                        borderBottom: `1px solid ${color.hairline}`,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        minWidth: 0,
                      }}
                    >
                      <i aria-hidden style={{ width: 10, height: 3, borderRadius: 2, background: s.color, flexShrink: 0 }} />
                      <span style={{ fontSize: 12, fontWeight: 600, color: color.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.label}</span>
                    </div>
                    {winBuckets.map((bk, ci) => {
                      const pt = s.points[ci];
                      const discInfo = effDiscPriceOf(s, ci);
                      const primary = rrpOnly ? pt?.rrp ?? null : discInfo.val;
                      const isCarried = !rrpOnly && discInfo.carried;
                      const isLatest = ci === winBuckets.length - 1;
                      return (
                        <div
                          key={`pft-${s.key}-${bk.id}`}
                          role="cell"
                          className="tnum"
                          data-carried={isCarried ? 'true' : undefined}
                          title={isCarried ? '缺周沿用上一周折后价' : undefined}
                          style={{
                            padding: '6px 8px',
                            borderLeft: `1px solid ${isLatest ? 'rgba(0, 112, 243, 0.14)' : color.hairline}`,
                            borderBottom: `1px solid ${color.hairline}`,
                            background: isLatest ? color.canvasSoft : color.canvas,
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'flex-end',
                            justifyContent: 'center',
                            fontSize: 12,
                            color: primary != null ? (isCarried ? color.mute : color.ink) : color.hairlineStrong,
                            fontWeight: primary != null ? (isCarried ? 500 : 600) : 400,
                          }}
                        >
                          <span>
                            {primary != null ? moneyPlain(primary, state.currency) : '—'}
                            {isCarried && <span style={{ fontSize: 10, fontWeight: 400, marginLeft: 3 }}>沿用</span>}
                          </span>
                          {showBoth && pt?.rrp != null && (
                            <span style={{ fontSize: 10, fontWeight: 400, color: color.mute }}>RRP {moneyPlain(pt.rrp, state.currency)}</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
