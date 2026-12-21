// ============================================================
// 国家运营工作台 API 取数层（/api/ops/*）
// ============================================================
import { AdminApiError, ifMatchHeaders, noteTablesVersion } from '../../data/adminApi';
import { fetchWithTimeout, isAbortError, isServiceMode } from '../../data/serviceMode';
import { clearAuthSession } from '../../auth/session';
import type { ConfigSlotKey, OpsIndustry, OpsIndustryColumn } from './opsConfig';

export interface OpsCountryOption {
  code: string;
  name: string;
  defaultPlatform: string;
}

export interface OpsPostHint {
  postId: string;
  week: string;
  issueType: '需换链' | '缺货' | '异常价' | string;
  summary: string;
  url: string;
}

export function postHintsOf(row: Pick<OpsPreLinkRow, 'postHint' | 'postHints'>): OpsPostHint[] {
  return row.postHints ?? (row.postHint ? [row.postHint] : []);
}

export interface OpsPreLinkRow {
  rowId: string;
  cc: string;
  industry: OpsIndustry;
  brand: string;
  series: string;
  model: string;
  displayName: string;
  c1: string;
  c2: string;
  c3: string;
  c4: string;
  c5: string;
  platform: string;
  shop: string;
  url: string;
  salesStatus: '在售' | '该渠道不售' | string;
  linkSource: string;
  note: string;
  postHint: OpsPostHint | null;
  postHints?: OpsPostHint[];
  postHintCount?: number;
  weekPrice?: { currency: string; low: string; high: string } | null;
  weekIssues?: string[];
}

export type OpsPreLinkUpsert = Partial<OpsPreLinkRow> & { linkIntent?: 'edit' };

export interface OpsPublicTreeModel {
  brand: string;
  series: string;
  model: string;
  displayName: string;
  configs: Record<ConfigSlotKey, string>[];
  defaultConfig: Record<ConfigSlotKey, string>;
  existingCount: number;
}

export interface OpsSummaryResult {
  countries: OpsCountryOption[];
  industries: OpsIndustry[];
  postOpenTotal: number;
  postOpenForCountry: number;
  pendingProposalCount: number;
  tablesVersion?: string | null;
}

export interface OpsPreLinksView {
  cc: string;
  industry: OpsIndustry;
  collectionWeek?: string;
  countries: OpsCountryOption[];
  platforms: string[];
  columns: OpsIndustryColumn[];
  attrOptions: Partial<Record<ConfigSlotKey, string[]>>;
  rows: OpsPreLinkRow[];
  publicTree: OpsPublicTreeModel[];
  postOpenCount: number;
  pendingProposalCount: number;
  tablesVersion?: string | null;
}

export interface OpsSourceRef {
  sheet: string;
  line: number;
  row_key: string;
  screenshot: string;
  batch_id: string;
  url?: string;
  summary?: string;
  snapshot_id?: string;
  target_id?: string;
}

export interface OpsTargetCandidate {
  targetId: string;
  preLinkId: string;
  key: Record<string, string>;
}

export interface OpsSourceEvidence {
  version: 1;
  sources: OpsSourceRef[];
  resolution?: {
    status: 'matched' | 'unmatched' | 'ambiguous' | 'conflict';
    reason: string;
    candidate_keys?: Record<string, string>[];
  };
  error?: string;
}

export interface OpsPostReviewItem {
  option?: string;
  linkNo?: string;
  rowId: string;
  week: string;
  cc: string;
  industry: OpsIndustry;
  platform: string;
  brand: string;
  series: string;
  model: string;
  displayName: string;
  c1: string;
  c2: string;
  c3: string;
  c4: string;
  c5: string;
  specText: string;
  issueType: '需换链' | '缺货' | '异常价' | string;
  summary: string;
  url: string;
  screenshot: string;
  status: '待确认' | '已处理' | string;
  resolution: string;
  newUrl: string;
  resolvedBy: string;
  resolvedAt: string;
  note: string;
  preLinkId: string;
  preLinkUrl: string;
  preLinkShop: string;
  preSalesStatus?: string;
  targetId?: string;
  snapshotId?: string;
  batchId?: string;
  sourceEvidence?: OpsSourceEvidence;
  matchStatus?: 'matched' | 'unmatched' | 'ambiguous' | 'conflict';
  matchReason?: string;
  matchCandidates?: OpsTargetCandidate[];
}

