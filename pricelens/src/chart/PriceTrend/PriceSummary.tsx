// ============================================================
// 价格摘要条（第三十六轮定版 / 第四十六轮改版）：核心视觉页签——固定显示窗口内
// 最新时点（不随悬停变换，时点明细看悬停浮窗）。条目 = 并排 3 个等宽小框
// （圆角与大框一致），每框必含三件套：RRP + 折后价 + 折扣率（第一百八十四轮改序，
// 与悬停小卡同序；三项恒显，0% 也不省略）；我司与竞品完全同款；来源为取证超链接。折扣徽章
// 0% 中性蓝、≥15% 转琥珀预警、溢价 +X% 琥珀。数据 = buildPriceSummary（最新有值点）。
// 第五十六轮（领导页面清洁要求）：时点页签撤出看板主视觉——stack/chrome 两 prop
// 供时点明细抽屉复用（单列纵向堆叠、无外层卡壳），入口 = 工具行「⋯ 更多」菜单。
// ============================================================
import type { CurrencyMode, Granularity } from '../../dataModel/types';
import { ExportOutlined } from '@ant-design/icons';
import BrandDot from '../../components/BrandMark';
import { color, fontSize, formatPrice, radius, selectAccent, selectSoft, selectSoftInk, shadow, space } from '../../theme/tokens';
import type { PriceSummaryItem } from './chartModel';
import { bucketLatestWeekLabel, discountBadgeOf } from './helpers';
import { safeHttpUrl } from '../../dataModel/safeUrl';


function fmtAsOf(gran: Granularity, x: string | null): string {
  if (!x) return '';
  if (gran === 'week') return x;
  if (gran === 'month') return `${x.slice(0, 4)}-${x.slice(4)}`;
  return x;
}

/** 「时点 MM-DD」头部的说明（2026-11-29 审计修复 P1-5）：摘要条自带头行与时点面板头部共用 */
export const POINT_DATE_TITLE = '各产品为最新有价时点：面板头是查看窗口的最新一周，窗口末周缺采的产品行内标「截至」日期';

/** 时点日期格式化（第五十六轮再版导出：图右侧时点面板头部复用同一口径） */
export function fmtPointDate(gran: Granularity, x: string | null): string {
  return fmtAsOf(gran, x);
}

/** 折扣徽章（第四十六轮起恒显）：−X% 圆角胶囊；0% 中性；溢价 +X% 转琥珀。
 *  第五十三轮导出：总览「当前售价」列复用同一组件（用户：完全参考页签显示方式） */
export function DiscountBadge({ discount }: { discount: number }) {
  // 读数与预警色按取整后的整数判（2026-12-04 审计 B-14，discountBadgeOf）
  const { pct, label, warn, premium } = discountBadgeOf(discount);
  return (
    <span
      title={premium ? `较 RRP 高 ${pct}%（溢价）` : `较 RRP 低 ${pct}%`}
      style={{
        flexShrink: 0,
        padding: '1px 7px',
        fontSize: fontSize.caption,
        fontWeight: 700,
        lineHeight: '16px',
        borderRadius: radius.pill,
        color: warn ? color.attentionInk : selectSoftInk,
        background: warn ? color.warningSoft : selectSoft,
      }}
    >
      {label}
    </span>
  );
}

