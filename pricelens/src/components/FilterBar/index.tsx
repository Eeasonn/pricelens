import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { App, ConfigProvider, Tooltip } from 'antd';
import type { ThemeConfig } from 'antd';
import { DownOutlined } from '@ant-design/icons';
import { color, radius, selectAccent, selectSoft, selectSoftInk, shadow, space } from '../../theme/tokens';
import PlatformSelect from './PlatformSelect';
import CurrencyBox from './CurrencyBox';
import ScopeFields from './ScopeFields';
import TimeBox from './TimeBox';
import GranularityBox from './GranularityBox';
import { ProductPickerFlyout } from '../../surfaces/ProductPickerEntry';
import { subscribeCountryFallbackNotice, useFilters } from '../../state/FiltersContext';
import { subscribeMarketLoad } from '../../data/pagesNavigation';
import { useSlotUi } from '../ProductPicker/slotUi';
import { brandOfModel, configTextOf, modelNameOf } from '../ProductCascader/tree';
import BrandDot, { brandLabelOf, modelNameWithoutBrand } from '../BrandMark';
import { EMPTY_MAIN_LABEL } from '../../state/mainSelection';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import { groupDisplayName, groupItemsOf } from '../ProductPicker/groupSplit';
import type { MainProduct } from '../../state/filtersTypes';

/** Shared compact control theme (also imported by chart toolbars and product picker). */
export const filterBarTheme: ThemeConfig = {
  token: { colorPrimary: selectAccent, controlHeight: 30, controlHeightSM: 24, fontSize: 13, fontSizeSM: 12 },
  components: {
    Button: { colorPrimary: color.ink },
    Segmented: { itemSelectedBg: selectSoft, itemSelectedColor: selectSoftInk },
    Select: { optionSelectedBg: selectSoft, optionSelectedColor: selectSoftInk },
    Cascader: { optionSelectedBg: selectSoft, optionSelectedColor: selectSoftInk },
  },
};

/** 顶部全局筛选条统一 32px 控件高度基线（国家 / 产业与产品 / 平台 / 币种 / 粒度 / 最晚时间整齐同高） */
export const FILTER_BAR_CONTROL_H = 32;

export const filterBarRowTheme: ThemeConfig = {
  ...filterBarTheme,
  token: { ...filterBarTheme.token, controlHeight: FILTER_BAR_CONTROL_H, controlHeightSM: 24 },
};

// ---------------- 统一产品选择入口（产品对摘要） ----------------

/** 型号 + 配置（无配置层级的产品 romram '—' 不带配置段）：悬停全量摘要用（入口上的可见文字
 *  2026-12-04 Eason 起「不要带规格」，只写型号） */
const withConfigLabel = (modelId: string, romram: string): string => {
  const cfg = configTextOf(romram);
  return cfg ? `${modelNameOf(modelId)}（${cfg}）` : modelNameOf(modelId);
};

/** 悬停全量摘要：每组一行「第 N 组：主品（配置） vs 对比 a（配置）、b（配置）」 */
const groupSummaryLine = (m: MainProduct, i: number): string => {
  const withConfig = withConfigLabel;
  const mainPart = m.main
    ? withConfig(m.main.modelId, m.main.romram)
    : EMPTY_MAIN_LABEL;
  const compPart = m.compares.length
    ? `对比 ${m.compares.map((c) => withConfig(c.modelId, c.romram)).join('、')}`
    : '无对比';
  return `第 ${i + 1} 组：${mainPart} vs ${compPart}`;
};

/** 「产业与产品」入口（2026-12-01 Figma 方案 A v3 F1）：触发器单行 36 高——
 *  产业（13/600）｜品牌色点 + 品牌（mute）+ 型号（13/500）+ vs N 款，与平台、币种等控件同高同基线。
 *  0 组：未选择产品 · 点此添加产品组；多组：各组主品型号串（超长省略；没有主品的组写「未选主分析产品」）。
 *  2026-12-04 Eason「上面这里显示的时候不要带规格」：入口上的可见文字只写到型号，配置只在悬停全量摘要里。 */
