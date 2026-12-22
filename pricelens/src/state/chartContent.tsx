// 图表呈现切换（筛选栏下方那一行）：价格走势的两个子视图与量价走势。
// 子视图跟「价格看板 / 量价看板」页面正交——切到量价再回来，仍停在上次的
// 多产品对比或多平台对比。会话内保留，键与原先看板内页签同一份。
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, type MutableRefObject, type ReactNode } from 'react';
import { isDataToolOnly } from '../appSurface';
import { usePage } from './PageContext';
import usePageViewState from './usePageViewState';
import { writeUrlPatch } from './urlPatch';

export type PriceSubview = 'products' | 'platforms';

/** 多平台对比使用自己的单品和平台清单。仅供当前页按需读取，不触发全局筛选更新。 */
export interface PlatformComparison {
  productLabel: string;
  platforms: string[];
}

interface ChartContentCtx {
  priceSubview: PriceSubview;
  setPriceSubview: (v: PriceSubview) => void;
  activeComparison?: MutableRefObject<PlatformComparison | null>;
}

const Ctx = createContext<ChartContentCtx>({
  priceSubview: 'products',
  setPriceSubview: () => {},
});

function isOnConfigRoute(pageFromCtx?: string): boolean {
  if (isDataToolOnly() || pageFromCtx === 'config') return true;
  try {
    return new URLSearchParams(window.location.search).get('p') === 'config';
  } catch {
    return false;
  }
}

function readUrlSubview(): 'platforms' | null {
  if (isOnConfigRoute()) return null;
  try {
    return new URLSearchParams(window.location.search).get('sub') === 'platforms' ? 'platforms' : null;
  } catch {
    return null;
  }
}

export function ChartContentProvider({ children }: { children: ReactNode }) {
  const { page } = usePage();
  const activeComparison = useRef<PlatformComparison | null>(null);
  const [storedSubview, setStoredSubview] = usePageViewState<'multi' | 'platforms'>(
    'dashboard.priceSubview',
    () => readUrlSubview() ?? 'multi',
    (v): v is 'multi' | 'platforms' => v === 'multi' || v === 'platforms',
  );
  const initialUrlOverrideRef = useRef<'platforms' | null>(readUrlSubview());
  useLayoutEffect(() => {
    if (initialUrlOverrideRef.current === 'platforms' && storedSubview !== 'platforms') {
      setStoredSubview('platforms');
    }
    initialUrlOverrideRef.current = null;
  }, [storedSubview, setStoredSubview]);

  const effective = initialUrlOverrideRef.current ?? storedSubview;
  const skipNextUrlSyncRef = useRef(false);

  useEffect(() => {
    const onPopState = (): void => {
      if (isOnConfigRoute()) return;
      initialUrlOverrideRef.current = null;
      const nextSub: 'multi' | 'platforms' = readUrlSubview() === 'platforms' ? 'platforms' : 'multi';
      setStoredSubview((prev) => {
        if (prev === nextSub) return prev;
        skipNextUrlSyncRef.current = true;
        return nextSub;
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [setStoredSubview]);

  useEffect(() => {
    if (isOnConfigRoute(page)) return;
    if (skipNextUrlSyncRef.current) {
      skipNextUrlSyncRef.current = false;
      return;
    }
    writeUrlPatch({ sub: effective === 'platforms' ? 'platforms' : null });
  }, [effective, page]);

  const setPriceSubview = useCallback(
    (v: PriceSubview) => {
      initialUrlOverrideRef.current = null;
      setStoredSubview(v === 'platforms' ? 'platforms' : 'multi');
    },
    [setStoredSubview],
  );
  return (
    <Ctx.Provider value={{ priceSubview: effective === 'platforms' ? 'platforms' : 'products', setPriceSubview, activeComparison }}>
      {children}
    </Ctx.Provider>
  );
}

export function useChartContent(): ChartContentCtx {
  return useContext(Ctx);
}
