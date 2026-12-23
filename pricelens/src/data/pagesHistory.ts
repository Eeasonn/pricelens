import { installMarket } from './pagesNavigation';

export interface HistorySource {
  start: string;
  load: (signal: AbortSignal, retry: boolean, background: boolean) => Promise<() => void>;
}

interface Job {
  source: HistorySource;
  controller?: AbortController;
  timer?: number;
}

let active: Job | undefined;
let snapshot: { start: string; failed: boolean } | null = null;
const listeners = new Set<() => void>();

export function subscribeHistory(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getHistory() {
  return snapshot;
}

function notify(failed = false) {
  snapshot = active ? { start: active.source.start, failed } : null;
  for (const listener of listeners) listener();
}

// A job belongs to one snapshot AND one market, even if two start weeks match.
export function setPagesHistory(source?: HistorySource) {
  if (active) {
    window.clearTimeout(active.timer);
    active.controller?.abort();
  }
  active = source ? { source } : undefined;
  notify();
}

// Called only after mounting the dashboard. The initial render and its layout
// effects can settle before the browser spends bandwidth on earlier weeks.
export function scheduleHistory() {
  const job = active;
  if (!job || job.controller || job.timer != null || snapshot?.failed) return;
  job.timer = window.setTimeout(() => {
    if (active === job) void requestHistory(true);
  }, 350);
}

export async function requestHistory(background = false) {
  const job = active;
  if (!job || job.controller) return;
  window.clearTimeout(job.timer);
  job.timer = undefined;
  const controller = new AbortController();
  job.controller = controller;
  const retry = !!snapshot?.failed;
  if (retry) notify();
  try {
    const install = await job.source.load(controller.signal, retry, background);
    if (active !== job) return;
    // Invalidate data caches, preserving the user's latest filters and range.
    installMarket(install);
    active = undefined;
    notify();
  } catch {
    if (active !== job) return;
    job.controller = undefined;
    notify(true);
  }
}
