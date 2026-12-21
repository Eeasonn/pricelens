// ============================================================
// 独立发布的轻量 API 通道（仅数据配置与处理工具挂载）：
// · 与 adminApi.ts 隔离为独立叶子模块，确保 dist-dashboard 构建经入口别名裁剪后
//   绝不残留 /api/publish/* 接口声明。
// ============================================================
import * as authSession from '../auth/session';
import { clearAuthSession } from '../auth/session';
import { fetchWithTimeout, isAbortError } from './serviceMode';

export interface DashboardPublishPreview {
  workRows: number;
  dashboardRows: number;
  collapsedVersions: number;
  invalidSkipped: number;
  droppedEmptyGroups?: number;
  trustedUsedCount: number;
}

export interface DashboardPublishManifest {
  schemaMode: string;
  dashboardPriceSource?: 'from-raw' | 'direct-maintained' | string;
  publishVersion: string;
  publishedAt: string;
  operator: string;
  workTablesVersion: string;
  dashboardTablesVersion: string;
  workPriceRows: number;
  dashboardPriceRows: number;
  collapsedVersions: number;
  invalidSkipped: number;
  droppedEmptyGroups?: number;
  trustedUsedCount: number;
  rejectsCount?: number;
  effectiveSalesRows?: number;
  tableCounts?: Record<string, number>;
}

export interface DashboardPublishStatus {
  onlineEnabled?: boolean;
  appMode: 'full' | 'dashboard' | 'datatool';
  storageMode: 'csv' | 'mysql';
  targetKind: 'csv' | 'mysql';
  targetLabel: string;
  tablesVersion?: string | null;
  workTablesVersion: string | null;
  hasUnpublishedChanges?: boolean;
  hasPendingRawCommit?: boolean;
  preview: DashboardPublishPreview;
  lastPublish: DashboardPublishManifest | null;
}

export interface PublishDashboardOptions {
  expectedVersion?: string;
  commitRawFirst?: boolean;
}

export interface DashboardPublishResult {
  ok: boolean;
  targetKind: 'csv' | 'mysql';
  targetLabel: string;
  tablesVersion?: string | null;
  manifest: DashboardPublishManifest;
}

export class PublishApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const PUBLISH_TIMEOUT_MS = 180_000;
const TIMEOUT_MSG = '发布操作响应超时，请稍后重试';

async function callPublishJson<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetchWithTimeout(path, PUBLISH_TIMEOUT_MS, { credentials: 'same-origin', ...init });
  } catch (e) {
    throw new PublishApiError(0, isAbortError(e) ? TIMEOUT_MSG : '无法连接服务器');
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (res.status === 401) {
    clearAuthSession('session_expired');
    throw new PublishApiError(401, '登录已失效，请重新登录');
  }
  if (!res.ok) {
    if (res.status === 403 && typeof authSession.recheckServerSession === 'function') {
      void authSession.recheckServerSession();
    }
    const msg = (body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string')
      ? (body as { error: string }).error
      : `请求失败（${res.status}）`;
    throw new PublishApiError(res.status, msg);
  }
  return body as T;
}

export async function fetchDashboardPublishStatus(): Promise<DashboardPublishStatus> {
  return callPublishJson<DashboardPublishStatus>('/api/publish/status');
}

export async function publishDashboardData(
  target: 'auto' | 'mysql' | 'csv' = 'auto',
  opts?: PublishDashboardOptions,
): Promise<DashboardPublishResult> {
  const payload: { target: 'auto' | 'mysql' | 'csv'; commitRawFirst?: boolean } = { target };
  if (opts?.commitRawFirst !== undefined) {
    payload.commitRawFirst = opts.commitRawFirst;
  }
  return callPublishJson<DashboardPublishResult>('/api/publish/dashboard', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(opts?.expectedVersion ? { 'If-Match': `"${opts.expectedVersion}"` } : {}),
    },
    body: JSON.stringify(payload),
  });
}

export async function downloadDashboardBundleZip(): Promise<{ filename: string }> {
  let res: Response;
  try {
    res = await fetchWithTimeout('/api/publish/export-bundle', PUBLISH_TIMEOUT_MS, { credentials: 'same-origin' });
  } catch (e) {
    throw new PublishApiError(0, isAbortError(e) ? TIMEOUT_MSG : '无法连接服务器');
  }
  if (res.status === 401) {
    clearAuthSession('session_expired');
    throw new PublishApiError(401, '登录已失效，请重新登录');
  }
  if (!res.ok) {
    if (res.status === 403 && typeof authSession.recheckServerSession === 'function') {
      void authSession.recheckServerSession();
    }
    let errText = `导出失败（${res.status}）`;
    try {
      const b = (await res.json()) as { error?: unknown };
      if (typeof b?.error === 'string') errText = b.error;
    } catch {
      /* ignore */
    }
    throw new PublishApiError(res.status, errText);
  }
  const blob = await res.blob();
  const cd = res.headers.get('Content-Disposition') ?? '';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  const plain = /filename="?([^";]+)"?/i.exec(cd);
  let filename = 'PriceAgent-Dashboard-Data.zip';
  if (star) {
    try {
      filename = decodeURIComponent(star[1]);
    } catch {
      /* keep fallback */
    }
  } else if (plain && plain[1]) {
    filename = plain[1];
  }
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 1000);
  return { filename };
}

export interface OnlinePublishStatus {
  enabled: boolean;
  active?: boolean;
  phase?: 'idle' | 'preparing' | 'checking' | 'relay' | 'uploading' | 'deploying' | 'verifying' | 'success' | 'error';
  tablesVersion?: string;
  sourceVersion?: string;
  message?: string;
  site?: string;
  week?: string;
  weekRows?: number;
  rows?: number;
  unchanged?: boolean;
  publishedAt?: string;
  runId?: number;
}

export function fetchOnlineStatus(): Promise<OnlinePublishStatus> {
  return callPublishJson<OnlinePublishStatus>('/api/publish/online', { cache: 'no-store' });
}

export function publishOnline(version: string): Promise<OnlinePublishStatus> {
  return callPublishJson<OnlinePublishStatus>('/api/publish/online', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'If-Match': '"' + version + '"' },
    body: '{}',
  });
}
