import { applyDataPack } from './index';
import type { HistorySource } from './pagesHistory';
import { marketFile, readMarket, type PublishedVersion } from './pagesAssets';

interface VerifiedMarket {
  country: string | null;
  install: () => void;
  history?: HistorySource;
}

export async function fetchChecked(
  version: PublishedVersion, country: string, fresh: boolean, signal?: AbortSignal, progressive = true,
): Promise<VerifiedMarket> {
  return bindMarket(await readMarket(version, country, fresh, signal, progressive));
}

// 仅在数据主模块就绪后绑定安装方法。等用户切换国家或拉取历史时仍可原子提交。
export function bindMarket(market: Awaited<ReturnType<typeof readMarket>>): VerifiedMarket {
  const { country, payload, rows } = market;
  if (market.window && country) {
    const { start, recent, history, basis } = market.window;
    const range = market.window.compact ? { start, compact: true } : { start };
    return {
      country,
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
    install() {
      const result = country ? applyDataPack(payload, rows, country) : applyDataPack(payload, rows);
      if (!result.ok) throw new Error(result.error);
    },
  };
}
