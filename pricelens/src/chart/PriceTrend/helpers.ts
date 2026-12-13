// ============================================================
// §6 价格走势图共享工具：布局常量 / 桶枚举 / Y 轴（自适应分段压缩刻度）/
// 标签纵向避让 / 缺采跨接 / 几何纯公式
// 图表负责人（Agent C，第二轮）内部实现；只依赖冻结层（src/data、theme/tokens、dataModel/types）
// 关键决策：ECharts grid 全部用固定边距（不用 containLabel），
// 因此绘图区像素可用纯公式复现（xPxOf/yPxOf），DOM 覆盖层与 canvas 标签共用同一几何。
// ============================================================
// 第七轮（Y 轴简化，branch feature/y-axis-adaptive）：
// - 拖柄调 min/max（snapHandleDrag/YManualRange）整体删除：Y 轴 = 纯自适应。
// - 刻度 12px + K/M 缩写（fmtAxisShort），刻度 gutter 按缩写后宽度估算。
// - 高度自适应：格数 = ceil(有效跨度/interval)，跨度大 → 格数多 → 容器自动变高。
// - 断裂轴（空白压缩）：所选产品值域中间的空白带 ≥ 阈值时压成固定高度条，
//   轴上以虚线断轴符号表示；yPxOf 变分段线性映射（segs），ECharts 只负责画几何
//   （数据喂归一化伪值 yNormOf，值轴隐藏），刻度线/标签/断轴符号/档位带全部 DOM 层绘制。
// ============================================================
import { dimTime } from '../../data';
import type { CurrencyMode, Granularity, Series, SeriesPoint } from '../../dataModel/types';
import { calendarBucketIdsBetween } from '../../dataModel/calendarBuckets';
import { getFxRate, getLocalCurrency } from '../../state/fx';

// ---------------- 金额读数（2026-11-17 Eason：图表小卡片去货币符号） ----------------

/** 金额数值（无货币符号；分组口径与明细表同源：RUB = ru-RU 空格千分位，其余 en-US）。
 *  原实现住在 TrendTables（明细表行头括号轮），2026-11-17 悬停小卡片同口径后上提共享。 */
export function moneyPlain(v: number | null | undefined, currency: 'local' | 'usd'): string {
  if (v == null) return '—';
  if (currency === 'usd') return v.toLocaleString('en-US');
  const code = getLocalCurrency();
  return code === 'RUB' ? v.toLocaleString('ru-RU').replace(/\u00A0/g, ' ') : v.toLocaleString('en-US');
}
/** 币种缩写（行头括号用）：usd = USD；local = 当前国家本币代码（fx 注册） */
export function curCodeOf(currency: 'local' | 'usd'): string {
  return currency === 'usd' ? 'USD' : getLocalCurrency();
}
/** 桶的完整读数（2026-11-17 Eason 起住在 Chart.tsx，2026-12-04 上提共享：明细导出的周列表头同用）：
 *  周 = YYYYWww（withYear=false 只写 Wxx——区间胶囊两端同年时用）；月 = YYYY-MM；季原样 */
export function rangeBucketLabel(g: Granularity, id: string, withYear = true): string {
  if (g === 'week') {
    if (!/^\d{6}$/.test(id)) return id;
    return withYear ? `${id.slice(0, 4)}W${id.slice(4)}` : `W${id.slice(4)}`;
  }
  if (g === 'month') return /^\d{6}$/.test(id) ? `${id.slice(0, 4)}-${id.slice(4)}` : id;
  return id;
}
/** 深折扣阈值（整数百分比读数 ≥ 15% 需要留意） */
export const DEEP_DISCOUNT_PCT = 15;
/** 折扣徽章的读数与预警色（时点卡 DiscountBadge / 悬停卡 MiniDiscountBadge / 明细表折扣率共用）。
 *  2026-12-04 审计 B-14 / B-25：预警按**取整后的读数**判，三处同一口径——此前文案是整数百分比、
 *  阈值却按原值判：14.9% 与 15.0% 都显示「−15%」却一蓝一琥珀，溢价 0.5% 显示「+1%」却是蓝的；
 *  明细表又只认深折扣、不认溢价。 */
export function discountBadgeOf(discount: number): { pct: number; label: string; warn: boolean; premium: boolean } {
  const pct = Math.round(Math.abs(discount) * 100);
  const premium = discount > 0 && pct > 0;
  const label = pct === 0 ? '0%' : `${discount < 0 ? '−' : '+'}${pct}%`;
  return { pct, label, premium, warn: premium || (discount < 0 && pct >= DEEP_DISCOUNT_PCT) };
}
/** 带符号百分比读数（涨 + / 跌 − / 持平 ±，一位小数）。原住 Chart.tsx；
 *  2026-12-04 列顶带行数精算（chartModel.tipBandPlanOf）要按同一格式量环比列宽，上提共享。 */
export function fmtSignedPct(v: number): string {
  // 固定一位小数（2026-12-04 审计 B-30）：此前 1% 写「+1%」、1.5% 写「+1.5%」并列时数字列参差；
  // 与名称药丸 / 量尺读数同一写法（+1.0% / −23.4% / ±0.0%）
  const n = Math.round(Math.abs(v) * 1000) / 10;
  return `${v > 0 ? '+' : v < 0 ? '−' : '±'}${n.toFixed(1)}%`;
}

// ---------------- 布局常量（Chart 的 grid 与 DOM 覆盖层共用） ----------------

/** grid 固定边距：top 预留钉顶附框行（§6.2 附框钉在绘图区上方同一水平线） */
export const GRID = { top: 78, bottom: 40, right: 24 } as const; // bottom 含大促图标专用行 22px + 轴标签（第四十七轮）

/** 量层开启时的右侧量轴预留宽（Chart 与分图底部 SplitTimeTrack 右缘对齐同源） */
export const VOL_AXIS_RIGHT_W = 56;

/** 图层标题行高（2026-11-07 稳定版三轮，Eason「标题还是不好」）：标题版式 head 时，
 *  价格标题独占图顶一行——调用方把它计入 gridTop（共享轴列按同一 gridTop 对齐） */
export const PANE_HEAD_H = 20;

/** §6.6 每格像素间距恒定（高度自适应的基准）。
 *  第十二轮 46→92：×1.0 倍率下刻度密度降一倍（同高约半数刻度，如 60K~110K 直接 10K 一档），
 *  伸缩滑杆 ×0.5 即旧版 ×1.0 的密度；
 *  第五十轮 92→80：默认 ×1 每格再缩一截（迪总反馈图偏高），×0.5 档仍可读；
 *  第五十二轮 80→64：默认 ×1 一屏化——筛选器+主看板（截止促销热力带）在 ~900px
 *  视口内完整可见（100% 缩放），×0.5 档 32px 仍保底可读 */
export const TICK_PX = 64;
/** 格数约束：下限保可读，上限防失控（跨度再大也不超 16 格 ≈ 1472px 绘图高） */
export const MIN_CELLS = 4;
export const MAX_CELLS = 16;
/** 目标格数：interval 按它取 nice 值（第十二轮 8→5，配合 TICK_PX 翻倍后总高与旧版同量级） */
const TARGET_CELLS = 5;

/** 段像素需求下限（第三十二轮）：值簇内每系列保底像素（线 + 标签呼吸位）× 伸缩倍率。
 *  纯按值域跨度占比分配段高时，「多条系列挤在窄簇」的段会被塌缩（nova 案：8 条线
 *  只分到 ~13% 像素）；需求下限让 plotHeight 随簇内系列数适度生长（高度自适应的
 *  系列数维度），上限防失控。 */
export const MIN_PX_PER_SERIES = 40;
/** 系列名称小药丸块高（第八十二轮）：药丸（1~2 行）+来源链接的实际块高——
 *  段像素需求下限按 max(MIN_PX_PER_SERIES, 此值) 取，多产品时自动把段抬到
 *  n×52px，名称药丸之间不再拥挤（真实高度不足的段才生长，否则旧口径）。 */
export const NAME_PX_PER_SERIES = 52;
/** （2026-11-27）段像素需求的系列数上限 SERIES_PX_CAP = 16 退役：单图折线条数
 *  不再设上限后，绘图区高度须随实际系列数自然生长（n × 52px），否则 17 条以上
 *  的名称药丸会溢出绘图域下缘——「标签 / 图体适应」取代「只画前 N 条」。 */

/** §6.5 刷选窗口最小 4 个桶 */
export const MIN_WINDOW = 4;

// ---------------- Y 轴左侧布局（第七轮+八轮修订） ----------------

/** 绘图区左缘呼吸带（第一百一十五轮：系列名称药丸上移顶部品牌图例带后，
 *  原 188px 名称预留带回收为纯呼吸位，折线区向左放宽）。名称带（NAME_BAND_W）
 *  恢复后本值仍作为下钻弹窗等自管场景/未显式传 nameZoneWidth 的调用方的缺省呼吸位 */
export const NAME_ZONE_W = 14;
/** 名称预留带恢复（第196轮整改3，Eason；蓝本 = 第115轮回收前的 987da34^）：
 *  图左侧产品名称带基准宽 188px；实际按当前产品名自适应（nameZoneWidthOf，
 *  以名称完整不换行为准），钳制上下界见 chartModel。 */
export const NAME_BAND_W = 188;
/** 名称带自适应下限：单列窄名时避免整条带空旷（2026-12-02 第六轮 Eason「药丸别占那么大空间」：112→96） */
export const NAME_BAND_MIN_W = 96;
/** 名称带自适应上限：再长的名字不再截断——ZoneNamePill 在药丸内折行（2026-11-28 Eason
 *  「显示全名」）。2026-12-02 第六轮再收：360 → 256（传播名落地后名称普遍变短；超出上限
 *  的名字在药丸内折行显示、避让盒同步计高，不截断）；绘图区相应加宽 */
export const NAME_BAND_MAX_W = 256;
/** 档位带（仅 USD）宽 + 与刻度列的间距（旧口径；渲染已改用下方固定轴宽常量） */
export const TIER_BAND_W = 64;
export const TIER_BAND_GAP = 8;
// ---------------- 轴宽（随刻度线 / 价格档位显隐收回） ----------------
// [档位区块 = 档位文字(居左) | 刻度文字(右对齐，叠画在区块上)][短横线]
// 关掉刻度线就去掉刻度列和短横线；关掉价格档位就去掉色块。本币没有档位。
/** 档位文字区宽（三行竖排「800/~/1000」居中；最宽行 9px×4 字符 ≈22px） */
export const TIER_LABEL_W = 30;
/** Y 轴刻度文字区宽（右对齐 12px 字号，容纳 5 字符如「1.25K」+ 右内边距，避免左溢压进档位带） */
export const TICK_ZONE_W = 42;
/** 档位区块总宽：档位文字 | 竖线分隔 | 刻度文字区（30 + 1 + 42 = 73，加 6px 短横线 = 79 ≤ 83px） */
export const AXIS_BAND_W = TIER_LABEL_W + 1 + TICK_ZONE_W;
/** 档位带与刻度文字区间距（旧口径；第八十九轮起两者同处一个区块，由竖线分隔） */
export const AXIS_GAP = 0;
/** 刻度短横线宽：画在轴区右外侧、与刻度文字对齐，表示「文字 ↔ 绘图区位置」关系 */
export const TICK_DASH_W = 6;
/** 当前显隐下的轴列几何。刻度线和价格档位各自占宽，关掉就收回，绘图区跟着变宽。
 *  本币没有价格档位。上下限框只跟色块（或仅刻度时的刻度列）对齐，不含右侧短横线。 */
export interface AxisChrome {
  visible: boolean;
  /** 轴列总宽（含短横线） */
  width: number;
  /** 上下限框宽：有档位色块时与色块右缘对齐；仅刻度时与刻度列对齐 */
  editorWidth: number;
  tickLeft: number;
  tickWidth: number;
  dashLeft: number;
  tierWidth: number;
}

/** 仅刻度时的列宽。12px 的「151.6K」再加上上下限里的百位箭头。 */
const TICK_COL_W = 64;

/** 仅刻度场景的刻度文字区宽（第196轮整改2，内容自适应）：调用方传入当前刻度
 *  文案集时按最长文案估宽（与 axisTickGutter 同公式：≈7.2px/字符 + 两侧呼吸），
 *  钳 [34, TICK_COL_W]；未传（量价/多平台/下钻等旧调用方）= 固定 TICK_COL_W 不变 */
