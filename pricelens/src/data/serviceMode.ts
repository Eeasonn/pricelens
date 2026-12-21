// ============================================================
// 服务模式探测与服务器数据通道（2026-11-18 前后端分离，Eason「Windows 上起
// 本机服务器而不是单 HTML」）：
//  - 启动时 fetch /api/ping 探测本机 Python 服务器（pricelens/server/server.py，
//    端口 8321；dev 下经 vite proxy '/api'）——file:// 直开单文件时相对路径
//    fetch 直接失败 = 离线单文件模式（既有链路零影响）；
//  - 服务模式（内部主力）：数据承载在服务器 SQLite——启动包 GET /api/pack（gzip
//    编码 v2 包，117MB 原表 ≈ 10-20MB）、导入 POST /api/datapack（File 直接做
//    body 流式上传，前端零内存压力——浏览器端 v3 导入 117MB 必崩的根治）；
//  - 单文件模式（兜底保留）：外网演示 / 无 Python 环境，IndexedDB 链路原样。
// 2026-11-18 审计加固：探测失败不再永久缓存（watchServerPack 双向自愈——离线
// 模式下服务器中途出现也会自动切入）；所有 fetch 带超时纪律（探测/轮询 2.5s、
// 启动拉包/镜像 4s、导入上传 5 分钟上限）；轮询幂等护栏；重建中（rebuilding）
// 跳过基线对比，防止把「重建完成前的旧包」当成基线。
// 2026-11-29 审计修复 P1-4：GET /api/pack 的三种结果分开报（取到 / 503 重建中 /
// 无包 / 请求失败）——此前非 2xx 与异常一律折叠成 null，服务器一重建就被当成「没包」，
// 整段会话静默回落内置旧数据。重建中改为轮询 ping 等它完成再取包（1s 一拍、上限 90s）；
// 启动时没取到服务器包的会话由看门狗在服务器包就绪后刷新一次。
// ============================================================

import { noteServerAppMode } from '../appSurface';
import { confirmLeave } from '../state/leaveGuard';
import { CONFIG_CHANGED_EVENT } from '../state/lplKeys';
import { getLoadedPackScope, noteUnpublishedChanges, type PackScope } from './packScope';
import { noteServerDbHealth } from './serverPackState';

let serviceModeDetected: boolean | null = null;
// Pages 为纯静态站，同一域名不会在会话中途出现本机服务。其他部署仍保留断线重探。
const onGitHubPages = (): boolean =>
  typeof location !== 'undefined' && location.hostname.toLowerCase().endsWith('.github.io');
let watcherStarted = false;
/** 看门狗当前基线（已装载包的 generatedAt）。管理台保存后在页内重取并应用新包时，经
 *  setWatchedPackBaseline 同步基线——否则下一拍会把「自己刚应用的新包」当成外部变更而整页刷新。 */
let watchedGen: string | null = null;
let dismissedRefreshGen: string | null = null;
let awaitingPackFlag = false;

export function setWatchedPackBaseline(generatedAt: string | null): void {
  watchedGen = generatedAt;
  dismissedRefreshGen = null;
  awaitingPackFlag = false;
}

export function markAwaitingServerPack(): void {
  watchedGen = null;
  awaitingPackFlag = true;
}

/** 带超时的 fetch：探测 / 取包 / 轮询，以及管理台读写、导出下载、登录与会话复核共用
 *  （2026-12-04 审计修复 E-34：后几处此前没有超时——服务器半死（连得上但不回包）时
 *  管理台页面一直停在加载态、登录按钮一直转）。超时 = 中止请求，抛 AbortError。 */
export const fetchWithTimeout = async (url: string, ms: number, init?: RequestInit): Promise<Response> => {
  const controller = new AbortController();
  const extSignal = init?.signal;
  const forwardAbort = (): void => controller.abort();
  if (extSignal?.aborted) {
    controller.abort();
  } else if (extSignal) {
    extSignal.addEventListener('abort', forwardAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: controller.signal, cache: 'no-store' });
  } finally {
    clearTimeout(timer);
    extSignal?.removeEventListener('abort', forwardAbort);
  }
};

/** 请求被超时中止（与「连不上」区分开：提示文案不同）。按 name 判断而不看 instanceof Error——
 *  AbortError 是 DOMException，各运行环境里它不一定挂在 Error 原型链上。 */
export const isAbortError = (e: unknown): boolean =>
  typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'AbortError';

