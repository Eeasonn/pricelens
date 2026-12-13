// ============================================================
// F2 报告与 W49 同款原生 PPTX 导出 · 领域类型定义
// ============================================================
import type { AggMode, CurrencyMode, Granularity, Industry } from '../dataModel/types';
import type { ColumnsView, MainProduct, PickerMode, PlatformSelection, ViewMode } from '../state/filtersTypes';

/** 收藏形态：仅当前图 / 图 + 价格明细表 / 仅价格明细表 */
export type BriefingCaptureKind = 'chart' | 'chart_table' | 'table';

/** 多平台对比子视图附加元数据（供 deriveBriefingMeta 写入对比单品名与多平台列表） */
export interface PlatformCompareBriefingMeta {
  productLabel?: string;
  platforms?: readonly string[];
}

/** 视图摘要标签（侧边栏紧凑展示） */
export type BriefingViewTag =
  | '价格摆位 · 精确'
  | '价格摆位 · 列表'
  | '价格摆位 · 精确位置'
  | '价格摆位 · 列表排布'
  | '产品组走势'
  | '品牌组走势'
  | '合并单图'
  | '多平台对比';

/** 看板完整状态配方快照：支持「调出修改」无损还原任意已收藏页的筛选与图表形态 */
export interface BriefingFilterRecipe {
  countryCode: string;
  industry: Industry;
  mains: MainProduct[];
  pickerMode?: PickerMode;
  viewMode: ViewMode;
  columns: ColumnsView;
  mergeView: boolean;
  priceSubview: 'products' | 'platforms';
  platform: PlatformSelection | null;
  granularity: Granularity;
  adaptive: boolean;
  rangeStart: string;
  rangeEnd: string;
  currency: CurrencyMode;
  priceTypes: { discounted: boolean; rrp: boolean };
  agg: AggMode;
  /** 会话级图表视图态快照（LPL3.view.*，不含 admin.*），保证「调出修改」100% 还原同步/线形/隐藏列/时间窗 */
  viewState?: Record<string, unknown>;
}

/** 用于导出原生可编辑 PPTX 表格（<a:tbl>）的精简快照 */
export interface BriefingTableSnapshot {
  /** 币种编码（如 USD / SAR / RUB / MYR） */
  currencyCode: string;
  /** 表头列（产品、配置、指标、最近 N 个时间桶） */
  headers: string[];
  /** 行数据（与 headers 等长） */
  rows: string[][];
  /** 原始总行数 */
  totalRows: number;
  /** 实际展示的时间列区间口径（当时间桶超过 maxCols 截断为最近 N 列时反映真实表格区间） */
  periodLabel?: string;
}

/** 简报篮中的单条收藏内容 */
export interface BriefingSlide {
  id: string;
  /** 国家编码（用于按国家自动归组与插封面页） */
  countryCode: string;
  /** 国家中文名（如 沙特 / 马来西亚 / 墨西哥 / R国） */
  countryName: string;
  /** 产业中文名（如 手机 / 平板 / 穿戴 / 音频 / IoT / PC） */
  industryLabel: string;
  /** 渠道说明（如 Amazon / Shopee / Ozon / 全部电渠） */
  channelLabel: string;
  /** 周次 / 时段短标签（用于文件名，如 W49 / 2026年11月 / 2026Q4） */
  weekLabel: string;
  /** 完整价格时间口径（用于 PPT 页眉时间标与注记，如 2026W49（12-02）或 2026W42 – 2026W49） */
  periodLabel?: string;
  /** 币种口径说明（如 USD/本币 / USD / 本币） */
  currencyLabel: string;
  /** PPT 页顶标题（支持原地修改；默认对齐 W49：「{国家}{产业}价格监测——{摘要}」） */
  title: string;
  /** 用户是否手工定制过标题（true 时同国同产业覆盖保存保留手工标题，否则随最新视图刷新自动标题） */
  customTitle?: boolean;
  /** PPT 页底右下角注记（默认对齐 W49：「注：数据来源于{国家}{电渠}电渠」） */
  footnote: string;
  /** 视图形态标签 */
  viewTag: BriefingViewTag;
  /** 收藏形态 */
  captureKind: BriefingCaptureKind;
  /** 去交互控件后的 2× 高清 PNG（仅明细表模式为空） */
  imageDataUrl?: string;
  /** 截图像素宽（供 16:9 幻灯片等比居中排版） */
  imageWidth?: number;
  /** 截图像素高 */
  imageHeight?: number;
  /** 价格明细表快照（chart_table / table 模式有值） */
  table?: BriefingTableSnapshot;
  /** 完整筛选配方，用于「调出修改」 */
  recipe: BriefingFilterRecipe;
  createdAt: number;
  updatedAt: number;
}

/** 可复用的简报编排套组（最多存 10 套） */
export interface SavedBriefingDeck {
  id: string;
  name: string;
  autoCountryCover: boolean;
  slides: BriefingSlide[];
  savedAt: number;
}

/** 预览与导出共用的最终幻灯片线性排布项（封面页 / 图表页 / 原生明细表页） */
export type DeckRenderSlide =
  | {
      kind: 'cover';
      key: string;
      pageNo: number;
      countryCode: string;
      countryName: string;
      channelLabel: string;
      weekLabel: string;
      periodLabel?: string;
      currencyLabel: string;
      contentCount: number;
    }
  | {
      kind: 'chart';
      key: string;
      pageNo: number;
      slide: BriefingSlide;
    }
  | {
      kind: 'table';
      key: string;
      pageNo: number;
      slide: BriefingSlide;
      chunkIndex: number;
      totalChunks: number;
      headers: string[];
      rows: string[][];
    };