function ProductPickerEntry() {
  const { state } = useFilters();
  const { open, onOpenChange: setOpen } = useSlotUi();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const multiTextRef = useRef<HTMLSpanElement>(null);
  const countRef = useRef<HTMLSpanElement>(null);
  const [multiOverflow, setMultiOverflow] = useState(false);
  const mains = state.mains;
  const single = mains.length === 1 ? mains[0] : null;
  const industryLabel = INDUSTRY_LABELS[state.industry] ?? state.industry;
  const hoverTitle = mains.length
    ? [`${industryLabel} · 产品对标`, ...mains.map(groupSummaryLine)].join('\n')
    : `${industryLabel} · 尚未选择主分析产品与对比产品`;
  // 每组都如实列出：没有主品的组写「未选主分析产品」（2026-12-04 审计修复 D-15：此前没有主品的组被静默丢弃，
  //  全是空对时入口文字为空）
  const mainNames = mains.map((m) => (m.label?.trim() || (m.main ? modelNameWithoutBrand(brandOfModel(m.main.modelId), modelNameOf(m.main.modelId)) : EMPTY_MAIN_LABEL)));
  const multiSummary = mainNames.join('、');
  useLayoutEffect(() => {
    if (mains.length <= 1) {
      if (multiOverflow) setMultiOverflow(false);
      return;
    }
    const measure = (): void => {
      const el = multiTextRef.current;
      if (!el || !el.clientWidth) return;
      const badgeReserve = countRef.current ? countRef.current.offsetWidth + 8 : 0;
      const avail = el.clientWidth + badgeReserve;
      const next = el.scrollWidth > avail + 1;
      setMultiOverflow((prev) => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    if (buttonRef.current) ro.observe(buttonRef.current);
    return () => ro.disconnect();
  }, [mains.length, multiSummary, multiOverflow]);
  const ellipsis: CSSProperties = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
  return (
    <ProductPickerFlyout open={open} onOpenChange={setOpen}>
      <button
        type="button"
        aria-label="产业与产品"
        aria-haspopup="dialog"
        aria-controls={open ? 'product-picker-dropdown' : undefined}
        aria-expanded={open}
        title={hoverTitle}
        ref={buttonRef}
        data-testid="product-picker-entry"
        className="lpl-picker-entry-btn"
        onClick={() => setOpen(!open)}
        style={{ minHeight: FILTER_BAR_CONTROL_H, height: FILTER_BAR_CONTROL_H, display: 'flex', alignItems: 'center', gap: 8, padding: '0 12px', border: `1px solid ${open ? color.ink : color.hairline}`, borderRadius: radius.control, background: color.canvas, cursor: 'pointer', minWidth: 240, maxWidth: '100%', width: '100%', flex: '1 1 auto', overflow: 'hidden', textAlign: 'left', font: 'inherit' }}
      >
        {/* 产业前缀：面板的全局范围开关在关闭态也要一眼可见 */}
        <span data-testid="entry-industry" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0, fontSize: 13, fontWeight: 600, color: color.ink }}>
          {industryLabel}
          <span aria-hidden style={{ width: 1, height: 14, background: color.hairline }} />
        </span>
        {mains.length === 0 ? (
          <span style={{ ...ellipsis, fontSize: 13, color: color.mute }}>未选择产品 · 点此添加产品组</span>
        ) : single ? (
          single.label?.trim() ? (
            <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden' }} data-testid="entry-single">
              <span style={{ ...ellipsis, fontSize: 13, fontWeight: 500, color: color.ink }}>{groupDisplayName(single)}</span>
              <span className="tnum" style={{ fontSize: 13, color: color.mute, flexShrink: 0 }}>{groupItemsOf(single).length} 款</span>
            </span>
          ) : single.main ? (
            <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden' }} data-testid="entry-single">
              <BrandDot brand={brandOfModel(single.main.modelId)} />
              <span style={{ ...ellipsis, flexShrink: 0, maxWidth: 96, fontSize: 13, color: color.mute }}>{brandLabelOf(brandOfModel(single.main.modelId))}</span>
              <span style={{ ...ellipsis, fontSize: 13, fontWeight: 500, color: color.ink }}>{modelNameWithoutBrand(brandOfModel(single.main.modelId), modelNameOf(single.main.modelId))}</span>
              <span className="tnum" style={{ fontSize: 13, color: single.compares.length ? color.body : color.mute, flexShrink: 0 }}>vs {single.compares.length} 款</span>
            </span>
          ) : (
            <span style={{ fontSize: 13, color: color.mute, whiteSpace: 'nowrap' }}>
              <span className="tnum" style={{ fontWeight: 600, color: color.body }}>对比 {single.compares.length} 款</span>
              <span> · {EMPTY_MAIN_LABEL}</span>
            </span>
          )
        ) : (
          // 多组：只列各组主产品名（Eason 2026-12-02 第六轮：「这里应该显示产品组主产品名称即可」——组数 / 色点 / 总款数平时隐藏）；
          // 实测超出省略时，右侧固定一枚「共 N 组」尾标让读者知道真实组数
          <>
            <span style={{ display: 'flex', alignItems: 'center', minWidth: 0, overflow: 'hidden' }} data-testid="entry-multi">
              <span ref={multiTextRef} className="lpl-ellipsis" style={{ fontSize: 13, color: color.ink }}>
                {multiSummary}
              </span>
            </span>
            {multiOverflow && (
              <span
                ref={countRef}
                data-testid="entry-multi-count"
                className="tnum"
                style={{ flexShrink: 0, fontSize: 11, color: color.mute, whiteSpace: 'nowrap' }}
              >
                共 {mains.length} 组
              </span>
            )}
          </>
        )}
        <DownOutlined style={{ marginLeft: 'auto', fontSize: 10, color: color.mute, flexShrink: 0 }} />
      </button>
    </ProductPickerFlyout>
  );
}

