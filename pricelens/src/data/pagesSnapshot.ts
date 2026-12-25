import { getCurrentCountry } from '../state/currentScope';
import { initialCountry, readVersion, takeFirstMarket, type PublishedVersion } from './pagesAssets';
import { bindMarket, fetchChecked, fetchMarketUpdate } from './pagesMarket';
import { installMarket, notifyMarketLoad, registerPagesNavigation } from './pagesNavigation';
import { setPagesHistory, type HistorySource } from './pagesHistory';
import { hasBlockingOverlay } from './serviceMode';

export { verifyPagesSnapshot } from './pagesAssets';

const CHECK_INTERVAL = 15_000;

function canUpdate(): boolean {
  return document.visibilityState === 'visible' && !hasBlockingOverlay({ ignorePassivePopovers: true })
    && !document.activeElement?.matches('input:not([readonly]):not([aria-expanded="false"]), textarea:not([readonly]), select, [contenteditable="true"]')
    && !document.querySelector('.ant-select-open, .ant-picker-dropdown:not(.ant-picker-dropdown-hidden)');
}

/** Only the public dashboard watches static files. A failed read must not clear a live comparison. */
export function watchPagesSnapshot(
  initial: PublishedVersion, initialMarket: string | null = null, history?: HistorySource, marketHash?: string,
): () => void {
  setPagesHistory(history);
  let current = initial;
  let market = initialMarket;
  let checking = false;
  let stopped = false;
  let pending: AbortController | undefined;
  let generation = 0;

  const unregister = registerPagesNavigation((country, commit) => {
    const sequence = ++generation;
    if (pending) {
      pending.abort();
      pending = undefined;
      notifyMarketLoad('idle');
    }
    if (!market || country === market) {
      commit();
      return;
    }
    const controller = new AbortController();
    pending = controller;
    notifyMarketLoad('loading');
    return (async () => {
      try {
        const pack = await fetchChecked(current, country, false, controller.signal);
        if (stopped || sequence !== generation) return false;
        installMarket(pack.install);
        market = pack.country;
        marketHash = pack.marketHash;
        setPagesHistory(pack.history);
      } catch {
        if (!stopped && sequence === generation) notifyMarketLoad('failed');
        return false;
      } finally {
        if (pending === controller) pending = undefined;
      }
      notifyMarketLoad('idle');
      commit();
      return true;
    })();
  });

  const check = async () => {
    if (stopped || checking || pending || document.visibilityState !== 'visible') return;
    checking = true;
    const sequence = generation;
    const stale = () => stopped || sequence !== generation;
    try {
      const next = await readVersion();
      if (stale() || Date.parse(next.publishedAt) <= Date.parse(current.publishedAt)) return;
      if (next.sha256 === current.sha256) {
        current = next;
        return;
      }
      if (!canUpdate()) return;
      // Background publication refreshes swap a complete market atomically.
      // Never replace a visible historical comparison with a shorter range.
      const pack = await fetchMarketUpdate(next, market ?? getCurrentCountry(), marketHash);
      if (stale() || !canUpdate()) return;
      // Pages may have switched versions again while the workbook was downloading.
      const live = await readVersion();
      if (stale() || live.sha256 !== next.sha256 || live.publishedAt !== next.publishedAt
          || live.marketIndex !== next.marketIndex || live.size !== next.size || live.rows !== next.rows || !canUpdate()) return;
      if (pack) {
        pack.install();
        setPagesHistory();
        market = pack.country;
        marketHash = pack.marketHash;
      }
      current = next;
    } catch {
      // A partial deployment, cached 404 or network outage is safe to retry on the next tick.
    } finally {
      checking = false;
    }
  };
  const timer = window.setInterval(check, CHECK_INTERVAL);
  // A fast first read may finish before the initial pageshow. Only a return
  // from the back/forward cache needs a second check on this event.
  const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) void check(); };
  document.addEventListener('visibilitychange', check);
  window.addEventListener('online', check);
  window.addEventListener('focus', check);
  window.addEventListener('pageshow', onPageShow);
  return () => {
    stopped = true;
    setPagesHistory();
    unregister();
    pending?.abort();
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', check);
    window.removeEventListener('online', check);
    window.removeEventListener('focus', check);
    window.removeEventListener('pageshow', onPageShow);
  };
}

let stopWatching: (() => void) | undefined;

function progress(text: string): void {
  const label = document.querySelector('.boot-text');
  if (label) label.textContent = text;
}

/** Same-origin static files only. An interrupted rollout must not fall back to a built-in historic week. */
export async function loadPagesSnapshot(): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      progress(attempt ? '正在重新连接…' : '正在检查价格版本…');
      const country = initialCountry();
      const first = attempt ? null : await takeFirstMarket(country);
      const version = first?.version ?? await readVersion();
      progress('正在载入价格数据…');
      const pack = first ? bindMarket(first.market) : await fetchChecked(version, country, true);
      pack.install();
      stopWatching?.();
      stopWatching = watchPagesSnapshot(version, pack.country, pack.history, pack.marketHash);
      progress('正在打开价格看板…');
      return;
    } catch (error) {
      if (attempt >= 1) throw error;
      await new Promise((resolve) => window.setTimeout(resolve, 800));
    }
  }
}
