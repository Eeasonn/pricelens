// ============================================================
// 数据管理台 · 价格明细（合并页，2026-12-02）：价格主表浏览 / 编辑 / 导入导出 / 智能异常处理合一。
//  · 顶部筛选行：国家（中文名）/ 产业 / 品牌 / 型号（随品牌联动）/ 周区间 / 平台 / 搜索
//    +「只看异常」开关与异常类型筛选（极值 / 环比异常 / 缺周 / 划线价比例 / 单周——复用
//    服务器 clean_issues 的类型，不另造一套）。
//  · 工具行：导入（试运行 → 逐行校验 → 全部入库 / 只导入通过的行；整表替换红色警示 +
//    勾选确认；完成提示带「撤销这次导入」）、导出（当前筛选 / 全表，xlsx / csv）、新增一行、
//    保存 n 处；补采任务面板（待补采 N 条，可导出清单、可取消）；其他表导入导出（弹层）。
//  · 表格：行内编辑（双击 → 待保存 → 保存逐行回显），每页 100；国家列显示中文名（编码放悬停）；
//    数字一律界面字体 + tabular-nums，不用等宽字体；行ID 不作列（悬停可查）；行高 28。
//  · 异常行：⚠ 小标记（悬停看类型与说明）；行尾「处理」菜单：改版本（当周各版本 + 采信）/
//    删除该周数据 / 重新采集并补录（生成补采任务）/ 忽略此异常（写处理记录）。
//  · 深链：?p=config&s=price&cc=&industry=&brand=&model=&week=&row= 预设筛选并高亮目标行
//    （前台图「去处理」链接落点）。
// 采信机制（待办 61）：价格主表「采信」= 是 的行，前台取价只在采信行里取最低（规则在
// dataModel/aggregate.minPriceOfRows）；本页提供「采信此版本」入口。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Alert, App, AutoComplete, Button, Checkbox, DatePicker, Dropdown, Form, Input, InputNumber, Modal, Radio, Select, Space,
  Segmented, Spin, Table, Tooltip } from 'antd';
import dayjs from 'dayjs';
import { CheckCircleOutlined, DeleteOutlined, DownloadOutlined, DownOutlined, EditOutlined, PlusOutlined, SearchOutlined, SettingOutlined, UndoOutlined } from '@ant-design/icons';
import type { SorterResult } from 'antd/es/table/interface';
import { dimChannel, dimFx, dimProduct, dimRegion, dimTime } from '../../data';
import { productDisplayName } from '../../dataModel/displayName';
import {
  DEFAULT_CLEAN_CONFIG, DISPLAY_PRICE_COLUMNS, DISPLAY_PRICE_TABLE, apiErrorText, clearTable, commitRawToDisplay, downloadExport, exportUrl, fetchAllRows, fetchCleanCheck, fetchRawCommitStatus,
  queryTable, refreshPack, refreshNote, resolveIssue, restoreBackup, rowsToCsv, updateCleanConfig, writeRows,
  type AdjudicationQueueKind, type AdjudicationStats, type CleanConfig, type CleanIssue, type CleanKind, type QueryParams, type RawCommitStatus, type TableRow } from '../../data/adminApi';
