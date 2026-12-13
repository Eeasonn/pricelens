// ============================================================
// F2 报告状态仓（useSyncExternalStore）：
// · 负责报告页面增删改、按国家自动归组插入、上下换序、套组保存/载入（上限 10 套）；
// · 负责「调出修改」编辑会话（editingSlideId + recipeBeforeEdit）；点击调出修改时自动收起浮板把满宽画布还给用户；
// · 加入新页默认不强制弹开面板（通过 lastAddedAt 触发 F2 水银柱轻脉冲反馈，连续多国不打断）；
// · 支持浮卡（popover）/ 横向 16:9 胶片轨（filmstrip）双视图切换；
// · 元数据与配方持久化至 localStorage LPL3.ui.briefing / LPL3.ui.briefingDecks（剥离大图防 5MB 配额挤占），
//   高清截图 DataURL 异步存取于 IndexedDB 媒体仓（mediaDb.ts，含内存镜像降级）。
// ============================================================
import { useSyncExternalStore } from 'react';
import { AUTH_CHANGED_EVENT, currentSession } from '../auth/session';
import {
  deleteMediaBlob,
  getMediaBlob,
  getMediaBlobSync,
  pruneMediaBlobs,
  putMediaBlob,
} from './mediaDb';
import type {
  BriefingFilterRecipe,
  BriefingSlide,
  DeckRenderSlide,
  SavedBriefingDeck,
} from './types';

export const BRIEFING_STATE_KEY = 'LPL3.ui.briefing';
export const BRIEFING_STORAGE_KEY = BRIEFING_STATE_KEY;
export const BRIEFING_DECKS_KEY = 'LPL3.ui.briefingDecks';
export const BRIEFING_DECK_CAP = 10;
export const BRIEFING_TABLE_ROWS_PER_SLIDE = 10;

export type BriefingPanelLayout = 'popover' | 'filmstrip';

export interface BriefingStoreState {
  /** 报告编排浮板是否展开（默认收起，永不挤压主图） */
  open: boolean;
  /** 展开形态：右下紧凑浮卡（popover，默认）或 底部横向 16:9 胶片轨（filmstrip） */
  panelLayout: BriefingPanelLayout;
  /** 按国家自动插入 W49 章节封面页 */
  autoCountryCover: boolean;
  /** 当前报告页面列表 */
  slides: BriefingSlide[];
  /** 已保存的报告编排套组（最多 10 套） */
  decks: SavedBriefingDeck[];
  /** 当前激活（刚载入或刚保存）的套组 ID */
  activeDeckId: string | null;
  /** 当前激活套组处于洁净未修改态时的内容签名 */
  activeDeckCleanSig: string | null;
  /** 当前正在「调出修改」的报告页 ID */
  editingSlideId: string | null;
  /** 进入「调出修改」前的看板配方（退出修改时可无损恢复） */
  recipeBeforeEdit: BriefingFilterRecipe | null;
  /** 最近一次加入报告的时间戳（用于触发 F2 水银柱微脉冲动效） */
  lastAddedAt: number;
}

const newId = (prefix: string): string =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

export const slideMediaKey = (slideId: string): string => `slide:${slideId}`;
export const deckSlideMediaKey = (deckId: string, slideId: string): string => `deck:${deckId}:${slideId}`;

function stripSlideMedia(slide: BriefingSlide): Omit<BriefingSlide, 'imageDataUrl'> {
  const { imageDataUrl: _drop, ...rest } = slide;
  void _drop;
  return rest;
}

/** 计算报告内容与封面开关的稳定签名（剥离 imageDataUrl，异步回填高清图不会误标已修改） */
export function computeBriefingDeckSig(slides: readonly BriefingSlide[], autoCountryCover: boolean): string {
  return JSON.stringify({
    autoCountryCover,
    slides: slides.map(stripSlideMedia),
  });
}

/** 当前已载入套组是否在载入/保存后发生了修改 */
export function isBriefingDeckDirty(
  s: Pick<BriefingStoreState, 'slides' | 'autoCountryCover' | 'activeDeckId' | 'activeDeckCleanSig'>,
): boolean {
  if (!s.activeDeckId) return false;
  return computeBriefingDeckSig(s.slides, s.autoCountryCover) !== s.activeDeckCleanSig;
}

/** 当前报告是否存在尚未保存到激活套组的页面改动（用于载入其他套组前的覆盖保护确认） */
export function hasUnsavedBriefingChanges(
  s: Pick<BriefingStoreState, 'slides' | 'autoCountryCover' | 'activeDeckId' | 'activeDeckCleanSig'>,
): boolean {
  if (s.slides.length === 0) return false;
  if (!s.activeDeckId || !s.activeDeckCleanSig) return true;
  return computeBriefingDeckSig(s.slides, s.autoCountryCover) !== s.activeDeckCleanSig;
}