export function tickZoneWidthFor(texts?: readonly string[]): number {
  if (!texts || texts.length === 0) return TICK_COL_W;
  const chars = texts.reduce((m, t) => Math.max(m, t.length), 0);
  return Math.min(TICK_COL_W, Math.max(34, Math.round(chars * 7.2) + 12));
}

export function axisChrome(
  currency: CurrencyMode,
  showYTicks = true,
  showTiers = true,
  /** 仅刻度场景的刻度文案集（第196轮整改2）：传入 → 轴列宽随内容自适应；
   *  两者同开/仅档位场景恒为现状堆叠，不受影响 */
  tickTexts?: readonly string[],
): AxisChrome {
  const tiers = currency === 'usd' && showTiers;
  const ticks = showYTicks;
  if (tiers && ticks) {
    return {
      visible: true,
      width: AXIS_BAND_W + TICK_DASH_W,
      editorWidth: AXIS_BAND_W,
      tickLeft: AXIS_BAND_W - TICK_ZONE_W,
      tickWidth: TICK_ZONE_W,
      dashLeft: AXIS_BAND_W,
      tierWidth: AXIS_BAND_W,
    };
  }
  if (tiers) {
    return {
      visible: true,
      width: TIER_LABEL_W,
      editorWidth: TIER_LABEL_W,
      tickLeft: 0,
      tickWidth: 0,
      dashLeft: 0,
      tierWidth: TIER_LABEL_W,
    };
  }
  if (ticks) {
    const tw = tickZoneWidthFor(tickTexts);
    return {
      visible: true,
      width: tw + TICK_DASH_W,
      editorWidth: tw,
      tickLeft: 0,
      tickWidth: tw,
      dashLeft: tw,
      tierWidth: 0,
    };
  }
  return { visible: false, width: 0, editorWidth: 0, tickLeft: 0, tickWidth: 0, dashLeft: 0, tierWidth: 0 };
}

/** 轴区总宽（不含名称预留带）。显隐缺省全开，与旧的固定宽一致。
 *  仅刻度场景可传刻度文案集 → 宽随内容自适应（第196轮整改2）。 */
export const axisFixedWidth = (
  currency: CurrencyMode,
  showYTicks = true,
  showTiers = true,
  tickTexts?: readonly string[],
): number => axisChrome(currency, showYTicks, showTiers, tickTexts).width;

/** 档位标签显示缩写（第九十一轮）：「1000」全写压成 K 缩写（1000+ → 1K+、
 *  800~1000 → 800~/1K），与刻度的 K 缩写同语言；阶梯数据本身不动。 */
export const tierLabelShort = (label: string): string => label.replace(/1000/g, '1K');

// ---------------- 断裂轴（空白压缩）阈值设计 ----------------
// 空白带 = 相邻两簇价格值之间的无人区。压缩条件（三者同时满足才出断轴）：
// 1. 空白 ≥ 总跨度 × BREAK_GAP_RATIO（20%）：小空隙不值得压，避免轴碎；
// 2. 空白 ≥ 2×interval：至少空出两格，一格的"空"是正常留白；
// 3. 断开后每段 ≥ 总跨度 × SEG_MIN_RATIO（8%）：防止压出读不了的窄条。
// 最多 BREAK_MAX（2）处断轴；断轴条固定 BREAK_PX 高，段高按各自跨度占比分配。
export const BREAK_GAP_RATIO = 0.2;
export const BREAK_MAX = 2;
export const SEG_MIN_RATIO = 0.08;
export const BREAK_PX = 24;

/** 步长滞回区间（第十一轮）：沿用上一次步长所能接受的格数范围，出界才换档。
 *  换档（步长翻倍 → 格数腰斩 → 图高突跳）只应发生在数据跨度实质变化时，
 *  不应被窗口平移/一周价格漂移触发。2026-12-10 收紧上下外缘垫（4% / 2.5%）后
 *  紧凑曲线自然落在 4~8 格，下限随 MIN_CELLS 对齐为 4（允许 4~9 格沿用原步长，
 *  避免周→季切换时因 4 格低于旧下限 5 而翻到细档拉高图体）。 */
export const STICKY_MIN_CELLS = 4;
export const STICKY_MAX_CELLS = 9;

// ---------------- 钉顶卡片（第三轮 = 常驻图例卡）几何 ----------------

export const CARD_GAP = 8; // 卡片间距
export const CARD_H = 86; // 卡片固定高（四行信息卡，内容垂直居中）
export const CARDS_PER_ROW = 6; // 单卡 = 绘图区 1/6，一排最多 6 张，超出换排

/** 单卡宽：占绘图区 1/6（扣掉 5 道缝），整组居中、从中间向外拓展 */
export function cardWidthFor(plotWidth: number): number {
  return Math.max(120, Math.floor((plotWidth - (CARDS_PER_ROW - 1) * CARD_GAP) / CARDS_PER_ROW));
}

/** 图顶预留高 = 卡片排数（ceil(N/6)）× 卡高 + 上下留白；排数只随产品选择变化，悬停不变高。
 *  第十二轮：上下留白 6→3，压缩标题排与页签排之间的空白 */
export function gridTopFor(seriesCount: number): number {
  const rows = Math.max(1, Math.ceil(seriesCount / CARDS_PER_ROW));
  return 3 + rows * CARD_H + (rows - 1) * CARD_GAP + 3;
}

const clampInt = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, Math.round(v)));

/** 整数千分位（en-US 逗号分组，与全站价格口径统一；轴/标签不带币种符号，保持图面干净） */
export function fmtInt(v: number): string {
  return Math.round(v).toLocaleString('en-US');
}

/** Y 轴刻度缩写（约定俗成 K/M；≥100 万用 M、≥1000 用 K，1 位小数去尾 0）。
 *  点上价格标签仍用 fmtInt 全值，只有轴刻度缩写。
 *  第二十二轮起轴刻度改用 fmtAxisTick（步长感知）；本函数保留为其 interval 缺省形态。 */
export function fmtAxisShort(v: number): string {
  const abs = Math.abs(v);
  const trim = (n: number): string => {
    const s = n >= 100 ? Math.round(n).toString() : n.toFixed(1);
    return s.replace(/\.0$/, '');
  };
  if (abs >= 1e6) return `${trim(v / 1e6)}M`;
  if (abs >= 1e3) return `${trim(v / 1e3)}K`;
  return fmtInt(v);
}

/** 步长 d 需要的小数位（使 d×10^dec 为整数）：0.05→2、0.25→2、2.5→1、5→0 */
const decimalsOfStep = (d: number): number => {
  if (!(d > 0)) return 1;
  for (let dec = 0; dec <= 4; dec++) {
    if (Math.abs(d * 10 ** dec - Math.round(d * 10 ** dec)) < 1e-6) return dec;
  }
  return 4;
};

/** Y 轴刻度缩写·步长感知（第二十二轮）：K/M 缩写的小数位跟随刻度步长——
 *  固定 1 位小数时，1000 量级上 50 一档的 1050/1100/1150 会全部塌缩成「1.1K」；
 *  步长 50 → 两位小数（1.05K/1.1K/1.15K），RUB 常规步长（≥1000）输出与旧版完全一致。
 *  interval 缺省（≤0）退化为 fmtAxisShort。 */
export function fmtAxisTick(v: number, interval: number): string {
  const abs = Math.abs(v);
  if (abs < 1e3) return fmtInt(v);
  if (!(interval > 0)) return fmtAxisShort(v);
  const div = abs < 1e6 ? 1e3 : 1e6;
  const unit = abs < 1e6 ? 'K' : 'M';
  const dec = decimalsOfStep(interval / div);
  let s = (v / div).toFixed(dec);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return `${s}${unit}`;
}

/** 刻度列宽：按最长缩写刻度估（12px 字号 ≈7.2px/字符）+ 两侧呼吸 */
export function axisTickGutter(ticks: number[], interval = 0): number {
  const chars = ticks.length ? Math.max(...ticks.map((t) => fmtAxisTick(t, interval).length)) : 3;
  return Math.max(34, Math.round(chars * 7.2) + 12);
}

/** 当前 Y 模型下的全部刻度文案（第196轮整改2，纯函数）：与 buildTickRows 同一
 *  segTicks × fmtAxisTick 口径、不依赖几何（文案与像素位置无关）——轴列自适应宽
 *  （tickZoneWidthFor）与调用方（index → Chart/SplitAxisColumn）共用同一份输入，
 *  保证逐像素一致。抽稀（thinTickRows）只删行不增宽，取全集为安全上界 */
export function axisTickTextsOf(scale: YScale): string[] {
  const out: string[] = [];
  for (const seg of scale.segs) {
    for (const v of segTicks(seg, scale.interval)) {
      out.push(fmtAxisTick(v, scale.interval));
    }
  }
  return out;
}

/** Y 轴总左缘 = 当前显隐下的轴列 + 名称预留带。刻度或档位关掉后左缘收回，绘图区变宽。
 *  第196轮整改2/3：仅刻度场景轴列宽随刻度文案自适应（tickTexts）；名称带宽由调用方
 *  按当前产品名自适应传入（nameZoneW，缺省 = 呼吸位 NAME_ZONE_W，下钻等自管场景不变）。 */
export function estGridLeft(
  currency: CurrencyMode = 'local',
  showYTicks = true,
  showTiers = true,
  tickTexts?: readonly string[],
  nameZoneW: number = NAME_ZONE_W,
): number {
  return axisFixedWidth(currency, showYTicks, showTiers, tickTexts) + nameZoneW;
}

// ---------------- Y 轴（第七轮：纯自适应 + 空白压缩分段刻度） ----------------

/** 币种 → 每 1 USD 兑本币数（第二十三轮：档位锚定 USD 用，与 fact 折算同源参考汇率；
 *  未来加币种在此登记即可，档位/格数/图高自动与 USD 呈现对齐） */
export function perUsdOf(currency: CurrencyMode): number {
  return currency === 'usd' ? 1 : getFxRate();
}

/** §6.6 nice 步长：1/2/2.5/5 ×10^k。
 *  第十一轮起**就近取档**（档界 = 相邻档中点 1.5/2.25/3.75/7.5）：
 *  旧版进位取档在档界附近极不稳定——跨度/8 从 4 869 涨到 5 149（+5.7%）步长即从 5K 翻到 10K，
 *  刻度翻档连带格数腰斩、图高突跳 184px（第十轮用户反馈的高度突变即此根因之一）。 */
