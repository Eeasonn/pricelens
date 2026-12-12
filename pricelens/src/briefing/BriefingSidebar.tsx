// ============================================================
// S1 右侧常驻可折叠「简报篮」侧边栏：
// · 展开态 312px 贴靠看板右侧（sticky，不遮挡主画布）；折叠态收成 36px 极简右侧竖标；
// · 自动按国家分章（与 W49 封面页一一对应），支持原地修改 PPT 标题、上下换序、删除、清空；
// · 每页支持「调出修改」：还原完整筛选与视图配方到看板，改完点上方蓝条「保存更新回简报」；
// · 支持保存 / 载入可复用简报套组（上限 10 套）、16:9 W49 逐页预览、以及零依赖一键导出 .pptx。
// ============================================================
import { useMemo, useState } from 'react';
import { App, Checkbox, Input, Popconfirm, Popover, Tooltip } from 'antd';
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  DoubleLeftOutlined,
  DoubleRightOutlined,
  DownloadOutlined,
  EditOutlined,
  EyeOutlined,
  FilePptOutlined,
  FolderOpenOutlined,
  TableOutlined,
} from '@ant-design/icons';
import { color, font, radius, selectAccent, selectAccentFaint, selectSoft, selectSoftInk, shadow } from '../theme/tokens';
import {
  BRIEFING_DECK_CAP,
  buildDeckOutline,
  clearBriefingSlides,
  deleteBriefingDeck,
  loadBriefingDeck,
  moveBriefingSlide,
  removeBriefingSlide,
  saveBriefingDeck,
  setAutoCountryCover,
  setBriefingOpen,
  updateBriefingSlide,
  useBriefingStore,
} from './store';
import { downloadW49Pptx } from './pptxExport';
import BriefingPreviewModal from './BriefingPreviewModal';
import type { BriefingSlide } from './types';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;

