// ============================================================
// 筛选状态类型（§5 五框 + 图表侧写入字段）
// 第一百一十七轮（统一产品选择器）：own/competitors 两个并列字段退役，
// 改为 mains——每个主分析产品一张卡。
// 第一百二十轮（第三次迭代）：主分析卡收敛为「唯一产品 + 唯一型号 + 唯一颜色」；
// 一个产品的多个型号 = 多张独立卡；`main: null` = 尚未选主品的空对
// （允许先挂对比条目，补选主品后沿用）。
// 「主分析 / 对比」是角色（用户指定），与数据层 is_own（华为产品的事实）正交：
// 主品可任意品牌，对比区也可含华为产品。
// ============================================================
import type { AggMode, CurrencyMode, Granularity, Industry, StoreType } from '../dataModel/types';
import type { FinancingPlan, FinancingTerm, FinancingType } from '../dataModel/marketProfile';
import type { AlertProductRule, AlertThresholds, AlertTypeSwitches } from '../dataModel/alerts';
export type { AlertProductRule, AlertThresholds, AlertTypeSwitches };
export type { FinancingTerm, FinancingType };

/** 一个"产品名+ROMRAM"勾选组（默认勾选落 ROMRAM 层、自动带最低价颜色） */
export interface ProductSelection {
  modelId: string; // 型号 id（同型号 SKU 共享）
  romram: string;
  skuIds: string[]; // 所选颜色 SKU；1 个=该颜色；多个=均值
  /** 取价口径（第一百六十轮）：null/缺省 = 自动——该产品数据量足够的渠道里
   *  日常价（中位价）最低的那家平台-店铺；显式 = 用户勾选的平台/渠道 */
  platform?: PlatformSelection | null;
}

/** 对比区的用户补充来源（2026-11-27）：manual = 手动添加（树勾选 / 更换 / 模板合并）；
 *  tier = 「同档位推荐」加入。矩阵产出不入册——是否矩阵项由当前对标矩阵动态判定。 */
export type CompareSource = 'manual' | 'tier';

/** 主分析产品卡：唯一主品（含颜色）+ 它自己的对比区（任意品牌，含华为）。
 *  id = 稳定键（拖拽换序/弹窗定位），与 modelId 解耦（同型号不同配置 = 多卡）。 */
export interface MainProduct {
  id: string;
  main: ProductSelection | null;
  /** 生效对比区 = 用户补充 ∪（自动匹配开：对标矩阵产出 − excluded），同型号同配置去重。
   *  无条数上限（2026-11-27 取消单图 8 线 / 8 卡 / 合并 16 线及全部截断）。 */
  compares: ProductSelection[];
  /** 「自动匹配竞品」开关：开 = 对标矩阵驱动（矩阵产出随换主品 / 矩阵更新增删）；
   *  关/缺省 = 矩阵不再驱动。2026-11-27 起手动增删对比不再整体退出自动匹配——
   *  用户补充与矩阵产出并存为并集，各自保留来源。仅华为主品卡可开。 */
  auto?: boolean;
  /** 用户补充登记（selKey → 来源）。在册的对比项 = 用户补充：矩阵重算、开关切换、
   *  刷新恢复都不删。缺省（旧卡）= 自动匹配关时全部对比视作手动补充，
   *  开时视作矩阵产出（与改造前持久化兼容）。 */
  compareSources?: Record<string, CompareSource>;
  /** 自动匹配开时用户主动移除的矩阵项（selKey）：矩阵重算不再带回；换主品即清空 */
  excluded?: string[];
}

/** 视图（2026-11-27 二轮「视图：对标 / 分列」，品牌全景结构退场）：
 *  选择与摆放是两个独立维度——选择草稿恒为 mains（选择方式：按产品 / 按档位），
 *  视图只决定怎么摆。compare = 对标（分图/合并照旧）；columns = 分列（多产品分列图，
 *  分组 = 品牌 / 系列 / 档位）；lineage = 代际（prevGen 拼接阶梯线，2026-11-27 三轮）。 */
export type ViewMode = 'compare' | 'columns' | 'lineage';

/** 分列视图的分组依据：brand = 品牌；series = 系列（按选择产品树的系列节点）；
 *  tier = 档位（现价落档，tierPrice 口径；无现价归「暂无现价」末组） */
export type ColumnsGroupBy = 'brand' | 'series' | 'tier';

/** 分列视图设置：分组依据 + Y 轴共享 + 用户显式选的临时价差基准。
 *  无默认基准——基准只能由用户显式选；基准产品离开 mains 即清空（随 mains 收口）。 */