export function niceStep(raw: number): number {
  if (!(raw > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const r = raw / p;
  const m = r < 1.5 ? 1 : r < 2.25 ? 2 : r < 3.75 ? 2.5 : r < 7.5 ? 5 : 10;
  return m * p;
}

/** 一个值段的真实域 + 像素区（pTop/pH 由 buildYScale 分配，含断裂带） */
export interface ScaleSeg {
  min: number;
  max: number;
  pTop: number; // 段顶像素（相对容器顶）
  pH: number; // 段像素高
}

/**
 * 自适应分段刻度（第七轮核心）：
 * - min/max/interval/cells 全部由所选系列值域推导，无任何手动覆盖；
 * - 值簇之间的空白带（≥阈值）压成 BREAK_PX 固定条 → 段像素高按跨度占比分配；
 * - 格数 = ceil(有效跨度/interval)：跨度大 → 格数多 → 容器高自适应增大（避免曲线压扁）。
 */
export interface YScale {
  min: number; // 全域下界（= 最下段.min）
  max: number; // 全域上界（= 最上段.max）
  interval: number;
  /** interval 的锚定基准 = USD 等值空间步长（第二十三轮）：步长滞回跨币种复现用；
   *  perUsd=1 时与 interval 相等。本币 interval = niceStep(intervalUsd × perUsd) */
  intervalUsd: number;
  cells: number; // 有效格数（不含断裂带；决定容器高）
  plotHeight: number; // 绘图总高（含断裂带条），= cells×TICK_PX×scale + 断裂条
  segs: ScaleSeg[]; // 自上而下（值高在上）
  breaks: number[]; // 断裂条中心 yPx（自上而下）
  sliderScale: number;
  /** 是否存在手动设定的下限 / 上限（仅显式传入合法 yMin / yMax 时置 true，供越界数值标签裁剪判定） */
  manualMin?: boolean;
  manualMax?: boolean;
}

/**
 * 分图逐面板 Y（2026-12-02 第六轮）：各面板按自己的数据定范围之后，把绘图区高补齐到同一高度——
 * 步长不变（每格像素高一致、刻度密度不变），多出来的整格上下各加一半（上多一格；下界不为负），
 * 这样一排面板的时间轴在同一水平线上，不再一张高一张矮。含断裂条 / 多段的模型不补（保持自身高度）。
 */
export function padYScaleToHeight(scale: YScale, targetH: number): YScale {
  if (scale.breaks.length > 0 || scale.segs.length !== 1) return scale;
  const cellPx = TICK_PX * scale.sliderScale;
  const extra = Math.round((targetH - scale.plotHeight) / cellPx);
  if (extra <= 0) return scale;
  let addTop = Math.ceil(extra / 2);
  let addBottom = extra - addTop;
  const seg = scale.segs[0];
  while (addBottom > 0 && seg.min - addBottom * scale.interval < 0) {
    addBottom -= 1;
    addTop += 1;
  }
  const min = seg.min - addBottom * scale.interval;
  const max = seg.max + addTop * scale.interval;
  return {
    ...scale,
    min,
    max,
    cells: scale.cells + extra,
    plotHeight: scale.plotHeight + extra * cellPx,
    segs: [{ min, max, pTop: seg.pTop, pH: scale.plotHeight + extra * cellPx }],
  };
}

/** 收集当前显示口径下的全部价格值（两价同收：断轴/极值都以可见点为准；包含切片前登记的窗口边缘沿用周价格，杜绝沿用圆点越出自适应 Y 轴；
 *  第十八轮导出共享：computeYAxis 与 Chart 档位带（collectTierValues）同一实现 */
export function collectVisibleValues(
  series: Series[],
  priceTypes: { discounted: boolean; rrp: boolean },
  opts?: { carrySingleGap?: boolean },
): number[] {
  const includeCarry = opts?.carrySingleGap !== false;
  const out: number[] = [];
  for (const s of series) {
    const carriedMap = includeCarry && priceTypes.discounted ? CARRIED_BY_PTS.get(s.points) : undefined;
    for (const pt of s.points) {
      if (priceTypes.discounted) {
        if (pt.price != null) out.push(pt.price);
        else {
          const held = carriedMap?.get(pt.bucketId);
          if (held != null) out.push(held);
        }
      }
      if (priceTypes.rrp && pt.rrp != null) out.push(pt.rrp);
    }
  }
  return out;
}

/**
 * 计算 Y 轴分段刻度（第七轮口径，唯一入口；第十一轮加步长滞回 prev）。
 * 空数据/单点退化为 0–100 单段（与旧自动口径一致，不崩）。
 */
export function computeYAxis(params: {
  series: Series[];
  priceTypes: { discounted: boolean; rrp: boolean };
  sliderScale: number;
  /** 上一次的 Y 轴模型（第十一轮步长滞回）：其 interval 若仍能给出合理格数则沿用，
   *  保证窗口平移/价格小漂移时 刻度步长与图高稳定（见 STICKY_* 常量） */
  prev?: YScale | null;
  /** Y 轴自动压缩（第二十轮）：缺省开 = 值簇空白 ≥ 阈值处断轴压缩；
   *  false = 跳过断轴检测，单段完全连续（齿轮弹层开关，关闭后不留任何断轴视觉） */
  allowBreak?: boolean;
  /** 每 1 USD 兑本币数（第二十三轮，perUsdOf 的产物；缺省 1 = 值已是 USD）：
   *  档位选择锚定 USD 等值空间，换币种不改变格数/图高（见 tierLocal） */
  perUsd?: number;
  /** 用户上下限（第一百六十六轮，Eason）：Y 轴上下限拖柄的受控覆盖（显示币种值，
   *  null = 该侧自动跟随数据）。只替换端点，吸附/断轴/格数链路不变——上限仍向上
   *  吸附整格、下限向下吸附整格（snapWith），「两端刻度顶边」语义保持；两侧交叉
   *  等非法覆盖整体回自动 */
  yMin?: number | null;
  yMax?: number | null;
  /** 冻结步长（第一百六十八轮立、第一百六十九轮修正语义）：传入 = 刻度步长直接
   *  沿用 freeze.intervalUsd（跳过 niceStep 选档与步长滞回），段域/断轴/像素分配
   *  照常，格数仍按范围自然伸缩（cells = span/interval）——拖动上下限改范围时
   *  只增减格数（Y 轴整体变高/变矮），每格像素高度恒定、线的纵向比例完全不变形；
   *  步长只在产品集/筛选口径变化时由调用方解冻 */
  freeze?: { intervalUsd: number };
  /** 多张并排分图共用同一共享 Y 轴时传入各面板各自的系列分组（2026-12-11 Eason）：
   *  段像素需求下限（NAME_PX_PER_SERIES）取「单张图内落入该段的系列数最大值」，
   *  避免把 3 张并排图的系列数相加导致单图无谓拔高 2~3 倍。 */
  seriesGroups?: readonly (readonly Series[])[];
  /** 是否将切片窗口边缘的单周沿用折后价纳入自动 Y 轴范围（缺省 true） */
  carrySingleGap?: boolean;
}): YScale {
  const scale = Math.min(Math.max(params.sliderScale, 0.5), 3);
  const end = (partial: Omit<YScale, 'sliderScale'>): YScale => ({ ...partial, sliderScale: scale });
  const perUsd = params.perUsd != null && params.perUsd > 0 ? params.perUsd : 1;

  const vals = collectVisibleValues(params.series, params.priceTypes, { carrySingleGap: params.carrySingleGap });
  if (!vals.length) {
    const seg = { min: 0, max: 100, pTop: 0, pH: MIN_CELLS * TICK_PX * scale };
    return end({ min: 0, max: 100, interval: 25, intervalUsd: 25, cells: MIN_CELLS, plotHeight: seg.pH, segs: [seg], breaks: [] });
  }

  const rawMin = Math.min(...vals);
  const rawMax = Math.max(...vals);
  // 单值/近单值退化（第二十轮起常见：RRP 稳定后，仅 RRP 视图 = 恒定价一条线）：
  // 轴跨度至少撑到量级的 2%，否则 interval 细于刻度可分辨度，整轴刻度显示同一个数
  const minSpan = Math.max(1, rawMax * 0.02);
  const degenerate = rawMax - rawMin < minSpan;
  const autoMin = degenerate ? (rawMin + rawMax) / 2 - minSpan / 2 : rawMin;
  const autoMax = degenerate ? (rawMin + rawMax) / 2 + minSpan / 2 : rawMax;
  // 用户上下限覆盖（第一百六十六轮）：拖柄值直接替换端点；
  // 单侧设置时若与对侧自动极值交叉（如清空 min 仅保留 max=600 < autoMin=850，或清空 max 仅保留 min=1500 > autoMax=1150），
  // 自动在无约束侧补足合法跨度，杜绝 min >= max 翻转或整组丢弃用户限位。
  const yMinRaw = params.yMin != null && Number.isFinite(params.yMin) ? Math.max(0, params.yMin) : null;
  const yMaxRaw = params.yMax != null && Number.isFinite(params.yMax) && params.yMax > 0 ? params.yMax : null;
  let yMinOv = yMinRaw;
  let yMaxOv = yMaxRaw;
  let axisMin = yMinOv ?? autoMin;
  let axisMax = yMaxOv ?? autoMax;
  if (yMinOv == null && yMaxOv != null && !(axisMax > axisMin)) {
    axisMin = 0;
  } else if (yMaxOv == null && yMinOv != null && !(axisMax > axisMin)) {
    axisMax = Math.max(yMinOv + 10, Math.ceil(yMinOv * 1.25));
  }
  if (!(axisMax > axisMin)) {
    // 两侧显式限位本身交叉等非法覆盖：整组失效回自动
    yMinOv = null;
    yMaxOv = null;
    axisMin = autoMin;
    axisMax = autoMax;
  }

  // ---- 0) 档位锚定 USD（第二十三轮）：niceStep 的档位量化对不同币种不成比例——同一数据
  //      USD 直接取档 100，RUB 值×80 后直接取档却得 5K（=62.5 USD/格），且断轴阈值/整格
  //      吸附随本币步长走，RUB 曾把 USD 会断的空白带吞掉（断轴消失）、格数 5→8 显"拉伸"。
  //      修法 = 轴模型全链路（断轴检测/呼吸位/吸附/格数/像素分配）都在 USD 等值空间
  //      计算（下述 *U 值），输出时仅两处换算回本币：段域 ×perUsd、步长 tierLocal 吸附
  //      本币 nice 档（100×80=8000→10K）。perUsd=1 时 U 恒等 1，行为与旧版逐字节一致。
  const U = perUsd;
  const axisMinU = axisMin / U;
  const axisMaxU = axisMax / U;
  const rawSpanU = Math.max(1, axisMaxU - axisMinU);
  /** 本币显示步长 = USD 步长 × perUsd 吸附本币 nice 档；perUsd=1 时 niceStep 是不动点 */
  const tierLocal = (usdTier: number): number => niceStep(usdTier * U);

  // ---- 1) 空白带检测（第二十一轮改口径）：断轴只允许出现在**没有任何系列轨迹经过**
  //      的空白带——平滑曲线连续经过自身两点之间的全部中间值，因此每系列占用其自身
  //      [min,max]，区间合并后的空隙才是候选断点。旧口径（值点集合的相邻空隙）会把
  //      单产品自身的降价/涨价过程误判为"空白"压出断轴（用户：同一产品曲线过程中
  //      不应出现任何断点）。allowBreak=false 时整段跳过——cuts 为空 → 单段连续轴。
  //      （占用区间合并结果 mergedRanges 同时供段像素需求下限使用（第三十二轮））
  const interval0 = niceStep(rawSpanU / TARGET_CELLS);
  const includeCarryInRange = params.carrySingleGap !== false;
  const rangesOf = (list: readonly Series[]): { lo: number; hi: number }[] => {
    const out: { lo: number; hi: number }[] = [];
    for (const s of list) {
      const carriedMap = includeCarryInRange && params.priceTypes.discounted ? CARRIED_BY_PTS.get(s.points) : undefined;
      let lo: number | null = null;
      let hi: number | null = null;
      for (const pt of s.points) {
        const discVal = pt.price ?? carriedMap?.get(pt.bucketId) ?? null;
        const vs = [
          ...(params.priceTypes.discounted ? [discVal] : []),
          ...(params.priceTypes.rrp ? [pt.rrp] : []),
        ];
        for (const v of vs) {
          if (v == null) continue;
          const vu = v / U; // USD 等值空间
          lo = lo == null ? vu : Math.min(lo, vu);
          hi = hi == null ? vu : Math.max(hi, vu);
        }
      }
      if (lo != null && hi != null) out.push({ lo, hi });
    }
    return out;
  };
  const ranges = rangesOf(params.series);
  const panelRangeGroups = params.seriesGroups && params.seriesGroups.length > 0
    ? params.seriesGroups.map((grp) => rangesOf(grp))
    : null;
  ranges.sort((a, b) => a.lo - b.lo);
  const mergedRanges: { lo: number; hi: number }[] = [];
  for (const r of ranges) {
    const last = mergedRanges[mergedRanges.length - 1];
    if (last != null && r.lo <= last.hi) last.hi = Math.max(last.hi, r.hi);
    else mergedRanges.push({ ...r });
  }
  const hasManualLimit = yMinOv != null || yMaxOv != null;
  const candidates: { at: number; gap: number }[] = []; // at = 空白带下缘值（簇间分割线）
  // 手动激活 yMin / yMax 时强制禁用自动断轴（breaks: []），防止手动边界与自动断裂分割点交叉反转段域
  if (params.allowBreak !== false && !hasManualLimit) {
    for (let i = 1; i < mergedRanges.length; i++) {
      const gap = mergedRanges[i].lo - mergedRanges[i - 1].hi;
      if (gap >= Math.max(rawSpanU * BREAK_GAP_RATIO, interval0 * 2))
        candidates.push({ at: (mergedRanges[i - 1].hi + mergedRanges[i].lo) / 2, gap });
    }
    candidates.sort((a, b) => b.gap - a.gap);
  }
  const cuts = candidates.slice(0, BREAK_MAX).map((c) => c.at).sort((a, b) => a - b);
  // 段最小占比约束：切出的段至少占 8%，否则弃切（合回）
  const validCuts: number[] = [];
  for (const cut of cuts) {
    const bounds = [axisMinU, ...validCuts, cut, axisMaxU];
    let ok = true;
    for (let i = 1; i < bounds.length; i++) {
      if (bounds[i] - bounds[i - 1] < rawSpanU * SEG_MIN_RATIO) ok = false;
    }
    if (ok) validCuts.push(cut);
  }

  // ---- 2) 段域紧贴数据簇（第八轮修订）：断裂内缘只让出 0.6×interval0 的呼吸位，
  //      不再把空白带中点当边界——否则段内侧残留大片无值区和无义刻度（用户反馈）。
  //      外缘（全域最底/最顶）留 6%，按最终 interval 吸附整格。（全部 USD 空间值）
  //      第一百六十六轮：该侧有用户限位时外缘不再加垫、不再吸附——拖柄值已按
  //      interval 整格吸附（提交侧同口径），轴缘 = 用户值精确落边，否则 6% 垫 +
  //      向上取整会把拖到的上限又顶回原位（拖了没动，真机验收发现）
  const dataBounds = [axisMinU, ...validCuts, axisMaxU];
  const innerPad = interval0 * 0.6;
  // 外缘垫演进（2026-12-10 Eason）：数值卡片已统一放图下方，顶部无需再为浮卡预留 18% 白带；
  // 激进收紧至上 2.5% / 下 4%，消除曲线顶缘上方的大片空白。
  const padLo = yMinOv != null ? 0 : -rawSpanU * 0.04;
  const padHi = yMaxOv != null ? 0 : -rawSpanU * 0.025;
  const segDomains: { min: number; max: number }[] = [];
  for (let i = 0; i < dataBounds.length - 1; i++) {
    const lo = dataBounds[i] + (i === 0 ? padLo : innerPad);
    const hi = dataBounds[i + 1] - (i === dataBounds.length - 2 ? padHi : innerPad);
    segDomains.push({ min: lo, max: hi });
  }
  const pseudoSpan0 = segDomains.reduce((acc, d) => acc + (d.max - d.min), 0);
  const snapWith = (cand: number): { lo: number; hi: number; pseudoSpan: number; cells: number } => {
    const first = segDomains[0];
    const last = segDomains[segDomains.length - 1];
    const lo = yMinOv != null ? Math.max(0, first.min) : Math.max(0, Math.floor(first.min / cand) * cand);
    const anchorMin = segDomains.length === 1 ? lo : last.min;
    const fullHi = anchorMin + cand * Math.ceil((last.max - anchorMin) / cand - 1e-9);
    // 顶部激进收紧（2026-12-10 Eason）：若向上整格吸附在数据顶上留下 >35% 步长的空白（如 1027 被拉到 1200），
    // 按 1/4 步长紧贴收口，同时维持主刻度按 cand 等距排布。
    const tightStep = cand / 4;
    const tightHi =
      yMaxOv != null
        ? last.max
        : fullHi - last.max > cand * 0.35
          ? Math.min(fullHi, anchorMin + tightStep * Math.ceil((last.max - anchorMin) / tightStep - 1e-9))
          : fullHi;
    const hi = tightHi;
    // 两端向外吸附扩展都使跨度变大（底缘下移 + 顶缘上移）
    const pseudoSpan = pseudoSpan0 + (first.min - lo) + (hi - last.max);
    return { lo, hi, pseudoSpan, cells: clampInt(pseudoSpan / cand, MIN_CELLS, MAX_CELLS) };
  };
  const intervalRaw = niceStep(pseudoSpan0 / TARGET_CELLS);
  const intervalCont = niceStep((rawSpanU * 1.065) / TARGET_CELLS);
  // 冻结自适应（第一百六十八轮）：步长直接沿用冻结值，不再选档、不再滞回
  let interval = params.freeze ? params.freeze.intervalUsd : segDomains.length > 1 ? Math.max(intervalRaw, intervalCont) : intervalRaw;
  let snapped = snapWith(interval);
  let finalInterval = interval;
  const prevInterval = params.prev?.intervalUsd;
  if (!params.freeze && prevInterval && prevInterval !== interval) {
    const cand = snapWith(prevInterval);
    if (cand.cells >= STICKY_MIN_CELLS && cand.cells <= STICKY_MAX_CELLS) {
      snapped = cand;
      finalInterval = prevInterval;
    }
  }
  segDomains[0].min = snapped.lo;
  segDomains[segDomains.length - 1].max = snapped.hi;
  const pseudoSpan = snapped.pseudoSpan;
  // 步长冻结（第一百六十九轮修正）：格数恒按范围自然伸缩（cells = span/步长）——
  // 拖动上下限加宽/收窄范围时 Y 轴整体变高/变矮，每格像素高（TICK_PX×伸缩倍率）
  // 恒定，线的纵向比例完全不变形
  const cells = clampInt(pseudoSpan / finalInterval, MIN_CELLS, MAX_CELLS);
  const availPx = Math.round(cells * TICK_PX * scale);

  // ---- 2.5) 段像素需求下限（第三十二轮）：与段值域相交的系列数 × 每系列保底像素
  //      （× 伸缩倍率，滑杆语义不变）。占比份额低于需求时抬升该段，plotHeight 相应
  //      增长（高度自适应的系列数维度）；无一段触需时与旧口径逐字节一致。
  //      第八十九轮修「Y 轴自适应失效」：按**每系列**区间（ranges）计数而非合并后
  //      的 mergedRanges——多产品价格带互相重叠时合并会把 18 个系列折叠成 4 个
  //      区间，need 被低估 4 倍，名称塔整体溢出绘图域（名称超域根因之二）
  const segBaseH = segDomains.map(
    (d) => Math.max(12, Math.round(((d.max - d.min) / pseudoSpan) * availPx)),
  );
  const segFinalH = segDomains.map((d, i) => {
    let n = 0;
    if (panelRangeGroups) {
      for (const grp of panelRangeGroups) {
        let gCount = 0;
        for (const r of grp) {
          if (r.lo <= d.max && r.hi >= d.min) gCount++;
        }
        if (gCount > n) n = gCount;
      }
    } else {
      for (const r of ranges) {
        if (r.lo <= d.max && r.hi >= d.min) n++;
      }
    }
    // 2026-11-27：需求按实际系列数计（原钳到 SERIES_PX_CAP = 16），图体随线数适应
    const need = n * Math.max(MIN_PX_PER_SERIES, NAME_PX_PER_SERIES) * scale;
    return Math.round(need) > segBaseH[i] ? Math.round(need) : segBaseH[i];
  });
  const grown = segFinalH.some((h, i) => h > segBaseH[i]);
  // 第五十四轮追补②：需求下限只准长不准缩——外缘整格吸附留下的空档使段占比
  // ×availPx 低于 availPx 本身，原 grown 分支会让总高跌破 cells×TICK_PX
  // （每格高度标尺失效，周→季可缩 80px）；钳回 availPx 保底。
  const plotHeight =
    Math.max(availPx, grown ? segFinalH.reduce((a, b) => a + b, 0) : 0) + (segDomains.length - 1) * BREAK_PX;

  // ---- 3) 像素分配：值高在上；段高 ∝ 跨度（需求下限抬升见 2.5）；段间插入断裂条 ----
  const segs: ScaleSeg[] = [];
  const breaks: number[] = [];
  let cursor = 0; // 自顶向下累计
  for (let i = segDomains.length - 1; i >= 0; i--) {
    const d = segDomains[i];
    const h = segFinalH[i];
    segs.push({ min: d.min, max: d.max, pTop: cursor, pH: h });
    cursor += h;
    if (i > 0) {
      breaks.push(cursor + BREAK_PX / 2);
      cursor += BREAK_PX;
    }
  }

  // 出口换算回本币（第二十三轮）：段域/极值 ×perUsd；步长吸附本币 nice 档（tick 值
  // 与 fmtAxisTick 用本币 interval），USD 空间步长随行带出供滞回跨币种复现
  return end({
    min: segDomains[0].min * U,
    max: segDomains[segDomains.length - 1].max * U,
    interval: tierLocal(finalInterval),
    intervalUsd: finalInterval,
    cells,
    plotHeight,
    segs: segs.map((s) => ({ ...s, min: s.min * U, max: s.max * U })),
    breaks,
    ...(yMinOv != null ? { manualMin: true } : {}),
    ...(yMaxOv != null ? { manualMax: true } : {}),
  });
}

/** 段内刻度值（interval 整数倍，升序） */
export function segTicks(seg: ScaleSeg, interval: number): number[] {
  const out: number[] = [];
  for (let v = Math.ceil(seg.min / interval) * interval; v <= seg.max + 1e-9; v += interval) {
    out.push(Math.round(v * 100) / 100);
  }
  return out;
}

// ---------------- 几何（canvas 与 DOM 覆盖层共用的纯公式） ----------------

export interface Geom {
  gridLeft: number;
  plotLeft: number;
  plotTop: number;
  plotWidth: number;
  plotHeight: number;
  scale: YScale;
  n: number; // 桶数
}

/** 促销热力带所需的横向几何原语（第十五轮：与时间轴逐像素对齐；由 Chart.onGeom 上报，
 *  只含动画/高度无关的三个字段，避免过渡帧连坐重渲染） */
export interface StripGeom {
  plotLeft: number;
  plotWidth: number;
  n: number;
}

/** 点位置=桶中点（category + boundaryGap） */
export function xPxOf(g: Geom, i: number): number {
  return g.plotLeft + (g.plotWidth / g.n) * (i + 0.5);
}

/** 分段线性映射：值 → 像素 y（容器绝对坐标；越界线性外推由绘图区 clipPath / ECharts clip 按真实倾角裁切，拒绝把高价压扁成轴顶伪直线） */
export function yPxOf(g: Geom, v: number): number {
  const segs = g.scale.segs;
  let idx = 0;
  for (let i = 0; i < segs.length; i++) {
    idx = i;
    if (v >= segs[i].min) break; // segs 自上而下（值域降序），找到首个 min ≤ v 的段
  }
  const seg = segs[idx];
  // 断轴中间折叠带（segs[idx].max < v < segs[idx - 1].min）：在断裂条上下缘之间线性过渡
  if (idx > 0 && v > seg.max) {
    const prev = segs[idx - 1];
    const prevBot = prev.pTop + prev.pH;
    const gapT = (prev.min - v) / Math.max(1e-9, prev.min - seg.max);
    return g.plotTop + prevBot + gapT * (seg.pTop - prevBot);
  }
  const t = (seg.max - v) / Math.max(1e-9, seg.max - seg.min);
  return g.plotTop + seg.pTop + t * seg.pH;
}

/** 值是否落在当前 Y 轴显示范围内（越界点由曲线裁剪承接，不画越界标签与悬浮点徽标） */
export function isValueInScale(scale: Pick<YScale, 'min' | 'max'>, v: number): boolean {
  return v >= scale.min - 1e-6 && v <= scale.max + 1e-6;
}

/** 读取外部导航/分享链接带入的初始区间框选参数（br=<start>..<end> & rm=trend），忽略同会话测试 teardown 遗留态 */
export function readInitialUrlBrushSeed(): {
  startId: string;
  endId: string;
  mode: 'extreme' | 'trend' | null;
} | null {
  if (typeof window === 'undefined') return null;
  try {
    const st = window.history.state as { __lplBrushLive?: unknown } | null;
    if (st?.__lplBrushLive === true && typeof sessionStorage !== 'undefined' && sessionStorage.length === 0) {
      return null;
    }
    const q = new URLSearchParams(window.location.search);
    const br = q.get('br');
    if (!br) return null;
    const rm = q.get('rm');
    const mode: 'extreme' | 'trend' | null = rm === 'trend' || rm === 'extreme' ? rm : null;
    const parts = br.split('..');
    const sId = parts[0]?.trim() ?? '';
    const eId = (parts[1] ?? parts[0])?.trim() ?? '';
    return sId && eId ? { startId: sId, endId: eId, mode } : null;
  } catch {
    return null;
  }
}

/** 将当前区间框选与读数方式同步写回地址栏（支持「分享」复制链接与刷新还原） */
export function syncBrushUrlParams(br: string | null, rm: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (br) url.searchParams.set('br', br);
    else url.searchParams.delete('br');
    if (rm) url.searchParams.set('rm', rm);
    else url.searchParams.delete('rm');
    const prevState =
      window.history.state && typeof window.history.state === 'object'
        ? (window.history.state as Record<string, unknown>)
        : {};
    if (br) {
      window.history.replaceState({ ...prevState, __lplBrushLive: true }, '', url);
    } else {
      const copy = { ...prevState };
      delete copy.__lplBrushLive;
      window.history.replaceState(Object.keys(copy).length > 0 ? copy : null, '', url);
    }
  } catch {
    /* ignore */
  }
}

/** 计算给定系列集在当前价格类型下的真实数据极值（供 Y 轴手动上下限防交叉自调使用） */
export function seriesDataBoundsOf(
  list: readonly Series[],
  priceTypes: { discounted: boolean; rrp: boolean },
): { dataMin: number | null; dataMax: number | null } {
  let lo: number | null = null;
  let hi: number | null = null;
  for (const s of list) {
    for (const pt of s.points) {
      if (priceTypes.discounted && pt.price != null) {
        lo = lo == null ? pt.price : Math.min(lo, pt.price);
        hi = hi == null ? pt.price : Math.max(hi, pt.price);
      }
      if (priceTypes.rrp && pt.rrp != null) {
        lo = lo == null ? pt.rrp : Math.min(lo, pt.rrp);
        hi = hi == null ? pt.rrp : Math.max(hi, pt.rrp);
      }
    }
  }
  return { dataMin: lo, dataMax: hi };
}

/** Y 轴手动上下限提交归一：仅与显式对侧（cur.min / cur.max）比对（min ≥ 0 且两侧同设时 max > min），
 *  不再按 baseScale.min + baseScale.interval 阻断窄区间缩放（如 [0, 1400] → [0, 150] 或在 [800, 1300] 输入上限 600）；
 *  当对侧为自动（null）且新上限 ≤ 自动数据下界时，自动下调 min（scaleMin=0 取 0，否则取 floor(max*0.5)），避免 computeYAxis 因交叉回退。 */
export function resolveNextYLimit(
  cur: { min: number | null; max: number | null },
  kind: 'min' | 'max',
  v: number | null,
  bounds?: { scaleMin?: number | null; scaleMax?: number | null; dataMin?: number | null; dataMax?: number | null },
): { min: number | null; max: number | null } {
  const scaleMin = bounds?.scaleMin ?? 0;
  const autoMin = Math.max(scaleMin, bounds?.dataMin ?? scaleMin);
  const scaleMax = bounds?.scaleMax ?? null;
  const autoMax = bounds?.dataMax ?? scaleMax;
  if (v == null || !Number.isFinite(v)) {
    if (kind === 'min') {
      const remMax = cur.max != null && Number.isFinite(cur.max) && cur.max > 0 ? cur.max : null;
      return { min: null, max: remMax };
    }
    const remMin = cur.min != null && Number.isFinite(cur.min) && cur.min >= 0 ? cur.min : null;
    return { min: remMin, max: null };
  }
  if (kind === 'max') {
    let nextMax = Math.max(1, v);
    let nextMin = cur.min;
    if (nextMin != null) {
      if (nextMax <= nextMin) {
        nextMin = nextMax <= 1 ? 0 : Math.max(0, Math.floor(nextMax * 0.5));
        if (nextMax <= nextMin) nextMax = nextMin + 1;
      }
    } else if (nextMax <= autoMin) {
      nextMin = scaleMin <= 0 ? 0 : Math.max(0, Math.floor(nextMax * 0.5));
      if (nextMax <= nextMin) nextMin = 0;
    }
    return { min: nextMin, max: nextMax };
  }
  const nextMin = Math.max(0, v);
  let nextMax = cur.max;
  if (nextMax != null) {
    if (nextMin >= nextMax) {
      nextMax = Math.max(nextMin + 1, Math.ceil(nextMin * 1.25));
    }
  } else if (autoMax != null && nextMin >= autoMax) {
    nextMax = Math.max(nextMin + 10, Math.ceil(nextMin * 1.25));
  }
  return { min: nextMin, max: nextMax };
}

/** ECharts 归一化伪值（0..1，ECharts 值轴自下而上）：值轴隐藏后，几何全部由分段映射决定。
 *  数据喂伪值、DOM 用 yPxOf，两者同源恒一致（注意方向翻转：y 大 → 伪值大）。 */
export function yNormOf(g: Geom, v: number): number {
  return 1 - (yPxOf(g, v) - g.plotTop) / Math.max(1, g.plotHeight);
}

// ---------------- 价格档位（§7.1 tier_code 口径；左轴档位带，仅 USD） ----------------
// tier_code 按上市价 USD 归档，档位阶梯按产业取自 dimTier（aggregate.tierBandsOf）。
// 本币（RUB）映射未定义（汇率波动），故档位带只在 USD 币种下渲染。

// ---------------- 桶（§6.5 刷选 / §6.3 下钻） ----------------

export interface Bucket {
  id: string; // 周 YYYYWW / 月 YYYYMM / 季 YYYYQn（字符串比较）
  xLabel: string; // 周=周三 MM-DD / 月=YYYYMM / 季=YYYYQn（与 aggregate 同口径）
}

/** 枚举筛选范围内的全部桶。
 *  周 = dimTime 周行（与 dataModel/aggregate.buildBuckets 同口径）。
 *  2026-11-29 审计修复 P1-1：月 / 季 = 数据全集（dataBucketRange）内的日历月 / 季枚举，
 *  再截取 [startId, endId]——与取数层出点用的区间函数同源。全集仍钳在数据范围内，
 *  越界的 startId / endId 不凭空造桶。 */
export function enumerateBuckets(g: Granularity, startId: string, endId: string): Bucket[] {
  if (g === 'week') {
    return dimTime
      .filter((r) => r.week_id >= startId && r.week_id <= endId)
      .map((r) => ({ id: r.week_id, xLabel: r.week_wed_date.slice(5) }));
  }
  if (dimTime.length === 0) return [];
  const [lo, hi] = dataBucketRange(g);
  return calendarBucketIdsBetween(g, lo, hi)
    .filter((id) => id >= startId && id <= endId)
    .map((id) => ({ id, xLabel: id }));
}

/** 序列点与桶表的同长同序不变量（2026-11-29 审计修复 P1-1）：看板 visSeries、宽表列头、
 *  量价页成本 / 销量都按「points[i] ↔ buckets[i]」下标对齐（points.slice(win.s, win.e + 1)
 *  对 buckets.slice(win.s, win.e + 1)），任何一侧多出 / 少一个桶，之后的列全部错读。
 *  违反即抛错并点名系列与首个错位位；供回归测试断言（buildSeries ↔ enumerateBuckets
 *  的输出、切片后的 visSeries ↔ 列头都应恒成立）。 */
export function assertSeriesBucketAligned(
  series: ReadonlyArray<Pick<Series, 'key' | 'points'>>,
  buckets: ReadonlyArray<{ id: string }>,
): void {
  for (const s of series) {
    if (s.points.length !== buckets.length) {
      throw new Error(
        `assertSeriesBucketAligned：系列「${s.key}」点数 ${s.points.length} ≠ 桶数 ${buckets.length}（points 与 buckets 不同长，下标不能对齐）`,
      );
    }
    for (let i = 0; i < buckets.length; i += 1) {
      if (s.points[i].bucketId !== buckets[i].id) {
        throw new Error(
          `assertSeriesBucketAligned：系列「${s.key}」下标 [${i}] 桶号错位：points=${s.points[i].bucketId}，buckets=${buckets[i].id}`,
        );
      }
    }
  }
}

// ---------------- 时间轴刻度计划（第一百一十九轮；第一百二十三轮改口径） ----------------
// 统一格式（用户撤销第一百一十九轮的边界完整格式规定）：刻度主行恒短格式——
// 周 = MM-DD / 月 = MM / 季 = Qn，图轴两端与查看窗口两端（marks）也不例外，只作加粗
// 区分；年份独立成第二行——最左侧显示的刻度恒带年份，其余显示刻度与上一显示刻度
// 之间发生换年的那根带年份。完整格式 fullBucketLabel 只保留给 aria-valuetext 等
// 无障碍文案，视觉上不再出现。三个消费方同源：图轴（chartModel）、刷选轨道
// （XBrush / 面板独立轨道）。

/** 桶完整时间文案：周 = 锚日 YYYYMMDD / 月 = YYYYMM / 季 = YYYYQn（dimTime 未含该周时回退桶号）。
 *  第一百二十三轮起视觉刻度不再使用，只留给 aria-valuetext 等无障碍文案。 */
export function fullBucketLabel(g: Granularity, id: string): string {
  if (g === 'week') {
    const r = dimTime.find((x) => x.week_id === id);
    return r ? r.week_wed_date.replace(/-/g, '') : id;
  }
  return id;
}

/** 桶短文案：周 = Wxx（2026-11-17 Eason：默认只写周序，年份信息走 yearText
 *  独立行、只在跨年处出现；原第一百五十二轮「自带年份 YYYYWxx」口径退役）；
 *  月 = MM / 季 = Qn */
export function shortBucketLabel(g: Granularity, id: string): string {
  if (g === 'week') {
    return /^\d{6}$/.test(id) ? `W${id.slice(4)}` : id;
  }
  if (g === 'month') return id.slice(4);
  return `Q${id.slice(5)}`;
}

function bucketYearOf(g: Granularity, id: string): string {
  // 周取桶号年（第一百五十二轮：与 YYYYWxx 标签同源——原按锚日取年，W01 锚日
  // 落上一年时跨年判定会和标签年差一拍）
  return id.slice(0, 4);
}

export interface AxisTickPlan {
  /** 展示刻度的下标（升序；含边界刻度） */
  indexes: number[];
  /** 边界刻度（查看窗口两端 / 图轴两端）：恒显示，供消费方加粗/区分，不再改变文案格式 */
  isEdge: (i: number) => boolean;
  /** 主行文案：恒短格式（周 = MM-DD / 月 = MM / 季 = Qn；边界刻度同样短格式） */
  dateText: (i: number) => string;
  /** 副行年份：最左侧显示的刻度恒有值；其余刻度与上一显示刻度之间换年才有值
   *  （第一百二十三轮：边界刻度不再例外——年份一律走第二行） */
  yearText: (i: number) => string | null;
}

/** 刻度计划：marks（图轴两端 / 查看窗口两端）恒显示（加粗短格式）；中间按 step 抽稀；
 *  与 mark 距离 ≤1 的抽稀刻度让位，防边界刻度与相邻刻度叠字。 */
export function axisTickPlan(g: Granularity, ids: string[], step: number, marks: number[]): AxisTickPlan {
  const n = ids.length;
  const markSet = new Set(marks.filter((m) => m >= 0 && m < n));
  const raw: number[] = [];
  for (let i = 0; i < n; i += Math.max(1, step)) raw.push(i);
  const candidates = [...new Set([...raw, ...markSet])].sort((a, b) => a - b);
  const indexes = candidates.filter((i) => markSet.has(i) || ![...markSet].some((m) => Math.abs(m - i) <= 1));
  return finishTickPlan(g, ids, indexes, markSet);
}

/** 图内横轴专用（2026-12-03 Eason：「底部这个时间轴刻度必须要时刻保持等分，现在存在非等分
 *  场景，很奇怪」）：不再把首末刻度并进抽稀序列——此前「每隔 step 个 + 末周必标」，末周离上一个
 *  刻度不足 step 时就挤上去（W38 W42 W46 W48）。改为自末桶起按 step 等距往前排，末桶恒标
 *  （最新一周），首桶只在整除时才轮到；年份副行口径同 axisTickPlan。 */
export function evenAxisTickPlan(g: Granularity, ids: string[], step: number): AxisTickPlan {
  const n = ids.length;
  const st = Math.max(1, step);
  const indexes: number[] = [];
  for (let i = n - 1; i >= 0; i -= st) indexes.push(i);
  indexes.reverse();
  return finishTickPlan(g, ids, indexes, new Set<number>());
}

/** 横轴相邻刻度的最小像素间距（周刻度 Wxx 在 13px 下约 27px 宽 + 7px 安全间隙）：
 *  低于它 ECharts hideOverlap 会自行藏标签——它从左往右藏，末桶反而留得住，又变回不等分。 */
export const AXIS_TICK_MIN_PITCH = 34;

/** 图内横轴刻度步长：目标约 9 个刻度，且不小于像素间距下限（窄图自动跳更稀） */
export function evenAxisTickStep(n: number, plotWidth: number): number {
  const px = n > 0 && plotWidth > 0 ? plotWidth / n : Infinity;
  return Math.max(1, Math.ceil(n / 9), Math.ceil(AXIS_TICK_MIN_PITCH / px));
}

function finishTickPlan(g: Granularity, ids: string[], indexes: number[], markSet: Set<number>): AxisTickPlan {
  const yearOf = (i: number): string => bucketYearOf(g, ids[i]);
  return {
    indexes,
    isEdge: (i) => markSet.has(i),
    dateText: (i) => shortBucketLabel(g, ids[i]),
    yearText: (i) => {
      const k = indexes.indexOf(i);
      if (k < 0) return null;
      // 周（2026-11-17 Eason）：短文案已改 Wxx，年份只在跨年刻度出现——最左侧
      // 不再恒带年份。月/季短文案（MM/Qn）不含年份信息，最左侧恒带保持原口径。
      if (k === 0) return g === 'week' ? null : yearOf(i);
      const prev = indexes[k - 1];
      for (let m = prev + 1; m <= i; m++) {
        if (yearOf(m) !== yearOf(m - 1)) return yearOf(m); // 与上一显示刻度之间换年
      }
      return null;
    },
  };
}

/** 像素让位（第一百二十三轮）：轨道两端拖柄标签的像素区间（edges）与中间刻度标签
 *  （labels，均 = 中心点 x + 宽 w）相交（含 gap 安全间距）时该中间刻度整组隐藏。
 *  窄轨道下按桶数让位仍会叠字（拖柄两侧短标签压住灰色刻度），改为消费方量出
 *  文本实宽后按像素判定；labels/edges 顺序对应返回的隐藏位数组。 */
export interface TickPixelBox {
  x: number;
  w: number;
}

export function hideOverlappingTicks(labels: TickPixelBox[], edges: TickPixelBox[], gap: number): boolean[] {
  const hit = (a: TickPixelBox, b: TickPixelBox): boolean =>
    a.x - a.w / 2 - gap < b.x + b.w / 2 && b.x - b.w / 2 - gap < a.x + a.w / 2;
  return labels.map((l) => edges.some((e) => hit(l, e)));
}

/** 时点页签日期（第五十四轮追补①）：窗口末桶内最新日历周 → 周三锚日 MM-DD。 *  月/季粒度不再显示 2026-10 / 2026Q4——时点恒为「最新那一周对应的那一天」
 *  （用户：时点随粒度在 10-07 / 2026-10 / 2026Q4 之间跳变，后两者不是「一天」）。
 *  窗口平移到过去时跟随窗口（与摘要条数值口径一致），找不到回退 null。 */
export function bucketLatestWeekLabel(g: Granularity, bucketId: string): string | null {
  if (g === 'week') {
    const r = dimTime.find((x) => x.week_id === bucketId);
    return r ? r.week_wed_date.slice(5) : null;
  }
  let best: { week_id: string; week_wed_date: string } | null = null;
  for (const r of dimTime) {
    if ((g === 'month' ? r.month_id : r.quarter_id) !== bucketId) continue;
    if (!best || r.week_id > best.week_id) best = r;
  }
  return best ? best.week_wed_date.slice(5) : null;
}

/** 桶锚日（第110轮，图下「核心信息明细」日期列用）：周 = 该周周三 ISO 日期；
 *  月/季 = 桶内最后一个周三。dimTime 查不到返回 null（渲染层显示 —）。
 *  dimTime 没有该月 / 季周行的桶按日历取该月 / 季最后一个周三，仅桶 id 非法才返回 null。 */
export function bucketAnchorDate(g: Granularity, bucketId: string): string | null {
  if (g === 'week') {
    return dimTime.find((x) => x.week_id === bucketId)?.week_wed_date ?? null;
  }
  let best: string | null = null;
  let bestWeek = '';
  for (const r of dimTime) {
    if ((g === 'month' ? r.month_id : r.quarter_id) !== bucketId) continue;
    if (r.week_id > bestWeek) {
      bestWeek = r.week_id;
      best = r.week_wed_date;
    }
  }
  return best ?? calendarWednesdaysOfBucket(g, bucketId)?.last ?? null;
}

/** 月 / 季桶在日历上的首、末周三（ISO 日期）：dimTime 无该桶周行时锚日与日期覆盖区间
 *  按纯日历给（2026-11-29 审计修复 P1-1）。桶 id 非法（月号不在 1–12 / 季号不在 1–4）→ null。 */
function calendarWednesdaysOfBucket(g: Granularity, bucketId: string): { first: string; last: string } | null {
  const DAY = 86400000;
  const WEDNESDAY = 3;
  const m = g === 'month' ? /^(\d{4})(\d{2})$/.exec(bucketId) : /^(\d{4})Q([1-4])$/.exec(bucketId);
  if (!m) return null;
  const n = Number(m[2]);
  if (g === 'month' && (n < 1 || n > 12)) return null;
  const year = Number(m[1]);
  const firstMonth = g === 'month' ? n - 1 : (n - 1) * 3;
  const lastMonth = g === 'month' ? firstMonth : firstMonth + 2;
  const monthStart = Date.UTC(year, firstMonth, 1);
  const monthEnd = Date.UTC(year, lastMonth + 1, 0); // 次月第 0 天 = 本月末日
  const firstWed = monthStart + (((WEDNESDAY - new Date(monthStart).getUTCDay()) + 7) % 7) * DAY;
  const lastWed = monthEnd - (((new Date(monthEnd).getUTCDay() - WEDNESDAY) + 7) % 7) * DAY;
  const iso = (t: number): string => new Date(t).toISOString().slice(0, 10);
  return { first: iso(firstWed), last: iso(lastWed) };
}

/** 分离共享轴列宽（第五十四轮追补⑤）：只含实际轴元素——USD = 档位区块（含刻度区）+
 *  短横线，非 USD = 刻度文字区 + 短横线；与主图 estGridLeft 同口径（第九十轮签名收敛）。 */
export function splitAxisWidth(
  currency: CurrencyMode,
  showYTicks = true,
  showTiers = true,
  /** 第196轮整改2：仅刻度场景传入刻度文案集 → 宽随内容自适应（与 SplitAxisColumn
   *  tickTexts 同源同值，调用方不传 = 固定宽，量价页行为不变） */
  tickTexts?: readonly string[],
): number {
  return axisFixedWidth(currency, showYTicks, showTiers, tickTexts);
}

/** 周 id → 当前粒度桶 id（追补⑧：总览下钻焦点周跨粒度换算——总览迷你图是周度序列，
 *  看板可能停在月/季粒度，直接 findIndex 会找不到而跳过聚焦） */
export function bucketIdOfWeek(g: Granularity, weekId: string): string | null {
  if (g === 'week') return weekId;
  const r = dimTime.find((x) => x.week_id === weekId);
  if (!r) return null;
  return g === 'month' ? r.month_id : r.quarter_id;
}

/** 桶的日期覆盖区间（第三十四轮，大促背景带相交判定用）：周桶 = 锚周三 ±3 天；
 *  月/季桶 = 首末周周三 ±3 天。dimTime 未就绪时回退桶 id 自身（不会相交于合法日期）。
 *  dimTime 无该月 / 季周行的桶按日历首末周三 ±3 天给区间（否则大促带静默不出）。 */
export function bucketSpans(g: Granularity, buckets: Bucket[]): { start: string; end: string }[] {
  const DAY = 86400000;
  const utc = (s: string): number => {
    const [y, m, d] = s.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  const iso = (t: number): string => new Date(t).toISOString().slice(0, 10);
  const wedOf = new Map(dimTime.map((r) => [r.week_id, r.week_wed_date]));
  const weeksOfBucket = new Map<string, string[]>();
  if (g !== 'week') {
    const field = g === 'month' ? 'month_id' : 'quarter_id';
    for (const r of dimTime) {
      const arr = weeksOfBucket.get(r[field]);
      if (arr) arr.push(r.week_id);
      else weeksOfBucket.set(r[field], [r.week_id]);
    }
  }
  return buckets.map((b) => {
    const ids = g === 'week' ? [b.id] : (weeksOfBucket.get(b.id) ?? []).sort();
    let first = ids.length ? wedOf.get(ids[0]) : undefined;
    let last = ids.length ? wedOf.get(ids[ids.length - 1]) : undefined;
    if (!first || !last) {
      const calendar = g === 'week' ? null : calendarWednesdaysOfBucket(g, b.id);
      if (calendar) {
        first = calendar.first;
        last = calendar.last;
      }
    }
    if (!first || !last) return { start: b.id, end: b.id };
    return { start: iso(utc(first) - 3 * DAY), end: iso(utc(last) + 3 * DAY) };
  });
}

/** §6.5(新) 平移步长：月=1 月、季=1 季、周=4 周（箭头点击 / 拖窗口吸附均按整桶计） */
export function panStep(g: Granularity): number {
  return g === 'week' ? 4 : 1;
}

const bucketField = (g: Granularity): 'week_id' | 'month_id' | 'quarter_id' =>
  g === 'week' ? 'week_id' : g === 'month' ? 'month_id' : 'quarter_id';

/** §6.5 联动：粒度切换 → 窗口端点对齐新粒度桶边界（覆盖同一时间跨度） */
export function convertWindowIds(
  ids: [string, string],
  from: Granularity,
  to: Granularity,
): [string, string] | null {
  if (from === to) return ids;
  const f = bucketField(from);
  const t = bucketField(to);
  let lo: string | null = null;
  let hi: string | null = null;
  for (const r of dimTime) {
    if (r[f] >= ids[0] && r[f] <= ids[1]) {
      const v = r[t];
      if (lo == null || v < lo) lo = v;
      if (hi == null || v > hi) hi = v;
    }
  }
  return lo != null && hi != null ? [lo, hi] : null;
}

/** 数据全集的桶范围（当前粒度）。时间轨（合并图底部拖块、分图 / 品牌分列的面板时间轨）
 *  的轨道都 = 全时间轴：窗口可越出筛选范围平移（面板轨 2026-12-03 起同样全域，此前限定为
 *  筛选范围），越出时上层把筛选范围极值扩展到窗口端点（§6.5 第三轮口径）。 */
export function dataBucketRange(g: Granularity): [string, string] {
  const f = bucketField(g);
  let lo: string | null = null;
  let hi: string | null = null;
  for (const r of dimTime) {
    const v = r[f];
    if (lo == null || v < lo) lo = v;
    if (hi == null || v > hi) hi = v;
  }
  return lo != null && hi != null ? [lo, hi] : ['000001', '999999'];
}

/**
 * §6.5(新) 窗口整体平移（拖动中间蓝色窗口）：delta=平移桶数（右正左负），
 * clamp 在轨道 [lo, hi]（轨道 = 数据全集，窗口 ⊆ 轨道、宽度不变）。
 */
export function panWindow(s: number, e: number, lo: number, hi: number, delta: number): { s: number; e: number } {
  const len = e - s + 1;
  const ns = Math.min(Math.max(lo, s + delta), Math.max(lo, hi - len + 1));
  return { s: ns, e: ns + len - 1 };
}

/**
 * §6.5(新) 固定箭头步进：dir=−1 向过去（‹）、+1 向未来（›），窗口整体平移一个步长；
 * 窗口顶到数据边界时该方向平移量为 0（调用方据此置灰）。
 */
export function shiftWindow(
  s: number,
  e: number,
  n: number,
  step: number,
  dir: -1 | 1,
): { s: number; e: number } {
  const shift = dir === -1 ? Math.min(step, s) : Math.min(step, n - 1 - e);
  return { s: s + dir * shift, e: e + dir * shift };
}

/**
 * 窗口 id → 区间索引（渲染期钳取，幂等）。
 * bounds = 筛选范围 [rangeStart, rangeEnd]：窗口恒被钳入其中（范围缩小 → 窗口收缩），
 * ids=null 表示"整个筛选范围"；≥4 桶的最小窗约束也只在筛选范围内撑开，
 * 窄筛选（<4 桶）时窗口 = 整个筛选范围，不越界。
 */
export function normalizeWindow(
  buckets: Bucket[],
  ids: [string, string] | null,
  bounds?: [string, string],
): { s: number; e: number } {
  const n = buckets.length;
  if (n === 0) return { s: 0, e: -1 };
  const idxOf = (id: string): number => {
    const i = buckets.findIndex((b) => b.id === id);
    if (i >= 0) return i;
    if (id < buckets[0].id) return 0;
    if (id > buckets[n - 1].id) return n - 1;
    let a = 0;
    let b = n - 1;
    while (a < b) {
      const m = (a + b + 1) >> 1;
      if (buckets[m].id <= id) a = m;
      else b = m - 1;
    }
    return a;
  };
  let lo = 0;
  let hi = n - 1;
  if (bounds) {
    lo = Math.max(0, Math.min(n - 1, idxOf(bounds[0])));
    hi = Math.max(0, Math.min(n - 1, idxOf(bounds[1])));
    if (lo > hi) [lo, hi] = [hi, lo];
  }
  if (!ids) return { s: lo, e: hi };
  let s = Math.max(lo, Math.min(hi, idxOf(ids[0])));
  let e = Math.max(lo, Math.min(hi, idxOf(ids[1])));
  if (s > e) [s, e] = [e, s];
  e = Math.min(hi, e);
  if (e - s + 1 < MIN_WINDOW) {
    e = Math.min(hi, s + MIN_WINDOW - 1);
    s = Math.max(lo, e - MIN_WINDOW + 1);
  }
  return { s, e };
}

// ---------------- 窄屏默认可见段（第一百九十轮，外部 UX 审计落地） ----------------

/** 窄屏默认可见段桶数：<640px 视口 + 周粒度 + 用户未手动设过窗口时，
 *  主图默认只看范围末端最近这么多个周桶——一屏周次过多时点距过密、触屏点选困难
 *  （审计 P1-5）。宽屏 / 月季粒度 / 手动窗口不经过本常量，行为与现状一致 */
export const NARROW_DEFAULT_BUCKETS = 12;

/**
 * 范围末端默认窗口（纯函数，单测见 __tests__/tailWindowIds.test.ts）：取桶 id 序
 * 末端 N 个桶的首尾 id（起点不足 N 个时钳到首桶 = 全量）。空序 / 非法段长 → null
 * （调用方回落「整个范围」现状行为）。
 */
export function tailWindowIds(ids: string[], len: number): [string, string] | null {
  if (ids.length === 0 || len <= 0) return null;
  return [ids[Math.max(0, ids.length - len)], ids[ids.length - 1]];
}

// ---------------- 默认查看窗口（2026-11-13 Eason 时间筛选单值化） ----------------

/**
 * 所选系列的数据跨度（全集桶下标区间）：任一点有折后价或 RRP 即算在售。
 * points 与全集 buckets 同长同序（buildSeries 按全集取数），下标可直接对齐
 * （不变量可由 assertSeriesBucketAligned 断言，2026-11-29 审计修复 P1-1）。
 * 无任何有值点 → null（调用方保持现范围不动）。
 */
export function seriesSpanRange(series: Series[]): [number, number] | null {
  let lo: number | null = null;
  let hi: number | null = null;
  for (const s of series) {
    const pts = s.points;
    for (let i = 0; i < pts.length; i++) {
      if (pts[i].price == null && pts[i].rrp == null) continue;
      if (lo == null || i < lo) lo = i;
      if (hi == null || i > hi) hi = i;
    }
  }
  return lo != null && hi != null ? [lo, hi] : null;
}

/** 默认窗口长度（按粒度）：周 8 桶（2026-11-17 Eason：选完产品默认只选中近 8 周，
 *  原 12 桶退役）/ 月 6 桶 / 季 4 桶。选完产品图表默认只展示近期窗口（右缘 = 最晚
 *  有价桶，左缘 = 往前推 N 桶）；更早历史靠底部时间拖块左拉（域左边界 = 数据最小周）。 */
export function defaultTailBuckets(g: Granularity): number {
  return g === 'week' ? 8 : g === 'month' ? 6 : 4;
}

/**
 * 默认时间范围 = 所选产品跨度末端向前取 N 桶（2026-11-13 取代自适应全程跨度）：
 * 端点 = span[1]（最晚有价桶，钳全集）；起点 = max(span[0], span[1] − N + 1)——
 * 跨度不足 N 桶时锚数据起点（不造空桶）。无桶/无跨度 → null（调用方保持现范围）。
 */
export function tailDefaultRange(
  buckets: Bucket[],
  span: [number, number] | null,
  g: Granularity,
): [string, string] | null {
  if (!buckets.length || !span) return null;
  const hi = Math.min(buckets.length - 1, span[1]);
  const lo = Math.max(0, span[0], hi - (defaultTailBuckets(g) - 1));
  return [buckets[lo].id, buckets[hi].id];
}

/** §6.3 下钻：季桶 → 该季月桶范围（2026Q3 → 202607..202609） */
export function quarterMonths(qid: string): [string, string] {
  const m = /^(\d{4})Q([1-4])$/.exec(qid);
  if (!m) return [qid, qid];
  const y = Number(m[1]);
  const q = Number(m[2]);
  const pad = (n: number) => String(n).padStart(2, '0');
  return [`${y}${pad((q - 1) * 3 + 1)}`, `${y}${pad(q * 3)}`];
}

/** §6.3 下钻：月桶 → 该月周桶范围（以 dimTime 为准） */
export function monthWeeks(mid: string): [string, string] | null {
  let lo: string | null = null;
  let hi: string | null = null;
  for (const r of dimTime) {
    if (r.month_id === mid) {
      if (lo == null || r.week_id < lo) lo = r.week_id;
      if (hi == null || r.week_id > hi) hi = r.week_id;
    }
  }
  return lo != null && hi != null ? [lo, hi] : null;
}

// ---------------- 缺采（§6.4；第二十四轮：仅虚线跨接，撤销空心插值点） ----------------


/** 缺采连续段（两侧都有有值点才会自然跨接）。2026-11-17 Eason 推翻第二十四轮
 *  「孤立有值点吸收」口径：孤点保留落点/标签，两侧各自虚线桥接到它——虚线逻辑
 *  全线一致（有值即锚点），不再出现「孤点被虚线直连越过」。 */
export function gapRuns(pts: SeriesPoint[]): [number, number][] {
  const runs: [number, number][] = [];
  let start = -1;
  for (let i = 0; i < pts.length; i++) {
    if (pts[i].missing) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      runs.push([start, i - 1]);
      start = -1;
    }
  }
  if (start >= 0) runs.push([start, pts.length - 1]);
  return runs.filter(([a, b]) => a - 1 >= 0 && b + 1 < pts.length);
}

/** 「缺周沿用」（2026-11-28 Eason）：中间只缺一周、且左右相邻周都有有值点的缺口——
 *  该周按上一周价格画平。返回可沿用周的下标。纯呈现层口径：数据点仍是 price=null /
 *  missing=true，沿用值只进画线层与悬停卡；标签 / 极值 / 区间量尺 / 明细表 / Agent
 *  都读 series.points，读不到沿用值。连续缺两周及以上、首尾缺口 → 不沿用。 */
export function carriedWeekIdxs(pts: SeriesPoint[]): number[] {
  const valued = (pt: SeriesPoint | undefined): boolean => pt != null && pt.price != null;
  const out: number[] = [];
  for (let i = 1; i < pts.length - 1; i++) {
    if (pts[i].missing && valued(pts[i - 1]) && valued(pts[i + 1])) out.push(i);
  }
  return out;
}

/** §6.4 周视图价格标签：仅价格发生变化后的第一个点（同价连续周不标；缺采不标、不打断比较链） */
export function weekLabeledIdx(pts: SeriesPoint[], useRrp: boolean): Set<number> {
  const out = new Set<number>();
  let last: number | null = null;
  pts.forEach((p, i) => {
    const v = useRrp ? p.rrp : p.price;
    if (v == null) return;
    if (last == null || v !== last) out.add(i);
    last = v;
  });
  return out;
}

// ---------------- 价差（§6.2 附框） ----------------

/** 价差 =（竞品−我司）/我司；蓝=竞品贵（有利，rich）、红=竞品便宜（我司更贵，cheap） */
export function diffPct(comp: number, own: number): { text: string; tone: 'rich' | 'cheap' } | null {
  if (!(own > 0)) return null;
  const pct = ((comp - own) / own) * 100;
  if (!Number.isFinite(pct)) return null;
  const r = Math.abs(pct) < 0.05 ? 0 : Math.round(pct * 10) / 10;
  const sign = r > 0 ? '+' : r < 0 ? '−' : '±';
  return { text: `${sign}${Math.abs(r).toFixed(1)}%`, tone: r > 0 ? 'rich' : 'cheap' };
}

// ---------------- 标签纵向避让（§6.2 多系列标签） ----------------

export interface AvoidItem {
  kind: 'price' | 'name';
  seriesKey: string;
  pointIdx: number;
  left: number; // 标签左右边界（px）
  right: number;
  top: number; // 期望 top（canvas 标签的默认位置）
  h: number;
  text: string;
  color: string;
  /** 必放项（系列名 + 首末/最大/最小）：冲突时纵向推挤；非必放项冲突即隐藏 */
  pinned?: boolean;
  /** 名称区宽度裁剪（>0 时 DOM 按此宽省略号截断，如名称预留带内） */
  maxW?: number;
  /** 名称项锚点（第三十二轮）：系列首点像素位置，避让推离超阈值时画引线到这 */
  anchorX?: number;
  anchorY?: number;
  /** 第196轮整改3（zone 模式恢复）：名称已按带内等距分布放置——渲染层按单行
   *  nowrap 药丸绘制（带宽按名称自适应预留，不换行） */
  zone?: boolean;
  /** 名称带两行药丸（2026-11-13 Eason）：行1 = 色点 + [品牌词（C5 起恒显，
   *  null = 品牌只在悬停出）] + 产品名（去配置后缀）、行2 = 配置 chip（非空才出）。
   *  仅传了 pillSpecOf 的 zone 项携带 */
  nameText?: string;
  brandWord?: string | null;
  cfgText?: string;
  /** 线型样例（2026-11-27 分列视图）：名称药丸前的线段样条按此虚线节律画——同品牌
   *  多条线同色，靠线型辨认；仅系列带 lineDash 时携带（金测序列化不受影响） */
  lineDash?: number[];
  /** 必放项的落位次序（2026-12-04 审计 A-14）：大的先按期望位落定，其余绕着它推挤；缺省 0 */
  pinPriority?: number;
  /** 传了 bottom 且这一项被底界吸收（放不下）时不输出——按「冲突即隐藏」处理；缺省照常输出 */
  dropSaturated?: boolean;
}

export interface AvoidResult {
  /** seriesKey → pointIdx → dy（相对默认位置的纵向偏移，喂给 ECharts label.offset）。
   *  只包含被保留的价格标签 —— 该 map 同时就是"可见标签集" */
  dy: Record<string, Record<number, number>>;
  /** 系列名标签（DOM 层渲染；seriesKey 用于回查品牌图标）。
   *  第三十二轮起带完整避让盒（w/h）与推离量 dy、锚点（anchorX/Y）——渲染层据此
   *  精确复位（含生命周期第二行）并画引线；金测以"盒互不相交"不变量钉住 */
  names: {
    x: number;
    y: number;
    w: number;
    h: number;
    dy: number;
    text: string;
    color: string;
    seriesKey: string;
    maxW?: number;
    anchorX: number;
    anchorY: number;
    /** 第196轮整改3：名称带内等距分布项（渲染单行 nowrap） */
    zone?: boolean;
    /** 名称带两行药丸（2026-11-13）：行1 产品名（去配置后缀）/ 品牌显示名（C5 起恒显，
     *  null = 只在悬停出）/ 行2 配置 chip（非空才出）；仅 zone 项携带 */
    nameText?: string;
    brandWord?: string | null;
    cfgText?: string;
    /** 线型样例（2026-11-27 分列视图）：见 AvoidItem.lineDash */
    lineDash?: number[];
  }[];
}

/**
 * 两遍式标签布局（确定性）：
 * 第一遍放必放项（pinned：系列名 + 每系列首/末/最大/最小值标签）——自下而上贪心，
 * 与 x 区间重叠的已放置标签保持间距，冲突时向上移（推挤量 = dy）。
 * 第二遍放次要候选（变价点等）——期望位无冲突才放置，冲突即隐藏：
 * 长窗口下宁缺不叠，杜绝旧版"逐个上推"堆出的数值高塔。
 * 2026-11-18 Eason「不能出现卡片重叠」：新增 bottom（绘图区底）——堆叠找位与
 * 最终落位都钳在绘图区内。此前无底界，多系列两行药丸总高超界时会一路下推溢出
 * 绘图区、落进量带与量带归属药丸叠置（真机复现）。
 */
/** 避让器强制的盒间纵向间隙（px）。名称带「整带降级」判定必须用同一个数（2026-12-04 审计 A-04）：
 *  此前判定按 1px 算「装得下」，避让器却按 4px 推开——临界高度下药丸被推到底界后相互叠住 */
export const AVOID_GAP = 4;

export function resolveCollisions(items: AvoidItem[], plotTop: number, bottom?: number): AvoidResult {
  const dy: Record<string, Record<number, number>> = {};
  const names: AvoidResult['names'] = [];
  const GAP = AVOID_GAP;
  const placed: { left: number; right: number; top: number; h: number; saturated?: boolean }[] = [];
  const collides = (l: number, r: number, t: number, h: number): boolean =>
    placed.some((q) => l < q.right && q.left < r && t < q.top + q.h + GAP && t + h + GAP > q.top);
  // 第一遍：必放项
  const pinned = items
    .filter((it) => it.pinned)
    // 落位次序大的先（A-14，缺省 0 = 不参与）；其后自下而上；同高左先（确定序）
    .sort((a, b) => (b.pinPriority ?? 0) - (a.pinPriority ?? 0) || b.top - a.top || a.left - b.left);
  for (const it of pinned) {
    let top = it.top;
    for (const q of placed) {
      // 饱和盒（底界钳制极端停住的）不作为上推基准——它位置已失真，以它为基准
      // 会连锁产生不成比例的上推（2026-11-18 审计 #5）；障碍判定照常参与
      if (q.saturated) continue;
      const xOverlap = it.left < q.right && q.left < it.right;
      if (xOverlap) top = Math.min(top, q.top - it.h - GAP);
    }
    top = Math.max(plotTop + 2, top);
    // clamp 到顶后仍可能与已放置标签重叠（多系列同时被裁出 Y 视野）→ 向下堆叠找空位；
    // 底界钳制（2026-11-18）：仅 zone 药丸与价格标签——下推不得越过绘图区底
    // （bottom − 盒高），极端放不下时停在底界（zone 由调用方先做「降级单行」保证
    // 装得下，此处只是兜底防线）。锚定模式名称塔保持旧语义（互不相交优先，
    // 金测「盒互不相交」钉此契约）；显式声明 dropSaturated 的项同样受底界约束（A-14）
    const clampBottom = bottom != null && (it.kind === 'price' || it.zone === true || it.dropSaturated === true);
    let saturated = false;
    // 向下找位的步数上限随已放置盒数走（2026-11-27）：原固定 64 步在几十条系列 +
    // 价格标签同带时不够走完堆叠，药丸会叠在一起；步数 ≥ 已放置盒数即保证能找到空位
    for (let guard = 0; guard < placed.length + 8; guard++) {
      const hit = placed.find(
        (q) =>
          it.left < q.right && q.left < it.right && top < q.top + q.h + GAP && top + it.h + GAP > q.top,
      );
      if (!hit) break;
      const next = hit.top + hit.h + GAP;
      const capped = clampBottom ? Math.min(next, bottom! - it.h) : next;
      if (capped <= top) { top = capped; saturated = clampBottom; break; } // 底界吸收后不再前进：停（标记饱和）
      top = capped;
    }
    if (clampBottom) {
      const capped = Math.max(plotTop + 2, Math.min(top, bottom! - it.h)); // 上界防御：盒高超绘图区的退化输入不再把标签顶到图上方
      if (capped < top) saturated = true;
      top = capped;
    }
    if (saturated && it.dropSaturated) continue; // 放不下的标注不画，也不占位（位子留给后面放得下的）
    placed.push({ left: it.left, right: it.right, top, h: it.h, ...(saturated ? { saturated: true } : {}) });
    if (it.kind === 'price') {
      (dy[it.seriesKey] ??= {})[it.pointIdx] = top - it.top;
    } else {
      names.push({
        x: it.left,
        y: top,
        w: it.right - it.left,
        h: it.h,
        dy: top - it.top,
        text: it.text,
        color: it.color,
        seriesKey: it.seriesKey,
        maxW: it.maxW,
        anchorX: it.anchorX ?? it.left,
        anchorY: it.anchorY ?? top,
        // 第196轮整改3：仅带内项带 zone 标记（锚定模式字段缺省，不进金测序列化）
        ...(it.zone ? { zone: true as const } : {}),
        // 两行药丸字段（2026-11-13）：仅带 pillSpecOf 的 zone 项携带（缺省不进序列化）
        ...(it.nameText != null
          ? {
              nameText: it.nameText,
              brandWord: it.brandWord ?? null,
              ...(it.cfgText ? { cfgText: it.cfgText } : {}),
            }
          : {}),
        // 线型样例（2026-11-27）：仅系列带 lineDash 时携带，其余调用方输出不变
        ...(it.lineDash ? { lineDash: it.lineDash } : {}),
      });
    }
  }
  // 第二遍：次要候选，冲突即隐藏
  const others = items
    .filter((it) => !it.pinned)
    .sort((a, b) => b.top - a.top || a.left - b.left);
  for (const it of others) {
    if (collides(it.left, it.right, it.top, it.h)) continue;
    placed.push({ left: it.left, right: it.right, top: it.top, h: it.h });
    (dy[it.seriesKey] ??= {})[it.pointIdx] = 0;
  }
  return { dy, names };
}

// ------------------------------------------------------------
// 量层面积模式（2026-11-05 Eason：面积应平滑 + 纵向渐变）：平滑段生成纯函数。
// 单调三次 Hermite（Fritsch–Carlson 切线）：曲线过全部点、不产生邻域外过冲
// （Catmull-Rom 会在陡变处下探基线以下，量带会出现破底假象）。
// 返回「C …C …」段串（调用方先 M/L 到首点再拼接），坐标恒成对。
// ------------------------------------------------------------
export function smoothAreaSegments(points: ReadonlyArray<{ x: number; y: number }>): string {
  const n = points.length;
  if (n < 2) return '';
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const dxs: number[] = [];
  const ms: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = xs[i + 1] - xs[i];
    dxs.push(dx);
    ms.push((ys[i + 1] - ys[i]) / (dx || 1e-6));
  }
  const tangents: number[] = new Array<number>(n);
  tangents[0] = ms[0];
  tangents[n - 1] = ms[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (ms[i - 1] * ms[i] <= 0) {
      tangents[i] = 0; // 局部极值点切线置平，杜绝过冲
    } else {
      const wx = dxs[i - 1] + dxs[i];
      tangents[i] = (3 * wx) / ((wx + dxs[i]) / ms[i - 1] + (wx + dxs[i - 1]) / ms[i]);
    }
  }
  let d = '';
  for (let i = 0; i < n - 1; i++) {
    const x0 = xs[i];
    const x1 = xs[i + 1];
    const h = x1 - x0;
    const c1y = ys[i] + (tangents[i] * h) / 3;
    const c2y = ys[i + 1] - (tangents[i + 1] * h) / 3;
    d += `C ${(x0 + h / 3).toFixed(1)} ${c1y.toFixed(1)} ${(x1 - h / 3).toFixed(1)} ${c2y.toFixed(1)} ${x1.toFixed(1)} ${ys[i + 1].toFixed(1)} `;
  }
  return d.trimEnd();
}