function collectActiveMediaKeys(s: Pick<BriefingStoreState, 'slides' | 'decks'>): Set<string> {
  const keep = new Set<string>();
  for (const slide of s.slides) {
    keep.add(slideMediaKey(slide.id));
  }
  for (const deck of s.decks) {
    for (const slide of deck.slides) {
      keep.add(deckSlideMediaKey(deck.id, slide.id));
    }
  }
  return keep;
}

function isSlideLike(v: unknown): v is BriefingSlide {
  if (typeof v !== 'object' || v === null) return false;
  const s = v as BriefingSlide;
  return typeof s.id === 'string'
    && typeof s.countryCode === 'string'
    && typeof s.title === 'string'
    && typeof s.recipe === 'object'
    && s.recipe !== null;
}

function hydrateDeckSlideLazy(s: BriefingSlide, mediaKey: string): BriefingSlide {
  if (typeof s.imageDataUrl === 'string' && s.imageDataUrl.length > 0) {
    // 兼容历史内联缓存：自动迁移入媒体仓，内存中已存套组仅保留轻量元数据，不常驻大图 DataURL
    void putMediaBlob(mediaKey, s.imageDataUrl);
  }
  return stripSlideMedia(s);
}
function hydrateSlideSync(s: BriefingSlide, mediaKey: string): BriefingSlide {
  if (typeof s.imageDataUrl === 'string' && s.imageDataUrl.length > 0) {
    // 兼容历史内联缓存：自动迁移入媒体仓，下次持久化自动剥离
    void putMediaBlob(mediaKey, s.imageDataUrl);
    return s;
  }
  const cached = getMediaBlobSync(mediaKey);
  return cached ? { ...s, imageDataUrl: cached } : s;
}

function readPersistedState(): Pick<
  BriefingStoreState,
  'autoCountryCover' | 'slides' | 'panelLayout' | 'activeDeckId' | 'activeDeckCleanSig'
> {
  try {
    const raw = localStorage.getItem(BRIEFING_STATE_KEY);
    if (!raw) {
      return {
        autoCountryCover: true,
        slides: [],
        panelLayout: 'popover',
        activeDeckId: null,
        activeDeckCleanSig: null,
      };
    }
    const parsed = JSON.parse(raw) as {
      autoCountryCover?: unknown;
      slides?: unknown;
      panelLayout?: unknown;
      activeDeckId?: unknown;
      activeDeckCleanSig?: unknown;
    };
    const slides = Array.isArray(parsed.slides)
      ? parsed.slides.filter(isSlideLike).map((s) => hydrateSlideSync(s, slideMediaKey(s.id)))
      : [];
    const panelLayout: BriefingPanelLayout = parsed.panelLayout === 'filmstrip' ? 'filmstrip' : 'popover';
    return {
      autoCountryCover: typeof parsed.autoCountryCover === 'boolean' ? parsed.autoCountryCover : true,
      slides,
      panelLayout,
      activeDeckId: typeof parsed.activeDeckId === 'string' && parsed.activeDeckId ? parsed.activeDeckId : null,
      activeDeckCleanSig:
        typeof parsed.activeDeckCleanSig === 'string' && parsed.activeDeckCleanSig ? parsed.activeDeckCleanSig : null,
    };
  } catch {
    return {
      autoCountryCover: true,
      slides: [],
      panelLayout: 'popover',
      activeDeckId: null,
      activeDeckCleanSig: null,
    };
  }
}

function readPersistedDecks(): SavedBriefingDeck[] {
  try {
    const raw = localStorage.getItem(BRIEFING_DECKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (d): d is SavedBriefingDeck =>
          typeof d === 'object' && d !== null
          && typeof (d as SavedBriefingDeck).id === 'string'
          && typeof (d as SavedBriefingDeck).name === 'string'
          && Array.isArray((d as SavedBriefingDeck).slides),
      )
      .map((d) => ({
        ...d,
        autoCountryCover: typeof d.autoCountryCover === 'boolean' ? d.autoCountryCover : true,
        savedAt: typeof d.savedAt === 'number' && Number.isFinite(d.savedAt) ? d.savedAt : 0,
        slides: d.slides
          .filter(isSlideLike)
          .map((s) => hydrateDeckSlideLazy(s, deckSlideMediaKey(d.id, s.id))),
      }))
      .filter((d) => d.slides.length > 0);
  } catch {
    return [];
  }
}

let knownSlideIds = new Set<string>();
let knownDeckIds = new Set<string>();