export interface ColumnsView {
  groupBy: ColumnsGroupBy;
  /** true（默认）= 各列图共享同一 Y 轴；false = 各图独立自适应 */
  sharedY: boolean;
  /** 用户显式选的临时价差基准（selKey：`modelId|配置去空格`）；null = 无基准 */
  baselineKey: string | null;
}

export interface PlatformSelection {
  platforms: string[]; // 勾选的平台（勾平台=勾其下全部店铺）
  shopIds: string[]; // 可下钻只勾具体渠道（channel_id = 国家:平台:店铺类型）
  /** 第一百四十一轮：渠道内具体卖家店铺（事实行 seller）。仅在 shopIds 单渠道时
   *  有意义；缺省/null = 该渠道全部卖家取最低在架价（默认口径）。 */
  seller?: string | null;
  /** 2026-11-17（Eason「平台、类型、店铺」筛选器）：平台勾选的类型子集
   *  （1P / 3P / 独立站）。仅过滤**平台级命中**的渠道（shopIds 命中直通不受滤）；
   *  缺省/空 = 该平台全部类型（平台内每周最低价店铺，默认口径）。 */
  types?: StoreType[];
}

/** t428u R7-M1 · 稳定版平台口径归一的落地说明（provenance）：load / actions.set /
 *  换国等入口把原始完整输入（多平台 + 店铺级混存）经 normalizePlatformScope
 *  归一后，原始店铺输入虽已从 state.platform 移除，但「为什么变成这个口径」的
 *  透明说明随状态保留——页内常驻条幅与四类 Agent 结果卡（图/最新摘要/优势/
 *  平台比较）据此展示展开/剔除事实。countryCode + platform 是说明的适用条件：
 *  换国或口径再变化后不再匹配即失效（不泄漏陈旧说明）；持久化随包写入、读档
 *  校验，刷新后同一口径下说明仍在。迭代版恒为 null/缺省（无此归一）。 */
export interface PlatformScopeNotice {
  note: string; // 归一说明原文（normalizePlatformScope 产出）
  countryCode: string; // 归一发生时的目标国
  /** 说明所描述的归一后口径；与当前 state.platform 逐集相等时说明仍然成立 */
  platform: PlatformSelection | null;
}

export interface FiltersState {
  countryCode: string; // 有数据的国家（dim_region.enabled）
  industry: Industry; // 手机/平板/穿戴/音频（IoT/PC 有数据无矩阵）
  // 第一百二十三轮：「按档位」主体模式退役（subjectMode/tier 字段删除）——
  // 档位有机融入「选择产品」浮窗的树筛选与批量动作，见 tierSelection.appendTierCards。
  /** 主分析产品卡列表：卡序 = 分离面板序；≥2 张卡看板自动分离。无卡数上限。
   *  唯一选择草稿（2026-11-27 二轮：品牌全景草稿退场——选择方式 按产品/按档位
   *  都只写 mains，视图只决定怎么摆） */
  mains: MainProduct[];
  /** 2026-11-29 审计修复 P2-4：空 mains 的来由。true = 不是用户清空，而是该国该口径确实
   *  没有数据、默认卡算不出来（数据缺席 / 旧选择全部失效后重算仍为空）——读档 / 读链接
   *  时按「需要重算默认卡」处理，数据回来即有默认卡。false / 缺省 = 用户显式清空（空态，
   *  刷新不回填）；旧持久化没有这个字段 = 按原语义当显式清空。随 state 持久化，不进 URL。 */
  mainsEmptiedByData?: boolean;
  /** 当前视图（对标 / 分列）；只决定展示，与选择草稿解耦 */
  viewMode: ViewMode;
  /** 分列视图设置（分组依据 / Y 轴共享 / 临时基准）；视图非分列时同样保留 */
  columns: ColumnsView;
  platform: PlatformSelection | null; // null=未选=该国默认电渠单平台口径；渠道内多店铺取最低在架价
  /** R7-M1：稳定版平台口径归一说明（见 PlatformScopeNotice）；缺省/null = 无归一
   *  发生或说明已失效。不参与 URL 同步；随持久化整包留存（读档按形状校验）。 */
  platformScopeNotice?: PlatformScopeNotice | null;
  /** ZA operator-booklet market：付费口径（先付/后付）；非册子市场 = null */
  financingType: FinancingType | null;
  /** ZA operator-booklet market：后付期数多选（financingType='installment' 时生效；
   *  空数组 = 全部期数）。2026-11-11 Eason：后付期数支持多选。 */
  financingTerms: FinancingTerm[];
  granularity: Granularity; // 默认 'month'（第二十五轮）
  /** 时间自适应（默认开）= 所选产品最早/最晚有效价格桶；上方筛选器手动修改即转为自定义。
   *  底部刷选条只负责在该极值范围内缩放查看，恢复自动时重新计算范围。 */
  adaptive: boolean;
  rangeStart: string; // 桶 id：周 YYYYWW / 月 YYYYMM / 季 YYYYQn
  rangeEnd: string;
  currency: CurrencyMode; // 默认 'usd'（第二十五轮；参考汇率 80 折算），'local'=RUB
  priceTypes: { discounted: boolean; rrp: boolean }; // 默认仅折后价（第五十轮：RRP 默认不勾选，手动勾回看账面价）
  agg: AggMode; // 数据汇总，仅月/季粒度生效，默认 'avg'
  // 「自动匹配」的开关在每张卡上（MainProduct.auto，第一百二十八轮）——
  // 全局字段不再存在，是否矩阵驱动逐卡可见可切换。
  /**
   * 第五十二轮 预警中心：已订阅系列（seriesKey = `modelId__romram去空格`，与图表
   * 系列 key 同空间——看板图例页签、总览型号块两处入口共用一份订阅）。
   * 追补⑨起语义 = 「启用了预警的产品」：预警中心页按产品管理四类开关与阈值。
   */
  alertSubs: string[];
  /** 追补⑨：四类预警全局开关（调价 / 折扣 / 平台价差 / 档位间距） */
  alertTypes: AlertTypeSwitches;
  /** 追补⑨：四类预警全局阈值（小数，0.05=5%；own-gap 为「低于」触发） */
  alertThresholds: AlertThresholds;
  /** 追补⑨：按产品覆写（types/thresholds 部分字段，缺省回落全局；own-gap 不参与） */
  alertProducts: Record<string, AlertProductRule>;
}

