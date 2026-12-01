import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ConfigProvider, Tooltip } from 'antd';
import type { ThemeConfig } from 'antd';
import { DownOutlined } from '@ant-design/icons';
import { color, radius, selectAccent, selectSoft, selectSoftInk, shadow, space } from '../../theme/tokens';
import PlatformSelect from './PlatformSelect';
import PlatformScopeNotice from './PlatformScopeNotice';
import CurrencyBox from './CurrencyBox';
import ScopeFields from './ScopeFields';
import TimeBox from './TimeBox';
import GranularityBox from './GranularityBox';
import ProductPickerFlyout from '../ProductPicker/ProductPickerModal';
import { useFilters } from '../../state/FiltersContext';
import { usePage } from '../../state/PageContext';
import { useSlotUi } from '../ProductPicker/slotUi';
import { brandOfModel, configTextOf, modelNameOf } from '../ProductCascader/tree';
import BrandDot, { brandLabelOf } from '../BrandMark';
import { EMPTY_MAIN_LABEL } from '../../state/mainSelection';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import type { MainProduct } from '../../state/filtersTypes';

/** Also used by the overview's product controls. */
export const filterBarTheme: ThemeConfig = {
  token: { colorPrimary: selectAccent, controlHeight: 30, controlHeightSM: 24, fontSize: 13, fontSizeSM: 12 },
  components: {
    Button: { colorPrimary: color.ink },
    Segmented: { itemSelectedBg: selectSoft, itemSelectedColor: selectSoftInk },
    Select: { optionSelectedBg: selectSoft, optionSelectedColor: selectSoftInk },
    Cascader: { optionSelectedBg: selectSoft, optionSelectedColor: selectSoftInk },
  },
};

// ---------------- 统一产品选择入口（产品对摘要） ----------------

/** 悬停全量摘要：每组一行「第 N 组：主品（配置） vs 对比 a（配置）、b（配置）」 */
const groupSummaryLine = (m: MainProduct, i: number): string => {
  // 无配置层级的产品（romram '—'，第一百五十三轮）不带「（—）」段
  const withConfig = (modelId: string, romram: string): string => {
    const cfg = configTextOf(romram);
    return cfg ? `${modelNameOf(modelId)}（${cfg}）` : modelNameOf(modelId);
  };
  const mainPart = m.main
    ? withConfig(m.main.modelId, m.main.romram)
    : EMPTY_MAIN_LABEL;
  const compPart = m.compares.length
    ? `对比 ${m.compares.map((c) => withConfig(c.modelId, c.romram)).join('、')}`
    : '无对比';
  return `第 ${i + 1} 组：${mainPart} vs ${compPart}`;
};

/** 「产业与产品」入口（2026-12-01 Figma 方案 A v3 F1）：触发器单行 36 高——
 *  产业（13/600）｜品牌色点 + 品牌（mute）+ 型号（13/500）+ 配置 + vs N 款，与平台、币种等控件同高同基线。
 *  0 组：未选择产品 · 点此添加产品组；多组：组数 + 各组主品色点 + 主品型号串 + 总款数（超长省略，完整内容在浮窗）。 */