export default function BriefingSidebar({
  onReEditSlide,
}: {
  onReEditSlide: (slide: BriefingSlide) => void;
}) {
  const store = useBriefingStore();
  const { message } = App.useApp();
  const [previewOpen, setPreviewOpen] = useState(false);
  const [decksOpen, setDecksOpen] = useState(false);
  const [deckName, setDeckName] = useState('');
  const [editingTitleId, setEditingTitleId] = useState<string | null>(null);
  const [editingTitleVal, setEditingTitleVal] = useState('');

  const outline = useMemo(
    () => buildDeckOutline(store.slides, store.autoCountryCover),
    [store.slides, store.autoCountryCover],
  );
  const coverCount = useMemo(() => outline.filter((x) => x.kind === 'cover').length, [outline]);

  // 全新空态且未主动打开时不占任何横向像素（顶部页头「简报篮」按钮和「+ 收藏到简报」可随时唤出）
  if (!store.open && !store.docked && store.slides.length === 0) {
    return null;
  }

  const handleExport = (): void => {
    if (store.slides.length === 0) return;
    try {
      const { filename, pageCount } = downloadW49Pptx(store.slides, store.autoCountryCover);
      message.success(`已导出 ${pageCount} 页 PPTX：${filename}`);
    } catch {
      message.error('导出 PPTX 失败，请重试');
    }
  };

  const handleSaveDeck = (): void => {
    const res = saveBriefingDeck(deckName);
    if (!res.ok) {
      message.warning(res.message);
      return;
    }
    setDeckName('');
    message.success(`${res.updated ? '已更新简报套组' : '已保存简报套组'}「${res.deck.name}」`);
  };

  const startTitleEdit = (s: BriefingSlide): void => {
    setEditingTitleId(s.id);
    setEditingTitleVal(s.title);
  };
  const commitTitleEdit = (s: BriefingSlide): void => {
    const next = editingTitleVal.trim();
    setEditingTitleId(null);
    if (next && next !== s.title) updateBriefingSlide(s.id, { title: next });
  };

  // S1 折叠态：右侧 36px 极简竖条
  if (!store.open) {
    return (
      <aside
        data-testid="briefing-sidebar-collapsed"
        aria-label="简报篮已折叠"
        style={{
          position: 'sticky',
          top: 12,
          alignSelf: 'flex-start',
          flexShrink: 0,
          width: 36,
        }}
      >
        <Tooltip title={`展开简报篮（已收藏 ${store.slides.length} 项 · 共 ${outline.length} 页 PPT）`} placement="left">
          <button
            type="button"
            data-testid="briefing-collapsed-tab"
            aria-label="展开简报篮"
            onClick={() => setBriefingOpen(true)}
            style={{
              width: 36,
              padding: '12px 0',
              borderRadius: radius.card,
              border: `1px solid ${store.slides.length > 0 ? selectAccentFaint : color.hairline}`,
              background: color.canvas,
              boxShadow: shadow.l1,
              cursor: 'pointer',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 8,
              color: color.ink,
              font: 'inherit',
            }}
          >
            <DoubleLeftOutlined style={{ fontSize: 11, color: color.mute }} />
            <FilePptOutlined style={{ fontSize: 14, color: store.slides.length > 0 ? selectAccent : color.body }} />
            <span
              style={{
                writingMode: 'vertical-rl',
                fontSize: 12,
                fontWeight: 600,
                letterSpacing: '0.12em',
                color: color.ink,
              }}
            >
              简报篮
            </span>
            {store.slides.length > 0 && (
              <span
                className="tnum"
                style={{
                  ...NUM,
                  minWidth: 20,
                  height: 18,
                  padding: '0 4px',
                  borderRadius: radius.pill,
                  background: selectSoft,
                  color: selectSoftInk,
                  fontSize: 11,
                  fontWeight: 600,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {store.slides.length}
              </span>
            )}
          </button>
        </Tooltip>
      </aside>
    );
  }

  // S1 展开态：右侧 312px 贴靠侧边栏
  return (
    <>
      <aside
        data-testid="briefing-sidebar"
        aria-label="简报篮"
        style={{
          position: 'sticky',
          top: 12,
          alignSelf: 'flex-start',
          flexShrink: 0,
          width: 312,
          maxHeight: 'calc(100vh - 140px)',
          background: color.canvas,
          borderRadius: radius.card,
          border: `1px solid ${color.hairline}`,
          boxShadow: shadow.l1,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxSizing: 'border-box',
        }}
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
          <span style={{ fontSize: 13, fontWeight: 600, color: color.ink }}>简报篮</span>
          <span className="tnum" data-testid="briefing-page-summary" style={{ ...NUM, fontSize: 11, color: color.mute }}>
            {store.slides.length} 项 · {outline.length} 页
          </span>
          <span style={{ flex: 1 }} />
          <Popover
            trigger="click"
            placement="bottomRight"
            open={decksOpen}
            onOpenChange={setDecksOpen}
            styles={{ body: { padding: 10, width: 268 } }}
            content={(
              <div data-testid="briefing-decks-popover" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5, color: color.body }}>
                  <span style={{ fontWeight: 600, color: color.ink }}>已存简报套组</span>
                  <span className="tnum" style={{ ...NUM, color: color.mute }}>{store.decks.length}/{BRIEFING_DECK_CAP}</span>
                </div>
                {store.slides.length > 0 && (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <Input
                      size="small"
                      placeholder="输入套组名（如 W49三国家汇报）"
                      maxLength={32}
                      value={deckName}
                      onChange={(e) => setDeckName(e.target.value)}
                      onPressEnter={handleSaveDeck}
                    />
                    <button
                      type="button"
                      data-testid="briefing-save-deck-btn"
                      onClick={handleSaveDeck}
                      style={{
                        height: 24,
                        padding: '0 8px',
                        borderRadius: 5,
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
                  </div>
                )}
                {store.decks.length === 0 ? (
                  <div style={{ fontSize: 11.5, color: color.mute, padding: '8px 0', textAlign: 'center' }}>
                    暂无已保存套组
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 200, overflowY: 'auto' }}>
                    {store.decks.map((d) => (
                      <div
                        key={d.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '5px 7px',
                          borderRadius: 6,
                          border: `1px solid ${color.hairline}`,
                          background: color.canvasSoft,
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            loadBriefingDeck(d.id);
                            setDecksOpen(false);
                            message.success(`已载入简报套组「${d.name}」`);
                          }}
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
                          <span className="lpl-ellipsis" style={{ fontSize: 12, fontWeight: 500, color: color.ink }}>{d.name}</span>
                          <span className="tnum" style={{ ...NUM, fontSize: 10.5, color: color.mute }}>{d.slides.length} 项收藏</span>
                        </button>
                        <button
                          type="button"
                          aria-label={`删除套组 ${d.name}`}
                          onClick={() => deleteBriefingDeck(d.id)}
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
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          >
            <Tooltip title="保存或载入已编排的简报套组">
              <button
                type="button"
                data-testid="briefing-decks-btn"
                aria-label="简报套组"
                style={{
                  height: 22,
                  padding: '0 6px',
                  borderRadius: 5,
                  border: `1px solid ${color.hairline}`,
                  background: color.canvas,
                  color: color.body,
                  font: 'inherit',
                  fontSize: 11,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                }}
              >
                <FolderOpenOutlined style={{ fontSize: 11 }} />
                <span>套组</span>
              </button>
            </Tooltip>
          </Popover>
          {store.slides.length > 0 && (
            <Popconfirm
              title={`清空全部 ${store.slides.length} 项收藏？`}
              okText="清空"
              cancelText="取消"
              okButtonProps={{ danger: true, size: 'small' }}
              cancelButtonProps={{ size: 'small' }}
              onConfirm={() => {
                clearBriefingSlides();
                message.info('已清空简报篮');
              }}
            >
              <Tooltip title="清空简报篮">
                <button
                  type="button"
                  data-testid="briefing-clear-btn"
                  aria-label="清空简报篮"
                  style={{
                    width: 22,
                    height: 22,
                    padding: 0,
                    borderRadius: 5,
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
          )}
          <Tooltip title="收起侧边栏">
            <button
              type="button"
              data-testid="briefing-collapse-btn"
              aria-label="收起简报篮"
              onClick={() => setBriefingOpen(false)}
              style={{
                width: 22,
                height: 22,
                padding: 0,
                borderRadius: 5,
                border: 'none',
                background: 'transparent',
                color: color.mute,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <DoubleRightOutlined style={{ fontSize: 11 }} />
            </button>
          </Tooltip>
        </div>

        {/* 选项条：W49 自动国家封面页 */}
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

        {/* 中部可滚动页卡列表 */}
        <div
          data-testid="briefing-slide-list"
          className="lpl-tier-scroll"
          style={{
            flex: '1 1 auto',
            minHeight: 160,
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
                borderRadius: 8,
                border: `1px dashed ${color.hairlineStrong}`,
                background: color.canvasSoft,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                color: color.body,
                fontSize: 11.5,
                lineHeight: 1.55,
              }}
            >
              <div style={{ fontWeight: 600, color: color.ink, fontSize: 12 }}>快速编排 W49 同款监测 PPT</div>
              <div>1. 在左侧调好摆位、产品组或品牌走势，点右上角「+ 收藏到简报」。</div>
              <div>2. 跨国/跨产业连续收藏，系统自动按国家归组并插入封面页。</div>
              <div>3. 每页可随时点「调出修改」回到看板重调，一键导出标准 `.pptx`。</div>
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
                        borderRadius: 6,
                        background: '#f4f6fa',
                        border: '1px solid #e4e9f2',
                        fontSize: 11,
                        color: '#3f516c',
                        fontWeight: 600,
                      }}
                    >
                      <span
                        style={{
                          fontSize: 10,
                          padding: '0 4px',
                          borderRadius: 3,
                          background: '#dce8fc',
                          color: selectSoftInk,
                          fontWeight: 600,
                        }}
                      >
                        封面
                      </span>
                      <span className="lpl-ellipsis">{s.countryName}各产业价格监测 · {s.weekLabel}</span>
                    </div>
                  )}

                  <div
                    data-testid="briefing-slide-item"
                    data-editing={isEditingThis ? 'true' : undefined}
                    style={{
                      borderRadius: 8,
                      border: `1.5px solid ${isEditingThis ? selectAccent : color.hairline}`,
                      background: isEditingThis ? '#f5f9ff' : color.canvas,
                      padding: 8,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      boxSizing: 'border-box',
                    }}
                  >
                    {/* 缩略预览 + 序号/形态徽标 */}
                    <div
                      style={{
                        position: 'relative',
                        width: '100%',
                        aspectRatio: '16 / 9',
                        borderRadius: 5,
                        border: `1px solid ${color.hairline}`,
                        background: '#ffffff',
                        overflow: 'hidden',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      {s.captureKind === 'table' || !s.imageDataUrl ? (
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, color: color.mute }}>
                          <TableOutlined style={{ fontSize: 18, color: selectAccent }} />
                          <span style={{ fontSize: 11 }}>
                            {s.table ? `原生价格明细表（${s.table.totalRows} 行）` : '待刷新截图'}
                          </span>
                        </div>
                      ) : (
                        <img
                          src={s.imageDataUrl}
                          alt={s.title}
                          style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
                        />
                      )}
                      <span
                        className="tnum"
                        style={{
                          ...NUM,
                          position: 'absolute',
                          left: 5,
                          top: 5,
                          padding: '0 5px',
                          height: 17,
                          lineHeight: '17px',
                          borderRadius: 4,
                          background: 'rgba(13, 13, 18, 0.72)',
                          color: '#ffffff',
                          fontSize: 10,
                          fontWeight: 600,
                        }}
                      >
                        #{idx + 1}
                      </span>
                      <span
                        style={{
                          position: 'absolute',
                          right: 5,
                          top: 5,
                          padding: '0 5px',
                          height: 17,
                          lineHeight: '17px',
                          borderRadius: 4,
                          background: s.captureKind === 'chart_table' ? selectSoft : 'rgba(255,255,255,0.92)',
                          border: `1px solid ${s.captureKind === 'chart_table' ? selectAccentFaint : color.hairline}`,
                          color: s.captureKind === 'chart_table' ? selectSoftInk : color.body,
                          fontSize: 10,
                          fontWeight: 500,
                        }}
                      >
                        {s.captureKind === 'chart_table' ? '图 + 表' : s.captureKind === 'table' ? '仅明细表' : s.viewTag}
                      </span>
                    </div>

                    {/* PPT 页顶标题（点击可原地修改） */}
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
                          if (e.key === 'Escape') setEditingTitleId(null);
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
                          lineHeight: 1.35,
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: 4,
                        }}
                      >
                        <span style={{ flex: 1, minWidth: 0, wordBreak: 'break-word' }}>{s.title}</span>
                        <EditOutlined style={{ fontSize: 10, color: color.mute, marginTop: 3, flexShrink: 0 }} />
                      </button>
                    )}

                    {/* 元数据与操作行 */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                      <span className="tnum lpl-ellipsis" style={{ ...NUM, fontSize: 10.5, color: color.mute, minWidth: 0 }}>
                        {s.countryName} · {s.weekLabel} · {s.currencyLabel}
                      </span>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0 }}>
                        <button
                          type="button"
                          data-testid="briefing-slide-reedit"
                          onClick={() => onReEditSlide(s)}
                          style={{
                            height: 22,
                            padding: '0 7px',
                            borderRadius: 5,
                            border: `1px solid ${isEditingThis ? selectAccent : '#d6e6ff'}`,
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
                        <button
                          type="button"
                          aria-label="上移此页"
                          disabled={idx === 0}
                          onClick={() => moveBriefingSlide(s.id, -1)}
                          style={{
                            width: 20,
                            height: 22,
                            padding: 0,
                            border: 'none',
                            borderRadius: 4,
                            background: 'transparent',
                            color: idx === 0 ? color.hairlineStrong : color.mute,
                            cursor: idx === 0 ? 'not-allowed' : 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <ArrowUpOutlined style={{ fontSize: 10 }} />
                        </button>
                        <button
                          type="button"
                          aria-label="下移此页"
                          disabled={idx === store.slides.length - 1}
                          onClick={() => moveBriefingSlide(s.id, 1)}
                          style={{
                            width: 20,
                            height: 22,
                            padding: 0,
                            border: 'none',
                            borderRadius: 4,
                            background: 'transparent',
                            color: idx === store.slides.length - 1 ? color.hairlineStrong : color.mute,
                            cursor: idx === store.slides.length - 1 ? 'not-allowed' : 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <ArrowDownOutlined style={{ fontSize: 10 }} />
                        </button>
                        <button
                          type="button"
                          aria-label={`删除简报页 ${s.title}`}
                          data-testid="briefing-slide-delete"
                          onClick={() => removeBriefingSlide(s.id)}
                          style={{
                            width: 20,
                            height: 22,
                            padding: 0,
                            border: 'none',
                            borderRadius: 4,
                            background: 'transparent',
                            color: color.mute,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <DeleteOutlined style={{ fontSize: 10 }} />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* 底部操作条：预览 PPT + 导出 PPTX */}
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
            disabled={store.slides.length === 0}
            onClick={() => setPreviewOpen(true)}
            style={{
              flex: '0 0 auto',
              height: 30,
              padding: '0 11px',
              borderRadius: radius.control,
              border: `1px solid ${color.hairlineStrong}`,
              background: color.canvas,
              color: store.slides.length > 0 ? color.ink : color.mute,
              font: 'inherit',
              fontSize: 12,
              fontWeight: 500,
              cursor: store.slides.length > 0 ? 'pointer' : 'not-allowed',
              opacity: store.slides.length > 0 ? 1 : 0.55,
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
            disabled={store.slides.length === 0}
            onClick={handleExport}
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
              cursor: store.slides.length > 0 ? 'pointer' : 'not-allowed',
              opacity: store.slides.length > 0 ? 1 : 0.45,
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
      </aside>

      <BriefingPreviewModal
        open={previewOpen}
        slides={store.slides}
        autoCountryCover={store.autoCountryCover}
        onClose={() => setPreviewOpen(false)}
        onDownload={handleExport}
      />
    </>
  );
}
