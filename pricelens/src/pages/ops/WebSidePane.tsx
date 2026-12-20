// ============================================================
// 右侧统一滑出网页与快速确认栏（采前与采后共用）：
// - 上：目标型号 / 规格 / 平台 / 状态徽标 + 视图切换（网页预览 / 采集详情）+ 地址栏（联动右窗 / 站内搜同款）；
// - 中：三层渐进预览方案——
//   1) 已安装「页内预览助手」扩展：自动跳过阻断占位、直接内嵌 live 电商页（sandbox 拦截 top 跳转防 frame-busting），
//      并实时接收内嵌页或联动右窗跳转的新商品链接，提供「一键填入」；
//   2) 未安装扩展且遇反内嵌站点：默认推荐固定命名「联动右窗 ↗」（支持持久化切行自动联动），并提供离线扩展一键下载引导；
//   3) 采集详情：展示问题原因 + 采集截图（支持点击放大查看）；
// - 下：快速确认与链接回填操作区（共享编辑守卫与 ExtLink，保存失败保留草稿，不做价格回填）。
// ============================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { App, Image, Select } from 'antd';
import ExtLink from '../../components/ExtLink';
import { useInlineEditGuard } from '../../components/editGuard';
import { color, radius } from '../../theme/tokens';
import EmbedHelperModal from './EmbedHelperModal';
import { useOpsDraftGuard, type PostDrafts } from './usePostDrafts';
import type { OpsPostReviewItem, OpsPreLinkRow, PostResolveAction } from './opsApi';
import { opsScreenshotUrl } from './opsApi';
import {
  buildPlatformSearchUrl,
  formatOpsSpec,
  isKnownFrameBlockedHost,
  isSameOriginUrl,
  isValidHttpUrl,
  preLinkBlockReason,
  safeExternalUrl,
} from './opsConfig';

export type SidePaneTarget =
  | { source: 'pre'; row: OpsPreLinkRow }
  | { source: 'post'; item: OpsPostReviewItem };

export interface WebSidePaneProps {
  target: SidePaneTarget | null;
  postDrafts?: PostDrafts;
  platforms: readonly string[];
  busy: boolean;
  readOnly?: boolean;
  width?: number | null;
  onClose: () => void;
  onSavePre: (
    row: OpsPreLinkRow,
    patch: { url: string; shop: string; platform: string; salesStatus: string; note: string },
  ) => Promise<boolean>;
  onResolvePost: (
    item: OpsPostReviewItem,
    action: PostResolveAction,
    extra?: { newUrl?: string; shop?: string; note?: string },
  ) => Promise<boolean>;
  onJumpToPostFromPre?: (postId: string, week: string) => void;
}

function OtherReviewLinks({ item }: { item: OpsPostReviewItem }) {
  const seen = new Set([safeExternalUrl(item.url)]);
  const other = (item.sourceEvidence?.sources ?? []).flatMap((source) => {
    const url = safeExternalUrl(source.url ?? '');
    if (!url || seen.has(url)) return [];
    seen.add(url);
    return [{ url, summary: source.summary }];
  });
  if (!other.length) return null;
  return (
    <details key={item.rowId} className="lpl-web-other-links">
      <summary>其他采集链接（{other.length}）</summary>
      {other.map(({ url, summary }) => (
        <div key={url}>
          <ExtLink href={url}>{url}</ExtLink>
          {summary && <div>{summary}</div>}
        </div>
      ))}
    </details>
  );
}

interface CapturedNav {
  url: string;
  title: string;
  source: 'iframe' | 'companion';
}

const SYNC_COMPANION_KEY = 'pricelens.ops.syncCompanion';

function readInitialSyncCompanion(): boolean {
  try {
    return window.localStorage.getItem(SYNC_COMPANION_KEY) === '1';
  } catch {
    return false;
  }
}

function readInstalledHelperVersion(): string {
  try {
    return (document.documentElement.dataset.pricelensEmbedHelper || '').trim();
  } catch {
    return '';
  }
}