const CARRIED_BY_PTS = new WeakMap<readonly SeriesPoint[], ReadonlyMap<string, number>>();

/** 为派生/合并后的点列显式登记缺周沿用价格映射（即使 map 为空也强制写入 WeakMap，杜绝跨不连续窗口拼接后回退跑 carriedWeekIdxs 伪造沿用价） */
export function attachCarriedPrices(pts: readonly SeriesPoint[], map: ReadonlyMap<string, number>): void {
  CARRIED_BY_PTS.set(pts, map);
}

/** 读取点列的缺周沿用价格表（bucketId → 沿用上一周折后价），优先返回 sliceSeriesWindow 切片前捕获的全量沿用映射 */
export function carriedPriceMapOf(pts: readonly SeriesPoint[]): ReadonlyMap<string, number> {
  const attached = CARRIED_BY_PTS.get(pts);
  if (attached) return attached;
  const out = new Map<string, number>();
  for (const idx of carriedWeekIdxs(pts as SeriesPoint[])) {
    const held = pts[idx - 1]?.price;
    if (held != null) out.set(pts[idx].bucketId, held);
  }
  return out;
}

/** 读取点列在下标 idx 处的沿用折后价（支持窗口首尾单周缺口），非沿用周返回 null */
export function carriedPriceAt(pts: readonly SeriesPoint[], idx: number): number | null {
  const pt = pts[idx];
  if (!pt || !pt.missing || pt.price != null) return null;
  const attached = CARRIED_BY_PTS.get(pts);
  if (attached) return attached.get(pt.bucketId) ?? null;
  if (idx > 0 && idx < pts.length - 1 && pts[idx - 1]?.price != null && pts[idx + 1]?.price != null) {
    return pts[idx - 1]?.price ?? null;
  }
  return null;
}