/** 启动探测：/api/ping 2.5s 超时；任何失败（含 file:// 协议拒载）= 离线模式。
 *  结果仅作本次会话初值——离线模式下 watchServerPack 会持续重探（服务器中途
 *  出现自动切入服务模式），不再永久缓存。 */
export async function detectServiceMode(): Promise<boolean> {
  if (onGitHubPages()) return false;
  if (serviceModeDetected != null) return serviceModeDetected;
  try {
    const res = await fetchWithTimeout('/api/ping', 2500);
    if (res.ok) {
      const info = (await res.json()) as PingInfo;
      serviceModeDetected = info?.ok === true;
      if (serviceModeDetected) {
        noteServerAppMode(info?.appMode, info?.independentLinks);
        noteUnpublishedChanges(info?.hasUnpublishedChanges === true);
        if (noteServerDbHealth(info?.dbHealth) && typeof window !== 'undefined') {
          window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
        }
      }
      return serviceModeDetected;
    }
  } catch {
    // file:// / 服务器未启动 / 超时——全部静默回落离线模式
  }
  serviceModeDetected = false;
  return false;
}

/** 同步读探测缓存（bootstrap 之后任意时刻；未探测过 = false） */
export function isServiceMode(): boolean {
  return serviceModeDetected === true;
}

/** /api/ping 的响应（服务器状态一拍） */
interface PingInfo {
  ok?: unknown;
  appMode?: unknown;
  independentLinks?: boolean;
  hasPack?: unknown;
  rebuilding?: unknown;
  lastRebuildError?: unknown;
  hasUnpublishedChanges?: unknown;
  dbHealth?: { ok?: unknown; error?: unknown; hint?: unknown } | null;
  meta?: { generatedAt?: string } | null;
  publishMeta?: { publishVersion?: string; publishedAt?: string } | null;
}