import { isServiceMode } from '../../data/serviceMode';
import { isDataToolOnly } from '../../appSurface';
import { downloadXlsx } from '../../dataModel/xlsx';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import RegionCountrySelect, { buildRegionOptions } from '../../components/FilterBar/RegionCountrySelect';
import type { Industry } from '../../dataModel/types';
import { useFilters } from '../../state/FiltersContext';
import usePageViewState from '../../state/usePageViewState';
import { writeUrlPatch } from '../../state/urlSync';
import { useConfigVersion } from '../../state/benchmark';
import { color, font, radius, selectAccentFaint, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import BorderBeamBox from '../../components/leibox/BorderBeamBox';
import { brandLabelOf } from '../../components/BrandMark';
import ExtLink from '../../components/ExtLink';
import { useInlineEditGuard } from '../../components/editGuard';
import { pendingActionText, savedOnlyExportText } from '../../components/dirtyCopy';
import { confirmAction, confirmCancelDefaults } from '../../components/confirmAction';
import {
  AdminFilterBar, AdminPageHeader, AdminProvider, DirtyBar, StatusTag, adminFont, countryNameOf,
  dirtyRowClass, emitAdminBadges, errorRowClass, formatInt, formatTableFx, formatTablePrice, localStamp, numStyle, saveBlob, weekLabel,
} from './adminUi';
import CandidateModal from './CandidateModal';
import PriceAdjudicationView from './PriceAdjudicationView';
import ProductAdjudicationPanel from './ProductAdjudicationPanel';
import SpecGovernancePanel from './SpecGovernancePanel';
import { productOptionsFor } from './productOptions';
import OtherTablesIO, { ImportPanel } from './ImportExportPage';
import {
  CanonicalModelSelect,
  CanonicalSeriesSelect,
  canonicalCountryOptions,
  inferSeriesSuggestion,
  normalizeBrandAlias,
} from './CanonicalFieldControls';
import { rowKeyOf, useDraftRows } from './useDraftRows';
// 管理台的产业名录与默认产业只有 adminIndustries 一份（审计 C-33）
import { ADMIN_INDUSTRIES, ADMIN_INDUSTRY_ENTRIES, DEFAULT_ADMIN_INDUSTRY, DEFAULT_ADMIN_INDUSTRY_CODE } from './adminIndustries';
// 补采定位键（2026-12-04 审计 C-06）：同一 周 × 国家 × 产业 × 品牌 × 型号 × 配置 × 次要配置 × 平台 已有「待补采」任务
// 就不再重复生成——与导入入库时「出现新的价格行自动置已补录」用同一个函数（只有这一份定义）
import { recrawlKeyOf as taskLocateKey } from './importSideEffects';
import {
  formatThresholds, isDefaultThresholds, mergeThresholdDraft, thresholdDiffKeys, thresholdDisplayValue,
  thresholdInputBounds, thresholdStoredValue, thresholdText, validateThresholdDraft, THRESHOLD_FIELDS, type ThresholdDraft,
} from './cleanThresholds';
import './adminPrice.css';

const DEFAULT_PAGE_SIZE = 100;
const PAGE_SIZE_OPTIONS = [50, 100, 200, 500];
const NUM_COLS = new Set(['平台成交价', '平台划线价', '平台成交价(美元)', '平台划线价(美元)', '汇率(本币/美元)']);
const REQUIRED_TABLE_COLS = new Set(['周', '采集日期', '国家编码', '产业', '品牌', '型号', '平台', '平台成交价', '汇率(本币/美元)']);
const REGION_CHOICES = ['中国区', '中东非', '拉美', '欧洲', '亚太', '欧亚'] as const;
const COMMON_PHONE_CAT1 = ['8+128GB', '8+256GB', '12+256GB', '12+512GB', '16+512GB', '16+1TB', '256GB', '512GB'] as const;
const COMMON_WEARABLE_CAT1 = ['41mm', '42mm', '44mm', '46mm', '47mm', '49mm'] as const;
const COMMON_PC_CAT1 = ['16+512GB', '16+1TB', '32+1TB', '32+2TB'] as const;
const COMMON_WEARABLE_MATERIALS = ['钛金属', '不锈钢', '铝合金', '陶瓷', '蓝宝石', '氟橡胶', '真皮', '尼龙'] as const;
const TABLET_CFG2_OPTIONS = [
  { value: '柔光屏', label: '柔光屏' },
  { value: '纳米玻璃', label: '纳米玻璃' },
];
const PHONE_NET_OPTIONS = [
  { value: '4G', label: '4G' },
  { value: '5G', label: '5G' },
];
const TABLET_NET_OPTIONS = [
  { value: 'WiFi', label: 'WiFi' },
  { value: '蜂窝', label: '蜂窝' },
];
const WEARABLE_NET_OPTIONS = [
  { value: '蓝牙', label: '蓝牙' },
  { value: 'LTE', label: 'LTE' },
];
const BUNDLE_OPTIONS = [
  { value: '否', label: '否' },
  { value: '是', label: '是' },
];
const EDITABLE = ['周', '采集日期', '国家编码', '产业', '品牌', '型号', '系列', '配置1', '配置2', '配置3', '配置5', 'SKU', '平台', '店铺', '平台成交价', '平台划线价', '汇率(本币/美元)', '是否套装', '分期', '促销权益', '链接'];
/** 异常类型（收敛为 3 类核心异常，映射服务器 clean_issues 的 kind） */
const CLEAN_TYPES: { key: CleanKind; label: string }[] = [
  { key: 'outlier', label: '离均值差过大' },
  { key: 'mom', label: '环比异常' },
  { key: 'gap', label: '缺数' },
];
/** 表格空态文案：只选了「缺数」时说明它没有具体行、去哪看 */
const priceEmptyText = (onlyIssues: boolean, kinds: CleanKind[], onlyMultiCandidates = false): string => {
  if (kinds.length === 1 && kinds[0] === 'gap') return '缺数类问题没有具体行，见「缺数清单」';
  if (onlyMultiCandidates) return '当前筛选条件下没有多候选组（同周同平台至少 2 条有价候选）';
  return onlyIssues ? '这一类异常没有涉及的价格行（缺数类问题没有具体行）' : '没有符合筛选条件的价格行';
};

const thresholdFieldLabel = (f: { key: string; label: string }): string => {
  if (f.key === 'outlier_factor') return '离均值偏离倍率';
  if (f.key === 'mom_ratio') return '环比波动阈值';
  return f.label;
};

const formatThresholdDisplayText = (text: string): string =>
  text.replace(/极值倍率/g, '离均值偏离倍率').replace(/环比波动/g, '环比波动阈值');

const applyPctPriceDelta = (oldVal: number, pct: number): string => {
  const next = oldVal * (1 + pct / 100);
  if (!Number.isFinite(next) || next <= 0) return '';
  return String(Math.round(next * 100) / 100);
};

/** 补采任务从价格行带出的列 */
const RECRAWL_COPY_COLS = ['国家编码', '国家名', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5', '平台', '周'] as const;

/** 行的可读摘要（批量结果、保存被拒的原因里定位到行）：品牌显示名 型号 · 平台 · 周 */
const rowLabelOf = (r: TableRow): string => `${brandLabelOf(r['品牌'])} ${r['型号']} · ${r['平台']} · ${weekLabel(r['周'])}`;

/** 组内精确匹配（2026-12-04 审计 C-01）：查询链路把空值筛选当作「不筛」（queryString 丢空值、服务器
 *  parse_qs 不留空值），配置 / 次要配置留空的行会被同型号其它配置的行混进「同组」——删该周 / 改版本 /
 *  批量删除 / 参考数据都是按组取用的，取回后必须再按全部列（含空列）逐列比一遍 */
export const exactRowsOf = (rows: TableRow[], filters: Record<string, string>): TableRow[] =>
  rows.filter((r) => Object.entries(filters).every(([k, v]) => (r[k] ?? '') === v));

/** 服务器异常清单的系列键（clean_issues.key：国家 × 平台 × 品牌 × 型号 × 非空配置1..5） */
const SERIES_COLS = ['国家编码', '平台', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5'] as const;
const seriesLabelOf = (r: TableRow): string[] => SERIES_COLS.map((c) => r[c] ?? '').filter(Boolean);

type MessageApi = ReturnType<typeof App.useApp>['message'];

/** 服务端导出统一走 fetch 下载（2026-12-04 审计 C-17）：把接口地址直接写进 <a href> 时，登录失效会整页
 *  跳到一段 JSON（连同待保存的输入一起丢），服务器报错只会下到一个打不开的文件，两种都没有提示 */
const exportVia = async (message: MessageApi, url: string, name: string): Promise<void> => {
  try {
    await downloadExport(url, name);
  } catch (e) {
    message.error(apiErrorText(e));
  }
};

export interface PriceFilters {
  国家编码?: string;
  产业?: string;
  品牌?: string;
  型号?: string;
  配置1?: string;
  平台?: string;
  weekFrom?: string;
  weekTo?: string;
  q?: string;
}

/** 筛选条件 → 查询参数（导出「只导出当前筛选结果」透传同一份） */
export function priceQueryOf(f: PriceFilters): QueryParams {
  const filters: Record<string, string> = {};
  for (const k of ['国家编码', '产业', '品牌', '型号', '配置1', '平台'] as const) if (f[k]) filters[k] = f[k]!;
  return { filters, q: f.q || undefined, weekFrom: f.weekFrom || undefined, weekTo: f.weekTo || undefined };
}

const WEEK_ID_RE = /^([0-9]{4})W([0-9]{2})$/;
const ISO_DATE_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const COUNTRY_CODE_STRICT_RE = /^[A-Z]{2,4}$/;
const MEMSTORE_INPUT_RE = /^(?:[0-9]+\+[0-9]+(?:gb|g|tb|t)|[0-9]+(?:gb|g|tb|t))$/i;
const WATCH_SIZE_INPUT_RE = /^[0-9]+(?:\.[0-9]+)?mm$/;

const weekOptions = (): { value: string; label: string }[] =>
  dimTime.map((t) => {
    const w = `${t.week_id.slice(0, 4)}W${t.week_id.slice(4)}`;
    return { value: w, label: w };
  });

const latestDimWeek = (): string => {
  if (!dimTime.length) return '';
  const latest = [...dimTime].sort((a, b) => b.week_id.localeCompare(a.week_id))[0];
  return latest ? `${latest.week_id.slice(0, 4)}W${latest.week_id.slice(4)}` : '';
};

const formatUtcDate = (ms: number): string => {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

/** YYYY-MM-DD → ISO 周 'YYYYWww'（与服务端 validate.iso_week_of 同口径，UTC 纯运算无时区漂移） */
export function isoWeekOfDate(dateStr: string): string | null {
  const s = (dateStr ?? '').trim();
  const m = ISO_DATE_RE.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, day));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== day) return null;
  const dow = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dow);
  const isoYear = dt.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const isoWeek = Math.ceil(((dt.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${isoYear}W${String(isoWeek).padStart(2, '0')}`;
}

/** 'YYYYWww' → 该周周三 YYYY-MM-DD（优先读 dimTime.week_wed_date，否则按 ISO 周公式推算并反验合法性） */
export function isoWeekWednesday(weekStr: string): string | null {
  const s = (weekStr ?? '').trim();
  const m = WEEK_ID_RE.exec(s);
  if (!m) return null;
  const compact = `${m[1]}${m[2]}`;
  const hit = dimTime.find((t) => t.week_id === compact);
  if (hit?.week_wed_date && ISO_DATE_RE.test(hit.week_wed_date)) return hit.week_wed_date;
  const year = Number(m[1]);
  const wk = Number(m[2]);
  if (wk < 1 || wk > 53) return null;
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Dow = jan4.getUTCDay() || 7;
  const week1MonMs = Date.UTC(year, 0, 4) - (jan4Dow - 1) * 86400000;
  const wedStr = formatUtcDate(week1MonMs + ((wk - 1) * 7 + 2) * 86400000);
  return isoWeekOfDate(wedStr) === s ? wedStr : null;
}

const toDayjsDate = (raw: string | undefined): dayjs.Dayjs | null => {
  const s = (raw ?? '').trim();
  if (!ISO_DATE_RE.test(s)) return null;
  const d = dayjs(s);
  return d.isValid() && d.format('YYYY-MM-DD') === s ? d : null;
};

const regionSelectOptions = (): { value: string; label: string }[] => {
  const out: string[] = [...REGION_CHOICES];
  const seen = new Set<string>(out);
  for (const r of dimRegion) {
    const rn = (r.region_name ?? '').trim();
    if (rn && !seen.has(rn)) {
      seen.add(rn);
      out.push(rn);
    }
  }
  return out.map((x) => ({ value: x, label: x }));
};

const latestFxForCountry = (cc: string, fallbackRows?: readonly TableRow[]): string => {
  const up = cc.trim().toUpperCase();
  if (!up) return '';
  const reg = dimRegion.find((x) => x.country_code.toUpperCase() === up);
  const ccy = (reg?.currency ?? '').trim().toUpperCase();
  if (ccy) {
    const fxRec = [...dimFx]
      .filter((f) => f.currency.toUpperCase() === ccy && f.per_usd > 0)
      .sort((a, b) => b.month_id.localeCompare(a.month_id))[0];
    if (fxRec) return String(fxRec.per_usd);
  }
  for (const r of fallbackRows ?? []) {
    if ((r['国家编码'] ?? '').trim().toUpperCase() !== up) continue;
    const fxNum = Number(r['汇率(本币/美元)']);
    if (Number.isFinite(fxNum) && fxNum > 0) return String(fxNum);
  }
  return '';
};

const defaultPlatformForCountry = (cc: string): string => {
  const up = cc.trim().toUpperCase();
  if (!up) return '';
  const reg = dimRegion.find((x) => x.country_code.toUpperCase() === up);
  if (reg?.default_platform) return reg.default_platform;
  if (reg?.core_platforms?.length) return reg.core_platforms[0];
  return dimChannel.find((c) => c.country_code.toUpperCase() === up)?.platform ?? '';
};

const platformOptionsForCountry = (cc: string): { value: string; label: string }[] => {
  const up = cc.trim().toUpperCase();
  const localOrdered: string[] = [];
  const localSeen = new Set<string>();
  const addLocal = (p: string | null | undefined) => {
    const s = (p ?? '').trim();
    if (!s || localSeen.has(s)) return;
    localSeen.add(s);
    localOrdered.push(s);
  };
  if (up) {
    const reg = dimRegion.find((x) => x.country_code.toUpperCase() === up);
    addLocal(reg?.default_platform);
    for (const p of reg?.core_platforms ?? []) addLocal(p);
    for (const c of dimChannel) {
      if (c.country_code.toUpperCase() === up) addLocal(c.platform);
    }
  }
  const otherSet = new Set<string>();
  for (const c of dimChannel) {
    if (c.platform && !localSeen.has(c.platform)) otherSet.add(c.platform);
  }
  for (const r of dimRegion) {
    if (r.default_platform && !localSeen.has(r.default_platform)) otherSet.add(r.default_platform);
    for (const p of r.core_platforms ?? []) {
      if (p && !localSeen.has(p)) otherSet.add(p);
    }
  }
  return [...localOrdered, ...[...otherSet].sort()].map((p) => ({ value: p, label: p }));
};

const isKnownPlatformName = (platform: string): boolean => {
  const low = platform.trim().toLowerCase();
  if (!low) return false;
  if (dimChannel.some((c) => c.platform.trim().toLowerCase() === low)) return true;
  return dimRegion.some(
    (r) =>
      (r.default_platform ?? '').trim().toLowerCase() === low ||
      (r.core_platforms ?? []).some((p) => p.trim().toLowerCase() === low),
  );
};

const isKnownModelInDim = (industry: string, brand: string, model: string): boolean => {
  const mLow = model.trim().toLowerCase();
  if (!mLow) return false;
  const ind = industry.trim();
  const bLow = normalizeBrandAlias(brand.trim()).toLowerCase();
  return dimProduct.some((p) => {
    const pInd = INDUSTRY_LABELS[p.industry] ?? p.industry;
    if (ind && pInd !== ind) return false;
    if (bLow && normalizeBrandAlias(p.brand).toLowerCase() !== bLow) return false;
    return p.model_name.trim().toLowerCase() === mLow;
  });
};

const isKnownBrandInDim = (brand: string): boolean => {
  const bLow = normalizeBrandAlias(brand.trim()).toLowerCase();
  if (!bLow) return false;
  return dimProduct.some((p) => normalizeBrandAlias(p.brand).toLowerCase() === bLow);
};

const brandOptionsForIndustry = (industry: string): { value: string; label: string }[] => {
  const ind = industry.trim();
  const collect = (filterByInd: boolean) => {
    const seen = new Set<string>();
    const list: { value: string; label: string; isOwn: boolean }[] = [];
    for (const p of dimProduct) {
      const pInd = INDUSTRY_LABELS[p.industry] ?? p.industry;
      if (filterByInd && ind && pInd !== ind) continue;
      const b = p.brand.trim();
      if (!b || seen.has(b)) continue;
      seen.add(b);
      list.push({ value: b, label: `${brandLabelOf(b)}（${b}）`, isOwn: p.is_own });
    }
    return list.sort((a, b) => Number(b.isOwn) - Number(a.isOwn) || a.label.localeCompare(b.label));
  };
  const filtered = collect(true);
  const res = filtered.length ? filtered : collect(false);
  return res.map(({ value, label }) => ({ value, label }));
};

const cat1OptionsFor = (industry: string, brand?: string, model?: string, loadedRows?: readonly TableRow[]): { value: string; label: string }[] => {
  const ind = industry.trim();
  if (ind === '音频' || ind === 'IoT') return [];
  const bLow = normalizeBrandAlias(brand ?? '').toLowerCase();
  const mLow = (model ?? '').trim().toLowerCase();
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string | null | undefined) => {
    const v = (raw ?? '').trim();
    if (!v || v === '—' || seen.has(v)) return;
    seen.add(v);
    out.push(v);
  };
  // 1) 同型号已有 cat1 优先
  if (mLow) {
    for (const p of dimProduct) {
      const pInd = INDUSTRY_LABELS[p.industry] ?? p.industry;
      if (ind && pInd !== ind) continue;
      if (bLow && normalizeBrandAlias(p.brand).toLowerCase() !== bLow) continue;
      if (p.model_name.trim().toLowerCase() !== mLow) continue;
      add(p.cat1);
    }
    for (const r of loadedRows ?? []) {
      if (ind && (r['产业'] ?? '').trim() !== ind) continue;
      if ((r['型号'] ?? '').trim().toLowerCase() !== mLow) continue;
      add(r['配置1']);
    }
  }
  // 2) 同产业已有 cat1
  const indVals = new Set<string>();
  for (const p of dimProduct) {
    const pInd = INDUSTRY_LABELS[p.industry] ?? p.industry;
    if (ind && pInd !== ind) continue;
    const c1 = (p.cat1 ?? '').trim();
    if (c1 && c1 !== '—') indVals.add(c1);
  }
  for (const v of [...indVals].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) add(v);
  // 3) 常用兜底
  if (ind === '手机' || ind === '平板') {
    for (const c of COMMON_PHONE_CAT1) add(c);
  } else if (ind === '穿戴') {
    for (const c of COMMON_WEARABLE_CAT1) add(c);
  } else if (ind === 'PC') {
    for (const c of COMMON_PC_CAT1) add(c);
  }
  return out.map((v) => ({ value: v, label: v }));
};

const pcCpuOptionsFor = (brand?: string, model?: string, loadedRows?: readonly TableRow[]): { value: string; label: string }[] => {
  const bLow = normalizeBrandAlias(brand ?? '').toLowerCase();
  const mLow = (model ?? '').trim().toLowerCase();
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string | null | undefined) => {
    const v = (raw ?? '').trim();
    if (!v || v === '—' || seen.has(v)) return;
    seen.add(v);
    out.push(v);
  };
  if (mLow) {
    for (const p of dimProduct) {
      if ((INDUSTRY_LABELS[p.industry] ?? p.industry) !== 'PC') continue;
      if (bLow && normalizeBrandAlias(p.brand).toLowerCase() !== bLow) continue;
      if (p.model_name.trim().toLowerCase() !== mLow) continue;
      add(p.cat2);
    }
    for (const r of loadedRows ?? []) {
      if ((r['产业'] ?? '').trim() !== 'PC') continue;
      if ((r['型号'] ?? '').trim().toLowerCase() !== mLow) continue;
      add(r['配置2']);
    }
  }
  const indVals = new Set<string>();
  for (const p of dimProduct) {
    if ((INDUSTRY_LABELS[p.industry] ?? p.industry) !== 'PC') continue;
    const c2 = (p.cat2 ?? '').trim();
    if (c2 && c2 !== '—') indVals.add(c2);
  }
  for (const v of [...indVals].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) add(v);
  return out.map((v) => ({ value: v, label: v }));
};

const wearableMaterialOptions = (loadedRows?: readonly TableRow[]): { value: string; label: string }[] => {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string | null | undefined) => {
    const v = (raw ?? '').trim();
    if (!v || seen.has(v)) return;
    seen.add(v);
    out.push(v);
  };
  for (const r of loadedRows ?? []) {
    if ((r['产业'] ?? '').trim() === '穿戴') add(r['配置3']);
  }
  for (const m of COMMON_WEARABLE_MATERIALS) add(m);
  return out.map((v) => ({ value: v, label: v }));
};

const requiredTitleNode = (label: string, required: boolean): ReactNode =>
  required ? <span className="lpl-req-th" data-required="true">{label}</span> : label;

const toIndustryZh = (raw?: string | null): string | undefined => {
  const v = (raw ?? '').trim();
  if (!v) return undefined;
  if (v in INDUSTRY_LABELS) return INDUSTRY_LABELS[v as Industry];
  if (ADMIN_INDUSTRIES.includes(v)) return v;
  return undefined;
};

/** 深链参数（前台「去处理」或「N 个候选」链接落点；参数名固定）→ 预设筛选 + 目标行 + 是否直开候选面板 */
export function readDeepLink(search: string = window.location.search): { filters: PriceFilters; row: string | null; openCandidates: boolean } {
  try {
    const q = new URLSearchParams(search);
    const get = (k: string): string | undefined => {
      const v = (q.get(k) ?? '').trim();
      return v || undefined;
    };
    // week = 单周（周粒度价格点）；weekFrom / weekTo = 周区间（纠错模式在月 / 季粒度点的是一桶，按时间表换成覆盖的周）
    const week = get('week');
    const rawInd = get('industry') ?? get('ind');
    const platform = get('platform');
    const config = get('config') ?? get('cfg1');
    const filters: PriceFilters = {
      国家编码: get('cc'),
      产业: rawInd ? (toIndustryZh(rawInd) ?? rawInd) : undefined,
      品牌: get('brand'),
      型号: get('model'),
      ...(platform ? { 平台: platform } : {}),
      ...(config ? { 配置1: config } : {}),
      weekFrom: get('weekFrom') ?? week,
      weekTo: get('weekTo') ?? week,
    };
    return { filters, row: get('row') ?? null, openCandidates: get('openCandidates') === '1' };
  } catch {
    return { filters: {}, row: null, openCandidates: false };
  }
}

export interface PriceDeepLinkPayload {
  filters: PriceFilters;
  row: string | null;
  openCandidates: boolean;
  view?: 'judge' | 'table';
  sub?: 'product' | 'week' | 'spec';
}

const PRICE_DEEP_LINK_QUERY_KEYS = [
  'cc',
  'industry',
  'ind',
  'brand',
  'model',
  'config',
  'cfg1',
  'platform',
  'week',
  'weekFrom',
  'weekTo',
  'row',
  'openCandidates',
  'view',
  'sub',
] as const;

export function readHistoryPriceDeepLink(): PriceDeepLinkPayload | null {
  try {
    if (typeof window === 'undefined') return null;
    const st = window.history.state as { plPriceDeepLink?: unknown } | null;
    if (!st || typeof st !== 'object' || !st.plPriceDeepLink || typeof st.plPriceDeepLink !== 'object') return null;
    const raw = st.plPriceDeepLink as Partial<PriceDeepLinkPayload>;
    return {
      filters: raw.filters && typeof raw.filters === 'object' ? { ...raw.filters } : {},
      row: typeof raw.row === 'string' ? raw.row : null,
      openCandidates: raw.openCandidates === true,
      ...(raw.view === 'table' || raw.view === 'judge' ? { view: raw.view } : {}),
      ...(raw.sub === 'product' || raw.sub === 'week' || raw.sub === 'spec' ? { sub: raw.sub } : {}),
    };
  } catch {
    return null;
  }
}

function parseLocationPriceDeepLink(search: string): { hasQueryKeys: boolean; payload: PriceDeepLinkPayload } {
  const q = new URLSearchParams(search);
  const hasQueryKeys = PRICE_DEEP_LINK_QUERY_KEYS.some((k) => q.has(k));
  const dl = readDeepLink(search);
  const patch = Object.fromEntries(
    Object.entries(dl.filters).filter(([, v]) => v != null && v !== ''),
  ) as PriceFilters;
  const rawView = q.get('view');
  const view: 'judge' | 'table' | undefined =
    rawView === 'table'
      ? 'table'
      : rawView === 'judge' || rawView === 'raw' || dl.openCandidates
        ? 'judge'
        : undefined;
  const rawSub = q.get('sub');
  const sub: 'product' | 'week' | 'spec' | undefined =
    rawSub === 'product' || rawSub === 'week' || rawSub === 'spec' ? rawSub : undefined;
  return {
    hasQueryKeys,
    payload: {
      filters: patch,
      row: dl.row,
      openCandidates: dl.openCandidates,
      ...(view ? { view } : {}),
      ...(sub ? { sub } : {}),
    },
  };
}

function EditableCell({ value, col, onCommit, display, row, title }: { value: string; col: string; onCommit: (v: string) => void; display?: string; row?: TableRow; title?: string }) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(value);
  const activeEditRef = useRef(false);
  const editGuard = useInlineEditGuard();
  useEffect(() => {
    if (!activeEditRef.current) setV(value);
  }, [value]);
  const isNum = NUM_COLS.has(col);
  const tnum = isNum || col === '周' || col === '采集日期';
  /** 进入编辑时从当前值起（2026-12-04 审计 C-09：上次按 Esc 放弃的半截输入留在本地状态里，下次双击会接着显示） */
  const begin = (): void => {
    editGuard.start();
    activeEditRef.current = true;
    setV(value);
    setEditing(true);
  };
  const cancel = (): void => {
    editGuard.cancel();
    activeEditRef.current = false;
    setV(value);
    setEditing(false);
  };
  if (!editing) {
    if (col === '链接') {
      const trimmed = value.trim();
      if (trimmed) {
        return (
          <div className="lpl-ro-cell" title={title ?? trimmed}>
            <ExtLink href={trimmed} ariaLabel={`打开商品链接：${trimmed}`} onClick={(e) => e.stopPropagation()}>
              {display || trimmed}
            </ExtLink>
            <button
              type="button"
              className="lpl-ro-cell-edit"
              aria-label="编辑链接"
              onClick={(e) => {
                e.stopPropagation();
                begin();
              }}
            >
              <EditOutlined />
            </button>
          </div>
        );
      }
      return (
        <div
          onClick={begin}
          onKeyDown={(e) => e.key === 'Enter' && begin()}
          tabIndex={0}
          role="button"
          aria-label="链接：空，单击编辑"
          style={{ minHeight: 20, cursor: 'text', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          title="未设置，单击编辑"
        >
          <span style={{ color: color.hairlineStrong }}>—</span>
        </div>
      );
    }
    return (
      <div
        onDoubleClick={begin}
        onKeyDown={(e) => e.key === 'Enter' && begin()}
        tabIndex={0}
        role="button"
        aria-label={`${col}：${value || '空'}，回车或双击编辑`}
        className={tnum ? 'tnum' : undefined}
        style={{ ...(isNum ? numStyle : { fontVariantNumeric: 'tabular-nums' }), minHeight: 20, cursor: 'text', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
        title={title ?? value}
      >
        {display || value || <span style={{ color: color.hairlineStrong }}>—</span>}
      </div>
    );
  }
  const commit = (next: string): void => {
    if (!activeEditRef.current) return;
    activeEditRef.current = false;
    setEditing(false);
    if (next !== value) onCommit(next);
  };
  if (col === '周') {
    const opts = weekOptions();
    return (
      <AutoComplete
        size="small"
        value={v}
        popupMatchSelectWidth={false}
        style={{ width: '100%' }}
        options={opts}
        filterOption={(input, opt) =>
          !input.trim() || String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
        }
        onChange={(next) => setV(String(next ?? ''))}
        onSelect={(next) => {
          const val = String(next ?? '');
          setV(val);
          commit(val);
        }}
      >
        <Input
          autoFocus
          size="small"
          aria-label={col}
          placeholder="如 2026W50"
          onBlur={() => editGuard.handleBlur(() => commit(v))}
          onKeyDown={(e) => editGuard.handleKeyDown(e, { submit: () => commit(v), cancel })}
        />
      </AutoComplete>
    );
  }
  if (col === '采集日期') {
    return (
      <DatePicker
        autoFocus
        defaultOpen
        size="small"
        format="YYYY-MM-DD"
        allowClear={false}
        value={toDayjsDate(v)}
        aria-label={col}
        style={{ width: '100%' }}
        onChange={(d, dateStr) => {
          const val = typeof dateStr === 'string' && dateStr ? dateStr : (d ? d.format('YYYY-MM-DD') : '');
          setV(val);
          commit(val);
        }}
        onOpenChange={(open) => {
          if (!open) {
            editGuard.cancel();
            activeEditRef.current = false;
            setEditing(false);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            cancel();
          }
        }}
      />
    );
  }
  if (col === '是否套装') {
    return (
      <Select
        autoFocus
        defaultOpen
        size="small"
        value={v || '否'}
        options={BUNDLE_OPTIONS}
        aria-label={col}
        style={{ width: '100%' }}
        onChange={(next) => {
          const val = String(next ?? '否');
          setV(val);
          commit(val);
        }}
        onBlur={cancel}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            cancel();
          }
        }}
      />
    );
  }
  if (col === '配置2' && (row?.['产业'] ?? '').trim() !== 'PC') {
    const indLabel = (row?.['产业'] ?? '').trim();
    const netOpts =
      indLabel === '手机'
        ? PHONE_NET_OPTIONS
        : indLabel === '平板'
          ? TABLET_NET_OPTIONS
          : indLabel === '穿戴'
            ? WEARABLE_NET_OPTIONS
            : indLabel
              ? []
              : [...PHONE_NET_OPTIONS, ...TABLET_NET_OPTIONS, ...WEARABLE_NET_OPTIONS];
    return (
      <Select
        autoFocus
        defaultOpen
        allowClear
        size="small"
        popupMatchSelectWidth={false}
        value={v || undefined}
        placeholder={netOpts.length ? '选择网络制式' : '该产业不支持'}
        options={netOpts}
        aria-label={col}
        style={{ width: '100%' }}
        onChange={(next) => {
          const val = String(next ?? '');
          setV(val);
          commit(val);
        }}
        onBlur={cancel}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            cancel();
          }
        }}
      />
    );
  }
  if (col === '配置1') {
    const opts = cat1OptionsFor(row?.['产业'] ?? '', row?.['品牌'], row?.['型号']);
    return (
      <AutoComplete
        size="small"
        value={v}
        popupMatchSelectWidth={false}
        style={{ width: '100%' }}
        options={opts}
        filterOption={(input, opt) =>
          !input.trim() || String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
        }
        onChange={(next) => setV(String(next ?? ''))}
        onSelect={(next) => {
          const val = String(next ?? '');
          setV(val);
          commit(val);
        }}
      >
        <Input
          autoFocus
          size="small"
          aria-label={col}
          placeholder="选择或输入配置1"
          onBlur={() => editGuard.handleBlur(() => commit(v))}
          onKeyDown={(e) => editGuard.handleKeyDown(e, { submit: () => commit(v), cancel })}
        />
      </AutoComplete>
    );
  }
  if (col === '配置3' && (row?.['产业'] ?? '').trim() === '平板') {
    return (
      <Select
        autoFocus
        defaultOpen
        allowClear
        size="small"
        popupMatchSelectWidth={false}
        value={v || undefined}
        placeholder="屏幕工艺"
        options={TABLET_CFG2_OPTIONS}
        aria-label={col}
        style={{ width: '100%' }}
        onChange={(next) => {
          const val = String(next ?? '');
          setV(val);
          commit(val);
        }}
        onBlur={cancel}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            cancel();
          }
        }}
      />
    );
  }
  if (col === '配置2' && (row?.['产业'] ?? '').trim() === 'PC') {
    return (
      <AutoComplete
        size="small"
        value={v}
        popupMatchSelectWidth={false}
        style={{ width: '100%' }}
        options={pcCpuOptionsFor(row?.['品牌'], row?.['型号'])}
        filterOption={(input, opt) =>
          !input.trim() || String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
        }
        onChange={(next) => setV(String(next ?? ''))}
        onSelect={(next) => {
          const val = String(next ?? '');
          setV(val);
          commit(val);
        }}
      >
        <Input
          autoFocus
          size="small"
          aria-label={col}
          placeholder="如 Intel Core Ultra 7 / M4"
          onBlur={() => editGuard.handleBlur(() => commit(v))}
          onKeyDown={(e) => editGuard.handleKeyDown(e, { submit: () => commit(v), cancel })}
        />
      </AutoComplete>
    );
  }
  if (col === '配置3' && (row?.['产业'] ?? '').trim() === '穿戴') {
    return (
      <AutoComplete
        size="small"
        value={v}
        popupMatchSelectWidth={false}
        style={{ width: '100%' }}
        options={wearableMaterialOptions()}
        filterOption={(input, opt) =>
          !input.trim() || String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
        }
        onChange={(next) => setV(String(next ?? ''))}
        onSelect={(next) => {
          const val = String(next ?? '');
          setV(val);
          commit(val);
        }}
      >
        <Input
          autoFocus
          size="small"
          aria-label={col}
          placeholder="选择或输入材质"
          onBlur={() => editGuard.handleBlur(() => commit(v))}
          onKeyDown={(e) => editGuard.handleKeyDown(e, { submit: () => commit(v), cancel })}
        />
      </AutoComplete>
    );
  }
  if (col === '产业') {
    return (
      <Select
        autoFocus
        defaultOpen
        size="small"
        value={v || undefined}
        options={ADMIN_INDUSTRIES.map((x) => ({ value: x, label: x }))}
        aria-label={col}
        style={{ width: '100%' }}
        onChange={(next) => {
          const val = String(next ?? '');
          setV(val);
          commit(val);
        }}
        onBlur={cancel}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            cancel();
          }
        }}
      />
    );
  }
  if (col === '品牌') {
    const opts = brandOptionsForIndustry(row?.['产业'] ?? '');
    return (
      <AutoComplete
        size="small"
        value={v}
        popupMatchSelectWidth={false}
        style={{ width: '100%' }}
        options={opts}
        filterOption={(input, opt) =>
          !input.trim() || String(opt?.label ?? opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
        }
        onChange={(next) => setV(String(next ?? ''))}
        onSelect={(next) => {
          const val = String(next ?? '');
          setV(val);
          commit(val);
        }}
      >
        <Input
          autoFocus
          size="small"
          aria-label={col}
          placeholder="选择或输入新品牌"
          onBlur={() => editGuard.handleBlur(() => commit(v))}
          onKeyDown={(e) => editGuard.handleKeyDown(e, { submit: () => commit(v), cancel })}
        />
      </AutoComplete>
    );
  }
  if (col === '平台') {
    const opts = platformOptionsForCountry(row?.['国家编码'] ?? '');
    return (
      <AutoComplete
        size="small"
        value={v}
        popupMatchSelectWidth={false}
        style={{ width: '100%' }}
        options={opts}
        filterOption={(input, opt) =>
          !input.trim() || String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
        }
        onChange={(next) => setV(String(next ?? ''))}
        onSelect={(next) => {
          const val = String(next ?? '');
          setV(val);
          commit(val);
        }}
      >
        <Input
          autoFocus
          size="small"
          aria-label={col}
          placeholder="选择或输入新平台"
          onBlur={() => editGuard.handleBlur(() => commit(v))}
          onKeyDown={(e) => editGuard.handleKeyDown(e, { submit: () => commit(v), cancel })}
        />
      </AutoComplete>
    );
  }
  if (col === '型号') {
    return (
      <CanonicalModelSelect
        value={v}
        onChange={setV}
        onAdopt={(opt) => {
          setV(opt.model);
          commit(opt.model);
        }}
        industry={row?.['产业']}
        brand={row?.['品牌']}
        placeholder="标准型号"
        ariaLabel={col}
        autoFocus
        inlineHint={false}
        onBlur={() => editGuard.handleBlur(() => commit(v))}
        onKeyDown={(e) => editGuard.handleKeyDown(e, { submit: () => commit(v), cancel })}
      />
    );
  }
  if (col === '国家编码') {
    const opts = canonicalCountryOptions().map((c) => ({ value: c.value, label: c.label }));
    return (
      <AutoComplete
        size="small"
        value={v}
        popupMatchSelectWidth={false}
        style={{ width: '100%' }}
        options={opts}
        filterOption={(input, opt) => String(opt?.label ?? opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())}
        onChange={(next) => setV(String(next ?? ''))}
        onSelect={(next) => {
          const val = String(next ?? '');
          setV(val);
          commit(val);
        }}
      >
        <Input
          autoFocus
          size="small"
          aria-label={col}
          onBlur={() => editGuard.handleBlur(() => commit(v))}
          onKeyDown={(e) => editGuard.handleKeyDown(e, { submit: () => commit(v), cancel })}
        />
      </AutoComplete>
    );
  }
  if (isNum) {
    const trimmedNum = v.trim();
    const parsedNum = trimmedNum === '' ? null : Number(trimmedNum);
    return (
      <InputNumber
        autoFocus
        size="small"
        value={parsedNum != null && Number.isFinite(parsedNum) ? parsedNum : null}
        onChange={(n) => setV(n == null ? '' : String(n))}
        onBlur={() => editGuard.handleBlur(() => commit(v))}
        onKeyDown={(e) => editGuard.handleKeyDown(e, { submit: () => commit(v), cancel })}
        aria-label={col}
        style={{ width: '100%', fontFamily: font.family, fontVariantNumeric: 'tabular-nums' }}
      />
    );
  }
  return (
    <Input
      autoFocus
      size="small"
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => editGuard.handleBlur(() => commit(v))}
      onKeyDown={(e) => editGuard.handleKeyDown(e, { submit: () => commit(v), cancel })}
      aria-label={col}
    />
  );
}

const FieldLabel = ({ text, required, hint }: { text: string; required?: boolean; hint?: ReactNode }) => (
  <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 6, marginBottom: 4 }}>
    <span style={{ fontSize: adminFont.body, fontWeight: 500, color: color.ink }}>
      {text}
      {required && <span style={{ color: color.error, marginLeft: 2 }} aria-hidden="true">*</span>}
    </span>
    {hint && <span style={{ fontSize: adminFont.note, color: color.mute }}>{hint}</span>}
  </div>
);

/** 引导式单条价格新增弹窗：明示「必填信息 / 选填信息」、全枚举可选、周次↔日期联动、新型号即时选择系列、一键保存入库或加入草稿 */
function PriceAddModal({
  sourceRow,
  filters,
  inheritedIndustry,
  loadedRows,
  onClose,
  onAddDraft,
  onSavedDirect,
}: {
  sourceRow: TableRow | null;
  filters: PriceFilters;
  inheritedIndustry: string;
  loadedRows: readonly TableRow[];
  onClose: () => void;
  onAddDraft: (row: TableRow) => void;
  onSavedDirect: () => Promise<void>;
}) {
  const { message } = App.useApp();
  const configVersion = useConfigVersion();

  const initial = useMemo(() => {
    const firstEnabledCc =
      [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]?.country_code ??
      dimRegion[0]?.country_code ??
      '';
    if (sourceRow) {
      const cc = (sourceRow['国家编码'] ?? '').trim().toUpperCase();
      const reg = dimRegion.find((x) => x.country_code.toUpperCase() === cc);
      const wk = (sourceRow['周'] ?? '').trim() || latestDimWeek();
      const cd = (sourceRow['采集日期'] ?? '').trim() || (wk ? isoWeekWednesday(wk) ?? '' : '');
      const fxStr = (sourceRow['汇率(本币/美元)'] ?? '').trim() || latestFxForCountry(cc, loadedRows);
      const fxNum = fxStr ? Number(fxStr) : null;
      const rrpStr = (sourceRow['平台划线价'] ?? '').trim();
      const rrpNum = rrpStr && Number.isFinite(Number(rrpStr)) && Number(rrpStr) > 0 ? Number(rrpStr) : null;
      const ind = toIndustryZh(sourceRow['产业']) ?? ((sourceRow['产业'] ?? '').trim() || inheritedIndustry || DEFAULT_ADMIN_INDUSTRY);
      return {
        countryCode: cc,
        countryName: (sourceRow['国家名'] ?? '').trim() || reg?.country_name || '',
        region: (sourceRow['区域'] ?? '').trim() || reg?.region_name || '',
        currency: ((sourceRow['币种'] ?? '').trim() || reg?.currency || '').toUpperCase(),
        industry: ind,
        brand: (sourceRow['品牌'] ?? '').trim(),
        model: (sourceRow['型号'] ?? '').trim(),
        platform: (sourceRow['平台'] ?? '').trim() || defaultPlatformForCountry(cc),
        week: wk,
        crawlDate: cd,
        priceLocal: null as number | null,
        fxRate: fxNum != null && Number.isFinite(fxNum) && fxNum > 0 ? fxNum : null,
        rrpLocal: rrpNum,
        cfg1: (sourceRow['配置1'] ?? '').trim(),
        cfg2: (sourceRow['配置2'] ?? '').trim(),
        cfg3: (sourceRow['配置3'] ?? '').trim(),
        cfg4: (sourceRow['配置4'] ?? '').trim(),
        cfg5: (sourceRow['配置5'] ?? '').trim(),
        bundle: (sourceRow['是否套装'] ?? '').trim() === '是' ? '是' : '否',
        installment: (sourceRow['分期'] ?? '').trim(),
        promo: (sourceRow['促销权益'] ?? '').trim(),
        link: (sourceRow['链接'] ?? '').trim(),
      };
    }
    const cc = (filters.国家编码 ?? '').trim().toUpperCase() || firstEnabledCc;
    const reg = dimRegion.find((x) => x.country_code.toUpperCase() === cc);
    const wk = (filters.weekTo || filters.weekFrom || latestDimWeek()).trim();
    const cd = wk ? isoWeekWednesday(wk) ?? '' : '';
    const fxStr = latestFxForCountry(cc, loadedRows);
    const fxNum = fxStr ? Number(fxStr) : null;
    const ind = (filters.产业 || inheritedIndustry || DEFAULT_ADMIN_INDUSTRY).trim();
    const allowCfg1 = ind !== '音频' && ind !== 'IoT';
    return {
      countryCode: cc,
      countryName: reg?.country_name ?? '',
      region: reg?.region_name ?? '',
      currency: (reg?.currency ?? '').toUpperCase(),
      industry: ind,
      brand: (filters.品牌 ?? '').trim(),
      model: (filters.型号 ?? '').trim(),
      platform: (filters.平台 ?? '').trim() || defaultPlatformForCountry(cc),
      week: wk,
      crawlDate: cd,
      priceLocal: null as number | null,
      fxRate: fxNum != null && Number.isFinite(fxNum) && fxNum > 0 ? fxNum : null,
      rrpLocal: null as number | null,
      cfg1: allowCfg1 ? (filters.配置1 ?? '').trim() : '',
      cfg2: '',
      cfg3: '',
      cfg4: '',
      cfg5: '',
      bundle: '否',
      installment: '',
      promo: '',
      link: '',
    };
    // 仅在弹窗打开时初始化一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [countryCode, setCountryCode] = useState(initial.countryCode);
  const [countryName, setCountryName] = useState(initial.countryName);
  const [region, setRegion] = useState(initial.region);
  const [currency, setCurrency] = useState(initial.currency);
  const [industry, setIndustry] = useState(initial.industry);
  const [brand, setBrand] = useState(initial.brand);
  const [model, setModel] = useState(initial.model);
  const [series, setSeries] = useState('');
  const [marketingName, setMarketingName] = useState('');
  const [platform, setPlatform] = useState(initial.platform);
  const [week, setWeek] = useState(initial.week);
  const [crawlDate, setCrawlDate] = useState(initial.crawlDate);
  const [priceLocal, setPriceLocal] = useState<number | null>(initial.priceLocal);
  const [fxRate, setFxRate] = useState<number | null>(initial.fxRate);
  const [rrpLocal, setRrpLocal] = useState<number | null>(initial.rrpLocal);
  const [cfg1, setCfg1] = useState(initial.cfg1);
  const [cfg2, setCfg2] = useState(initial.cfg2);
  const [cfg3, setCfg3] = useState(initial.cfg3);
  const [cfg5, setCfg5] = useState(initial.cfg5);
  const [bundle, setBundle] = useState(initial.bundle);
  const [installment, setInstallment] = useState(initial.installment);
  const [promo, setPromo] = useState(initial.promo);
  const [link, setLink] = useState(initial.link);

  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const ccTrim = countryCode.trim();
  const ccUpper = ccTrim.toUpperCase();
  const matchedRegion = useMemo(() => {
    void configVersion;
    return ccUpper ? dimRegion.find((r) => r.country_code.toUpperCase() === ccUpper) ?? null : null;
  }, [ccUpper, configVersion]);
  const isNewCountry = Boolean(ccTrim) && !matchedRegion;
  const effectiveCurrency = (matchedRegion?.currency ?? currency).trim().toUpperCase();

  const isNewModel = useMemo(() => {
    void configVersion;
    const m = model.trim();
    if (!m) return false;
    return !isKnownModelInDim(industry, brand, m);
  }, [industry, brand, model, configVersion]);
  const isNewBrand = useMemo(() => {
    void configVersion;
    const b = brand.trim();
    return Boolean(b) && !isKnownBrandInDim(b);
  }, [brand, configVersion]);
  const isNewPlatform = useMemo(() => {
    void configVersion;
    const p = platform.trim();
    return Boolean(p) && !isKnownPlatformName(p);
  }, [platform, configVersion]);

  // 型号 / 品牌 / 产业变更且为新型号时，自动按产品树惯例预填建议系列（仍可自由修改或清空为不指定系列）
  const lastModelSigRef = useRef<string>('');
  useEffect(() => {
    const sig = `${industry.trim()}|${brand.trim()}|${model.trim()}`;
    if (sig === lastModelSigRef.current) return;
    lastModelSigRef.current = sig;
    if (isNewModel) {
      setSeries(inferSeriesSuggestion({ industry, brand, model }));
      setMarketingName('');
    } else {
      setSeries('');
      setMarketingName('');
    }
  }, [industry, brand, model, isNewModel]);

  const countryOpts = useMemo(() => {
    void configVersion;
    return canonicalCountryOptions().map((c) => ({ value: c.value, label: c.label }));
  }, [configVersion]);
  const regionOpts = useMemo(() => {
    void configVersion;
    return regionSelectOptions();
  }, [configVersion]);
  const brandOpts = useMemo(() => {
    void configVersion;
    return brandOptionsForIndustry(industry);
  }, [industry, configVersion]);
  const platformOpts = useMemo(() => {
    void configVersion;
    return platformOptionsForCountry(ccUpper);
  }, [ccUpper, configVersion]);
  const weeks = useMemo(() => {
    void configVersion;
    return weekOptions();
  }, [configVersion]);
  const cfg1Opts = useMemo(() => {
    void configVersion;
    return cat1OptionsFor(industry, brand, model, loadedRows);
  }, [industry, brand, model, loadedRows, configVersion]);
  const pcCpuOpts = useMemo(() => {
    void configVersion;
    return pcCpuOptionsFor(brand, model, loadedRows);
  }, [brand, model, loadedRows, configVersion]);
  const materialOpts = useMemo(() => wearableMaterialOptions(loadedRows), [loadedRows]);

  const handleCountryChange = (raw: string): void => {
    setCountryCode(raw);
    setServerError(null);
    const up = raw.trim().toUpperCase();
    const hit = dimRegion.find((r) => r.country_code.toUpperCase() === up);
    if (hit) {
      setCountryName(hit.country_name);
      setRegion(hit.region_name);
      setCurrency((hit.currency ?? '').toUpperCase());
      const fxStr = latestFxForCountry(hit.country_code, loadedRows);
      if (fxStr) {
        const n = Number(fxStr);
        if (Number.isFinite(n) && n > 0) setFxRate(n);
      }
      const defPf = defaultPlatformForCountry(hit.country_code);
      if (defPf) setPlatform(defPf);
    } else if (!raw.trim()) {
      setCountryName('');
      setRegion('');
      setCurrency('');
    }
  };

  const handleIndustryChange = (nextInd: string): void => {
    setIndustry(nextInd);
    setServerError(null);
    if (nextInd === '音频' || nextInd === 'IoT') {
      setCfg1('');
      setCfg2('');
      setCfg3('');
    } else if (nextInd === '手机') {
      if (cfg2 && cfg2 !== '4G' && cfg2 !== '5G') setCfg2('');
      setCfg3('');
    } else if (nextInd === '平板') {
      if (cfg2 && cfg2 !== 'WiFi' && cfg2 !== '蜂窝') setCfg2('');
      if (cfg3 && cfg3 !== '柔光屏' && cfg3 !== '纳米玻璃') setCfg3('');
    } else if (nextInd === '穿戴') {
      if (cfg2 && cfg2 !== '蓝牙' && cfg2 !== 'LTE') setCfg2('');
    } else if (nextInd === 'PC') {
      setCfg3('');
    }
  };

  const handleWeekChange = (raw: string): void => {
    setWeek(raw);
    setServerError(null);
    const wed = isoWeekWednesday(raw.trim());
    if (wed) setCrawlDate(wed);
  };

  const handleDateChange = (rawDate: string): void => {
    setCrawlDate(rawDate);
    setServerError(null);
    const iso = isoWeekOfDate(rawDate.trim());
    if (iso) setWeek(iso);
  };

  const usdPreview = useMemo(() => {
    if (priceLocal == null || fxRate == null || !Number.isFinite(priceLocal) || !Number.isFinite(fxRate) || priceLocal <= 0 || fxRate <= 0) {
      return null;
    }
    return priceLocal / fxRate;
  }, [priceLocal, fxRate]);

  const fieldErrors = useMemo(() => {
    const errs: Record<string, string> = {};
    if (!ccTrim) {
      errs.country = '请选择或输入国家';
    } else if (isNewCountry) {
      if (!COUNTRY_CODE_STRICT_RE.test(ccUpper)) errs.country = '新国家编码须为 2–4 位大写字母（如 CO、PE）';
      if (!countryName.trim()) errs.newCountryName = '请填写新国家名';
      if (!currency.trim()) errs.newCountryCurrency = '请填写新国家币种（如 COP）';
    }
    if (!industry.trim() || !ADMIN_INDUSTRIES.includes(industry.trim())) errs.industry = '请选择产业';
    if (!brand.trim()) errs.brand = '请选择或输入品牌';
    if (!model.trim()) errs.model = '请选择或输入型号';
    if ((industry === '手机' || industry === '平板' || industry === 'PC') && cfg1.trim() && !MEMSTORE_INPUT_RE.test(cfg1.trim())) {
      errs.cfg1 = '配置1 格式应为 内存+存储（如 12+256GB）或仅存储（如 256GB）';
    } else if (industry === '穿戴' && cfg1.trim() && !WATCH_SIZE_INPUT_RE.test(cfg1.trim())) {
      errs.cfg1 = '穿戴配置1 应为表盘尺寸（如 46mm）';
    }
    if (industry === 'PC' && !cfg2.trim()) {
      errs.cfg2 = 'PC 产业必须填写配置2（处理器）';
    }
    if (!platform.trim()) errs.platform = '请选择或输入平台';
    const wkTrim = week.trim();
    if (!wkTrim) {
      errs.week = '请选择或输入周次';
    } else if (!isoWeekWednesday(wkTrim)) {
      errs.week = '周次格式应为合法 ISO 周（如 2026W50）';
    }
    const cdTrim = crawlDate.trim();
    if (!cdTrim) {
      errs.crawlDate = '请选择采集日期';
    } else {
      const iso = isoWeekOfDate(cdTrim);
      if (!iso) errs.crawlDate = '采集日期格式应为 YYYY-MM-DD';
      else if (wkTrim && isoWeekWednesday(wkTrim) && iso !== wkTrim) errs.crawlDate = `采集日期对应 ${iso}，与所选周次 ${wkTrim} 不一致`;
    }
    if (priceLocal == null || !Number.isFinite(priceLocal) || priceLocal <= 0) {
      errs.priceLocal = '请填写大于 0 的平台成交价';
    }
    if (fxRate == null || !Number.isFinite(fxRate) || fxRate <= 0) {
      errs.fxRate = '请填写大于 0 的汇率';
    }
    if (rrpLocal != null && (!Number.isFinite(rrpLocal) || rrpLocal <= 0)) {
      errs.rrpLocal = '平台划线价须大于 0';
    }
    const linkTrim = link.trim();
    if (linkTrim && !/^https?:\/\//i.test(linkTrim)) {
      errs.link = '商品链接须以 http:// 或 https:// 开头';
    }
    return errs;
  }, [ccTrim, ccUpper, isNewCountry, countryName, currency, industry, brand, model, cfg1, cfg2, platform, week, crawlDate, priceLocal, fxRate, rrpLocal, link]);

  const errorList = Object.values(fieldErrors);
  const errStatus = (k: string): 'error' | undefined => (submitAttempted && fieldErrors[k] ? 'error' : undefined);

  const buildRowPayload = (): TableRow => {
    const row: TableRow = Object.fromEntries(DISPLAY_PRICE_COLUMNS.map((c) => [c, '']));
    const allowNoCfg1 = industry === '音频' || industry === 'IoT';
    const c1 = allowNoCfg1 ? '' : cfg1.trim();
    const c2 = allowNoCfg1 ? '' : cfg2.trim();
    const c3 = industry === '平板' || industry === '穿戴' ? cfg3.trim() : '';
    const c4 = '';
    const c5 = cfg5.trim();
    const existingSeries =
      dimProduct.find(
        (p) =>
          (INDUSTRY_LABELS[p.industry] ?? p.industry) === industry.trim() &&
          normalizeBrandAlias(p.brand).toLowerCase() === normalizeBrandAlias(brand.trim()).toLowerCase() &&
          p.model_name.trim().toLowerCase() === model.trim().toLowerCase(),
      )?.series ?? '';

    row['周'] = week.trim();
    row['采集日期'] = crawlDate.trim();
    row['国家编码'] = ccUpper;
    row['国家名'] = matchedRegion?.country_name ?? countryName.trim();
    row['区域'] = matchedRegion?.region_name ?? region.trim();
    row['币种'] = effectiveCurrency;
    row['汇率(本币/美元)'] = fxRate != null ? String(fxRate) : '';
    row['产业'] = industry.trim();
    row['品牌'] = brand.trim();
    row['型号'] = model.trim();
    row['系列'] = isNewModel ? series.trim() : existingSeries;
    row['配置1'] = c1;
    row['配置2'] = c2;
    row['配置3'] = c3;
    row['配置4'] = c4;
    row['配置5'] = c5;
    row['平台'] = platform.trim();
    row['平台成交价'] = priceLocal != null ? String(priceLocal) : '';
    row['平台划线价'] = rrpLocal != null ? String(rrpLocal) : '';
    if (priceLocal != null && fxRate != null && fxRate > 0) {
      row['平台成交价(美元)'] = (priceLocal / fxRate).toFixed(2);
    }
    if (rrpLocal != null && fxRate != null && fxRate > 0) {
      row['平台划线价(美元)'] = (rrpLocal / fxRate).toFixed(2);
    }
    row['是否套装'] = bundle === '是' ? '是' : '否';
    row['分期'] = installment.trim();
    row['促销权益'] = promo.trim();
    row['链接'] = link.trim();

    if (isNewModel) {
      row['新增型号'] = '是';
      row['系列'] = series.trim();
      row['新增配置'] = '是';
      if (marketingName.trim()) row['传播名'] = marketingName.trim();
    } else if (c1 || c2 || c3 || c4 || c5) {
      const existingSpecs = new Set(
        dimProduct
          .filter(
            (p) =>
              (INDUSTRY_LABELS[p.industry] ?? p.industry) === industry.trim() &&
              normalizeBrandAlias(p.brand).toLowerCase() === normalizeBrandAlias(brand.trim()).toLowerCase() &&
              p.model_name.trim().toLowerCase() === model.trim().toLowerCase(),
          )
          .map((p) => (p.romram && p.romram !== '—' ? p.romram : '').toLowerCase())
          .filter(Boolean),
      );
      const nextSpec = [c1, c2, c3, c4, c5].filter(Boolean).join(' / ').toLowerCase();
      if (nextSpec && !existingSpecs.has(nextSpec)) {
        row['新增配置'] = '是';
      }
    }
    if (isNewCountry) {
      row['新增国家'] = '是';
      row['国家名'] = countryName.trim();
      row['币种'] = currency.trim().toUpperCase();
      if (region.trim()) row['区域'] = region.trim();
    }
    if (isNewPlatform) {
      row['新增平台'] = '是';
    }
    return row;
  };

  const handleAddToDraft = (): void => {
    setSubmitAttempted(true);
    setServerError(null);
    if (errorList.length > 0) return;
    onAddDraft(buildRowPayload());
    onClose();
  };

  const handleSaveDirect = async (): Promise<void> => {
    setSubmitAttempted(true);
    setServerError(null);
    if (errorList.length > 0 || saving) return;
    setSaving(true);
    try {
      const payload = buildRowPayload();
      const out = await writeRows(DISPLAY_PRICE_TABLE, [payload], [], `管理台-单条新增价格（${payload['品牌']} ${payload['型号']}）`);
      const refreshed = await refreshPack();
      const msg = `已保存，备份编号 ${out.backupId ?? '—'}${refreshNote(refreshed)}${refreshed.reason ? `：${refreshed.reason}` : ''}`;
      if (refreshed.ok) message.success(msg);
      else message.warning(msg);
      onClose();
      await onSavedDirect();
    } catch (e) {
      const text = apiErrorText(e);
      setServerError(text);
      message.error(text);
    } finally {
      setSaving(false);
    }
  };

  const syncNotes: string[] = [];
  if (isNewCountry) syncNotes.push(`新国家 ${ccUpper}`);
  if (isNewBrand) syncNotes.push(`新品牌 ${brand.trim()}`);
  if (isNewModel) syncNotes.push(`新型号 ${model.trim()}`);
  if (isNewPlatform) syncNotes.push(`新平台 ${platform.trim()}`);

  return (
    <Modal
      open
      title={sourceRow ? '新增价格记录（复制选中行）' : '新增价格记录'}
      width={680}
      style={{ top: 24, maxWidth: 'calc(100vw - 32px)' }}
      styles={{ body: { maxHeight: 'calc(100vh - 180px)', overflowY: 'auto' } }}
      closable={!saving}
      maskClosable={!saving}
      keyboard={!saving}
      destroyOnHidden
      onCancel={() => !saving && onClose()}
      footer={(
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: space.sm, flexWrap: 'wrap' }}>
          <span style={{ fontSize: adminFont.note, color: color.mute }}>
            {syncNotes.length > 0 ? `保存将同步建档：${syncNotes.join(' · ')}` : '标 * 为必填，其余按产业选填'}
          </span>
          <Space size={space.xs}>
            <Button size="small" disabled={saving} onClick={onClose}>
              取消
            </Button>
            <Button size="small" disabled={saving} data-testid="price-add-draft-btn" onClick={handleAddToDraft}>
              加入草稿
            </Button>
            <Button size="small" type="primary" loading={saving} data-testid="price-add-save-btn" onClick={() => void handleSaveDirect()}>
              保存并入库
            </Button>
          </Space>
        </div>
      )}
    >
      <div data-testid="price-add-modal" style={{ display: 'flex', flexDirection: 'column', gap: space.md, paddingTop: space.xs }}>
        {/* 区块一：必填信息 */}
        <section
          data-testid="price-add-required-section"
          style={{
            border: `1px solid ${color.hairline}`,
            borderRadius: radius.card,
            background: color.canvas,
            padding: '12px 14px',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: adminFont.title, fontWeight: 600, color: color.ink }}>必填信息</span>
            <span style={{ fontSize: adminFont.note, color: color.mute }}>
              标 <span style={{ color: color.error }}>*</span> 为必填项
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 12px' }}>
            {/* 1. 国家 * */}
            <div>
              <FieldLabel text="国家" required hint={matchedRegion ? `${matchedRegion.country_name} · ${effectiveCurrency}` : undefined} />
              <AutoComplete
                size="small"
                value={countryCode}
                popupMatchSelectWidth={false}
                style={{ width: '100%' }}
                options={countryOpts}
                filterOption={(input, opt) =>
                  !input.trim() || String(opt?.label ?? opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
                }
                onChange={(next) => handleCountryChange(String(next ?? ''))}
                onSelect={(next) => handleCountryChange(String(next ?? ''))}
              >
                <Input
                  size="small"
                  data-testid="price-add-country"
                  aria-label="国家"
                  placeholder="搜索中文名或输入国家编码（如 SA）"
                  status={errStatus('country')}
                />
              </AutoComplete>
            </div>

            {/* 2. 产业 * */}
            <div>
              <FieldLabel text="产业" required />
              <Select
                size="small"
                value={industry}
                options={ADMIN_INDUSTRIES.map((x) => ({ value: x, label: x }))}
                data-testid="price-add-industry"
                aria-label="产业"
                status={errStatus('industry')}
                style={{ width: '100%' }}
                onChange={(v) => handleIndustryChange(String(v))}
              />
            </div>

            {/* 新国家内联补全行 */}
            {isNewCountry && (
              <div
                data-testid="price-add-new-country-box"
                style={{
                  gridColumn: '1 / -1',
                  padding: '8px 10px',
                  borderRadius: radius.control,
                  background: selectSoft,
                  border: `1px solid ${selectAccentFaint}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ fontSize: adminFont.note, fontWeight: 500, color: selectSoftInk }}>
                  检测到新国家「{ccUpper}」，保存时将同步登记到国家名录
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                  <div>
                    <FieldLabel text="国家名" required />
                    <Input
                      size="small"
                      value={countryName}
                      data-testid="price-add-new-country-name"
                      aria-label="国家名"
                      placeholder="如：哥伦比亚"
                      status={errStatus('newCountryName')}
                      onChange={(e) => setCountryName(e.target.value)}
                    />
                  </div>
                  <div>
                    <FieldLabel text="区域（选填）" />
                    <Select
                      size="small"
                      allowClear
                      popupMatchSelectWidth={false}
                      value={region || undefined}
                      options={regionOpts}
                      data-testid="price-add-new-country-region"
                      aria-label="区域"
                      placeholder="选择区域"
                      style={{ width: '100%' }}
                      onChange={(v) => setRegion(String(v ?? ''))}
                    />
                  </div>
                  <div>
                    <FieldLabel text="币种" required />
                    <Input
                      size="small"
                      value={currency}
                      data-testid="price-add-new-country-currency"
                      aria-label="币种"
                      placeholder="如：COP"
                      status={errStatus('newCountryCurrency')}
                      onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* 3. 品牌 * */}
            <div>
              <FieldLabel text="品牌" required hint={isNewBrand ? '新品牌' : undefined} />
              <AutoComplete
                size="small"
                value={brand}
                popupMatchSelectWidth={false}
                style={{ width: '100%' }}
                options={brandOpts}
                filterOption={(input, opt) =>
                  !input.trim() || String(opt?.label ?? opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
                }
                onChange={(next) => {
                  setBrand(String(next ?? ''));
                  setServerError(null);
                }}
                onSelect={(next) => {
                  setBrand(String(next ?? ''));
                  setServerError(null);
                }}
              >
                <Input
                  size="small"
                  data-testid="price-add-brand"
                  aria-label="品牌"
                  placeholder="选择或输入新品牌"
                  status={errStatus('brand')}
                />
              </AutoComplete>
            </div>

            {/* 6. 平台 * */}
            <div>
              <FieldLabel text="平台" required />
              <AutoComplete
                size="small"
                value={platform}
                popupMatchSelectWidth={false}
                style={{ width: '100%' }}
                options={platformOpts}
                filterOption={(input, opt) =>
                  !input.trim() || String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
                }
                onChange={(next) => {
                  setPlatform(String(next ?? ''));
                  setServerError(null);
                }}
                onSelect={(next) => {
                  setPlatform(String(next ?? ''));
                  setServerError(null);
                }}
              >
                <Input
                  size="small"
                  data-testid="price-add-platform"
                  aria-label="平台"
                  placeholder="选择或输入新平台"
                  status={errStatus('platform')}
                />
              </AutoComplete>
              {isNewPlatform && (
                <div data-testid="price-add-new-platform-hint" style={{ fontSize: adminFont.note, color: selectSoftInk, marginTop: 3 }}>
                  将同步登记为新平台
                </div>
              )}
            </div>

            {/* 4. 型号 *（整行展示 + 新型号即刻展示所属系列与传播名） */}
            <div style={{ gridColumn: '1 / -1' }}>
              <FieldLabel text="型号" required hint={isNewModel ? '新型号 · 将同步写入产品树' : undefined} />
              <CanonicalModelSelect
                value={model}
                onChange={(next) => {
                  setModel(next);
                  setServerError(null);
                }}
                onAdopt={(opt) => {
                  setModel(opt.model);
                  if (!brand.trim() || normalizeBrandAlias(brand).toLowerCase() !== normalizeBrandAlias(opt.brand).toLowerCase()) {
                    setBrand(opt.brand);
                  }
                  setServerError(null);
                }}
                industry={industry}
                brand={brand}
                placeholder="选择已有标准型号，或直接输入新型号"
                ariaLabel="型号"
              />
              {submitAttempted && fieldErrors.model && (
                <div style={{ fontSize: adminFont.note, color: color.error, marginTop: 3 }}>{fieldErrors.model}</div>
              )}
              {isNewModel && (
                <div
                  data-testid="price-add-new-model-box"
                  style={{
                    marginTop: 8,
                    padding: '10px 12px',
                    borderRadius: radius.control,
                    background: selectSoft,
                    border: `1px solid ${selectAccentFaint}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: adminFont.note, fontWeight: 500, color: selectSoftInk }}>
                    <span>
                      检测到新型号「{brand.trim() ? `${brand.trim()} ` : ''}{model.trim()}」，保存时将同步写入产品树
                    </span>
                    {isNewBrand && <StatusTag tone="new">新品牌</StatusTag>}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <div>
                      <FieldLabel text="所属系列（选填，留空 = 不指定系列）" />
                      <CanonicalSeriesSelect
                        value={series}
                        onChange={(next) => setSeries(next)}
                        industry={industry}
                        brand={brand}
                        inputTestId="price-add-series"
                        ariaLabel="所属系列"
                        placeholder="选择或输入系列（留空 = 不指定系列）"
                        style={{ width: '100%' }}
                      />
                    </div>
                    <div>
                      <FieldLabel text="传播名（选填）" />
                      <Input
                        size="small"
                        value={marketingName}
                        data-testid="price-add-marketing-name"
                        aria-label="传播名"
                        placeholder="如：Mate XT 非凡大师（可留空）"
                        onChange={(e) => setMarketingName(e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* 5. 配置2 *（仅 PC 在必填区显示：CPU/GPU 处理器） */}
            {industry === 'PC' && (
              <div style={{ gridColumn: '1 / -1' }}>
                <FieldLabel text="配置2（处理器）" required />
                <AutoComplete
                  size="small"
                  value={cfg2}
                  popupMatchSelectWidth={false}
                  style={{ width: '100%' }}
                  options={pcCpuOpts}
                  filterOption={(input, opt) =>
                    !input.trim() || String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
                  }
                  onChange={(next) => setCfg2(String(next ?? ''))}
                  onSelect={(next) => setCfg2(String(next ?? ''))}
                >
                  <Input
                    size="small"
                    data-testid="price-add-cfg2"
                    aria-label="配置2"
                    placeholder="如：Intel Core Ultra 7 / M4"
                    status={errStatus('cfg2')}
                  />
                </AutoComplete>
              </div>
            )}

            {/* 7. 周次 * & 采集日期 *（双向实时联动） */}
            <div>
              <FieldLabel text="周次" required hint="切换自动联动周三" />
              <AutoComplete
                size="small"
                value={week}
                popupMatchSelectWidth={false}
                style={{ width: '100%' }}
                options={weeks}
                filterOption={(input, opt) =>
                  !input.trim() || String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
                }
                onChange={(next) => handleWeekChange(String(next ?? ''))}
                onSelect={(next) => handleWeekChange(String(next ?? ''))}
              >
                <Input
                  size="small"
                  className="tnum"
                  data-testid="price-add-week"
                  aria-label="周次"
                  placeholder="如：2026W50"
                  status={errStatus('week')}
                />
              </AutoComplete>
            </div>
            <div>
              <FieldLabel text="采集日期" required hint="选日期自动算 ISO 周" />
              <DatePicker
                size="small"
                format="YYYY-MM-DD"
                value={toDayjsDate(crawlDate)}
                data-testid="price-add-date"
                aria-label="采集日期"
                placeholder="选择采集日期"
                status={errStatus('crawlDate')}
                style={{ width: '100%' }}
                onChange={(d, dateStr) => {
                  const s = typeof dateStr === 'string' && dateStr ? dateStr : (d ? d.format('YYYY-MM-DD') : '');
                  handleDateChange(s);
                }}
              />
            </div>

            {/* 8. 平台成交价（本币）* + 汇率（本币/美元）* + 实时折合美元预览 */}
            <div>
              <FieldLabel text="平台成交价（本币）" required />
              <InputNumber
                size="small"
                min={0.01}
                precision={2}
                addonBefore={effectiveCurrency || undefined}
                value={priceLocal}
                data-testid="price-add-price"
                aria-label="平台成交价（本币）"
                placeholder="输入本币成交价"
                status={errStatus('priceLocal')}
                style={{ width: '100%', fontFamily: font.family, fontVariantNumeric: 'tabular-nums' }}
                onChange={(val) => {
                  setPriceLocal(val == null ? null : Number(val));
                  setServerError(null);
                }}
              />
            </div>
            <div>
              <FieldLabel
                text="汇率（本币/美元）"
                required
                hint={
                  <span data-testid="price-add-usd-preview" className="tnum" style={{ color: usdPreview != null ? selectSoftInk : color.mute, fontWeight: usdPreview != null ? 600 : 400 }}>
                    {usdPreview != null
                      ? `折合美元：$${usdPreview.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                      : '折合美元：—'}
                  </span>
                }
              />
              <InputNumber
                size="small"
                min={0.0001}
                step={0.01}
                value={fxRate}
                data-testid="price-add-fx"
                aria-label="汇率（本币/美元）"
                placeholder="如：3.75"
                status={errStatus('fxRate')}
                style={{ width: '100%', fontFamily: font.family, fontVariantNumeric: 'tabular-nums' }}
                onChange={(val) => {
                  setFxRate(val == null ? null : Number(val));
                  setServerError(null);
                }}
              />
            </div>
          </div>
        </section>

        {/* 区块二：选填信息（按产业动态收敛，隐藏该产业禁用列） */}
        <section
          data-testid="price-add-optional-section"
          style={{
            border: `1px solid ${color.hairline}`,
            borderRadius: radius.card,
            background: color.canvasSoft,
            padding: '12px 14px',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: adminFont.title, fontWeight: 600, color: color.ink }}>选填信息</span>
              <StatusTag tone="neutral">选填</StatusTag>
            </div>
            <span style={{ fontSize: adminFont.note, color: color.mute }}>已按「{industry}」自动过滤适用字段</span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 12px' }}>
            <div>
              <FieldLabel text="平台划线价（RRP，选填）" />
              <InputNumber
                size="small"
                min={0.01}
                precision={2}
                addonBefore={effectiveCurrency || undefined}
                value={rrpLocal}
                data-testid="price-add-rrp"
                aria-label="平台划线价"
                placeholder="留空表示无划线价"
                status={errStatus('rrpLocal')}
                style={{ width: '100%', fontFamily: font.family, fontVariantNumeric: 'tabular-nums' }}
                onChange={(val) => setRrpLocal(val == null ? null : Number(val))}
              />
            </div>
            <div>
              <FieldLabel text="是否套装（选填）" />
              <Select
                size="small"
                value={bundle}
                options={BUNDLE_OPTIONS}
                data-testid="price-add-bundle"
                aria-label="是否套装"
                style={{ width: '100%' }}
                onChange={(v) => setBundle(String(v))}
              />
            </div>

            {industry === '手机' && (
              <>
                <div>
                  <FieldLabel text="配置1（如 12+256GB，选填）" />
                  <AutoComplete
                    size="small"
                    value={cfg1}
                    popupMatchSelectWidth={false}
                    style={{ width: '100%' }}
                    options={cfg1Opts}
                    filterOption={(input, opt) =>
                      !input.trim() || String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
                    }
                    onChange={(next) => setCfg1(String(next ?? ''))}
                    onSelect={(next) => setCfg1(String(next ?? ''))}
                  >
                    <Input
                      size="small"
                      data-testid="price-add-cfg1"
                      aria-label="配置1"
                      placeholder="选择或输入如 12+256GB"
                      status={errStatus('cfg1')}
                    />
                  </AutoComplete>
                </div>
                <div>
                  <FieldLabel text="配置2（网络制式，选填）" />
                  <Select
                    size="small"
                    allowClear
                    value={cfg2 || undefined}
                    options={PHONE_NET_OPTIONS}
                    data-testid="price-add-cfg2"
                    aria-label="配置2"
                    placeholder="4G / 5G（不区分则留空）"
                    style={{ width: '100%' }}
                    onChange={(v) => setCfg2(String(v ?? ''))}
                  />
                </div>
                <div style={{ gridColumn: '1 / -1' }}>
                  <FieldLabel text="配置5（特殊颜色，选填）" />
                  <Input
                    size="small"
                    value={cfg5}
                    data-testid="price-add-cfg5"
                    aria-label="配置5"
                    placeholder="常规颜色无需维护；仅独立定价特殊颜色填入"
                    onChange={(e) => setCfg5(e.target.value)}
                  />
                </div>
              </>
            )}

            {industry === '平板' && (
              <>
                <div>
                  <FieldLabel text="配置1（如 12+256GB，选填）" />
                  <AutoComplete
                    size="small"
                    value={cfg1}
                    popupMatchSelectWidth={false}
                    style={{ width: '100%' }}
                    options={cfg1Opts}
                    filterOption={(input, opt) =>
                      !input.trim() || String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
                    }
                    onChange={(next) => setCfg1(String(next ?? ''))}
                    onSelect={(next) => setCfg1(String(next ?? ''))}
                  >
                    <Input
                      size="small"
                      data-testid="price-add-cfg1"
                      aria-label="配置1"
                      placeholder="选择或输入如 12+256GB"
                      status={errStatus('cfg1')}
                    />
                  </AutoComplete>
                </div>
                <div>
                  <FieldLabel text="配置2（网络制式，选填）" />
                  <Select
                    size="small"
                    allowClear
                    value={cfg2 || undefined}
                    options={TABLET_NET_OPTIONS}
                    data-testid="price-add-cfg2"
                    aria-label="配置2"
                    placeholder="WiFi / 蜂窝"
                    style={{ width: '100%' }}
                    onChange={(v) => setCfg2(String(v ?? ''))}
                  />
                </div>
                <div>
                  <FieldLabel text="配置3（屏幕工艺，选填）" />
                  <Select
                    size="small"
                    allowClear
                    value={cfg3 || undefined}
                    options={TABLET_CFG2_OPTIONS}
                    data-testid="price-add-cfg3"
                    aria-label="配置3"
                    placeholder="选择屏幕工艺"
                    style={{ width: '100%' }}
                    onChange={(v) => setCfg3(String(v ?? ''))}
                  />
                </div>
                <div>
                  <FieldLabel text="配置5（特殊颜色，选填）" />
                  <Input
                    size="small"
                    value={cfg5}
                    data-testid="price-add-cfg5"
                    aria-label="配置5"
                    placeholder="仅独立维护特殊色填入"
                    onChange={(e) => setCfg5(e.target.value)}
                  />
                </div>
              </>
            )}

            {industry === '穿戴' && (
              <>
                <div>
                  <FieldLabel text="配置1（表盘尺寸，选填）" />
                  <AutoComplete
                    size="small"
                    value={cfg1}
                    popupMatchSelectWidth={false}
                    style={{ width: '100%' }}
                    options={cfg1Opts}
                    filterOption={(input, opt) =>
                      !input.trim() || String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
                    }
                    onChange={(next) => setCfg1(String(next ?? ''))}
                    onSelect={(next) => setCfg1(String(next ?? ''))}
                  >
                    <Input
                      size="small"
                      data-testid="price-add-cfg1"
                      aria-label="配置1"
                      placeholder="如：46mm"
                      status={errStatus('cfg1')}
                    />
                  </AutoComplete>
                </div>
                <div>
                  <FieldLabel text="配置2（网络制式，选填）" />
                  <Select
                    size="small"
                    allowClear
                    value={cfg2 || undefined}
                    options={WEARABLE_NET_OPTIONS}
                    data-testid="price-add-cfg2"
                    aria-label="配置2"
                    placeholder="蓝牙 / LTE"
                    style={{ width: '100%' }}
                    onChange={(v) => setCfg2(String(v ?? ''))}
                  />
                </div>
                <div>
                  <FieldLabel text="配置3（材质，选填）" />
                  <AutoComplete
                    size="small"
                    value={cfg3}
                    popupMatchSelectWidth={false}
                    style={{ width: '100%' }}
                    options={materialOpts}
                    filterOption={(input, opt) =>
                      !input.trim() || String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
                    }
                    onChange={(next) => setCfg3(String(next ?? ''))}
                    onSelect={(next) => setCfg3(String(next ?? ''))}
                  >
                    <Input size="small" data-testid="price-add-cfg3" aria-label="配置3" placeholder="如：titanium / 氟橡胶" />
                  </AutoComplete>
                </div>
                <div>
                  <FieldLabel text="配置5（特殊颜色，选填）" />
                  <Input
                    size="small"
                    value={cfg5}
                    data-testid="price-add-cfg5"
                    aria-label="配置5"
                    placeholder="仅独立维护特殊色填入"
                    onChange={(e) => setCfg5(e.target.value)}
                  />
                </div>
              </>
            )}

            {industry === 'PC' && (
              <>
                <div>
                  <FieldLabel text="配置1（内存+存储，选填）" />
                  <AutoComplete
                    size="small"
                    value={cfg1}
                    popupMatchSelectWidth={false}
                    style={{ width: '100%' }}
                    options={cfg1Opts}
                    filterOption={(input, opt) =>
                      !input.trim() || String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
                    }
                    onChange={(next) => setCfg1(String(next ?? ''))}
                    onSelect={(next) => setCfg1(String(next ?? ''))}
                  >
                    <Input
                      size="small"
                      data-testid="price-add-cfg1"
                      aria-label="配置1"
                      placeholder="如：16+512GB"
                      status={errStatus('cfg1')}
                    />
                  </AutoComplete>
                </div>
                <div>
                  <FieldLabel text="配置5（特殊颜色，选填）" />
                  <Input
                    size="small"
                    value={cfg5}
                    data-testid="price-add-cfg5"
                    aria-label="配置5"
                    placeholder="仅独立维护特殊色填入"
                    onChange={(e) => setCfg5(e.target.value)}
                  />
                </div>
              </>
            )}

            {(industry === '音频' || industry === 'IoT') && (
              <>
                <div style={{ gridColumn: '1 / -1' }}>
                  <FieldLabel text="配置5（特殊颜色，选填）" />
                  <Input
                    size="small"
                    value={cfg5}
                    data-testid="price-add-cfg5"
                    aria-label="配置5"
                    placeholder="音频/IoT 默认无配置；若需按特殊颜色独立维护请填入"
                    onChange={(e) => setCfg5(e.target.value)}
                  />
                </div>
                <div
                  data-testid="price-add-no-config-note"
                  style={{ gridColumn: '1 / -1', fontSize: adminFont.note, color: color.mute, padding: '2px 0' }}
                >
                  音频/IoT 默认无需填写存储与制式配置
                </div>
              </>
            )}

            <div>
              <FieldLabel text="分期（选填）" />
              <Input
                size="small"
                value={installment}
                data-testid="price-add-installment"
                aria-label="分期"
                placeholder="如：12期免息"
                onChange={(e) => setInstallment(e.target.value)}
              />
            </div>
            <div>
              <FieldLabel text="促销权益（选填）" />
              <Input
                size="small"
                value={promo}
                data-testid="price-add-promo"
                aria-label="促销权益"
                placeholder="如：赠保护壳 / 满减券"
                onChange={(e) => setPromo(e.target.value)}
              />
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <FieldLabel text="商品链接（选填）" />
              <Input
                size="small"
                value={link}
                data-testid="price-add-link"
                aria-label="商品链接"
                placeholder="https://..."
                status={errStatus('link')}
                onChange={(e) => setLink(e.target.value)}
              />
            </div>
          </div>
        </section>

        {((submitAttempted && errorList.length > 0) || serverError) && (
          <Alert
            type="error"
            showIcon
            data-testid="price-add-error"
            message={serverError ?? `请先修正以下 ${errorList.length} 项：${errorList.slice(0, 4).join('；')}${errorList.length > 4 ? '…' : ''}`}
          />
        )}
      </div>
    </Modal>
  );
}

/** 候选组（同 周 × 国家 × 平台 × 品牌 × 型号 × 配置1..5）的行筛选 */
const groupFiltersOf = (r: TableRow): Record<string, string> => {
  const f: Record<string, string> = { 周: r['周'], 国家编码: r['国家编码'], 产业: r['产业'] ?? '', 品牌: r['品牌'], 型号: r['型号'], 平台: r['平台'] };
  for (const c of ['配置1', '配置2', '配置3', '配置4', '配置5']) f[c] = r[c] ?? '';
  return f;
};

/** 重新采集并补录：生成一条「补采任务」（对应 周 × 产品 × 平台 出现新的价格行时自动置为已补录） */
function RecrawlModal({ row, defaultReason, onClose, onDone }: { row: TableRow; defaultReason: string; onClose: () => void; onDone: () => void }) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [busy, setBusy] = useState(false);
  const create = async (): Promise<void> => {
    // 校验不过时 validateFields 会 reject：这里吞掉（表单上已就地提示），不再抛成未处理的 Promise
    const v = await form.validateFields().catch(() => null) as { reason?: string } | null;
    if (!v) return;
    const reason = (v.reason ?? '').trim();
    if (!reason) return;
    const task: TableRow = { 备注: '' };
    for (const c of RECRAWL_COPY_COLS) task[c] = row[c] ?? '';
    task['创建时间'] = localStamp();
    task['状态'] = '待补采';
    task['原因'] = reason;
    task['关联行ID'] = row['行ID'] ?? '';
    setBusy(true);
    try {
      // 同一周已有待补采任务就不再重复生成（2026-12-04 审计 C-06）
      const pending = await fetchAllRows('补采任务', { filters: { 状态: '待补采' } });
      if (pending.rows.some((t) => taskLocateKey(t) === taskLocateKey(task))) {
        message.warning('这一周已有待补采任务，可在「补采任务」面板查看');
        onClose();
        return;
      }
      await writeRows('补采任务', [task], [], `补采任务-${row['行ID']}`);
      message.success('已生成补采任务；可在「补采任务」面板导出清单');
      onDone();
      onClose();
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="重新采集并补录"
      open
      onCancel={() => !busy && onClose()}
      closable={!busy}
      maskClosable={!busy}
      keyboard={!busy}
      cancelButtonProps={{ disabled: busy }}
      okText="生成补采任务"
      cancelText="取消"
      confirmLoading={busy}
      onOk={() => void create()}
    >
      <p style={{ margin: `0 0 ${space.md}px`, fontSize: 12, color: color.body }}>
        {[brandLabelOf(row['品牌']), row['型号'], [row['配置1'], row['配置2'], row['配置3'], row['配置4'], row['配置5']].filter(Boolean).join(' · ')].filter(Boolean).join(' ')} · {row['平台']} · 周 <span className="tnum">{row['周']}</span>
      </p>
      <Form form={form} layout="vertical" requiredMark={false} initialValues={{ reason: defaultReason }}>
        <Form.Item label="原因（采集同学能看到）" name="reason" rules={[{ required: true, whitespace: true, message: '请写明补采原因' }]}>
          <Input.TextArea rows={3} placeholder="例如：该周价格缺失 / 异常行已删除，请重新采集" aria-label="补采原因" />
        </Form.Item>
        <p style={{ margin: 0, fontSize: 11, color: color.mute }}>同一 周 × 产品 × 平台 出现新的价格行时，任务自动置为「已补录」。</p>
      </Form>
    </Modal>
  );
}

/** 补采任务面板：支持状态/国家/关键词筛选、分页、标记已补录、取消任务与一键定位价格行 */
function TaskPanel({
  open,
  onClose,
  canEdit,
  onChanged,
  guard,
  onLocateRow,
}: {
  open: boolean;
  onClose: () => void;
  canEdit: boolean;
  onChanged: () => void;
  guard: () => boolean;
  onLocateRow?: (taskRow: TableRow) => void;
}) {
  const { message, modal } = App.useApp();
  const [rows, setRows] = useState<TableRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [countryFilter, setCountryFilter] = useState<string>('');
  const [taskQuery, setTaskQuery] = useState<string>('');
  const [taskPage, setTaskPage] = useState<number>(1);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const reqSeqRef = useRef(0);
  const load = useCallback(async (): Promise<void> => {
    const seq = ++reqSeqRef.current;
    setError(null);
    try {
      const res = await fetchAllRows('补采任务', { sort: '创建时间', desc: true });
      if (seq !== reqSeqRef.current) return;
      setRows(res.rows);
    } catch (e) {
      if (seq !== reqSeqRef.current) return;
      // 读取失败如实报出来，不显示成「没有补采任务」（2026-12-04 审计 C-14）
      setError(apiErrorText(e));
    }
  }, []);
  useEffect(() => {
    if (open) void load();
    return () => {
      reqSeqRef.current += 1;
    };
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || busyTaskId != null) return;
      if (document.querySelector('.ant-modal-confirm, .ant-select-dropdown:not(.ant-select-dropdown-hidden)')) return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busyTaskId, onClose]);

  const taskCountryOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of rows ?? []) {
      const cc = (r['国家编码'] ?? '').trim();
      const name = (r['国家名'] ?? '').trim() || (cc ? countryNameOf(cc) : '');
      const key = cc || name;
      if (key && !map.has(key)) map.set(key, name || key);
    }
    return [{ value: '', label: '全部国家' }, ...[...map.entries()].map(([value, label]) => ({ value, label }))];
  }, [rows]);

  const filteredTasks = useMemo(() => {
    const list = rows ?? [];
    const q = taskQuery.trim().toLowerCase();
    return list.filter((r) => {
      const st = (r['状态'] || '待补采').trim();
      if (statusFilter && st !== statusFilter) return false;
      if (countryFilter) {
        const cc = (r['国家编码'] ?? '').trim() || (r['国家名'] ?? '').trim();
        if (cc !== countryFilter) return false;
      }
      if (!q) return true;
      return (
        (r['国家名'] ?? '').toLowerCase().includes(q) ||
        (r['国家编码'] ?? '').toLowerCase().includes(q) ||
        (r['品牌'] ?? '').toLowerCase().includes(q) ||
        (r['型号'] ?? '').toLowerCase().includes(q) ||
        (r['配置1'] ?? '').toLowerCase().includes(q) ||
        (r['平台'] ?? '').toLowerCase().includes(q) ||
        (r['周'] ?? '').toLowerCase().includes(q) ||
        (r['原因'] ?? '').toLowerCase().includes(q)
      );
    });
  }, [rows, statusFilter, countryFilter, taskQuery]);

  const markCompleted = async (r: TableRow): Promise<void> => {
    if (!guard()) return;
    const key = rowKeyOf(r);
    setBusyTaskId(key);
    try {
      await writeRows('补采任务', [{ ...r, 状态: '已补录' }], [], `标记已补录-${r['行ID']}`);
      message.success('已标记为「已补录」');
      await load();
      onChanged();
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      setBusyTaskId(null);
    }
  };

  const cancel = (r: TableRow): void => {
    // 取消后要重读表，待保存的改动会丢——先确认（2026-12-04 审计 C-02）
    if (!guard()) return;
    modal.confirm({
      ...confirmCancelDefaults,
      title: '取消这条补采任务？',
      content: `${r['国家名'] || r['国家编码']} · ${brandLabelOf(r['品牌'])} ${r['型号']} · ${r['平台']} · 周 ${r['周']}`,
      okText: '取消任务',
      cancelText: '返回',
      onOk: async () => {
        try {
          await writeRows('补采任务', [{ ...r, 状态: '已取消' }], [], `取消补采-${r['行ID']}`);
          message.success('已取消这条补采任务');
          await load();
          onChanged();
        } catch (e) {
          message.error(apiErrorText(e));
        }
      },
    });
  };

  const toneOf = (s: string): 'warn' | 'ok' | 'neutral' => (s === '待补采' ? 'warn' : s === '已补录' ? 'ok' : 'neutral');
  const taskBusy = busyTaskId != null;
  return (
    <Modal
      title="补采任务"
      open={open}
      onCancel={() => !taskBusy && onClose()}
      footer={null}
      width={1080}
      style={{ maxWidth: 'calc(100vw - 32px)' }}
      closable={!taskBusy}
      keyboard={!taskBusy}
      maskClosable={!taskBusy}
      destroyOnHidden
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: space.sm, marginBottom: space.sm }}>
        <Space size={space.xs} wrap>
          <Segmented
            size="small"
            aria-label="补采状态筛选"
            data-testid="task-status-filter"
            value={statusFilter}
            onChange={(v) => {
              setStatusFilter(String(v));
              setTaskPage(1);
            }}
            options={[
              { label: '全部状态', value: '' },
              { label: '仅待补采', value: '待补采' },
              { label: '仅已补录', value: '已补录' },
              { label: '仅已取消', value: '已取消' },
            ]}
          />
          <Select
            size="small"
            popupMatchSelectWidth={false}
            aria-label="补采国家筛选"
            value={countryFilter}
            onChange={(v) => {
              setCountryFilter(v);
              setTaskPage(1);
            }}
            options={taskCountryOptions}
            style={{ width: 112 }}
            showSearch
            optionFilterProp="label"
          />
          <Input
            allowClear
            size="small"
            aria-label="搜索补采任务"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="搜索型号 / 品牌 / 平台 / 原因"
            value={taskQuery}
            onChange={(e) => {
              setTaskQuery(e.target.value);
              setTaskPage(1);
            }}
            style={{ width: 204 }}
          />
        </Space>
        {isServiceMode() && (
          <Button
            size="small"
            icon={<DownloadOutlined />}
            data-testid="export-recrawl"
            onClick={() => void exportVia(message, exportUrl('补采任务', 'xlsx', { filters: { 状态: '待补采' } }), '补采任务-待补采.xlsx')}
          >
            导出待补采清单（xlsx）
          </Button>
        )}
      </div>
      <div style={{ fontSize: 11, color: color.mute, marginBottom: space.sm }}>
        同一 周 × 产品 × 平台 出现新的价格行时自动置为「已补录」，也可手工标记已补录或一键定位到价格明细。
      </div>
      {error && (
        <Alert
          type="error"
          showIcon
          message={`补采任务读取失败：${error}`}
          action={<Button size="small" onClick={() => void load()}>重试</Button>}
          style={{ marginBottom: space.sm }}
        />
      )}
      <Table<TableRow>
        className="lpl-admin-table lpl-admin-price-table"
        size="small"
        rowKey={rowKeyOf}
        loading={!rows}
        dataSource={filteredTasks}
        pagination={{
          current: taskPage,
          pageSize: 20,
          showSizeChanger: false,
          onChange: (p) => setTaskPage(p),
          showTotal: (t) => <span className="tnum">共 {formatInt(t)} 条</span>,
        }}
        scroll={{ x: 'max-content', y: 400 }}
        locale={{ emptyText: '没有补采任务' }}
        columns={[
          { title: '创建时间', dataIndex: '创建时间', width: 132, render: (v: string) => <span className="tnum">{(v || '').replace('T', ' ')}</span> },
          { title: '国家', dataIndex: '国家名', width: 84, render: (v: string, r) => <span title={r['国家编码']}>{v || countryNameOf(r['国家编码']) || r['国家编码']}</span> },
          { title: '产业', dataIndex: '产业', width: 64 },
          { title: '品牌', dataIndex: '品牌', width: 92 },
          { title: '型号', dataIndex: '型号', width: 150, ellipsis: true },
          {
            title: '配置',
            key: 'cfg',
            width: 168,
            ellipsis: true,
            render: (_: unknown, r) => <span title={[r['配置1'], r['配置2'], r['配置3'], r['配置4'], r['配置5']].filter(Boolean).join(' · ')}>{[r['配置1'], r['配置2'], r['配置3'], r['配置4'], r['配置5']].filter(Boolean).join(' · ') || '—'}</span>,
          },
          { title: '平台', dataIndex: '平台', width: 100 },
          { title: '周', dataIndex: '周', width: 84, render: (v: string) => <span className="tnum">{v}</span> },
          { title: '原因', dataIndex: '原因', width: 180, ellipsis: true },
          { title: '状态', dataIndex: '状态', width: 84, render: (v: string) => <StatusTag tone={toneOf(v)}>{v || '待补采'}</StatusTag> },
          { title: '关联行ID', dataIndex: '关联行ID', width: 92, render: (v: string) => <span className="tnum">{v || '—'}</span> },
          {
            title: '操作',
            key: 'op',
            width: canEdit ? 228 : 96,
            fixed: 'right' as const,
            render: (_: unknown, r: TableRow) => {
              const isPending = (r['状态'] || '待补采') === '待补采';
              const rk = rowKeyOf(r);
              return (
                <Space size={4} wrap={false}>
                  {onLocateRow && (
                    <Button
                      size="small"
                      type="link"
                      style={{ padding: '0 4px' }}
                      data-testid={`task-locate-${rk}`}
                      onClick={() => onLocateRow(r)}
                    >
                      定位价格行
                    </Button>
                  )}
                  {canEdit && isPending && (
                    <>
                      <Button
                        size="small"
                        loading={busyTaskId === rk}
                        data-testid={`task-mark-done-${rk}`}
                        onClick={() => void markCompleted(r)}
                      >
                        标记已补录
                      </Button>
                      <Button size="small" onClick={() => cancel(r)}>
                        取消任务
                      </Button>
                    </>
                  )}
                </Space>
              );
            },
          },
        ]}
      />
    </Modal>
  );
}

