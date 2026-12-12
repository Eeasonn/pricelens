// ============================================================
// F2 报告截图二进制/DataURL 媒体仓（零依赖 IndexedDB + 内存镜像降级）：
// · 将每页 2× Retina PNG（数百 KB ~ 数 MB）从 localStorage 剥离至 IndexedDB，
//   彻底消除 LPL3.ui.briefing / LPL3.ui.briefingDecks 挤爆 5 MB 配额连坐 LPL3.filters 的隐患；
// · 内置同步 Map 内存镜像：SSR / jsdom 单测 / 浏览器隐私受限模式下零报错无缝回退。
// ============================================================

export const BRIEFING_MEDIA_DB = 'pricelens-briefing-media';
export const BRIEFING_MEDIA_STORE = 'blobs';
const DB_VERSION = 1;

const memoryBlobs = new Map<string, string>();

let cachedFactory: IDBFactory | null = null;
let dbPromise: Promise<IDBDatabase | null> | null = null;

function getIdbFactory(): IDBFactory | null {
  try {
    if (typeof indexedDB !== 'undefined' && indexedDB !== null && typeof indexedDB.open === 'function') {
      return indexedDB;
    }
  } catch {
    /* 受限沙箱访问 indexedDB 可能抛 SecurityError */
  }
  return null;
}

function openMediaDb(): Promise<IDBDatabase | null> {
  const factory = getIdbFactory();
  if (!factory) return Promise.resolve(null);
  if (dbPromise && cachedFactory === factory) return dbPromise;

  cachedFactory = factory;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null): void => {
      if (settled) return;
      settled = true;
      if (!db && cachedFactory === factory) {
        dbPromise = null;
      }
      resolve(db);
    };

    try {
      const req = factory.open(BRIEFING_MEDIA_DB, DB_VERSION);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(BRIEFING_MEDIA_STORE)) {
            db.createObjectStore(BRIEFING_MEDIA_STORE);
          }
        } catch {
          /* ignore upgrade failure */
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            /* ignore */
          }
          if (cachedFactory === factory) dbPromise = null;
        };
        finish(db);
      };
      req.onerror = () => finish(null);
      req.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });
  return dbPromise;
}

/** 同步读取内存镜像（供初始化首帧或无 IndexedDB 环境零延迟命中） */
export function getMediaBlobSync(key: string): string | undefined {
  return memoryBlobs.get(key);
}

/** 写入或更新媒体 DataURL（同步更新内存镜像 + 异步落盘 IndexedDB） */
export async function putMediaBlob(key: string, dataUrl: string): Promise<void> {
  if (!key || !dataUrl) return;
  memoryBlobs.set(key, dataUrl);
  const db = await openMediaDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(BRIEFING_MEDIA_STORE, 'readwrite');
      const store = tx.objectStore(BRIEFING_MEDIA_STORE);
      store.put(dataUrl, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** 读取媒体 DataURL（优先内存镜像，未命中时从 IndexedDB 异步加载并回填缓存） */
export async function getMediaBlob(key: string): Promise<string | undefined> {
  if (!key) return undefined;
  const mem = memoryBlobs.get(key);
  if (mem !== undefined) return mem;
  const db = await openMediaDb();
  if (!db) return undefined;
  return new Promise<string | undefined>((resolve) => {
    try {
      const tx = db.transaction(BRIEFING_MEDIA_STORE, 'readonly');
      const store = tx.objectStore(BRIEFING_MEDIA_STORE);
      const req = store.get(key);
      req.onsuccess = () => {
        const val = typeof req.result === 'string' && req.result.length > 0 ? req.result : undefined;
        if (val !== undefined) memoryBlobs.set(key, val);
        resolve(val);
      };
      req.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

/** 删除指定键的媒体缓存 */
export async function deleteMediaBlob(key: string): Promise<void> {
  if (!key) return;
  memoryBlobs.delete(key);
  const db = await openMediaDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(BRIEFING_MEDIA_STORE, 'readwrite');
      const store = tx.objectStore(BRIEFING_MEDIA_STORE);
      store.delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** 清理不在 keepKeys 集合内的孤儿媒体项 */
export async function pruneMediaBlobs(keepKeys: Iterable<string>): Promise<void> {
  const keep = keepKeys instanceof Set ? keepKeys : new Set(keepKeys);
  for (const k of [...memoryBlobs.keys()]) {
    if (!keep.has(k)) memoryBlobs.delete(k);
  }
  const db = await openMediaDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(BRIEFING_MEDIA_STORE, 'readwrite');
      const store = tx.objectStore(BRIEFING_MEDIA_STORE);
      if (typeof store.getAllKeys === 'function') {
        const req = store.getAllKeys();
        req.onsuccess = () => {
          const allKeys = Array.isArray(req.result) ? req.result : [];
          for (const k of allKeys) {
            if (typeof k === 'string' && !keep.has(k)) {
              store.delete(k);
            }
          }
        };
      } else if (typeof store.openCursor === 'function') {
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return;
          if (typeof cursor.key === 'string' && !keep.has(cursor.key)) {
            cursor.delete();
          }
          cursor.continue();
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** 仅供单测模拟冷启动（清空内存镜像以验证从 IndexedDB 异步回填） */
export function clearMediaMemoryForTest(): void {
  memoryBlobs.clear();
}
