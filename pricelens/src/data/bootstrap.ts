// ============================================================
// 两段式启动的数据前置段（2026-11-14 数据包机制）：mount 前先把持久化的数据
// 包 applyDataPack 原位置换——必须发生在任何数据消费方模块初始化之前
// （main.tsx 据此动态 import App，App 树全部模块在置换后才加载，各模块级缓存
// Map 因此天然一致）。任何失败都回落内置数据（只在控制台警告，不阻塞 mount）。
// 2026-11-16 审视修复：apply 失败的包（版本不匹配/内容损坏）永远不会成功载入，
// 留在 IndexedDB 只会每次启动重复失败——顺手清除，让「配置页重新导入」成为
// 唯一恢复路径；读取失败（IDB 不可用等瞬时问题）不动存储。
// 2026-11-18 服务模式（前后端分离）：探测到本机 Python 服务器时优先装载服务器
// 数据包（GET /api/pack，gzip v2 编码包）；优先级 = 服务器包 > IndexedDB 导入包
// > 构建期内置。服务器无包/装载失败继续走 IndexedDB 链（多一层兜底：曾用单文件
// 模式导入过的机器切到服务器模式但尚未导包时，旧包仍优于内置）。
// ============================================================
import { applyDataPack } from './index';
import { clearDataPack, loadDataPack } from './dataPackStore';
import { detectServiceMode, fetchServerPack, fetchServerPackWhenReady, watchServerPack } from './serviceMode';
import { noteServerPackFallback } from './serverPackState';
import { LPL } from '../state/lplKeys';

/** 服务模式配置镜像（WP-D）：启动时 GET /api/config → 写入 localStorage 同名键
 *  （读时消费点零改动）。服务器权威：快照缺的段 = 移除本地键（对齐服务器状态），
 *  防本机与服务器漂移。任何失败静默跳过（本地配置仍可用）。
 *  2026-11-18 审计加固：①服务器 config.json 缺失/坏档（返回 {}）≠「显性清空」
 *  ——跳过镜像，不再误删本地 9 键；②dictionaries 段整体缺失时对四个 C3 键
 *  显式 removeItem（与业务规则段的「缺段=移除」不变量对齐）；③4s 超时纪律
 *  （服务器重建中不再白屏阻塞启动）；④待发队列重试（syncConfigToServer 失败
 *  时落 LPL3.config.syncPending，启动时重发——离线/瞬断期间导入的配置不再
 *  被服务器旧配置静默覆盖丢失）。 */
const SYNC_PENDING_KEY = 'LPL3.config.syncPending';
/** 启动重发待发配置的超时（2026-11-29 审计修复 P2-3） */
const RESEND_TIMEOUT_MS = 30000;

async function mirrorServerConfig(): Promise<Array<[string, string | null]> | null> {
  const store = typeof localStorage !== 'undefined' ? localStorage : null;
  if (!store) return null;
  // 待发队列先行：上次同步失败的配置快照重发（成功才清；服务器仍不可达则保留）
  const pending = store.getItem(SYNC_PENDING_KEY);
  if (pending) {
    // 2026-11-29 审计修复 P2-3：重发带 30s 超时。POST /api/config 会让服务器同步重派生
    // （现网实测 15 s）——此前这一步没有超时，服务器一旦不回执，启动就永远卡在这里白屏。
    // 超时 = 请求早已送达、只是派生还没完：视为「服务器已接收并在派生」，清掉待发键继续
    // 启动（服务器派生完 generatedAt 一变，看门狗会刷新载入）。只有网络错误 / 错误回执
    // （服务器不可达、没收到）才保留待发键，下次启动再试。
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), RESEND_TIMEOUT_MS);
    let accepted = false;
    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: pending,
        signal: controller.signal,
      });
      accepted = res.ok;
    } catch {
      accepted = controller.signal.aborted;
    } finally {
      clearTimeout(timer);
    }
    if (accepted) store.removeItem(SYNC_PENDING_KEY);
  }
  let cfg: Record<string, unknown> | null = null;
  try {
    const res = await fetch('/api/config', { cache: 'no-store' });
    if (res.ok) cfg = (await res.json()) as Record<string, unknown> | null;
  } catch {
    return null; // 服务器未启动 / 超时——本地配置原样保留
  }
  if (!cfg || typeof cfg !== 'object' || Object.keys(cfg).length === 0) {
    return null; // 服务器无配置（新装/坏档）≠ 显性清空：不动本地键
  }
  // 回滚快照（2026-11-18 审计：服务器包 apply 失败回落 IndexedDB 时，配置已被
  // 镜像成服务器新配置而数据是旧配置派生的——混合态。写前留 9 键旧值，失败时
  // 整套恢复）
  const snapshot: Array<[string, string | null]> = [];
  const dicts = (cfg.dictionaries ?? null) as Record<string, unknown> | null;
  const mapping: Array<[string, string, Record<string, unknown> | null]> = [
    [LPL.cfgSeriesRules, 'seriesRules', null],
    [LPL.cfgModelAliases, 'modelAliases', null],
    [LPL.cfgTierLadders, 'tierLadders', null],
    [LPL.cfgPromoRows, 'promoRows', null],
    [LPL.cfgBenchmarkMatrix, 'benchmarkMatrix', null],
    [LPL.cfgCountryAliases, 'countryCodes', dicts],
    [LPL.cfgPlatformAliases, 'platformAliases', dicts],
    [LPL.cfgStoreAliases, 'storeAliases', dicts],
    [LPL.cfgIndustryOfCat, 'industryOfCat', dicts],
  ];
  for (const [key, src, section] of mapping) {
    const value = section != null ? section[src] : cfg[src];
    snapshot.push([key, store.getItem(key)]);
    try {
      if (value == null) store.removeItem(key);
      else store.setItem(key, JSON.stringify(value));
    } catch {
      /* 存储不可用：静默降级 */
    }
  }
  return snapshot;
}