export default function WebSidePane({
  target,
  platforms,
  busy,
  readOnly = false,
  width = null,
  onClose,
  onSavePre,
  postDrafts,
  onResolvePost,
  onJumpToPostFromPre,
}: WebSidePaneProps) {
  const { message } = App.useApp();
  const [viewTab, setViewTab] = useState<'web' | 'detail'>('web');
  const userPickedTabRef = useRef(false);
  const [initialUrl, setUrlInput] = useState('');
  const [shopInput, setShopInput] = useState('');
  const [platInput, setPlatInput] = useState('');
  const [initialNote, setNoteInput] = useState('');
  const postItem = target?.source === 'post' ? target.item : null;
  const draft = postItem ? postDrafts?.get(postItem) : undefined;
  const urlInput = draft?.url ?? initialUrl;
  const noteInput = draft?.note ?? initialNote;
  const pre = target?.source === 'pre' ? target.row : null;
  useOpsDraftGuard(!!pre && !readOnly && (
    urlInput !== (pre.salesStatus === '该渠道不售' ? '' : safeExternalUrl(pre.url))
    || shopInput !== (pre.shop || '') || platInput !== (pre.platform || '') || noteInput !== (pre.note || '')
  ));
  const editUrl = (value: string) => {
    if (postItem && postDrafts) postDrafts.edit(postItem, 'url', value, initialUrl);
    else setUrlInput(value);
  };
  const editNote = (value: string) => {
    if (postItem && postDrafts) postDrafts.edit(postItem, 'note', value);
    else setNoteInput(value);
  };
  const [frameUrl, setFrameUrl] = useState('');
  const [forceEmbed, setForceEmbed] = useState(false);
  const [syncCompanion, setSyncCompanion] = useState<boolean>(readInitialSyncCompanion);
  const [helperVersion, setHelperVersion] = useState<string>(readInstalledHelperVersion);
  const [helperGuideOpen, setHelperGuideOpen] = useState(false);
  const [capturedNav, setCapturedNav] = useState<CapturedNav | null>(null);
  const [urlInvalid, setUrlInvalid] = useState(false);
  const [shotBroken, setShotBroken] = useState(false);
  const companionWinRef = useRef<Window | null>(null);
  const preSavingRef = useRef(false);
  const postSavingRef = useRef(false);
  const urlEditGuard = useInlineEditGuard();

  const persistSyncCompanion = (next: boolean): void => {
    setSyncCompanion(next);
    try {
      window.localStorage.setItem(SYNC_COMPANION_KEY, next ? '1' : '0');
    } catch {
      // ignore storage quota / private mode
    }
  };

  const probeEmbedHelper = useCallback((): boolean => {
    const existing = readInstalledHelperVersion();
    if (existing) {
      setHelperVersion(existing);
      return true;
    }
    try {
      window.dispatchEvent(new CustomEvent('pricelens-embed-ping'));
    } catch {
      // ignore
    }
    return false;
  }, []);

  // 自动感知「页内预览助手」扩展就绪，以及内嵌页/联动右窗导航 URL 上报
  useEffect(() => {
    probeEmbedHelper();

    const onReady = (ev: Event): void => {
      const detail = (ev as CustomEvent<{ version?: string }>).detail;
      const ver = (detail?.version || readInstalledHelperVersion() || '').trim();
      if (ver) setHelperVersion(ver);
    };

    const onNav = (ev: Event): void => {
      const detail = (ev as CustomEvent<{ url?: string; title?: string; source?: string }>).detail;
      const safe = safeExternalUrl(detail?.url || '');
      if (!safe || isSameOriginUrl(safe)) return;
      setCapturedNav({
        url: safe,
        title: String(detail?.title || '').trim(),
        source: detail?.source === 'companion' ? 'companion' : 'iframe',
      });
    };

    window.addEventListener('pricelens-embed-helper-ready', onReady);
    window.addEventListener('pricelens-embed-nav', onNav);
    return () => {
      window.removeEventListener('pricelens-embed-helper-ready', onReady);
      window.removeEventListener('pricelens-embed-nav', onNav);
    };
  }, [probeEmbedHelper]);

  const openCompanionWindow = (rawUrl: string): void => {
    const safe = safeExternalUrl(rawUrl);
    if (!safe) return;
    try {
      const availW = window.screen?.availWidth || 1440;
      const availH = window.screen?.availHeight || 900;
      const w = Math.max(520, Math.round(availW * 0.46));
      const h = Math.max(640, availH - 60);
      const left = Math.max(0, availW - w);
      const features = `width=${w},height=${h},left=${left},top=30,resizable=yes,scrollbars=yes`;
      const win = window.open(safe, 'pricelens_companion_preview', features);
      if (win) {
        companionWinRef.current = win;
        win.focus();
      } else {
        message.info('浏览器拦截了弹出窗口，请允许本站点弹出窗口或点击右上「联动右窗 ↗」');
      }
    } catch {
      window.open(safe, '_blank', 'noopener,noreferrer');
    }
  };

  const syncSig = target
    ? target.source === 'pre'
      ? `pre:${target.row.rowId}|${target.row.url}|${target.row.shop}|${target.row.platform}|${target.row.salesStatus}|${target.row.note}`
      : `post:${target.item.rowId}|${target.item.url}|${target.item.newUrl}|${target.item.preLinkShop}|${target.item.status}|${target.item.note}`
    : '';

  useEffect(() => {
    if (!target) return;
    setUrlInvalid(false);
    setShotBroken(false);
    setForceEmbed(false);
    setCapturedNav(null);
    if (target.source === 'pre') {
      const r = target.row;
      const spec = formatOpsSpec(r.industry, r);
      const safeRowUrl = r.salesStatus === '该渠道不售' ? '' : safeExternalUrl(r.url);
      const searchFallback = buildPlatformSearchUrl(
        r.platform,
        r.cc,
        `${r.brand} ${r.model} ${spec === '默认规格' ? '' : spec}`,
      );
      setUrlInput(safeRowUrl);
      setShopInput(r.shop || '');
      setPlatInput(r.platform || '');
      setNoteInput(r.note || '');
      setFrameUrl(safeRowUrl || searchFallback);
      // 侧边栏为辅助详情栏：默认先看「行详情」（全量属性与备注），避免一打开先撞反内嵌占位
      if (!userPickedTabRef.current) setViewTab('detail');
    } else {
      const it = target.item;
      const safeCrawlUrl = safeExternalUrl(it.url);
      const safeNewUrl = safeExternalUrl(it.newUrl);
      const searchFallback = buildPlatformSearchUrl(
        it.platform,
        it.cc,
        `${it.brand} ${it.model} ${it.specText === '默认规格' ? '' : it.specText}`,
      );
      // 采集时的网址可能正是问题来源，留给预览，不能默认填作替换值。
      setUrlInput(safeNewUrl);
      setShopInput(it.preLinkShop || '');
      setPlatInput(it.platform || '');
      setNoteInput(it.note || '');
      setFrameUrl(safeNewUrl || safeCrawlUrl || searchFallback);
      // 采后确认默认先呈现「采集详情」（问题原因 + 截图 + 可点链接），避免一打开先撞外站 X-Frame-Options
      if (!userPickedTabRef.current) setViewTab('detail');
    }
  }, [syncSig]);

  // 开启「切行联动右窗」且右窗已存在时，切换条目自动刷新同一命名窗口（零标签页爆炸、免疫 X-Frame-Options）
  useEffect(() => {
    if (!syncCompanion || !frameUrl) return;
    const win = companionWinRef.current;
    if (win && !win.closed) {
      const safe = safeExternalUrl(frameUrl);
      if (safe) {
        try {
          win.location.href = safe;
        } catch {
          openCompanionWindow(safe);
        }
      }
    }
  }, [syncCompanion, frameUrl]);

  if (!target) return null;

  const isPre = target.source === 'pre';
  const brand = isPre ? target.row.brand : target.item.brand;
  const rawModel = isPre ? target.row.model : target.item.model;
  const model = isPre ? target.row.displayName || target.row.model : target.item.displayName || target.item.model;
  const spec = isPre ? formatOpsSpec(target.row.industry, target.row) : target.item.specText;
  const platform = isPre ? platInput || target.row.platform : target.item.platform;
  const cc = isPre ? target.row.cc : target.item.cc;
  const isNaPre = isPre && target.row.salesStatus === '该渠道不售';
  const searchUrl = buildPlatformSearchUrl(platform, cc, `${brand} ${rawModel} ${spec === '默认规格' ? '' : spec}`);
  const safeFrameUrl = safeExternalUrl(frameUrl);
  const displayAddrUrl =
    capturedNav && capturedNav.source === 'iframe' ? capturedNav.url : safeFrameUrl;
  const safeOpenUrl = displayAddrUrl || searchUrl;
  const safeDetailUrl = isNaPre ? '' : safeExternalUrl(isPre ? target.row.url : target.item.url);
  const currentPreUrl = isPre ? '' : safeExternalUrl(target.item.preLinkUrl);
  const canEmbedFrame = Boolean(safeFrameUrl) && !isSameOriginUrl(safeFrameUrl);
  const helperActive = Boolean(helperVersion);
  const hostBlocksEmbed =
    canEmbedFrame && isKnownFrameBlockedHost(safeFrameUrl) && !forceEmbed && !helperActive;
  const isDonePost = !isPre && target.item.status === '已处理';
  const blocked = isPre ? '' : preLinkBlockReason(target.item);
  const canEditLink = !readOnly && !isDonePost && !blocked;
  const showCaptureBar = canEditLink && capturedNav?.url && capturedNav.url !== urlInput.trim()
    && (isPre || capturedNav.url !== safeDetailUrl);

  const handlePreviewUrl = (candidate?: string): void => {
    const raw = (candidate ?? urlInput).trim();
    if (!raw) {
      setFrameUrl(searchUrl);
      return;
    }
    if (!isValidHttpUrl(raw)) {
      setUrlInvalid(true);
      message.error('链接格式须以 http:// 或 https:// 开头');
      return;
    }
    setUrlInvalid(false);
    setFrameUrl(raw);
    setViewTab('web');
  };

  const handlePasteClipboard = async (): Promise<void> => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        message.info('剪贴板为空');
        return;
      }
      editUrl(text);
      setUrlInvalid(false);
      if (isValidHttpUrl(text)) {
        setFrameUrl(text);
        setViewTab('web');
      }
    } catch {
      message.info('请直接在输入框中粘贴（⌘V / Ctrl+V）');
    }
  };

  const handleApplyCapturedUrl = (): void => {
    if (!capturedNav?.url) return;
    editUrl(capturedNav.url);
    setUrlInvalid(false);
    setCapturedNav(null);
    message.success('已填入捕获的商品链接，核对后点保存即可');
  };

  const handlePreSave = async (): Promise<void> => {
    if (!isPre || preSavingRef.current) return;
    const trimmed = urlInput.trim();
    if (trimmed && !isValidHttpUrl(trimmed)) {
      setUrlInvalid(true);
      message.error('链接格式须以 http:// 或 https:// 开头');
      return;
    }
    preSavingRef.current = true;
    try {
      await onSavePre(target.row, {
        url: trimmed,
        shop: shopInput,
        platform: platInput || target.row.platform,
        salesStatus: target.row.salesStatus,
        note: noteInput.trim(),
      });
    } finally {
      preSavingRef.current = false;
    }
  };

  const handlePostBackfill = async (): Promise<void> => {
    if (isPre || !canEditLink || postSavingRef.current) return;
    const trimmed = urlInput.trim();
    if (!trimmed || !isValidHttpUrl(trimmed)) {
      setUrlInvalid(true);
      message.error('请先填写以 http:// 或 https:// 开头的新链接');
      return;
    }
    postSavingRef.current = true;
    try {
      await onResolvePost(target.item, 'backfill_url', { newUrl: trimmed, shop: shopInput, note: noteInput.trim() });
    } finally {
      postSavingRef.current = false;
    }
  };

  const currentIssueType = isPre ? target.row.postHint?.issueType : target.item.issueType;
  const platOptions = platInput && !platforms.includes(platInput) ? [platInput, ...platforms] : platforms;

  return (
    <aside
      className="lpl-ops-right"
      data-testid="ops-web-side-pane"
      aria-label="侧边网页与快速确认栏"
      style={width ? { width } : undefined}
    >
      {/* 头部：目标信息 + 模式切换 + 地址栏 */}
      <div className="lpl-web-head">
        <div className="lpl-web-head-top">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <span className="lpl-web-title" title={`${brand} ${model} · ${spec} · ${platform}`}>
              {brand} {model} · {spec} · {platform}
            </span>
            {isNaPre && <span className="lpl-ops-pill lpl-ops-pill-muted">该渠道不售</span>}
            {currentIssueType && (
              <span
                className={`lpl-ops-pill ${currentIssueType === '缺货' ? 'lpl-ops-pill-oos' : 'lpl-ops-pill-err'}`}
                style={currentIssueType === '缺货' ? { background: color.warningSoft, color: color.warningInk } : undefined}
              >
                {currentIssueType}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <div className="lpl-ops-seg">
              <button
                type="button"
                className={`lpl-ops-seg-btn ${viewTab === 'web' ? 'active' : ''}`}
                aria-pressed={viewTab === 'web'}
                onClick={() => {
                  userPickedTabRef.current = true;
                  setViewTab('web');
                }}
              >
                网页预览
              </button>
              <button
                type="button"
                className={`lpl-ops-seg-btn ${viewTab === 'detail' ? 'active' : ''}`}
                aria-pressed={viewTab === 'detail'}
                onClick={() => {
                  userPickedTabRef.current = true;
                  setViewTab('detail');
                }}
              >
                {isPre ? '行详情' : '采集详情'}
              </button>
            </div>
            <button
              type="button"
              className="lpl-ops-btn lpl-ops-btn-xs"
              data-testid="ops-sidepane-close"
              onClick={onClose}
              aria-label="关闭右侧栏"
            >
              ×
            </button>
          </div>
        </div>

        <div className="lpl-web-addr">
          <span className="lpl-web-addr-text" title={displayAddrUrl || '暂无链接'}>
            {displayAddrUrl || '暂无链接'}
          </span>
          <a
            href={safeOpenUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="ops-open-new-tab-btn"
            className="lpl-ops-btn lpl-ops-btn-xs"
            style={{ textDecoration: 'none' }}
          >
            新窗口 ↗
          </a>
          <a
            href={searchUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="lpl-ops-btn lpl-ops-btn-xs"
            style={{ textDecoration: 'none' }}
          >
            站内搜同款
          </a>
        </div>
      </div>

      {/* 中部：网页预览 iframe 或 采集详情 */}
      <div className="lpl-web-viewport">
        {viewTab === 'web' ? (
          <div className="lpl-web-iframe-wrap">
            <div className="lpl-web-frame-strip">
              {helperActive ? (
                <span className="lpl-web-helper-status" data-testid="ops-embed-helper-active">
                  <span className="lpl-web-helper-dot" aria-hidden="true" />
                  <span>页内预览助手 v{helperVersion} 已就绪</span>
                </span>
              ) : (
                <span>大多数电商站点不支持内嵌，建议直接点右上「新窗口 ↗」核对</span>
              )}
              {!isPre && target.item.summary && (
                <button
                  type="button"
                  className="lpl-ops-btn-link"
                  onClick={() => {
                    userPickedTabRef.current = true;
                    setViewTab('detail');
                  }}
                >
                  看采集原因
                </button>
              )}
            </div>
            {canEmbedFrame && !hostBlocksEmbed ? (
              <iframe
                key={safeFrameUrl}
                src={safeFrameUrl}
                title={`${brand} ${model} ${platform}`}
                className="lpl-web-iframe"
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
                referrerPolicy="no-referrer"
              />
            ) : hostBlocksEmbed ? (
              <div className="lpl-web-detail" style={{ justifyContent: 'center' }}>
                <div className="lpl-web-detail-card" style={{ gap: 10 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: color.ink }}>
                    {platform} 页面不支持内嵌显示
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--pl-body)', lineHeight: '19px' }}>
                    建议直接在新标签页查看商品页，复制链接后回到主表单元格或下方输入框粘贴保存即可。
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
                    <a
                      href={safeOpenUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="lpl-ops-btn lpl-ops-btn-primary"
                      style={{ textDecoration: 'none' }}
                    >
                      新窗口打开 ↗
                    </a>
                    <button
                      type="button"
                      data-testid="ops-companion-win-btn"
                      className="lpl-ops-btn"
                      onClick={() => {
                        persistSyncCompanion(true);
                        openCompanionWindow(safeOpenUrl);
                      }}
                    >
                      联动右窗
                    </button>
                    <button
                      type="button"
                      className="lpl-ops-btn-link"
                      onClick={() => setForceEmbed(true)}
                    >
                      仍尝试内嵌
                    </button>
                    <button
                      type="button"
                      data-testid="ops-embed-helper-open-btn"
                      className="lpl-ops-btn-link"
                      style={{ color: color.mute }}
                      onClick={() => setHelperGuideOpen(true)}
                    >
                      可选：页内扩展
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div style={{ flex: 1, display: 'grid', placeItems: 'center', color: color.mute, padding: 24, textAlign: 'center' }}>
                {safeFrameUrl
                  ? '该地址为本系统同源链接，不支持内嵌预览；请填写外部电商商品链接'
                  : '当前尚无商品链接，点击右上「站内搜同款」查找后粘贴到下方保存'}
              </div>
            )}
          </div>
        ) : (
          <div className="lpl-web-detail">
            <div className="lpl-web-detail-card">
              <div className="lpl-web-kv">
                <span className="lpl-web-kv-k">目标商品</span>
                <span className="lpl-web-kv-v">
                  {brand} {model}（{spec}）
                </span>
              </div>
              <div className="lpl-web-kv">
                <span className="lpl-web-kv-k">平台 / 国家</span>
                <span className="lpl-web-kv-v">
                  {platform} · {cc}
                </span>
              </div>
              {isPre && (
                <div className="lpl-web-kv">
                  <span className="lpl-web-kv-k">销售状态</span>
                  <span className="lpl-web-kv-v">{isNaPre ? '该渠道不售' : '在售'}</span>
                </div>
              )}
              {!isPre && (
                <>
                  <div className="lpl-web-kv">
                    <span className="lpl-web-kv-k">采集周期</span>
                    <span className="lpl-web-kv-v">{target.item.week}</span>
                  </div>
                  <div className="lpl-web-kv">
                    <span className="lpl-web-kv-k">问题类型</span>
                    <span className="lpl-web-kv-v">{target.item.issueType}</span>
                  </div>
                  <div className="lpl-web-kv">
                    <span className="lpl-web-kv-k">采集情况</span>
                    <span className="lpl-web-kv-v">{target.item.summary || '—'}</span>
                  </div>
                  {target.item.note && (
                    <div className="lpl-web-kv">
                      <span className="lpl-web-kv-k">来源备注</span>
                      <span className="lpl-web-kv-v">{target.item.note}</span>
                    </div>
                  )}
                  {target.item.status === '已处理' && (
                    <div className="lpl-web-kv">
                      <span className="lpl-web-kv-k">处理记录</span>
                      <span className="lpl-web-kv-v">
                        {target.item.resolution} · {target.item.resolvedBy} · {target.item.resolvedAt}
                      </span>
                    </div>
                  )}
                </>
              )}
              {isPre && target.row.postHint && (
                <div className="lpl-web-kv">
                  <span className="lpl-web-kv-k">采后待确认</span>
                  <span className="lpl-web-kv-v">
                    {target.row.postHint.week} · {target.row.postHint.issueType}：{target.row.postHint.summary}{' '}
                    {onJumpToPostFromPre && (
                      <button
                        type="button"
                        className="lpl-ops-btn-link"
                        onClick={() => onJumpToPostFromPre(target.row.postHint!.postId, target.row.postHint!.week)}
                      >
                        去采后确认处理 →
                      </button>
                    )}
                  </span>
                </div>
              )}
              <div className="lpl-web-kv">
                <span className="lpl-web-kv-k">{isPre ? '当前链接' : '采集时链接'}</span>
                <span className="lpl-web-kv-v">
                  {safeDetailUrl ? (
                    <ExtLink href={safeDetailUrl}>{safeDetailUrl}</ExtLink>
                  ) : (
                    '—'
                  )}
                </span>
              </div>
              {currentPreUrl && currentPreUrl !== safeDetailUrl && (
                <div className="lpl-web-kv">
                  <span className="lpl-web-kv-k">当前链接</span>
                  <span className="lpl-web-kv-v"><ExtLink href={currentPreUrl}>{currentPreUrl}</ExtLink></span>
                </div>
              )}
              {!isDonePost && blocked && (
                <div className="lpl-web-kv">
                  <span className="lpl-web-kv-k">当前链接</span>
                  <span className="lpl-web-kv-v">{blocked}</span>
                </div>
              )}
              {!isPre && <OtherReviewLinks item={target.item} />}
            </div>

            {!isPre && target.item.screenshot && (
              <div className="lpl-web-detail-card">
                <div style={{ fontSize: 12, fontWeight: 600, color: color.body }}>
                  采集截图：{target.item.screenshot}
                </div>
                {!shotBroken ? (
                  <Image
                    src={opsScreenshotUrl(target.item.screenshot)}
                    alt={target.item.screenshot}
                    onError={() => setShotBroken(true)}
                    preview={{ mask: '点击放大查看' }}
                    style={{ maxWidth: '100%', borderRadius: radius.control, border: `1px solid ${color.hairline}` }}
                  />
                ) : (
                  <div style={{ fontSize: 12, color: color.mute }}>
                    本机目录未存放该截图文件（可点右上「联动右窗 ↗」直查商品现页）
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 扩展捕获到的新跳转链接一键填入条 */}
      {showCaptureBar && capturedNav && (
        <div className="lpl-web-capture-bar" data-testid="ops-captured-url-bar">
          <div className="lpl-web-capture-text" title={capturedNav.url}>
            <span className="lpl-ops-pill lpl-ops-pill-ok">
              {capturedNav.source === 'companion' ? '右窗新链接' : '预览新链接'}
            </span>
            <span className="lpl-web-capture-url">{capturedNav.title || capturedNav.url}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              data-testid="ops-captured-url-apply"
              className="lpl-ops-btn lpl-ops-btn-xs lpl-ops-btn-primary"
              onClick={handleApplyCapturedUrl}
            >
              一键填入
            </button>
            <button
              type="button"
              className="lpl-ops-btn lpl-ops-btn-xs"
              aria-label="忽略捕获链接"
              onClick={() => setCapturedNav(null)}
            >
              ×
            </button>
          </div>
        </div>
      )}

      {/* 底部：快速确认与链接回填（仅链接、店铺/备注与状态，不做价格回填） */}
      {!readOnly && (
        <div className="lpl-web-dock" data-testid="ops-sidepane-dock">
          {(canEditLink || (!isDonePost && draft?.url != null)) && (
            <div className="lpl-web-backfill-row">
              <input
                data-testid="ops-backfill-url-input"
                aria-label={isPre ? '当前链接' : '新链接'}
                readOnly={!canEditLink}
                className={`lpl-web-backfill-input ${urlInvalid ? 'invalid' : ''}`}
                value={urlInput}
                placeholder="粘贴确认后的商品链接（https://...）"
                onFocus={() => urlEditGuard.start()}
                onChange={(e) => {
                  urlEditGuard.start();
                  editUrl(e.target.value);
                  setUrlInvalid(false);
                }}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData('text').trim();
                  if (isValidHttpUrl(pasted)) {
                    setFrameUrl(pasted);
                    setViewTab('web');
                  }
                }}
                onKeyDown={(e) => urlEditGuard.handleKeyDown(e, {
                  submit: () => isPre ? handlePreSave() : isDonePost ? undefined : handlePostBackfill(),
                  busy,
                  cancel: () => {
                    setUrlInvalid(false);
                    urlEditGuard.start();
                  },
                })}
              />
              <button
                type="button"
                className="lpl-ops-btn"
                disabled={busy || !urlInput.trim()}
                onClick={() => handlePreviewUrl()}
              >
                预览
              </button>
              <button
                type="button"
                className="lpl-ops-btn"
                disabled={busy || !canEditLink}
                onClick={() => void handlePasteClipboard()}
              >
                粘贴
              </button>
            </div>
          )}

          {!isDonePost && (
            <div className="lpl-web-backfill-row">
              {isPre && (
                <Select
                  aria-label="平台"
                  className="lpl-ops-filter"
                  value={platInput}
                  onChange={setPlatInput}
                  popupMatchSelectWidth={false}
                  options={platOptions.map((p) => ({ label: p, value: p }))}
                />
              )}
              <input
                aria-label="备注"
                data-testid="ops-sidepane-note-input"
                className="lpl-ops-input"
                style={{ flex: 1, minWidth: 100 }}
                value={noteInput}
                placeholder="备注（选填）"
                onChange={(e) => editNote(e.target.value)}
              />
            </div>
          )}

          <div className="lpl-web-dock-btns">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {isPre ? (
                <button
                  type="button"
                  className="lpl-ops-btn"
                  data-testid="ops-pre-mark-na"
                  disabled={busy || isNaPre}
                  onClick={() =>
                    onSavePre(target.row, {
                      url: target.row.url,
                      shop: target.row.shop,
                      platform: platInput || target.row.platform,
                      salesStatus: '该渠道不售',
                      note: noteInput.trim(),
                    })
                  }
                >
                  {isNaPre ? '已标为无售' : '标记无售'}
                </button>
              ) : isDonePost ? (
                <button
                  type="button"
                  className="lpl-ops-btn"
                  data-testid="ops-post-reopen"
                  disabled={busy}
                  onClick={() => onResolvePost(target.item, 'reopen')}
                >
                  重新打开
                </button>
              ) : target.item.issueType === '缺货' ? (
                <>
                  <button
                    type="button"
                    className="lpl-ops-btn"
                    data-testid="ops-post-confirm-oos"
                    disabled={busy}
                    onClick={() => onResolvePost(target.item, 'confirm_oos', { note: noteInput.trim() })}
                  >
                    确认缺货
                  </button>
                  <button
                    type="button"
                    className="lpl-ops-btn"
                    data-testid="ops-post-mark-na"
                    title={blocked || undefined}
                    disabled={busy || !!blocked}
                    onClick={() => onResolvePost(target.item, 'mark_na', { note: noteInput.trim() })}
                  >
                    标记无售
                  </button>
                </>
              ) : target.item.issueType === '异常价' ? (
                <>
                  <button
                    type="button"
                    className="lpl-ops-btn"
                    data-testid="ops-post-confirm-price"
                    disabled={busy}
                    onClick={() => onResolvePost(target.item, 'confirm_price_ok', { note: noteInput.trim() })}
                  >
                    价格正常
                  </button>
                  <button
                    type="button"
                    className="lpl-ops-btn"
                    data-testid="ops-post-recrawl"
                    disabled={busy}
                    onClick={() => onResolvePost(target.item, 'create_recrawl', { note: noteInput.trim() })}
                  >
                    申请补采
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="lpl-ops-btn"
                    data-testid="ops-post-mark-na"
                    title={blocked || undefined}
                    disabled={busy || !!blocked}
                    onClick={() => onResolvePost(target.item, 'mark_na', { note: noteInput.trim() })}
                  >
                    标记无售
                  </button>
                  <button
                    type="button"
                    className="lpl-ops-btn"
                    data-testid="ops-post-keep-url"
                    disabled={busy}
                    onClick={() => onResolvePost(target.item, 'keep_url', { note: noteInput.trim() })}
                  >
                    维持原链
                  </button>
                </>
              )}
            </div>

            {isPre ? (
              <button
                type="button"
                className="lpl-ops-btn lpl-ops-btn-primary"
                data-testid="ops-pre-save-link"
                disabled={busy}
                onClick={() => void handlePreSave()}
              >
                保存链接
              </button>
            ) : (
              canEditLink && (
                <button
                  type="button"
                  className="lpl-ops-btn lpl-ops-btn-primary"
                  data-testid="ops-post-backfill"
                  disabled={busy || !urlInput.trim()}
                  onClick={handlePostBackfill}
                >
                  回填新链并下一条
                </button>
              )
            )}
          </div>
        </div>
      )}

      <EmbedHelperModal
        open={helperGuideOpen}
        helperVersion={helperVersion}
        onRecheck={probeEmbedHelper}
        onClose={() => setHelperGuideOpen(false)}
      />
    </aside>
  );
}