export default function PriceSummary({
  items,
  currency,
  granularity,
  priceTypes,
  pointDate,
  stack,
  chrome = true,
  showHeader = true,
  mainKeys,
}: {
  items: PriceSummaryItem[];
  currency: CurrencyMode;
  granularity: Granularity;
  priceTypes?: { discounted: boolean; rrp: boolean };
  /** 时点日期覆盖（第五十四轮追补①）：窗口末桶内最新周的三锚日（MM-DD）——
   *  月/季粒度的条目 xLabel 是 2026-10 / 2026Q4，不是「一天」；上层给到则恒显该日 */
  pointDate?: string | null;
  /** 第五十六轮：true = 单列纵向堆叠（时点明细抽屉用）；缺省 = 3 列等宽宫格 */
  stack?: boolean;
  /** false = 不渲染外层卡片壳（抽屉自备 chrome）；缺省 = 白卡+投影 */
  chrome?: boolean;
  /** 第五十六轮再版：false = 不渲染「时点 XX-XX」头行（面板自备头部时用） */
  showHeader?: boolean;
  /** 主品系列（第一百四十二轮追补）：stack 模式下主品行浅蓝底+描边+「主品」小标、
   *  显性于组内首位（调用方负责把主品行排第一）；缺省无强调 */
  mainKeys?: Set<string>;
}) {
  if (items.length === 0) return null;
  const rrpOnly = priceTypes != null && !priceTypes.discounted && priceTypes.rrp;
  const showRrpSub = priceTypes == null || priceTypes.rrp;
  const asOf = items.find((it) => it.asOf != null)?.asOf ?? null;

  // 统一项模板（第三十五轮）：我司/竞品同款字号与信息结构；第四十六轮起每项
  // 包在等宽小框里（圆角 = 大框 radius.card），三件套恒显。
  // 第五十四轮追补（用户标注定版）：三区结构——产品居左 ｜ 价格信息居中 ｜ 店铺+铃铛居右，
  // 区界画灰色短隔线（产品与折扣率之间、RRP 与店铺链接之间）；铃铛改实心放大（更粗更显眼）
  const Sep = (
    <span aria-hidden style={{ width: 1, height: 14, background: color.hairlineStrong, flexShrink: 0 }} />
  );
  // 行内时点（2026-11-29 审计修复 P1-5）：行内价格取各系列自己的最后有价点，面板头写的是查看
  // 窗口的最新一周。两者不是同一周时在该行标「截至 MM-DD」——此前行内不显示时点，窗口末周缺采的
  // 产品把 1–6 周前的价格与折扣当成最新时点的读数（默认尾窗内约 1/4 的行）。桶 id 经
  // bucketLatestWeekLabel 换算，周 / 月 / 季三种粒度都与 pointDate 同源可比；悬停模式（atIdx
  // 给定）各系列时点一致，自然不会出现。
  const asOfLabelOf = (it: PriceSummaryItem): string | null => {
    if (!pointDate || !it.asOfBucket) return null;
    const own = bucketLatestWeekLabel(granularity, it.asOfBucket);
    return own && own !== pointDate ? `截至 ${own}` : null;
  };
  const AsOfTag = ({ label }: { label: string | null }): React.ReactElement | null =>
    label ? (
      <span
        title="该产品在查看窗口的最后一周没有价格；此处是它自己最新一个有价周的价格"
        style={{ flexShrink: 0, fontSize: fontSize.caption, lineHeight: '14px', color: color.mute, whiteSpace: 'nowrap' }}
      >
        {label}
      </span>
    ) : null;

  const renderItem = (it: PriceSummaryItem): React.ReactElement => {
  // 店铺来源（取证超链接）——三区横排与窄栏两行两版共用
  const shopNode = it.shop && (
    <span style={{ fontSize: 10, lineHeight: '14px', minWidth: 0, flexShrink: 1, maxWidth: stack ? 116 : '100%', overflow: 'hidden', display: 'inline-flex', alignItems: 'center' }}>
      {(() => {
        // 2026-12-04 审计 B-16：只放行 http(s)，导入表里的非 URL 文字不渲染成链接
        const link = safeHttpUrl(it.url);
        return link ? (
          <a
            href={link}
            target="_blank"
            rel="noreferrer"
            title={`来源取证 · ${it.shop}（点击跳转）`}
            style={{ color: color.link, textDecoration: 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-block', maxWidth: '100%', verticalAlign: 'bottom' }}
            onMouseEnter={(e) => (e.currentTarget.style.textDecoration = 'underline')}
            onMouseLeave={(e) => (e.currentTarget.style.textDecoration = 'none')}
          >
            {it.shop}
            <ExportOutlined style={{ fontSize: 11, marginLeft: 2 }} />
          </a>
        ) : (
          <span style={{ color: color.mute, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-block', maxWidth: '100%', verticalAlign: 'bottom' }}>{it.shop}</span>
        );
      })()}
    </span>
  );

  // 窄栏两行卡（第五十六轮再版二，用户截图批注）：图右侧时点面板 336px 塞不下
  // 三区横排——产品名截断「Pura 90s …」、划线 RRP 与店铺链接叠字。改上下两行：
  // 上行 = 品牌点 + 全名（整行宽度，基本不截断）+ 订阅铃铛居右；
  // 下行 = 折扣徽章 + 现价 + 划线 RRP，来源链接推到行尾右对齐
  if (stack) {
    const isMain = mainKeys?.has(it.key) ?? false;
    return (
      <div
        key={it.key}
        style={{
          minWidth: 0,
          padding: '8px 10px',
          borderRadius: radius.card,
          background: isMain ? selectSoft : color.canvasSoft,
          border: isMain ? `1px solid rgba(0, 112, 243, 0.35)` : '1px solid transparent',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <BrandDot brand={it.brand} />
          <span
            title={it.name}
            style={{
              fontSize: 13,
              fontWeight: isMain ? 700 : 600,
              color: color.ink,
              flex: '0 1 auto',
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {it.name}
          </span>
          {isMain && (
            <span
              style={{
                flexShrink: 0,
                fontSize: 10,
                lineHeight: '14px',
                padding: '0 5px',
                borderRadius: 9999,
                border: `1px solid ${selectAccent}`,
                background: color.canvas,
                color: selectSoftInk,
                fontWeight: 600,
              }}
            >
              主品
            </span>
          )}
          {/* 「截至」小标放名称行（而非现价旁）：下行是按 336px 面板拆出来的两行卡，RRP + 现价 +
              徽章 + 来源已贴边，再放一个不折行的小标会溢出；名称行有弹性空间（名称自带省略号截断） */}
          <AsOfTag label={asOfLabelOf(it)} />
          <span style={{ flex: '1 1 0', minWidth: 0 }} />
        </div>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 6 }}>
          {/* 列序（第一百八十四轮，Eason）：RRP → 折后价 → 比率，与悬停小卡同序；仅 RRP 模式主显 RRP，不出折后价与折扣率 */}
          {rrpOnly ? (
            <>
              <span className="tnum" style={{ fontSize: 11, lineHeight: '15px', color: color.mute, whiteSpace: 'nowrap' }}>
                RRP
              </span>
              <span
                className="tnum"
                title={it.rrp != null ? 'RRP（官方建议零售价）' : '该时点暂无 RRP'}
                style={{ fontSize: 17, lineHeight: '22px', fontWeight: 700, color: it.rrp != null ? color.ink : color.hairlineStrong, whiteSpace: 'nowrap' }}
              >
                {formatPrice(it.rrp, currency)}
              </span>
            </>
          ) : (
            <>
              {showRrpSub && it.rrp != null && (
                /* RRP（2026-11-19 Eason：去删除线与灰字，正常正文黑） */
                <span className="tnum" title="RRP（官方建议零售价）" style={{ fontSize: 11, lineHeight: '15px', color: color.body, whiteSpace: 'nowrap' }}>
                  {formatPrice(it.rrp, currency)}
                </span>
              )}
              <span
                className="tnum"
                title={it.price != null ? undefined : '该时点暂无价格'}
                style={{ fontSize: 17, lineHeight: '22px', fontWeight: 700, color: it.price != null ? color.ink : color.hairlineStrong, whiteSpace: 'nowrap' }}
              >
                {formatPrice(it.price, currency)}
              </span>
              {showRrpSub && it.discount != null && <DiscountBadge discount={it.discount} />}
            </>
          )}
          <span style={{ flex: '1 1 0', minWidth: 0 }} />
          {shopNode}
        </div>
      </div>
    );
  }

  return (
    <div
      key={it.key}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        minWidth: 0,
        padding: '8px 10px',
        borderRadius: radius.card, // 与大框同曲率（第四十六轮）
        background: color.canvasSoft,
      }}
    >
      {/* 左区：产品（整体居左；1.6 配比保产品名尽量不截断，超出省略号兜底） */}
      <span style={{ flex: '1.6 1 0', minWidth: 0, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
        <BrandDot brand={it.brand} />
        <span
          title={it.name}
          style={{
            fontSize: 13,
            fontWeight: 600,
            color: color.ink,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {it.name}
        </span>
        <AsOfTag label={asOfLabelOf(it)} />
      </span>
      {Sep}
      {/* 中区：价格信息（RRP → 现价 → 折扣率，第一百八十四轮改序与悬停小卡同序；仅 RRP 模式主显 RRP） */}
      <span style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
        {rrpOnly ? (
          <>
            <span className="tnum" style={{ fontSize: 11, lineHeight: '15px', color: color.mute, whiteSpace: 'nowrap' }}>
              RRP
            </span>
            <span
              className="tnum"
              title={it.rrp != null ? 'RRP（官方建议零售价）' : '该时点暂无 RRP'}
              style={{ fontSize: 17, lineHeight: '22px', fontWeight: 700, color: it.rrp != null ? color.ink : color.hairlineStrong, whiteSpace: 'nowrap' }}
            >
              {formatPrice(it.rrp, currency)}
            </span>
          </>
        ) : (
          <>
            {showRrpSub && it.rrp != null && (
              /* RRP（2026-11-19 Eason：去删除线与灰字，正常正文黑） */
              <span className="tnum" title="RRP（官方建议零售价）" style={{ fontSize: 11, lineHeight: '15px', color: color.body, whiteSpace: 'nowrap' }}>
                {formatPrice(it.rrp, currency)}
              </span>
            )}
            <span
              className="tnum"
              title={it.price != null ? undefined : '该时点暂无价格'}
              style={{ fontSize: 17, lineHeight: '22px', fontWeight: 700, color: it.price != null ? color.ink : color.hairlineStrong, whiteSpace: 'nowrap' }}
            >
              {formatPrice(it.price, currency)}
            </span>
            {showRrpSub && it.discount != null && <DiscountBadge discount={it.discount} />}
          </>
        )}
      </span>
      {Sep}
      {/* 右区：店铺链接（居右） */}
      <span style={{ flex: '1 1 0', minWidth: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8 }}>
        {shopNode}
      </span>
    </div>
  );
  };

  return (
    <div
      style={
        chrome
          ? {
              padding: '10px 16px',
              marginBottom: space.sm,
              borderRadius: radius.card,
              background: color.canvas,
              boxShadow: shadow.l1, // 显性化（第三十六轮）：核心视觉页签，抬一层
            }
          : undefined
      }
    >
      {/* 时点：左上角明显展示（第四十二轮），固定最新有值时点、不随悬停变换；
          第五十四轮追补①：pointDate 给到时恒显窗口末桶内最新周的三锚日，
          不再随粒度显示 2026-10 / 2026Q4（用户：时点应为最新那一周对应的那一天）；
          第五十六轮再版：showHeader=false 供图右侧时点面板复用（面板自备头部） */}
      {showHeader && (
        <div style={{ marginBottom: 8 }}>
          <span
            className="tnum"
            title={POINT_DATE_TITLE}
            style={{ fontSize: 13, fontWeight: 700, color: color.ink, whiteSpace: 'nowrap' }}
          >
            时点 {pointDate ?? fmtAsOf(granularity, asOf)}
          </span>
        </div>
      )}
      {/* 并排 3 款产品、等宽（第四十六轮）：超出 3 个自动换排，每框宽度恒一致；
          第五十六轮 stack = 单列纵向堆叠（时点明细抽屉——领导页面清洁要求，
          时点页签撤出主视觉收进二级） */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: stack ? 'minmax(0, 1fr)' : 'repeat(3, minmax(0,1fr))',
          gap: stack ? 8 : 10,
        }}
      >
        {items.map(renderItem)}
      </div>
    </div>
  );
}