function createInitialState(): BriefingStoreState {
  const base = typeof window !== 'undefined'
    ? readPersistedState()
    : {
        autoCountryCover: true,
        slides: [],
        panelLayout: 'popover' as const,
        activeDeckId: null,
        activeDeckCleanSig: null,
      };
  const decks = typeof window !== 'undefined' ? readPersistedDecks() : [];
  const validActiveId = base.activeDeckId && decks.some((d) => d.id === base.activeDeckId) ? base.activeDeckId : null;
  knownSlideIds = new Set(base.slides.map((s) => s.id));
  knownDeckIds = new Set(decks.map((d) => d.id));
  return {
    open: false,
    panelLayout: base.panelLayout,
    autoCountryCover: base.autoCountryCover,
    slides: base.slides,
    decks,
    activeDeckId: validActiveId,
    activeDeckCleanSig: validActiveId ? base.activeDeckCleanSig : null,
    editingSlideId: null,
    recipeBeforeEdit: null,
    lastAddedAt: 0,
  };
}

let state: BriefingStoreState = createInitialState();
const listeners = new Set<() => void>();
let hydrationGen = 0;
let inFlightHydration: Promise<void> | null = null;

/** 合并内存与最新 localStorage 的活跃媒体键集合，防止跨标签页误删其他标签页新增的截图 Blob */
function collectSafeKeepMediaKeys(memState: Pick<BriefingStoreState, 'slides' | 'decks'>): Set<string> {
  const keep = collectActiveMediaKeys(memState);
  if (typeof window !== 'undefined') {
    const diskSlides = readPersistedState().slides;
    const diskDecks = readPersistedDecks();
    for (const k of collectActiveMediaKeys({ slides: diskSlides, decks: diskDecks })) {
      keep.add(k);
    }
  }
  return keep;
}

function insertSlideGroupedByCountry(list: readonly BriefingSlide[], slide: BriefingSlide): BriefingSlide[] {
  let lastSameIdx = -1;
  for (let i = 0; i < list.length; i += 1) {
    if (list[i].countryCode === slide.countryCode) lastSameIdx = i;
  }
  return lastSameIdx >= 0
    ? [...list.slice(0, lastSameIdx + 1), slide, ...list.slice(lastSameIdx + 1)]
    : [...list, slide];
}

/** 写入前先与最新 localStorage 对齐合并其他标签页新增/更新的页面，避免后写覆盖先写 */
function reconcileSlidesWithDisk(
  memSlides: readonly BriefingSlide[],
  excludeIds?: ReadonlySet<string>,
): BriefingSlide[] {
  if (typeof window === 'undefined') return [...memSlides];
  const diskSlides = readPersistedState().slides;
  if (diskSlides.length === 0) return [...memSlides];
  const diskById = new Map(diskSlides.map((s) => [s.id, s]));
  let merged = memSlides.map((ms) => {
    const ds = diskById.get(ms.id);
    if (!ds) return ms;
    if ((ds.updatedAt ?? 0) > (ms.updatedAt ?? 0)) {
      return ds.imageDataUrl ? ds : { ...ds, imageDataUrl: ms.imageDataUrl };
    }
    return ms;
  });
  const memIdSet = new Set(merged.map((s) => s.id));
  for (const ds of diskSlides) {
    if (excludeIds?.has(ds.id)) continue;
    if (!memIdSet.has(ds.id) && !knownSlideIds.has(ds.id)) {
      merged = insertSlideGroupedByCountry(merged, ds);
      memIdSet.add(ds.id);
    }
  }
  return merged;
}

function reconcileDecksWithDisk(
  memDecks: readonly SavedBriefingDeck[],
  excludeDeckIds?: ReadonlySet<string>,
): SavedBriefingDeck[] {
  if (typeof window === 'undefined') return [...memDecks];
  const diskDecks = readPersistedDecks();
  if (diskDecks.length === 0) return [...memDecks];
  const diskById = new Map(diskDecks.map((d) => [d.id, d]));
  const merged = memDecks.map((md) => {
    const dd = diskById.get(md.id);
    if (!dd) return md;
    return (dd.savedAt ?? 0) > (md.savedAt ?? 0) ? dd : md;
  });
  const memIdSet = new Set(merged.map((d) => d.id));
  for (const dd of diskDecks) {
    if (excludeDeckIds?.has(dd.id)) continue;
    if (!memIdSet.has(dd.id) && !knownDeckIds.has(dd.id)) {
      merged.push(dd);
      memIdSet.add(dd.id);
    }
  }
  return merged.slice(0, BRIEFING_DECK_CAP);
}

