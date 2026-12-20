import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { isDashboardOnly, isDataToolOnly } from '../appSurface';
import { currentSession, stripAdminUrlParamsForViewer } from '../auth/session';
import { confirmLeave, registerLeaveGuard, setLeaveGuard } from './leaveGuard';
import { writeUrlPatch } from './urlSync';
import { observeUrlWrites, restoreAfterCanceledNavigation } from './urlPatch';

export { confirmLeave, registerLeaveGuard, setLeaveGuard };

// 2026-10-20 起：价格看板为默认页（聚焦看板呈现）；保留总览和定价推演的 URL 兼容，避免旧书签静默落到另一页。
// 2026-10-23（第一百三十九轮）：预警中心恢复可达（订阅/阈值/明细闭环）。
// 页签同步 URL query（?p=，默认页省略；筛选参数由 FiltersProvider 写）。
// 第112轮：新增 'volume'（量价看板，价格 × 估算销量三面板对比）。
// 第一百六十五轮：新增 'pricing'（定价推演——上市定价 what-if 玻璃盒，全模拟数据）。
// 2026-11-27（演进版退场）：大盘走势（marketboard）/ 量价预测（forecast）/
// 情报中心（intelligence）三页下线，页类型与白名单同步收敛。
// 2026-12-01（C1-4）：预警（alerts）/ 量价走势（volume）/ 定价推演（pricing）实现移除，页 id 收敛；
// 2026-12-04：国家总览首页（overview）明确移除；老链接 ?p=overview|alerts|volume|pricing 静默落回价格走势。
export type Page = 'dashboard' | 'ops' | 'config';

interface PageCtx {
  page: Page;
  go: (p: Page) => boolean;
}

const Ctx = createContext<PageCtx>({ page: 'dashboard', go: () => true });

const PAGES: readonly Page[] = ['dashboard', 'ops', 'config'];

/** 仅数据管理台 / 运营工作台使用的 URL 参数：切回看板时统一清理，防止泄漏进看板或分享链接 */
const CONFIG_ONLY_URL_PARAMS = {
  s: null,
  tab: null,
  cc: null,
  industry: null,
  ind: null,
  brand: null,
  model: null,
  config: null,
  cfg1: null,
  platform: null,
  week: null,
  row: null,
  openCandidates: null,
  weekFrom: null,
  weekTo: null,
} as const;

/** 仅当 view/sub 取值为管理台专属值（如 view=table|judge、sub=product|week|spec）时才清理，
 *  绝不误擦看板合法参数（view=columns|merged、sub=platforms） */
function dashboardUrlCleanupPatch(): Record<string, null> {
  const patch: Record<string, null> = { ...CONFIG_ONLY_URL_PARAMS };
  try {
    if (typeof window !== 'undefined') {
      const q = new URLSearchParams(window.location.search);
      const v = q.get('view');
      if (v && v !== 'columns' && v !== 'merged') patch.view = null;
      const sub = q.get('sub');
      if (sub && sub !== 'platforms') patch.sub = null;
    }
  } catch {
    /* 无 window 环境忽略 */
  }
  return patch;
}

/** 页 id 收敛：本文件是页状态的唯一写入口（?p= 启动解析 + 全站一切 go() 调用，含
 *  Agent 面板跳转、页内按钮）。已下线三页的老分享链接（?p=forecast 等）与残留的
 *  运行期页 id（Agent 动作目标的 page 是字符串）一律静默落回价格走势（dashboard），
 *  不白屏、不报错；落回后 URL 的 ?p= 由下方 effect 清除（默认页不写参数）。 */
function resolvePage(p: string | null | undefined): Page {
  if (isDashboardOnly()) return 'dashboard';
  if (isDataToolOnly()) return p === 'ops' ? 'ops' : 'config';
  // 旧书签可能先于 LoginGate 的 URL 清理挂载，禁止把无权访问的页签写回地址栏。
  if (currentSession()?.role === 'viewer') return 'dashboard';
  return PAGES.includes(p as Page) ? (p as Page) : 'dashboard';
}

function initialPage(): Page {
  try {
    return resolvePage(new URLSearchParams(window.location.search).get('p'));
  } catch {
    /* 无 window 忽略 */
  }
  return 'dashboard';
}

export function PageProvider({ children }: { children: ReactNode }) {
  const [page, setPageRaw] = useState<Page>(initialPage);
  const pageRef = useRef<Page>(page);
  pageRef.current = page;
  const lastCommittedHrefRef = useRef<string>(typeof window !== 'undefined' ? window.location.href : '');
  const setPage = (p: Page): boolean => {
    const next = resolvePage(p);
    if (next !== pageRef.current && !confirmLeave()) return false;
    if (next !== pageRef.current) {
      writeUrlPatch(
        { p: next === 'dashboard' ? null : next, ...(next === 'dashboard' ? dashboardUrlCleanupPatch() : {}) },
        { push: true },
      );
    }
    pageRef.current = next;
    setPageRaw(next);
    if (typeof window !== 'undefined') lastCommittedHrefRef.current = window.location.href;
    return true;
  };

  useEffect(() => {
    const prevState = typeof window !== 'undefined' ? window.history.state : null;
    writeUrlPatch({ p: page === 'dashboard' ? null : page, ...(page === 'dashboard' ? dashboardUrlCleanupPatch() : {}) });
    if (typeof window !== 'undefined') {
      if (prevState != null && window.history.state == null) {
        window.history.replaceState(prevState, '', window.location.href);
      }
      lastCommittedHrefRef.current = window.location.href;
    }
  }, [page]);

  useEffect(() => {
    const unsubscribe = observeUrlWrites((href) => { lastCommittedHrefRef.current = href; });
    const onPopState = (e: PopStateEvent): void => {
      if (!isDataToolOnly() && currentSession()?.role === 'viewer') stripAdminUrlParamsForViewer({ notify: false });
      const next = initialPage();
      const cur = pageRef.current;
      if (cur === next) {
        lastCommittedHrefRef.current = window.location.href;
        return;
      }
      if (!confirmLeave()) {
        if (lastCommittedHrefRef.current) {
          restoreAfterCanceledNavigation(lastCommittedHrefRef.current);
        }
        e.stopImmediatePropagation();
        return;
      }
      lastCommittedHrefRef.current = window.location.href;
      pageRef.current = next;
      setPageRaw(next);
    };
    window.addEventListener('popstate', onPopState, true);
    return () => {
      unsubscribe();
      window.removeEventListener('popstate', onPopState, true);
    };
  }, []);

  return <Ctx.Provider value={{ page, go: setPage }}>{children}</Ctx.Provider>;
}

export function usePage() {
  return useContext(Ctx);
}
