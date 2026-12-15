// ============================================================
// F2 报告编排悬浮面板（0px 挤压主图，由右侧 F2 水银柱中舱「📄 N」唤出）：
// · 支持两种无挤压展开形态，一键切换：
//   1. 右下紧凑浮卡（popover，默认）：356px 贴靠水银柱左侧，不挤图表；
//   2. 底部横向胶片轨（filmstrip）：16:9 Keynote 风格横排，一眼横看国家封面与缩略图；
// · 支持按国自动插 W49 封面页、原地改 PPT 页顶标题、调出修改（自动收起归还满宽画布）、
//   上下/左右换序、删除/清空、保存/载入套组（上限 10 套）、16:9 预览与零依赖导出 .pptx。
// ============================================================
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { App, Checkbox, Input, Popconfirm, Popover, Tooltip } from 'antd';
import {
  AppstoreOutlined,
  ArrowDownOutlined,
  ArrowLeftOutlined,
  ArrowRightOutlined,
  ArrowUpOutlined,
  CloseOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  EyeOutlined,
  FilePptOutlined,
  FolderOpenOutlined,
  ReloadOutlined,
  TableOutlined,
  UnorderedListOutlined,
} from '@ant-design/icons';
import {
  color,
  font,
  radius,
  selectAccent,
  selectAccentFaint,
  selectSoft,
  selectSoftFaint,
  selectSoftInk,
  shadow,
} from '../theme/tokens';
import {
  BRIEFING_DECK_CAP,
  buildDeckOutline,
  clearBriefingSlides,
  deleteBriefingDeck,
  ensureBriefingMediaHydrated,
  getBriefingSnapshot,
  hasUnsavedBriefingChanges,
  isBriefingDeckDirty,
  loadBriefingDeck,
  moveBriefingSlide,
  removeBriefingSlide,
  saveBriefingDeck,
  setAutoCountryCover,
  setBriefingOpen,
  setBriefingPanelLayout,
  stopEditingBriefingSlide,
  updateBriefingSlide,
  useBriefingStore,
} from './store';
import { downloadW49Pptx } from './pptxExport';
import BriefingPreviewModal from './BriefingPreviewModal';
import type { BriefingSlide, SavedBriefingDeck } from './types';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;