function persistState(next: BriefingStoreState): void {
  knownSlideIds = new Set(next.slides.map((s) => s.id));
  try {
    localStorage.setItem(
      BRIEFING_STATE_KEY,
      JSON.stringify({
        autoCountryCover: next.autoCountryCover,
        panelLayout: next.panelLayout,
        activeDeckId: next.activeDeckId,
        activeDeckCleanSig: next.activeDeckCleanSig,
        slides: next.slides.map(stripSlideMedia),
      }),
    );
  } catch {
    /* 存储完全不可用时仅内存生效 */
  }
}

function persistDecks(decks: SavedBriefingDeck[]): void {
  knownDeckIds = new Set(decks.map((d) => d.id));
  try {
    const lite = decks.map((d) => ({
      ...d,
      slides: d.slides.map(stripSlideMedia),
    }));
    localStorage.setItem(BRIEFING_DECKS_KEY, JSON.stringify(lite));
  } catch {
    /* ignore */
  }
}

function setState(
  updater: (prev: BriefingStoreState) => BriefingStoreState,
  opts?: { saveSlides?: boolean; saveDecks?: boolean },
): void {
  const next = updater(state);
  if (next === state) return;
  state = next;
  if (opts?.saveSlides) persistState(next);
  if (opts?.saveDecks) persistDecks(next.decks);
  listeners.forEach((l) => l());
}

/** 从 IndexedDB 异步回填冷启动页面的高清截图（默认冷启动仅回填当前活跃 slides，避免把 10 套已存套组大图常驻载入内存） */
export function hydrateBriefingMedia(opts?: { includeDecks?: boolean }): Promise<void> {
  const includeDecks = opts?.includeDecks ?? true;
  const gen = ++hydrationGen;
  const snapshotSlides = state.slides;
  const snapshotDecks = includeDecks ? state.decks : [];

  const task = (async (): Promise<void> => {
    const slideUpdates = new Map<string, string>();
    await Promise.all(
      snapshotSlides.map(async (s) => {
        if (s.captureKind === 'table' || s.imageDataUrl) return;
        const blob = await getMediaBlob(slideMediaKey(s.id));
        if (blob) slideUpdates.set(s.id, blob);
      }),
    );

    const deckUpdates = new Map<string, string>();
    if (includeDecks) {
      await Promise.all(
        snapshotDecks.flatMap((d) =>
          d.slides.map(async (s) => {
            if (s.captureKind === 'table' || s.imageDataUrl) return;
            const k = deckSlideMediaKey(d.id, s.id);
            const blob = (await getMediaBlob(k)) ?? (await getMediaBlob(slideMediaKey(s.id)));
            if (blob) deckUpdates.set(k, blob);
          }),
        ),
      );
    }

    if (gen !== hydrationGen) return;
    if (slideUpdates.size === 0 && deckUpdates.size === 0) return;

    setState((prev) => {
      let changed = false;
      const nextSlides = prev.slides.map((s) => {
        if (s.captureKind === 'table' || s.imageDataUrl) return s;
        const hit = slideUpdates.get(s.id);
        if (!hit) return s;
        changed = true;
        return { ...s, imageDataUrl: hit };
      });
      const nextDecks = includeDecks
        ? prev.decks.map((d) => {
            let deckChanged = false;
            const nextDeckSlides = d.slides.map((s) => {
              if (s.captureKind === 'table' || s.imageDataUrl) return s;
              const hit = deckUpdates.get(deckSlideMediaKey(d.id, s.id));
              if (!hit) return s;
              deckChanged = true;
              return { ...s, imageDataUrl: hit };
            });
            if (!deckChanged) return d;
            changed = true;
            return { ...d, slides: nextDeckSlides };
          })
        : prev.decks;
      return changed ? { ...prev, slides: nextSlides, decks: nextDecks } : prev;
    });
  })().finally(() => {
    if (inFlightHydration === task) {
      inFlightHydration = null;
    }
  });

  inFlightHydration = task;
  return task;
}

/** 确保当前活跃报告页的 IndexedDB 截图均已回填完毕（防刷新后秒点导出 PPTX 落入空截图占位；不加载未激活套组大图） */
export async function ensureBriefingMediaHydrated(): Promise<void> {
  const hasMissing = (): boolean =>
    state.slides.some((s) => s.captureKind !== 'table' && !s.imageDataUrl);
  if (!hasMissing()) return;
  if (inFlightHydration) {
    await inFlightHydration;
    if (!hasMissing()) return;
  }
  await hydrateBriefingMedia({ includeDecks: false });
}