export interface OpsPostReviewView {
  cc: string;
  week: string;
  weeks: string[];
  status: string;
  countries: OpsCountryOption[];
  counts: { all: number; 需换链: number; 缺货: number; 异常价: number };
  openTotal: number;
  doneTotal: number;
  badgeCount: number;
  items: OpsPostReviewItem[];
  tablesVersion?: string | null;
}

export interface OpsProposalItem {
  rowId: string;
  createdAt: string;
  cc: string;
  industry: OpsIndustry;
  brand: string;
  series: string;
  model: string;
  c1: string;
  c2: string;
  c3: string;
  c4: string;
  c5: string;
  specText: string;
  proposalType: '新增型号' | '新增粒度' | string;
  proposedBy: string;
  status: '待审核' | '已通过' | '已驳回' | string;
  decidedBy: string;
  decidedAt: string;
  note: string;
}

export interface OpsProposalsView {
  items: OpsProposalItem[];
  pendingCount: number;
  tablesVersion?: string | null;
}

export type PostResolveAction =
  | 'backfill_url'
  | 'mark_na'
  | 'confirm_oos'
  | 'confirm_price_ok'
  | 'keep_url'
  | 'create_recrawl'
  | 'reopen';

const CALL_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 180_000;

async function opsCall<T>(path: string, init: RequestInit = {}, timeoutMs = CALL_TIMEOUT_MS): Promise<T> {
  if (!isServiceMode()) {
    throw new AdminApiError(403, '静态只读模式不支持运营工作台写入，请在服务端模式下使用');
  }
  let res: Response;
  try {
    res = await fetchWithTimeout(path, timeoutMs, { credentials: 'same-origin', ...init });
  } catch (e) {
    throw new AdminApiError(0, isAbortError(e) ? '服务器响应超时，请稍后重试' : '无法连接服务器');
  }
  if (res.status !== 409) noteTablesVersion(res.headers?.get?.('ETag'));
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (res.status === 401) {
    clearAuthSession('session_expired');
    throw new AdminApiError(401, '登录已失效，请重新登录');
  }
  if (!res.ok) {
    const obj = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    if (res.status !== 409 && typeof obj.currentVersion === 'string') noteTablesVersion(obj.currentVersion);
    throw new AdminApiError(
      res.status,
      typeof obj.error === 'string' ? obj.error : `请求失败 (${res.status})`,
      Array.isArray(obj.results) ? obj.results : [],
      null,
      typeof obj.code === 'string' ? obj.code : undefined,
      typeof obj.currentVersion === 'string' ? obj.currentVersion : undefined,
    );
  }
  if (body && typeof body === 'object') {
    const rec = body as { tablesVersion?: unknown };
    if (typeof rec.tablesVersion === 'string') noteTablesVersion(rec.tablesVersion);
  }
  return body as T;
}

const enc = encodeURIComponent;

export async function fetchOpsSummary(cc?: string): Promise<OpsSummaryResult> {
  const qs = cc ? `?cc=${enc(cc)}` : '';
  return opsCall<OpsSummaryResult>(`/api/ops/summary${qs}`);
}

export async function fetchPreLinks(cc: string, industry: OpsIndustry): Promise<OpsPreLinksView> {
  return opsCall<OpsPreLinksView>(`/api/ops/pre-links?cc=${enc(cc)}&ind=${enc(industry)}`);
}

export async function addOpsPlatform(payload: {
  cc: string;
  industry: OpsIndustry;
  platform: string;
}): Promise<{
  ok: boolean;
  cc: string;
  industry: string;
  platform: string;
  platforms: string[];
}> {
  return opsCall('/api/ops/platforms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function savePreLinks({ expectedVersion, ...payload }: {
  expectedVersion?: string;
  upserts?: OpsPreLinkUpsert[];
  deletes?: string[];
  skipExisting?: boolean;
  addToProductTree?: {
    industry: OpsIndustry;
    brand: string;
    series?: string;
    model: string;
    c1?: string;
    c2?: string;
    c3?: string;
    c4?: string;
    c5?: string;
  };
  proposal?: {
    cc: string;
    industry: OpsIndustry;
    brand: string;
    series?: string;
    model: string;
    c1?: string;
    c2?: string;
    c3?: string;
    c4?: string;
    c5?: string;
    proposalType?: '新增型号' | '新增粒度';
    note?: string;
  };
  reason?: string;
}): Promise<{
  ok: boolean;
  savedLinks: number;
  skippedExisting?: number;
  deletedLinks: number;
  addedToTree?: boolean;
  proposalCreated: boolean;
  tablesVersion?: string;
}> {
  return opsCall('/api/ops/pre-links/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...ifMatchHeaders(expectedVersion) },
    body: JSON.stringify(payload),
  });
}

