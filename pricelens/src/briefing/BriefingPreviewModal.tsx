// ============================================================
// W49 16:9 PPTX 逐页预览弹窗：
// 复用 buildDeckOutline，所见即所得还原 W49 国家封面页、纯净图表页与原生表格页，
// 支持键盘左右方向键翻页、预览画布内原地改标题、一键调出此页修改，以及直接下载 .pptx。
// ============================================================
import { useEffect, useMemo, useRef, useState } from 'react';
import { Input, Modal } from 'antd';
import { DownloadOutlined, EditOutlined, LeftOutlined, RightOutlined } from '@ant-design/icons';
import { color, font, radius, selectAccent, selectAccentFaint, selectSoft, selectSoftInk, shadow } from '../theme/tokens';
import { buildDeckOutline, updateBriefingSlide } from './store';
import type { BriefingSlide, DeckRenderSlide } from './types';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;

function EditableSlideTitle({ slide, suffix = '' }: { slide: BriefingSlide; suffix?: string }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(slide.title);
  const cancelRef = useRef(false);

  useEffect(() => {
    setEditing(false);
    setDraft(slide.title);
  }, [slide.id, slide.title]);

  const commit = (): void => {
    if (cancelRef.current) {
      cancelRef.current = false;
      setEditing(false);
      setDraft(slide.title);
      return;
    }
    const next = draft.trim();
    setEditing(false);
    if (next && next !== slide.title) {
      updateBriefingSlide(slide.id, { title: next, customTitle: true });
    } else {
      setDraft(slide.title);
    }
  };

  if (editing) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 auto', minWidth: 0 }}>
        <Input
          size="small"
          autoFocus
          data-testid="briefing-preview-title-input"
          aria-label="编辑该页 PPT 标题"
          value={draft}
          maxLength={60}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onPressEnter={commit}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              cancelRef.current = true;
              setEditing(false);
              setDraft(slide.title);
            }
          }}
          style={{ fontSize: 15, fontWeight: 600 }}
        />
        {suffix && (
          <span style={{ fontSize: 14, fontWeight: 600, color: color.mute, whiteSpace: 'nowrap', flexShrink: 0 }}>
            {suffix}
          </span>
        )}
      </div>
    );
  }

  return (
    <button
      type="button"
      data-testid="briefing-preview-title-btn"
      title="点击修改该页 PPT 标题"
      onClick={() => {
        cancelRef.current = false;
        setDraft(slide.title);
        setEditing(true);
      }}
      style={{
        display: 'inline-flex',
        alignItems: 'baseline',
        gap: 6,
        border: 'none',
        background: 'transparent',
        padding: 0,
        margin: 0,
        textAlign: 'left',
        cursor: 'pointer',
        font: 'inherit',
        fontSize: 18,
        fontWeight: 700,
        color: color.ink,
        lineHeight: 1.3,
        minWidth: 0,
      }}
    >
      <span style={{ minWidth: 0, wordBreak: 'break-word' }}>
        {slide.title}
        {suffix}
      </span>
      <EditOutlined style={{ fontSize: 12, color: color.mute, flexShrink: 0 }} aria-hidden />
    </button>
  );
}