/** 缺数清单（缺数类问题不落在具体行上，支持单行补采与全选批量生成补采任务） */
function GapListModal({ canEdit, onClose, onChanged }: { canEdit: boolean; onClose: () => void; onChanged: () => void }): ReactNode {
  const { message } = App.useApp();
  const [rows, setRows] = useState<CleanIssue[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [gapPageSize, setGapPageSize] = useState(50);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const gapActionBusyRef = useRef(false);
  const configVersion = useConfigVersion();
  const dimWeeks = useMemo(
    () => dimTime.map((t) => `${t.week_id.slice(0, 4)}W${t.week_id.slice(4)}`).sort(),
    [configVersion],
  );

  const gapLoadSeqRef = useRef(0);
  const load = useCallback(async (): Promise<void> => {
    const seq = ++gapLoadSeqRef.current;
    setError(null);
    setRows(null);
    setSelectedIds([]);
    try {
      const all: CleanIssue[] = [];
      let offset = 0;
      for (let guard = 0; guard < 50; guard += 1) {
        const d = await fetchCleanCheck('gap', offset, 5000);
        if (seq !== gapLoadSeqRef.current) return;
        for (const iss of d.issues) all.push(iss);
        offset += d.issues.length;
        if (!d.issues.length || offset >= d.total) break;
      }
      if (seq !== gapLoadSeqRef.current) return;
      setRows(all);
    } catch (e) {
      if (seq !== gapLoadSeqRef.current) return;
      setError(apiErrorText(e));
    }
  }, []);
  useEffect(() => {
    void load();
    return () => {
      gapLoadSeqRef.current += 1;
    };
  }, [load]);

  /** 缺的周按数据重算（清单说明只列前 8 个）：该系列首尾有价周之间的日历周，去掉有价的 */
  const gapOf = async (
    issue: CleanIssue,
    cache?: Map<string, TableRow[]>,
  ): Promise<{ template: TableRow; weeks: string[] } | null> => {
    const f = { 国家编码: issue.key[0] ?? '', 平台: issue.key[1] ?? '', 品牌: issue.key[2] ?? '', 型号: issue.key[3] ?? '' };
    const fk = JSON.stringify(f);
    let allRows = cache?.get(fk);
    if (!allRows) {
      allRows = (await fetchAllRows('价格主表', { filters: f })).rows;
      cache?.set(fk, allRows);
    }
    const series = allRows.filter((x) => JSON.stringify(seriesLabelOf(x)) === JSON.stringify(issue.key));
    if (!series.length) return null;
    const hasPrice = (x: TableRow): boolean => {
      const v = (x['平台成交价'] ?? '').trim();
      return v !== '' && Number.isFinite(Number(v));
    };
    const priced = series.filter(hasPrice).map((x) => x['周'] ?? '').sort();
    if (priced.length < 2) return { template: series[0], weeks: [] };
    return { template: series[0], weeks: dimWeeks.filter((w) => priced[0] <= w && w <= priced[priced.length - 1] && !priced.includes(w)) };
  };

  /** 把这一处缺口缺的周各生成一条补采任务（已有待补采任务的周跳过） */
  const makeTasks = async (issue: CleanIssue): Promise<void> => {
    if (gapActionBusyRef.current) return;
    gapActionBusyRef.current = true;
    setBusyKey(issue.id);
    try {
      const found = await gapOf(issue);
      if (!found) throw new Error('价格主表里找不到这个产品的行，无法生成任务');
      const pending = new Set((await fetchAllRows('补采任务', { filters: { 状态: '待补采' } })).rows.map(taskLocateKey));
      const tasks: TableRow[] = [];
      for (const w of found.weeks) {
        const task: TableRow = { 备注: '' };
        for (const c of RECRAWL_COPY_COLS) task[c] = found.template[c] ?? '';
        task['周'] = w;
        task['创建时间'] = localStamp();
        task['状态'] = '待补采';
        task['原因'] = `缺数补采：${issue.detail}`;
        task['关联行ID'] = '';
        if (pending.has(taskLocateKey(task))) continue;
        pending.add(taskLocateKey(task));
        tasks.push(task);
      }
      if (!tasks.length) {
        message.info(found.weeks.length ? '这一处缺口缺的周都已有待补采任务' : '这一处缺口已经不存在（缺的周现在有价了）');
        return;
      }
      await writeRows('补采任务', tasks, [], `缺数补采-${tasks.length}周`);
      message.success(`已生成 ${tasks.length} 条补采任务`);
      onChanged();
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      gapActionBusyRef.current = false;
      setBusyKey(null);
    }
  };

  /** 一键为全部已选缺数项批量生成补采任务（按已有待补采任务去重） */
  const makeBatchTasks = async (): Promise<void> => {
    if (!rows || !selectedIds.length || batchBusy || gapActionBusyRef.current) return;
    gapActionBusyRef.current = true;
    setBatchBusy(true);
    try {
      const selectedSet = new Set(selectedIds);
      const targets = rows.filter((r) => selectedSet.has(r.id));
      let pending = new Set<string>();
      try {
        pending = new Set((await fetchAllRows('补采任务', { filters: { 状态: '待补采' } })).rows.map(taskLocateKey));
      } catch {
        /* 读不到待补采任务时按批内去重继续 */
      }
      const seriesCache = new Map<string, TableRow[]>();
      const tasks: TableRow[] = [];
      for (const issue of targets) {
        const found = await gapOf(issue, seriesCache);
        if (!found) continue;
        for (const w of found.weeks) {
          const task: TableRow = { 备注: '' };
          for (const c of RECRAWL_COPY_COLS) task[c] = found.template[c] ?? '';
          task['周'] = w;
          task['创建时间'] = localStamp();
          task['状态'] = '待补采';
          task['原因'] = `缺数补采：${issue.detail}`;
          task['关联行ID'] = '';
          const k = taskLocateKey(task);
          if (pending.has(k)) continue;
          pending.add(k);
          tasks.push(task);
        }
      }
      if (!tasks.length) {
        message.info('所选缺数项的缺失周均已有待补采任务或已补齐');
        return;
      }
      await writeRows('补采任务', tasks, [], `缺数批量补采-${tasks.length}周`);
      message.success(`已批量生成 ${tasks.length} 条补采任务`);
      setSelectedIds([]);
      onChanged();
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      gapActionBusyRef.current = false;
      setBatchBusy(false);
    }
  };

  const allSelected = Boolean(rows && rows.length > 0 && selectedIds.length === rows.length);
  const someSelected = selectedIds.length > 0 && !allSelected;
  const gapBusy = batchBusy || busyKey != null;

  return (
    <Modal
      title="缺数清单"
      open
      onCancel={() => !gapBusy && onClose()}
      closable={!gapBusy}
      maskClosable={!gapBusy}
      keyboard={!gapBusy}
      footer={null}
      width={1020}
      destroyOnHidden
    >
      <div data-testid="gap-list-modal">
      {error && (
        <Alert
          type="error"
          showIcon
          message={`缺数清单读取失败：${error}`}
          action={<Button size="small" onClick={() => void load()}>重试</Button>}
          style={{ marginBottom: space.sm }}
        />
      )}
      {canEdit && rows && rows.length > 0 && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: space.sm,
            flexWrap: 'wrap',
            marginBottom: space.sm,
            padding: `${space.xs + 2}px ${space.sm}px`,
            background: color.canvasSoft,
            border: `1px solid ${color.hairline}`,
            borderRadius: 6,
          }}
        >
          <Checkbox
            data-testid="gap-select-all"
            checked={allSelected}
            indeterminate={someSelected}
            disabled={batchBusy || !!busyKey}
            onChange={(e) => setSelectedIds(e.target.checked ? rows.map((r) => r.id) : [])}
          >
            <span style={{ fontSize: 12, color: color.ink }}>全选（{formatInt(rows.length)} 处）</span>
          </Checkbox>
          <span className="tnum" style={{ fontSize: 12, color: color.mute }}>
            已选 {formatInt(selectedIds.length)} 处
          </span>
          {selectedIds.length > 0 && (
            <Button size="small" type="link" style={{ padding: 0, height: 'auto' }} disabled={batchBusy} onClick={() => setSelectedIds([])}>
              清空
            </Button>
          )}
          <span style={{ flex: 1 }} />
          <Button
            size="small"
            type="primary"
            data-testid="gap-batch-make-tasks"
            loading={batchBusy}
            disabled={selectedIds.length === 0 || !!busyKey}
            onClick={() => void makeBatchTasks()}
          >
            批量生成补采任务{selectedIds.length > 0 ? `（${selectedIds.length}）` : ''}
          </Button>
        </div>
      )}
      <Table<CleanIssue>
        className="lpl-admin-table lpl-admin-price-table"
        size="small"
        rowKey="id"
        loading={!rows}
        dataSource={rows ?? []}
        rowSelection={
          canEdit
            ? {
                type: 'checkbox',
                columnWidth: 32,
                selectedRowKeys: selectedIds,
                onChange: (keys) => setSelectedIds(keys.map(String)),
              }
            : undefined
        }
        pagination={{
          current: page,
          pageSize: gapPageSize,
          showSizeChanger: true,
          pageSizeOptions: [20, 50, 100, 200],
          onChange: (nextPage, nextSize) => {
            if (nextSize !== gapPageSize) {
              setGapPageSize(nextSize);
              setPage(1);
            } else {
              setPage(nextPage);
            }
          },
          showTotal: (t) => <span className="tnum">共 {formatInt(t)} 处 · 每页 {gapPageSize}</span>,
        }}
        scroll={{ y: 420 }}
        locale={{ emptyText: '没有缺数' }}
        columns={[
          { title: '国家', key: 'cc', width: 88, render: (_: unknown, i) => <span>{countryNameOf(i.key[0])}</span> },
          { title: '平台', key: 'pf', width: 100, render: (_: unknown, i) => <span>{i.key[1]}</span> },
          { title: '品牌', key: 'brand', width: 90, render: (_: unknown, i) => <span>{brandLabelOf(i.key[2] ?? '')}</span> },
          { title: '型号', key: 'model', width: 170, ellipsis: true, render: (_: unknown, i) => <span>{i.key[3]}</span> },
          { title: '配置', key: 'cfg', width: 180, ellipsis: true, render: (_: unknown, i) => <span>{i.key.slice(4).join(' · ') || '—'}</span> },
          { title: '说明', dataIndex: 'detail' },
          ...(canEdit
            ? [
                {
                  title: '操作',
                  key: 'op',
                  width: 132,
                  render: (_: unknown, i: CleanIssue) => (
                    <Button size="small" loading={busyKey === i.id} disabled={batchBusy || (busyKey != null && busyKey !== i.id)} onClick={() => void makeTasks(i)} data-testid="gap-make-tasks">
                      生成补采任务
                    </Button>
                  ),
                },
              ]
            : []),
        ]}
      />
      </div>
    </Modal>
  );
}

