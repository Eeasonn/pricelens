// ============================================================
// 数据管理台取数层（2026-12-01 B）：管理台所有读写都经这里。
//  · 服务器模式：fetch /api/tables* /api/backups* /api/clean-check*（credentials:'same-origin'，
//    会话 Cookie 由服务端校验；401 → 清本地会话回登录页）。
//  · 静态模式（GitHub Pages）：只读——表从内置 tables_static_gzip.b64.txt 懒加载（按需 import()，
//    不进首屏）；价格主表由事实行 + 维表还原。所有写函数在静态模式直接抛错（界面上本来就不给入口）。
// 保存成功后 refreshPack()：重取 /api/pack → applyDataPack（广播 CONFIG_CHANGED_EVENT，aggregate 等缓存失效）
// → 同步看门狗基线（不触发整页刷新）。
// 系统里只有通用规则：不按具体型号 / 品牌 / 国家分支。
// ============================================================
import { productConfig } from '../dataModel/productConfig';
import { applyDataPack, dimChannel, dimDefaultPresentation, dimProduct, dimRegion, factPriceWeekly } from './index';
import { currentPackScopeEpoch, getLoadedPackScope, setLoadedPackScope, type PackScope } from './packScope';
import { consumeServerPackEtag, fetchServerPackWhenReady, fetchWithTimeout, isAbortError, isServiceMode, setWatchedPackBaseline } from './serviceMode';
import * as authSession from '../auth/session';
import { clearAuthSession } from '../auth/session';
import { INDUSTRY_LABELS } from '../dataModel/scope';
import { CONFIG_CHANGED_EVENT } from '../state/lplKeys';

export const DISPLAY_PRICE_TABLE = '看板价格表' as const;
export const ADMIN_TABLES = [
  '看板价格表',
  '价格主表',
  '销量表',
  '对标表',
  '大促表',
  '档位阶梯',
  '时间匹配',
  '产品树',
  '链接运营表',
  '国家默认平台',
  '国家产业默认呈现',
  '对比品牌配置',
  '补采任务',
] as const;
export type AdminTable = (typeof ADMIN_TABLES)[number];

export type TableRow = Record<string, string>;

export interface QueryParams {
  /** 列 = 值（精确匹配） */
  filters?: Record<string, string>;
  /** 全文（任一列包含，大小写不敏感） */
  q?: string;
  sort?: string;
  desc?: boolean;
  offset?: number;
  limit?: number;
  /** 周区间（含两端，2026W19 形态；只对带「周」列的表生效） */
  weekFrom?: string;
  weekTo?: string;
}

export interface QueryResult {
  tablesVersion?: string | null;
  total: number;
  rows: TableRow[];
  columns: string[];
}

export type RowStatus = 'update' | 'new' | 'unchanged' | 'error';

export interface RowResult {
  line: number | null;
  rowId: string;
  status: RowStatus;
  reasons: string[];
  suggestions: string[];
  /** 与 suggestions 一一对应：建议值要替换到哪一列（服务器 2026-12-01 起提供；缺省 = 未知） */
  suggestFields?: string[];
}

export interface Summary {
  update: number;
  new: number;
  unchanged: number;
  error: number;
}

export interface WriteSideEffects {
  addedTreeRows: number;
  addedModels: string[];
  addedCountries: string[];
  addedWeeks: string[];
}

export interface WriteResult {
  tablesVersion?: string | null;
  results: RowResult[];
  summary: Summary;
  backupId: string | null;
  deleted?: number;
  autoPublished?: boolean;
  sideEffects?: WriteSideEffects;
}

export interface BackupInfo {
  id: string;
  reason: string;
  operator: string;
  time: string;
  tables: Record<string, number>;
}

export interface CleanIssue {
  id: string;
  kind: CleanKind;
  kindLabel: string;
  key: string[];
  rowIds: string[];
  detail: string;
}

export type CleanKind = 'outlier' | 'mom' | 'cross_platform' | 'version_diff' | 'gap' | 'rrp_ratio' | 'single_week';

export interface CleanConfig {
  outlier_factor: number;
  mom_ratio: number;
  cross_platform_ratio: number;
  version_diff_ratio: number;
  rrp_ratio_low: number;
  rrp_ratio_high: number;
}

export const DEFAULT_CLEAN_CONFIG: CleanConfig = {
  outlier_factor: 1.8,
  mom_ratio: 0.2,
  cross_platform_ratio: 0.25,
  version_diff_ratio: 0.25,
  rrp_ratio_low: 1.0,
  rrp_ratio_high: 2.0,
};

export interface CleanLogEntry {
  时间: string;
  操作者: string;
  问题ID: string;
  类型: string;
  动作: string;
  行ID: string;
  改动: string;
  备注: string;
}

export type AdjudicationQueueKind =
  | 'spread'
  | 'same_price'
  | 'mom'
  | 'cross_platform'
  | 'outlier'
  | 'rrp_ratio'
  | 'single_week'
  | 'version_diff'
  | 'gap';

export interface AdjudicationStats {
  totalRows: number;
  totalGroups: number;
  multiGroups: number;
  spreadGroups: number;
  samePriceGroups: number;
  adoptedGroups: number;
  gapIssues: number;
  suppressedHistoricalSingle?: number;
}

export interface AdjudicationQueueItem {
  id: string;
  week: string;
  cc: string;
  countryName: string;
  industry: string;
  brand: string;
  model: string;
  displayName: string;
  config: string;
  platform: string;
  currency: string;
  candidateCount: number;
  pricedCount: number;
  minPrice: number | null;
  maxPrice: number | null;
  spreadPct: number;
  isMulti: boolean;
  isSamePrice: boolean;
  hasSpread: boolean;
  hasAdopted: boolean;
  adoptedRowId: string;
  pickedRowId: string;
  rulePickedRowId: string;
  normalCandidateRowId?: string;
  normalCandidatePrice?: number | null;
  normalCandidateLabel?: string;
  smoothOptimalRowId?: string;
  smoothCandidateRowId?: string;
  smoothCandidatePrice?: number | null;
  smoothCandidateColor?: string;
  smoothCandidateReason?: string;
  colorDivergent?: boolean;
  isLatestWeek?: boolean;
  isHistoricalSingle?: boolean;
  baselinePrice?: number | null;
  momDeltaPct?: number | null;
  obviousMomOutlier?: boolean;
  anomalyKinds: CleanKind[];
  anomalyLabels: string[];
  groupFilters: Record<string, string>;
}

export interface AdjudicationQueueResult {
  stats: AdjudicationStats;
  queueCounts: Record<AdjudicationQueueKind, number>;
  queue: AdjudicationQueueKind;
  total: number;
  switchableTotal?: number;
  switchableGroupIds?: string[];
  obviousMomTotal?: number;
  items: AdjudicationQueueItem[];
  tablesVersion?: string | null;
}

export interface AdjudicationCandidate {
  ordinal: number;
  rowId: string;
  color: string;
  store: string;
  crawledAt: string;
  version: string;
  note: string;
  price: number | null;
  rrp: number | null;
  priceUsd: number | null;
  currency: string;
  bundle: boolean;
  trusted: boolean;
  isPicked: boolean;
  isRulePicked: boolean;
  isNormalRecommended?: boolean;
  isSmoothRecommended?: boolean;
  isImplausiblyLow?: boolean;
  diffFromMinPct: number | null;
  url: string;
  screenshot: string;
  seriesKey: string;
  row: TableRow;
}

export interface AdjudicationDetailResult {
  group: AdjudicationQueueItem;
  candidates: AdjudicationCandidate[];
  history: {
    weeks: string[];
    currentWeek: string;
    series: { key: string; label: string; points: { week: string; price: number | null; rowId: string }[] }[];
    otherPlatforms: { platform: string; price: number }[];
  };
  issues: CleanIssue[];
  tablesVersion?: string | null;
}

