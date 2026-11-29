// ============================================================
// 配置页 · 数据包区块（2026-11-14 Eason「价格数据完全以导入方式承载 +
// 本地可运行、可快速迁移到其他电脑」）：
//  - 导入数据包：单文件 JSON（buildDataPack 产物）→ applyDataPack 原位置换 +
//    IndexedDB 持久化 → 刷新后由两段式启动自动载入；浏览器拒绝持久化时
//    仅本会话生效（memory 置换仍在，UI 明确提示）；
//  - 导出当前数据包：当前内存态（内置或已导入）序列化下载，可在配置页重新导入；
//  - 还原内置数据：清持久化 + 刷新（内置数据始终兜底，不会被导入破坏）。
// 2026-11-18 服务模式（前后端分离）：探测到本机 Python 服务器（server/server.py）
//    时导入/重派生/还原改走服务器 API——导入 = File 直接做 POST body 流式上传
//    （前端零内存压力，117MB 级全量包根治「浏览器导不进」）、服务器 Python 引擎
//    派生 + SQLite 落库、刷新后 bootstrap 从 GET /api/pack 装载 gzip v2 包。
//    非服务模式（在线 Pages / 未探测到服务器）走浏览器内置数据 + IndexedDB 导入链路。
//    离线单文件已退役（2026-11-27）：不再有「应用文件 + 数据包」的拷贝迁移说法。
// 查阅者（RBAC）：只读——导入/还原置灰（改的是本机数据承载），导出不限制。
// 2026-11-29 审计修复：服务模式「还原内置数据」的确认框如实列出将移走的服务器文件与
// 备份目录（P1-10）；「数据来源」按回落原因区分（P1-4）；服务器最近一次重建失败时给出
// 提示行（P2-35）。
// 数据校验与置换全部在 data/index.ts applyDataPack（先解码校验后整体提交）。
// ============================================================
import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, CSSProperties } from 'react';
import { Alert, Button, Popconfirm, Tooltip, message } from 'antd';
import { DownloadOutlined, ReloadOutlined, RollbackOutlined, UploadOutlined } from '@ant-design/icons';
import { buildDataPack, dataMeta, applyDataPack, type DataPackMeta } from '../../data';
import { clearDataPack, loadDataPack, saveDataPack } from '../../data/dataPackStore';
import { isServiceMode } from '../../data/serviceMode';
import { serverPackFallbackReason, type ServerPackFallbackReason } from '../../data/serverPackState';
import { useConfigVersion } from '../../state/configStore';
import { canEditConfig } from '../../access/role';
import { color, font } from '../../theme/tokens';

