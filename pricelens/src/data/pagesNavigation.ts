// Only the public reader needs an asynchronous country change. The server and
// ordinary static builds keep the original synchronous FiltersActions contract.
type Navigation = (country: string, commit: () => void) => Promise<boolean> | void;
type Status = 'loading' | 'idle' | 'failed';
let navigate: Navigation | undefined;
let installing = false;
const observers = new Set<(status: Status) => void>();

export function subscribeMarketLoad(listener: (status: Status) => void): () => void {
  observers.add(listener);
  return () => { observers.delete(listener); };
}

export function notifyMarketLoad(status: Status): void {
  for (const observer of observers) observer(status);
}

export function registerPagesNavigation(handler: Navigation): () => void {
  navigate = handler;
  return () => { if (navigate === handler) navigate = undefined; };
}

export function withPagesMarket(country: string | undefined, commit: () => void): Promise<boolean> | void {
  if (country && navigate) return navigate(country, commit);
  commit();
}

// A market install also invalidates data-layer caches via CONFIG_CHANGED_EVENT.
// Do not normalize the old country's filters against the new country's rows.
export function installingMarket(): boolean {
  return installing;
}

export function installMarket(install: () => void): void {
  installing = true;
  try { install(); } finally { installing = false; }
}
