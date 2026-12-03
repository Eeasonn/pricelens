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
import { applyDataPack, dimChannel, dimProduct, dimRegion, factPriceWeekly } from './index';
import { isServiceMode, setWatchedPackBaseline } from './serviceMode';
import { clearAuthSession } from '../auth/session';
import { INDUSTRY_LABELS } from '../dataModel/scope';

export const ADMIN_TABLES = ['价格主表', '销量表', '对标表', '大促表', '档位阶梯', '时间匹配', '产品树', '链接运营表', '国家默认平台', '对比品牌配置', '补采任务'] as const;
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

export interface WriteResult {
  results: RowResult[];
  summary: Summary;
  backupId: string | null;
  deleted?: number;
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

/** 接口错误：status = HTTP 状态；results = 逐行校验结果（写入被拒时） */
export class AdminApiError extends Error {
  status: number;
  results: RowResult[];
  summary: Summary | null;
  constructor(status: number, message: string, results: RowResult[] = [], summary: Summary | null = null) {
    super(message);
    this.status = status;
    this.results = results;
    this.summary = summary;
  }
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

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: 'same-origin', cache: 'no-store', ...init });
  } catch {
    throw new AdminApiError(0, '无法连接服务器');
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (res.status === 401) {
    clearAuthSession(); // 会话失效：回登录页
    throw new AdminApiError(401, '登录已失效，请重新登录');
  }
  if (!res.ok) {
    const b = (body ?? {}) as { error?: string; results?: RowResult[]; summary?: Summary };
    throw new AdminApiError(res.status, b.error ?? `请求失败（${res.status}）`, b.results ?? [], b.summary ?? null);
  }
  return body as T;
}

const json = (payload: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(payload),
});

function requireServer(): void {
  if (!isServiceMode()) throw new AdminApiError(0, '静态只读版不能修改数据');
}

// ---------------- 读 ----------------

export async function queryTable(table: AdminTable, params: QueryParams = {}): Promise<QueryResult> {
  if (!isServiceMode()) return queryStatic(table, params);
  return call<QueryResult>(`/api/tables/${enc(table)}${queryString({ ...params, limit: params.limit ?? 100 })}`);
}

/** 整表读取（分页 5000 拉齐）：对标 / 大促 / 链接运营 / 产品树这类千行级表用 */
export async function fetchAllRows(table: AdminTable, params: Omit<QueryParams, 'offset' | 'limit'> = {}): Promise<QueryResult> {
  const PAGE = 5000;
  const first = await queryTable(table, { ...params, offset: 0, limit: PAGE });
  const rows = [...first.rows];
  while (rows.length < first.total) {
    const next = await queryTable(table, { ...params, offset: rows.length, limit: PAGE });
    if (!next.rows.length) break;
    rows.push(...next.rows);
  }
  return { total: first.total, rows, columns: first.columns };
}

/** 导出地址（xlsx / csv 模板）；filtered = 只导出当前筛选结果 */
export function exportUrl(table: AdminTable, format: 'xlsx' | 'csv', filtered?: QueryParams): string {
  const extra: Record<string, string> = { format };
  if (filtered) extra.filtered = '1';
  const p = filtered ? { ...filtered, offset: undefined, limit: undefined } : {};
  return `/api/tables/${enc(table)}/export${queryString(p, extra)}`;
}

// ---------------- 写 ----------------

export async function writeRows(table: AdminTable, upserts: TableRow[], deletes: string[], reason: string): Promise<WriteResult> {
  requireServer();
  return call<WriteResult>(`/api/tables/${enc(table)}/rows`, json({ upserts, deletes, reason }));
}

export interface ImportOptions {
  mode: 'upsert' | 'replace';
  dryRun: boolean;
  partial?: boolean;
  /** dryRun 时回传解析后的行（一键替换建议值后重交用） */
  echo?: boolean;
}

export interface ImportResult extends WriteResult {
  dryRun?: boolean;
  rows?: number;
  columns?: string[];
  /** 非「未变」行的原始内容（line = 文件行号，表头为第 1 行） */
  parsedRows?: { line: number; row: TableRow }[];
}

/** 行 → csv 字节（utf-8 BOM；重交校验用，服务器按魔数识别 csv） */
export function rowsToCsv(columns: string[], rows: TableRow[]): Blob {
  const cell = (v: string): string => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = [columns.map(cell).join(','), ...rows.map((r) => columns.map((c) => cell(r[c] ?? '')).join(','))];
  return new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv' });
}

