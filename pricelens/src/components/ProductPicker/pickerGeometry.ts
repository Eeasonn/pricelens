// ============================================================
// 选品浮窗几何常量（2026-12-01 Figma 方案 A v3「规格与交付」§3.1 / §3.2 的数字出处）。
// 两种模式（按档位 / 按产品）共用同一套横带：编辑态面板高度只由视口决定，
// 切模式、搜索、勾选、推荐浮框开合都不移动任何横带。
// ============================================================
export const G = {
  panelW: 744, // 编辑态浮窗宽下限（列表态 = 顶栏内容宽，见 ProductPickerModal；Figma v3 = 800；2026-12-01 晚 Eason「整个产品组界面的宽度也可以适当缩小」→ 744）
  panelPadX: 16, // 左右内边距 → 内容宽 768
  innerW: 712,
  headerH: 48, // 顶行（产业 · 显示 · 竞品对标矩阵 · 自动 · 关闭；翻页器 2026-12-04 退役）
  contextH: 40, // 编辑对象行（← 产品组 · 编辑 产品组 N · 草稿 chip）
  toolbarH: 44, // 工具行（筛选方式 · 排序方式 · 搜索 · 右槽）
  noteH: 0, // 来源说明行已删（2026-12-01 晚 Eason「不要有这个提示信息」）
  contentH: 312, // 内容区最大高（两种模式共用）
  contentMinH: 228, // 内容区最小高（7 行）
  contentGapB: 8,
  footerH: 52,
  rowH: 28,
  rightSlotW: 144,
  // 卡片与行（同心圆角：行圆角 = 卡片圆角 − 内缩）
  cardRadius: 8,
  cardInset: 4,
  rowRadius: 4,
  rowPadX: 8,
  cardHeadH: 36,
  // 价格格 = 最小宽 + 不折行（2026-12-04 审计修复 D-23）：美元价与「暂无价格」在最小宽内，
  // 更长的本币价（如「IDR 45,249,000」）把格子撑开、挤压前面的名称（名称有省略号与悬停全称）
  priceMinW: 56,
  priceFont: 11,
  // 按档位：主品牌列 + 2 个竞品品牌列，档位分行
  tierCols: 3,
  tierGap: 8,
  brandHeadH: 32,
  tierDivH: 24,
  tierPriceMinW: 40,
  // 推荐浮框（两种模式共用，面板级浮层）
  recCardW: 320, // 2026-12-01 晚 Eason「整体宽度可以再缩小一点」（原 360）
  recHeadH: 36,
  recSecH: 24,
  recFootH: 44,
  // 按产品四列
  colHeadH: 24,
  casBrandW: 120,
  casSeriesW: 160,
  casConfigW: 188,
} as const;

/** 编辑态除内容区外的固定高度合计 = 216 − 24（来源说明行已删）− 48（编辑态不显示顶栏）= 144 */
export const WS_FIXED_H = G.contextH + G.toolbarH + G.noteH + G.contentGapB + G.footerH;
/** 内容区顶边 = 面板顶 + 84（编辑态：编辑对象 40 + 工具行 44；两种模式相同） */
export const CONTENT_TOP = G.contextH + G.toolbarH + G.noteH;

/** 内容区高：H = 32 + 28 × clamp(7, ⌊(视口高 − 面板顶 − 144 − 24 − 32) / 28⌋, 10)，228–312 之间取整行。
 *  只在打开与 resize 时计算；切模式 / 搜索 / 勾选不重算。 */
export function contentHeightOf(panelTop: number, viewportH: number): number {
  const rows = Math.floor((viewportH - panelTop - WS_FIXED_H - 24 - G.brandHeadH) / G.rowH);
  const clamped = Math.max(7, Math.min(10, rows));
  return G.brandHeadH + G.rowH * clamped;
}

/** 编辑态面板总高 = 144 + H */
export const workspaceHeight = (contentH: number = G.contentH): number => WS_FIXED_H + contentH;