if (typeof window !== 'undefined') {
  void hydrateBriefingMedia({ includeDecks: false });
  const closeOnAuthLogout = (): void => {
    if (currentSession() === null) {
      setState((prev) =>
        prev.open || prev.editingSlideId !== null || prev.recipeBeforeEdit !== null
          ? { ...prev, open: false, editingSlideId: null, recipeBeforeEdit: null }
          : prev,
      );
    }
  };
  window.addEventListener(AUTH_CHANGED_EVENT, closeOnAuthLogout);
  window.addEventListener('lpl:auth-changed', closeOnAuthLogout);
  // 跨标签页同步 LPL3.ui.briefing 与 LPL3.ui.briefingDecks，保留本页 open / editingSlideId UI 态
  window.addEventListener('storage', (e: StorageEvent) => {
    if (e.key !== null && e.key !== BRIEFING_STATE_KEY && e.key !== BRIEFING_DECKS_KEY) return;
    const diskBase = readPersistedState();
    const diskDecks = readPersistedDecks();
    knownSlideIds = new Set(diskBase.slides.map((s) => s.id));
    knownDeckIds = new Set(diskDecks.map((d) => d.id));
    setState((prev) => {
      const prevSlideById = new Map(prev.slides.map((s) => [s.id, s]));
      const nextSlides = diskBase.slides.map((ds) => {
        if (ds.imageDataUrl) return ds;
        const old = prevSlideById.get(ds.id);
        if (old?.imageDataUrl && old.updatedAt === ds.updatedAt) {
          return { ...ds, imageDataUrl: old.imageDataUrl };
        }
        return ds;
      });
      const validActiveId =
        diskBase.activeDeckId && diskDecks.some((d) => d.id === diskBase.activeDeckId)
          ? diskBase.activeDeckId
          : null;
      return {
        ...prev,
        panelLayout: diskBase.panelLayout,
        autoCountryCover: diskBase.autoCountryCover,
        slides: nextSlides,
        decks: diskDecks,
        activeDeckId: validActiveId,
        activeDeckCleanSig: validActiveId ? diskBase.activeDeckCleanSig : null,
        open: prev.open,
        editingSlideId: prev.editingSlideId,
        recipeBeforeEdit: prev.recipeBeforeEdit,
      };
    });
    void hydrateBriefingMedia({ includeDecks: false });
  });
}