function SlideStage({ item }: { item: DeckRenderSlide }) {
  if (item.kind === 'cover') {
    return (
      <div
        data-testid="briefing-preview-cover"
        style={{
          position: 'relative',
          width: '100%',
          aspectRatio: '16 / 9',
          background: color.canvas,
          border: `1px solid ${color.hairline}`,
          borderRadius: radius.card,
          boxShadow: shadow.l2,
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          padding: '8% 6%',
          boxSizing: 'border-box',
        }}
      >
        <div style={{ fontSize: 28, fontWeight: 700, color: color.ink, lineHeight: 1.35, letterSpacing: '-0.01em' }}>
          {item.countryName}各产业价格监测
        </div>
        <div style={{ fontSize: 20, fontWeight: 400, color: color.body, marginTop: 10, lineHeight: 1.4 }}>
          ——数据来自于 {item.channelLabel} 电渠 {item.periodLabel || item.weekLabel} 数据
        </div>
        <div
          style={{
            position: 'absolute',
            right: '4.5%',
            bottom: '11%',
            fontSize: 12,
            color: color.mute,
          }}
        >
          价格数据（{item.currencyLabel}）
        </div>
      </div>
    );
  }

  if (item.kind === 'chart') {
    const periodText = item.slide.periodLabel || item.slide.weekLabel;
    const chartFootnote = periodText && !item.slide.footnote.includes(periodText)
      ? `${item.slide.footnote} · ${periodText}`
      : item.slide.footnote;
    return (
      <div
        data-testid="briefing-preview-chart"
        style={{
          position: 'relative',
          width: '100%',
          aspectRatio: '16 / 9',
          background: color.canvas,
          border: `1px solid ${color.hairline}`,
          borderRadius: radius.card,
          boxShadow: shadow.l2,
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          padding: '2.6% 2.5% 4.8%',
          boxSizing: 'border-box',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'baseline',
            justifyContent: 'space-between',
            gap: 12,
            marginBottom: 8,
            flexShrink: 0,
          }}
        >
          <EditableSlideTitle slide={item.slide} />
          {periodText && (
            <div
              data-testid="briefing-preview-period"
              className="tnum"
              style={{ ...NUM, fontSize: 11, color: color.mute, whiteSpace: 'nowrap', flexShrink: 0 }}
            >
              价格周期：{periodText}
            </div>
          )}
        </div>
        <div
          style={{
            flex: '1 1 0',
            minHeight: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'hidden',
          }}
        >
          {item.slide.imageDataUrl ? (
            <img
              src={item.slide.imageDataUrl}
              alt={item.slide.title}
              style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', display: 'block' }}
            />
          ) : (
            <span style={{ fontSize: 12, color: color.mute }}>截图缓存不可用，请点「调出修改」重新保存</span>
          )}
        </div>
        <div
          style={{
            position: 'absolute',
            right: '2.5%',
            bottom: '2.2%',
            fontSize: 11,
            color: color.mute,
            ...NUM,
          }}
        >
          {chartFootnote}
        </div>
      </div>
    );
  }

  const periodText = item.slide.table?.periodLabel || item.slide.periodLabel || item.slide.weekLabel;
  const baseFootnote =
    item.slide.periodLabel
    && periodText
    && item.slide.periodLabel !== periodText
    && item.slide.footnote.includes(item.slide.periodLabel)
      ? item.slide.footnote.replace(item.slide.periodLabel, periodText)
      : item.slide.footnote;
  const tableFootnote = periodText && !baseFootnote.includes(periodText)
    ? `${baseFootnote} · ${periodText}`
    : baseFootnote;
  const suffix = item.totalChunks > 1
    ? `（价格明细 ${item.chunkIndex + 1}/${item.totalChunks}）`
    : item.slide.captureKind === 'chart_table'
      ? '（价格明细）'
      : '';

  return (
    <div
      data-testid="briefing-preview-table"
      style={{
        position: 'relative',
        width: '100%',
        aspectRatio: '16 / 9',
        background: color.canvas,
        border: `1px solid ${color.hairline}`,
        borderRadius: radius.control,
        boxShadow: shadow.l2,
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        padding: '2.6% 2.5% 5.2%',
        boxSizing: 'border-box',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'baseline',
          justifyContent: 'space-between',
          gap: 12,
          marginBottom: 8,
          flexShrink: 0,
        }}
      >
        <EditableSlideTitle slide={item.slide} suffix={suffix} />
        {periodText && (
          <div
            data-testid="briefing-preview-period"
            className="tnum"
            style={{ ...NUM, fontSize: 11, color: color.mute, whiteSpace: 'nowrap', flexShrink: 0 }}
          >
            价格周期：{periodText}
          </div>
        )}
      </div>
      <div style={{ flex: '1 1 0', minHeight: 0, overflow: 'hidden' }}>
        <table
          style={{
            width: '100%',
            tableLayout: 'fixed',
            borderCollapse: 'collapse',
            fontSize: 9.5,
            lineHeight: 1.25,
            ...NUM,
          }}
        >
          <colgroup>
            {item.headers.map((_, i) => {
              const dataCols = Math.max(1, item.headers.length - 3);
              const w = item.headers.length >= 3
                ? i === 0 ? '23%' : i === 1 ? '12%' : i === 2 ? '9%' : `${(56 / dataCols).toFixed(2)}%`
                : `${(100 / Math.max(1, item.headers.length)).toFixed(2)}%`;
              return <col key={i} style={{ width: w }} />;
            })}
          </colgroup>
          <thead>
            <tr>
              {item.headers.map((h, i) => (
                <th
                  key={i}
                  style={{
                    padding: '3px 4px',
                    border: `1px solid ${color.hairlineStrong}`,
                    background: color.canvasSoft2,
                    color: color.ink,
                    fontWeight: 600,
                    textAlign: i >= 3 ? 'right' : 'left',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {item.rows.map((row, ri) => (
              <tr key={ri} style={{ background: ri % 2 === 1 ? color.canvasSoft : color.canvas }}>
                {item.headers.map((_, ci) => (
                  <td
                    key={ci}
                    style={{
                      padding: '2.5px 4px',
                      border: `1px solid ${color.hairline}`,
                      color: color.body,
                      textAlign: ci >= 3 ? 'right' : 'left',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {row[ci] ?? '—'}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div
        style={{
          position: 'absolute',
          right: '2.5%',
          bottom: '2.2%',
          fontSize: 11,
          color: color.mute,
          ...NUM,
        }}
      >
        {tableFootnote}
      </div>
    </div>
  );
}

export default function BriefingPreviewModal({
  open,
  slides,
  autoCountryCover,
  onClose,
  onDownload,
  onReEditSlide,
}: {
  open: boolean;
  slides: readonly BriefingSlide[];
  autoCountryCover: boolean;
  onClose: () => void;
  onDownload: () => void;
  onReEditSlide?: (slide: BriefingSlide) => void;
}) {
  const outline = useMemo(() => buildDeckOutline(slides, autoCountryCover), [slides, autoCountryCover]);
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    if (open) setActiveIdx(0);
  }, [open]);

  useEffect(() => {
    setActiveIdx((i) => Math.min(i, Math.max(0, outline.length - 1)));
  }, [outline.length]);

  useEffect(() => {
    if (!open || outline.length === 0) return undefined;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
      const t = ev.target;
      if (t instanceof Element) {
        if (
          (t instanceof HTMLElement && t.isContentEditable)
          || t.closest('input, textarea, select, [contenteditable="true"]') != null
        ) {
          return;
        }
      }
      if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        setActiveIdx((i) => Math.max(0, i - 1));
      } else if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        setActiveIdx((i) => Math.min(outline.length - 1, i + 1));
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, outline.length]);

  const safeIdx = Math.min(activeIdx, Math.max(0, outline.length - 1));
  const current = outline[safeIdx];
  const coverCount = outline.filter((x) => x.kind === 'cover').length;
  const editableSlide = current && current.kind !== 'cover' ? current.slide : null;

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={940}
      zIndex={1700}
      styles={{
        content: {
          background: color.canvas,
          borderRadius: radius.modal,
          border: `1px solid ${color.hairline}`,
          boxShadow: shadow.l2,
        },
      }}
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span>报告预览（16:9 W49 规范）</span>
          <span className="tnum" style={{ ...NUM, fontSize: 12, fontWeight: 400, color: color.mute }}>
            共 {outline.length} 页{coverCount > 0 ? `（含 ${coverCount} 张国家封面）` : ''}
          </span>
        </div>
      }
    >
      {outline.length === 0 ? (
        <div style={{ padding: 40, textAlign: 'center', color: color.mute, fontSize: 13 }}>
          报告还没有页面，请先点击右下角蓝色「+」加入报告
        </div>
      ) : (
        <div data-testid="briefing-preview-modal" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '176px minmax(0, 1fr)', gap: 14, alignItems: 'start' }}>
            {/* 左侧缩略页序列表 */}
            <div
              className="lpl-tier-scroll"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                maxHeight: 430,
                overflowY: 'auto',
                paddingRight: 4,
              }}
            >
              {outline.map((item, idx) => {
                const selected = idx === safeIdx;
                const label =
                  item.kind === 'cover'
                    ? `封面 · ${item.countryName}`
                    : item.kind === 'table'
                      ? `${item.slide.title}（表）`
                      : item.slide.title;
                return (
                  <button
                    key={item.key}
                    type="button"
                    data-testid="briefing-preview-thumb"
                    onClick={() => setActiveIdx(idx)}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 7,
                      padding: '6px 8px',
                      borderRadius: radius.card,
                      border: `1.5px solid ${selected ? selectAccent : color.hairline}`,
                      background: selected ? selectSoft : color.canvas,
                      textAlign: 'left',
                      cursor: 'pointer',
                      font: 'inherit',
                      boxSizing: 'border-box',
                    }}
                  >
                    <span
                      className="tnum"
                      style={{
                        ...NUM,
                        minWidth: 18,
                        height: 18,
                        borderRadius: radius.control,
                        background: selected ? selectAccent : color.canvasSoft2,
                        color: selected ? color.onPrimary : color.mute,
                        fontSize: 10.5,
                        fontWeight: 600,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      {item.pageNo}
                    </span>
                    <span
                      style={{
                        fontSize: 11.5,
                        lineHeight: '16px',
                        color: selected ? selectSoftInk : color.ink,
                        fontWeight: item.kind === 'cover' || selected ? 600 : 400,
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                      }}
                    >
                      {label}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* 右侧 16:9 幻灯片画布 */}
            <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {current && <SlideStage item={current} />}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    aria-label="上一页"
                    disabled={safeIdx <= 0}
                    onClick={() => setActiveIdx((i) => Math.max(0, i - 1))}
                    style={{
                      height: 28,
                      padding: '0 10px',
                      borderRadius: radius.control,
                      border: `1px solid ${color.hairline}`,
                      background: color.canvas,
                      color: safeIdx > 0 ? color.ink : color.hairlineStrong,
                      cursor: safeIdx > 0 ? 'pointer' : 'not-allowed',
                      font: 'inherit',
                      fontSize: 12,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                    }}
                  >
                    <LeftOutlined style={{ fontSize: 10 }} /> 上一页
                  </button>
                  <span className="tnum" data-testid="briefing-preview-page-indicator" style={{ ...NUM, fontSize: 12, color: color.body, padding: '0 4px' }}>
                    {safeIdx + 1} / {outline.length}
                  </span>
                  <button
                    type="button"
                    aria-label="下一页"
                    disabled={safeIdx >= outline.length - 1}
                    onClick={() => setActiveIdx((i) => Math.min(outline.length - 1, i + 1))}
                    style={{
                      height: 28,
                      padding: '0 10px',
                      borderRadius: radius.control,
                      border: `1px solid ${color.hairline}`,
                      background: color.canvas,
                      color: safeIdx < outline.length - 1 ? color.ink : color.hairlineStrong,
                      cursor: safeIdx < outline.length - 1 ? 'pointer' : 'not-allowed',
                      font: 'inherit',
                      fontSize: 12,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                    }}
                  >
                    下一页 <RightOutlined style={{ fontSize: 10 }} />
                  </button>
                </div>

                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  {onReEditSlide && (
                    <button
                      type="button"
                      data-testid="briefing-preview-reedit"
                      disabled={!editableSlide}
                      title={editableSlide ? '关闭预览并将此页筛选与视图调回看板修改' : '国家章节封面由系统自动生成，请切换至图表或明细表页调出修改'}
                      onClick={() => {
                        if (!editableSlide) return;
                        onClose();
                        onReEditSlide(editableSlide);
                      }}
                      style={{
                        height: 30,
                        padding: '0 12px',
                        borderRadius: radius.control,
                        border: `1px solid ${editableSlide ? selectAccentFaint : color.hairline}`,
                        background: editableSlide ? selectSoft : color.canvasSoft,
                        color: editableSlide ? selectSoftInk : color.hairlineStrong,
                        font: 'inherit',
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: editableSlide ? 'pointer' : 'not-allowed',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                      }}
                    >
                      <EditOutlined style={{ fontSize: 11 }} />
                      调出此页修改
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="briefing-preview-download"
                    onClick={onDownload}
                    style={{
                      height: 30,
                      padding: '0 14px',
                      borderRadius: radius.control,
                      border: `1px solid ${color.ink}`,
                      background: color.ink,
                      color: color.onPrimary,
                      font: 'inherit',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <DownloadOutlined style={{ fontSize: 12 }} />
                    下载 .pptx
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