/** 当前前端认知的最新服务端表版本（If-Match 乐观并发锁用） */
let knownTablesVersion: string | null = null;
function currentExpectedVersion(): string | null {
  return knownTablesVersion;
}
export function noteTablesVersion(ver: unknown): void {
  if (typeof ver !== 'string') return;
  const trimmed = ver.replace(/^W\//, '').replace(/^"|"$/g, '').trim();
  if (trimmed) knownTablesVersion = trimmed;
}
export function ifMatchHeaders(version?: string | null): Record<string, string> {
  return ifMatchHeader(version || undefined);
}

/** 接口错误：status = HTTP 状态；results = 逐行校验结果（写入被拒时） */
export class AdminApiError extends Error {
  status: number;
  results: RowResult[];
  summary: Summary | null;
  code?: string;
  currentVersion?: string;
  meta?: Record<string, unknown>;
  constructor(
    status: number,
    message: string,
    results: RowResult[] = [],
    summary: Summary | null = null,
    code?: string,
    currentVersion?: string,
    meta?: Record<string, unknown>,
  ) {
    super(message);
    this.status = status;
    this.results = results;
    this.summary = summary;
    this.code = code;
    this.currentVersion = currentVersion;
    this.meta = meta;
  }
}

/** 接口错误 → 给人看的一句话（2026-12-04 审计 C-05）：写入被拒时服务端会在 results 里带逐行原因
 *  （「行键与表内 P0001234 重复」「必填列「平台」为空」…），此前多数调用点只取 e.message，
 *  用户只看到「有不通过的行，整批未库」，不知道错在哪一列。 */
export function apiErrorText(e: unknown, maxRows = 4): string {
  if (e instanceof AdminApiError && e.status === 409 && e.code === 'version_conflict') {
    return '数据已被其他同事更新，请刷新页面或重新打开该条后重试';
  }
  const base = e instanceof Error ? e.message : String(e);
  const bad = (e instanceof AdminApiError ? e.results : []).filter((r) => r.status === 'error' && r.reasons.length > 0);
  if (!bad.length) return base;
  const where = (r: RowResult): string => (r.rowId ? `${r.rowId}（第 ${r.line ?? '?'} 行）` : `第 ${r.line ?? '?'} 行`);
  const parts = bad.slice(0, maxRows).map((r) => `${where(r)}：${r.reasons.join('；')}`);
  if (bad.length > maxRows) parts.push(`另有 ${bad.length - maxRows} 行未通过`);
  return `${base.replace(/[。.]$/, '')}：${parts.join('；')}`;
}

const enc = encodeURIComponent;

function queryString(p: QueryParams = {}, extra: Record<string, string> = {}): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(p.filters ?? {})) if (v !== '' && v != null) parts.push(`${enc(k)}=${enc(v)}`);
  if (p.q) parts.push(`q=${enc(p.q)}`);
  if (p.sort) parts.push(`sort=${enc(p.sort)}`);
  if (p.desc) parts.push('desc=1');
  if (p.offset) parts.push(`offset=${p.offset}`);
  if (p.limit) parts.push(`limit=${p.limit}`);
  if (p.weekFrom) parts.push(`weekFrom=${enc(p.weekFrom)}`);
  if (p.weekTo) parts.push(`weekTo=${enc(p.weekTo)}`);
  for (const [k, v] of Object.entries(extra)) parts.push(`${enc(k)}=${enc(v)}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

/** 普通接口的超时（2026-12-04 审计修复 E-34）；导出下载 / 重取数据包 / 整表导入各自放宽，见调用处 */
const CALL_TIMEOUT_MS = 30_000;
const SLOW_TIMEOUT_MS = 180_000;
const TIMEOUT_TEXT = '服务器响应超时，请稍后重试';

async function call<T>(path: string, init: RequestInit = {}, timeoutMs: number = CALL_TIMEOUT_MS): Promise<T> {
  let res: Response;
  try {
    res = await fetchWithTimeout(path, timeoutMs, { credentials: 'same-origin', ...init });
  } catch (e) {
    throw new AdminApiError(0, isAbortError(e) ? TIMEOUT_TEXT : '无法连接服务器');
  }
  if (res.status !== 409) noteTablesVersion(res.headers?.get?.('ETag'));
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (res.status === 401) {
    clearAuthSession('session_expired'); // 会话失效：回登录页
    throw new AdminApiError(401, '登录已失效，请重新登录');
  }
  if (!res.ok) {
    if (res.status === 403 && typeof authSession.recheckServerSession === 'function') {
      void authSession.recheckServerSession();
    }
    const b = (body ?? {}) as Record<string, unknown> & { error?: string; results?: RowResult[]; summary?: Summary; code?: string; currentVersion?: string };
    if (res.status !== 409 && b.currentVersion) noteTablesVersion(b.currentVersion);
    throw new AdminApiError(res.status, b.error ?? `请求失败（${res.status}）`, b.results ?? [], b.summary ?? null, b.code, b.currentVersion, b);
  }
  if (body && typeof body === 'object') {
    const rec = body as { tablesVersion?: unknown };
    if (rec.tablesVersion !== undefined) noteTablesVersion(rec.tablesVersion);
  }
  return body as T;
}

const json = (payload: unknown, extraHeaders?: Record<string, string>): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(extraHeaders ?? {}) },
  body: JSON.stringify(payload),
});

function ifMatchHeader(expectedVersion?: string | null): Record<string, string> {
  if (expectedVersion === null) return {};
  const v = expectedVersion ?? currentExpectedVersion();
  return v ? { 'If-Match': `"${v}"` } : {};
}

function requireServer(): void {
  if (!isServiceMode()) throw new AdminApiError(0, '静态只读版不能修改数据');
}

// ---------------- 读 ----------------

// 运营台的两张任务表只用于查询关联记录，不加入管理台的通用编辑和导入列表。
export type QueryTableName = AdminTable | '采后确认表' | '产品提议表';

export async function queryTable(table: QueryTableName, params: QueryParams = {}): Promise<QueryResult> {
  if (!isServiceMode()) {
    if (table === '采后确认表' || table === '产品提议表') throw new AdminApiError(0, '运营记录需要连接服务器查询');
    return queryStatic(table, params);
  }
  return call<QueryResult>(`/api/tables/${enc(table)}${queryString({ ...params, limit: params.limit ?? 100 })}`);
}

/** 整表读取的快照标识（2026-12-04 审计 C-31 前端半）：数据包版本（9 张表内容的哈希，写入后重打包才变）
 *  + 目标表行数。「补采任务」「链接运营表」不参与数据包版本，只能靠行数发现增删。
 *  读不到（接口失败 / 旧服务端）= null：不做比对，退回原来的行为；401 原样抛出（会话失效回登录页）。 */
async function fetchSnapshotStamp(table: AdminTable): Promise<string | null> {
  try {
    const r = await call<{ tables?: { name: string; rows: number }[]; tablesVersion?: string | null; meta?: { tablesVersion?: string | null } }>('/api/tables');
    return JSON.stringify({ v: r.tablesVersion ?? r.meta?.tablesVersion ?? null, n: r.tables?.find((t) => t.name === table)?.rows ?? null });
  } catch (e) {
    if (e instanceof AdminApiError && e.status === 401) throw e;
    return null;
  }
}

/** 整表读取：对标 / 大促 / 链接运营 / 产品树这类千行级表用（分页 5000 拉齐）。
 *  一致性（2026-12-04 审计 C-31）：此前按 offset = 已取行数逐页拉、不带任何快照标识，期间有人写入会重复或漏行，
 *  调用方拿到的是撕裂的快照。现在——
 *  · 翻页前后各读一次快照标识，不一致 = 期间有写入，整体重读（最多 3 轮；仍不一致就报错让用户重试，不返回撕裂的结果）；
 *  · 不替调用方决定顺序（时间匹配 / 国家默认平台这些表在文件里是按业务顺序排的，强行按行ID 排会变成插入顺序）；
 *    服务端的写入只在末尾追加或原地改，不会中间插入，再按行ID 去重兜住「删除后前移」造成的重复行。
 *  彻底的解法（一次性导出全表的接口、或每页响应带版本号）在服务端，见修复日志。 */
export async function fetchAllRows(table: AdminTable, params: Omit<QueryParams, 'offset' | 'limit'> = {}): Promise<QueryResult> {
  if (!isServiceMode()) {
    // 静态只读版没有并发写入：一次拿全（此前经 queryTable 的默认分页，只拿到前 5000 行）
    return applyQuery(await staticRows(table), { ...params, limit: Number.MAX_SAFE_INTEGER });
  }
  const base = { ...params, limit: FETCH_PAGE };
  for (let round = 1; ; round += 1) {
    const before = await fetchSnapshotStamp(table);
    const first = await queryTable(table, { ...base, offset: 0 });
    const seen = new Set<string>();
    const rows: TableRow[] = [];
    const take = (page: TableRow[]): void => {
      for (const r of page) {
        const id = r['行ID'] ?? '';
        if (id && seen.has(id)) continue; // 分页期间有删除、后面的行前移：同一行会在两页里各出现一次
        if (id) seen.add(id);
        rows.push(r);
      }
    };
    take(first.rows);
    let got = first.rows.length;
    let mixedVersions = false;
    while (got < first.total) {
      const next = await queryTable(table, { ...base, offset: got });
      if (first.tablesVersion && first.tablesVersion !== next.tablesVersion) {
        mixedVersions = true;
        break;
      }
      if (!next.rows.length) break;
      take(next.rows);
      got += next.rows.length;
    }
    const after = await fetchSnapshotStamp(table);
    if (!mixedVersions && (before == null || after == null || before === after)) {
      return { ...first, rows };
    }
    if (round >= FETCH_MAX_ROUNDS) throw new AdminApiError(0, '读取期间数据有改动，请重试');
  }
}
const FETCH_PAGE = 5000;
const FETCH_MAX_ROUNDS = 3;

/** 导出下载（2026-12-04 审计 C-17）：此前导出入口直接把接口地址写进 <a href>——会话失效时
 *  当前页签会整页跳到一段 JSON（管理台连同未保存的输入一起丢），服务端 5xx 时下载到打不开的文件，
 *  两种都没有任何提示。现在统一 fetch（带登录态）：失败与其它请求同样抛 AdminApiError
 *  （401 清会话回登录页），成功才用 blob 触发下载；文件名取响应头，取不到用 fallbackName。 */
export async function downloadExport(url: string, fallbackName = '导出'): Promise<string> {
  let res: Response;
  try {
    // 价格主表整表导出（近十万行）服务端要现打包：放宽到 3 分钟
    res = await fetchWithTimeout(url, SLOW_TIMEOUT_MS, { credentials: 'same-origin' });
  } catch (e) {
    throw new AdminApiError(0, isAbortError(e) ? TIMEOUT_TEXT : '无法连接服务器');
  }
  if (!res.ok) {
    let body: { error?: string } | null = null;
    try {
      body = (await res.json()) as { error?: string };
    } catch {
      body = null;
    }
    if (res.status === 401) clearAuthSession('session_expired');
    if (res.status === 403 && typeof authSession.recheckServerSession === 'function') {
      void authSession.recheckServerSession();
    }
    throw new AdminApiError(res.status, body?.error ?? `导出失败（${res.status}）`);
  }
  const blob = await res.blob();
  const cd = res.headers.get('Content-Disposition') ?? '';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  const plain = /filename="?([^";]+)"?/i.exec(cd);
  let name = fallbackName;
  if (star) {
    try {
      name = decodeURIComponent(star[1]);
    } catch {
      name = fallbackName;
    }
  } else if (plain && plain[1] !== 'table.xlsx' && plain[1] !== 'table.csv') name = plain[1];
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 1000);
  return name;
}

/** 导出地址（xlsx / csv 模板）；filtered = 只导出当前筛选结果 */
export function exportUrl(table: AdminTable, format: 'xlsx' | 'csv', filtered?: QueryParams): string {
  const extra: Record<string, string> = { format };
  if (filtered) extra.filtered = '1';
  const p = filtered ? { ...filtered, offset: undefined, limit: undefined } : {};
  return `/api/tables/${enc(table)}/export${queryString(p, extra)}`;
}

// ---------------- 写 ----------------

export interface WriteRowsOptions {
  patch?: boolean;
  expectedVersion?: string | null;
}

export async function writeRows(
  table: AdminTable,
  upserts: TableRow[],
  deletes: string[],
  reason: string,
  opts?: WriteRowsOptions,
): Promise<WriteResult> {
  requireServer();
  const payload = opts?.patch ? { upserts, deletes, reason, patch: true } : { upserts, deletes, reason };
  return call<WriteResult>(`/api/tables/${enc(table)}/rows`, json(payload, ifMatchHeader(opts?.expectedVersion)), SLOW_TIMEOUT_MS);
}

export interface ClearTableResult {
  cleared: number;
  backupId: string | null;
  tablesVersion: string;
  packVersion: string | null;
  autoPublished?: boolean;
  packError: string | null;
}

/** 清空整张表数据（保留表头，清空前服务端自动备份，可在「备份恢复」一键还原） */
export async function clearTable(
  table: AdminTable,
  reason = `清空全表-${table}`,
  expectedVersion?: string | null,
): Promise<ClearTableResult> {
  requireServer();
  return call<ClearTableResult>(`/api/tables/${enc(table)}/clear`, json({ reason }, ifMatchHeader(expectedVersion)), SLOW_TIMEOUT_MS);
}

export interface ImportOptions {
  mode: 'upsert' | 'replace_scope' | 'replace';
  dryRun: boolean;
  partial?: boolean;
  /** dryRun 时回传解析后的行（一键替换建议值后重交用） */
  echo?: boolean;
}

export interface EntityCheckCountrySuggestion {
  code: string;
  name: string;
  score: number;
}

export interface EntityCheckCountry {
  code: string;
  rawName: string;
  currency: string;
  rowCount: number;
  sampleLines: number[];
  suggestions: EntityCheckCountrySuggestion[];
}

export interface EntityCheckSimilarCandidate {
  brand: string;
  model: string;
  marketingName: string;
  series: string;
  matchType: 'exact_nk' | 'brand_case' | 'marketing_name' | 'fuzzy' | 'cross_brand';
  score: number;
  isGenerationSibling?: boolean;
  isCrossBrand?: boolean;
  hint?: string;
  diffDetail?: string;
}

export interface EntityCheckSimilarProduct {
  industry: string;
  brand: string;
  rawModel: string;
  suggestedSeries?: string;
  rowCount: number;
  sampleLines: number[];
  candidates: EntityCheckSimilarCandidate[];
}

export interface EntityCheckNewBrand {
  industry: string;
  brand: string;
  models: string[];
  rowCount: number;
  sampleLines: number[];
  confirmed?: boolean;
}

export interface EntityCheckNewProduct {
  industry: string;
  brand: string;
  model: string;
  series?: string;
  suggestedSeries?: string;
  rowCount: number;
  sampleLines: number[];
  confirmed?: boolean;
}

export interface EntityCheckNewPlatform {
  country: string;
  platform: string;
  rowCount: number;
  confirmed?: boolean;
}

export interface EntityCheckNewConfigOption {
  cfg1: string;
  cfg2: string;
  cfg3: string;
  cfg4: string;
  cfg5?: string;
  label: string;
}

export interface EntityCheckNewConfig {
  industry: string;
  brand: string;
  model: string;
  cfg1: string;
  cfg2: string;
  cfg3: string;
  cfg4: string;
  cfg5?: string;
  cfgLabel: string;
  series?: string;
  existingConfigs: EntityCheckNewConfigOption[];
  confirmed?: boolean;
  rowCount: number;
  sampleLines: number[];
}

export interface EntityCheckNewWeek {
  week: string;
  rowCount: number;
}

export interface EntityCheckFullSpecOption {
  spec: string[];
  label: string;
}

export interface EntityCheckNewFullSpec {
  industry: string;
  brand: string;
  model: string;
  fullSpec: string[];
  specLabel: string;
  suspectedReason: string;
  isSuspectedDrift: boolean;
  existingFullSpecs: EntityCheckFullSpecOption[];
  rowCount: number;
  sampleLines: number[];
}

export interface EntityCheckMissingActiveSpec {
  cc: string;
  industry: string;
  brand: string;
  model: string;
  hasDriftReplacement: boolean;
  missingSpecs: EntityCheckFullSpecOption[];
  incomingSpecs: EntityCheckFullSpecOption[];
}

export interface EntityCheckResult {
  newCountries: EntityCheckCountry[];
  newBrands?: EntityCheckNewBrand[];
  similarProducts: EntityCheckSimilarProduct[];
  newProducts: EntityCheckNewProduct[];
  newConfigs?: EntityCheckNewConfig[];
  newFullSpecs?: EntityCheckNewFullSpec[];
  missingActiveSpecs?: EntityCheckMissingActiveSpec[];
  newPlatforms: EntityCheckNewPlatform[];
  newWeeks?: EntityCheckNewWeek[];
  seriesOptionsByKey?: Record<string, string[]>;
  summary: {
    totalRows: number;
    newCountryCount: number;
    newBrandCount?: number;
    newProductCount: number;
    similarProductCount: number;
    newConfigCount?: number;
    newFullSpecCount?: number;
    missingActiveSpecCount?: number;
    newPlatformCount: number;
    newWeekCount?: number;
  };
}

export type PriceUploadFormatKind = 'raw_full_table' | 'raw_standard' | 'display' | 'unknown';

export interface PriceUploadFormatResult {
  kind: PriceUploadFormatKind;
  sheet: string | null;
  matchedColumns: string[];
  columns: string[];
  targetTable: '价格主表' | '看板价格表' | null;
}

export interface RawCommitPreview {
  workRows: number;
  dashboardRows: number;
  collapsedVersions: number;
  invalidSkipped: number;
  trustedUsedCount: number;
  displayRowsBefore: number;
  willInsert: number;
  willUpdate: number;
  protectedManual?: number;
  unchanged: number;
  willKeepUntouched: number;
  willRemoveOnReplace: number;
}

export interface RawCommitStatus {
  rawRows: number;
  displayRows: number;
  hasPendingRawCommit: boolean;
  preview: RawCommitPreview;
  tablesVersion: string | null;
}

export interface CommitRawResult {
  ok: boolean;
  mode: 'upsert' | 'replace';
  changed: boolean;
  backupId: string | null;
  inserted: number;
  updated: number;
  unchanged: number;
  removed: number;
  displayRows: number;
  tablesVersion?: string | null;
  packVersion?: string | null;
}

export interface ImportReviewBatch {
  batchId: string;
  createdAt: string;
  operator: string;
  sheet?: string;
  summary?: Summary;
  skippedCount?: number;
  droppedReview?: number;
  entityCheck?: EntityCheckResult;
}

export interface SyncLinksResult {
  created: number;
  updated: number;
  preservedManual: number;
  changed: number;
  total: number;
  backupId: string | null;
  tablesVersion?: string | null;
}

export interface ImportScopeCoverage {
  fileCountries?: string[];
  existingCountries?: string[];
  untouchedCountries?: string[];
  fileIndustries?: string[];
  existingIndustries?: string[];
  untouchedIndustries?: string[];
  isPartialScope?: boolean;
}

export interface ImportResult extends WriteResult {
  dryRun?: boolean;
  rows?: number;
  columns?: string[];
  /** 校验结果回显的行原始内容（line = 文件行号，表头为第 1 行） */
  parsedRows?: { line: number; row: TableRow }[];
  /** 实体与维表影响核对摘要（dryRun=1 时由服务端附带） */
  entityCheck?: EntityCheckResult;
  /** 上传文件相对现有表的国家×产业范围覆盖诊断（可选，前端亦有兜底推断） */
  scopeCoverage?: ImportScopeCoverage;
  tablesVersion?: string | null;
}

export interface RawNewCountryDecl {
  code: string;
  name: string;
  region?: string;
  currency: string;
}

export interface RawCleanDecisions {
  modelMap?: Record<string, { brand?: string; model: string }>;
  countryMap?: Record<string, { code: string; name?: string; region?: string; currency?: string }>;
  newCountries?: Record<string, RawNewCountryDecl>;
  seriesMap?: Record<string, string>;
  confirmedNewProducts?: string[];
  confirmedNewPlatforms?: string[];
  confirmedNewConfigs?: string[];
}

const SIGNED_NUM_CSV_RE = /^[+-]?[0-9]+(?:\.[0-9]+)?$/;

/** 行 → csv 字节（utf-8 BOM；重交校验用，服务器按魔数识别 csv；excelSafe 选项防公式注入） */
export function rowsToCsv(columns: string[], rows: TableRow[], options?: { excelSafe?: boolean }): Blob {
  const safeVal = (v: string): string => {
    if (!options?.excelSafe || !v) return v;
    if (SIGNED_NUM_CSV_RE.test(v.trim())) return v;
    return /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  };
  const cell = (v: string): string => {
    const s = safeVal(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map(cell).join(','), ...rows.map((r) => columns.map((c) => cell(r[c] ?? '')).join(','))];
  return new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv' });
}

export async function importFile(table: AdminTable, body: Blob | ArrayBuffer | Uint8Array, opts: ImportOptions): Promise<ImportResult> {
  requireServer();
  const qs = `?mode=${opts.mode}&dryRun=${opts.dryRun ? 1 : 0}&partial=${opts.partial ? 1 : 0}${opts.echo ? '&echo=1' : ''}`;
  // 整表导入服务端要逐行校验：放宽到 3 分钟
  return call<ImportResult>(`/api/tables/${enc(table)}/import${qs}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', ...(opts.dryRun ? {} : ifMatchHeader()) },
    body: body as BodyInit,
  }, SLOW_TIMEOUT_MS);
}

