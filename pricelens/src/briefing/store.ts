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

function hydrateSlideSync(s: BriefingSlide, mediaKey: string): BriefingSlide {
  if (typeof s.imageDataUrl === 'string' && s.imageDataUrl.length > 0) {
    // 兼容历史内联缓存：自动迁移入媒体仓，下次持久化自动剥离
    void putMediaBlob(mediaKey, s.imageDataUrl);
    return s;
  }
  const cached = getMediaBlobSync(mediaKey);
  return cached ? { ...s, imageDataUrl: cached } : s;
}

function readPersistedState(): Pick<BriefingStoreState, 'autoCountryCover' | 'slides' | 'panelLayout'> {
  try {
    const raw = localStorage.getItem(BRIEFING_STATE_KEY);
    if (!raw) return { autoCountryCover: true, slides: [], panelLayout: 'popover' };
    const parsed = JSON.parse(raw) as { autoCountryCover?: unknown; slides?: unknown; panelLayout?: unknown };
    const slides = Array.isArray(parsed.slides)
      ? parsed.slides.filter(isSlideLike).map((s) => hydrateSlideSync(s, slideMediaKey(s.id)))
      : [];
    const panelLayout: BriefingPanelLayout = parsed.panelLayout === 'filmstrip' ? 'filmstrip' : 'popover';
    return {
      autoCountryCover: typeof parsed.autoCountryCover === 'boolean' ? parsed.autoCountryCover : true,
      slides,
      panelLayout,
    };
  } catch {
    return { autoCountryCover: true, slides: [], panelLayout: 'popover' };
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
          .map((s) => hydrateSlideSync(s, deckSlideMediaKey(d.id, s.id))),
      }))
      .filter((d) => d.slides.length > 0);
  } catch {
    return [];
  }
}

function createInitialState(): BriefingStoreState {
  const base = typeof window !== 'undefined'
    ? readPersistedState()
    : { autoCountryCover: true, slides: [], panelLayout: 'popover' as const };
  const decks = typeof window !== 'undefined' ? readPersistedDecks() : [];
  return {
    open: false,
    panelLayout: base.panelLayout,
    autoCountryCover: base.autoCountryCover,
    slides: base.slides,
    decks,
    editingSlideId: null,
    recipeBeforeEdit: null,
    lastAddedAt: 0,
  };
}

let state: BriefingStoreState = createInitialState();
const listeners = new Set<() => void>();
let hydrationGen = 0;

function persistState(next: BriefingStoreState): void {
  try {
    localStorage.setItem(
      BRIEFING_STATE_KEY,
      JSON.stringify({
        autoCountryCover: next.autoCountryCover,
        panelLayout: next.panelLayout,
        slides: next.slides.map(stripSlideMedia),
      }),
    );
  } catch {
    /* 存储完全不可用时仅内存生效 */
  }
}

function persistDecks(decks: SavedBriefingDeck[]): void {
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

/** 从 IndexedDB 异步回填冷启动页面的高清截图（不阻塞首屏渲染） */
export async function hydrateBriefingMedia(): Promise<void> {
  const gen = ++hydrationGen;
  const snapshotSlides = state.slides;
  const snapshotDecks = state.decks;

  const slideUpdates = new Map<string, string>();
  await Promise.all(
    snapshotSlides.map(async (s) => {
      if (s.captureKind === 'table' || s.imageDataUrl) return;
      const blob = await getMediaBlob(slideMediaKey(s.id));
      if (blob) slideUpdates.set(s.id, blob);
    }),
  );

  const deckUpdates = new Map<string, string>();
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
    const nextDecks = prev.decks.map((d) => {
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
    });
    return changed ? { ...prev, slides: nextSlides, decks: nextDecks } : prev;
  });
}

