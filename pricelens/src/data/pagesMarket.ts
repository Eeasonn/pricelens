import { applyDataPack } from './index';
import type { HistorySource } from './pagesHistory';
import { marketFile, readMarket, readMarkets, type PublishedVersion } from './pagesAssets';

interface VerifiedMarket {
  country: string | null;
  marketHash?: string;
  install: () => void;
  history?: HistorySource;
}

// The full market hash covers the shared dimensions as well as all its prices
// and sales. A publication for other markets needn't interrupt a history job.
export async function fetchMarketUpdate(version: PublishedVersion, country: string, previousHash?: string) {
  const index = version.marketIndex ? await readMarkets(version, version.marketIndex, true) : undefined;
  const ref = index?.markets[country];
  if (previousHash && ref?.sha256 === previousHash) return null;
  if (!index?.columnCatalog || !ref?.recent?.compact) {
    return fetchChecked(version, country, true, undefined, false);
  }
  // The same hash-checked cache is shared with first entry. Prepare the
  // complete replacement without installing an intermediate eight-week view.
  const pack = await fetchChecked(version, country, false);
  if (!pack.history) return pack;
  const install = await pack.history.load(new AbortController().signal, false, true);
  return { country: pack.country, marketHash: pack.marketHash, install };
}

export async function fetchChecked(
  version: PublishedVersion, country: string, fresh: boolean, signal?: AbortSignal, progressive = true,
): Promise<VerifiedMarket> {
  return bindMarket(await readMarket(version, country, fresh, { signal, progressive }));
}

// 仅在数据主模块就绪后绑定安装方法。等用户切换国家或拉取历史时仍可原子提交。
export function bindMarket(market: Awaited<ReturnType<typeof readMarket>>): VerifiedMarket {
  const { country, marketHash, payload, rows } = market;
  if (market.window && country) {
    const { start, recent, history, basis } = market.window;
    const range = market.window.compact ? { start, compact: true } : { start };
    return {
      country,
      marketHash,
      install() {
        const result = applyDataPack(payload, recent.rows, country, { ...range, basis });
        if (!result.ok) throw new Error(result.error);
      },
      history: {
        start,
        async load(signal, retry, background) {
          const bytes = await marketFile(history, retry, signal, background);
          const older = JSON.parse(new TextDecoder().decode(bytes));
          return () => {
            const result = applyDataPack(payload, rows, country, { ...range, history: older });
            if (!result.ok) throw new Error(result.error);
          };
        },
      },
    };
  }
  return {
    country,
    marketHash,
    install() {
      const result = country ? applyDataPack(payload, rows, country) : applyDataPack(payload, rows);
      if (!result.ok) throw new Error(result.error);
    },
  };
}