export async function detectPriceUploadFormat(body: Blob | ArrayBuffer | Uint8Array): Promise<PriceUploadFormatResult> {
  requireServer();
  return call<PriceUploadFormatResult>('/api/price/detect-format', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: body as BodyInit,
  }, SLOW_TIMEOUT_MS);
}

export async function fetchRawCommitStatus(): Promise<RawCommitStatus> {
  requireServer();
  return call<RawCommitStatus>('/api/price/raw-commit-status');
}

export async function commitRawToDisplay(mode: 'upsert' | 'replace' = 'upsert', expectedVersion?: string): Promise<CommitRawResult> {
  requireServer();
  return call<CommitRawResult>('/api/price/commit-raw', json({ mode }, ifMatchHeader(expectedVersion)), SLOW_TIMEOUT_MS);
}

export async function syncLinksFromPrices(opts?: { forceResetManual?: boolean }): Promise<SyncLinksResult> {
  requireServer();
  return call<SyncLinksResult>(
    '/api/links/sync',
    json({ forceResetManual: Boolean(opts?.forceResetManual) }, ifMatchHeader()),
    SLOW_TIMEOUT_MS,
  );
}

export async function fetchImportReviewBatches(): Promise<ImportReviewBatch[]> {
  if (!isServiceMode()) return [];
  const res = await call<{ batches: ImportReviewBatch[] }>('/api/import-review-batches');
  return res.batches ?? [];
}