if (typeof window !== 'undefined') {
  void hydrateBriefingMedia();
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

/** 测试或清理用：重置内存仓并重读当前 localStorage（同步触发媒体异步回填） */
export function resetBriefingStoreForTest(): void {
  state = createInitialState();
  listeners.forEach((l) => l());
  void hydrateBriefingMedia();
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
      let lastSameIdx = -1;
      for (let i = 0; i < prev.slides.length; i += 1) {
        if (prev.slides[i].countryCode === slide.countryCode) lastSameIdx = i;
      }
      const nextSlides =
        lastSameIdx >= 0
          ? [...prev.slides.slice(0, lastSameIdx + 1), slide, ...prev.slides.slice(lastSameIdx + 1)]
          : [...prev.slides, slide];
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
      const idx = prev.slides.findIndex((s) => s.id === id);
      if (idx < 0) return prev;
      const prevSlide = prev.slides[idx];
      const updated: BriefingSlide = { ...prevSlide, ...patch, updatedAt: Date.now() };
      if (patch.countryCode && patch.countryCode !== prevSlide.countryCode) {
        const rest = prev.slides.filter((s) => s.id !== id);
        let lastSameIdx = -1;
        for (let i = 0; i < rest.length; i += 1) {
          if (rest[i].countryCode === updated.countryCode) lastSameIdx = i;
        }
        const nextSlides =
          lastSameIdx >= 0
            ? [...rest.slice(0, lastSameIdx + 1), updated, ...rest.slice(lastSameIdx + 1)]
            : [...rest, updated];
        return { ...prev, slides: nextSlides };
      }
      return {
        ...prev,
        slides: prev.slides.map((s, i) => (i === idx ? updated : s)),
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
      const nextSlides = prev.slides.filter((s) => s.id !== id);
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
      const idx = prev.slides.findIndex((s) => s.id === id);
      if (idx < 0) return prev;
      const to = idx + dir;
      if (to < 0 || to >= prev.slides.length) return prev;
      const next = [...prev.slides];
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
      open: prev.decks.length > 0 ? prev.open : false,
      editingSlideId: null,
      recipeBeforeEdit: null,
    }),
    { saveSlides: true },
  );
  void pruneMediaBlobs(collectActiveMediaKeys(state));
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

/** 保存当前报告编排为可复用套组（上限 10 套；同名覆盖） */
export function saveBriefingDeck(rawName: string): { ok: true; updated: boolean; deck: SavedBriefingDeck } | { ok: false; message: string } {
  const name = rawName.trim();
  if (!name) return { ok: false, message: '请输入报告套组名称' };
  if (state.slides.length === 0) return { ok: false, message: '当前报告为空，无法保存' };
  const existingIdx = state.decks.findIndex((d) => d.name === name);
  if (existingIdx < 0 && state.decks.length >= BRIEFING_DECK_CAP) {
    return { ok: false, message: `已存满 ${BRIEFING_DECK_CAP} 套报告，请先删除旧套组后再保存` };
  }
  const deckId = existingIdx >= 0 ? state.decks[existingIdx].id : newId('deck');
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
  setState(
    (prev) => ({
      ...prev,
      decks: existingIdx >= 0 ? prev.decks.map((d, i) => (i === existingIdx ? deck : d)) : [deck, ...prev.decks],
    }),
    { saveDecks: true },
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
        await pruneMediaBlobs(collectActiveMediaKeys(state));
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
  const found = state.decks.find((d) => d.id === deckId);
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
  setState(
    (prev) => ({
      ...prev,
      open: true,
      autoCountryCover: found.autoCountryCover,
      slides: loadedSlides,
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
    await pruneMediaBlobs(collectActiveMediaKeys(state));
    await hydrateBriefingMedia();
  })();
  return found;
}

/** 删除已保存的报告套组 */
export function deleteBriefingDeck(deckId: string): void {
  setState(
    (prev) => ({
      ...prev,
      decks: prev.decks.filter((d) => d.id !== deckId),
    }),
    { saveDecks: true },
  );
  void pruneMediaBlobs(collectActiveMediaKeys(state));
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
function slideHasRenderableContent(s: BriefingSlide): boolean {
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