function ProductPickerEntry() {
  const { state } = useFilters();
  const { open, onOpenChange: setOpen } = useSlotUi();
  const { page } = usePage();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const mains = state.mains;
  const single = mains.length === 1 ? mains[0] : null;
  const industryLabel = INDUSTRY_LABELS[state.industry] ?? state.industry;
  const hoverTitle = mains.length
    ? [`${industryLabel} · 产品对标`, ...mains.map(groupSummaryLine)].join('\n')
    : `${industryLabel} · 尚未选择主分析产品与对比产品`;
  const total = mains.reduce((n, m) => n + (m.main ? 1 : 0) + m.compares.length, 0);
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
        onClick={() => setOpen(!open)}
        style={{ minHeight: 36, height: 36, display: 'flex', alignItems: 'center', gap: 8, padding: '0 12px', border: `1px solid ${open ? color.ink : color.hairline}`, borderRadius: radius.control, background: color.canvas, cursor: 'pointer', minWidth: 0, flex: '1 1 auto', overflow: 'hidden', textAlign: 'left', font: 'inherit' }}
      >
        {/* 产业前缀：面板的全局范围开关在关闭态也要一眼可见 */}
        <span data-testid="entry-industry" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0, fontSize: 13, fontWeight: 600, color: color.ink }}>
          {industryLabel}
          <span aria-hidden style={{ width: 1, height: 14, background: color.hairline }} />
        </span>
        {mains.length === 0 ? (
          <span style={{ ...ellipsis, fontSize: 13, color: color.mute }}>未选择产品 · 点此添加产品组</span>
        ) : single ? (
          single.main ? (
            <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden' }} data-testid="entry-single">
              <BrandDot brand={brandOfModel(single.main.modelId)} />
              <span style={{ ...ellipsis, flexShrink: 0, maxWidth: 96, fontSize: 13, color: color.mute }}>{brandLabelOf(brandOfModel(single.main.modelId))}</span>
              <span style={{ ...ellipsis, fontSize: 13, fontWeight: 500, color: color.ink }}>{modelNameOf(single.main.modelId)}</span>
              {configTextOf(single.main.romram) && <span className="tnum" style={{ fontSize: 13, color: color.mute, flexShrink: 0 }}>{configTextOf(single.main.romram)}</span>}
              <span className="tnum" style={{ fontSize: 13, color: single.compares.length ? color.body : color.mute, flexShrink: 0 }}>vs {single.compares.length} 款</span>
            </span>
          ) : (
            <span style={{ fontSize: 13, color: color.mute, whiteSpace: 'nowrap' }}>
              <span className="tnum" style={{ fontWeight: 600, color: color.body }}>对比 {single.compares.length} 款</span>
              <span> · {EMPTY_MAIN_LABEL}</span>
            </span>
          )
        ) : (
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden' }} data-testid="entry-multi">
            <span className="tnum" style={{ fontSize: 13, fontWeight: 600, color: color.ink, flexShrink: 0 }}>{mains.length} 个产品组</span>
            <span aria-hidden style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
              {mains.slice(0, 3).map((m) => (m.main ? <span key={m.id} style={{ marginLeft: -3 }}><BrandDot brand={brandOfModel(m.main.modelId)} /></span> : null))}
            </span>
            <span className="lpl-ellipsis" style={{ fontSize: 13, color: color.mute }}>
              {mains.filter((m) => m.main).slice(0, 2).map((m) => `${modelNameOf(m.main!.modelId)}${configTextOf(m.main!.romram) ? ` ${configTextOf(m.main!.romram)}` : ''}`).join('、')}{mains.filter((m) => m.main).length > 2 ? '…' : ''}
            </span>
            <span className="tnum" style={{ fontSize: 13, color: color.body, flexShrink: 0 }}>共 {total} 款</span>
          </span>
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
  return (
    <div style={{ padding: `${space.md}px ${space.lg}px 0` }}>
      <ConfigProvider theme={filterBarTheme}>
        {/* 时间范围弹层锚定在其筛选簇自身（第一百四十二轮对齐修复），卡片根不再是定位容器 */}
        <section className="lpl-fb" data-lpl-filter-bar style={{ background: color.canvas, boxShadow: shadow.l1, borderRadius: radius.card, padding: `8px ${space.lg}px` }}>
          {/* 第一百八十二轮：行允许换行（rowGap 8）——≥1280 视口仍单行不变；
              窄视口筛选簇折行而非把整页撑出横向裁切。
              2026-11-13（Eason）：时间簇定宽 132、不再 flex-grow 抢位——唯一弹性列
              回归「选择产品」（chip 内部省略号兜底），其余筛选器全部定宽保一行 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, rowGap: 8, minHeight: 30, flexWrap: 'wrap' }}>
            {/* 分析范围 = 国家（原产业槽位）；产业在「产业与产品」面板内切换 */}
            <ScopeFields />
            {/* 入口列弹性让位（第一百三十一轮波2收窄：basis 320→260、minWidth 240→200，
                时间簇定宽 310 入列后 1280 视口仍单行；chip 内部省略号兜底） */}
            <div style={{ flex: '1 1 260px', minWidth: 200, display: 'flex', alignItems: 'center' }}>
              <ProductPickerEntry />
            </div>
            {/* 全局平台筛选器（2026-11-05 Eason）：产品入口后第一位；选平台即作用
                于看板下方所有产品（每产品不可再单独选平台店铺）。定宽与原「平台 /
                店铺」槽同宽，选择产品列弹性收缩，1280 视口仍单行。
                渲染条件：各页恒渲染（2026-11-27 演进版退场：价格走势页全局平台化
                是唯一口径，原「迭代版价格页保留每线平台模型不渲染」的通道分支删除） */}
            <span aria-hidden style={{ width: 1, height: 20, background: color.hairline, flexShrink: 0 }} />
            <div style={{ flexShrink: 0, width: 188 }}><PlatformSelect /></div>
            <span aria-hidden style={{ width: 1, height: 20, background: color.hairline, flexShrink: 0 }} />
            <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center' }}>
              <CurrencyBox />
            </div>
            {showTime && (
              <>
                <span aria-hidden style={{ width: 1, height: 20, background: color.hairline, flexShrink: 0 }} />
                {/* 粒度常驻（2026-11-04 Eason）：币种右侧直接可切，时间簇收窄让位 */}
                <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center' }}>
                  <GranularityBox />
                </div>
                <span aria-hidden style={{ width: 1, height: 20, background: color.hairline, flexShrink: 0 }} />
                <TimeBox />
              </>
            )}
          </div>
          {/* R7-M1：稳定版平台口径归一说明（店铺级展开/非法剔除的 provenance），
              有平台筛选的页面在筛选卡内常驻展示；迭代版不渲染 */}
          <PlatformScopeNotice />
        </section>
      </ConfigProvider>
    </div>
  );
}