export default function BriefingSidebar({
  onReEditSlide,
  onCancelReEdit,
  onRefreshAllSlides,
  refreshBusy = false,
}: {
  onReEditSlide: (slide: BriefingSlide) => void;
  onCancelReEdit?: () => void;
  onRefreshAllSlides?: () => void;
  refreshBusy?: boolean;
}) {
  const store = useBriefingStore();
  const { message } = App.useApp();
  const panelRef = useRef<HTMLElement | null>(null);
  const exportingRef = useRef(false);
  const exportUnlockTimerRef = useRef<number | null>(null);
  const cancelTitleEditRef = useRef(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [decksOpen, setDecksOpen] = useState(false);
  const [deckName, setDeckName] = useState('');
  const [overwriteConfirmOpen, setOverwriteConfirmOpen] = useState(false);
  const [editingTitleId, setEditingTitleId] = useState<string | null>(null);
  const [editingTitleVal, setEditingTitleVal] = useState('');

  useEffect(() => () => {
    if (exportUnlockTimerRef.current != null) {
      window.clearTimeout(exportUnlockTimerRef.current);
    }
  }, []);

  useEffect(() => {
    if (!store.open) {
      setDecksOpen(false);
      setOverwriteConfirmOpen(false);
      setEditingTitleId(null);
    }
  }, [store.open]);

  // 横轨（filmstrip）展开时向 html/body 标记 data-briefing-filmstrip="open"，为底部 TrendTables 留足滚动避让间距
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const active = store.open && store.panelLayout === 'filmstrip';
    if (active) {
      document.documentElement.setAttribute('data-briefing-filmstrip', 'open');
      document.body.setAttribute('data-briefing-filmstrip', 'open');
    } else {
      document.documentElement.removeAttribute('data-briefing-filmstrip');
      document.body.removeAttribute('data-briefing-filmstrip');
    }
    return () => {
      document.documentElement.removeAttribute('data-briefing-filmstrip');
      document.body.removeAttribute('data-briefing-filmstrip');
    };
  }, [store.open, store.panelLayout]);

  const outline = useMemo(
    () => buildDeckOutline(store.slides, store.autoCountryCover),
    [store.slides, store.autoCountryCover],
  );
  const coverCount = useMemo(() => outline.filter((x) => x.kind === 'cover').length, [outline]);
  const canPreviewOrExport = store.slides.length > 0 && outline.length > 0;
  const activeDeck = useMemo(
    () => (store.activeDeckId ? store.decks.find((d) => d.id === store.activeDeckId) ?? null : null),
    [store.decks, store.activeDeckId],
  );
  const activeDeckDirty = useMemo(() => isBriefingDeckDirty(store), [store]);
  const hasUnsavedChanges = useMemo(() => hasUnsavedBriefingChanges(store), [store]);

  useEffect(() => {
    if (decksOpen && activeDeck && !deckName.trim()) {
      setDeckName(activeDeck.name);
    }
  }, [decksOpen, activeDeck]);

  // Esc 逐级收起：套组浮窗打开时优先仅收起套组；否则收起报告浮板（预览窗/确认框/标题输入框激活时不抢 Esc）
  useEffect(() => {
    if (!store.open || previewOpen) return undefined;
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape') return;
      if (editingTitleId != null) return;
      const t = ev.target instanceof Element ? ev.target : null;
      if (t?.closest('.ant-popconfirm, .ant-modal')) return;
      if (decksOpen) {
        ev.preventDefault();
        ev.stopPropagation();
        setDecksOpen(false);
        return;
      }
      if (t?.closest('.ant-popover')) return;
      ev.stopPropagation();
      setBriefingOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [store.open, previewOpen, editingTitleId, decksOpen]);

  // 点击浮板及水银柱外部自动收起（忽略弹窗/确认框）
  useEffect(() => {
    if (!store.open || previewOpen) return undefined;
    const onPointerDown = (ev: PointerEvent): void => {
      const t = ev.target instanceof Element ? ev.target : null;
      if (!t) return;
      if (panelRef.current?.contains(t)) return;
      if (t.closest('[data-testid="floating-quick-menu"]')) return;
      if (t.closest('.ant-popover, .ant-popconfirm, .ant-modal, .ant-modal-mask, .ant-message')) return;
      setBriefingOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [store.open, previewOpen]);

  const runDownload = (): void => {
    const snap = getBriefingSnapshot();
    const snapOutline = buildDeckOutline(snap.slides, snap.autoCountryCover);
    if (snap.slides.length === 0 || snapOutline.length === 0) return;
    const missingCaptures = snap.slides.filter((s) => s.captureKind !== 'table' && !s.imageDataUrl).length;
    const { filename, pageCount } = downloadW49Pptx(snap.slides, snap.autoCountryCover);
    if (missingCaptures > 0) {
      message.warning(`已导出 ${pageCount} 页 PPTX（其中 ${missingCaptures} 页缺少截图缓存，可点「调出修改」刷新）：${filename}`);
    } else {
      message.success(`已导出 ${pageCount} 页 PPTX 报告：${filename}`);
    }
  };

  const handleExport = async (): Promise<void> => {
    if (!canPreviewOrExport || exportingRef.current) return;
    exportingRef.current = true;
    try {
      const hasMissing = store.slides.some((s) => s.captureKind !== 'table' && !s.imageDataUrl);
      const canHydrateAsync = typeof indexedDB !== 'undefined' && indexedDB !== null;
      if (hasMissing && canHydrateAsync) {
        await ensureBriefingMediaHydrated();
      } else {
        void ensureBriefingMediaHydrated();
      }
      runDownload();
    } catch {
      message.error('导出 PPTX 失败，请重试');
    } finally {
      if (exportUnlockTimerRef.current != null) {
        window.clearTimeout(exportUnlockTimerRef.current);
      }
      exportUnlockTimerRef.current = window.setTimeout(() => {
        exportingRef.current = false;
        exportUnlockTimerRef.current = null;
      }, 300);
    }
  };

  const trimmedDeckName = deckName.trim();
  const conflictingDeck = useMemo(
    () =>
      trimmedDeckName
        ? store.decks.find((d) => d.name === trimmedDeckName && d.id !== store.activeDeckId) ?? null
        : null,
    [trimmedDeckName, store.decks, store.activeDeckId],
  );

  const executeSaveDeck = (nameToSave: string): void => {
    setOverwriteConfirmOpen(false);
    const res = saveBriefingDeck(nameToSave);
    if (!res.ok) {
      message.warning(res.message);
      return;
    }
    setDeckName(res.deck.name);
    message.success(`${res.updated ? '已更新报告套组' : '已保存报告套组'}「${res.deck.name}」`);
  };

  const handleSaveDeck = (): void => {
    if (!trimmedDeckName) {
      executeSaveDeck(deckName);
      return;
    }
    if (conflictingDeck) {
      setOverwriteConfirmOpen(true);
      return;
    }
    executeSaveDeck(trimmedDeckName);
  };

  const performLoadDeck = (d: SavedBriefingDeck): void => {
    if (store.editingSlideId != null) {
      if (onCancelReEdit) {
        onCancelReEdit();
      } else {
        stopEditingBriefingSlide();
      }
    }
    const loaded = loadBriefingDeck(d.id);
    if (loaded) {
      setDeckName(loaded.name);
      setDecksOpen(false);
      message.success(`已载入报告套组「${loaded.name}」`);
    }
  };

  const startTitleEdit = (s: BriefingSlide): void => {
    cancelTitleEditRef.current = false;
    setEditingTitleId(s.id);
    setEditingTitleVal(s.title);
  };
  const commitTitleEdit = (s: BriefingSlide): void => {
    if (cancelTitleEditRef.current) {
      cancelTitleEditRef.current = false;
      setEditingTitleId(null);
      return;
    }
    const next = editingTitleVal.trim();
    setEditingTitleId(null);
    if (next && next !== s.title) updateBriefingSlide(s.id, { title: next, customTitle: true });
  };

  const decksPopover = (
    <Popover
      trigger="click"
      placement="topRight"
      open={decksOpen}
      onOpenChange={setDecksOpen}
      zIndex={260}
      styles={{ body: { padding: 10, width: 268 } }}
      content={(
        <div data-testid="briefing-decks-popover" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5, color: color.body }}>
            <span style={{ fontWeight: 600, color: color.ink }}>已存报告套组</span>
            <span className="tnum" style={{ ...NUM, color: color.mute }}>{store.decks.length}/{BRIEFING_DECK_CAP}</span>
          </div>
          {activeDeck && activeDeckDirty && store.slides.length > 0 && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                padding: '5px 8px',
                borderRadius: radius.control,
                background: color.warningSoft,
                border: `1px solid ${color.warning}`,
                fontSize: 11,
                color: color.warningInk,
              }}
            >
              <span className="lpl-ellipsis" style={{ minWidth: 0 }}>
                当前套组「{activeDeck.name}」已修改
              </span>
              <button
                type="button"
                data-testid="briefing-update-active-deck-btn"
                onClick={() => executeSaveDeck(activeDeck.name)}
                style={{
                  height: 22,
                  padding: '0 7px',
                  borderRadius: radius.control,
                  border: `1px solid ${color.ink}`,
                  background: color.ink,
                  color: color.onPrimary,
                  font: 'inherit',
                  fontSize: 10.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                更新当前套组
              </button>
            </div>
          )}
          {store.slides.length > 0 && (
            <div style={{ display: 'flex', gap: 6 }}>
              <Input
                size="small"
                placeholder="输入套组名（如 W49三国周报）"
                maxLength={32}
                value={deckName}
                onChange={(e) => {
                  setDeckName(e.target.value);
                  if (overwriteConfirmOpen) setOverwriteConfirmOpen(false);
                }}
                onPressEnter={handleSaveDeck}
              />
              <Popconfirm
                zIndex={280}
                open={overwriteConfirmOpen}
                onOpenChange={(vis) => {
                  if (!vis) setOverwriteConfirmOpen(false);
                }}
                title={conflictingDeck ? `已存在同名套组「${conflictingDeck.name}」，确定覆盖该套组？` : ''}
                okText="确定覆盖"
                cancelText="取消"
                okButtonProps={{ danger: true, size: 'small' }}
                cancelButtonProps={{ size: 'small' }}
                onConfirm={() => executeSaveDeck(trimmedDeckName)}
              >
                <button
                  type="button"
                  data-testid="briefing-save-deck-btn"
                  onClick={handleSaveDeck}
                  style={{
                    height: 24,
                    padding: '0 8px',
                    borderRadius: radius.control,
                    border: `1px solid ${selectAccent}`,
                    background: selectSoft,
                    color: selectSoftInk,
                    font: 'inherit',
                    fontSize: 11.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                  }}
                >
                  保存
                </button>
              </Popconfirm>
            </div>
          )}
          {store.decks.length === 0 ? (
            <div style={{ fontSize: 11.5, color: color.mute, padding: '8px 0', textAlign: 'center' }}>
              暂无已保存套组
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 200, overflowY: 'auto' }}>
              {store.decks.map((d) => {
                const isActive = store.activeDeckId === d.id;
                const rowDirty = isActive && activeDeckDirty;
                const loadBtn = (
                  <button
                    type="button"
                    data-testid="briefing-load-deck-btn"
                    onClick={hasUnsavedChanges ? undefined : () => performLoadDeck(d)}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      border: 'none',
                      background: 'transparent',
                      textAlign: 'left',
                      padding: 0,
                      cursor: 'pointer',
                      font: 'inherit',
                      display: 'flex',
                      flexDirection: 'column',
                    }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                      <span className="lpl-ellipsis" style={{ fontSize: 12, fontWeight: isActive ? 600 : 500, color: color.ink }}>
                        {d.name}
                      </span>
                      {isActive && !rowDirty && (
                        <span
                          style={{
                            fontSize: 10,
                            padding: '0 4px',
                            borderRadius: radius.control,
                            background: selectSoft,
                            color: selectSoftInk,
                            fontWeight: 600,
                            flexShrink: 0,
                          }}
                        >
                          当前
                        </span>
                      )}
                      {rowDirty && (
                        <span
                          data-testid="briefing-deck-dirty-tag"
                          style={{
                            fontSize: 10,
                            padding: '0 4px',
                            borderRadius: radius.control,
                            background: color.warningSoft,
                            color: color.warningInk,
                            fontWeight: 600,
                            flexShrink: 0,
                          }}
                        >
                          已修改
                        </span>
                      )}
                    </span>
                    <span className="tnum" style={{ ...NUM, fontSize: 10.5, color: color.mute }}>{d.slides.length} 页内容</span>
                  </button>
                );
                return (
                  <div
                    key={d.id}
                    data-testid="briefing-deck-row"
                    data-active={isActive ? 'true' : undefined}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '5px 7px',
                      borderRadius: radius.control,
                      border: `1px solid ${isActive ? selectAccentFaint : color.hairline}`,
                      background: isActive ? selectSoftFaint : color.canvasSoft,
                    }}
                  >
                    {hasUnsavedChanges ? (
                      <Popconfirm
                        zIndex={280}
                        title={`载入套组将替换当前报告中的 ${store.slides.length} 页内容，确定载入？`}
                        okText="确定载入"
                        cancelText="取消"
                        okButtonProps={{ size: 'small' }}
                        cancelButtonProps={{ size: 'small' }}
                        onConfirm={() => performLoadDeck(d)}
                      >
                        {loadBtn}
                      </Popconfirm>
                    ) : (
                      loadBtn
                    )}
                    <Popconfirm
                      zIndex={280}
                      title="确定删除该已存套组？"
                      okText="删除"
                      cancelText="取消"
                      okButtonProps={{ danger: true, size: 'small' }}
                      cancelButtonProps={{ size: 'small' }}
                      onConfirm={() => deleteBriefingDeck(d.id)}
                    >
                      <button
                        type="button"
                        data-testid="briefing-delete-deck-btn"
                        aria-label={`删除套组 ${d.name}`}
                        style={{
                          border: 'none',
                          background: 'transparent',
                          color: color.mute,
                          cursor: 'pointer',
                          padding: 3,
                          display: 'inline-flex',
                        }}
                      >
                        <DeleteOutlined style={{ fontSize: 11 }} />
                      </button>
                    </Popconfirm>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    >
      <Tooltip title="保存或载入已编排的报告套组" zIndex={270}>
        <button
          type="button"
          data-testid="briefing-decks-btn"
          aria-label="报告套组"
          style={{
            height: 24,
            padding: '0 7px',
            borderRadius: radius.control,
            border: `1px solid ${color.hairline}`,
            background: color.canvas,
            color: color.body,
            font: 'inherit',
            fontSize: 11,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
          }}
        >
          <FolderOpenOutlined style={{ fontSize: 11 }} />
          <span>套组</span>
        </button>
      </Tooltip>
    </Popover>
  );

  const isFilmstrip = store.panelLayout === 'filmstrip';

  const layoutSwitch = (
    <Tooltip title={isFilmstrip ? '切换为右下紧凑浮卡' : '切换为底部横向 16:9 胶片轨'} zIndex={270}>
      <button
        type="button"
        data-testid="briefing-layout-toggle"
        aria-label={isFilmstrip ? '切换为竖排浮卡' : '切换为横向胶片轨'}
        onClick={() => setBriefingPanelLayout(isFilmstrip ? 'popover' : 'filmstrip')}
        style={{
          height: 24,
          padding: '0 7px',
          borderRadius: radius.control,
          border: `1px solid ${color.hairline}`,
          background: color.canvas,
          color: color.body,
          font: 'inherit',
          fontSize: 11,
          cursor: 'pointer',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
        }}
      >
        {isFilmstrip ? <UnorderedListOutlined style={{ fontSize: 11 }} /> : <AppstoreOutlined style={{ fontSize: 11 }} />}
        <span>{isFilmstrip ? '浮卡' : '横轨'}</span>
      </button>
    </Tooltip>
  );

  const clearBtn = store.slides.length > 0 ? (
    <Popconfirm
      zIndex={270}
      title={`清空全部 ${store.slides.length} 页报告内容？`}
      okText="清空"
      cancelText="取消"
      okButtonProps={{ danger: true, size: 'small' }}
      cancelButtonProps={{ size: 'small' }}
      onConfirm={() => {
        clearBriefingSlides();
        message.info('已清空报告');
      }}
    >
      <Tooltip title="清空报告" zIndex={270}>
        <button
          type="button"
          data-testid="briefing-clear-btn"
          aria-label="清空报告"
          style={{
            width: 24,
            height: 24,
            padding: 0,
            borderRadius: radius.control,
            border: 'none',
            background: 'transparent',
            color: color.mute,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <DeleteOutlined style={{ fontSize: 11 }} />
        </button>
      </Tooltip>
    </Popconfirm>
  ) : null;

  const panelNode = store.open ? (
    <aside
      ref={panelRef}
      data-testid="briefing-sidebar"
      data-layout={store.panelLayout}
      aria-label="报告编排面板"
      style={
        isFilmstrip
          ? {
              position: 'fixed',
              left: 20,
              right: 74,
              bottom: 20,
              zIndex: 210,
              background: color.canvas,
              borderRadius: radius.modal,
              border: `1px solid ${color.hairline}`,
              boxShadow: shadow.l2,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              boxSizing: 'border-box',
            }
          : {
              position: 'fixed',
              right: 72,
              bottom: 84,
              width: 356,
              maxWidth: 'calc(100vw - 92px)',
              maxHeight: 'min(540px, calc(100vh - 140px))',
              zIndex: 210,
              background: color.canvas,
              borderRadius: radius.modal,
              border: `1px solid ${color.hairline}`,
              boxShadow: shadow.l2,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              boxSizing: 'border-box',
            }
      }
    >
      {/* 顶栏 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '10px 12px',
          borderBottom: `1px solid ${color.hairline}`,
          flexShrink: 0,
        }}
      >
        <FilePptOutlined style={{ fontSize: 14, color: selectAccent, flexShrink: 0 }} />
        <span style={{ fontSize: 13.5, fontWeight: 600, color: color.ink }}>报告</span>
        <span className="tnum" data-testid="briefing-page-summary" style={{ ...NUM, fontSize: 11, color: color.mute }}>
          {store.slides.length} 项 · {outline.length} 页
        </span>
        {isFilmstrip && (
          <Checkbox
            checked={store.autoCountryCover}
            onChange={(e) => setAutoCountryCover(e.target.checked)}
            style={{ marginLeft: 10, fontSize: 11.5 }}
          >
            <span style={{ fontSize: 11.5, color: color.body }}>按国自动插封面页</span>
          </Checkbox>
        )}
        <span style={{ flex: 1 }} />
        {decksPopover}
        {layoutSwitch}
        {clearBtn}
        {isFilmstrip && (
          <>
            <button
              type="button"
              data-testid="briefing-preview-btn"
              disabled={!canPreviewOrExport}
              onClick={() => setPreviewOpen(true)}
              style={{
                height: 26,
                padding: '0 10px',
                borderRadius: radius.control,
                border: `1px solid ${color.hairlineStrong}`,
                background: color.canvas,
                color: canPreviewOrExport ? color.ink : color.mute,
                font: 'inherit',
                fontSize: 11.5,
                fontWeight: 500,
                cursor: canPreviewOrExport ? 'pointer' : 'not-allowed',
                opacity: canPreviewOrExport ? 1 : 0.55,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <EyeOutlined style={{ fontSize: 11 }} /> 预览
            </button>
            <button
              type="button"
              data-testid="briefing-export-btn"
              disabled={!canPreviewOrExport}
              onClick={() => void handleExport()}
              style={{
                height: 26,
                padding: '0 11px',
                borderRadius: radius.control,
                border: `1px solid ${color.ink}`,
                background: color.ink,
                color: color.onPrimary,
                font: 'inherit',
                fontSize: 11.5,
                fontWeight: 600,
                cursor: canPreviewOrExport ? 'pointer' : 'not-allowed',
                opacity: canPreviewOrExport ? 1 : 0.45,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <DownloadOutlined style={{ fontSize: 11 }} /> 导出 PPTX
              {outline.length > 0 && <span className="tnum" style={{ ...NUM, opacity: 0.8 }}>({outline.length}页)</span>}
            </button>
          </>
        )}
        {onRefreshAllSlides && store.slides.length > 0 && (
          <Tooltip title="按各页配方重新采集全部最新高清截图" zIndex={270}>
            <button
              type="button"
              data-testid="briefing-refresh-all-btn"
              aria-label="刷新全部截图"
              disabled={refreshBusy}
              onClick={onRefreshAllSlides}
              style={{
                height: 24,
                padding: '0 7px',
                borderRadius: radius.control,
                border: `1px solid ${color.hairline}`,
                background: color.canvas,
                color: refreshBusy ? color.mute : color.body,
                font: 'inherit',
                fontSize: 11,
                fontWeight: 500,
                cursor: refreshBusy ? 'not-allowed' : 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                whiteSpace: 'nowrap',
              }}
            >
              <ReloadOutlined spin={refreshBusy} style={{ fontSize: 11 }} />
              <span>刷新</span>
            </button>
          </Tooltip>
        )}
        <Tooltip title="收起（Esc）" zIndex={270}>
          <button
            type="button"
            data-testid="briefing-collapse-btn"
            aria-label="收起报告面板"
            onClick={() => setBriefingOpen(false)}
            style={{
              width: 24,
              height: 24,
              padding: 0,
              borderRadius: radius.control,
              border: 'none',
              background: 'transparent',
              color: color.mute,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <CloseOutlined style={{ fontSize: 11 }} />
          </button>
        </Tooltip>
      </div>

      {/* 浮卡态选项条 */}
      {!isFilmstrip && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '7px 12px',
            background: color.canvasSoft,
            borderBottom: `1px solid ${color.hairline}`,
            flexShrink: 0,
          }}
        >
          <Checkbox
            checked={store.autoCountryCover}
            onChange={(e) => setAutoCountryCover(e.target.checked)}
            style={{ fontSize: 11.5 }}
          >
            <span style={{ fontSize: 11.5, color: color.body }}>按国自动插封面页</span>
          </Checkbox>
          {store.autoCountryCover && coverCount > 0 && (
            <span className="tnum" style={{ ...NUM, fontSize: 10.5, color: color.mute }}>
              +{coverCount} 封面
            </span>
          )}
        </div>
      )}

      {/* 内容区：浮卡纵排 或 横向胶片轨 */}
      {isFilmstrip ? (
        <div
          data-testid="briefing-slide-list"
          className="lpl-card-scroll"
          style={{
            padding: '12px 14px',
            display: 'flex',
            alignItems: 'stretch',
            gap: 10,
            overflowX: 'auto',
            minHeight: 162,
          }}
        >
          {store.slides.length === 0 ? (
            <div data-testid="briefing-empty" style={{ padding: '24px 12px', fontSize: 12, color: color.mute }}>
              报告暂无页面：点击右侧蓝色「+」将当前图表加入报告
            </div>
          ) : (
            store.slides.map((s, idx) => {
              const showCountryDivider = store.autoCountryCover && (idx === 0 || store.slides[idx - 1].countryCode !== s.countryCode);
              const isEditingThis = store.editingSlideId === s.id;
              const isTitleEditing = editingTitleId === s.id;
              return (
                <div key={s.id} style={{ display: 'inline-flex', alignItems: 'stretch', gap: 10, flexShrink: 0 }}>
                  {showCountryDivider && (
                    <div
                      data-testid="briefing-cover-chip"
                      style={{
                        width: 116,
                        flexShrink: 0,
                        borderRadius: radius.card,
                        border: `1px dashed ${selectAccentFaint}`,
                        background: selectSoftFaint,
                        padding: 10,
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'center',
                        gap: 4,
                        boxSizing: 'border-box',
                      }}
                    >
                      <span style={{ fontSize: 10, fontWeight: 600, color: selectSoftInk }}>W49 自动封面</span>
                      <span style={{ fontSize: 12, fontWeight: 600, color: color.ink, lineHeight: 1.35 }}>
                        {s.countryName}各产业价格监测
                      </span>
                      <span className="tnum" style={{ ...NUM, fontSize: 10.5, color: color.mute }}>{s.weekLabel}</span>
                    </div>
                  )}
                  <div
                    data-testid="briefing-slide-item"
                    data-editing={isEditingThis ? 'true' : undefined}
                    style={{
                      width: 218,
                      flexShrink: 0,
                      borderRadius: radius.card,
                      border: `1.5px solid ${isEditingThis ? selectAccent : color.hairline}`,
                      background: isEditingThis ? selectSoftFaint : color.canvas,
                      padding: 8,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      boxSizing: 'border-box',
                    }}
                  >
                    <div
                      style={{
                        position: 'relative',
                        width: '100%',
                        aspectRatio: '16 / 9',
                        borderRadius: radius.control,
                        border: `1px solid ${color.hairline}`,
                        background: color.canvas,
                        overflow: 'hidden',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      {s.captureKind === 'table' ? (
                        <TableOutlined style={{ fontSize: 18, color: selectAccent }} />
                      ) : s.imageDataUrl ? (
                        <img src={s.imageDataUrl} alt={s.title} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
                      ) : (
                        <span data-testid="briefing-missing-capture" style={{ fontSize: 10.5, color: color.mute }}>
                          待刷新截图
                        </span>
                      )}
                      <span className="tnum" style={{ ...NUM, position: 'absolute', left: 4, top: 4, padding: '0 4px', borderRadius: radius.control, background: color.ink, color: color.onPrimary, fontSize: 10, fontWeight: 600 }}>
                        #{idx + 1}
                      </span>
                      <span style={{ position: 'absolute', right: 4, top: 4, padding: '0 4px', borderRadius: radius.control, background: color.canvas, border: `1px solid ${color.hairline}`, fontSize: 9.5, color: color.body }}>
                        {s.captureKind === 'chart_table' ? '图+表' : s.captureKind === 'table' ? '仅表' : s.viewTag}
                      </span>
                    </div>
                    {isTitleEditing ? (
                      <Input
                        size="small"
                        autoFocus
                        data-testid="briefing-slide-title-input"
                        value={editingTitleVal}
                        maxLength={60}
                        onChange={(e) => setEditingTitleVal(e.target.value)}
                        onBlur={() => commitTitleEdit(s)}
                        onPressEnter={() => commitTitleEdit(s)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            e.stopPropagation();
                            cancelTitleEditRef.current = true;
                            setEditingTitleId(null);
                          }
                        }}
                      />
                    ) : (
                      <button
                        type="button"
                        data-testid="briefing-slide-title"
                        title={s.title}
                        onClick={() => startTitleEdit(s)}
                        className="lpl-ellipsis"
                        style={{ border: 'none', background: 'transparent', padding: 0, textAlign: 'left', cursor: 'pointer', font: 'inherit', fontSize: 11.5, fontWeight: 600, color: color.ink }}
                      >
                        {s.title}
                      </button>
                    )}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                      <button
                        type="button"
                        data-testid="briefing-slide-reedit"
                        onClick={() => onReEditSlide(s)}
                        style={{
                          height: 21,
                          padding: '0 7px',
                          borderRadius: radius.control,
                          border: `1px solid ${isEditingThis ? selectAccent : selectAccentFaint}`,
                          background: isEditingThis ? selectAccent : selectSoft,
                          color: isEditingThis ? color.onPrimary : selectSoftInk,
                          font: 'inherit',
                          fontSize: 10.5,
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        {isEditingThis ? '修改中' : '调出修改'}
                      </button>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                        <button type="button" aria-label="前移此页" disabled={idx === 0} onClick={() => moveBriefingSlide(s.id, -1)} style={{ width: 20, height: 20, border: 'none', background: 'transparent', color: idx === 0 ? color.hairlineStrong : color.mute, cursor: idx === 0 ? 'not-allowed' : 'pointer' }}><ArrowLeftOutlined style={{ fontSize: 10 }} /></button>
                        <button type="button" aria-label="后移此页" disabled={idx === store.slides.length - 1} onClick={() => moveBriefingSlide(s.id, 1)} style={{ width: 20, height: 20, border: 'none', background: 'transparent', color: idx === store.slides.length - 1 ? color.hairlineStrong : color.mute, cursor: idx === store.slides.length - 1 ? 'not-allowed' : 'pointer' }}><ArrowRightOutlined style={{ fontSize: 10 }} /></button>
                        <button type="button" aria-label={`删除报告页 ${s.title}`} data-testid="briefing-slide-delete" onClick={() => removeBriefingSlide(s.id)} style={{ width: 20, height: 20, border: 'none', background: 'transparent', color: color.mute, cursor: 'pointer' }}><DeleteOutlined style={{ fontSize: 10 }} /></button>
                      </span>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : (
        <>
          <div
            data-testid="briefing-slide-list"
            className="lpl-tier-scroll"
            style={{
              flex: '1 1 auto',
              minHeight: 140,
              overflowY: 'auto',
              padding: 10,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            {store.slides.length === 0 ? (
              <div
                data-testid="briefing-empty"
                style={{
                  padding: '18px 12px',
                  borderRadius: radius.card,
                  border: `1px dashed ${color.hairlineStrong}`,
                  background: color.canvasSoft,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  color: color.body,
                  fontSize: 11.5,
                  lineHeight: 1.55,
                }}
              >
                <div style={{ fontWeight: 600, color: color.ink, fontSize: 12 }}>快速编排 W49 同款 PPT 报告</div>
                <div>1. 点右下角蓝色「+」一键加入报告（悬停可选「图+表 / 仅表」）。</div>
                <div>2. 跨国连续加入不弹框打断，系统自动按国家归组插封面。</div>
                <div>3. 每页可随时「调出修改」，一键预览并导出标准 `.pptx`。</div>
              </div>
            ) : (
              store.slides.map((s, idx) => {
                const showCountryDivider = store.autoCountryCover && (idx === 0 || store.slides[idx - 1].countryCode !== s.countryCode);
                const isEditingThis = store.editingSlideId === s.id;
                const isTitleEditing = editingTitleId === s.id;
                return (
                  <div key={s.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {showCountryDivider && (
                      <div
                        data-testid="briefing-cover-chip"
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '4px 8px',
                          borderRadius: radius.control,
                          background: color.canvasSoft2,
                          border: `1px solid ${color.hairline}`,
                          fontSize: 11,
                          color: color.body,
                          fontWeight: 600,
                        }}
                      >
                        <span style={{ fontSize: 10, padding: '0 4px', borderRadius: radius.control, background: selectSoft, color: selectSoftInk, fontWeight: 600 }}>
                          封面
                        </span>
                        <span className="lpl-ellipsis">{s.countryName}各产业价格监测 · {s.weekLabel}</span>
                      </div>
                    )}
                    <div
                      data-testid="briefing-slide-item"
                      data-editing={isEditingThis ? 'true' : undefined}
                      style={{
                        borderRadius: radius.card,
                        border: `1.5px solid ${isEditingThis ? selectAccent : color.hairline}`,
                        background: isEditingThis ? selectSoftFaint : color.canvas,
                        padding: 8,
                        display: 'flex',
                        gap: 9,
                        alignItems: 'flex-start',
                        boxSizing: 'border-box',
                      }}
                    >
                      <div
                        style={{
                          position: 'relative',
                          width: 92,
                          aspectRatio: '16 / 9',
                          borderRadius: radius.control,
                          border: `1px solid ${color.hairline}`,
                          background: color.canvas,
                          overflow: 'hidden',
                          flexShrink: 0,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        {s.captureKind === 'table' ? (
                          <TableOutlined style={{ fontSize: 15, color: selectAccent }} />
                        ) : s.imageDataUrl ? (
                          <img src={s.imageDataUrl} alt={s.title} style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} />
                        ) : (
                          <span data-testid="briefing-missing-capture" style={{ fontSize: 10, color: color.mute }}>
                            待刷新截图
                          </span>
                        )}
                        <span className="tnum" style={{ ...NUM, position: 'absolute', left: 3, top: 3, padding: '0 4px', height: 15, lineHeight: '15px', borderRadius: radius.control, background: color.ink, color: color.onPrimary, fontSize: 9.5, fontWeight: 600 }}>
                          #{idx + 1}
                        </span>
                      </div>
                      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {isTitleEditing ? (
                          <Input
                            size="small"
                            autoFocus
                            data-testid="briefing-slide-title-input"
                            value={editingTitleVal}
                            maxLength={60}
                            onChange={(e) => setEditingTitleVal(e.target.value)}
                            onBlur={() => commitTitleEdit(s)}
                            onPressEnter={() => commitTitleEdit(s)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                e.stopPropagation();
                                cancelTitleEditRef.current = true;
                                setEditingTitleId(null);
                              }
                            }}
                          />
                        ) : (
                          <button
                            type="button"
                            data-testid="briefing-slide-title"
                            title="点击修改该页 PPT 标题"
                            onClick={() => startTitleEdit(s)}
                            style={{
                              border: 'none',
                              background: 'transparent',
                              padding: 0,
                              textAlign: 'left',
                              cursor: 'pointer',
                              font: 'inherit',
                              fontSize: 12,
                              fontWeight: 600,
                              color: color.ink,
                              lineHeight: 1.32,
                              display: 'flex',
                              alignItems: 'flex-start',
                              gap: 4,
                            }}
                          >
                            <span style={{ flex: 1, minWidth: 0, wordBreak: 'break-word' }}>{s.title}</span>
                            <EditOutlined style={{ fontSize: 10, color: color.mute, marginTop: 2, flexShrink: 0 }} />
                          </button>
                        )}
                        <span className="tnum lpl-ellipsis" style={{ ...NUM, fontSize: 10.5, color: color.mute }}>
                          {s.countryName} · {s.weekLabel} · {s.captureKind === 'chart_table' ? '图 + 表' : s.captureKind === 'table' ? '仅明细表' : s.viewTag}
                        </span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 1 }}>
                          <button
                            type="button"
                            data-testid="briefing-slide-reedit"
                            onClick={() => onReEditSlide(s)}
                            style={{
                              height: 22,
                              padding: '0 7px',
                              borderRadius: radius.control,
                              border: `1px solid ${isEditingThis ? selectAccent : selectAccentFaint}`,
                              background: isEditingThis ? selectAccent : selectSoft,
                              color: isEditingThis ? color.onPrimary : selectSoftInk,
                              font: 'inherit',
                              fontSize: 11,
                              fontWeight: 600,
                              cursor: 'pointer',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {isEditingThis ? '修改中' : '调出修改'}
                          </button>
                          <span style={{ flex: 1 }} />
                          <button type="button" aria-label="上移此页" disabled={idx === 0} onClick={() => moveBriefingSlide(s.id, -1)} style={{ width: 20, height: 22, padding: 0, border: 'none', borderRadius: radius.control, background: 'transparent', color: idx === 0 ? color.hairlineStrong : color.mute, cursor: idx === 0 ? 'not-allowed' : 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><ArrowUpOutlined style={{ fontSize: 10 }} /></button>
                          <button type="button" aria-label="下移此页" disabled={idx === store.slides.length - 1} onClick={() => moveBriefingSlide(s.id, 1)} style={{ width: 20, height: 22, padding: 0, border: 'none', borderRadius: radius.control, background: 'transparent', color: idx === store.slides.length - 1 ? color.hairlineStrong : color.mute, cursor: idx === store.slides.length - 1 ? 'not-allowed' : 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><ArrowDownOutlined style={{ fontSize: 10 }} /></button>
                          <button type="button" aria-label={`删除报告页 ${s.title}`} data-testid="briefing-slide-delete" onClick={() => removeBriefingSlide(s.id)} style={{ width: 20, height: 22, padding: 0, border: 'none', borderRadius: radius.control, background: 'transparent', color: color.mute, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><DeleteOutlined style={{ fontSize: 10 }} /></button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '10px 12px',
              borderTop: `1px solid ${color.hairline}`,
              background: color.canvasSoft,
              flexShrink: 0,
            }}
          >
            <button
              type="button"
              data-testid="briefing-preview-btn"
              disabled={!canPreviewOrExport}
              onClick={() => setPreviewOpen(true)}
              style={{
                flex: '0 0 auto',
                height: 30,
                padding: '0 11px',
                borderRadius: radius.control,
                border: `1px solid ${color.hairlineStrong}`,
                background: color.canvas,
                color: canPreviewOrExport ? color.ink : color.mute,
                font: 'inherit',
                fontSize: 12,
                fontWeight: 500,
                cursor: canPreviewOrExport ? 'pointer' : 'not-allowed',
                opacity: canPreviewOrExport ? 1 : 0.55,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                whiteSpace: 'nowrap',
              }}
            >
              <EyeOutlined style={{ fontSize: 12 }} />
              <span>预览</span>
            </button>
            <button
              type="button"
              data-testid="briefing-export-btn"
              disabled={!canPreviewOrExport}
              onClick={() => void handleExport()}
              style={{
                flex: '1 1 0',
                height: 30,
                padding: '0 12px',
                borderRadius: radius.control,
                border: `1px solid ${color.ink}`,
                background: color.ink,
                color: color.onPrimary,
                font: 'inherit',
                fontSize: 12,
                fontWeight: 600,
                cursor: canPreviewOrExport ? 'pointer' : 'not-allowed',
                opacity: canPreviewOrExport ? 1 : 0.45,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                whiteSpace: 'nowrap',
              }}
            >
              <DownloadOutlined style={{ fontSize: 12 }} />
              <span>导出 PPTX</span>
              {outline.length > 0 && (
                <span className="tnum" style={{ ...NUM, fontSize: 11, opacity: 0.8 }}>({outline.length}页)</span>
              )}
            </button>
          </div>
        </>
      )}
    </aside>
  ) : null;

  return (
    <>
      {panelNode && (typeof document !== 'undefined' && document.body ? createPortal(panelNode, document.body) : panelNode)}
      <BriefingPreviewModal
        open={previewOpen}
        slides={store.slides}
        autoCountryCover={store.autoCountryCover}
        onClose={() => setPreviewOpen(false)}
        onDownload={() => void handleExport()}
        onReEditSlide={onReEditSlide}
      />
    </>
  );
}
