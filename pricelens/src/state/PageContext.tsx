import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { isDashboardOnly, isDataToolOnly } from '../appSurface';
import { writeUrlPatch } from './urlSync';

// 2026-10-20 起：价格看板为默认页（聚焦看板呈现）；保留总览和定价推演的 URL 兼容，避免旧书签静默落到另一页。
// 2026-10-23（第一百三十九轮）：预警中心恢复可达（订阅/阈值/明细闭环）。
// 页签同步 URL query（?p=，默认页省略；筛选参数由 FiltersProvider 写）。
// 第112轮：新增 'volume'（量价看板，价格 × 估算销量三面板对比）。
// 第一百六十五轮：新增 'pricing'（定价推演——上市定价 what-if 玻璃盒，全模拟数据）。
// 2026-11-27（演进版退场）：大盘走势（marketboard）/ 量价预测（forecast）/
// 情报中心（intelligence）三页下线，页类型与白名单同步收敛。
// 2026-12-01（C1-4）：预警（alerts）/ 量价走势（volume）/ 定价推演（pricing）实现移除，页 id 收敛；
// 2026-12-04：国家总览首页（overview）明确移除；老链接 ?p=overview|alerts|volume|pricing 静默落回价格走势。
export type Page = 'dashboard' | 'config';

interface PageCtx {
  page: Page;
  go: (p: Page) => boolean;
}

const Ctx = createContext<PageCtx>({ page: 'dashboard', go: () => true });

const PAGES: readonly Page[] = ['dashboard', 'config'];

/** 仅数据管理台使用的 URL 参数：切回看板时统一清理，防止泄漏进看板或分享链接 */
const CONFIG_ONLY_URL_PARAMS = {
  s: null,
  cc: null,
  industry: null,
  ind: null,
  brand: null,
  model: null,
  config: null,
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
  if (isDataToolOnly()) return 'config';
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

/** 离开当前页前的确认（数据管理台有未保存修改时登记；返回 false = 留在本页）。 */
let leaveGuard: (() => boolean) | null = null;
const scopedLeaveGuards = new Set<() => boolean>();
export function setLeaveGuard(guard: (() => boolean) | null): void {
  leaveGuard = guard;
  if (guard === null) scopedLeaveGuards.clear();
}
/** 作用域级离开守卫注册（父页面与内嵌面板/弹窗可并存，卸载仅注销自身，不抹掉父页面守卫） */
export function registerLeaveGuard(guard: () => boolean): () => void {
  scopedLeaveGuards.add(guard);
  return () => {
    scopedLeaveGuards.delete(guard);
  };
}
/** 页内切换（如数据管理台分区）前同样过一次离开确认；true = 可以离开 */
export function confirmLeave(): boolean {
  if (leaveGuard && !leaveGuard()) return false;
  for (const guard of scopedLeaveGuards) {
    if (!guard()) return false;
  }
  return true;
}

export function PageProvider({ children }: { children: ReactNode }) {
  const [page, setPageRaw] = useState<Page>(initialPage);
  const lastCommittedHrefRef = useRef<string>(typeof window !== 'undefined' ? window.location.href : '');
  const setPage = (p: Page): boolean => {
    const next = resolvePage(p);
    if (next !== page && !confirmLeave()) return false;
    if (next !== page) {
      writeUrlPatch(
        { p: next === 'dashboard' ? null : next, ...(next === 'dashboard' ? dashboardUrlCleanupPatch() : {}) },
        { push: true },
      );
    }
    setPageRaw(next);
    if (typeof window !== 'undefined') lastCommittedHrefRef.current = window.location.href;
    return true;
  };

  useEffect(() => {
    writeUrlPatch({ p: page === 'dashboard' ? null : page, ...(page === 'dashboard' ? dashboardUrlCleanupPatch() : {}) });
    if (typeof window !== 'undefined') lastCommittedHrefRef.current = window.location.href;
  }, [page]);

  useEffect(() => {
    const onPopState = (): void => {
      const next = initialPage();
      setPageRaw((cur) => {
        if (cur === next) {
          lastCommittedHrefRef.current = window.location.href;
          return cur;
        }
        if (!confirmLeave()) {
          if (lastCommittedHrefRef.current) {
            window.history.pushState(null, '', lastCommittedHrefRef.current);
          }
          return cur;
        }
        lastCommittedHrefRef.current = window.location.href;
        return next;
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  return <Ctx.Provider value={{ page, go: setPage }}>{children}</Ctx.Provider>;
}

export function usePage() {
  return useContext(Ctx);
}
