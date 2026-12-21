import { applyDataPack } from './index';

const MAX_SIZE = 48 * 1024 * 1024;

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
  if (version.v !== 1 || !/^[a-f0-9]{64}$/.test(version.sha256)
    || !Number.isSafeInteger(version.size) || version.size <= 0 || version.size > MAX_SIZE
    || !Number.isSafeInteger(version.rows) || version.rows <= 0 || !Number.isFinite(Date.parse(version.publishedAt))) {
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

/** Same-origin static files only. An interrupted rollout must not fall back to a built-in historic week. */
export async function loadPagesSnapshot(): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      const version = await readVersion();
      const bytes = await readFile(version.sha256 + '.json', version.size, attempt > 0);
      await verifyPagesSnapshot(bytes, version);
      const pack = JSON.parse(new TextDecoder().decode(bytes));
      const result = applyDataPack({ ...pack, generatedAt: version.publishedAt, tablesVersion: version.sha256 });
      if (!result.ok) throw new Error(result.error);
      if (result.counts.factWeekly !== version.rows) throw new Error('已发布价格条数不一致');
      return;
    } catch (error) {
      if (attempt >= 1) throw error;
      await new Promise((resolve) => window.setTimeout(resolve, 800));
    }
  }
}