export async function importFile(table: AdminTable, body: Blob | ArrayBuffer | Uint8Array, opts: ImportOptions): Promise<ImportResult> {
  requireServer();
  const qs = `?mode=${opts.mode}&dryRun=${opts.dryRun ? 1 : 0}&partial=${opts.partial ? 1 : 0}${opts.echo ? '&echo=1' : ''}`;
  return call<ImportResult>(`/api/tables/${enc(table)}/import${qs}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: body as BodyInit,
  });
}

export async function listBackups(): Promise<BackupInfo[]> {
  if (!isServiceMode()) return [];
  return (await call<{ backups: BackupInfo[] }>('/api/backups')).backups;
}

export async function restoreBackup(id: string): Promise<{ restored: string[]; preRestoreBackupId: string }> {
  requireServer();
  return call(`/api/backups/${enc(id)}/restore`, { method: 'POST' });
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
  return call(`/api/clean-check?${params.toString()}`);
}

export async function updateCleanConfig(
  body: { config?: Partial<CleanConfig>; reset?: boolean },
): Promise<{ ok: boolean; config: CleanConfig; defaults: CleanConfig; total: number; counts: Partial<Record<CleanKind, number>> }> {
  requireServer();
  return call('/api/clean-check/config', json(body));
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
  return call(`/api/clean-check/${enc(id)}/resolve`, json(body));
}

/** 批量忽略异常（第六轮待办④）：一次请求忽略多条问题（服务器只算一遍全表异常）；备注必填 */
export async function ignoreIssuesBatch(ids: string[], note: string): Promise<{ ok: boolean; ignored: number; missing: string[] }> {
  requireServer();
  return call('/api/clean-check/batch-ignore', json({ ids, note }));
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

/** 保存后重取数据包并应用：图表立即反映（applyDataPack 广播 CONFIG_CHANGED_EVENT） */
export async function refreshPack(): Promise<boolean> {
  if (!isServiceMode()) return false;
  try {
    const res = await fetch('/api/pack', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return false;
    const pack = (await res.json()) as { generatedAt?: string };
    const applied = applyDataPack(pack);
    if (applied.ok) setWatchedPackBaseline(typeof pack.generatedAt === 'string' ? pack.generatedAt : null);
    return applied.ok;
  } catch {
    return false;
  }
}

// ---------------- 静态模式：只读还原 ----------------

interface StaticTables {
  tablesVersion: string;
  counts: Record<string, number>;
  tables: Record<string, { columns: string[]; rows: string[][] }>;
}

let staticCache: Promise<StaticTables> | null = null;

/** 内置表懒加载（gzip + base64，按需 import 进独立 chunk） */
export function loadStaticTables(): Promise<StaticTables> {
  if (!staticCache) {
    staticCache = Promise.all([import('./tables_static_gzip.b64.txt?raw'), import('fflate')]).then(([mod, fflate]) => {
      const bin = atob(mod.default.trim());
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return JSON.parse(fflate.strFromU8(fflate.gunzipSync(bytes))) as StaticTables;
    });
  }
  return staticCache;
}

export const PRICE_COLUMNS = [
  '行ID', '周', '版本', '版本说明', '采信', '采集日期', '国家编码', '国家名', '区域', '币种', '汇率(本币/美元)',
  '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '网络制式', '材质',
  '平台', '平台成交价', '平台划线价', '折扣率', '平台成交价(美元)', '平台划线价(美元)',
  '是否套装', '分期', '促销权益', '链接', '截图',
];

const num = (v: number | null | undefined): string => (v == null ? '' : String(v));

/** 网络制式取值（与 server/validate.py 同一份：平板 WiFi / 蜂窝，穿戴 蓝牙 / LTE） */
const NETWORK_VALUES = new Set(['WiFi', '蜂窝', '蓝牙', 'LTE']);

/** 数据包 color = 次要配置（网络制式、材质）非空值用「 · 」连接（server/pack_builder.color_of）——拆回两列 */
export function splitMinor(color: string): { 网络制式: string; 材质: string } {
  if (!color || color === '—') return { 网络制式: '', 材质: '' };
  const parts = color.split(' · ');
  if (parts.length >= 2) return { 网络制式: parts[0], 材质: parts.slice(1).join(' · ') };
  return NETWORK_VALUES.has(parts[0]) ? { 网络制式: parts[0], 材质: '' } : { 网络制式: '', 材质: parts[0] };
}

/** 价格主表还原（静态模式）：事实行 1:1 = 主表行（行ID 一致）。次要配置从数据包 color 拆回
 *  网络制式 / 材质两列——静态版只读浏览，不回写。 */
export function priceRowsFromFacts(): TableRow[] {
  const regionBy = new Map(dimRegion.map((r) => [r.country_code, r]));
  const channelBy = new Map(dimChannel.map((c) => [c.channel_id, c]));
  const productBy = new Map(dimProduct.map((p) => [p.sku_id, p]));
  return factPriceWeekly.map((f) => {
    const p = productBy.get(f.sku_id);
    const r = regionBy.get(f.country_code);
    const minor = splitMinor(p?.color ?? '');
    return {
      行ID: f.row_id ?? '',
      周: `${f.week_id.slice(0, 4)}W${f.week_id.slice(4)}`,
      版本: '1',
      版本说明: '',
      采信: f.trusted ? '是' : '',
      采集日期: (f.crawled_at ?? '').slice(0, 10),
      国家编码: f.country_code,
      国家名: r?.country_name ?? '',
      区域: r?.region_name ?? '',
      币种: r?.currency ?? '',
      '汇率(本币/美元)': num(f.fx),
      产业: p ? INDUSTRY_LABELS[p.industry] ?? p.industry : '',
      品牌: p?.brand ?? '',
      型号: p?.model_name ?? '',
      配置1: p?.cat1 ?? '',
      配置2: p?.cat2 ?? '',
      配置3: p?.cat3 ?? '',
      配置4: '',
      网络制式: minor.网络制式,
      材质: minor.材质,
      平台: channelBy.get(f.channel_id)?.platform ?? '',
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

async function staticRows(table: AdminTable): Promise<QueryResult> {
  if (table === '价格主表') {
    if (!priceRowsCache || priceRowsCache.len !== factPriceWeekly.length) priceRowsCache = { len: factPriceWeekly.length, rows: priceRowsFromFacts() };
    return { total: priceRowsCache.rows.length, rows: priceRowsCache.rows, columns: PRICE_COLUMNS };
  }
  const t = (await loadStaticTables()).tables[table];
  if (!t) return { total: 0, rows: [], columns: [] };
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

async function queryStatic(table: AdminTable, p: QueryParams): Promise<QueryResult> {
  return applyQuery(await staticRows(table), p);
}