export async function dismissImportReviewBatch(batchId: string): Promise<ImportReviewBatch[]> {
  requireServer();
  const res = await call<{ batches: ImportReviewBatch[] }>(`/api/import-review-batches/${enc(batchId)}/dismiss`, json({}));
  return res.batches ?? [];
}

export async function listBackups(): Promise<BackupInfo[]> {
  if (!isServiceMode()) return [];
  return (await call<{ backups: BackupInfo[] }>('/api/backups')).backups;
}

/** 各表当前行数（2026-12-04 审计 C-67：恢复备份的确认框里与快照行数对照）。
 *  读不到（接口失败 / 旧服务端）= null：确认框里不显示对照；401 原样抛出（会话失效回登录页）。 */
export async function listTableCounts(): Promise<Record<string, number> | null> {
  try {
    const r = await call<{ tables?: { name: string; rows: number }[] }>('/api/tables');
    return Object.fromEntries((r.tables ?? []).map((t) => [t.name, t.rows]));
  } catch (e) {
    if (e instanceof AdminApiError && e.status === 401) throw e;
    return null;
  }
}

export interface RestoreBackupResult {
  restored: string[];
  preRestoreBackupId: string;
  alsoPublished?: boolean;
  hasUnpublishedChanges?: boolean;
}

export async function restoreBackup(id: string, opts?: { alsoPublish?: boolean }): Promise<RestoreBackupResult> {
  requireServer();
  const init = opts?.alsoPublish !== undefined
    ? json({ alsoPublish: Boolean(opts.alsoPublish) }, ifMatchHeader())
    : { method: 'POST', headers: ifMatchHeader() };
  return call<RestoreBackupResult>(`/api/backups/${enc(id)}/restore`, init, SLOW_TIMEOUT_MS);
}

export async function fetchCleanCheck(
  kind: CleanKind | '',
  offset = 0,
  limit = 200,
  opts?: { hasRows?: boolean },
): Promise<{
  total: number;
  counts: Partial<Record<CleanKind, number>>;
  issues: CleanIssue[];
  config?: CleanConfig;
  defaults?: CleanConfig;
}> {
  if (!isServiceMode()) return { total: 0, counts: {}, issues: [], config: { ...DEFAULT_CLEAN_CONFIG }, defaults: { ...DEFAULT_CLEAN_CONFIG } };
  const params = new URLSearchParams({ offset: String(offset), limit: String(limit) });
  if (kind) params.set('kind', kind);
  if (opts?.hasRows) params.set('has_rows', '1');
  return call(`/api/clean-check?${params.toString()}`, {}, SLOW_TIMEOUT_MS);
}

export async function updateCleanConfig(
  body: { config?: Partial<CleanConfig>; reset?: boolean },
): Promise<{ ok: boolean; config: CleanConfig; defaults: CleanConfig; total: number; counts: Partial<Record<CleanKind, number>> }> {
  requireServer();
  return call('/api/clean-check/config', json(body), SLOW_TIMEOUT_MS);
}

export async function fetchCleanLog(): Promise<CleanLogEntry[]> {
  if (!isServiceMode()) return [];
  return (await call<{ log: CleanLogEntry[] }>('/api/clean-check/log')).log;
}

export async function resolveIssue(
  id: string,
  body: { action: 'edit' | 'delete' | 'ignore'; rowId?: string; changes?: TableRow; note?: string },
): Promise<{ ok: boolean; backupId: string | null }> {
  requireServer();
  return call(`/api/clean-check/${enc(id)}/resolve`, json(body, body.action === 'ignore' ? undefined : ifMatchHeader()), SLOW_TIMEOUT_MS);
}

/** 批量忽略异常（第六轮待办④）：一次请求忽略多条问题（服务器只算一遍全表异常）；备注必填 */
export async function ignoreIssuesBatch(ids: string[], note: string): Promise<{ ok: boolean; ignored: number; missing: string[] }> {
  requireServer();
  return call('/api/clean-check/batch-ignore', json({ ids, note }), SLOW_TIMEOUT_MS);
}

const EMPTY_ADJ_COUNTS: Record<AdjudicationQueueKind, number> = {
  spread: 0,
  same_price: 0,
  mom: 0,
  cross_platform: 0,
  outlier: 0,
  rrp_ratio: 0,
  single_week: 0,
  version_diff: 0,
  gap: 0,
};