export function subscribeBriefing(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getBriefingSnapshot(): BriefingStoreState {
  return state;
}

export function useBriefingStore(): BriefingStoreState {
  return useSyncExternalStore(subscribeBriefing, getBriefingSnapshot);
}

/** 测试或清理用：重置内存仓并重读当前 localStorage（冷启动仅回填当前活跃 slides，不预载全部套组大图） */
export function resetBriefingStoreForTest(): void {
  state = createInitialState();
  listeners.forEach((l) => l());
  void hydrateBriefingMedia({ includeDecks: false });
}

export function setBriefingOpen(open: boolean): void {
  setState((prev) => ({ ...prev, open }));
}

export function toggleBriefingOpen(): void {
  setState((prev) => ({ ...prev, open: !prev.open }));
}

export function setBriefingPanelLayout(panelLayout: BriefingPanelLayout): void {
  setState((prev) => ({ ...prev, panelLayout }), { saveSlides: true });
}

export function setAutoCountryCover(enabled: boolean): void {
  setState((prev) => ({ ...prev, autoCountryCover: enabled }), { saveSlides: true });
}

/** 加入报告：同国家自动聚拢插入该国最后一页之后，不强行弹开面板打断多国连收 */
export function addBriefingSlide(
  input: Omit<BriefingSlide, 'id' | 'createdAt' | 'updatedAt'>,
): BriefingSlide {
  const now = Date.now();
  const slide: BriefingSlide = {
    ...input,
    id: newId('slide'),
    createdAt: now,
    updatedAt: now,
  };
  if (slide.imageDataUrl) {
    void putMediaBlob(slideMediaKey(slide.id), slide.imageDataUrl);
  }
  setState(
    (prev) => {
      const baseSlides = reconcileSlidesWithDisk(prev.slides);
      const nextSlides = insertSlideGroupedByCountry(baseSlides, slide);
      return {
        ...prev,
        slides: nextSlides,
        lastAddedAt: now,
      };
    },
    { saveSlides: true },
  );
  return slide;
}

/** 更新已有报告页（含原地改标题、或「调出修改」后保存覆盖图像/配方/表格；若跨国修改则自动重聚拢防重复封面） */
export function updateBriefingSlide(
  id: string,
  patch: Partial<Omit<BriefingSlide, 'id' | 'createdAt'>>,
): void {
  if ('captureKind' in patch || 'imageDataUrl' in patch) {
    hydrationGen += 1;
  }
  if ('imageDataUrl' in patch) {
    if (patch.imageDataUrl) {
      void putMediaBlob(slideMediaKey(id), patch.imageDataUrl);
    } else {
      void deleteMediaBlob(slideMediaKey(id));
    }
  }
  setState(
    (prev) => {
      const baseSlides = reconcileSlidesWithDisk(prev.slides);
      const idx = baseSlides.findIndex((s) => s.id === id);
      if (idx < 0) return prev;
      const prevSlide = baseSlides[idx];
      const updated: BriefingSlide = { ...prevSlide, ...patch, updatedAt: Date.now() };
      if (patch.countryCode && patch.countryCode !== prevSlide.countryCode) {
        const rest = baseSlides.filter((s) => s.id !== id);
        const nextSlides = insertSlideGroupedByCountry(rest, updated);
        return { ...prev, slides: nextSlides };
      }
      return {
        ...prev,
        slides: baseSlides.map((s, i) => (i === idx ? updated : s)),
      };
    },
    { saveSlides: true },
  );
}

/** 删除单页（若恰好正在修改此页，同步退出修改会话；删空后自动收起空浮板） */
export function removeBriefingSlide(id: string): void {
  hydrationGen += 1;
  void deleteMediaBlob(slideMediaKey(id));
  setState(
    (prev) => {
      const baseSlides = reconcileSlidesWithDisk(prev.slides, new Set([id]));
      const nextSlides = baseSlides.filter((s) => s.id !== id);
      return {
        ...prev,
        slides: nextSlides,
        open: nextSlides.length === 0 && prev.decks.length === 0 ? false : prev.open,
        editingSlideId: prev.editingSlideId === id ? null : prev.editingSlideId,
        recipeBeforeEdit: prev.editingSlideId === id ? null : prev.recipeBeforeEdit,
      };
    },
    { saveSlides: true },
  );
}

/** 上移 / 下移一页 */
export function moveBriefingSlide(id: string, dir: -1 | 1): void {
  setState(
    (prev) => {
      const baseSlides = reconcileSlidesWithDisk(prev.slides);
      const idx = baseSlides.findIndex((s) => s.id === id);
      if (idx < 0) return prev;
      const to = idx + dir;
      if (to < 0 || to >= baseSlides.length) return prev;
      const next = [...baseSlides];
      const [item] = next.splice(idx, 1);
      next.splice(to, 0, item);
      return { ...prev, slides: next };
    },
    { saveSlides: true },
  );
}

/** 清空当前报告 */
export function clearBriefingSlides(): void {
  hydrationGen += 1;
  setState(
    (prev) => ({
      ...prev,
      slides: [],
      activeDeckId: null,
      activeDeckCleanSig: null,
      open: prev.decks.length > 0 ? prev.open : false,
      editingSlideId: null,
      recipeBeforeEdit: null,
    }),
    { saveSlides: true },
  );
  void pruneMediaBlobs(collectSafeKeepMediaKeys(state));
}

/** 进入「调出修改」会话：自动收起报告浮板把完整画布让给用户修改 */
export function startEditingBriefingSlide(id: string, currentRecipe: BriefingFilterRecipe | null): void {
  setState((prev) => ({
    ...prev,
    open: false,
    editingSlideId: id,
    recipeBeforeEdit: prev.editingSlideId ? prev.recipeBeforeEdit : currentRecipe,
  }));
}

/** 退出「调出修改」会话 */
export function stopEditingBriefingSlide(): BriefingFilterRecipe | null {
  const restore = state.recipeBeforeEdit;
  setState((prev) => ({
    ...prev,
    editingSlideId: null,
    recipeBeforeEdit: null,
  }));
  return restore;
}

/** 保存当前报告编排为可复用套组（上限 10 套；同名覆盖并同步标记当前套组为已保存洁净态） */
export function saveBriefingDeck(rawName: string): { ok: true; updated: boolean; deck: SavedBriefingDeck } | { ok: false; message: string } {
  const name = rawName.trim();
  if (!name) return { ok: false, message: '请输入报告套组名称' };
  if (state.slides.length === 0) return { ok: false, message: '当前报告为空，无法保存' };
  const currentDecks = reconcileDecksWithDisk(state.decks);
  const existingIdx = currentDecks.findIndex((d) => d.name === name);
  if (existingIdx < 0 && currentDecks.length >= BRIEFING_DECK_CAP) {
    return { ok: false, message: `已存满 ${BRIEFING_DECK_CAP} 套报告，请先删除旧套组后再保存` };
  }
  const deckId = existingIdx >= 0 ? currentDecks[existingIdx].id : newId('deck');
  const missingDeckCopies: { slideId: string; targetDeckKey: string }[] = [];
  const deckSlides = state.slides.map((s) => {
    const copy = { ...s };
    if (copy.captureKind === 'table') return copy;
    const mem = copy.imageDataUrl || getMediaBlobSync(slideMediaKey(copy.id));
    if (mem) {
      copy.imageDataUrl = mem;
      void putMediaBlob(deckSlideMediaKey(deckId, copy.id), mem);
    } else {
      missingDeckCopies.push({
        slideId: copy.id,
        targetDeckKey: deckSlideMediaKey(deckId, copy.id),
      });
    }
    return copy;
  });
  const deck: SavedBriefingDeck = {
    id: deckId,
    name,
    autoCountryCover: state.autoCountryCover,
    slides: deckSlides,
    savedAt: Date.now(),
  };
  const cleanSig = computeBriefingDeckSig(state.slides, state.autoCountryCover);
  setState(
    (prev) => ({
      ...prev,
      decks: existingIdx >= 0 ? currentDecks.map((d, i) => (i === existingIdx ? deck : d)) : [deck, ...currentDecks],
      activeDeckId: deckId,
      activeDeckCleanSig: cleanSig,
    }),
    { saveSlides: true, saveDecks: true },
  );
  if (missingDeckCopies.length > 0 || existingIdx >= 0) {
    void (async () => {
      if (missingDeckCopies.length > 0) {
        await Promise.all(
          missingDeckCopies.map(async ({ slideId, targetDeckKey }) => {
            const blob = await getMediaBlob(slideMediaKey(slideId));
            if (blob) {
              await putMediaBlob(targetDeckKey, blob);
            }
          }),
        );
      }
      if (existingIdx >= 0) {
        await pruneMediaBlobs(collectSafeKeepMediaKeys(state));
      }
      if (missingDeckCopies.length > 0) {
        await hydrateBriefingMedia();
      }
    })();
  }
  return { ok: true, updated: existingIdx >= 0, deck };
}

/** 载入已保存的报告套组 */
export function loadBriefingDeck(deckId: string): SavedBriefingDeck | null {
  const currentDecks = reconcileDecksWithDisk(state.decks);
  const found = currentDecks.find((d) => d.id === deckId);
  if (!found) return null;
  const missingSlideCopies: { slideId: string; sourceDeckKey: string }[] = [];
  const loadedSlides = found.slides.map((s) => {
    if (s.captureKind === 'table') return { ...s };
    const sourceDeckKey = deckSlideMediaKey(found.id, s.id);
    const mem = s.imageDataUrl || getMediaBlobSync(sourceDeckKey) || getMediaBlobSync(slideMediaKey(s.id));
    if (mem) {
      void putMediaBlob(slideMediaKey(s.id), mem);
      return { ...s, imageDataUrl: mem };
    }
    missingSlideCopies.push({ slideId: s.id, sourceDeckKey });
    return { ...s };
  });
  const cleanSig = computeBriefingDeckSig(loadedSlides, found.autoCountryCover);
  setState(
    (prev) => ({
      ...prev,
      open: true,
      autoCountryCover: found.autoCountryCover,
      slides: loadedSlides,
      decks: currentDecks,
      activeDeckId: found.id,
      activeDeckCleanSig: cleanSig,
      editingSlideId: null,
      recipeBeforeEdit: null,
    }),
    { saveSlides: true },
  );
  void (async () => {
    if (missingSlideCopies.length > 0) {
      await Promise.all(
        missingSlideCopies.map(async ({ slideId, sourceDeckKey }) => {
          const blob = (await getMediaBlob(sourceDeckKey)) ?? (await getMediaBlob(slideMediaKey(slideId)));
          if (blob) {
            await putMediaBlob(slideMediaKey(slideId), blob);
          }
        }),
      );
    }
    await pruneMediaBlobs(collectSafeKeepMediaKeys(state));
    await hydrateBriefingMedia({ includeDecks: false });
  })();
  return found;
}

/** 删除已保存的报告套组 */
export function deleteBriefingDeck(deckId: string): void {
  setState(
    (prev) => {
      const mergedDecks = reconcileDecksWithDisk(prev.decks, new Set([deckId]));
      const nextDecks = mergedDecks.filter((d) => d.id !== deckId);
      const clearingActive = prev.activeDeckId === deckId;
      return {
        ...prev,
        decks: nextDecks,
        activeDeckId: clearingActive ? null : prev.activeDeckId,
        activeDeckCleanSig: clearingActive ? null : prev.activeDeckCleanSig,
        open: prev.slides.length === 0 && nextDecks.length === 0 ? false : prev.open,
      };
    },
    { saveSlides: true, saveDecks: true },
  );
  void pruneMediaBlobs(collectSafeKeepMediaKeys(state));
}

function visualUnitsOfCell(text: string): number {
  let units = 0;
  for (const ch of text) {
    units += ch.charCodeAt(0) > 0x7f ? 1.85 : 1;
  }
  return units;
}

/** 按行高折行预算切分表格分页（单页上限 BRIEFING_TABLE_ROWS_PER_SLIDE = 10 行，超长多行产品名自动提前分页防越出底边） */
function chunkTableRowsForSlide(rows: readonly string[][]): string[][][] {
  if (rows.length === 0) return [];
  const chunks: string[][][] = [];
  let current: string[][] = [];
  let weightSum = 0;

  for (const row of rows) {
    const prodLines = Math.max(1, Math.ceil(visualUnitsOfCell(row[0] ?? '') / 28));
    const specLines = Math.max(1, Math.ceil(visualUnitsOfCell(row[1] ?? '') / 15));
    const lines = Math.max(prodLines, specLines);
    const weight = lines <= 1 ? 1 : lines === 2 ? 1.35 : lines * 0.75;
    if (
      current.length > 0
      && (current.length >= BRIEFING_TABLE_ROWS_PER_SLIDE || weightSum + weight > BRIEFING_TABLE_ROWS_PER_SLIDE + 0.01)
    ) {
      chunks.push(current);
      current = [];
      weightSum = 0;
    }
    current.push(row);
    weightSum += weight;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** 判断单条收藏项是否至少产出一张内容幻灯片（过滤无表数据的纯表孤儿项，防止生成无内容的空国家封面） */
export function slideHasRenderableContent(s: BriefingSlide): boolean {
  if (s.captureKind !== 'table') return true;
  return Boolean(s.table && Array.isArray(s.table.rows) && s.table.rows.length > 0);
}

/** 生成与 W49 完全一致的最终幻灯片页序（按连续有效国家段自动插封面页 + 图表页 + 自动分页明细表页） */
export function buildDeckOutline(
  slides: readonly BriefingSlide[],
  autoCountryCover: boolean,
): DeckRenderSlide[] {
  const effectiveSlides = slides.filter(slideHasRenderableContent);
  const out: DeckRenderSlide[] = [];
  let pageNo = 1;
  let lastCountry: string | null = null;

  for (let i = 0; i < effectiveSlides.length; i += 1) {
    const s = effectiveSlides[i];
    if (autoCountryCover && s.countryCode !== lastCountry) {
      let j = i;
      const channels = new Set<string>();
      const currencies = new Set<string>();
      const periods = new Set<string>();
      while (j < effectiveSlides.length && effectiveSlides[j].countryCode === s.countryCode) {
        if (effectiveSlides[j].channelLabel) channels.add(effectiveSlides[j].channelLabel);
        if (effectiveSlides[j].currencyLabel) currencies.add(effectiveSlides[j].currencyLabel);
        if (effectiveSlides[j].periodLabel) periods.add(effectiveSlides[j].periodLabel!);
        j += 1;
      }
      const currencySummary = currencies.has('USD/本币') || currencies.size > 1
        ? 'USD/本币'
        : ([...currencies][0] ?? s.currencyLabel ?? 'USD');
      const coverPeriod = periods.size === 1 ? [...periods][0] : undefined;
      out.push({
        kind: 'cover',
        key: `cover-${s.countryCode}-${i}`,
        pageNo: pageNo++,
        countryCode: s.countryCode,
        countryName: s.countryName,
        channelLabel: [...channels].slice(0, 2).join(' / ') || s.channelLabel,
        weekLabel: s.weekLabel,
        ...(coverPeriod ? { periodLabel: coverPeriod } : {}),
        currencyLabel: currencySummary,
        contentCount: j - i,
      });
      lastCountry = s.countryCode;
    }

    if (s.captureKind !== 'table') {
      out.push({
        kind: 'chart',
        key: `chart-${s.id}`,
        pageNo: pageNo++,
        slide: s,
      });
    }

    if ((s.captureKind === 'table' || s.captureKind === 'chart_table') && s.table && s.table.rows.length > 0) {
      const rowChunks = chunkTableRowsForSlide(s.table.rows);
      const totalChunks = rowChunks.length;
      for (let c = 0; c < totalChunks; c += 1) {
        out.push({
          kind: 'table',
          key: `table-${s.id}-${c}`,
          pageNo: pageNo++,
          slide: s,
          chunkIndex: c,
          totalChunks,
          headers: s.table.headers,
          rows: rowChunks[c],
        });
      }
    }
  }
  return out;
}