/** 窗口内全部沿用周下标（含 sliceSeriesWindow 保留的窗口首尾单周沿用） */
export function carriedWeekIdxsInWindow(pts: readonly SeriesPoint[]): number[] {
  const attached = CARRIED_BY_PTS.get(pts);
  if (!attached) return carriedWeekIdxs(pts as SeriesPoint[]);
  const out: number[] = [];
  for (let i = 0; i < pts.length; i++) {
    const pt = pts[i];
    if (pt.missing && pt.price == null && attached.has(pt.bucketId)) out.push(i);
  }
  return out;
}

/** 窗口切片 + 边缘续接标记（PriceTrend / ColumnsView / PlatformCompareView 共用）：
 *  切出 [s, e] 点位区间，在切片前捕获全量单周缺口沿用价（使窗口首/末恰逢单周缺采时仍能识别其窗口外邻周实价），
 *  并标记首/末有价点在窗口外 1–2 桶内是否仍连续有价。 */
export function sliceSeriesWindow(list: Series[], s: number, e: number): Series[] {
  if (s > e) return [];
  const listed = (p?: SeriesPoint): boolean => !!p && (p.price != null || p.rrp != null);
  return list
    .map((x) => {
      const preMap = CARRIED_BY_PTS.get(x.points);
      const fullCarried = new Map<string, number>();
      if (preMap) {
        for (const [bid, val] of preMap) fullCarried.set(bid, val);
      } else {
        for (const idx of carriedWeekIdxs(x.points)) {
          const held = x.points[idx - 1]?.price;
          if (held != null) fullCarried.set(x.points[idx].bucketId, held);
        }
      }
      const points = x.points.slice(s, e + 1);
      const winCarried = new Map<string, number>();
      for (const pt of points) {
        const held = fullCarried.get(pt.bucketId);
        if (held != null) winCarried.set(pt.bucketId, held);
      }
      CARRIED_BY_PTS.set(points, winCarried);
      const edgeStart = listed(points[0]) && (listed(x.points[s - 1]) || listed(x.points[s - 2]));
      const edgeEnd = listed(points[points.length - 1]) && (listed(x.points[e + 1]) || listed(x.points[e + 2]));
      return { ...x, points, edgeStart, edgeEnd };
    })
    .filter((x) => x.points.length > 0);
}