export async function fetchAdjudicationQueue(params: {
  queue?: AdjudicationQueueKind;
  cc?: string;
  industry?: string;
  brand?: string;
  model?: string;
  platform?: string;
  q?: string;
  offset?: number;
  limit?: number;
  onlyObvious?: boolean;
} = {}): Promise<AdjudicationQueueResult> {
  if (!isServiceMode()) {
    return {
      stats: { totalRows: 0, totalGroups: 0, multiGroups: 0, spreadGroups: 0, samePriceGroups: 0, adoptedGroups: 0, gapIssues: 0 },
      queueCounts: { ...EMPTY_ADJ_COUNTS },
      queue: params.queue ?? 'spread',
      total: 0,
      items: [],
    };
  }
  const sp = new URLSearchParams();
  if (params.queue) sp.set('queue', params.queue);
  if (params.cc) sp.set('cc', params.cc);
  if (params.industry) sp.set('industry', params.industry);
  if (params.brand) sp.set('brand', params.brand);
  if (params.model) sp.set('model', params.model);
  if (params.platform) sp.set('platform', params.platform);
  if (params.q) sp.set('q', params.q);
  if (params.offset) sp.set('offset', String(params.offset));
  if (params.limit) sp.set('limit', String(params.limit));
  if (params.onlyObvious) sp.set('onlyObvious', '1');
  const qs = sp.toString();
  return call<AdjudicationQueueResult>(`/api/price-adjudication${qs ? `?${qs}` : ''}`, {}, SLOW_TIMEOUT_MS);
}

export async function fetchAdjudicationDetail(groupId: string): Promise<AdjudicationDetailResult> {
  requireServer();
  return call<AdjudicationDetailResult>(`/api/price-adjudication/${enc(groupId)}`, {}, SLOW_TIMEOUT_MS);
}

export interface SmoothAdoptPreviewItem {
  groupId: string;
  week: string;
  cc: string;
  countryName: string;
  industry: string;
  brand: string;
  model: string;
  displayName: string;
  config: string;
  platform: string;
  currency: string;
  currentRowId: string;
  currentPrice: number | null;
  currentColor: string;
  smoothRowId: string;
  smoothPrice: number | null;
  smoothColor: string;
  baselinePrice: number | null;
  deltaPct: number | null;
  reason: string;
  colorDivergent: boolean;
  anomalyLabels: string[];
}

export interface SmoothAdoptPreviewResult {
  totalMultiGroups: number;
  willChangeCount: number;
  alreadySmoothCount: number;
  colorDivergentCount: number;
  colorDivergentChangeCount: number;
  suppressedHistoricalSingle: number;
  groupIds: string[];
  previewItems: SmoothAdoptPreviewItem[];
  tablesVersion?: string | null;
}

export async function fetchSmoothAdoptPreview(params: {
  cc?: string;
  industry?: string;
  brand?: string;
  model?: string;
  platform?: string;
  q?: string;
  limit?: number;
} = {}): Promise<SmoothAdoptPreviewResult> {
  requireServer();
  const sp = new URLSearchParams();
  if (params.cc) sp.set('cc', params.cc);
  if (params.industry) sp.set('industry', params.industry);
  if (params.brand) sp.set('brand', params.brand);
  if (params.model) sp.set('model', params.model);
  if (params.platform) sp.set('platform', params.platform);
  if (params.q) sp.set('q', params.q);
  if (params.limit) sp.set('limit', String(params.limit));
  const qs = sp.toString();
  return call<SmoothAdoptPreviewResult>(`/api/price-adjudication/smooth-preview${qs ? `?${qs}` : ''}`, {}, SLOW_TIMEOUT_MS);
}

export interface BatchSwitchNormalResult {
  ok: boolean;
  switched: number;
  alreadyNormal: number;
  noNormalCandidate: number;
  switchedGroupIds: string[];
  restoreRows: TableRow[];
  backupId: string | null;
  tablesVersion?: string | null;
}

export async function batchSwitchNormalCandidates(groupIds: string[]): Promise<BatchSwitchNormalResult> {
  requireServer();
  return call<BatchSwitchNormalResult>('/api/price-adjudication/batch-switch-normal', json({ groupIds }, ifMatchHeader()), SLOW_TIMEOUT_MS);
}

export type BatchAdoptStrategy = 'smooth_coherent' | 'normal_first' | 'latest_date' | 'median_closest' | 'rule_lowest';

export interface BatchAdoptResult {
  ok: boolean;
  adopted: number;
  switchedNormal: number;
  alreadyAdopted: number;
  skipped: number;
  adoptedGroupIds: string[];
  restoreRows: TableRow[];
  backupId: string | null;
  tablesVersion?: string | null;
}

export async function batchAdoptCandidates(
  groupIds: string[],
  strategy: BatchAdoptStrategy = 'smooth_coherent',
): Promise<BatchAdoptResult> {
  requireServer();
  return call<BatchAdoptResult>('/api/price-adjudication/batch-adopt', json({ groupIds, strategy }, ifMatchHeader()), SLOW_TIMEOUT_MS);
}

// ---------------- 国家 × 产品主视角整品清洗（2026-12-13） ----------------

export type AdjudicationProductQueueKind = 'all' | 'outlier' | 'mom' | 'spread';

export interface AdjudicationProductItem {
  seriesId: string;
  cc: string;
  countryName: string;
  industry: string;
  brand: string;
  model: string;
  displayName: string;
  config: string;
  platform: string;
  currency: string;
  pendingWeekCount: number;
  totalWeekCount: number;
  adoptedWeekCount: number;
  outlierWeeks: number;
  momWeeks: number;
  spreadWeeks: number;
  colorDivergent: boolean;
  maxSpreadPct: number;
  latestWeek: string;
  groupIds: string[];
  tracks: { label: string; count: number }[];
}

export interface AdjudicationProductsResult {
  stats: AdjudicationStats;
  counts: {
    all: number;
    outlier: number;
    mom: number;
    spread: number;
    totalPendingWeeks: number;
  };
  queue: AdjudicationProductQueueKind;
  total: number;
  items: AdjudicationProductItem[];
  tablesVersion?: string | null;
}

export interface AdjudicationProductWeek {
  week: string;
  groupId: string;
  hasConflict: boolean;
  hasSpread: boolean;
  candidateCount: number;
  anomalyKinds: CleanKind[];
  anomalyLabels: string[];
  pickedRowId: string;
  pickedPrice: number | null;
  hasAdopted: boolean;
  adoptedRowId: string;
  smoothRowId: string;
  baselinePrice: number | null;
}

export interface AdjudicationProductTrackCell {
  rowId: string;
  groupId: string;
  price: number;
  rrp: number | null;
  color: string;
  store: string;
  collectedDate: string;
  isPicked: boolean;
  isAdopted: boolean;
  isDirty: boolean;
  isBundle: boolean;
  note: string;
  url: string;
  screenshot: string;
}

export interface AdjudicationProductTrack {
  trackKey: string;
  label: string;
  color: string;
  store: string;
  weekCount: number;
  avgPrice: number | null;
  cells: Record<string, AdjudicationProductTrackCell>;
  lockPicks: Record<string, string>;
}

export interface AdjudicationProductDetailResult {
  seriesId: string;
  cc: string;
  countryName: string;
  industry: string;
  brand: string;
  model: string;
  displayName: string;
  config: string;
  platform: string;
  currency: string;
  weeks: AdjudicationProductWeek[];
  tracks: AdjudicationProductTrack[];
  smoothPicks: Record<string, string>;
  tablesVersion?: string | null;
}

export interface AdjudicationPickPair {
  groupId: string;
  rowId: string;
}

export async function fetchAdjudicationProducts(params: {
  queue?: AdjudicationProductQueueKind;
  cc?: string;
  industry?: string;
  brand?: string;
  model?: string;
  platform?: string;
  q?: string;
  offset?: number;
  limit?: number;
} = {}): Promise<AdjudicationProductsResult> {
  if (!isServiceMode()) {
    return {
      stats: { totalRows: 0, totalGroups: 0, multiGroups: 0, spreadGroups: 0, samePriceGroups: 0, adoptedGroups: 0, gapIssues: 0 },
      counts: { all: 0, outlier: 0, mom: 0, spread: 0, totalPendingWeeks: 0 },
      queue: params.queue ?? 'all',
      total: 0,
      items: [],
    };
  }
  const qs = new URLSearchParams();
  if (params.queue) qs.set('queue', params.queue);
  if (params.cc) qs.set('cc', params.cc);
  if (params.industry) qs.set('industry', params.industry);
  if (params.brand) qs.set('brand', params.brand);
  if (params.model) qs.set('model', params.model);
  if (params.platform) qs.set('platform', params.platform);
  if (params.q) qs.set('q', params.q);
  if (params.offset) qs.set('offset', String(params.offset));
  if (params.limit) qs.set('limit', String(params.limit));
  return call<AdjudicationProductsResult>(`/api/price-adjudication/products?${qs.toString()}`);
}

export async function fetchAdjudicationProductDetail(seriesId: string): Promise<AdjudicationProductDetailResult> {
  requireServer();
  return call<AdjudicationProductDetailResult>(`/api/price-adjudication/products/${enc(seriesId)}`);
}

export async function adoptProductPicks(picks: AdjudicationPickPair[]): Promise<BatchAdoptResult> {
  requireServer();
  return call<BatchAdoptResult>('/api/price-adjudication/batch-adopt', json({ picks }, ifMatchHeader()), SLOW_TIMEOUT_MS);
}

// ---------------- 五列规格碎片体检与无损治理（零表结构改动） ----------------

export type SpecFragmentIssueKind = 'time_relay' | 'empty_mixed' | 'partial_subset';