import { canRestoreBackups, useRole } from '../../access/role';

export default function PriceDetailPage({
  canEdit,
  filters,
  onFiltersChange,
  scope,
  onScopeChange,
  onNavigateSection,
}: {
  canEdit: boolean;
  filters: PriceFilters;
  onFiltersChange: (f: PriceFilters) => void;
  scope?: { countryCode?: string; industry?: Industry | string };
  onScopeChange?: (patch: Partial<{ countryCode: string; industry: Industry }>) => void;
  onNavigateSection?: (sec: 'tree' | 'benchmark' | 'defaults') => void;
}) {
  const { message, modal } = App.useApp();
  const { state: dashFilterState } = useFilters();
  const inheritedIndustry =
    toIndustryZh(scope?.industry) ??
    toIndustryZh(dashFilterState?.industry) ??
    DEFAULT_ADMIN_INDUSTRY;
  // 「备份恢复」分区只对管理员开放：数据维护角色看到的提示不能把他往一个进不去的地方指（2026-12-04 审计 C-22）
  const role = useRole();
  const restoreNote = canRestoreBackups(role) ? '写备份，可在「备份恢复」恢复。' : '写入前服务器会自动备份。';
  const serverOn = isServiceMode();
  const [viewMode, setViewMode] = useState<'judge' | 'table'>(() => {
    if (!isServiceMode()) return 'table';
    try {
      const q = new URLSearchParams(window.location.search);
      if (q.get('view') === 'table') return 'table';
      if (q.get('view') === 'judge' || q.get('view') === 'raw' || q.get('openCandidates') === '1') return 'judge';
      const saved = readHistoryPriceDeepLink();
      if (saved?.view === 'table') return 'table';
      if (saved?.view === 'judge' || saved?.openCandidates) return 'judge';
    } catch {
      /* 测试环境忽略 */
    }
    return 'table';
  });
  const effectiveView: 'judge' | 'table' = serverOn ? viewMode : 'table';
  const effectiveViewRef = useRef(effectiveView);
  effectiveViewRef.current = effectiveView;
  const [rawCommitStatus, setRawCommitStatus] = useState<RawCommitStatus | null>(null);
  const [rawPreviewFailed, setRawPreviewFailed] = useState(false);
  const [commitRawOpen, setCommitRawOpen] = useState(false);
  const [commitRawMode, setCommitRawMode] = useState<'upsert' | 'replace'>('upsert');
  const [commitRawBusy, setCommitRawBusy] = useState(false);
  const [lastCommitBackupId, setLastCommitBackupId] = useState<string | null>(null);
  const [adjStats, setAdjStats] = useState<AdjudicationStats | null>(null);
  const [adjFilters, setAdjFilters] = useState<PriceFilters>({});
  const [judgeSubView, setJudgeSubView] = useState<'product' | 'week' | 'spec'>(() => {
    try {
      const sub = new URLSearchParams(window.location.search).get('sub') ?? readHistoryPriceDeepLink()?.sub;
      if (sub === 'week' || sub === 'spec' || sub === 'product') return sub;
    } catch {
      /* 测试环境忽略 */
    }
    return 'product';
  });
  const flushAdjSearchRef = useRef<(() => PriceFilters) | null>(null);
  const confirmDiscardStagedRef = useRef<((actionLabel?: string) => boolean) | null>(null);
  const [adjReloadToken, setAdjReloadToken] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePageViewState<number>(
    'admin.price.pageSize',
    () => DEFAULT_PAGE_SIZE,
    (v): v is number => typeof v === 'number' && PAGE_SIZE_OPTIONS.includes(v),
  );
  const [total, setTotal] = useState(0);
  const [sort, setSort] = useState<{ col?: string; desc?: boolean }>({});
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [qInput, setQInput] = useState(filters.q ?? '');
  const reloadTableRef = useRef<() => Promise<void>>(async () => {});
  // 展示明细 CRUD 直接操作对齐前端的 30 列「看板价格表」
  const draft = useDraftRows(DISPLAY_PRICE_TABLE, { rowLabelOf, onReload: () => reloadTableRef.current() });

  const rawCommitSeqRef = useRef(0);
  const loadRawCommitStatus = useCallback(async (): Promise<void> => {
    if (!isServiceMode() || typeof fetchRawCommitStatus !== 'function') return;
    const seq = ++rawCommitSeqRef.current;
    setRawCommitStatus(null);
    setRawPreviewFailed(false);
    try {
      const st = await fetchRawCommitStatus();
      if (seq !== rawCommitSeqRef.current) return;
      if (!st?.tablesVersion || !st.preview) setRawPreviewFailed(true);
      else setRawCommitStatus(st);
    } catch {
      if (seq === rawCommitSeqRef.current) setRawPreviewFailed(true);
    }
  }, []);

  useEffect(() => {
    void loadRawCommitStatus();
    return () => {
      rawCommitSeqRef.current += 1;
    };
  }, [loadRawCommitStatus]);

  // ---- 异常清单（clean_issues；⚠ 标记 + 只看异常 + 类型筛选 + 阈值设置共用） ----
  const [issues, setIssues] = useState<CleanIssue[]>([]);
  const [serverCounts, setServerCounts] = useState<Partial<Record<CleanKind, number>> | null>(null);
  const [cleanConfig, setCleanConfig] = useState<CleanConfig>({ ...DEFAULT_CLEAN_CONFIG });
  const [cleanDefaults, setCleanDefaults] = useState<CleanConfig>({ ...DEFAULT_CLEAN_CONFIG });
  const [thresholdOpen, setThresholdOpen] = useState(false);
  // 草稿只存用户动过的字段，提交时其余沿用服务端现值（审计 C-23）
  const [thresholdDraft, setThresholdDraft] = useState<ThresholdDraft>({});
  const [thresholdBusy, setThresholdBusy] = useState(false);
  const thresholdBusyRef = useRef(false);
  /** 「恢复默认」之前的那份阈值：留作单步撤销（审计 C-23：PRODUCT.md 要求写阈值可撤销） */
  const [undoReset, setUndoReset] = useState<CleanConfig | null>(null);
  const thresholdIsDefault = isDefaultThresholds(cleanConfig, cleanDefaults);
  /** 提交前校验的结果（实时显示在弹窗里；null = 可以保存） */
  const thresholdError = useMemo(() => validateThresholdDraft(cleanConfig, thresholdDraft), [cleanConfig, thresholdDraft]);
  const [issuesEpoch, setIssuesEpoch] = useState(0);
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [onlyMultiCandidates, setOnlyMultiCandidates] = useState(false);
  const [kinds, setKinds] = useState<CleanKind[]>([]);
  const issuesSeqRef = useRef(0);
  const loadIssues = useCallback(async (): Promise<void> => {
    const seq = ++issuesSeqRef.current;
    setIssuesError(null);
    try {
      // 全量翻页拉齐全部挂行异常（hasRows=true 跳过无行ID的缺周载荷，服务端 counts 仍返回全 7 类精确计数）
      const pageSize = 5000;
      const all: CleanIssue[] = [];
      let offset = 0;
      let countsFromServer: Partial<Record<CleanKind, number>> | null = null;
      for (let guard = 0; guard < 50; guard += 1) {
        const d = await fetchCleanCheck('', offset, pageSize, { hasRows: true });
        if (seq !== issuesSeqRef.current) return;
        if (offset === 0) {
          if (d.counts && Object.keys(d.counts).length > 0) countsFromServer = d.counts;
          if (d.config) setCleanConfig(d.config);
          if (d.defaults) setCleanDefaults(d.defaults);
        }
        for (const iss of d.issues) all.push(iss);
        offset += d.issues.length;
        if (!d.issues.length || offset >= d.total) break;
      }
      if (seq !== issuesSeqRef.current) return;
      setIssues(all);
      setServerCounts(countsFromServer);
    } catch (e) {
      if (seq !== issuesSeqRef.current) return;
      // 读取失败如实报出来（2026-12-04 审计 C-14）：此前清空成「没有异常」，⚠ 标记与计数一起消失
      setIssues([]);
      setServerCounts(null);
      setIssuesError(apiErrorText(e));
    }
    if (seq === issuesSeqRef.current) setIssuesEpoch((n) => n + 1);
  }, []);
  useEffect(() => {
    void loadIssues();
    return () => {
      issuesSeqRef.current += 1;
    };
  }, [loadIssues]);
  const issueMap = useMemo(() => {
    const m = new Map<string, CleanIssue[]>();
    for (const i of issues) {
      for (const id of i.rowIds) {
        let list = m.get(id);
        if (!list) m.set(id, (list = []));
        list.push(i);
      }
    }
    return m;
  }, [issues]);
  const issueMapRef = useRef(issueMap);
  issueMapRef.current = issueMap;
  const kindsRef = useRef(kinds);
  kindsRef.current = kinds;
  /** chip 上的数字 = 点下去能看到的行数（2026-12-04 审计 C-25）：此前取服务端按「问题」的计数——一个环比问题
   *  挂两行、一行又可挂多个同类问题，「环比异常 40」点下去可能是 58 行。有行的问题按行去重；
   *  没有具体行的类型（缺周）不在 issues 里，只能取服务端的问题数另计，界面标注「无具体行」。 */
  const kindCounts = useMemo(() => {
    const rowsByKind = new Map<CleanKind, Set<string>>();
    for (const i of issues) {
      if (!i.rowIds.length) continue;
      let s = rowsByKind.get(i.kind);
      if (!s) rowsByKind.set(i.kind, (s = new Set<string>()));
      for (const id of i.rowIds) s.add(id);
    }
    const c = new Map<CleanKind, number>();
    for (const t of CLEAN_TYPES) c.set(t.key, rowsByKind.get(t.key)?.size ?? 0);
    for (const [k, v] of Object.entries(serverCounts ?? {})) {
      if (typeof v === 'number' && !rowsByKind.has(k as CleanKind)) c.set(k as CleanKind, v);
    }
    return c;
  }, [issues, serverCounts]);

  /** 有待保存改动时先确认（2026-12-04 审计 C-02）：带确认的这些入口做完都要重读表，重读会清掉待保存改动 */
  const draftGuard = (): boolean =>
    draft.count === 0 || window.confirm(pendingActionText(draft.count, '继续'));
  const stagedAdjGuard = (actionLabel?: string): boolean =>
    !(confirmDiscardStagedRef.current && !confirmDiscardStagedRef.current(actionLabel));

  const openThresholdModal = (): void => {
    if (!draftGuard()) return;
    setThresholdDraft({});
    setThresholdOpen(true);
  };

  const saveThresholds = async (reset = false): Promise<void> => {
    if (thresholdBusyRef.current) return;
    if (!reset) {
      // 清空 / 越界在提交前拦住（审计 C-23）：此前清空输入后界面显示空、提交上去的却还是旧值
      if (thresholdError) return;
    }
    thresholdBusyRef.current = true;
    setThresholdBusy(true);
    try {
      const prev = cleanConfig;
      const res = await updateCleanConfig(reset ? { reset: true } : { config: mergeThresholdDraft(cleanConfig, thresholdDraft) });
      setCleanConfig(res.config);
      setCleanDefaults(res.defaults);
      setThresholdDraft({});
      setThresholdOpen(false);
      await loadIssues();
      setAdjReloadToken((n) => n + 1);
      if (reset) {
        // 旧阈值留在成功提示里，并可在「撤销恢复」里一步写回（审计 C-23）
        const changed = thresholdDiffKeys(prev, res.config);
        setUndoReset(changed.length ? prev : null);
        message.success(`已恢复默认并重算${changed.length ? `；此前为 ${formatThresholdDisplayText(formatThresholds(prev, changed))}` : ''}`);
      } else {
        setUndoReset(null);
        message.success('异常阈值已保存并重算');
      }
    } catch (e) {
      // 失败时弹层不关、草稿保留，原因直接提示（审计 C-23：保存失败后弹层是否关闭）
      message.error(apiErrorText(e));
    } finally {
      thresholdBusyRef.current = false;
      setThresholdBusy(false);
    }
  };

  /** 恢复默认先确认：列出会被改掉的那几项的现值与默认值（审计 C-23） */
  const confirmResetThresholds = (): void => {
    const changed = thresholdDiffKeys(cleanConfig, cleanDefaults);
    if (!changed.length) return;
    modal.confirm({
      ...confirmCancelDefaults,
      title: '恢复默认阈值？',
      width: 520,
      content: (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          <span>当前：<span className="tnum">{formatThresholdDisplayText(formatThresholds(cleanConfig, changed))}</span></span>
          <span>恢复为：<span className="tnum">{formatThresholdDisplayText(formatThresholds(cleanDefaults, changed))}</span></span>
          <span style={{ color: color.mute }}>保存后立即全表重算</span>
        </div>
      ),
      okText: '恢复默认',
      cancelText: '取消',
      onOk: () => saveThresholds(true),
    });
  };

  /** 撤销上一次「恢复默认」：把之前那份阈值原样写回并重算 */
  const undoResetThresholds = async (): Promise<void> => {
    if (!undoReset || thresholdBusyRef.current) return;
    thresholdBusyRef.current = true;
    setThresholdBusy(true);
    try {
      const res = await updateCleanConfig({ config: undoReset });
      setCleanConfig(res.config);
      setCleanDefaults(res.defaults);
      setUndoReset(null);
      await loadIssues();
      setAdjReloadToken((n) => n + 1);
      message.success('已撤销恢复并重算');
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      thresholdBusyRef.current = false;
      setThresholdBusy(false);
    }
  };

  // ---- 批量处理（常驻勾选 + 全选当前页 / 全选全部筛选 + 批量改价/编辑/采信/忽略/补采/删该周） ----
  const [checkedRows, setCheckedRows] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState<{ label: string; done: number; total: number } | null>(null);
  const [batchFails, setBatchFails] = useState<{ label: string; reason: string }[]>([]);
  const [selectAllBusy, setSelectAllBusy] = useState(false);
  const selectAllSeqRef = useRef(0);
  const selectAllBusyRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      selectAllSeqRef.current += 1;
    };
  }, []);

  const invalidateSelectAll = useCallback(() => {
    selectAllSeqRef.current += 1;
    selectAllBusyRef.current = false;
    setSelectAllBusy(false);
  }, []);
  /** 上一轮批量结果（完成后留在状态条上，直到下一次批量开始） */
  const [batchDone, setBatchDone] = useState<{ label: string; ok: number; fail: number } | null>(null);
  const [batchEditOpen, setBatchEditOpen] = useState(false);
  const [batchEditMode, setBatchEditMode] = useState<'fixed' | 'pct'>('fixed');
  const [batchEditPrice, setBatchEditPrice] = useState<number | null>(null);
  const [batchEditRrp, setBatchEditRrp] = useState<number | null>(null);
  const [batchEditPricePct, setBatchEditPricePct] = useState<number | null>(null);
  const [batchEditRrpPct, setBatchEditRrpPct] = useState<number | null>(null);
  const [batchEditPlatform, setBatchEditPlatform] = useState('');
  const [batchEditBusy, setBatchEditBusy] = useState(false);
  const [batchRecrawlOpen, setBatchRecrawlOpen] = useState(false);
  const [batchRecrawlReason, setBatchRecrawlReason] = useState('');
  const [batchDeleteRowsOpen, setBatchDeleteRowsOpen] = useState(false);
  const [batchDeleteRowsConfirm, setBatchDeleteRowsConfirm] = useState('');
  const [clearAllTarget, setClearAllTarget] = useState<'看板价格表' | '价格主表' | null>(null);
  const [clearAllPreview, setClearAllPreview] = useState<{ total: number; version: string } | 'error' | null>(null);
  const [clearAllConfirm, setClearAllConfirm] = useState('');
  const [clearAllBusy, setClearAllBusy] = useState(false);
  const clearAllSeqRef = useRef(0);
  /** 「只看异常 / 异常类型」或「全选全部筛选」缓存的全量行 */
  const filteredRowsRef = useRef<TableRow[]>([]);
  const knownRowsByKeyRef = useRef<Map<string, TableRow>>(new Map());

  // ---- 补采任务计数 ----
  const [taskCount, setTaskCount] = useState<number | null>(null);
  const [tasksOpen, setTasksOpen] = useState(false);
  const taskCountSeqRef = useRef(0);
  const loadTaskCount = useCallback(async (): Promise<void> => {
    const seq = ++taskCountSeqRef.current;
    try {
      const r = await queryTable('补采任务', { filters: { 状态: '待补采' }, limit: 1 });
      if (seq !== taskCountSeqRef.current) return;
      setTaskCount(r.total);
      setTaskCountError(false);
    } catch {
      if (seq !== taskCountSeqRef.current) return;
      // 读不到计数不冒充 0（2026-12-04 审计 C-14）
      setTaskCount(null);
      setTaskCountError(true);
    }
  }, []);
  useEffect(() => {
    void loadTaskCount();
    return () => {
      taskCountSeqRef.current += 1;
      clearAllSeqRef.current += 1;
    };
  }, [loadTaskCount]);

  // ---- 弹层 ----
  const [importOpen, setImportOpen] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const importTriggerRef = useRef<HTMLElement | null>(null);
  const [addModalState, setAddModalState] = useState<{ sourceRow: TableRow | null; afterKey?: string } | null>(null);
  const [deepLinkEpoch, setDeepLinkEpoch] = useState(0);
  const [otherIOOpen, setOtherIOOpen] = useState(false);
  const otherIOTriggerRef = useRef<HTMLElement | null>(null);
  const [versionBase, setVersionBase] = useState<TableRow | null>(null);
  const [recrawlRow, setRecrawlRow] = useState<TableRow | null>(null);
  const [ignoring, setIgnoring] = useState<CleanIssue | null>(null);
  const [ignoreNote, setIgnoreNote] = useState('');
  const [ignoreBusy, setIgnoreBusy] = useState(false);
  const ignoreBusyRef = useRef(false);
  const [gapListOpen, setGapListOpen] = useState(false);
  const [issuesError, setIssuesError] = useState<string | null>(null);
  const [taskCountError, setTaskCountError] = useState(false);
  /** 最近一次读到的已保存行与列顺序：处理菜单按已保存的值定位（不用页面上还没保存的改动），导出按表头顺序出列 */
  const baseRowsRef = useRef<TableRow[]>([]);
  const columnsRef = useRef<string[]>(DISPLAY_PRICE_COLUMNS);
  /** 只认最后一次发起的读取（审计 C-07） */
  const loadSeq = useRef(0);
  const loadedOnceRef = useRef(false);
  /** 这次操作改了价格行：刷新后页内重取数据包 */
  const packDirtyRef = useRef(false);

  // ---- 深链（支持首次进入与浏览器后退/前进恢复）：预设筛选 + 高亮目标行 + 可选直开候选面板 ----
  const [targetRow, setTargetRow] = useState<string | null>(null);
  const pendingOpenCandidatesRef = useRef(false);
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const onFiltersChangeRef = useRef(onFiltersChange);
  onFiltersChangeRef.current = onFiltersChange;
  const onScopeChangeRef = useRef(onScopeChange);
  onScopeChangeRef.current = onScopeChange;
  const deepApplied = useRef(false);

  const syncScopeFromPricePatch = useCallback((patch: Partial<PriceFilters>): void => {
    const scopePatch: Partial<{ countryCode: string; industry: Industry }> = {};
    if (patch.国家编码) {
      scopePatch.countryCode = patch.国家编码;
    }
    if (patch.产业) {
      const entry = ADMIN_INDUSTRY_ENTRIES.find(([, label]) => label === patch.产业);
      if (entry) scopePatch.industry = entry[0];
    }
    if (scopePatch.countryCode || scopePatch.industry) {
      onScopeChangeRef.current?.(scopePatch);
    }
  }, []);

  const applyDeepLinkState = useCallback(
    (fromPopState: boolean): void => {
      if (typeof window === 'undefined') return;
      const { hasQueryKeys, payload: queryPayload } = parseLocationPriceDeepLink(window.location.search);
      let activePayload: PriceDeepLinkPayload | null = null;
      if (hasQueryKeys) {
        activePayload = queryPayload;
        try {
          const url = new URL(window.location.href);
          for (const k of PRICE_DEEP_LINK_QUERY_KEYS) url.searchParams.delete(k);
          const searchStr = url.searchParams.toString();
          const cleanUrl = `${url.pathname}${searchStr ? `?${searchStr}` : ''}${url.hash}`;
          const prevState =
            window.history.state && typeof window.history.state === 'object' ? window.history.state : {};
          window.history.replaceState({ ...prevState, plPriceDeepLink: queryPayload }, '', cleanUrl);
        } catch {
          writeUrlPatch({
            cc: null,
            industry: null,
            ind: null,
            brand: null,
            model: null,
            config: null,
            cfg1: null,
            platform: null,
            week: null,
            weekFrom: null,
            weekTo: null,
            row: null,
            openCandidates: null,
            view: null,
            sub: null,
          });
        }
      } else {
        activePayload = readHistoryPriceDeepLink();
      }

      if (activePayload) {
        const nextView: 'judge' | 'table' = isServiceMode()
          ? activePayload.view ?? (activePayload.openCandidates ? 'judge' : 'table')
          : 'table';
        const nextSub: 'product' | 'week' | 'spec' = activePayload.sub ?? 'product';
        setViewMode(nextView);
        effectiveViewRef.current = nextView;
        setJudgeSubView(nextSub);

        const patch = activePayload.filters;
        const shouldInheritIndustry =
          !patch.产业 &&
          !filtersRef.current.产业 &&
          (scope?.industry != null || (dashFilterState?.industry != null && dashFilterState.industry !== DEFAULT_ADMIN_INDUSTRY_CODE));
        if (Object.keys(patch).length || shouldInheritIndustry) {
          const baseFilters = fromPopState ? {} : filtersRef.current;
          const nextTableFilters: PriceFilters = {
            ...baseFilters,
            ...(shouldInheritIndustry || (!patch.产业 && fromPopState) ? { 产业: inheritedIndustry } : {}),
            ...patch,
          };
          filtersRef.current = nextTableFilters;
          setQInput(nextTableFilters.q ?? '');
          onFiltersChangeRef.current(nextTableFilters);
        }
        if (Object.keys(patch).length) {
          setAdjFilters((prev) => (fromPopState ? { ...patch } : { ...prev, ...patch }));
          syncScopeFromPricePatch(patch);
        }
        setTargetRow(activePayload.row ?? null);
        if (activePayload.openCandidates && nextView === 'table') {
          pendingOpenCandidatesRef.current = true;
          setDeepLinkEpoch((n) => n + 1);
        } else if (fromPopState) {
          pendingOpenCandidatesRef.current = false;
          setVersionBase(null);
        }
        return;
      }

      if (!fromPopState) {
        const shouldInheritIndustry =
          !filtersRef.current.产业 &&
          (scope?.industry != null || (dashFilterState?.industry != null && dashFilterState.industry !== DEFAULT_ADMIN_INDUSTRY_CODE));
        if (shouldInheritIndustry) {
          const nextTableFilters: PriceFilters = {
            ...filtersRef.current,
            产业: inheritedIndustry,
          };
          filtersRef.current = nextTableFilters;
          onFiltersChangeRef.current(nextTableFilters);
        }
      } else {
        setViewMode('table');
        effectiveViewRef.current = 'table';
        setJudgeSubView('product');
        setTargetRow(null);
        pendingOpenCandidatesRef.current = false;
        setVersionBase(null);
      }
    },
    [dashFilterState?.industry, inheritedIndustry, scope?.industry, syncScopeFromPricePatch],
  );

  useEffect(() => {
    if (deepApplied.current) return;
    deepApplied.current = true;
    applyDeepLinkState(false);
  }, [applyDeepLinkState]);

  // 监听导入后「去规格碎片体检收敛」事件或 URL popstate 恢复深链 / view / sub
  useEffect(() => {
    const openSpec = (): void => {
      setImportOpen(false);
      setOtherIOOpen(false);
      setViewMode('judge');
      setJudgeSubView('spec');
    };
    const onPop = (): void => {
      try {
        const qs = new URLSearchParams(window.location.search);
        if (qs.get('p') !== 'config' && !isDataToolOnly()) return;
        const sec = (qs.get('s') ?? '').trim();
        if (sec && sec !== 'price' && sec !== 'io' && sec !== 'clean' && sec !== 'cleaner') return;
        if (qs.get('sub') === 'spec') {
          setImportOpen(false);
          setOtherIOOpen(false);
        }
        applyDeepLinkState(true);
      } catch {
        /* 忽略 */
      }
    };
    window.addEventListener('lpl:admin-open-spec-governance', openSpec);
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('lpl:admin-open-spec-governance', openSpec);
      window.removeEventListener('popstate', onPop);
    };
  }, [applyDeepLinkState]);

  /** 当前页已经超出数据范围（批量删除删光了最后一页、或改筛选后行数变少）：退到最后一页有数据的页，不停在空页上（2026-12-04 审计 C-22） */
  const pageOutOfData = (count: number): boolean => {
    const last = Math.max(1, Math.ceil(count / pageSize));
    if (page <= last) return false;
    setPage(last);
    return true;
  };

  const checkedFilterKey = `${JSON.stringify(filters)}|${onlyIssues}|${onlyMultiCandidates}|${kinds.join(',')}|${issuesEpoch}`;
  const checkedFilterRef = useRef('');
  useEffect(() => {
    invalidateSelectAll();
  }, [checkedFilterKey, invalidateSelectAll]);

  // ---- 读表：「只看异常」或选了异常类型 = 拉全量 + 按异常行客户端过滤分页；否则服务端分页 ----
  const load = useCallback(async (): Promise<void> => {
    // 只认最后一次发起的读取（2026-12-04 审计 C-07）：连续换筛选时，先发的慢请求后到会把结果盖回去
    const seq = ++loadSeq.current;
    setLoading(true);
    setLoadError(null);
    try {
      const qp = priceQueryOf(filters);
      const ks = kindsRef.current;
      const clientMode = onlyIssues || ks.length > 0 || onlyMultiCandidates;
      if (clientMode) {
        const all = await fetchAllRows(DISPLAY_PRICE_TABLE, { ...qp, sort: sort.col, desc: sort.desc });
        if (seq !== loadSeq.current) return;
        loadedOnceRef.current = true;
        if (all.columns.length) columnsRef.current = all.columns;
        const m = issueMapRef.current;
        let multiGroupKeys: Set<string> | null = null;
        if (onlyMultiCandidates) {
          const counts = new Map<string, number>();
          for (const r of all.rows) {
            const p = Number(r['平台成交价']);
            if (!Number.isFinite(p) || p <= 0) continue;
            const gk = JSON.stringify(groupFiltersOf(r));
            counts.set(gk, (counts.get(gk) ?? 0) + 1);
          }
          multiGroupKeys = new Set([...counts.entries()].filter(([, n]) => n >= 2).map(([k]) => k));
        }
        const rows = all.rows.filter((r) => {
          const list = m.get(rowKeyOf(r)) ?? [];
          if (onlyIssues && !list.length) return false;
          if (ks.length && !list.some((i) => ks.includes(i.kind))) return false;
          if (multiGroupKeys && !multiGroupKeys.has(JSON.stringify(groupFiltersOf(r)))) return false;
          return true;
        });
        if (pageOutOfData(rows.length)) return;
        filteredRowsRef.current = rows;
        if (checkedFilterRef.current !== checkedFilterKey) {
          checkedFilterRef.current = checkedFilterKey;
          knownRowsByKeyRef.current.clear();
          setCheckedRows([]);
        } else {
          const validKeys = new Set(rows.map(rowKeyOf));
          setCheckedRows((prev) => (prev.length ? prev.filter((k) => validKeys.has(k)) : prev));
        }
        for (const r of rows) {
          const k = rowKeyOf(r);
          if (k) knownRowsByKeyRef.current.set(k, r);
        }
        setTotal(rows.length);
        baseRowsRef.current = rows;
        draft.setBase(rows.slice((page - 1) * pageSize, page * pageSize), all.tablesVersion);
      } else {
        filteredRowsRef.current = [];
        if (checkedFilterRef.current !== checkedFilterKey) {
          checkedFilterRef.current = checkedFilterKey;
          knownRowsByKeyRef.current.clear();
          setCheckedRows([]);
        }
        const r = await queryTable(DISPLAY_PRICE_TABLE, { ...qp, sort: sort.col, desc: sort.desc, offset: (page - 1) * pageSize, limit: pageSize });
        if (seq !== loadSeq.current) return;
        loadedOnceRef.current = true;
        if (r.columns.length) columnsRef.current = r.columns;
        if (pageOutOfData(r.total)) return;
        for (const rowItem of r.rows) {
          const k = rowKeyOf(rowItem);
          if (k) knownRowsByKeyRef.current.set(k, rowItem);
        }
        setTotal(r.total);
        baseRowsRef.current = r.rows;
        draft.setBase(r.rows, r.tablesVersion);
      }
    } catch (e) {
      if (seq === loadSeq.current) setLoadError(apiErrorText(e));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, sort, page, pageSize, onlyIssues, onlyMultiCandidates, kinds]);
  reloadTableRef.current = load;
  useEffect(() => {
    if (effectiveView !== 'table') return undefined;
    void load();
    return () => {
      loadSeq.current += 1;
    };
  }, [effectiveView, load]);
  // 翻页 / 排序 / 换筛选后，上一页选中的行已不在表里——选中态跟着清掉，「复制选中行」才不会对着一行不在眼前的数据说话（2026-12-04 审计 C-22）
  useEffect(() => {
    setSelectedKey(null);
  }, [page, sort, filters]);
  // 异常清单就绪 / 刷新后，客户端过滤模式重算（缺周问题没有具体行，不参与行标记）
  useEffect(() => {
    if (effectiveView !== 'table') return;
    if ((onlyIssues || kinds.length > 0) && issuesEpoch > 0) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveView, issuesEpoch, kinds]);

  /** 任何写操作之后：刷新表、异常清单与补采任务计数；改过价格行的再页内重取数据包 */
  const afterMutation = useCallback(async (): Promise<void> => {
    setAdjReloadToken((n) => n + 1);
    await Promise.all([loadIssues(), loadTaskCount(), loadRawCommitStatus()]);
    if (effectiveViewRef.current === 'table') await load();
    if (packDirtyRef.current) {
      packDirtyRef.current = false;
      const r = await refreshPack();
      if (!r.ok) message.warning(`数据已写入${refreshNote(r)}`);
    }
    emitAdminBadges({ refresh: true });
  }, [load, loadIssues, loadRawCommitStatus, loadTaskCount, message]);

  const qTimerRef = useRef<number>(0);

  useEffect(() => {
    setQInput((prev) => (prev.trim() === (filters.q ?? '') ? prev : (filters.q ?? '')));
  }, [filters.q]);

  const set = (patch: Partial<PriceFilters>): void => {
    if (draft.count > 0) {
      if (!window.confirm(pendingActionText(draft.count, '换筛选'))) return;
      draft.discard();
    }
    invalidateSelectAll();
    setPage(1);
    const next = { ...filtersRef.current, ...patch };
    filtersRef.current = next;
    onFiltersChange(next);
  };

  /** 立即把搜索框草稿同步到 filters.q（用于失焦、回车、全选全部筛选、导出、视图切换） */
  const flushSearch = (opts?: { keepDraft?: boolean }): PriceFilters => {
    window.clearTimeout(qTimerRef.current);
    const trimmed = qInput.trim();
    const curQ = filtersRef.current.q ?? '';
    if (trimmed === curQ) return filtersRef.current;
    const nextFilters: PriceFilters = { ...filtersRef.current, q: trimmed || undefined };
    if (opts?.keepDraft) return nextFilters;
    if (draft.count > 0) {
      if (!window.confirm(pendingActionText(draft.count, '换筛选'))) {
        setQInput(curQ);
        return filtersRef.current;
      }
      draft.discard();
    }
    invalidateSelectAll();
    filtersRef.current = nextFilters;
    setPage(1);
    onFiltersChange(nextFilters);
    return nextFilters;
  };

  useEffect(() => {
    const nextQ = qInput.trim() || undefined;
    if ((nextQ ?? '') === (filters.q ?? '')) return undefined;
    qTimerRef.current = window.setTimeout(() => {
      if (draft.count > 0) {
        if (!window.confirm(pendingActionText(draft.count, '换筛选'))) {
          setQInput(filtersRef.current.q ?? '');
          return;
        }
        draft.discard();
      }
      invalidateSelectAll();
      const next = { ...filtersRef.current, q: nextQ };
      filtersRef.current = next;
      setPage(1);
      onFiltersChange(next);
    }, 250);
    return () => window.clearTimeout(qTimerRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qInput, filters.q]);

  const configVersion = useConfigVersion();
  const countries = useMemo(
    () =>
      [...dimRegion]
        .filter((r) => r.enabled)
        .sort((a, b) => a.sort - b.sort)
        .map((r) => ({ value: r.country_code, label: r.country_name, title: `${r.country_name}（${r.country_code}）` })),
    [configVersion],
  );
  const countryOptions = useMemo(() => buildRegionOptions(dimRegion.filter((r) => r.enabled)), [configVersion]);
  const selectedCountryPath = useMemo(() => {
    if (!filters.国家编码) return undefined;
    const selected = dimRegion.find((r) => r.country_code === filters.国家编码);
    return selected ? [selected.region_code, selected.country_code] : [filters.国家编码];
  }, [filters.国家编码, configVersion]);
  const countryNameMap = useMemo(() => new Map(dimRegion.map((r) => [r.country_code, r.country_name])), [configVersion]);
  const productNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of dimProduct) {
      const key = `${INDUSTRY_LABELS[p.industry] ?? p.industry}\u001f${p.brand}\u001f${p.model_name}`;
      if (!map.has(key)) map.set(key, productDisplayName(p));
    }
    return map;
  }, [configVersion]);
  const brandOpts = useMemo(() => productOptionsFor(filters.国家编码 ?? ''), [filters.国家编码, configVersion]);
  const modelOpts = useMemo(() => brandOpts.find((b) => b.value === filters.品牌)?.children ?? [], [brandOpts, filters.品牌]);
  const platformOpts = useMemo(
    () => [...new Set(dimChannel.filter((c) => !filters.国家编码 || c.country_code === filters.国家编码).map((c) => c.platform))].sort().map((p) => ({ value: p, label: p })),
    [filters.国家编码, configVersion],
  );
  const weeks = useMemo(weekOptions, [configVersion]);

  const [quickConfirmNew, setQuickConfirmNew] = useState<{
    open: boolean;
    models: { key: string; industry: string; brand: string; model: string; isNewBrand: boolean; series: string; rowKeys: string[] }[];
    countries: { code: string; name: string; region: string; currency: string; rowKeys: string[] }[];
    platforms: { key: string; country: string; platform: string; rowKeys: string[] }[];
  } | null>(null);

  const collectQuickConfirmFromErrors = (
    errMap: Map<string, { status: string; reasons: string[] }>,
  ) => {
    const rowByKey = new Map(draft.rows.map((r) => [rowKeyOf(r), r]));
    const modelsMap = new Map<
      string,
      { key: string; industry: string; brand: string; model: string; isNewBrand: boolean; series: string; rowKeys: string[] }
    >();
    const countriesMap = new Map<
      string,
      { code: string; name: string; region: string; currency: string; rowKeys: string[] }
    >();
    const platformsMap = new Map<string, { key: string; country: string; platform: string; rowKeys: string[] }>();

    for (const [k, res] of errMap.entries()) {
      if (res.status !== 'error') continue;
      const r = rowByKey.get(k);
      if (!r) continue;
      const joined = res.reasons.join('；');
      const needsModel = joined.includes('型号未在产品树定义') || joined.includes('不在产品树');
      const isNewBrand = /品牌「[^」]+」不在产品树/.test(joined);
      const needsCountry = /国家编码「[^」]+」不在名录/.test(joined);
      const needsPlatform = /平台「[^」]+」不在现有平台名录/.test(joined);

      if (needsModel) {
        const ind = (r['产业'] ?? '').trim();
        const brand = (r['品牌'] ?? '').trim();
        const model = (r['型号'] ?? '').trim();
        if (brand && model) {
          const mk = `${ind}|${brand}|${model}`;
          const existing = modelsMap.get(mk);
          if (existing) {
            if (!existing.rowKeys.includes(k)) existing.rowKeys.push(k);
            if (isNewBrand) existing.isNewBrand = true;
          } else {
            modelsMap.set(mk, {
              key: mk,
              industry: ind,
              brand,
              model,
              isNewBrand,
              series: inferSeriesSuggestion({ industry: ind, brand, model }),
              rowKeys: [k],
            });
          }
        }
      }
      if (needsCountry) {
        const cc = (r['国家编码'] ?? '').trim().toUpperCase();
        if (cc) {
          const existing = countriesMap.get(cc);
          if (existing) {
            if (!existing.rowKeys.includes(k)) existing.rowKeys.push(k);
          } else {
            countriesMap.set(cc, {
              code: cc,
              name: (r['国家名'] ?? '').trim(),
              region: (r['区域'] ?? '').trim(),
              currency: (r['币种'] ?? '').trim().toUpperCase(),
              rowKeys: [k],
            });
          }
        }
      }
      if (needsPlatform) {
        const cc = (r['国家编码'] ?? '').trim().toUpperCase();
        const pf = (r['平台'] ?? '').trim();
        if (pf) {
          const pk = `${cc}|${pf}`;
          const existing = platformsMap.get(pk);
          if (existing) {
            if (!existing.rowKeys.includes(k)) existing.rowKeys.push(k);
          } else {
            platformsMap.set(pk, { key: pk, country: cc, platform: pf, rowKeys: [k] });
          }
        }
      }
    }

    const models = [...modelsMap.values()];
    const countries = [...countriesMap.values()];
    const platforms = [...platformsMap.values()];
    if (!models.length && !countries.length && !platforms.length) return null;
    return { open: true, models, countries, platforms };
  };

  const onSave = async (): Promise<void> => {
    const reason = `管理台-展示明细（${draft.count} 处）`;
    const r = await draft.save(reason);
    if (r.ok) {
      setQuickConfirmNew(null);
      const msg = `已保存，备份编号 ${r.backupId ?? '—'}`;
      if (r.refreshed?.ok) message.success(msg);
      else message.warning(`${msg}${r.refreshed ? refreshNote(r.refreshed) : ''}${r.refreshed?.reason ? `：${r.refreshed.reason}` : ''}`);
      await afterMutation();
      return;
    }
    if (r.errorResults && r.errorResults.size > 0) {
      const detected = collectQuickConfirmFromErrors(r.errorResults);
      if (detected) setQuickConfirmNew(detected);
    }
  };

  const submitQuickConfirmNew = async (): Promise<void> => {
    if (!quickConfirmNew) return;
    for (const c of quickConfirmNew.countries) {
      if (!c.name.trim() || !c.currency.trim()) {
        message.warning(`请补全新增国家「${c.code}」的国家名与币种`);
        return;
      }
    }
    const rowOverrides: Record<string, TableRow> = {};
    const mergeOverride = (k: string, patch: TableRow) => {
      rowOverrides[k] = { ...(rowOverrides[k] ?? {}), ...patch };
    };
    for (const m of quickConfirmNew.models) {
      const ser = m.series.trim();
      for (const rk of m.rowKeys) {
        mergeOverride(rk, { 新增型号: '是', 系列: ser, 新增配置: '是' });
      }
    }
    for (const c of quickConfirmNew.countries) {
      for (const rk of c.rowKeys) {
        mergeOverride(rk, {
          新增国家: '是',
          国家编码: c.code.trim().toUpperCase(),
          国家名: c.name.trim(),
          ...(c.region.trim() ? { 区域: c.region.trim() } : {}),
          币种: c.currency.trim().toUpperCase(),
        });
      }
    }
    for (const pf of quickConfirmNew.platforms) {
      for (const rk of pf.rowKeys) {
        mergeOverride(rk, { 新增平台: '是' });
      }
    }
    const reason = `管理台-展示明细快速建档并保存（${draft.count} 处）`;
    const r = await draft.save(reason, { rowOverrides });
    if (r.ok) {
      setQuickConfirmNew(null);
      const msg = `已确认新资料建档并保存，备份编号 ${r.backupId ?? '—'}`;
      if (r.refreshed?.ok) message.success(`${msg}${refreshNote(r.refreshed)}`);
      else message.warning(`${msg}${r.refreshed ? refreshNote(r.refreshed) : ''}${r.refreshed?.reason ? `：${r.refreshed.reason}` : ''}`);
      await afterMutation();
    }
  };

  const rawPreview = rawCommitStatus?.preview;
  const protectedManual = rawPreview?.protectedManual ?? 0;
  const canCommitRaw = Boolean(rawCommitStatus?.tablesVersion && rawPreview && rawPreview.dashboardRows > 0);
  const differsFromDisplay = rawPreview && (rawPreview.willInsert > 0 || rawPreview.willUpdate > 0
    || rawPreview.willRemoveOnReplace > 0 || protectedManual > 0);
  const rawStatusLabel = rawPreviewFailed ? '预览加载失败'
    : !rawCommitStatus ? '正在核对展示明细'
    : rawCommitStatus.hasPendingRawCommit ? '有待确认写入的 Raw 变更'
    : differsFromDisplay ? '与展示明细有差异' : '展示明细已同步';

  const runCommitRawToDisplay = async (): Promise<void> => {
    if (commitRawBusy || !canCommitRaw || !rawCommitStatus?.tablesVersion) return;
    setCommitRawBusy(true);
    try {
      const res = await commitRawToDisplay(commitRawMode, rawCommitStatus.tablesVersion);
      const refreshed = await refreshPack();
      setCommitRawOpen(false);
      if (res.backupId) setLastCommitBackupId(res.backupId);
      if (!res.changed) {
        message.info('本次没有需要写入的价格');
      } else {
        const msg = `已确认清洗并写入展示明细（新增 ${res.inserted} / 更新 ${res.updated}${res.removed ? ` / 移除 ${res.removed}` : ''}，共 ${formatInt(res.displayRows)} 行，备份 ${res.backupId ?? '—'}）${refreshNote(refreshed)}`;
        if (refreshed.ok) message.success(msg);
        else message.warning(msg);
      }
      await afterMutation();
    } catch (e) {
      const errLike = e as { status?: number; code?: string } | null;
      if (errLike?.status === 409 || errLike?.code === 'version_conflict') {
        setAdjReloadToken((n) => n + 1);
        void loadRawCommitStatus();
        void loadIssues();
        if (effectiveViewRef.current === 'table' && draft.count === 0) {
          void load();
        }
      }
      message.error(apiErrorText(e));
    } finally {
      setCommitRawBusy(false);
    }
  };

  const undoLastCommitRaw = (): void => {
    if (!lastCommitBackupId) return;
    modal.confirm({
      ...confirmCancelDefaults,
      title: '撤销上次 Raw 清洗写入？',
      content: `将把「展示明细」恢复到写入前（备份 ${lastCommitBackupId}），并立即刷新前端看板。`,
      okText: '撤销写入',
      cancelText: '取消',
      onOk: async () => {
        try {
          await restoreBackup(lastCommitBackupId);
          const refreshed = await refreshPack();
          setLastCommitBackupId(null);
          message.success(`已撤销上次写入并恢复展示明细${refreshNote(refreshed)}`);
          await afterMutation();
        } catch (e) {
          message.error(apiErrorText(e));
        }
      },
    });
  };

  // 「复制选中行」只能复制当前页里的行：按钮文案按「选中行是否还在表里」说，不按选中态本身说（2026-12-04 审计 C-22）
  const selectedInView = selectedKey != null && draft.rows.some((r) => rowKeyOf(r) === selectedKey);

  const addRow = (): void => {
    const src =
      (selectedInView ? draft.rows.find((r) => rowKeyOf(r) === selectedKey) : null) ??
      (checkedRows.length === 1 ? draft.rows.find((r) => rowKeyOf(r) === checkedRows[0]) : null) ??
      null;
    setAddModalState({ sourceRow: src, afterKey: src ? rowKeyOf(src) : undefined });
  };

  const statusOf = (r: TableRow) => {
    const k = rowKeyOf(r);
    const res = draft.results.get(k);
    if (res?.status === 'error') return <Tooltip title={res.reasons.join('；')}><StatusTag tone="error">错误</StatusTag></Tooltip>;
    if (k.startsWith('__new_')) return <StatusTag tone="new">新增</StatusTag>;
    if (draft.dirtyKeys.has(k)) return <StatusTag tone="dirty">待保存</StatusTag>;
    return null;
  };

  // ---- 处理菜单的三个动作 + 忽略 ----

  /** 删除单条展示明细行（30 列看板价格表） */
  const deleteSingleDisplayRow = (r: TableRow): void => {
    modal.confirm({
      ...confirmCancelDefaults,
      title: '删除这条展示明细？',
      content: (
        <span style={{ fontSize: 12 }}>
          将从前端展示明细中删除 {brandLabelOf(r['品牌'])} {r['型号']} · {r['平台']} · 周 <span className="tnum">{r['周']}</span>，并立即刷新看板。{restoreNote}
        </span>
      ),
      okText: '删除',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          const out = await writeRows(DISPLAY_PRICE_TABLE, [], [r['行ID']].filter(Boolean), `删除展示明细-${r['行ID']}`);
          const refreshed = await refreshPack();
          const msg = `已删除，备份编号 ${out.backupId ?? '—'}${refreshNote(refreshed)}`;
          if (refreshed.ok) message.success(msg);
          else message.warning(msg);
          await afterMutation();
        } catch (e) {
          message.error(apiErrorText(e));
        }
      },
    });
  };

  /** 删除单条 Raw 候选行（Raw 清洗确认用） */
  const deleteSingleCandidate = (r: TableRow): void => {
    const isTrusted = (r['采信'] || '').trim() === '是';
    modal.confirm({
      ...confirmCancelDefaults,
      title: isTrusted ? '删除已采信的候选？' : '删除此候选？',
      content: (
        <span style={{ fontSize: 12 }}>
          将删除 {brandLabelOf(r['品牌'])} {r['型号']} · {r['平台']} · 周 <span className="tnum">{r['周']}</span>
          {[r['颜色'], r['店铺']].filter(Boolean).length ? `（${[r['颜色'], r['店铺']].filter(Boolean).join(' · ')}）` : ''} 这一条候选行。
          {isTrusted ? ' 删除后前台取价将回退为同组剩余候选的规则最低价。' : ''}
          {restoreNote}
        </span>
      ),
      okText: '删除',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          const out = await writeRows('价格主表', [], [r['行ID']].filter(Boolean), `删除候选-${r['行ID']}`);
          message.success(`已删除此候选，备份编号 ${out.backupId ?? '—'}`);
          packDirtyRef.current = true;
          await afterMutation();
        } catch (e) {
          message.error(apiErrorText(e));
        }
      },
    });
  };

  /** b) 删除该周数据：删除该 周 × 产品（同国家同平台同配置）的全部候选行，二次确认 */
  const deleteWeek = async (r: TableRow): Promise<void> => {
    let group: TableRow[];
    try {
      // 取回后按全部列（含空列）精确比一遍（审计 C-01）：查询把空值筛选当「不筛」，配置留空的行
      // 会把同型号其它配置的行带进「同组」，不比就会多删
      group = exactRowsOf((await queryTable('价格主表', { filters: groupFiltersOf(r), limit: 5000 })).rows, groupFiltersOf(r));
    } catch (e) {
      message.error(apiErrorText(e));
      return;
    }
    if (!group.length) {
      message.warning('没有找到这一组的行（可能已被删除）');
      void load();
      return;
    }
    modal.confirm({
      ...confirmCancelDefaults,
      title: '删除该周数据？',
      content: (
        <span style={{ fontSize: 12 }}>
          将删除 {brandLabelOf(r['品牌'])} {r['型号']} · {r['平台']} · 周 <span className="tnum">{r['周']}</span> 的全部 <b className="tnum">{group.length}</b> 行（含所有候选）。
          {restoreNote}
        </span>
      ),
      okText: '删除',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          const out = await writeRows('价格主表', [], group.map((g) => g['行ID']).filter(Boolean), `删除该周-${r['行ID']}`);
          message.success(`已删除 ${out.deleted ?? group.length} 行，备份编号 ${out.backupId ?? '—'}`);
          packDirtyRef.current = true;
          await afterMutation();
        } catch (e) {
          message.error(apiErrorText(e));
        }
      },
    });
  };

  /** 忽略此异常（写处理记录，问题从清单消失；可写备注） */
  const ignoreIssue = async (): Promise<void> => {
    if (!ignoring || !ignoreNote.trim() || ignoreBusyRef.current) return;
    ignoreBusyRef.current = true;
    setIgnoreBusy(true);
    try {
      await resolveIssue(ignoring.id, { action: 'ignore', rowId: ignoring.rowIds[0], note: ignoreNote.trim() });
      message.success('已忽略'); // 忽略只写处理记录、不动表、没有备份——此前提示里带着「备份编号 —」
      setIgnoring(null);
      await afterMutation();
    } catch (e) {
      const errLike = e as { status?: number; code?: string } | null;
      if (errLike?.status === 409 || errLike?.code === 'version_conflict') {
        setAdjReloadToken((n) => n + 1);
        void loadRawCommitStatus();
        void loadIssues();
        if (effectiveViewRef.current === 'table' && draft.count === 0) {
          void load();
        }
      }
      message.error(apiErrorText(e));
    } finally {
      ignoreBusyRef.current = false;
      setIgnoreBusy(false);
    }
  };

  const onRowMenu = (key: string, r: TableRow): void => {
    if (rowKeyOf(r).startsWith('__new_')) {
      // 新增行还没入库、没有行ID：改版本 / 删该周 / 补采都定位不到（2026-12-04 审计 C-01）
      message.warning('新增行保存后才能处理');
      return;
    }
    // 这四个动作做完都要重读表，待保存的改动会丢——先确认（2026-12-04 审计 C-02）
    if (!draftGuard()) return;
    // 按已保存的值定位：页面上改了还没保存的列（比如平台）不能拿来决定改删哪一组
    const saved = savedOf(r);
    if (key === 'version') setVersionBase(saved);
    else if (key === 'deleteDisplayRow') deleteSingleDisplayRow(saved);
    else if (key === 'deleteone') deleteSingleCandidate(saved);
    else if (key === 'deleteweek') void deleteWeek(saved);
    else if (key === 'recrawl') setRecrawlRow(saved);
    else if (key === 'ignore') {
      const list = issueMap.get(rowKeyOf(r)) ?? [];
      if (list.length) {
        setIgnoreNote(list[0].detail);
        setIgnoring(list[0]);
      }
    }
  };

  // ---- 批量处理（第六轮⑤③）：逐条调现有接口，显示进度与结果汇总，失败项列出 ----

  /** 行的已保存版本（页面上没保存的改动不参与定位） */
  const savedOf = (r: TableRow): TableRow =>
    baseRowsRef.current.find((x) => rowKeyOf(x) === rowKeyOf(r)) ??
    knownRowsByKeyRef.current.get(rowKeyOf(r)) ??
    r;

  /** 批量目标：严格按显式勾选行（跨页 / 全选当前页 / 全选全部筛选），不再隐式全选异常行 */
  const batchTargets = useMemo(() => {
    if (!canEdit || !serverOn || checkedRows.length === 0) return [];
    const byKey = new Map<string, TableRow>();
    for (const [k, r] of knownRowsByKeyRef.current.entries()) byKey.set(k, r);
    for (const r of filteredRowsRef.current) byKey.set(rowKeyOf(r), r);
    for (const r of draft.rows) byKey.set(rowKeyOf(r), r);

    const out: TableRow[] = [];
    for (const k of checkedRows) {
      const r = byKey.get(k);
      if (r) out.push(r);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canEdit, serverOn, checkedRows, issues, draft.rows, total]);

  const savedBatchTargets = useMemo(
    () => batchTargets.filter((r) => Boolean((savedOf(r)['行ID'] ?? '').trim()) && !rowKeyOf(r).startsWith('__new_')),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [batchTargets],
  );

  const selectCurrentPage = (): void => {
    const pageKeys = draft.rows.map(rowKeyOf).filter((k) => k && !k.startsWith('__new_'));
    setCheckedRows(pageKeys);
  };

  const selectAllFiltered = async (): Promise<void> => {
    if (selectAllBusyRef.current) return;
    const activeFilters = flushSearch();
    const nextFilterKey = `${JSON.stringify(activeFilters)}|${onlyIssues}|${onlyMultiCandidates}|${kinds.join(',')}|${issuesEpoch}`;
    if (onlyIssues || kinds.length > 0 || onlyMultiCandidates) {
      selectAllSeqRef.current += 1;
      const qNeedle = (activeFilters.q ?? '').trim().toLowerCase();
      const rows = qNeedle
        ? filteredRowsRef.current.filter((r) => Object.values(r).some((v) => (v ?? '').toLowerCase().includes(qNeedle)))
        : filteredRowsRef.current;
      checkedFilterRef.current = nextFilterKey;
      setCheckedRows(rows.map(rowKeyOf).filter((k) => k && !k.startsWith('__new_')));
      return;
    }
    selectAllBusyRef.current = true;
    const seq = ++selectAllSeqRef.current;
    setSelectAllBusy(true);
    try {
      const qp = priceQueryOf(activeFilters);
      const all = await fetchAllRows(DISPLAY_PRICE_TABLE, { ...qp, sort: sort.col, desc: sort.desc });
      if (!mountedRef.current || seq !== selectAllSeqRef.current) return;
      for (const r of all.rows) {
        const k = rowKeyOf(r);
        if (k) knownRowsByKeyRef.current.set(k, r);
      }
      filteredRowsRef.current = all.rows;
      checkedFilterRef.current = nextFilterKey;
      setCheckedRows(all.rows.map(rowKeyOf).filter((k) => k && !k.startsWith('__new_')));
    } catch (e) {
      if (!mountedRef.current || seq !== selectAllSeqRef.current) return;
      message.error(apiErrorText(e));
    } finally {
      if (seq === selectAllSeqRef.current) {
        selectAllBusyRef.current = false;
        if (mountedRef.current) setSelectAllBusy(false);
      }
    }
  };

  const openTableBatchEdit = (): void => {
    if (!draftGuard()) return;
    if (!savedBatchTargets.length) {
      message.info('请先勾选至少 1 行已保存的价格记录');
      return;
    }
    setBatchEditMode('fixed');
    setBatchEditPrice(null);
    setBatchEditRrp(null);
    setBatchEditPricePct(null);
    setBatchEditRrpPct(null);
    setBatchEditPlatform('');
    setBatchEditOpen(true);
  };

  const batchEditUpserts = useMemo(() => {
    if (!batchEditOpen) return { upserts: [] as TableRow[], error: null as string | null };
    const pf = batchEditPlatform.trim();
    const hasPriceEdit = batchEditMode === 'fixed' ? batchEditPrice != null : batchEditPricePct != null;
    const hasRrpEdit = batchEditMode === 'fixed' ? batchEditRrp != null : batchEditRrpPct != null;
    if (!hasPriceEdit && !hasRrpEdit && !pf) {
      return { upserts: [], error: '请至少填写一项要修改的字段' };
    }
    if (batchEditMode === 'fixed') {
      if ((batchEditPrice != null && batchEditPrice <= 0) || (batchEditRrp != null && batchEditRrp <= 0)) {
        return { upserts: [], error: '价格须大于 0' };
      }
    }
    const upserts: TableRow[] = [];
    for (const r0 of savedBatchTargets) {
      const r = savedOf(r0);
      const rid = (r['行ID'] ?? '').trim();
      if (!rid) continue;
      const patch: TableRow = { 行ID: rid };
      let changed = false;
      if (batchEditMode === 'fixed') {
        if (batchEditPrice != null) {
          patch['平台成交价'] = String(batchEditPrice);
          changed = true;
        }
        if (batchEditRrp != null) {
          patch['平台划线价'] = String(batchEditRrp);
          changed = true;
        }
      } else {
        if (batchEditPricePct != null) {
          const oldP = Number(r['平台成交价']);
          if (Number.isFinite(oldP) && oldP > 0) {
            const nextP = applyPctPriceDelta(oldP, batchEditPricePct);
            if (!nextP) return { upserts: [], error: '调整后成交价须大于 0' };
            patch['平台成交价'] = nextP;
            changed = true;
          }
        }
        if (batchEditRrpPct != null) {
          const oldR = Number(r['平台划线价']);
          if (Number.isFinite(oldR) && oldR > 0) {
            const nextR = applyPctPriceDelta(oldR, batchEditRrpPct);
            if (!nextR) return { upserts: [], error: '调整后划线价须大于 0' };
            patch['平台划线价'] = nextR;
            changed = true;
          }
        }
      }
      if (pf && pf !== (r['平台'] ?? '')) {
        patch['平台'] = pf;
        changed = true;
      }
      if (changed) upserts.push(patch);
    }
    return { upserts, error: null };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchEditOpen, batchEditMode, batchEditPrice, batchEditRrp, batchEditPricePct, batchEditRrpPct, batchEditPlatform, savedBatchTargets]);

  const batchEditUpsertById = useMemo(
    () => new Map(batchEditUpserts.upserts.map((u) => [u['行ID'] ?? '', u])),
    [batchEditUpserts.upserts],
  );

  const BATCH_WRITE_CHUNK = 1500;
  const writePriceRowsChunked = async (
    upserts: TableRow[],
    deleteIds: string[],
    opLabel: string,
    opts?: { patch?: boolean; onChunkDeleted?: (ids: string[]) => void },
  ): Promise<void> => {
    const { onChunkDeleted, ...writeOpts } = opts ?? {};
    if (upserts.length + deleteIds.length <= BATCH_WRITE_CHUNK) {
      await writeRows(DISPLAY_PRICE_TABLE, upserts, deleteIds, opLabel, writeOpts);
      if (deleteIds.length > 0) onChunkDeleted?.(deleteIds);
      return;
    }
    let wroteAnyChunk = false;
    try {
      for (let i = 0; i < upserts.length; i += BATCH_WRITE_CHUNK) {
        const part = upserts.slice(i, i + BATCH_WRITE_CHUNK);
        await writeRows(DISPLAY_PRICE_TABLE, part, [], `${opLabel}[${Math.floor(i / BATCH_WRITE_CHUNK) + 1}]`, writeOpts);
        wroteAnyChunk = true;
      }
      for (let i = 0; i < deleteIds.length; i += BATCH_WRITE_CHUNK) {
        const part = deleteIds.slice(i, i + BATCH_WRITE_CHUNK);
        await writeRows(DISPLAY_PRICE_TABLE, [], part, `${opLabel}[del-${Math.floor(i / BATCH_WRITE_CHUNK) + 1}]`, writeOpts);
        wroteAnyChunk = true;
        onChunkDeleted?.(part);
      }
    } catch (err) {
      if (wroteAnyChunk) {
        packDirtyRef.current = false;
        await refreshPack().catch(() => undefined);
        await afterMutation().catch(() => undefined);
      }
      throw err;
    }
  };

  const runTableBatchEdit = async (): Promise<void> => {
    if (batchEditUpserts.error || !batchEditUpserts.upserts.length || batchEditBusy) return;
    setBatchEditBusy(true);
    try {
      const upserts = batchEditUpserts.upserts;
      await writePriceRowsChunked(upserts, [], `表格批量改价编辑-${upserts.length}行`, { patch: true });
      const refreshed = await refreshPack();
      setBatchEditOpen(false);
      setCheckedRows([]);
      setBatchDone({ label: '批量改价 / 编辑', ok: upserts.length, fail: 0 });
      setBatchFails([]);
      const msg = `已批量更新 ${upserts.length} 行${refreshNote(refreshed)}`;
      if (refreshed.ok) message.success(msg);
      else message.warning(msg);
      await afterMutation();
    } catch (e) {
      const errLike = e as { status?: number; code?: string } | null;
      if (errLike?.status === 409 || errLike?.code === 'version_conflict') {
        setAdjReloadToken((n) => n + 1);
        void loadRawCommitStatus();
        void loadIssues();
        if (effectiveViewRef.current === 'table' && draft.count === 0) {
          void load();
        }
      }
      message.error(apiErrorText(e));
    } finally {
      setBatchEditBusy(false);
    }
  };

  /** 一次请求完成整批：进度条显示「处理中…」，完成后留结果汇总 */
  const runOne = async (label: string, count: number, run: () => Promise<void>): Promise<void> => {
    setBatchFails([]);
    setBatchDone(null);
    setBatchBusy({ label, done: 0, total: count });
    const fails: { label: string; reason: string }[] = [];
    try {
      await run();
    } catch (e) {
      fails.push({ label: `${count} 项`, reason: apiErrorText(e) });
    }
    setBatchBusy(null);
    setBatchFails(fails);
    setBatchDone({ label, ok: fails.length ? 0 : count, fail: fails.length ? count : 0 });
    if (fails.length) message.warning(`${label}未完成，失败原因见下方清单`);
    else message.success(`${label}完成 ${count} 项`);
    await afterMutation();
  };

  /** 批量重新采集并补录：每行生成一条补采任务（同一原因） */
  const runBatchRecrawl = async (): Promise<void> => {
    const reason = batchRecrawlReason.trim();
    if (!reason) {
      message.error('请写补采原因');
      return;
    }
    setBatchRecrawlOpen(false);
    // 同一 周 × 产品 × 平台 只生成一条：批内去重 + 已有「待补采」任务的跳过（2026-12-04 审计 C-06：
    // 此前同组多个版本行各生成一条，重复点一次还会再堆一批）
    let existing: Set<string> | null = null;
    try {
      existing = new Set((await fetchAllRows('补采任务', { filters: { 状态: '待补采' } })).rows.map(taskLocateKey));
    } catch {
      // 已有任务读不到就不按已有任务去重（批内仍去重），交给写入校验
    }
    const seen = new Set<string>();
    const tasks: TableRow[] = [];
    const already = new Set<string>();
    for (const r0 of batchTargets) {
      const r = savedOf(r0);
      const task: TableRow = { 备注: '' };
      for (const c of RECRAWL_COPY_COLS) task[c] = r[c] ?? '';
      task['创建时间'] = localStamp();
      task['状态'] = '待补采';
      task['原因'] = reason;
      task['关联行ID'] = r['行ID'] ?? '';
      const k = taskLocateKey(task);
      if (seen.has(k)) continue;
      seen.add(k);
      if (existing?.has(k)) {
        already.add(k);
        continue;
      }
      tasks.push(task);
    }
    if (!tasks.length) {
      message.info(already.size ? '这些行都已有待补采任务' : '没有需要生成任务的行');
      return;
    }
    // 一次写入全部任务（同一原因）——此前逐行写入，每行都要走一遍写入口
    await runOne('批量重新采集并补录', tasks.length, async () => { await writeRows('补采任务', tasks, [], `批量补采-${tasks.length}行`); });
    if (already.size) message.info(`另有 ${already.size} 处已有待补采任务，未重复生成`);
  };

  const openBatchDeleteRows = (): void => {
    if (!batchTargets.length) return;
    const hasSaved = batchTargets.some((r) => Boolean((savedOf(r)['行ID'] ?? '').trim()) && !rowKeyOf(r).startsWith('__new_'));
    if (hasSaved && !draftGuard()) return;
    setBatchDeleteRowsConfirm('');
    setBatchDeleteRowsOpen(true);
  };

  /** 批量删除所选行：仅删除勾选的具体行（同候选组未勾选的其他版本保留）；待保存的新增行从草稿直接移除。 */
  const runBatchDeleteSelectedRows = async (): Promise<void> => {
    if (batchDeleteRowsConfirm.trim() !== '删除') {
      message.error('请输入「删除」确认');
      return;
    }
    setBatchDeleteRowsOpen(false);
    const unsavedKeys: string[] = [];
    const savedIds: string[] = [];
    const keysBySavedId = new Map<string, string[]>();
    const seenIds = new Set<string>();
    for (const r0 of batchTargets) {
      const k = rowKeyOf(r0);
      if (k.startsWith('__new_')) {
        unsavedKeys.push(k);
        continue;
      }
      const id = (savedOf(r0)['行ID'] ?? '').trim();
      if (id) {
        let ks = keysBySavedId.get(id);
        if (!ks) keysBySavedId.set(id, (ks = []));
        ks.push(k);
        if (!seenIds.has(id)) {
          seenIds.add(id);
          savedIds.push(id);
        }
      }
    }
    if (unsavedKeys.length > 0) {
      const unsavedSet = new Set(unsavedKeys);
      draft.removeMany(unsavedKeys);
      setCheckedRows((prev) => prev.filter((k) => !unsavedSet.has(k)));
    }
    if (!savedIds.length) {
      if (unsavedKeys.length > 0) message.success(`已移除 ${unsavedKeys.length} 条新增草稿行`);
      return;
    }
    packDirtyRef.current = true;
    await runOne('批量删除所选行', savedIds.length, async () => {
      await writePriceRowsChunked([], savedIds, `批量删除所选行-${savedIds.length}行`, {
        onChunkDeleted: (chunkIds) => {
          const pruneKeys = new Set<string>(chunkIds);
          for (const id of chunkIds) {
            for (const rk of keysBySavedId.get(id) ?? []) pruneKeys.add(rk);
          }
          for (const pk of pruneKeys) knownRowsByKeyRef.current.delete(pk);
          filteredRowsRef.current = filteredRowsRef.current.filter((r) => !pruneKeys.has(rowKeyOf(r)));
          setCheckedRows((prev) => prev.filter((k) => !pruneKeys.has(k)));
        },
      });
    });
  };

  /** 打开「清空全表」确认弹窗（查整表无筛选总行数，避免误以为只清当前筛选结果） */
  const openClearAllTable = async (target: '看板价格表' | '价格主表'): Promise<void> => {
    if (target === DISPLAY_PRICE_TABLE && !draftGuard()) return;
    if (target === '价格主表' && !stagedAdjGuard()) return;
    const seq = ++clearAllSeqRef.current;
    setClearAllTarget(target);
    setClearAllConfirm('');
    setClearAllPreview(null);
    try {
      // 整表行数和版本必须来自同一次读取。其他页签的查询可能刷新全局版本。
      const status = await fetchRawCommitStatus();
      if (seq !== clearAllSeqRef.current) return;
      const count = target === DISPLAY_PRICE_TABLE ? status.displayRows : status.rawRows;
      setClearAllPreview(status.tablesVersion && Number.isSafeInteger(count) && count >= 0
        ? { total: count, version: status.tablesVersion } : 'error');
    } catch {
      if (seq === clearAllSeqRef.current) setClearAllPreview('error');
    }
  };

  const clearSummary = clearAllPreview && clearAllPreview !== 'error' ? clearAllPreview : null;
  const runClearAllTable = async (): Promise<void> => {
    if (clearAllBusy || !clearAllTarget || !clearSummary?.total || clearAllConfirm.trim() !== '清空全表') return;
    const target = clearAllTarget;
    clearAllSeqRef.current += 1;
    invalidateSelectAll();
    setClearAllBusy(true);
    try {
      const res = await clearTable(target, `清空全表-${target}`, clearSummary.version);
      setClearAllTarget(null);
      setClearAllConfirm('');
      if (target === DISPLAY_PRICE_TABLE) {
        draft.discard();
        knownRowsByKeyRef.current.clear();
        filteredRowsRef.current = [];
        baseRowsRef.current = [];
        setCheckedRows([]);
        setSelectedKey(null);
        setPage(1);
      }
      const note = await refreshPack(target === '价格主表' ? 'draft' : undefined);
      await Promise.all([
        ...(effectiveViewRef.current === 'table' ? [load()] : []),
        loadIssues(),
        loadRawCommitStatus(),
      ]);
      if (target === '价格主表') setAdjReloadToken((t) => t + 1);
      emitAdminBadges({ refresh: true });
      const label = target === DISPLAY_PRICE_TABLE ? '展示明细（看板价格表）' : 'Raw 候选表（价格主表）';
      if (res.cleared === 0) {
        message.info(`${label}当前已为空`);
      } else {
        const packWarn = res.packError ? `（${res.packError}）` : '';
        message.success(`已清空${label}全部 ${formatInt(res.cleared)} 行（已自动备份）${packWarn}${refreshNote(note)}`);
      }
    } catch (e) {
      if ((e as { status?: number } | null)?.status === 409) {
        setClearAllConfirm('');
        setClearAllTarget(null);
        void loadRawCommitStatus();
      }
      message.error(apiErrorText(e));
    } finally {
      setClearAllBusy(false);
    }
  };

  const batchMenu = (key: string): void => {
    if (key === 'deleteRows') {
      openBatchDeleteRows();
      return;
    }
    if (!draftGuard()) return;
    if (key === 'edit') {
      openTableBatchEdit();
    } else if (key === 'recrawl') {
      setBatchRecrawlReason('');
      setBatchRecrawlOpen(true);
    }
  };

  // ---- 深链目标行高亮 + 滚动 + 可选直开候选面板 ----
  useEffect(() => {
    if (effectiveView !== 'table' || loading) return undefined;
    let alive = true;
    if (targetRow) {
      // 按 data-row-key 逐行比对（2026-12-04 审计 C-10）：行ID 里带引号 / 反斜杠时拼进选择器会直接抛错
      const el = Array.from(document.querySelectorAll<HTMLTableRowElement>('tr[data-row-key]')).find((n) => n.dataset.rowKey === targetRow);
      el?.scrollIntoView?.({ block: 'center' });
    }
    if (pendingOpenCandidatesRef.current && loadedOnceRef.current) {
      pendingOpenCandidatesRef.current = false;
      const directHit = (targetRow ? draft.rows.find((r) => rowKeyOf(r) === targetRow) : null) ?? draft.rows[0] ?? null;
      if (directHit) {
        setVersionBase(directHit);
      } else if (targetRow) {
        void (async () => {
          try {
            const rawHit = (await queryTable('价格主表', { filters: { 行ID: targetRow }, limit: 1 })).rows[0];
            if (!alive) return;
            if (rawHit) {
              setVersionBase(rawHit);
              return;
            }
            const dispHit = (await queryTable(DISPLAY_PRICE_TABLE, { filters: { 行ID: targetRow }, limit: 1 })).rows[0];
            if (alive && dispHit) setVersionBase(dispHit);
          } catch {
            /* 静默降级 */
          }
        })();
      }
    }
    return () => {
      alive = false;
    };
  }, [effectiveView, loading, targetRow, draft.rows, deepLinkEpoch]);

  const locateFromTaskRow = (taskRow: TableRow): void => {
    if (!draftGuard()) return;
    if (!stagedAdjGuard()) return;
    draft.discard();
    setTasksOpen(false);
    setOnlyIssues(false);
    setOnlyMultiCandidates(false);
    setKinds([]);
    const wk = (taskRow['周'] ?? '').trim() || undefined;
    const nextFilters: PriceFilters = {
      国家编码: (taskRow['国家编码'] ?? '').trim() || undefined,
      产业: toIndustryZh(taskRow['产业']) ?? ((taskRow['产业'] ?? '').trim() || inheritedIndustry),
      品牌: (taskRow['品牌'] ?? '').trim() || undefined,
      型号: (taskRow['型号'] ?? '').trim() || undefined,
      配置1: (taskRow['配置1'] ?? '').trim() || undefined,
      平台: (taskRow['平台'] ?? '').trim() || undefined,
      weekFrom: wk,
      weekTo: wk,
      q: undefined,
    };
    filtersRef.current = nextFilters;
    setQInput('');
    setPage(1);
    setTargetRow((taskRow['关联行ID'] ?? '').trim() || null);
    onFiltersChange(nextFilters);
    if (viewMode !== 'table') setViewMode('table');
  };

  const col = (name: string, width: number, opts: { num?: boolean; text?: boolean; price?: boolean; usd?: boolean; fx?: boolean; nowrap?: boolean } = {}) => ({
    title: requiredTitleNode(name, REQUIRED_TABLE_COLS.has(name)),
    dataIndex: name,
    key: name,
    width,
    sorter: true,
    sortOrder: sort.col === name ? (sort.desc ? ('descend' as const) : ('ascend' as const)) : null,
    align: opts.num ? ('right' as const) : undefined,
    ellipsis: opts.nowrap ? false : true,
    onHeaderCell: opts.nowrap ? () => ({ style: { whiteSpace: 'nowrap' as const } }) : undefined,
    render: (v: string, r: TableRow) => {
      const formatted =
        name === '型号'
          ? productNameMap.get(`${r['产业'] ?? ''}\u001f${r['品牌'] ?? ''}\u001f${v ?? ''}`)
          : name === '品牌' && v
            ? brandLabelOf(v)
            : opts.price
            ? formatTablePrice(v, { usd: opts.usd })
            : opts.fx
              ? formatTableFx(v)
              : undefined;
      if (canEdit && EDITABLE.includes(name)) {
        return (
          <EditableCell
            value={v ?? ''}
            col={name}
            row={r}
            display={formatted}
            onCommit={(nv) => {
              const patch: TableRow = { [name]: nv };
              if (name === '周') {
                const wed = isoWeekWednesday(nv);
                if (wed) {
                  const curDate = (r['采集日期'] ?? '').trim();
                  const curIso = curDate ? isoWeekOfDate(curDate) : null;
                  if (!curDate || curIso !== nv.trim()) patch['采集日期'] = wed;
                }
              } else if (name === '采集日期') {
                const wk = isoWeekOfDate(nv);
                if (wk) patch['周'] = wk;
              }
              draft.edit(rowKeyOf(r), patch);
            }}
          />
        );
      }
      if (name === '链接') {
        return <ExtLink href={v ?? ''} ariaLabel={v ? `打开商品链接：${v}` : undefined}>{v || '—'}</ExtLink>;
      }
      if (name === '品牌' && v) {
        return <span title={v}>{brandLabelOf(v)}</span>;
      }
      if (opts.num) {
        return (
          <span className="tnum" style={numStyle} title={v}>
            {formatted ?? v}
          </span>
        );
      }
      if (opts.text) {
        return (
          <span className="tnum" style={opts.nowrap ? { whiteSpace: 'nowrap' } : undefined} title={v}>
            {v}
          </span>
        );
      }
      return <span title={v}>{formatted ?? v}</span>;
    },
  });

  /** 导出（2026-12-04 审计 C-04 / C-17）：服务端导出不认识「只看异常 / 异常类型」——异常模式下「当前筛选」
   *  导出的是不带异常条件的全量，改由前端按当前异常筛选结果生成文件；其余仍走服务端，但改为 fetch 下载 */
  const doExport = async (key: string): Promise<void> => {
    if (
      draft.count > 0 &&
      !window.confirm(savedOnlyExportText(draft.count))
    ) {
      return;
    }
    const format: 'xlsx' | 'csv' = key.endsWith('x') ? 'xlsx' : 'csv';
    const filtered = key.startsWith('f');
    const stamp = localStamp().slice(0, 10);
    const exportFilters =
      effectiveView === 'judge'
        ? (flushAdjSearchRef.current ? flushAdjSearchRef.current() : adjFilters)
        : flushSearch({ keepDraft: draft.count > 0 });
    if (filtered && effectiveView === 'table' && (onlyIssues || kinds.length > 0 || onlyMultiCandidates)) {
      const cols = columnsRef.current;
      const qNeedle = (exportFilters.q ?? '').trim().toLowerCase();
      const rows = qNeedle
        ? filteredRowsRef.current.filter((r) => Object.values(r).some((v) => (v ?? '').toLowerCase().includes(qNeedle)))
        : filteredRowsRef.current;
      const name = `价格明细-异常筛选-${stamp}`;
      if (format === 'xlsx' && rows.length <= 15000) {
        downloadXlsx([{ name: '价格明细', rows: [cols, ...rows.map((r) => cols.map((c) => r[c] ?? ''))] }], `${name}.xlsx`);
      } else {
        if (format === 'xlsx') {
          message.info(`当前异常筛选超过 15,000 行（共 ${rows.length.toLocaleString('en-US')} 行），已自动改用 UTF-8 CSV 导出避免浏览器内存溢出`);
        }
        saveBlob(rowsToCsv(cols, rows, { excelSafe: true }), `${name}.csv`);
      }
      return;
    }
    const exportTable = effectiveView === 'judge' ? '价格主表' : DISPLAY_PRICE_TABLE;
    const exportPrefix = effectiveView === 'judge' ? 'Raw价格主表' : '展示明细-30列';
    await exportVia(message, exportUrl(exportTable, format, filtered ? priceQueryOf(exportFilters) : undefined), `${exportPrefix}-${filtered ? '当前筛选' : '全表'}-${stamp}.${format}`);
  };

  const switchViewMode = (nextView: 'judge' | 'table'): void => {
    if (nextView === viewMode) return;
    invalidateSelectAll();
    if (nextView === 'judge') {
      if (!draftGuard()) return;
      draft.discard();
      const curTableFilters = flushSearch();
      setAdjFilters((prev) => ({
        ...prev,
        国家编码: curTableFilters.国家编码,
        产业: curTableFilters.产业 || inheritedIndustry,
        品牌: curTableFilters.品牌,
        型号: curTableFilters.型号,
        平台: curTableFilters.平台,
        q: curTableFilters.q,
      }));
    } else {
      if (!stagedAdjGuard()) return;
      const curAdj = flushAdjSearchRef.current ? flushAdjSearchRef.current() : adjFilters;
      const nextTable: PriceFilters = {
        ...filtersRef.current,
        国家编码: curAdj.国家编码,
        产业: curAdj.产业 || filtersRef.current.产业 || inheritedIndustry,
        品牌: curAdj.品牌,
        型号: curAdj.型号,
        平台: curAdj.平台,
        q: curAdj.q,
      };
      filtersRef.current = nextTable;
      setQInput(curAdj.q ?? '');
      setPage(1);
      onFiltersChange(nextTable);
    }
    setViewMode(nextView);
  };

  const errorsShown = [...draft.results.values()].filter((r) => r.status === 'error');
  const isUnfilteredTable =
    !filters.国家编码 &&
    !filters.产业 &&
    !filters.品牌 &&
    !filters.型号 &&
    !filters.平台 &&
    !filters.weekFrom &&
    !filters.weekTo &&
    !filters.q &&
    !onlyIssues &&
    !onlyMultiCandidates &&
    kinds.length === 0;
  const displayTableEmpty =
    rawCommitStatus != null
      ? rawCommitStatus.displayRows === 0
      : isUnfilteredTable && total === 0;

  const isUnfilteredAdj =
    !adjFilters.国家编码 &&
    !adjFilters.产业 &&
    !adjFilters.品牌 &&
    !adjFilters.型号 &&
    !adjFilters.平台 &&
    !adjFilters.q;

  const handleStatsReady = useCallback(
    (stats: AdjudicationStats, qc?: Record<AdjudicationQueueKind, number>): void => {
      setAdjStats(stats);
      if (qc && isUnfilteredAdj) {
        const coreCount = (qc.gap ?? 0) + (qc.mom ?? 0) + (qc.outlier ?? 0);
        emitAdminBadges({ priceSpread: coreCount });
      }
    },
    [isUnfilteredAdj],
  );

  const headerMeta =
    effectiveView === 'judge'
      ? adjStats
        ? `Raw 候选 ${formatInt(adjStats.totalRows)} 行 · ${formatInt(adjStats.totalGroups)} 个取价组`
        : rawCommitStatus
          ? `Raw 候选 ${formatInt(rawCommitStatus.rawRows)} 行`
          : undefined
      : total > 0
        ? `前端展示标准明细（30 列）· ${formatInt(total)} 行`
        : '前端展示标准明细（30 列）';

  return (
    <AdminProvider>
      <div className="lpl-admin-page">
        <AdminPageHeader
          title="价格明细"
          meta={headerMeta}
          extra={
            <Space size={space.xs} wrap>
              {serverOn && (
                <Segmented
                  size="small"
                  aria-label="视图切换"
                  data-testid="price-view-switch"
                  value={effectiveView}
                  onChange={(v) => switchViewMode(v as 'judge' | 'table')}
                  options={[
                    { label: '展示明细', value: 'table' },
                    {
                      label: rawCommitStatus?.hasPendingRawCommit ? 'Raw 清洗确认 · 待写入' : 'Raw 清洗确认',
                      value: 'judge',
                    },
                  ]}
                />
              )}
              {serverOn && (
                <Button size="small" onClick={() => setTasksOpen(true)} data-testid="open-tasks">
                  补采任务{taskCountError ? ' · 读取失败' : taskCount != null && taskCount > 0 ? ` · ${taskCount}` : ''}
                </Button>
              )}
              {canEdit && serverOn && (
                <Button
                  size="small"
                  onClick={(event) => {
                    importTriggerRef.current = event.currentTarget;
                    if (draftGuard() && stagedAdjGuard()) setImportOpen(true);
                  }}
                  data-testid="open-import"
                >
                  导入
                </Button>
              )}
              {serverOn && (
                <Dropdown
                  menu={{
                    items: [
                      { key: 'fx', label: <span data-testid="export-price-filtered">当前筛选 · Excel</span> },
                      { key: 'fc', label: <span data-testid="export-price-csv">当前筛选 · csv</span> },
                      { type: 'divider' },
                      { key: 'ax', label: <span data-testid="export-all-xlsx">{effectiveView === 'judge' ? 'Raw 全表 · Excel' : '30 列展示全表 · Excel'}</span> },
                      { key: 'ac', label: effectiveView === 'judge' ? 'Raw 全表 · csv' : '30 列展示全表 · csv' },
                    ],
                    onClick: ({ key }) => void doExport(String(key)),
                  }}
                  trigger={['click']}
                >
                  <Button size="small" icon={<DownloadOutlined />} data-testid="open-export">
                    导出 <DownOutlined />
                  </Button>
                </Dropdown>
              )}
            </Space>
          }
        />

        {effectiveView === 'judge' ? (
          <div>
            {canEdit && serverOn && (
              <div
                data-testid="raw-commit-bar"
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: space.sm,
                  padding: `${space.sm}px ${space.lg}px`,
                  background: rawCommitStatus?.hasPendingRawCommit ? selectSoft : color.canvasSoft,
                  borderBottom: `1px solid ${color.hairline}`,
                  fontSize: adminFont.body,
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: space.sm }}>
                  <StatusTag tone={rawPreviewFailed ? 'warn' : rawCommitStatus?.hasPendingRawCommit ? 'dirty' : !rawCommitStatus || differsFromDisplay ? 'neutral' : 'ok'}>
                    {rawStatusLabel}
                  </StatusTag>
                  <span className="tnum" style={{ color: color.body }}>
                    {rawCommitStatus
                      ? `Raw 候选 ${formatInt(rawCommitStatus.rawRows)} 行 → 收敛为 ${formatInt(rawCommitStatus.preview.dashboardRows)} 行展示明细`
                        + (rawCommitStatus.preview.willInsert > 0 || rawCommitStatus.preview.willUpdate > 0
                          ? `（预计新增 ${formatInt(rawCommitStatus.preview.willInsert)} / 更新 ${formatInt(rawCommitStatus.preview.willUpdate)}）`
                          : '')
                      : rawPreviewFailed && <Button type="link" size="small" onClick={() => void loadRawCommitStatus()}>重试</Button>}
                  </span>
                </div>
                <Space size={space.xs} wrap>
                  {lastCommitBackupId && canRestoreBackups(role) && (
                    <Button size="small" icon={<UndoOutlined />} data-testid="undo-commit-raw" onClick={undoLastCommitRaw}>
                      撤销上次写入
                    </Button>
                  )}
                  <Button
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    data-testid="raw-clear-all-btn"
                    disabled={(rawCommitStatus != null && rawCommitStatus.rawRows === 0) || clearAllBusy}
                    onClick={() => void openClearAllTable('价格主表')}
                  >
                    清空 Raw 全表
                  </Button>
                  <Button
                    size="small"
                    type="primary"
                    icon={<CheckCircleOutlined />}
                    data-testid="open-commit-raw-modal"
                    onClick={() => {
                      if (!stagedAdjGuard('commit-raw')) return;
                      void loadRawCommitStatus();
                      setCommitRawMode('upsert');
                      setCommitRawOpen(true);
                    }}
                  >
                    确认清洗并写入展示明细
                  </Button>
                </Space>
              </div>
            )}
            {/* 清洗子视角切换：按产品整品清洗（默认） / 按周逐条裁决 / 规格碎片体检 */}
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: space.sm,
                padding: `${space.xs + 2}px ${space.lg}px`,
                background: color.canvas,
                borderBottom: `1px solid ${color.hairline}`,
              }}
            >
              <Segmented
                size="small"
                aria-label="清洗视角"
                data-testid="raw-clean-subview-switch"
                value={judgeSubView}
                onChange={(v) => {
                  const nextSub = v as 'product' | 'week' | 'spec';
                  if (nextSub === judgeSubView) return;
                  if (!stagedAdjGuard()) return;
                  setJudgeSubView(nextSub);
                }}
                options={[
                  { label: '按产品整品清洗', value: 'product' },
                  { label: '按周逐条裁决', value: 'week' },
                  { label: '规格碎片体检', value: 'spec' },
                ]}
              />
              <span style={{ fontSize: adminFont.note, color: color.mute }}>
                {judgeSubView === 'product'
                  ? '以「国家 × 产品」为主视角一屏查看全周多轨候选，整品锁定轨道或微调后一次性提交'
                  : judgeSubView === 'week'
                    ? '按单周逐组精细裁决、批量改价、忽略异常或生成补采任务'
                    : '检查配置 1 至 5，核对各周缺填或写法不一致的规格'}
              </span>
            </div>

            {judgeSubView === 'product' ? (
              <ProductAdjudicationPanel
                canEdit={canEdit}
                filters={adjFilters}
                onFiltersChange={(patch) => {
                  setAdjFilters((prev) => ({ ...prev, ...patch }));
                  syncScopeFromPricePatch(patch);
                }}
                countries={countries}
                reloadToken={adjReloadToken}
                onStatsReady={handleStatsReady}
                onMutated={() => void afterMutation()}
                onSwitchToWeekView={(patch) => {
                  if (patch) setAdjFilters((prev) => ({ ...prev, ...patch }));
                  setJudgeSubView('week');
                }}
                onOpenSpecGovernance={() => setJudgeSubView('spec')}
                flushSearchRef={flushAdjSearchRef}
                confirmDiscardStagedRef={confirmDiscardStagedRef}
              />
            ) : judgeSubView === 'spec' ? (
              <SpecGovernancePanel
                defaultCc={adjFilters.国家编码}
                defaultIndustry={adjFilters.产业}
                countries={countries}
                canEdit={canEdit}
                reloadToken={adjReloadToken}
                onMutated={() => void afterMutation()}
              />
            ) : (
              <PriceAdjudicationView
                canEdit={canEdit}
                filters={adjFilters}
                onFiltersChange={(patch) => {
                  setAdjFilters((prev) => ({ ...prev, ...patch }));
                  syncScopeFromPricePatch(patch);
                }}
                flushSearchRef={flushAdjSearchRef}
                onOpenRecrawl={(r) => setRecrawlRow(r)}
                onOpenIgnore={(iss) => {
                  setIgnoreNote(iss.detail);
                  setIgnoring(iss);
                }}
                onOpenGapList={() => setGapListOpen(true)}
                onOpenThresholds={openThresholdModal}
                onOpenCandidateModal={(r) => setVersionBase(r)}
                onDeleteCandidate={deleteSingleCandidate}
                onDeleteWeek={(r) => void deleteWeek(r)}
                onStatsReady={handleStatsReady}
                onMutated={() => void afterMutation()}
                onSwitchToTable={() => switchViewMode('table')}
                reloadToken={adjReloadToken}
              />
            )}
          </div>
        ) : (
          <div className="lpl-admin-body-flat">
        {/* 顶部筛选与异常检测栏（阈值重算 / 批量处理中亮起单色浅蓝流光，平时静默） */}
        <AdminFilterBar style={{ padding: 0, borderBottom: 'none' }}>
        <BorderBeamBox
          active={thresholdBusy || batchBusy != null}
          testId="price-clean-beam"
          style={{ width: '100%', padding: `${space.sm}px ${space.lg}px`, borderRadius: 0, border: 'none', borderBottom: `1px solid ${color.hairline}` }}
        >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: space.sm, alignItems: 'center' }}>
          <span style={{ width: 134 }}>
            <RegionCountrySelect
              allowClear
              size="small"
              placeholder="国家"
              ariaLabel="国家"
              options={countryOptions}
              value={selectedCountryPath}
              onChange={(path) => {
                const code = path[path.length - 1];
                set({ 国家编码: code, 平台: undefined, 品牌: undefined, 型号: undefined, 配置1: undefined });
                if (code) onScopeChange?.({ countryCode: code });
              }}
            />
          </span>
          <Select
            size="small"
            popupMatchSelectWidth={false}
            placeholder="产业"
            value={filters.产业 || inheritedIndustry}
            onChange={(v) => {
              set({ 产业: v, 配置1: undefined });
              const entry = ADMIN_INDUSTRY_ENTRIES.find(([, label]) => label === v);
              if (entry) onScopeChange?.({ industry: entry[0] });
            }}
            options={ADMIN_INDUSTRIES.map((x) => ({ value: x, label: x }))}
            style={{ width: 78 }}
            aria-label="产业"
          />
          <Select allowClear size="small" popupMatchSelectWidth={false} placeholder="品牌" value={filters.品牌} onChange={(v) => set({ 品牌: v, 型号: undefined, 配置1: undefined })} options={brandOpts.map((b) => ({ value: b.value, label: brandLabelOf(b.value), title: b.value }))} style={{ width: 106 }} showSearch aria-label="品牌" />
          <Select allowClear size="small" popupMatchSelectWidth={false} placeholder={filters.品牌 ? '型号' : '型号（先选品牌）'} disabled={!filters.品牌} value={filters.型号} onChange={(v) => set({ 型号: v, 配置1: undefined })} options={modelOpts.map((m) => ({ value: m.value, label: m.label }))} style={{ width: 156 }} showSearch aria-label="型号" />
          {filters.配置1 && (
            <Button
              size="small"
              data-testid="price-filter-config1-chip"
              onClick={() => set({ 配置1: undefined })}
              title="点击清除配置1精确筛选"
            >
              配置1：{filters.配置1} ×
            </Button>
          )}
          <Select allowClear size="small" popupMatchSelectWidth={false} placeholder="起始周" value={filters.weekFrom} onChange={(v) => set({ weekFrom: v })} options={weeks} style={{ width: 96 }} aria-label="起始周" />
          <span style={{ color: color.mute }}>–</span>
          <Select allowClear size="small" popupMatchSelectWidth={false} placeholder="结束周" value={filters.weekTo} onChange={(v) => set({ weekTo: v })} options={weeks} style={{ width: 96 }} aria-label="结束周" />
          <Select allowClear size="small" popupMatchSelectWidth={false} placeholder="平台" value={filters.平台} onChange={(v) => set({ 平台: v })} options={platformOpts} style={{ width: 108 }} showSearch aria-label="平台" />
          <Input
            allowClear
            size="small"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="搜索型号 / 品牌 / 规格 / 平台"
            value={qInput}
            onChange={(e) => {
              const v = e.target.value;
              setQInput(v);
              if (!v) {
                window.clearTimeout(qTimerRef.current);
                if (filters.q) set({ q: undefined });
              }
            }}
            onBlur={() => {
              flushSearch();
            }}
            onPressEnter={() => {
              flushSearch();
            }}
            style={{ width: 204 }}
            aria-label="搜索型号 / 品牌 / 规格 / 平台"
          />
          {serverOn && (kindCounts.get('gap') ?? 0) > 0 && (
            <Button size="small" data-testid="gap-list-open" onClick={() => setGapListOpen(true)}>
              缺数清单
            </Button>
          )}
          {canEdit && isServiceMode() && (
            <>
              <Button
                size="small"
                icon={<SettingOutlined />}
                data-testid="clean-threshold-btn"
                onClick={openThresholdModal}
              >
                阈值设置
              </Button>
              {undoReset && (
                <Button size="small" data-testid="clean-threshold-undo" disabled={thresholdBusy} onClick={() => void undoResetThresholds()}>
                  撤销恢复
                </Button>
              )}
            </>
          )}
        </div>
        </BorderBeamBox>
        </AdminFilterBar>

        <div className="lpl-admin-content-pad">
        {/* 表格视图子工具行 */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: space.sm, marginBottom: space.sm, alignItems: 'center' }}>
          {canEdit && serverOn && (
            <Button size="small" icon={<PlusOutlined />} onClick={addRow} data-testid="add-row">
              {selectedInView ? '新增一行（复制选中行）' : '新增一行'}
            </Button>
          )}
          {/* 常驻快选与批量编辑工具栏 */}
          {canEdit && serverOn && (
            <>
              <Button size="small" data-testid="table-select-page" disabled={draft.rows.length === 0 || !!batchBusy} onClick={selectCurrentPage}>
                全选当前页
              </Button>
              <Button size="small" data-testid="table-select-all" loading={selectAllBusy} disabled={total === 0 || !!batchBusy} onClick={() => void selectAllFiltered()}>
                全选全部筛选
              </Button>
              {batchTargets.length > 0 && (
                <Button
                  size="small"
                  type="text"
                  data-testid="table-clear-selection"
                  disabled={!!batchBusy}
                  onClick={() => {
                    invalidateSelectAll();
                    setCheckedRows([]);
                  }}
                >
                  清空选择
                </Button>
              )}
              <Button
                size="small"
                data-testid="table-batch-edit-btn"
                disabled={savedBatchTargets.length === 0 || !!batchBusy}
                onClick={openTableBatchEdit}
              >
                批量改价 / 编辑{savedBatchTargets.length > 0 ? `（${savedBatchTargets.length}）` : ''}
              </Button>
              <Button
                size="small"
                danger
                icon={<DeleteOutlined />}
                data-testid="table-batch-delete-btn"
                disabled={batchTargets.length === 0 || !!batchBusy}
                onClick={openBatchDeleteRows}
              >
                批量删除{batchTargets.length > 0 ? `（${batchTargets.length}）` : ''}
              </Button>
              <Button
                size="small"
                danger
                icon={<DeleteOutlined />}
                data-testid="table-clear-all-btn"
                disabled={displayTableEmpty || !!batchBusy || clearAllBusy}
                onClick={() => void openClearAllTable(DISPLAY_PRICE_TABLE)}
              >
                清空全表
              </Button>
              <Dropdown
                menu={{
                  items: [
                    { key: 'edit', label: '批量改价 / 编辑' },
                    { key: 'recrawl', label: '批量重新采集并补录' },
                    { type: 'divider' },
                    { key: 'deleteRows', label: '批量删除所选行', danger: true },
                  ],
                  onClick: ({ key }) => batchMenu(String(key)),
                }}
                disabled={batchTargets.length === 0 || !!batchBusy}
                trigger={['click']}
              >
                <Button size="small" data-testid="batch-menu">
                  更多批量（{batchTargets.length}） <DownOutlined />
                </Button>
              </Dropdown>
            </>
          )}
          <span style={{ flex: 1 }} />
          {serverOn && (
            <Button
              size="small"
              type="text"
              onClick={(event) => {
                otherIOTriggerRef.current = event.currentTarget;
                if (draftGuard()) setOtherIOOpen(true);
              }}
              data-testid="open-other-io"
            >
              其他表导入导出
            </Button>
          )}
        </div>

        {canEdit && <DirtyBar count={draft.count} saving={draft.saving} onSave={() => void onSave()} onDiscard={draft.discard} />}
        {draft.error && (
          <Alert
            type="error"
            showIcon
            message={draft.error}
            description={errorsShown.length ? `${errorsShown.length} 行没通过校验，原因见行上的「错误」标记（悬停查看）` : undefined}
            action={
              quickConfirmNew && !quickConfirmNew.open ? (
                <Button
                  size="small"
                  type="primary"
                  data-testid="price-reopen-quick-confirm"
                  onClick={() => setQuickConfirmNew((prev) => (prev ? { ...prev, open: true } : null))}
                >
                  确认新增资料并保存
                </Button>
              ) : undefined
            }
            style={{ marginBottom: space.md }}
          />
        )}
        {loadError && <Alert type="error" showIcon message={`展示明细读取失败：${loadError}`} style={{ marginBottom: space.md }} />}
        {issuesError && (
          <Alert
            type="error"
            showIcon
            message={`异常清单读取失败：${issuesError}`}
            action={<Button size="small" onClick={() => void loadIssues()}>重试</Button>}
            style={{ marginBottom: space.md }}
          />
        )}
        {/* 批量进度 / 结果汇总（第六轮⑤③） */}
        {(batchBusy || batchFails.length > 0 || batchDone) && (
          <div
            role="status"
            data-testid="batch-progress"
            style={{ display: 'flex', alignItems: 'baseline', gap: space.sm, flexWrap: 'wrap', padding: `${space.sm}px ${space.md}px`, marginBottom: space.md, background: color.canvasSoft2, border: `1px solid ${color.hairline}`, borderRadius: 6, fontSize: 12 }}
          >
            <span className="tnum" style={{ fontWeight: 600 }}>
              {batchBusy
                ? `${batchBusy.label}… ${batchBusy.done}/${batchBusy.total}`
                : batchDone && batchFails.length === 0
                  ? `${batchDone.label}完成：${batchDone.ok} 项`
                  : `批量完成，${batchFails.length} 项失败`}
            </span>
            {batchBusy && <Spin size="small" />}
            {batchFails.length > 0 && (
              <ul style={{ margin: 0, paddingLeft: 16, fontSize: 11, color: color.error }}>
                {batchFails.map((f) => (
                  <li key={f.label}>{f.label}：{f.reason}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        <Table<TableRow>
          className="lpl-admin-table lpl-admin-price-table"
          size="small"
          loading={loading}
          rowKey={rowKeyOf}
          dataSource={draft.rows}
          scroll={{ x: 2540, y: 560 }}
          onRow={(r) => ({
            onClick: (e) => {
              if (!canEdit || onlyIssues) return;
              if ((e.target as HTMLElement | null)?.closest('.ant-table-selection-column, button, a, input')) return;
              const k = rowKeyOf(r);
              setSelectedKey((prev) => (prev === k ? null : k));
            },
          })}
          rowSelection={
            canEdit && serverOn
              ? (() => {
                  const pageKeys = draft.rows.map(rowKeyOf);
                  const selectedSet = new Set(checkedRows);
                  return {
                    type: 'checkbox' as const,
                    columnWidth: 32,
                    selectedRowKeys: pageKeys.filter((k) => selectedSet.has(k)),
                    onChange: (keys: React.Key[]) => {
                      const nextOnPage = new Set(keys.map(String));
                      const pageSet = new Set(pageKeys);
                      const merged = [...checkedRows.filter((k) => !pageSet.has(k)), ...pageKeys.filter((k) => nextOnPage.has(k))];
                      setCheckedRows(merged);
                    },
                  };
                })()
              : undefined
          }
          rowClassName={(r) => {
            const k = rowKeyOf(r);
            if (draft.results.get(k)?.status === 'error') return errorRowClass;
            if (draft.dirtyKeys.has(k)) return dirtyRowClass;
            if (k === targetRow) return 'lpl-admin-price-target';
            if (k === selectedKey) return 'lpl-admin-price-selected';
            return '';
          }}
          onChange={(pg, _f, sorter) => {
            const s = sorter as SorterResult<TableRow>;
            const nextSort = s.order ? { col: String(s.columnKey ?? s.field), desc: s.order === 'descend' } : {};
            const nextSize = pg.pageSize ?? pageSize;
            const sizeChanged = nextSize !== pageSize;
            const nextPage = sizeChanged ? 1 : (pg.current ?? 1);
            if ((nextSort.col !== sort.col || nextSort.desc !== sort.desc || nextPage !== page || sizeChanged) && draft.count > 0 && !window.confirm(pendingActionText(draft.count, '翻页 / 排序'))) return;
            setSort(nextSort);
            if (sizeChanged) setPageSize(nextSize);
            setPage(nextPage);
          }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            pageSizeOptions: PAGE_SIZE_OPTIONS,
            showTotal: (t) => <span className="tnum">共 {t.toLocaleString('en-US')} 行 · 每页 {pageSize}</span>,
          }}
          locale={{ emptyText: priceEmptyText(onlyIssues, kinds, onlyMultiCandidates) }}
          columns={[
            ...(draft.count > 0 || errorsShown.length > 0
              ? [{ title: '状态', key: 'st', width: 72, fixed: 'left' as const, render: (_: unknown, r: TableRow) => statusOf(r) }]
              : []),
            col('周', 88, { text: true, nowrap: true }),
            {
              title: requiredTitleNode('国家', true),
              dataIndex: '国家编码',
              key: '国家编码',
              width: 76,
              sorter: true,
              sortOrder: sort.col === '国家编码' ? (sort.desc ? ('descend' as const) : ('ascend' as const)) : null,
              ellipsis: true,
              render: (v: string, r: TableRow) =>
                canEdit ? (
                  <EditableCell
                    value={v ?? ''}
                    col="国家编码"
                    row={r}
                    title={v ? `${countryNameMap.get(v) ?? v}（${v}）` : undefined}
                    display={countryNameMap.get(v) ?? v}
                    onCommit={(nv) => {
                      const ccNorm = nv.trim().toUpperCase();
                      const reg = dimRegion.find((x) => x.country_code.toUpperCase() === ccNorm);
                      const fxVal = reg ? latestFxForCountry(reg.country_code, draft.rows) : '';
                      draft.edit(
                        rowKeyOf(r),
                        reg
                          ? {
                              国家编码: reg.country_code,
                              国家名: reg.country_name,
                              区域: reg.region_name,
                              币种: reg.currency ?? '',
                              ...(fxVal ? { '汇率(本币/美元)': fxVal } : {}),
                            }
                          : { 国家编码: ccNorm || nv },
                      );
                    }}
                  />
                ) : (
                  <span title={`${countryNameMap.get(v) ?? v}（${v}）`}>{countryNameMap.get(v) ?? v}</span>
                ),
            },
            col('品牌', 82),
            col('型号', 142),
            col('系列', 86),
            col('配置1', 86),
            col('平台', 86),
            col('店铺', 76),
            col('平台成交价', 92, { num: true, price: true }),
            col('平台划线价', 92, { num: true, price: true }),
            col('币种', 68, { text: true, nowrap: true }),
            col('采集日期', 112, { text: true, nowrap: true }),
            col('产业', 60),
            col('配置2', 88),
            col('配置3', 78),
            col('配置5', 78),
            col('SKU', 80),
            col('汇率(本币/美元)', 108, { num: true, fx: true }),
            col('平台成交价(美元)', 116, { num: true, price: true, usd: true }),
            col('是否套装', 68),
            col('分期', 140),
            col('促销权益', 180),
            col('链接', 180),
            ...(canEdit
              ? [
                  {
                    title: '操作',
                    key: 'op',
                    width: 84,
                    fixed: 'right' as const,
                    render: (_: unknown, r: TableRow) => (
                      <Dropdown
                        menu={{
                          items: [
                            { key: 'recrawl', label: '重新采集并补录' },
                            { type: 'divider' },
                            { key: 'deleteDisplayRow', label: '删除此行', danger: true },
                          ],
                          onClick: ({ key }) => onRowMenu(String(key), r),
                        }}
                        trigger={['click']}
                      >
                        <Button size="small" data-testid="row-actions" onClick={(e) => e.stopPropagation()}>操作</Button>
                      </Dropdown>
                    ),
                  },
                ]
              : []),
          ]}
        />
        </div>
          </div>
        )}
      </div>

      {/* 导入弹层（自动识别 30 列前端展示表 / Raw 标准价格表，拒绝原始全量表） */}
      {importOpen && (
        <Modal
          title="导入价格数据（Raw / 前端展示表）"
          open={importOpen}
          onCancel={() => {
            if (!importBusy) {
              setImportBusy(false);
              setImportOpen(false);
            }
          }}
          closable={!importBusy}
          maskClosable={!importBusy}
          keyboard={!importBusy}
          footer={null}
          width={920}
          style={{ top: 24, maxWidth: 'calc(100vw - 32px)' }}
          styles={{ body: { maxHeight: 'calc(100vh - 150px)', overflowY: 'auto', overflowX: 'hidden' } }}
          destroyOnHidden
        >
          <ImportPanel
            tables={[DISPLAY_PRICE_TABLE, '价格主表']}
            canEdit={canEdit}
            defaultTable={effectiveView === 'judge' ? '价格主表' : DISPLAY_PRICE_TABLE}
            bare
            onBusyChange={setImportBusy}
            onDone={async (info) => {
              const targetTable = info?.targetTable ?? DISPLAY_PRICE_TABLE;
              const isUndo = info?.action === 'undo';
              if (draft.count > 0) {
                const confirmed = await confirmAction(modal, {
                  title: `${isUndo ? '撤销导入后' : '导入后'}刷新${targetTable}？`,
                  object: targetTable,
                  count: draft.count,
                  unit: '处待保存修改',
                  impact: isUndo
                    ? '本次撤销导入已恢复数据，刷新列表将放弃当前页面的待保存修改。'
                    : '刷新列表将放弃当前页面的待保存修改；已完成的导入不会撤销。',
                  okText: '确认刷新',
                  restoreFocus: importTriggerRef.current,
                });
                if (!confirmed) return;
              }
              await afterMutation();
            }}
            onGoRawClean={() => {
              setImportBusy(false);
              setImportOpen(false);
              switchViewMode('judge');
            }}
            onOpenSpecGovernance={() => {
              setImportBusy(false);
              setImportOpen(false);
              setViewMode('judge');
              setJudgeSubView('spec');
            }}
            onNavigateSection={(sec) => {
              setImportBusy(false);
              setImportOpen(false);
              onNavigateSection?.(sec);
            }}
          />
        </Modal>
      )}

      {/* Raw 清洗确认写入「展示明细（30 列）」弹窗 */}
      <Modal
        title="确认清洗并写入前端展示明细"
        open={commitRawOpen}
        onCancel={() => !commitRawBusy && setCommitRawOpen(false)}
        closable={!commitRawBusy}
        maskClosable={!commitRawBusy}
        keyboard={!commitRawBusy}
        cancelButtonProps={{ disabled: commitRawBusy }}
        onOk={() => void runCommitRawToDisplay()}
        okText={commitRawMode === 'replace' ? '确认全量覆盖展示明细' : '确认清洗并写入'}
        okButtonProps={{
          danger: commitRawMode === 'replace',
          loading: commitRawBusy,
          disabled: !canCommitRaw,
          ...({ 'data-testid': 'confirm-commit-raw' } as Record<string, string>),
        }}
        cancelText="取消"
        width={560}
        destroyOnHidden
      >
        <div data-testid="commit-raw-modal" style={{ display: 'flex', flexDirection: 'column', gap: space.md, fontSize: adminFont.body }}>
          <div style={{ fontSize: adminFont.note, color: color.body, lineHeight: 1.55 }}>
            将按当前 Raw 清洗区的确认结果（人工采信优先 → 非套装优先 → 最低价），剥离「颜色 / 版本 / 版本说明 / 采信」并收敛为 <strong>1 组 1 价的 30 列展示明细</strong>，写入后立即刷新前端看板。
          </div>
          <Radio.Group
            value={commitRawMode}
            disabled={commitRawBusy || !canCommitRaw}
            onChange={(e) => setCommitRawMode(e.target.value as 'upsert' | 'replace')}
            style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
          >
            <Radio value="upsert">
              <strong>按组更新（推荐）</strong>：更新或新增 Raw 涉及的取价组，保留展示明细中其他组的手工编辑/直接导入数据
            </Radio>
            <Radio value="replace">
              <strong style={{ color: color.error }}>全量覆盖展示明细</strong>：用当前 Raw 清洗结果完整替换 30 列展示明细表
              {rawCommitStatus && rawCommitStatus.preview.willRemoveOnReplace > 0
                ? `（将移除本次清洗结果未包含的 ${formatInt(rawCommitStatus.preview.willRemoveOnReplace)} 行）`
                : ''}
            </Radio>
          </Radio.Group>
          {rawPreviewFailed ? (
            <div role="alert">
              无法核对本次写入的影响。
              <Button type="link" size="small" onClick={() => void loadRawCommitStatus()}>重新加载预览</Button>
            </div>
          ) : !rawPreview ? <div role="status">正在加载预览…</div>
            : !canCommitRaw ? <div role="status">没有可写入的 Raw 价格，现有展示明细会保留。</div>
            : protectedManual > 0 && (
              <div role="status" style={{ color: commitRawMode === 'replace' ? color.error : color.body }}>
                {commitRawMode === 'replace' ? '将覆盖' : '将保留'} {formatInt(protectedManual)} 行手工修订。
              </div>
            )}
          {rawCommitStatus && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: space.sm }}>
              <div style={{ padding: `${space.xs}px ${space.sm}px`, border: `1px solid ${color.hairline}`, borderRadius: 6, background: color.canvasSoft }}>
                <div style={{ fontSize: 11, color: color.mute }}>Raw 候选</div>
                <div className="tnum" style={{ fontWeight: 600, color: color.ink }}>{formatInt(rawCommitStatus.rawRows)} 行</div>
              </div>
              <div style={{ padding: `${space.xs}px ${space.sm}px`, border: `1px solid ${color.hairline}`, borderRadius: 6, background: selectSoft }}>
                <div style={{ fontSize: 11, color: selectSoftInk }}>清洗后展示</div>
                <div className="tnum" style={{ fontWeight: 600, color: selectSoftInk }}>{formatInt(rawCommitStatus.preview.dashboardRows)} 行</div>
              </div>
              <div style={{ padding: `${space.xs}px ${space.sm}px`, border: `1px solid ${color.hairline}`, borderRadius: 6, background: color.canvasSoft }}>
                <div style={{ fontSize: 11, color: color.mute }}>预计新增 / 更新</div>
                <div className="tnum" style={{ fontWeight: 600, color: color.ink }}>
                  +{formatInt(rawCommitStatus.preview.willInsert)} / {formatInt(rawCommitStatus.preview.willUpdate + (commitRawMode === 'replace' ? protectedManual : 0))}
                </div>
              </div>
              <div style={{ padding: `${space.xs}px ${space.sm}px`, border: `1px solid ${color.hairline}`, borderRadius: 6, background: color.canvasSoft }}>
                <div style={{ fontSize: 11, color: color.mute }}>折叠多候选</div>
                <div className="tnum" style={{ fontWeight: 600, color: color.ink }}>{formatInt(rawCommitStatus.preview.collapsedVersions)} 条</div>
              </div>
            </div>
          )}
        </div>
      </Modal>

      {/* 其他表导入导出 */}
      <OtherTablesIO
        open={otherIOOpen}
        onClose={() => setOtherIOOpen(false)}
        canEdit={canEdit}
        onDone={async (info) => {
          const targetTable = info?.targetTable ?? '其他表';
          const isUndo = info?.action === 'undo';
          if (draft.count > 0) {
            const confirmed = await confirmAction(modal, {
              title: `${isUndo ? '撤销导入后' : '导入后'}刷新${targetTable}？`,
              object: targetTable,
              count: draft.count,
              unit: '处待保存修改',
              impact: isUndo
                ? '本次撤销导入已恢复数据，刷新列表将放弃当前页面的待保存修改。'
                : '刷新列表将放弃当前页面的待保存修改；已完成的导入不会撤销。',
              okText: '确认刷新',
              restoreFocus: otherIOTriggerRef.current,
            });
            if (!confirmed) return;
          }
          packDirtyRef.current = true;
          await afterMutation();
        }}
      />

      {/* 补采任务面板 */}
      <TaskPanel
        open={tasksOpen}
        onClose={() => setTasksOpen(false)}
        canEdit={canEdit}
        onChanged={afterMutation}
        guard={draftGuard}
        onLocateRow={locateFromTaskRow}
      />

      {/* 缺周清单（缺周类问题没有具体行，单独列出并可按缺口生成补采任务） */}
      {gapListOpen && <GapListModal canEdit={canEdit} onClose={() => setGapListOpen(false)} onChanged={() => void afterMutation()} />}

      {/* 当周候选对比与采信弹层 */}
      {versionBase && (
        <CandidateModal
          base={versionBase}
          canEdit={canEdit && serverOn}
          onClose={() => setVersionBase(null)}
          onDone={() => void afterMutation()}
        />
      )}

      {/* 重新采集并补录 */}
      {recrawlRow && (
        <RecrawlModal
          row={recrawlRow}
          defaultReason={(issueMap.get(rowKeyOf(recrawlRow)) ?? []).map((i) => `${i.kindLabel}：${i.detail}`)[0] ?? '价格异常，请重新采集并补录'}
          onClose={() => setRecrawlRow(null)}
          onDone={afterMutation}
        />
      )}

      {/* 忽略此异常 */}
      <Modal
        title="忽略此异常"
        open={!!ignoring}
        destroyOnHidden
        onCancel={() => !ignoreBusy && setIgnoring(null)}
        closable={!ignoreBusy}
        maskClosable={!ignoreBusy}
        keyboard={!ignoreBusy}
        cancelButtonProps={{ disabled: ignoreBusy }}
        okText="忽略"
        cancelText="取消"
        confirmLoading={ignoreBusy}
        /* 备注必填：没写备注时「忽略」按钮不可点，与批量忽略弹窗同一规则（2026-12-04 审计 C-22） */
        okButtonProps={{ disabled: !ignoreNote.trim() }}
        onOk={() => void ignoreIssue()}
      >
        {ignoring && (
          <div>
            <p style={{ margin: `0 0 ${space.md}px`, fontSize: 12, color: color.body }}>{ignoring.kindLabel} · {ignoring.key.join(' · ')}</p>
            <Input.TextArea rows={3} value={ignoreNote} onChange={(e) => setIgnoreNote(e.target.value)} placeholder="备注（必填）：例如页面确认是真实大促价" aria-label="忽略备注" />
          </div>
        )}
      </Modal>

      {/* 批量重新采集并补录 */}
      <Modal
        title={`批量重新采集并补录（${batchTargets.length} 行）`}
        open={batchRecrawlOpen}
        destroyOnHidden
        onCancel={() => batchBusy == null && setBatchRecrawlOpen(false)}
        closable={batchBusy == null}
        maskClosable={batchBusy == null}
        keyboard={batchBusy == null}
        cancelButtonProps={{ disabled: batchBusy != null }}
        okText="生成补采任务"
        cancelText="取消"
        okButtonProps={{ disabled: !batchRecrawlReason.trim() || batchBusy != null }}
        onOk={() => void runBatchRecrawl()}
      >
        <p style={{ margin: `0 0 ${space.md}px`, fontSize: 12, color: color.body }}>每行生成一条补采任务（同一原因）；同一 周 × 产品 × 平台 出现新的价格行时任务自动置「已补录」。</p>
        <Input.TextArea rows={3} value={batchRecrawlReason} onChange={(e) => setBatchRecrawlReason(e.target.value)} placeholder="原因（必填，采集同学能看到）" aria-label="批量补采原因" />
      </Modal>

      {/* 清空全表数据（二次确认 + 输入「清空全表」+ 自动备份） */}
      <Modal
        data-testid="table-clear-all-modal"
        title={clearAllTarget === '价格主表' ? '清空 Raw 候选表（价格主表）全部数据' : '清空展示明细（看板价格表）全部数据'}
        open={clearAllTarget != null}
        destroyOnHidden
        closable={!clearAllBusy}
        maskClosable={!clearAllBusy}
        keyboard={!clearAllBusy}
        onCancel={() => {
          if (clearAllBusy) return;
          clearAllSeqRef.current += 1;
          setClearAllTarget(null);
        }}
        footer={[
          <Button
            key="cancel"
            disabled={clearAllBusy}
            onClick={() => {
              clearAllSeqRef.current += 1;
              setClearAllTarget(null);
            }}
          >
            取消
          </Button>,
          <Button
            key="submit"
            type="primary"
            danger
            loading={clearAllBusy}
            data-testid="table-clear-all-submit"
            disabled={!clearSummary?.total || clearAllConfirm.trim() !== '清空全表'}
            onClick={() => void runClearAllTable()}
          >
            确认清空全表
          </Button>,
        ]}
      >
        <p style={{ margin: `0 0 ${space.md}px`, fontSize: 12, color: color.body }}>
          将删除<b>{clearAllTarget === '价格主表' ? '价格主表（Raw 候选表）' : '看板价格表（展示明细）'}</b>中的
          <b>{clearSummary ? `全部 ${formatInt(clearSummary.total)} 行` : '全部'}</b>数据（不受当前筛选条件限制，表头结构保留）。
          {clearAllTarget === DISPLAY_PRICE_TABLE ? '清空后前端看板将立即同步刷新为空表，便于直接导入新全量数据。' : ''}
          清空{restoreNote}
        </p>
        {clearAllPreview === 'error' ? (
          <div role="alert">
            无法核对整表行数，已暂停清空。
            <Button type="link" size="small" onClick={() => clearAllTarget && void openClearAllTable(clearAllTarget)}>重试</Button>
          </div>
        ) : !clearSummary && <div role="status">正在核对整表行数…</div>}
        <Input
          data-testid="table-clear-all-confirm-input"
          value={clearAllConfirm}
          onChange={(e) => setClearAllConfirm(e.target.value)}
          placeholder='输入「清空全表」确认'
          aria-label="清空全表确认输入"
        />
      </Modal>

      {/* 批量删除所选行（仅删勾选行，不波及同组未勾选候选；二次确认 + 输入确认） */}
      <Modal
        data-testid="table-batch-delete-modal"
        title={`批量删除所选行（${batchTargets.length} 行）`}
        open={batchDeleteRowsOpen}
        destroyOnHidden
        closable={batchBusy == null}
        maskClosable={batchBusy == null}
        keyboard={batchBusy == null}
        onCancel={() => batchBusy == null && setBatchDeleteRowsOpen(false)}
        footer={[
          <Button key="cancel" disabled={batchBusy != null} onClick={() => setBatchDeleteRowsOpen(false)}>取消</Button>,
          <Button
            key="submit"
            type="primary"
            danger
            data-testid="table-batch-delete-submit"
            disabled={batchDeleteRowsConfirm.trim() !== '删除' || batchBusy != null}
            onClick={() => void runBatchDeleteSelectedRows()}
          >
            删除所选
          </Button>,
        ]}
      >
        <p style={{ margin: `0 0 ${space.md}px`, fontSize: 12, color: color.body }}>
          仅删除当前勾选的 <b>{batchTargets.length}</b> 条展示明细行，删除后立即刷新前端看板。删除{restoreNote}
        </p>
        <Input
          data-testid="table-batch-delete-confirm-input"
          value={batchDeleteRowsConfirm}
          onChange={(e) => setBatchDeleteRowsConfirm(e.target.value)}
          placeholder='输入「删除」确认'
          aria-label="删除所选行确认输入"
        />
      </Modal>

      {/* 批量改价 / 编辑 */}
      <Modal
        title={`批量改价 / 编辑（已选 ${savedBatchTargets.length} 行）`}
        open={batchEditOpen}
        width={640}
        destroyOnHidden
        closable={!batchEditBusy}
        maskClosable={!batchEditBusy}
        keyboard={!batchEditBusy}
        onCancel={() => !batchEditBusy && setBatchEditOpen(false)}
        footer={(
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button size="small" disabled={batchEditBusy} onClick={() => setBatchEditOpen(false)}>取消</Button>
            <Button
              size="small"
              type="primary"
              loading={batchEditBusy}
              disabled={!!batchEditUpserts.error || batchEditUpserts.upserts.length === 0}
              data-testid="table-batch-edit-submit"
              onClick={() => void runTableBatchEdit()}
            >
              保存修改（{batchEditUpserts.upserts.length} 行）
            </Button>
          </div>
        )}
      >
        <div data-testid="table-batch-edit-modal" style={{ display: 'flex', flexDirection: 'column', gap: space.md }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: space.sm, fontSize: 12 }}>
            <span style={{ color: color.mute }}>价格修改方式</span>
            <Segmented
              size="small"
              value={batchEditMode}
              onChange={(v) => setBatchEditMode(v as 'fixed' | 'pct')}
              options={[
                { value: 'fixed', label: '固定值' },
                { value: 'pct', label: '按比例 (%)' },
              ]}
            />
          </div>
          {batchEditMode === 'fixed' ? (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: space.md }}>
              <div>
                <div style={{ fontSize: 12, fontWeight: 500, color: color.ink, marginBottom: 4 }}>平台成交价</div>
                <InputNumber
                  size="small"
                  min={0.01}
                  precision={2}
                  placeholder="留空表示不修改"
                  aria-label="批量修改平台成交价"
                  data-testid="table-batch-price-input"
                  value={batchEditPrice}
                  onChange={(v) => setBatchEditPrice(v)}
                  style={{ width: '100%', fontFamily: font.family, fontVariantNumeric: 'tabular-nums' }}
                />
              </div>
              <div>
                <div style={{ fontSize: 12, fontWeight: 500, color: color.ink, marginBottom: 4 }}>平台划线价</div>
                <InputNumber
                  size="small"
                  min={0.01}
                  precision={2}
                  placeholder="留空表示不修改"
                  aria-label="批量修改平台划线价"
                  data-testid="table-batch-rrp-input"
                  value={batchEditRrp}
                  onChange={(v) => setBatchEditRrp(v)}
                  style={{ width: '100%', fontFamily: font.family, fontVariantNumeric: 'tabular-nums' }}
                />
              </div>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: space.md }}>
              <div>
                <div style={{ fontSize: 12, fontWeight: 500, color: color.ink, marginBottom: 4 }}>平台成交价调幅</div>
                <InputNumber
                  size="small"
                  min={-99}
                  max={1000}
                  step={5}
                  precision={1}
                  addonAfter="%"
                  placeholder="如 -10 表示降价 10%"
                  aria-label="批量修改成交价百分比"
                  data-testid="table-batch-price-pct-input"
                  value={batchEditPricePct}
                  onChange={(v) => setBatchEditPricePct(v)}
                  style={{ width: '100%', fontFamily: font.family, fontVariantNumeric: 'tabular-nums' }}
                />
              </div>
              <div>
                <div style={{ fontSize: 12, fontWeight: 500, color: color.ink, marginBottom: 4 }}>平台划线价调幅</div>
                <InputNumber
                  size="small"
                  min={-99}
                  max={1000}
                  step={5}
                  precision={1}
                  addonAfter="%"
                  placeholder="如 -10"
                  aria-label="批量修改划线价百分比"
                  data-testid="table-batch-rrp-pct-input"
                  value={batchEditRrpPct}
                  onChange={(v) => setBatchEditRrpPct(v)}
                  style={{ width: '100%', fontFamily: font.family, fontVariantNumeric: 'tabular-nums' }}
                />
              </div>
            </div>
          )}
          <div>
            <div style={{ fontSize: 12, fontWeight: 500, color: color.ink, marginBottom: 4 }}>平台</div>
            <AutoComplete
              size="small"
              popupMatchSelectWidth={false}
              options={platformOpts}
              value={batchEditPlatform}
              onChange={(v) => setBatchEditPlatform(String(v ?? ''))}
              style={{ width: '100%' }}
            >
              <Input allowClear size="small" placeholder="留空表示不修改" aria-label="批量修改平台" data-testid="table-batch-platform-input" />
            </AutoComplete>
          </div>
          {batchEditUpserts.error && (
            <div style={{ fontSize: 12, color: color.error }} role="alert">
              {batchEditUpserts.error}
            </div>
          )}
          <div style={{ maxHeight: 170, overflowY: 'auto', border: `1px solid ${color.hairline}`, borderRadius: 6 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
              <thead>
                <tr style={{ background: color.canvasSoft, borderBottom: `1px solid ${color.hairline}` }}>
                  <th style={{ textAlign: 'left', padding: '4px 8px', fontWeight: 500, color: color.mute }}>目标行（前 50 行）</th>
                  <th style={{ textAlign: 'left', padding: '4px 8px', fontWeight: 500, color: color.mute }}>平台</th>
                  <th style={{ textAlign: 'right', padding: '4px 8px', fontWeight: 500, color: color.mute }}>成交价 / 划线价</th>
                </tr>
              </thead>
              <tbody>
                {savedBatchTargets.slice(0, 50).map((r0) => {
                  const r = savedOf(r0);
                  const up = batchEditUpsertById.get(r['行ID'] ?? '');
                  return (
                    <tr key={rowKeyOf(r)} style={{ borderBottom: `1px solid ${color.hairline}` }}>
                      <td style={{ padding: '4px 8px', color: color.ink }}>{rowLabelOf(r)}</td>
                      <td style={{ padding: '4px 8px', color: color.body }}>
                        {up?.['平台'] ?? r['平台'] ?? '—'}
                      </td>
                      <td style={{ padding: '4px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {up?.['平台成交价'] ? <b style={{ color: selectSoftInk }}>{formatTablePrice(up['平台成交价'])}</b> : (formatTablePrice(r['平台成交价']) || '—')}
                        {' / '}
                        {up?.['平台划线价'] ? <b style={{ color: selectSoftInk }}>{formatTablePrice(up['平台划线价'])}</b> : (formatTablePrice(r['平台划线价']) || '—')}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </Modal>

      {/* 异常检测阈值设置（持久化至服务器 clean-config.json，保存后立即全表重算） */}
      <Modal
        title="异常检测阈值设置"
        open={thresholdOpen}
        width={480}
        closable={!thresholdBusy}
        maskClosable={!thresholdBusy}
        keyboard={!thresholdBusy}
        onCancel={() => !thresholdBusy && setThresholdOpen(false)}
        destroyOnHidden
        footer={(
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            {/* 恢复默认走二次确认；现值已等于默认值时没有可恢复的内容，置灰 */}
            <Button
              size="small"
              data-testid="clean-threshold-reset"
              disabled={thresholdBusy || thresholdIsDefault}
              onClick={confirmResetThresholds}
            >
              恢复默认
            </Button>
            <Space>
              <Button size="small" disabled={thresholdBusy} onClick={() => setThresholdOpen(false)}>取消</Button>
              <Button
                size="small"
                type="primary"
                loading={thresholdBusy}
                disabled={!!thresholdError}
                data-testid="clean-threshold-save"
                onClick={() => void saveThresholds(false)}
              >
                保存并重算
              </Button>
            </Space>
          </div>
        )}
      >
        <div data-testid="clean-threshold-modal" style={{ display: 'flex', flexDirection: 'column', gap: space.md, paddingTop: space.xs }}>
          <div style={{ fontSize: 12, color: color.mute }}>
            离均值差过大与环比异常按本币成交价判定，保存后立即重算全表异常。
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', rowGap: 12, columnGap: 12, alignItems: 'center', fontSize: 12 }}>
            {THRESHOLD_FIELDS.map((f, idx) => {
              // 动过的字段显示草稿（清空 = undefined → 输入框为空），其余显示服务端现值
              const touched = f.key in thresholdDraft;
              const stored = touched ? thresholdDraft[f.key] : cleanConfig[f.key];
              const bad = thresholdError?.field === f.key;
              const bounds = thresholdInputBounds(f);
              const label = thresholdFieldLabel(f);
              return (
                <div key={f.key} style={{ display: 'contents' }}>
                  {idx === 2 && (
                    <div style={{ gridColumn: '1 / -1', borderTop: `1px solid ${color.hairline}`, paddingTop: 8, fontSize: 11, color: color.mute }}>
                      其它检测阈值（按本币判定）
                    </div>
                  )}
                  <div>
                    <div style={{ fontWeight: 500, color: color.ink }}>{label}</div>
                    <div style={{ fontSize: 11, color: color.mute }}>
                      {f.hint}（默认 <span className="tnum">{thresholdText(f, cleanDefaults[f.key])}</span>）
                    </div>
                  </div>
                  <InputNumber
                    size="small"
                    aria-label={label}
                    data-testid={f.testId}
                    min={bounds.min}
                    max={bounds.max}
                    step={bounds.step}
                    precision={f.precision}
                    addonAfter={f.unit}
                    status={bad ? 'error' : undefined}
                    style={{ width: '100%', fontFamily: font.family, fontVariantNumeric: 'tabular-nums' }}
                    value={stored == null ? undefined : thresholdDisplayValue(f, stored)}
                    onChange={(v) => setThresholdDraft((d) => ({ ...d, [f.key]: v == null ? undefined : thresholdStoredValue(f, v) }))}
                  />
                </div>
              );
            })}
          </div>
          {/* 校验提示（清空 / 越界 / 上限不大于下限）：有提示时保存按钮置灰 */}
          {thresholdError && (
            <div role="alert" data-testid="clean-threshold-error" style={{ fontSize: 12, color: color.error }}>
              {formatThresholdDisplayText(thresholdError.text)}
            </div>
          )}
        </div>
      </Modal>
      {/* 快捷建档确认弹窗：价格明细行内录入新品牌 / 新型号 / 新国家 / 新平台时，保存自动弹出，一次确认连带建档 */}
      <Modal
        open={Boolean(quickConfirmNew?.open)}
        title="检测到新资料，确认后一并建档并保存"
        width={580}
        okText="确认新增并保存入库"
        cancelText="取消"
        confirmLoading={draft.saving}
        okButtonProps={{ 'data-testid': 'price-quick-confirm-submit' } as Record<string, string>}
        onCancel={() => setQuickConfirmNew((prev) => (prev ? { ...prev, open: false } : null))}
        onOk={() => void submitQuickConfirmNew()}
      >
        {quickConfirmNew && (
          <div data-testid="price-quick-confirm-modal" style={{ display: 'flex', flexDirection: 'column', gap: space.md, paddingTop: space.xs }}>
            <div style={{ fontSize: adminFont.note, color: color.mute }}>
              不需要跳转去产品覆盖或国家页提前建档——在此确认新资料与所属系列后，系统将一次原子建档并写入价格明细。
            </div>
            {quickConfirmNew.models.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontSize: adminFont.body, fontWeight: 600, color: color.ink }}>
                  新增产品（{formatInt(quickConfirmNew.models.length)} 款 · 选择或输入所属系列）
                </div>
                {quickConfirmNew.models.map((m, idx) => (
                  <div
                    key={m.key}
                    data-testid="price-quick-confirm-model"
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '6px 10px',
                      borderRadius: radius.control,
                      background: color.canvasSoft,
                      border: `1px solid ${color.hairline}`,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 500, color: color.ink }}>
                        {m.industry ? `${m.industry} · ` : ''}
                        {brandLabelOf(m.brand)} {m.model}
                      </span>
                      {m.isNewBrand && <StatusTag tone="new">新品牌</StatusTag>}
                    </div>
                    <CanonicalSeriesSelect
                      value={m.series}
                      industry={m.industry}
                      brand={m.brand}
                      inputTestId={`price-quick-series-${idx}`}
                      ariaLabel={`选择系列 ${m.model}`}
                      placeholder="选择或输入系列（留空 = 不指定系列）"
                      onChange={(next) =>
                        setQuickConfirmNew((prev) =>
                          prev
                            ? {
                                ...prev,
                                models: prev.models.map((item) => (item.key === m.key ? { ...item, series: next } : item)),
                              }
                            : null,
                        )
                      }
                      style={{ width: 204 }}
                    />
                  </div>
                ))}
              </div>
            )}
            {quickConfirmNew.countries.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontSize: adminFont.body, fontWeight: 600, color: color.ink }}>
                  新增国家（{formatInt(quickConfirmNew.countries.length)} 个 · 补全国家名与币种）
                </div>
                {quickConfirmNew.countries.map((c) => (
                  <div
                    key={c.code}
                    data-testid="price-quick-confirm-country"
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      gap: 8,
                      padding: '6px 10px',
                      borderRadius: radius.control,
                      background: color.canvasSoft,
                      border: `1px solid ${color.hairline}`,
                    }}
                  >
                    <StatusTag tone="new">{c.code}</StatusTag>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <span style={{ fontSize: adminFont.note, color: color.body }}>
                        国家名 <span style={{ color: color.error }}>*</span>
                      </span>
                      <Input
                        size="small"
                        value={c.name}
                        placeholder="国家名（必填）"
                        aria-label={`新增国家名 ${c.code}`}
                        style={{ width: 130 }}
                        onChange={(e) => {
                          const val = e.target.value;
                          setQuickConfirmNew((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  countries: prev.countries.map((item) => (item.code === c.code ? { ...item, name: val } : item)),
                                }
                              : null,
                          );
                        }}
                      />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <span style={{ fontSize: adminFont.note, color: color.body }}>区域（选填）</span>
                      <Select
                        size="small"
                        allowClear
                        popupMatchSelectWidth={false}
                        value={c.region || undefined}
                        options={regionSelectOptions()}
                        placeholder="选择区域"
                        aria-label={`新增区域 ${c.code}`}
                        style={{ width: 116 }}
                        onChange={(val) => {
                          const nextVal = String(val ?? '');
                          setQuickConfirmNew((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  countries: prev.countries.map((item) => (item.code === c.code ? { ...item, region: nextVal } : item)),
                                }
                              : null,
                          );
                        }}
                      />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <span style={{ fontSize: adminFont.note, color: color.body }}>
                        币种 <span style={{ color: color.error }}>*</span>
                      </span>
                      <Input
                        size="small"
                        value={c.currency}
                        placeholder="币种（如 COP）"
                        aria-label={`新增币种 ${c.code}`}
                        style={{ width: 116 }}
                        onChange={(e) => {
                          const val = e.target.value;
                          setQuickConfirmNew((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  countries: prev.countries.map((item) => (item.code === c.code ? { ...item, currency: val } : item)),
                                }
                              : null,
                          );
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
            {quickConfirmNew.platforms.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: adminFont.body, fontWeight: 600, color: color.ink }}>
                  新增平台（{formatInt(quickConfirmNew.platforms.length)} 个 · 确认后自动登记）
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {quickConfirmNew.platforms.map((pf) => (
                    <StatusTag key={pf.key} tone="new">
                      {pf.country ? `${countryNameOf(pf.country) || pf.country} · ` : ''}
                      {pf.platform}
                    </StatusTag>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>
      {/* 引导式单条价格新增弹窗 */}
      {addModalState && (
        <PriceAddModal
          sourceRow={addModalState.sourceRow}
          filters={filters}
          inheritedIndustry={inheritedIndustry}
          loadedRows={draft.rows}
          onClose={() => setAddModalState(null)}
          onAddDraft={(row) => {
            const k = draft.add(row, addModalState.afterKey);
            setSelectedKey(k);
            message.success('已加入草稿，可继续编辑后点「保存」入库');
          }}
          onSavedDirect={async () => {
            await afterMutation();
          }}
        />
      )}
    </AdminProvider>
  );
}