const fetchPing = async (): Promise<PingInfo | null> => {
  try {
    const res = await fetchWithTimeout('/api/ping', 2500);
    if (!res.ok) return null;
    const info = (await res.json()) as PingInfo;
    if (info?.ok === true) {
      noteServerAppMode(info.appMode, info.independentLinks);
      noteUnpublishedChanges(info.hasUnpublishedChanges === true);
      if (noteServerDbHealth(info.dbHealth) && typeof window !== 'undefined') {
        window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
      }
    }
    return info;
  } catch {
    return null; // 服务器不可达 / 超时 / 响应不是 JSON
  }
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 服务器包的四态结果（2026-11-29 P1-4；2026-12-06 第 II 批补 unauthorized） */
export type ServerPackResult =
  | { ok: true; pack: unknown; etag?: string }
  | { ok: false; reason: 'rebuilding' } // 503：服务器正在重新派生，等它完成再取就有
  | { ok: false; reason: 'none' } // 404：服务器尚无数据包
  | { ok: false; reason: 'unauthorized' } // 401：/api/pack 需要先登录会话
  | { ok: false; reason: 'error' }; // 请求失败 / 其它状态码 / 响应不是 JSON

let lastServerPackEtag: string | null = null;
export function consumeServerPackEtag(): string | null {
  const v = lastServerPackEtag;
  lastServerPackEtag = null;
  return v;
}

/** 服务器最新 v2 包（默认读已发布的洁净看板包；scope='draft' 仅工作台/草稿预检使用）。 */
export async function fetchServerPack(
  scope: PackScope = 'published',
  opts?: { signal?: AbortSignal },
): Promise<ServerPackResult> {
  try {
    const url = scope === 'draft' ? '/api/pack?scope=draft' : '/api/pack';
    const res = await fetchWithTimeout(url, 15000, { credentials: 'same-origin', signal: opts?.signal });
    if (res.status === 401) return { ok: false, reason: 'unauthorized' };
    if (res.status === 503) return { ok: false, reason: 'rebuilding' };
    if (!res.ok) return { ok: false, reason: res.status === 404 ? 'none' : 'error' };
    const pack: unknown = await res.json();
    const etag = res.headers?.get?.('ETag') ?? null;
    lastServerPackEtag = etag;
    return etag ? { ok: true, pack, etag } : { ok: true, pack };
  } catch {
    return { ok: false, reason: 'error' };
  }
}

/** 等服务器重建的上限 / 轮询间隔（现网全量派生实测约 15 s；首启冷盘留足余量） */
const SERVER_PACK_WAIT_MS = 90000;
const SERVER_PACK_POLL_MS = 1000;

/** 服务器重建中（/api/pack 503）时等它完成再取包，期间不回落（2026-11-29 审计修复 P1-4）。
 *  「改完 data/ 文件 → 切到浏览器刷新」是内部部署的标准流程，刷新这一下自己就把重建
 *  踢起来——此前紧跟的 GET /api/pack 拿到 503 被当成「服务器没包」，页面照常出图但是
 *  内置旧数据（销量 0 行、SKU 集不同、无上一代），且服务器新配置已经镜像进来。
 *  每 intervalMs 探一拍 ping，rebuilding 变 false 就重取；到上限仍没好 = 仍报 rebuilding，
 *  由调用方回落（看门狗会在服务器包就绪后刷新一次）。提前结束的两种情形：
 *   · 重建结束但服务器明确回「没有包」（首启数据坏了、又没有旧包）——再等也不会有；
 *   · ping 连续 3 次失败（服务器挂了）——干等到上限只是白等。
 *  onWait(true/false) 标记等待区间的起止，调用方据此给出不白屏的静态提示。 */
export async function fetchServerPackWhenReady(
  first: ServerPackResult,
  opts: { intervalMs?: number; maxWaitMs?: number; onWait?: (waiting: boolean) => void; scope?: PackScope; signal?: AbortSignal } = {},
): Promise<ServerPackResult> {
  if (first.ok || first.reason !== 'rebuilding') return first;
  const intervalMs = opts.intervalMs ?? SERVER_PACK_POLL_MS;
  const scope = opts.scope ?? 'published';
  const deadline = Date.now() + (opts.maxWaitMs ?? SERVER_PACK_WAIT_MS);
  opts.onWait?.(true);
  try {
    let pingFailures = 0;
    for (;;) {
      if (opts.signal?.aborted) return { ok: false, reason: 'error' };
      const info = await fetchPing();
      if (info?.ok !== true) {
        pingFailures += 1;
        if (pingFailures >= 3) return { ok: false, reason: 'error' };
      } else {
        pingFailures = 0;
        if (info.rebuilding !== true) {
          const again = await fetchServerPack(scope, { signal: opts.signal });
          if (!('reason' in again) || again.reason !== 'rebuilding') return again; // 等到了 / 没包 / 失败
        }
      }
      if (Date.now() >= deadline) return { ok: false, reason: 'rebuilding' };
      await sleep(intervalMs);
    }
  } finally {
    opts.onWait?.(false);
  }
}

// 「启动时服务器包回落原因」的会话级状态与类型在 ./serverPackState（2026-11-29 审计修复
// P1-4：叶子模块，不随本模块被整体打桩）；这里转导出，既有 import 路径不变
export { noteServerPackFallback, serverPackFallbackReason, type ServerPackFallbackReason } from './serverPackState';

/** 服务模式数据看门（2026-11-18 Eason「数据文件编辑完前端就变化」）：
 *  - 服务模式：轮询 /api/ping 的 meta.generatedAt 与**已装载包**的基线对比
 *    （基线由调用方传入，堵「启动装载与首拍之间发生重建被吞」的窗口）；
 *    rebuilding=true（服务器后台重建中）跳过——等完成后下拍再比；
 *    变化 → 刷新页面载新包。仅可见标签页轮询。
 *  - 离线模式（探测失败过）：持续重探——服务器中途启动/从挂死恢复时自动
 *    reload 切入服务模式（修复审计「探测负结果永久缓存 × 服务器恢复不可达」）。
 *  幂等：watcherStarted 护栏，重复调用只挂一个 interval。
 *  awaitingPack（2026-11-29 审计修复 P1-4）：启动时没取到服务器包而回落了本机数据的会话——
 *  服务器包就绪（hasPack 且非重建中）后刷新一次载入。此前把就绪后第一拍的 generatedAt 直接
 *  记成基线，整段会话停在旧数据上，直到用户再次手动刷新。 */
/** 页面是否有打开的浮层（antd Modal/Drawer/Popover/Dropdown 或选品浮窗/简报面板/调出修改条/分享浮层）——
 *  有则不自动 reload（销毁进行中的预览/编辑），改非阻塞横幅让用户决定刷新 */
export function hasBlockingOverlay(options?: { ignorePassivePopovers?: boolean }): boolean {
  try {
    const visible = (el: Element): boolean => {
      const s = getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden';
    };
    if (Array.from(document.querySelectorAll('.ant-modal-wrap')).some(visible)) return true;
    if (document.querySelector('.ant-drawer-open')) return true;
    // The public dashboard swaps data in place. Passive hover tips (e.g. the
    // three view examples) must not freeze an unattended display indefinitely.
    const blocks = (el: Element) => visible(el) && (!options?.ignorePassivePopovers ||
      el.querySelector('button, input, textarea, select, a[href], [contenteditable], [role="button"], [tabindex="0"]'));
    if (Array.from(document.querySelectorAll('.ant-popover:not(.ant-popover-hidden)')).some(blocks)) return true;
    if (document.querySelector('.ant-dropdown-open')) return true;
    const customOverlays = [
      '[data-lpl-picker-panel]',
      '[data-testid="briefing-sidebar"]',
      '[data-testid="briefing-edit-banner"]',
      '[data-testid="header-share-popover"]',
    ];
    if (Array.from(document.querySelectorAll(customOverlays.join(', '))).some(visible)) return true;
    return false;
  } catch {
    return false;
  }
}

/** 右下非阻塞刷新提示卡片（幂等，永不遮挡 52px PageHeader 顶栏按钮）：说明文案 + 立即刷新 + 稍后 */
export function showRefreshBanner(message: string, pendingGen?: string | null): void {
  const existing = document.getElementById('lpl-server-refresh-banner');
  if (existing) {
    const msgEl = existing.querySelector('[data-lpl-refresh-msg]');
    if (msgEl) msgEl.textContent = message;
    if (pendingGen !== undefined) {
      existing.setAttribute('data-pending-gen', pendingGen ?? '');
    }
    return;
  }
  const bar = document.createElement('div');
  bar.id = 'lpl-server-refresh-banner';
  bar.setAttribute('role', 'status');
  if (pendingGen) bar.setAttribute('data-pending-gen', pendingGen);
  bar.style.cssText = [
    'position:fixed',
    'right:72px',
    'bottom:24px',
    'max-width:min(480px, calc(100vw - 96px))',
    'z-index:2100',
    'display:flex',
    'align-items:center',
    'gap:8px',
    'padding:10px 14px',
    'background:var(--pl-canvas)',
    'color:var(--pl-ink)',
    'border:1px solid var(--pl-hairline)',
    'border-radius:8px',
    'font-size:12px',
    'line-height:18px',
    'box-shadow:0 8px 24px rgba(0,0,0,0.08), 0 0 0 1px rgba(0,0,0,0.06)',
    'box-sizing:border-box',
  ].join(';');
  const text = document.createElement('span');
  text.setAttribute('data-lpl-refresh-msg', 'true');
  text.style.cssText = 'flex:1;min-width:0;';
  text.textContent = message;

  const actions = document.createElement('span');
  actions.style.cssText = 'display:inline-flex;align-items:center;gap:6px;flex-shrink:0;';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.setAttribute('data-testid', 'server-refresh-now');
  btn.textContent = '立即刷新';
  btn.style.cssText = [
    'height:26px',
    'padding:0 11px',
    'border:1px solid var(--pl-ink)',
    'background:var(--pl-ink)',
    'color:var(--pl-canvas)',
    'font-size:12px',
    'font-weight:600',
    'border-radius:6px',
    'cursor:pointer',
    'white-space:nowrap',
  ].join(';');
  btn.onclick = (): void => {
    if (!confirmLeave()) return;
    window.location.reload();
  };

  const laterBtn = document.createElement('button');
  laterBtn.type = 'button';
  laterBtn.setAttribute('data-testid', 'server-refresh-later');
  laterBtn.textContent = '稍后';
  laterBtn.style.cssText = [
    'height:26px',
    'padding:0 9px',
    'border:1px solid var(--pl-hairline)',
    'background:var(--pl-canvas)',
    'color:var(--pl-body)',
    'font-size:12px',
    'border-radius:6px',
    'cursor:pointer',
    'white-space:nowrap',
  ].join(';');
  laterBtn.onclick = (): void => {
    const g = bar.getAttribute('data-pending-gen');
    if (g) dismissedRefreshGen = g;
    bar.remove();
  };

  actions.append(btn, laterBtn);
  bar.append(text, actions);
  document.body.append(bar);
}

/** 「等服务器包就绪」触发的自动刷新计数（sessionStorage：跨刷新保留、关页签即清）：刷新后
 *  仍取不到包时会反复重载——连续两轮就不再自动刷，改横幅让用户决定 */
const AWAIT_RELOADS_KEY = 'lpl3.serverPackAwaitReloads';
const AWAIT_RELOADS_LIMIT = 2;

function noteAwaitReload(): boolean {
  try {
    const done = Number(window.sessionStorage.getItem(AWAIT_RELOADS_KEY) ?? 0);
    if (done >= AWAIT_RELOADS_LIMIT) return false;
    window.sessionStorage.setItem(AWAIT_RELOADS_KEY, String(done + 1));
  } catch {
    /* 存储不可用：不限次 */
  }
  return true;
}

function clearAwaitReloads(): void {
  try {
    window.sessionStorage.removeItem(AWAIT_RELOADS_KEY);
  } catch {
    /* 存储不可用 */
  }
}

let reloadDirtyCheck: (() => boolean) | null = null;
const scopedReloadDirtyChecks = new Set<() => boolean>();
/** 管理台存在未保存编辑时登记脏检查，避免后台轮询强刷冲掉用户输入 */
export function setReloadDirtyCheck(fn: (() => boolean) | null): void {
  reloadDirtyCheck = fn;
  if (fn === null) scopedReloadDirtyChecks.clear();
}
/** 作用域级脏检查注册（支持父页面与子抽屉/弹窗并存，卸载仅注销自身，不覆盖父页面守卫） */
export function registerReloadDirtyCheck(fn: () => boolean): () => void {
  scopedReloadDirtyChecks.add(fn);
  return () => {
    scopedReloadDirtyChecks.delete(fn);
  };
}
/** 探测当前挂载的管理台页面是否存在尚未保存的草稿或未入库的清洗核验会话 */
export function hasUnsavedAdminChanges(): boolean {
  if (reloadDirtyCheck?.() === true) return true;
  for (const fn of scopedReloadDirtyChecks) {
    if (fn() === true) return true;
  }
  return false;
}

export function watchServerPack(
  baselineGeneratedAt: string | null,
  opts: { intervalMs?: number; awaitingPack?: boolean } = {},
): void {
  if (typeof window === 'undefined' || onGitHubPages() || watcherStarted) return;
  watcherStarted = true;
  watchedGen = baselineGeneratedAt ?? null;
  if (!awaitingPackFlag && opts.awaitingPack === true) awaitingPackFlag = true;
  if (!awaitingPackFlag && watchedGen != null) clearAwaitReloads(); // 本会话已装载服务器包：自动刷新计数归零
  const refresh = (message: string, counted: boolean, pendingGen?: string | null): void => {
    // 浮层打开中不强制 reload（销毁进行中的预览/编辑）→ 横幅协商；
    // counted = 这一类刷新有次数上限，超限同样改横幅
    if (hasBlockingOverlay() || hasUnsavedAdminChanges()) showRefreshBanner(message, pendingGen);
    else if (counted && !noteAwaitReload()) {
      // 不写品牌名（2026-12-04 审计 E-51：页头 / 标题与这句横幅曾是两套品牌名；品牌名以页头常量为准）
      showRefreshBanner(`服务器数据已就绪，但本页已自动刷新 ${AWAIT_RELOADS_LIMIT} 次仍未载入——请点击刷新；若仍然如此，请检查本机数据服务是否已启动`, pendingGen);
    } else window.location.reload();
  };
  const poll = async (): Promise<void> => {
    if (document.visibilityState !== 'visible') return;
    try {
      const info = await fetchPing();
      if (info?.ok !== true) return;
      if (serviceModeDetected !== true) {
        // 离线模式自愈：服务器出现了（有数据源即值得切入服务模式）→ 重载。
        // 2026-12-04 审计修复 E-34：有浮层打开时同样走横幅协商，不再绕过「浮层打开中不强制 reload」
        if (info.hasPack === true) refresh('服务器已启动，刷新后载入实时数据', false);
        return;
      }
      if (info.rebuilding === true) return; // 后台重建中：等完成，不比对旧包
      if (info.hasPack !== true) return;
      if (awaitingPackFlag) {
        // 启动或登录后未取到服务器包 → 现在就绪了：刷新一次载入，再把这一拍记成基线
        awaitingPackFlag = false;
        watchedGen = info.meta?.generatedAt ?? null;
        refresh('服务器数据包已就绪，刷新后载入', true, watchedGen);
        return;
      }
      if (getLoadedPackScope() !== 'published') return;
      const gen = info.meta?.generatedAt ?? '';
      if (!gen) return;
      if (watchedGen == null) {
        watchedGen = gen; // 未传基线（兜底）：首拍建立基线
        return;
      }
      if (gen !== watchedGen) {
        if (dismissedRefreshGen === gen) return;
        refresh('服务器数据已更新（已发布看板刷新，点击立即载入）', false, gen);
      }
    } catch {
      // 服务器暂不可达：静默，下拍再试
    }
  };
  window.setInterval(poll, opts.intervalMs ?? 15000);
  void poll();
}