export interface SpecFragmentSpecEntry {
  spec: string[];
  label: string;
  isEmpty: boolean;
  rowCount: number;
  weekStart: string;
  weekEnd: string;
  weekCount: number;
  countries: string[];
  sampleColors: string[];
  avgPriceUsd: number | null;
}

export interface SpecFragmentRecommendation {
  action: 'strip_dim' | 'merge_pairs';
  dim?: string;
  pairs?: { fromSpec: string[]; fromLabel: string; toSpec: string[]; toLabel: string }[];
  label: string;
  targetCount?: number;
}

export interface SpecFragmentModelItem {
  modelKey: string;
  industry: string;
  brand: string;
  model: string;
  specCount: number;
  totalRows: number;
  countries: string[];
  weekRange: [string, string];
  issueKinds: SpecFragmentIssueKind[];
  severity: number;
  confirmed: boolean;
  specs: SpecFragmentSpecEntry[];
  recommendations: SpecFragmentRecommendation[];
}

export interface SpecFragmentsScanResult {
  totalModelsScanned: number;
  flaggedCount: number;
  summary: {
    timeRelayCount: number;
    emptyMixedCount: number;
    partialSubsetCount: number;
  };
  rulesCount: number;
  confirmedCount: number;
  items: SpecFragmentModelItem[];
  tablesVersion?: string | null;
}

export interface SpecGovernanceApplyPayload {
  action: 'merge_spec' | 'merge_pairs' | 'strip_dim' | 'collapse_all' | 'confirm_independent';
  industry: string;
  brand: string;
  model: string;
  cc?: string;
  dim?: string;
  fromSpec?: string[];
  toSpec?: string[];
  pairs?: { fromSpec: string[]; toSpec: string[] }[];
}

export interface SpecGovernanceApplyResult {
  ok: boolean;
  action: string;
  updatedRows: number;
  backupId?: string | null;
  packError?: string | null;
  tablesVersion?: string | null;
  message: string;
}

export async function fetchSpecFragmentsScan(params: {
  cc?: string;
  industry?: string;
  brand?: string;
  q?: string;
  includeConfirmed?: boolean;
} = {}): Promise<SpecFragmentsScanResult> {
  if (!isServiceMode()) {
    return {
      totalModelsScanned: 0,
      flaggedCount: 0,
      summary: { timeRelayCount: 0, emptyMixedCount: 0, partialSubsetCount: 0 },
      rulesCount: 0,
      confirmedCount: 0,
      items: [],
    };
  }
  const qs = new URLSearchParams();
  if (params.cc) qs.set('cc', params.cc);
  if (params.industry) qs.set('industry', params.industry);
  if (params.brand) qs.set('brand', params.brand);
  if (params.q) qs.set('q', params.q);
  if (params.includeConfirmed) qs.set('includeConfirmed', '1');
  return call<SpecFragmentsScanResult>(`/api/spec-governance/scan?${qs.toString()}`);
}

export async function applySpecGovernance(payload: SpecGovernanceApplyPayload): Promise<SpecGovernanceApplyResult> {
  requireServer();
  return call<SpecGovernanceApplyResult>('/api/spec-governance/apply', json(payload, ifMatchHeader()), SLOW_TIMEOUT_MS);
}

// ---------------- 产品树清洗与数据分裂治理（系列归并 / 型号合并） ----------------

export interface TaxonomySeriesItem {
  industry: string;
  brand: string;
  series: string;
  modelCount: number;
  models: string[];
  rowCount: number;
}

export interface TaxonomySeriesSuggestion {
  id: string;
  kind: 'duplicate_series' | 'model_leaked_series' | 'cross_brand_series';
  industry: string;
  brand: string;
  sourceSeries: string[];
  models: string[];
  targetBrand: string;
  targetSeries: string;
  reason: string;
}

export interface TaxonomyModelMember {
  model: string;
  series: string;
  dashRows: number;
  countryCount: number;
  countries: string[];
  weekMin: string;
  weekMax: string;
  medianUsd: number | null;
  minUsd: number | null;
  maxUsd: number | null;
  topConfigs: string[];
}

export interface TaxonomyModelSuggestion {
  id: string;
  kind: 'exact_alias' | 'suffix_variant' | 'similar_name';
  confidence: 'high' | 'review';
  industry: string;
  brand: string;
  sourceModel: string;
  targetModel: string;
  priceDiffPct: number | null;
  reason: string;
  members: TaxonomyModelMember[];
}

export interface TaxonomyModelCatalogConfig {
  spec: string[];
  label: string;
  dashRows: number;
  medianUsd: number | null;
}

export interface TaxonomyModelCatalogItem {
  industry: string;
  brand: string;
  series: string;
  model: string;
  marketingName: string;
  prevGen: string;
  treeRows: number;
  dashRows: number;
  rawRows: number;
  benchRows: number;
  defaultRows: number;
  linkRows: number;
  salesRows: number;
  taskRows: number;
  countryCount: number;
  countries: string[];
  weekMin: string;
  weekMax: string;
  medianUsd: number | null;
  minUsd: number | null;
  maxUsd: number | null;
  configs: TaxonomyModelCatalogConfig[];
}

export interface TaxonomyModelTarget {
  industry: string;
  brand: string;
  model: string;
}

export interface TaxonomyScanResult {
  tablesVersion: string;
  summary: {
    totalModels: number;
    totalSeries: number;
    unassignedSeriesModels?: number;
    seriesSuggestionCount: number;
    modelSuggestionCount: number;
    highConfidenceModelCount: number;
  };
  seriesSuggestions: TaxonomySeriesSuggestion[];
  modelSuggestions: TaxonomyModelSuggestion[];
  seriesCatalog: TaxonomySeriesItem[];
  modelCatalog?: TaxonomyModelCatalogItem[];
  brands: string[];
  industries: string[];
}

export type TaxonomyGovernanceSingleAction =
  | {
      action: 'merge_series';
      industry: string;
      brand: string;
      sourceSeries: string[];
      targetSeries: string;
      clearSeries?: boolean;
      targetBrand?: string;
      onlyModels?: string[];
    }
  | {
      action: 'merge_models';
      industry: string;
      brand: string;
      sourceModel: string;
      targetModel: string;
      targetBrand?: string;
      targetSeries?: string;
    }
  | {
      action: 'edit_model';
      industry: string;
      brand: string;
      model: string;
      targetBrand?: string;
      targetModel?: string;
      targetSeries?: string;
      marketingName?: string;
      prevGen?: string;
    }
  | {
      action: 'batch_set_series';
      targetSeries: string;
      models: TaxonomyModelTarget[];
    }
  | {
      action: 'delete_models';
      models: TaxonomyModelTarget[];
    };

export type TaxonomyGovernanceApplyPayload =
  | (TaxonomyGovernanceSingleAction & { expectedVersion?: string })
  | { action: 'batch'; actions: TaxonomyGovernanceSingleAction[]; expectedVersion?: string };

export interface TaxonomyGovernanceApplyResult {
  ok: boolean;
  backupId: string;
  tablesVersion: string;
  updatedTables: Record<string, number>;
  totalChangedRows: number;
  published: boolean;
  message: string;
}

export async function fetchTaxonomySplitsScan(params: {
  industry?: string;
  brand?: string;
  q?: string;
} = {}): Promise<TaxonomyScanResult> {
  if (!isServiceMode()) {
    return {
      tablesVersion: '',
      summary: {
        totalModels: 0,
        totalSeries: 0,
        unassignedSeriesModels: 0,
        seriesSuggestionCount: 0,
        modelSuggestionCount: 0,
        highConfidenceModelCount: 0,
      },
      seriesSuggestions: [],
      modelSuggestions: [],
      seriesCatalog: [],
      modelCatalog: [],
      brands: [],
      industries: [],
    };
  }
  const qs = new URLSearchParams();
  if (params.industry) qs.set('industry', params.industry);
  if (params.brand) qs.set('brand', params.brand);
  if (params.q) qs.set('q', params.q);
  const query = qs.toString();
  return call<TaxonomyScanResult>(`/api/taxonomy-governance/scan${query ? `?${query}` : ''}`, {}, SLOW_TIMEOUT_MS);
}

export async function applyTaxonomyGovernance(payload: TaxonomyGovernanceApplyPayload): Promise<TaxonomyGovernanceApplyResult> {
  requireServer();
  return call<TaxonomyGovernanceApplyResult>(
    '/api/taxonomy-governance/apply',
    json(payload, ifMatchHeader(payload.expectedVersion)),
    SLOW_TIMEOUT_MS,
  );
}

// ---------------- 账号与权限（admin 专属） ----------------