/** One global row: country and industry scope, then the unified product picker,
 *  then the global platform filter and currency. 第一百一十五轮：平台与币种收进
 *  顶部筛选条（各看板标题行不再重复），整行不换行——选择产品列弹性收缩，
 *  平台/币种定宽保底。
 *  第一百三十一轮波2：showTime = 时间筛选簇（仅价格看板与量价看板传入），
 *  币种右侧短分隔线后渲染；卡片根为 RangePicker 弹层挂载容器（向下展开）。
 *  2026-11-04（Eason 看图反馈）：周/月/季粒度切换从时间筛选簇弹层里移出，
 *  常驻筛选条币种右侧（GranularityBox Segmented 同款语言）；时间簇收窄让位
 *  （时间筛选器原日期范围区过宽），整行仍单行不换行。
 *  2026-11-05（Eason 指令）：全局平台 Select 常驻量价走势页（产品入口后第一位），
 *  写 state.platform 作用于看板下方所有产品；价格走势页不渲染——该页各线自带
 *  平台口径（自动=每周全网最低价 / 图例渠道 chip / 多平台对比视图），全局 Select
 *  在该页不消费（主线收口补丁：按当前页门控）。showPlatform 退役为 no-op
 *  （App 传参兼容）。 */
export default function FilterBar({
  showTime = false,
}: {
  showTime?: boolean;
  /** @deprecated 2026-11-05（Eason 指令）：全局平台筛选器改按当前页门控
   *  （仅量价走势页渲染），本 prop 不再控制任何渲染；仅为 App.AnalysisShell
   *  既有 `showPlatform={false}` 传参保留类型兼容 */
  showPlatform?: boolean;
} = {}) {
  const { message } = App.useApp();
  useEffect(() => subscribeCountryFallbackNotice((text) => {
    message.info(text);
  }), [message]);
  useEffect(() => {
    const key = 'published-country';
    let timer: number | undefined;
    const unsubscribe = subscribeMarketLoad((status) => {
      window.clearTimeout(timer);
      if (status === 'loading') {
        timer = window.setTimeout(() => {
          message.loading({ key, content: '正在载入所选国家的价格…', duration: 0 });
        }, 350);
      } else if (status === 'failed') {
        message.error({ key, content: '价格加载失败，已保留当前看板，请重新选择国家。', duration: 4 });
      } else {
        message.destroy(key);
      }
    });
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [message]);
  return (
    <div className="lpl-fb-outer">
      <ConfigProvider theme={filterBarRowTheme}>
        {/* 时间范围弹层锚定在其筛选簇自身（第一百四十二轮对齐修复），卡片根不再是定位容器 */}
        <section className="lpl-fb" data-lpl-filter-bar style={{ background: color.canvas, boxShadow: shadow.l1, borderRadius: radius.card }}>
          {/* 第一百八十二轮：行允许换行（rowGap 8）——≥1280 视口仍单行不变；
              窄视口筛选簇折行而非把整页撑出横向裁切。
              2026-11-13（Eason）：时间簇定宽 132、不再 flex-grow 抢位——唯一弹性列
              回归「选择产品」（chip 内部省略号兜底），其余筛选器全部定宽保一行 */}
          <div className="lpl-fb-row" style={{ display: 'flex', alignItems: 'center', gap: 10, rowGap: 8, minHeight: FILTER_BAR_CONTROL_H, flexWrap: 'wrap' }}>
            {/* 分析范围 = 国家（原产业槽位）；产业在「产业与产品」面板内切换 */}
            <ScopeFields />
            {/* 入口列弹性让位：minWidth min(260px, 100%) + maxWidth 100% 避免窄屏撑破外卡 */}
            <div style={{ flex: '1 1 260px', minWidth: 'min(260px, 100%)', maxWidth: '100%', display: 'flex', alignItems: 'center' }}>
              <ProductPickerEntry />
            </div>
            {/* 全局平台筛选器：单层下拉，只列平台名，默认 = 价格最多的平台 */}
            <span className="lpl-fb-sep" aria-hidden style={{ width: 1, height: 20, background: color.hairline, flexShrink: 0 }} />
            <div style={{ flexShrink: 0, width: 144 }}><PlatformSelect /></div>
            <span className="lpl-fb-sep" aria-hidden style={{ width: 1, height: 20, background: color.hairline, flexShrink: 0 }} />
            <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center' }}>
              <CurrencyBox />
            </div>
            {showTime && (
              <>
                <span className="lpl-fb-sep" aria-hidden style={{ width: 1, height: 20, background: color.hairline, flexShrink: 0 }} />
                {/* 粒度常驻（2026-11-04 Eason）：币种右侧直接可切，时间簇收窄让位 */}
                <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center' }}>
                  <GranularityBox />
                </div>
                <span className="lpl-fb-sep" aria-hidden style={{ width: 1, height: 20, background: color.hairline, flexShrink: 0 }} />
                <TimeBox />
              </>
            )}
          </div>
        </section>
      </ConfigProvider>
    </div>
  );
}
