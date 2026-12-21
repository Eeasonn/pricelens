import { applyDataPack } from './index';
import { hasBlockingOverlay } from './serviceMode';

const MAX_SIZE = 48 * 1024 * 1024;
const CHECK_INTERVAL = 15_000;

interface PublishedVersion {
  v: number;
  sha256: string;
  size: number;
  rows: number;
  publishedAt: string;
}

async function readFile(name: string, bytesLimit: number, fresh: boolean): Promise<ArrayBuffer> {
  const address = new URL('published/' + name, document.baseURI);
  if (fresh) address.searchParams.set('v', String(Date.now()));
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 60_000);
  try {
    const response = await fetch(address, {
      cache: fresh ? 'no-store' : 'default',
      credentials: 'omit',
      mode: 'same-origin',
      redirect: 'error',
      signal: controller.signal,
    });
    if (!response.ok) throw new Error('看板文件还未同步');
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > bytesLimit) throw new Error('看板文件大小异常');
    return bytes;
  } finally {
    window.clearTimeout(timer);
  }
}

async function readVersion(): Promise<PublishedVersion> {
  const version = JSON.parse(new TextDecoder().decode(await readFile('current.json', 32768, true))) as PublishedVersion;
  if (version.v !== 1 || typeof version.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(version.sha256)
    || !Number.isSafeInteger(version.size) || version.size <= 0 || version.size > MAX_SIZE
    || !Number.isSafeInteger(version.rows) || version.rows <= 0
    || typeof version.publishedAt !== 'string' || !Number.isFinite(Date.parse(version.publishedAt))) {
    throw new Error('看板版本无效');
  }
  return version;
}

export async function verifyPagesSnapshot(bytes: ArrayBuffer, version: PublishedVersion): Promise<void> {
  if (bytes.byteLength !== version.size) throw new Error('数据未下载完整');
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const sha = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
  if (sha !== version.sha256) throw new Error('线上看板数据校验失败');
}

async function fetchChecked(version: PublishedVersion, fresh: boolean) {
  const bytes = await readFile(version.sha256 + '.json', version.size, fresh);
  await verifyPagesSnapshot(bytes, version);
  return JSON.parse(new TextDecoder().decode(bytes));
}

function install(pack: unknown, version: PublishedVersion): void {
  if (!pack || typeof pack !== 'object') throw new Error('看板数据格式异常');
  const result = applyDataPack({ ...pack, generatedAt: version.publishedAt, tablesVersion: version.sha256 }, version.rows);
  if (!result.ok) throw new Error(result.error);
}

function canUpdate(): boolean {
  return document.visibilityState === 'visible' && !hasBlockingOverlay({ ignorePassivePopovers: true })
    && !document.activeElement?.matches('input:not([readonly]):not([aria-expanded="false"]), textarea:not([readonly]), select, [contenteditable="true"]')
    && !document.querySelector('.ant-select-open, .ant-picker-dropdown:not(.ant-picker-dropdown-hidden)');
}

/** Only the public dashboard watches static files. A failed read must not clear a live comparison. */
export function watchPagesSnapshot(initial: PublishedVersion): () => void {
  let current = initial;
  let checking = false;
  let stopped = false;
  const check = async () => {
    if (stopped || checking || document.visibilityState !== 'visible') return;
    checking = true;
    try {
      const next = await readVersion();
      if (stopped || Date.parse(next.publishedAt) <= Date.parse(current.publishedAt)) return;
      if (next.sha256 === current.sha256) {
        current = next;
        return;
      }
      if (!canUpdate()) return;
      const pack = await fetchChecked(next, true);
      if (stopped || !canUpdate()) return;
      // Pages may have switched versions again while the workbook was downloading.
      const live = await readVersion();
      if (stopped || live.sha256 !== next.sha256 || live.publishedAt !== next.publishedAt
          || live.size !== next.size || live.rows !== next.rows || !canUpdate()) return;
      install(pack, next);
      current = next;
    } catch {
      // A partial deployment, cached 404 or network outage is safe to retry on the next tick.
    } finally {
      checking = false;
    }
  };
  const timer = window.setInterval(check, CHECK_INTERVAL);
  document.addEventListener('visibilitychange', check);
  window.addEventListener('online', check);
  window.addEventListener('focus', check);
  window.addEventListener('pageshow', check);
  return () => {
    stopped = true;
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', check);
    window.removeEventListener('online', check);
    window.removeEventListener('focus', check);
    window.removeEventListener('pageshow', check);
  };
}

let stopWatching: (() => void) | undefined;

/** Same-origin static files only. An interrupted rollout must not fall back to a built-in historic week. */
export async function loadPagesSnapshot(): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      const version = await readVersion();
      install(await fetchChecked(version, attempt > 0), version);
      stopWatching?.();
      stopWatching = watchPagesSnapshot(version);
      return;
    } catch (error) {
      if (attempt >= 1) throw error;
      await new Promise((resolve) => window.setTimeout(resolve, 800));
    }
  }
}