export interface FiltersActions {
  set(patch: Partial<FiltersState>): void;
  /** 回到默认视图（含数据默认主分析卡 + 其配置对比区） */
  reset(): void;
  // ---- 主分析卡操作 ----
  /** 卡片结构变化（增删卡/换主品/换序）：照原样写入，对比区不自动重算 */
  setMains(list: MainProduct[]): void;
  /** 手动改某卡对比区（增删 / 调色 / 换条目 / 换序）：直接写入。2026-11-27 起不再关闭
   *  「自动匹配竞品」——新增项登记为手动补充（与矩阵产出并存）；移除矩阵项时记入
   *  excluded，矩阵重算不再带回 */
  setCardCompares(cardId: string, compares: ProductSelection[]): void;
  /** 加入对比（用户补充：manual 手动 / tier 同档推荐）：与矩阵产出并存为并集、同型号同
   *  配置去重、剔除与主品同组者；不改自动匹配开关 */
  addCardCompares(cardId: string, sels: ProductSelection[], source: CompareSource): void;
  /** 单卡「自动匹配竞品」开关：开 = 立即按矩阵重算并保持驱动；关 = 对比区保留转手动 */
  autoMatchCard(cardId: string): void;
  /** 全局「全部自动匹配」开关：全部华为主品卡都在开 → 全部关；否则全部开 */
  autoMatchAll(): void;
  /** 切换视图（对标 / 分列）；选择草稿（mains）不动 */
  setViewMode(mode: ViewMode): void;
  /** 分列视图设置（分组依据 / Y 轴共享 / 临时基准，部分补丁） */
  setColumns(patch: Partial<ColumnsView>): void;
  /** 单个产品的取价口径（第一百六十轮）：selKey 命中的主品/对比条目全部改写；
   *  platform = null 恢复自动（该产品日常价最低渠道） */
  setSelectionPlatform(selKey: string, platform: PlatformSelection | null): void;
  // ---- 粒度 ----
  /** §5.4/§5.6：切换粒度——保持可见时间跨度只换桶（dimTime 映射；空数据降级为不换算） */
  setGranularity(g: Granularity): void;
  // ---- 第五十二轮 预警中心 ----
  /** 单系列订阅切换（看板图例页签铃铛） */
  toggleAlertSub(key: string): void;
  /** 批量订阅/退订（总览型号块：全部 ROM + 其映射对比一次订阅） */
  setAlertSubs(keys: string[], on: boolean): void;
  // ---- 追补⑨ 预警细化 ----
  /** 四类全局开关（部分补丁） */
  setAlertTypes(patch: Partial<AlertTypeSwitches>): void;
  /** 四类全局阈值（部分补丁，小数） */
  setAlertThresholds(patch: Partial<AlertThresholds>): void;
  /** 按产品覆写（rule = null 清除覆写回落全局；own-gap 不参与产品级） */
  setAlertProductRule(key: string, rule: AlertProductRule | null): void;
}