export async function importPreLinksFile(
  file: File,
  cc: string,
  industry: OpsIndustry,
  mode: 'merge' | 'replace' = 'merge',
  expectedVersion?: string,
): Promise<{
  ok: boolean;
  mode?: string;
  sheets: string[];
  imported: number;
  deleted?: number;
  skippedBlank?: number;
  unchanged?: number;
  refined?: number;
  skippedHistorical?: number;
  skippedFocus?: number;
  linksOnly?: boolean;
  skippedConflicts?: number;
  duplicates?: number;
  issues?: Record<string, string>[];
}> {
  const buf = await file.arrayBuffer();
  return opsCall(
    `/api/ops/pre-links/import?cc=${enc(cc)}&ind=${enc(industry)}&mode=${enc(mode)}`,
    { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', ...ifMatchHeaders(expectedVersion) }, body: buf },
    UPLOAD_TIMEOUT_MS,
  );
}

export function exportPreLinksUrl(cc: string, industry: OpsIndustry, scope: 'single' | 'all' | 'maintenance' | 'catalog' = 'single'): string {
  return `/api/ops/pre-links/export?cc=${enc(cc)}&ind=${enc(industry)}&scope=${enc(scope)}`;
}

export async function fetchPostReview(params: {
  cc?: string;
  week?: string;
  status?: string;
}): Promise<OpsPostReviewView> {
  const qs = new URLSearchParams();
  if (params.cc) qs.set('cc', params.cc);
  if (params.week) qs.set('week', params.week);
  if (params.status) qs.set('status', params.status);
  const q = qs.toString();
  return opsCall<OpsPostReviewView>(`/api/ops/post-review${q ? `?${q}` : ''}`);
}

export async function resolvePostReview({ expectedVersion, ...payload }: {
  expectedVersion?: string;
  rowId: string;
  action: PostResolveAction;
  newUrl?: string;
  shop?: string;
  note?: string;
}): Promise<{
  ok: boolean;
  rowId: string;
  status: string;
  resolution: string;
  syncedLinkId?: string;
  recrawlId?: string;
}> {
  return opsCall('/api/ops/post-review/resolve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...ifMatchHeaders(expectedVersion) },
    body: JSON.stringify(payload),
  });
}

export async function importPostReviewFile(
  file: File,
  cc?: string,
  week?: string,
  expectedVersion?: string,
): Promise<{
  ok: boolean;
  sheets: string[];
  imported: number;
  countries?: string[];
  weeks?: string[];
  summary?: { new: number; update: number; unchanged: number };
  mergedLegacy?: number;
  skippedTechnical: number;
  skippedPlaceholders?: number;
  skippedSuperseded?: number;
  skippedIncomplete: number;
}> {
  const buf = await file.arrayBuffer();
  const qs = new URLSearchParams();
  if (cc && cc !== 'ALL') qs.set('cc', cc);
  if (week && week !== 'ALL') qs.set('week', week);
  qs.set('filename', file.name);
  return opsCall(
    `/api/ops/post-review/import?${qs.toString()}`,
    { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', ...ifMatchHeaders(expectedVersion) }, body: buf },
    UPLOAD_TIMEOUT_MS,
  );
}

export function exportPostReviewUrl(cc?: string, week?: string, status = 'ALL'): string {
  const qs = new URLSearchParams();
  if (cc) qs.set('cc', cc);
  if (week) qs.set('week', week);
  if (status) qs.set('status', status);
  return `/api/ops/post-review/export?${qs.toString()}`;
}

export async function fetchProposals(cc?: string): Promise<OpsProposalsView> {
  const qs = cc ? `?cc=${enc(cc)}` : '';
  return opsCall<OpsProposalsView>(`/api/ops/proposals${qs}`);
}

export async function decideProposal(payload: {
  rowId: string;
  decision: 'approve' | 'reject';
  series?: string;
  note?: string;
}): Promise<{ ok: boolean; rowId: string; status: string; addedToTree: boolean }> {
  return opsCall('/api/ops/proposals/decide', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...ifMatchHeaders() },
    body: JSON.stringify(payload),
  });
}

export function opsScreenshotUrl(filename: string): string {
  return `/api/ops/screenshot/${enc(filename)}`;
}

export function opsEmbedExtensionDownloadUrl(): string {
  return '/api/ops/embed-extension.zip';
}