const packFileNameOf = (generatedAt: string): string => {
  const d = new Date(generatedAt);
  const ymd = Number.isNaN(d.getTime()) ? 'export' : `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `pricelens-数据包-${ymd}.json`;
};

const fmtTime = (iso: string | null): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { hour12: false });
};

const infoLine: CSSProperties = { fontSize: 12, lineHeight: '20px', color: color.body };
/** 文件名 / 目录名等技术标识用等宽字体（DESIGN.md：Geist Mono 用于技术标识） */
const codeStyle: CSSProperties = { fontFamily: font.mono, fontSize: 12 };

/** 服务模式「还原内置数据」会从服务器 data/ 移走的文件（与 server/server.py 的清单一致；
 *  服务器上存在哪个移哪个）。2026-11-29 审计修复 P1-10：这个按钮动的是服务器源数据与
 *  权威配置表的唯一副本，确认框必须如实说清楚——此前与浏览器本机模式共用「将清除本机
 *  持久化的导入数据包」的说法 */
const SERVER_RESET_FILES: ReadonlyArray<readonly [file: string, what: string]> = [
  ['offers.csv / offers.json', '街价原表'],
  ['sales.csv / sales.xlsx / sales.json', 'PSI 销量'],
  ['config_tables.xlsx', '权威配置表：匹配表 / 竞品匹配 / 价格档位 / 大促档期 / 上一代配置'],
  ['last-import.json', '上传包，含 ZA 月度数据'],
  ['latest-pack.json', '派生包'],
];

/** 服务模式回落本机数据的原因 → 「数据来源」里的说明（2026-11-29 审计修复 P1-4）。
 *  此前回落时一律写「服务器尚无数据包」：等待重新派生超时、请求失败、数据包无效时都是错的 */
const SERVER_FALLBACK_WHY: Record<ServerPackFallbackReason, string> = {
  rebuilding: '等待服务器数据重新派生超时，就绪后会自动刷新载入',
  none: '服务器尚无数据包',
  error: '未能取到服务器数据包：请求失败或响应异常',
  invalid: '服务器数据包无效，无法应用',
};

export default function DataPackBlock({ canEdit }: { canEdit: boolean }) {
  const version = useConfigVersion();
  const meta: DataPackMeta = dataMeta();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const serviceMode = isServiceMode();
  const fallbackReason = serviceMode ? serverPackFallbackReason() : null;

  // 服务器最近一次失败的重建（2026-11-29 审计修复 P2-35）：源文件编辑坏档时服务器保旧包
  // 继续服务，/api/ping 的 lastRebuildError 是唯一能看出「这次数据没更新成功」的地方——
  // 此前界面没有任何提示，页面无感地停在旧数据。进入本区块（及配置变更后）探一拍。
  const [rebuildError, setRebuildError] = useState<{ message: string; at: string | null } | null>(null);
  useEffect(() => {
    if (!serviceMode) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch('/api/ping', { cache: 'no-store' });
        if (!res.ok) return;
        const info = (await res.json()) as { lastRebuildError?: unknown; lastRebuildErrorAt?: unknown };
        if (cancelled) return;
        setRebuildError(
          typeof info.lastRebuildError === 'string' && info.lastRebuildError
            ? { message: info.lastRebuildError, at: typeof info.lastRebuildErrorAt === 'string' ? info.lastRebuildErrorAt : null }
            : null,
        );
      } catch {
        /* 服务器不可达：不在这里提示（「数据来源」行已说明当前用的是哪份数据） */
      }
    })();
    return (): void => {
      cancelled = true;
    };
  }, [serviceMode, version]);

  // 服务器 API 结果（服务模式导入/重派生返回的 {ok, error, diag, meta}）。
  // 2026-11-18 审计加固：AbortController 超时（上传+派生 5 分钟上限）——服务器
  // 挂死时 fetch 永不 settle 曾让 busy 恒 true + message.loading(0) 双重泄漏。
  // backupDir / removed：还原接口回的备份目录与移走清单（2026-11-29 审计修复 P1-10）。
  const postServer = async (path: string, body?: BodyInit): Promise<{
    error?: string;
    diag?: DataPackMeta['offersDiag'];
    backupDir?: string | null;
    removed?: string[];
  }> => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 5 * 60 * 1000);
    let res: Response;
    try {
      res = await fetch(path, {
        method: 'POST',
        ...(body != null ? { body } : {}),
        headers: body != null ? { 'Content-Type': 'application/json' } : undefined,
        signal: controller.signal,
      });
    } catch (error) {
      window.clearTimeout(timer);
      throw new Error(error instanceof DOMException && error.name === 'AbortError'
        ? '服务器响应超时（5 分钟）——请检查服务器进程是否还在运行，稍后重试'
        : `无法连接服务器：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      window.clearTimeout(timer);
    }
    const info = (await res.json().catch(() => null)) as {
      ok?: boolean;
      error?: string;
      diag?: DataPackMeta['offersDiag'];
      backupDir?: string | null;
      removed?: string[];
    } | null;
    if (!res.ok || !info?.ok) throw new Error(info?.error || `服务器响应异常（HTTP ${res.status}）`);
    return { diag: info.diag, backupDir: info.backupDir ?? null, removed: info.removed ?? [] };
  };

  // 2026-11-18 配置表化：原表模式（v3）包的派生结果依赖当前配置表（系列规则/型号
  // 别名/对标矩阵/分档阶梯/大促档期）。配置表导入后点此按钮 = 用持久化包重跑归一
  // 派生（不改包本身，只重算维表/事实），避免「改了表还要重新选文件导一遍」。
  // 服务模式：POST /api/rederive（服务器用已存原包 + 服务器配置重跑 Python 引擎）。
  const onRederive = async (): Promise<void> => {
    if (busy) return;
    if (!canEditConfig()) {
      message.error('查阅者不可更改本机数据承载，请联系 GTM');
      return;
    }
    setBusy(true);
    try {
      if (serviceMode) {
        const info = await postServer('/api/rederive');
        const diagRows = info.diag?.rowsOut;
        message.success(`已按服务器当前配置重新派生${diagRows != null ? `（${diagRows.toLocaleString()} 事实行）` : ''}，即将刷新页面`);
        window.setTimeout(() => window.location.reload(), 700);
        return;
      }
      const stored = await loadDataPack();
      if (!stored) {
        message.warning('本机没有持久化的数据包（当前数据为内置或未持久化），无需重新派生');
        return;
      }
      const applied = applyDataPack(stored);
      if (!applied.ok) {
        message.error(`重新派生失败：${applied.error}`);
        return;
      }
      message.success(`已按当前配置表重新派生（${applied.counts.products.toLocaleString()} SKU / ${applied.counts.factWeekly.toLocaleString()} 事实行）`);
    } catch (error) {
      message.error(`重新派生失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const onImportFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = ''; // 同一文件可重复选择
    if (!file || busy) return;
    // 防纵深（2026-11-16 审视修复）：与全站写 API 门控模式一致——按钮置灰之外
    // 入口函数再校验一次 canEditConfig（role.ts 防御清单登记）
    if (!canEditConfig()) {
      message.error('查阅者不可更改本机数据承载，请联系 GTM');
      return;
    }
    setBusy(true);
    try {
      if (serviceMode) {
        // File 直接做 POST body：浏览器流式发送，前端不读全文不 JSON.parse——
        // 117MB 级全量包在服务器 Python 进程处理（内存无压力），根治浏览器端
        // 「五份全量内存拷贝」的崩溃链。上传 + 派生同步等待（本机 localhost，
        // 全量约 10-60s），期间按钮 loading。
        const loading = message.loading('已上传服务器，正在派生（全量包约 1 分钟内）…', 0);
        try {
          const info = await postServer('/api/datapack', file);
          window.setTimeout(loading, 0);
          const diagRows = info.diag?.rowsOut;
          message.success(`数据包已导入服务器（${diagRows != null ? `${diagRows.toLocaleString()} 事实行` : '已生效'}），即将刷新页面`);
          window.setTimeout(() => window.location.reload(), 700);
        } catch (error) {
          window.setTimeout(loading, 0);
          throw error;
        }
        return;
      }
      const text = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        message.error('文件不是有效的 JSON');
        return;
      }
      const applied = applyDataPack(parsed);
      if (!applied.ok) {
        message.error(`导入失败：${applied.error}`);
        return;
      }
      const { persisted } = await saveDataPack(parsed as Parameters<typeof saveDataPack>[0]);
      if (!persisted) {
        // 不能刷新（2026-11-16 审视修复）：持久化失败时刷新 = 两段式启动读不到
        // 包、回落内置数据，刚导入的结果被静默撤销。保留本会话内存态并明确警告。
        message.warning('数据包已导入，但浏览器未允许持久化（隐私模式 / 配额限制），仅本次会话生效——刷新或关闭后会回到原数据。如需长期使用，请调整浏览器设置后重新导入。', 6);
        return;
      }
      message.success('数据包已导入并持久化，即将刷新页面');
      window.setTimeout(() => window.location.reload(), 700);
    } catch (error) {
      message.error(`导入失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const onExport = (): void => {
    const pack = buildDataPack();
    const blob = new Blob([JSON.stringify(pack)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = packFileNameOf(pack.generatedAt);
    a.click();
    URL.revokeObjectURL(url);
    message.success('数据包已导出，可在配置页「导入数据包」重新导入');
  };

  const onReset = async (): Promise<void> => {
    // 2026-11-18 审计加固：与导入/重派生同款三道门——busy 防并发（reset 在途时
    // 再点导入会两操作交错）、RBAC 纵深（Popconfirm disabled 之外的入口函数复检）
    if (busy) return;
    if (!canEditConfig()) {
      message.error('查阅者不可更改本机数据承载，请联系 GTM');
      return;
    }
    setBusy(true);
    try {
      if (serviceMode) {
        let backupDir: string | null;
        try {
          backupDir = (await postServer('/api/datapack/reset')).backupDir ?? null;
        } catch (error) {
          message.error(`还原失败：${error instanceof Error ? error.message : String(error)}`);
          return;
        }
        // 本机旧包一并清掉（服务模式优先服务器包，但防回退混淆）；清失败不能
        // 刷新——applyPersistedDataPack 会把没删掉的包重新载入，与非服务模式分支
        // 同一 2026-11-16 语义
        const { cleared } = await clearDataPack();
        if (!cleared) {
          message.warning('服务器源文件已移入备份目录，但本机持久化包清除失败（存储被占用）——请关闭其他标签页后重试，暂不刷新。', 6);
          return;
        }
        // 2026-11-29 审计修复 P1-10：服务器源文件是移进备份目录、不是删除——提示带上
        // 目录，用户知道去哪里找回（服务器回 backupDir = null 表示本来就没有可移走的文件）
        message.success(
          backupDir
            ? `服务器源文件已移入备份目录，可按需找回：${backupDir}；即将刷新页面（回落内置数据）`
            : '服务器上没有可还原的源数据；即将刷新页面（回落内置数据）',
          8,
        );
        window.setTimeout(() => window.location.reload(), 700);
        return;
      }
    // cleared=false（删除失败）时不能刷新：刷新后 applyPersistedDataPack 会把
    // 没删掉的包重新载入，界面说「已还原」而数据原封不动（2026-11-16 审视修复）
    const { cleared } = await clearDataPack();
    if (!cleared) {
      message.warning('清除持久化数据包失败（存储被占用或不可写），尚未还原——请关闭其他打开了本应用的标签页后重试。');
      return;
    }
    message.success('已还原为内置数据，即将刷新页面');
    window.setTimeout(() => window.location.reload(), 700);
    } finally {
      setBusy(false);
    }
  };

  const readOnlyHint = '查阅者不可更改本机数据承载，请联系 GTM';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 720 }}>
      <div style={infoLine}>
        当前数据来源：
        <span style={{ fontWeight: 600, color: meta.source === 'imported' ? '#0062d9' : undefined }}>
          {serviceMode
            // 2026-11-29 审计修复 P1-4：服务模式下按「启动时有没有取到服务器包」区分——回落的
            // 话写明真实原因（等待超时 / 尚无数据包 / 请求失败 / 包无效），不再一律写「服务器尚无
            // 数据包」；回落后装的可能是内置数据，也可能是本机此前导入的包
            ? (fallbackReason == null
              ? `服务器数据包（v${meta.packVersion} · Python 引擎派生）`
              : `服务器模式 · ${meta.source === 'imported' ? '本机此前导入的数据包' : '内置数据'}（${SERVER_FALLBACK_WHY[fallbackReason]}）`)
            : meta.source === 'imported' ? `导入数据包（v${meta.packVersion}${meta.packVersion === 3 ? ' · 原表模式' : ''}）` : '内置数据'}
        </span>
        {'　'}数据包生成时间：{fmtTime(meta.generatedAt)}
        {'　'}导入应用时间：{fmtTime(meta.appliedAt)}
        {/* 构建时间（2026-11-17）：分辨「浏览器拿到的是不是同一份构建」——
            内置数据打在构建产物里，构建时间 = 数据版本；浏览器缓存旧版本页面时
            此值会明显偏旧（强刷后即对齐） */}
        {'　'}构建时间：{fmtTime(__BUILD_TIME__)}
      </div>
      <div style={infoLine} className="tnum">
        事实周行 {meta.counts.factWeekly.toLocaleString()} · 月度行 {meta.counts.factMonthly.toLocaleString()} · 销量行{' '}
        {meta.counts.factSales.toLocaleString()} · SKU {meta.counts.products.toLocaleString()} · 渠道{' '}
        {meta.counts.channels.toLocaleString()} · 国家 {meta.counts.regions.toLocaleString()} · 时间桶{' '}
        {meta.counts.timeBuckets.toLocaleString()}
      </div>
      {rebuildError && (
        <Alert
          type="error"
          showIcon
          message="服务器最近一次数据重建失败"
          description={`服务器仍在提供上一次成功派生的数据${rebuildError.at ? `（失败时间 ${fmtTime(rebuildError.at)}）` : ''}：${rebuildError.message}。请检查服务器 data/ 下的源文件，修正并保存后会自动重新派生。`}
        />
      )}
      {meta.offersDiag && (Object.keys(meta.offersDiag.droppedBy).length > 0 || Object.keys(meta.offersDiag.fixed).length > 0) && (
        <div style={{ ...infoLine, color: '#ad6800' }}>
          原表归一（{meta.offersRows.toLocaleString()} 行 → {meta.offersDiag.rowsOut.toLocaleString()} 事实行）：
          {Object.entries(meta.offersDiag.droppedBy).map(([k, v]) => `剔除 ${k} ×${v.toLocaleString()}`).join('、') || '无剔除'}
          {Object.keys(meta.offersDiag.fixed).length > 0
            ? `；自动修复 ${Object.entries(meta.offersDiag.fixed).map(([k, v]) => `${k} ×${v.toLocaleString()}`).join('、')}`
            : ''}
          。
        </div>
      )}
      {meta.source === 'imported' && meta.salesUnmatched > 0 && (
        <div style={{ ...infoLine, color: '#ad6800' }}>
          销量归一提示：{meta.salesUnmatched.toLocaleString()} 行因国家/型号名未匹配被丢弃（可修
          salesProductAliases 别名后重新导入）{meta.salesSkipped > 0 ? `；另有 ${meta.salesSkipped.toLocaleString()} 行周期间/QTY 非法跳过` : ''}。
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Tooltip title={canEdit ? '选择 buildDataPack 产出的 .json 数据包' : readOnlyHint}>
          <Button
            type="primary"
            icon={<UploadOutlined />}
            disabled={!canEdit || busy}
            aria-label="导入数据包"
            onClick={() => fileRef.current?.click()}
          >
            导入数据包
          </Button>
        </Tooltip>
        <Button icon={<DownloadOutlined />} aria-label="导出当前数据包" onClick={onExport} disabled={busy}>
          导出当前数据包
        </Button>
        {(meta.packVersion === 3 || serviceMode) && (
          <Tooltip title={canEdit ? (serviceMode ? '配置表导入后，服务器用已存原包重跑 Python 引擎派生' : '配置表（系列规则/型号别名/对标矩阵/分档阶梯/大促档期）更新后，用持久化数据包重跑归一派生') : readOnlyHint}>
            <Button icon={<ReloadOutlined />} disabled={!canEdit || busy} aria-label="用当前配置表重新派生" onClick={onRederive}>
              用当前配置表重新派生
            </Button>
          </Tooltip>
        )}
        <Tooltip title={canEdit ? (serviceMode ? '把服务器 data/ 下的源数据与配置表移入备份目录，回落内置数据（可从备份找回）' : '清除持久化数据包并回落内置数据') : readOnlyHint}>
          <Popconfirm
            title="还原内置数据？"
            // 2026-11-29 审计修复 P1-10：服务模式下这个按钮动的是服务器上的文件，确认框如实
            // 列出将移走的文件与备份目录；浏览器本机模式的文案不变
            description={serviceMode ? (
              <>
                <div>将把服务器 data/ 目录下现存的下列文件移入备份目录（不删除，可找回）：</div>
                <ul style={{ margin: '4px 0', paddingInlineStart: 18 }}>
                  {SERVER_RESET_FILES.map(([file, what]) => (
                    <li key={file}>
                      <span style={codeStyle}>{file}</span>
                      {`（${what}）`}
                    </li>
                  ))}
                </ul>
                <div>
                  备份目录：<span style={codeStyle}>data/backup-reset-&lt;时间戳&gt;/</span>。服务器的派生库会清空，
                  可由备份里的源文件重建；<span style={codeStyle}>config.json</span> 不受影响。刷新后回到出厂内置数据。
                </div>
              </>
            ) : '将清除本机持久化的导入数据包，刷新后回到出厂内置数据。'}
            okText="还原"
            cancelText="取消"
            disabled={!canEdit || busy}
            onConfirm={onReset}
          >
            <Button icon={<RollbackOutlined />} disabled={!canEdit || busy} aria-label="还原内置数据">
              还原内置数据
            </Button>
          </Popconfirm>
        </Tooltip>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          aria-label="数据包文件"
          style={{ display: 'none' }}
          onChange={onImportFile}
        />
      </div>
      <div style={{ ...infoLine, color: 'rgba(0,0,0,0.45)' }}>
        {serviceMode
          ? '服务器模式：数据承载在本机 PriceAgent 服务器（SQLite + data/ 目录），导入不再受浏览器内存限制（117MB 级全量包可直导）；'
            + '未探测到服务器时回落浏览器本机数据（内置数据，或此前导入并持久化的数据包）。'
          : '导入的数据包保存在本机浏览器 IndexedDB，不影响其他人；「还原内置数据」随时可回出厂口径。'
            + '导入只替换价格/维表数据，不改动个人配置（选品、模板、阈值用'
            + '「配置导入导出」另行搬运）。'}
      </div>
    </div>
  );
}