export interface UserAccount {
  username: string;
  displayName: string;
  role: 'admin' | 'operator' | 'viewer';
  disabled: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export async function listUsers(): Promise<UserAccount[]> {
  if (!isServiceMode()) return [];
  return (await call<{ users: UserAccount[] }>('/api/users')).users;
}

export async function createUser(payload: { username: string; password: string; role: 'admin' | 'operator' | 'viewer'; displayName?: string }): Promise<{ ok: boolean; user: UserAccount }> {
  requireServer();
  return call('/api/users', json(payload));
}

export async function updateUser(
  username: string,
  patch: { role?: 'admin' | 'operator' | 'viewer'; displayName?: string; disabled?: boolean; password?: string },
): Promise<{ ok: boolean; user: UserAccount }> {
  requireServer();
  return call(`/api/users/${enc(username)}`, json(patch));
}

export async function deleteUser(username: string): Promise<{ ok: boolean }> {
  requireServer();
  return call(`/api/users/${enc(username)}/delete`, json({}));
}

// ---------------- 访问运营统计（admin 查看；全员静默上报） ----------------

export interface AnalyticsSummary {
  days: number;
  totals: {
    totalViews: number;
    uniqueUsers: number;
    uniqueIps: number;
    todayViews: number;
    todayUsers: number;
    activeUsers7d: number;
    totalLogins: number;
    failedLogins: number;
    totalExports: number;
  };
  daily: { date: string; views: number; uniqueUsers: number; logins: number; exports: number }[];
  byUser: { user: string; displayName: string; role: string; views: number; logins: number; exports: number; lastSeen: string; lastIp: string; topCountry: string }[];
  byPage: { page: string; label: string; views: number; uniqueUsers: number }[];
  byCountry: { country: string; views: number; uniqueUsers: number }[];
  recent: { ts: string; type: string; user: string; role: string; ip: string; page: string; country: string; detail: string }[];
}

export interface ServerInfo {
  host: string;
  port: number;
  lanUrls: string[];
  localUrl: string;
  tablesVersion: string | null;
}

export async function fetchAnalyticsSummary(days = 30): Promise<AnalyticsSummary | null> {
  if (!isServiceMode()) return null;
  return call<AnalyticsSummary>(`/api/analytics/summary?days=${days}`);
}

export function analyticsExportUrl(days = 30): string {
  return `/api/analytics/export?days=${days}`;
}

export async function fetchServerInfo(): Promise<ServerInfo | null> {
  if (!isServiceMode()) return null;
  try {
    return await call<ServerInfo>('/api/server-info');
  } catch {
    return null;
  }
}

/** 轻量静默上报页面访问 / 客户端导出事件（服务器模式生效，失败静默忽略不打断使用） */
export function trackAnalyticsEvent(ev: { type: 'pageview' | 'export'; page?: string; section?: string; country?: string; industry?: string; detail?: string }): void {
  if (!isServiceMode()) return;
  try {
    void fetch('/api/analytics/event', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(ev),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    /* 静默忽略 */
  }
}

/** refreshPack 的结果（2026-12-04 审计 C-18）：此前折叠成一个 boolean 且所有调用点都不看——重取失败时
 *  界面照常提示「价格走势已刷新」，图表其实还是旧数据；401 也不像其它接口那样清会话。 */
export interface RefreshPackResult {
  ok: boolean;
  /** 失败原因（给界面提示用；ok 时为 null） */
  reason: string | null;
}

let refreshPackSeq = 0;

/** 保存后重取数据包并应用：默认跟随当前已加载的数据包作用域（getLoadedPackScope()）——
 *  当管理台处于 'draft' 草稿作用域时自动刷新 'draft'，在正式看板或默认测试态下自动刷新 'published'。 */
export async function refreshPack(scope: PackScope = getLoadedPackScope()): Promise<RefreshPackResult> {
  if (!isServiceMode()) return { ok: false, reason: '静态只读版没有实时数据包' };
  const seq = ++refreshPackSeq;
  const epochAtStart = currentPackScopeEpoch();
  try {
    const url = scope === 'draft' ? '/api/pack?scope=draft' : '/api/pack';
    const res = await fetchWithTimeout(url, SLOW_TIMEOUT_MS, { credentials: 'same-origin' });
    if (res.status === 401) {
      clearAuthSession('session_expired');
      return { ok: false, reason: '登录已失效，请重新登录' };
    }
    let pack: { generatedAt?: string; tablesVersion?: string };
    let etag: string | null = null;
    if (res.status === 503) {
      const waited = await fetchServerPackWhenReady({ ok: false, reason: 'rebuilding' }, { scope });
      const fallbackEtag = waited.ok ? consumeServerPackEtag() : null;
      if (seq !== refreshPackSeq || currentPackScopeEpoch() !== epochAtStart) return { ok: true, reason: null };
      if (!waited.ok) {
        if (waited.reason === 'unauthorized') {
          clearAuthSession('session_expired');
          return { ok: false, reason: '登录已失效，请重新登录' };
        }
        return { ok: false, reason: waited.reason === 'rebuilding' ? '数据包重建超时，请稍后刷新页面' : '数据包接口返回 503' };
      }
      pack = waited.pack as { generatedAt?: string; tablesVersion?: string };
      etag = ('etag' in waited && waited.etag) ? waited.etag : fallbackEtag;
    } else if (!res.ok) {
      if (seq !== refreshPackSeq || currentPackScopeEpoch() !== epochAtStart) return { ok: true, reason: null };
      return { ok: false, reason: `数据包接口返回 ${res.status}` };
    } else {
      pack = (await res.json()) as { generatedAt?: string; tablesVersion?: string };
      etag = res.headers?.get?.('ETag') ?? null;
    }
    // 若在途期间已有更新的 refreshPack 启动或用户已通过 switchServerPackScope 切到另一视角（如从管理台返回正式看板），丢弃过期的在途刷新，防止回退 ETag 或草稿反向覆盖正式看板
    if (seq !== refreshPackSeq || currentPackScopeEpoch() !== epochAtStart) return { ok: true, reason: null };
    const applied = applyDataPack(pack);
    if (!applied.ok) return { ok: false, reason: '数据包校验未通过' };
    setLoadedPackScope(scope);
    if (scope === 'draft') {
      noteTablesVersion(etag);
    } else {
      setWatchedPackBaseline(typeof pack.generatedAt === 'string' ? pack.generatedAt : null);
    }
    return { ok: true, reason: null };
  } catch (e) {
    if (seq !== refreshPackSeq || currentPackScopeEpoch() !== epochAtStart) return { ok: true, reason: null };
    return { ok: false, reason: isAbortError(e) ? TIMEOUT_TEXT : '无法连接服务器' };
  }
}

/** 写入成功后的提示尾句：数据包刷新成功「…；价格走势已刷新」，失败「已保存，但图表数据刷新失败，请刷新页面」
 *  （调用方：`message.success(\`已保存${refreshNote(r)}\`)`，r = refreshPack() 的返回值） */
export function refreshNote(r: RefreshPackResult): string {
  return r.ok ? '；价格走势已刷新' : '；但图表数据刷新失败，请稍后刷新页面';
}

// ---------------- 静态模式：只读还原 ----------------

interface StaticTables {
  tablesVersion: string;
  counts: Record<string, number>;
  tables: Record<string, { columns: string[]; rows: string[][] }>;
}

let staticCache: Promise<StaticTables> | null = null;

/** 内置表懒加载（gzip + base64，按需 import 进独立 chunk）。
 *  2026-12-04 审计修复 E-34：加载失败（网络抖动、chunk 拉取失败）不再把失败的 Promise 留在
 *  缓存里——此前这一次会话里再也不会重试，静态只读版整页一直读不出表。 */
export function loadStaticTables(): Promise<StaticTables> {
  if (!staticCache) {
    staticCache = Promise.all([import('./tables_static_gzip.b64.txt?raw'), import('fflate')]).then(([mod, fflate]) => {
      const bin = atob(mod.default.trim());
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      return JSON.parse(fflate.strFromU8(fflate.gunzipSync(bytes))) as StaticTables;
    }).catch((e: unknown) => {
      staticCache = null;
      throw e;
    });
  }
  return staticCache;
}

export const PRICE_COLUMNS = [
  '行ID', '周', '版本', '版本说明', '采信', '采集日期', '国家编码', '国家名', '区域', '币种', '汇率(本币/美元)',
  '产业', '品牌', '型号', '系列', '配置1', '配置2', '配置3', '配置4', '配置5', '颜色', 'SKU',
  '平台', '店铺', '平台成交价', '平台划线价', '折扣率', '平台成交价(美元)', '平台划线价(美元)',
  '是否套装', '分期', '促销权益', '链接', '截图',
];

const DASHBOARD_EXCLUDED_COLS = new Set(['版本', '版本说明', '采信', '颜色']);
export const DISPLAY_PRICE_COLUMNS = PRICE_COLUMNS.filter((c) => !DASHBOARD_EXCLUDED_COLS.has(c));

const num = (v: number | null | undefined): string => (v == null ? '' : String(v));

/** 网络制式取值（与 server/validate.py 同一份：手机 4G/5G，平板 WiFi / 蜂窝，穿戴 蓝牙 / LTE） */
const NETWORK_VALUES = new Set(['4G', '5G', 'WiFi', '蜂窝', '蓝牙', 'LTE']);

/** 历史辅助函数（兼容既有单测）：将「 · 」拼接的旧次要配置串拆为两段 */
export function splitMinor(color: string): { 网络制式: string; 材质: string } {
  if (!color || color === '—') return { 网络制式: '', 材质: '' };
  const parts = color.split(' · ');
  if (parts.length >= 2) return { 网络制式: parts[0], 材质: parts.slice(1).join(' · ') };
  return NETWORK_VALUES.has(parts[0]) ? { 网络制式: parts[0], 材质: '' } : { 网络制式: '', 材质: parts[0] };
}

/** 价格表还原（静态只读模式）：从 dimProduct + factPriceWeekly 还原 V2 34/30 列结构 */
export function priceRowsFromFacts(): TableRow[] {
  const regionBy = new Map(dimRegion.map((r) => [r.country_code, r]));
  const channelBy = new Map(dimChannel.map((c) => [c.channel_id, c]));
  const productBy = new Map(dimProduct.map((p) => [p.sku_id, p]));
  return factPriceWeekly.map((f) => {
    const p = productBy.get(f.sku_id);
    const r = regionBy.get(f.country_code);
    const [c1, c2, c3, c4, c5] = productConfig(p);
    const indZh = p ? INDUSTRY_LABELS[p.industry] ?? p.industry : '';
    return {
      行ID: f.row_id ?? '',
      周: `${f.week_id.slice(0, 4)}W${f.week_id.slice(4)}`,
      版本: '—',
      版本说明: '',
      采信: f.trusted ? '是' : '',
      采集日期: (f.crawled_at ?? '').slice(0, 10),
      国家编码: f.country_code,
      国家名: r?.country_name ?? '',
      区域: r?.region_name ?? '',
      币种: r?.currency ?? '',
      '汇率(本币/美元)': num(f.fx),
      产业: indZh,
      品牌: p?.brand ?? '',
      型号: p?.model_name ?? '',
      系列: p?.series ?? '',
      配置1: c1,
      配置2: c2,
      配置3: c3,
      配置4: c4,
      配置5: c5,
      颜色: f.cand_color ?? '',
      SKU: '',
      平台: channelBy.get(f.channel_id)?.platform ?? '',
      店铺: f.cand_store ?? '',
      平台成交价: num(f.price_local),
      平台划线价: num(f.rrp_local),
      折扣率: num(f.discount_actual),
      '平台成交价(美元)': num(f.price_usd),
      '平台划线价(美元)': num(f.rrp_usd),
      是否套装: f.bundle ? '是' : '否',
      分期: f.installment ?? '',
      促销权益: f.promo_text ?? '',
      链接: f.url ?? '',
      截图: f.screenshot ?? '',
    };
  });
}

let priceRowsCache: { len: number; rows: TableRow[] } | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener(CONFIG_CHANGED_EVENT, () => {
    priceRowsCache = null;
  });
}

const DEFAULT_PRESENTATION_COLUMNS = [
  '行ID', '国家编码', '产业', '组序', '主品牌', '主型号',
  '主配置1', '主配置2', '主配置3', '主配置4', '主配置5', '备注',
];

function defaultPresentationRowsFromDim(): TableRow[] {
  const bySku = new Map(dimProduct.map((p) => [p.sku_id, p]));
  const byModelRom = new Map(dimProduct.map((p) => [`${p.model_id}|${p.romram}`, p]));
  return dimDefaultPresentation.map((d, idx) => {
    const own = (d.own_sku_ids[0] ? bySku.get(d.own_sku_ids[0]) : undefined) ?? byModelRom.get(`${d.own_model_id}|${d.own_romram}`);
    const [c1, c2, c3, c4, c5] = productConfig(own);
    return {
      行ID: `V${String(idx + 1).padStart(7, '0')}`,
      国家编码: d.country_code ?? '',
      产业: INDUSTRY_LABELS[d.industry] ?? d.industry,
      组序: String(d.sort),
      主品牌: own?.brand ?? 'HUAWEI',
      主型号: own?.model_name ?? d.own_model_id,
      主配置1: c1,
      主配置2: c2,
      主配置3: c3,
      主配置4: c4,
      主配置5: c5,
      备注: d.note ?? '',
    };
  });
}

async function staticRows(table: AdminTable): Promise<QueryResult> {
  if (table === '价格主表' || table === '看板价格表') {
    if (!priceRowsCache || priceRowsCache.len !== factPriceWeekly.length) priceRowsCache = { len: factPriceWeekly.length, rows: priceRowsFromFacts() };
    const cols = table === '看板价格表' ? DISPLAY_PRICE_COLUMNS : PRICE_COLUMNS;
    return { total: priceRowsCache.rows.length, rows: priceRowsCache.rows, columns: cols };
  }
  const t = (await loadStaticTables()).tables[table];
  if (!t) {
    if (table === '国家产业默认呈现') {
      const rows = defaultPresentationRowsFromDim();
      return { total: rows.length, rows, columns: DEFAULT_PRESENTATION_COLUMNS };
    }
    return { total: 0, rows: [], columns: [] };
  }
  const rows = t.rows.map((line) => Object.fromEntries(t.columns.map((c, i) => [c, line[i] ?? ''])));
  return { total: rows.length, rows, columns: t.columns };
}

const parseNum = (v: string): number | null => {
  const n = Number(v);
  return v.trim() !== '' && Number.isFinite(n) ? n : null;
};

/** 与服务器 Store.query 同一口径：列精确筛选 → 周区间 → 全文 → 排序（数字优先）→ 分页 */
export function applyQuery(all: QueryResult, p: QueryParams): QueryResult {
  let rows = all.rows;
  const filters = Object.entries(p.filters ?? {}).filter(([k, v]) => v !== '' && v != null && all.columns.includes(k));
  if (filters.length) rows = rows.filter((r) => filters.every(([k, v]) => (r[k] ?? '') === v));
  if ((p.weekFrom || p.weekTo) && all.columns.includes('周')) {
    const lo = p.weekFrom ?? '';
    const hi = p.weekTo ?? '\uffff';
    rows = rows.filter((r) => lo <= (r['周'] ?? '') && (r['周'] ?? '') <= hi);
  }
  if (p.q) {
    const needle = p.q.toLowerCase();
    rows = rows.filter((r) => Object.values(r).some((v) => (v ?? '').toLowerCase().includes(needle)));
  }
  if (p.sort && all.columns.includes(p.sort)) {
    const col = p.sort;
    const key = (r: TableRow): [number, number, string] => {
      const v = r[col] ?? '';
      const n = parseNum(v);
      return n != null ? [0, n, ''] : [1, 0, v];
    };
    rows = [...rows].sort((a, b) => {
      const ka = key(a);
      const kb = key(b);
      const c = ka[0] - kb[0] || ka[1] - kb[1] || (ka[2] < kb[2] ? -1 : ka[2] > kb[2] ? 1 : 0);
      return p.desc ? -c : c;
    });
  }
  const offset = p.offset ?? 0;
  const limit = p.limit ?? 100;
  return { total: rows.length, rows: rows.slice(offset, offset + limit), columns: all.columns };
}

export interface DataHealthReject {
  stage: string;
  file: string;
  table: string;
  line: number | string;
  rowId: string;
  field: string;
  reason: string;
  value: string;
  preview: string;
}

export interface UnresolvedDefaultPresentationRow {
  rowId: string;
  country: string;
  industry: string;
  brand: string;
  model: string;
  config: string;
  sort: string;
}

export interface UnresolvedBenchmarkRow {
  rowId: string;
  country: string;
  industry: string;
  ownBrand: string;
  ownModel: string;
  compBrand: string;
  compModel: string;
  compConfig: string;
}

export interface DataHealthResult {
  rejectsCount: number;
  rejectsFile: string | null;
  rejects: DataHealthReject[];
  droppedEmptyGroups: number;
  unresolvedDefaultPresentation: UnresolvedDefaultPresentationRow[];
  unresolvedBenchmark: UnresolvedBenchmarkRow[];
  effectiveSalesRows: number;
  rawSalesRows: number;
  tablesVersion: string | null;
}

export async function fetchDataHealth(): Promise<DataHealthResult> {
  if (!isServiceMode()) {
    return {
      rejectsCount: 0,
      rejectsFile: null,
      rejects: [],
      droppedEmptyGroups: 0,
      unresolvedDefaultPresentation: [],
      unresolvedBenchmark: [],
      effectiveSalesRows: 0,
      rawSalesRows: 0,
      tablesVersion: null,
    };
  }
  return call<DataHealthResult>('/api/data-health', {}, SLOW_TIMEOUT_MS);
}

export async function cleanupUnresolved(
  table: '国家产业默认呈现' | '对标表',
  rowIds?: string[],
): Promise<{ ok: boolean; table: string; deleted: number; backupId?: string | null; tablesVersion?: string | null }> {
  requireServer();
  return call('/api/unresolved/cleanup', json({ table, ...(rowIds ? { rowIds } : {}) }, ifMatchHeader()), SLOW_TIMEOUT_MS);
}

export function rejectsDownloadUrl(): string {
  return '/api/rejects/download';
}

async function queryStatic(table: AdminTable, p: QueryParams): Promise<QueryResult> {
  return applyQuery(await staticRows(table), p);
}