/** 镜像回滚：恢复 9 键快照（server 包 apply 失败回落 IndexedDB 时调用——配置
 *  回到本地旧值，与本地旧包派生口径一致） */
function restoreConfigSnapshot(snapshot: Array<[string, string | null]> | null): void {
  const store = typeof localStorage !== 'undefined' ? localStorage : null;
  if (!store || !snapshot) return;
  for (const [key, raw] of snapshot) {
    try {
      if (raw == null) store.removeItem(key);
      else store.setItem(key, raw);
    } catch {
      /* 存储不可用：静默降级 */
    }
  }
}

/** index.html 首屏静态占位的文字：等待服务器重建期间如实说明在等什么（App 尚未挂载，
 *  不新增组件——改的是占位自己的文字；App 首次 render 会整体替换容器） */
const BOOT_TEXT_SELECTOR = '.boot-text';
const BOOT_TEXT_LOADING = '正在载入价格数据…';
const BOOT_TEXT_WAITING = '服务器数据更新中，正在等待重新派生…';

function setBootWaiting(waiting: boolean): void {
  const el = typeof document !== 'undefined' ? document.querySelector<HTMLElement>(BOOT_TEXT_SELECTOR) : null;
  if (el) el.textContent = waiting ? BOOT_TEXT_WAITING : BOOT_TEXT_LOADING;
}

export async function applyPersistedDataPack(): Promise<void> {
  // 启动时没取到服务器包而回落：记下原因，配置页「数据来源」据此如实区分（P1-4）
  let awaitingServerPack = false;
  if (await detectServiceMode()) {
    const snapshot = await mirrorServerConfig();
    try {
      // 2026-11-29 审计修复 P1-4：/api/pack 三态。重建中（503）先轮询等它完成再取、期间
      // 不回落——此前 503 与 404 / 异常一律折叠成 null，刷新页面自己踢起的重建被当成
      // 「服务器没包」，整段会话静默使用内置旧数据（销量 0 行、SKU 集不同、无上一代）。
      const first = await fetchServerPack();
      const result = await fetchServerPackWhenReady(first, { onWait: setBootWaiting });
      if (result.ok) {
        const applied = applyDataPack(result.pack);
        if (applied.ok) {
          // 数据看门：data/ 文件夹被编辑 → 服务器自动重派生 → 刷新载新包；
          // 基线 = 已装载包的 generatedAt（堵「装载与首拍之间重建被吞」窗口）。
          // 应用失败回落 IndexedDB 时不挂看门（数据口径已错位，避免错误刷新）。
          const gen = (result.pack as { generatedAt?: string })?.generatedAt ?? null;
          watchServerPack(typeof gen === 'string' ? gen : null);
          return;
        }
        console.warn('[PriceLens 数据] 服务器数据包无效，回落本机持久化数据：', applied.error);
        restoreConfigSnapshot(snapshot); // 配置回滚到本地旧值（与旧包派生口径一致）
        noteServerPackFallback('invalid'); // 配置页据实说明；不挂「就绪后刷新」（刷新多少次都还是无效）
      } else {
        // 没取到服务器包（等重建超时 / 服务器尚无数据包 / 请求失败）：回落本机数据。配置
        // 同样恢复到本地旧值——此前只有「取到包但 apply 失败」才恢复，这三种情形下服务器
        // 的新配置已被镜像进来，与本机旧数据是混合态。回落后由看门狗等服务器包就绪再刷新。
        console.warn('[PriceLens 数据] 未取到服务器数据包，回落本机持久化数据：', result.reason);
        restoreConfigSnapshot(snapshot);
        noteServerPackFallback(result.reason);
        awaitingServerPack = true;
      }
    } catch (error) {
      console.warn('[PriceLens 数据] 服务器数据包读取失败，回落本机持久化数据：', error);
      restoreConfigSnapshot(snapshot);
      noteServerPackFallback('error');
      awaitingServerPack = true;
    }
  }
  // 离线模式：挂离线自愈看门（服务器中途出现自动切入服务模式）——但拿到的是
  // 本地数据基线，传 null 让首拍建立基线
  watchServerPack(null, { awaitingPack: awaitingServerPack });
  try {
    const pack = await loadDataPack();
    if (!pack) return;
    const applied = applyDataPack(pack);
    if (!applied.ok) {
      console.warn('[PriceLens 数据] 持久化数据包无效，已回落内置数据：', applied.error);
      await clearDataPack();
    }
  } catch (error) {
    console.warn('[PriceLens 数据] 持久化数据包读取失败，使用内置数据：', error);
  }
}
