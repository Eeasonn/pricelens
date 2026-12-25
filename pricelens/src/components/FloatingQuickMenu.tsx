// ============================================================
// 右侧悬浮入口（2026-12-12 F2 竖向双舱水银柱 + SVG Metaball 液态融合工具球）：
// · 看板态（传入 onAddReport）：38px 墨色竖向水银柱，贴靠右侧原轴线（0px 挤压主图，零页头/顶栏冗余按钮）：
//   1. 顶舱（蓝圆 +）：一键「加入报告」（静默脉冲不打断跨国连续浏览；悬停向左滑出「图+表」「仅表」快选）；
//   2. 中舱（📄 N，仅报告非空或有已存套组时生长出）：点击展开/收起零挤压「报告」浮卡或底部横向胶片轨；
//   3. 底舱（⋯）：保留原 SVG feGaussianBlur + feColorMatrix 液态向左扇形展开（纠错模式 / 优化反馈 / 补充数据）。
// · 独立态（未传 onAddReport，供单测或非看板页面复用）：维持原始 34px 单墨色液态球结构与行为。
// ============================================================
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { App, Button, Modal } from 'antd';
import {
  CheckOutlined,
  CloseOutlined,
  CodeOutlined,
  CopyOutlined,
  DatabaseOutlined,
  EditOutlined,
  EllipsisOutlined,
  FilePptOutlined,
  LoadingOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import { canAccessAdmin, canEditConfig, useRole } from '../access/role';
import { useAuthSession } from '../auth/session';
import { color, font, fontSize, radius, selectAccent, selectSoft, selectSoftInk, space } from '../theme/tokens';
import { buildDeckOutline, setBriefingOpen, toggleBriefingOpen, useBriefingStore } from '../briefing/store';
import { loadCapture, prepareBriefing } from '../surfaces/DashboardPanels';
import type { BriefingCaptureKind } from '../briefing/types';
import './FloatingQuickMenu.css';

type ActionId = 'fix' | 'dev' | 'data';

interface ContactInfo {
  id: 'dev' | 'data';
  modalTitle: string;
  roleLabel: string;
  name: string;
  empId: string;
  desc: string;
}

const CONTACTS: Record<'dev' | 'data', ContactInfo> = {
  dev: {
    id: 'dev',
    modalTitle: '功能优化与平台反馈',
    roleLabel: '平台开发',
    name: '周逸轩',
    empId: '00876281',
    desc: '需要优化交互体验、新增分析功能或反馈平台问题，可直接联系平台开发负责人。',
  },
  data: {
    id: 'data',
    modalTitle: '增加数据与补采需求',
    roleLabel: '价格获取专家',
    name: '安卓',
    empId: '60118213',
    desc: '需要扩充国家、电商平台、机型覆盖或补采缺失周次数据，可直接联系价格获取专家。',
  },
};

const ORB_ACTIONS: readonly {
  id: ActionId;
  x: number;
  y: number;
  icon: ReactNode;
}[] = [
  { id: 'fix', x: -28, y: -42, icon: <EditOutlined style={{ fontSize: 13 }} aria-hidden /> },
  { id: 'dev', x: -46, y: 0, icon: <CodeOutlined style={{ fontSize: 13 }} aria-hidden /> },
  { id: 'data', x: -28, y: 42, icon: <DatabaseOutlined style={{ fontSize: 13 }} aria-hidden /> },
];

const offsetStyle = (x: number, y: number): CSSProperties =>
  ({ '--mb-x': `${x}px`, '--mb-y': `${y}px` }) as CSSProperties;

export default function FloatingQuickMenu({
  fixMode,
  fixAvailable = true,
  onToggleFixMode,
  onAddReport,
  onUpdateEditingSlide,
  onSaveEditingAsNew,
  reportBusy = false,
  hasDetailTable,
  editingSlideIndex = null,
}: {
  fixMode: boolean;
  /** 摆位等无价格点视图下禁用纠错点选提示 */
  fixAvailable?: boolean;
  onToggleFixMode: () => void;
  /** 传入即启用 F2 竖向双舱水银柱（顶舱蓝「+」加入报告 + 中舱「📄 N」打开报告 + 底舱「⋯」液态工具球） */
  onAddReport?: (kind: BriefingCaptureKind) => void;
  /** 「调出修改」激活时顶舱蓝球切换为「✓」更新回原报告页 */
  onUpdateEditingSlide?: (kind?: BriefingCaptureKind) => void;
  /** 「调出修改」激活时悬停条提供「另存新页」 */
  onSaveEditingAsNew?: (kind?: BriefingCaptureKind) => void;
  reportBusy?: boolean;
  hasDetailTable?: boolean;
  editingSlideIndex?: number | null;
}) {
  const filterId = useId();
  const hostRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [addHover, setAddHover] = useState(false);
  const [contactKey, setContactKey] = useState<'dev' | 'data' | null>(null);
  const [pulsing, setPulsing] = useState(false);
  const { message } = App.useApp();
  const briefing = useBriefingStore();
  const session = useAuthSession();
  const f2Mode = typeof onAddReport === 'function';
  const isEditingSlide = editingSlideIndex != null;

  // F2 水银柱挂载在看板期间向 html/body 标记 data-f2-dock="active"，供窄视口（1024px–1320px）预留右侧滚动与手柄避让空间
  useEffect(() => {
    if (!f2Mode || typeof document === 'undefined') return undefined;
    document.documentElement.setAttribute('data-f2-dock', 'active');
    document.body.setAttribute('data-f2-dock', 'active');
    return () => {
      document.documentElement.removeAttribute('data-f2-dock');
      document.body.removeAttribute('data-f2-dock');
    };
  }, [f2Mode]);

  // 加入报告成功时触发 440ms 水银柱轻脉冲反馈（静默不弹窗打断）
  const prevAddedAtRef = useRef(briefing.lastAddedAt);
  useEffect(() => {
    if (!f2Mode) return undefined;
    if (briefing.lastAddedAt <= prevAddedAtRef.current) return undefined;
    prevAddedAtRef.current = briefing.lastAddedAt;
    setPulsing(true);
    const timer = window.setTimeout(() => setPulsing(false), 440);
    return () => window.clearTimeout(timer);
  }, [f2Mode, briefing.lastAddedAt]);

  // 角色取响应式来源（useRole 订阅会话变化）：菜单展开期间会话被改写，点「纠错模式」时用的是当前角色，
  // 不是上一次渲染时读到的 localStorage（2026-12-04 审计修复 D-06）
  const role = useRole();
  const canFix = canEditConfig(role) || (canAccessAdmin(role) && session?.mode === 'server');
  const fixEligible = canFix;
  // 若管理员已展开菜单期间会话被降级为 viewer，保持本轮展开内的按钮挂载以便点击给出明确无权限提示；收起或初始只读时不渲染
  const [hadFixOnOpen, setHadFixOnOpen] = useState(false);
  const showFixOrb = fixEligible || (open && hadFixOnOpen);
  const visibleActions = showFixOrb
    ? ORB_ACTIONS
    : [
        { id: 'dev' as const, x: -38, y: -26, icon: <CodeOutlined style={{ fontSize: 13 }} aria-hidden /> },
        { id: 'data' as const, x: -38, y: 26, icon: <DatabaseOutlined style={{ fontSize: 13 }} aria-hidden /> },
      ];

  const reportTotalPages = useMemo(
    () => (f2Mode ? buildDeckOutline(briefing.slides, briefing.autoCountryCover).length : 0),
    [f2Mode, briefing.slides, briefing.autoCountryCover],
  );
  const showReportSlot = f2Mode && (briefing.slides.length > 0 || briefing.decks.length > 0);

  // 点外部自动收起液态工具扇
  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (ev: PointerEvent): void => {
      if (hostRef.current && !hostRef.current.contains(ev.target as Node)) {
        setOpen(false);
        setHadFixOnOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const closeMenu = (): void => {
    if (hostRef.current?.matches(':focus-within')) triggerRef.current?.focus();
    setOpen(false);
    setHadFixOnOpen(false);
  };

  // 展开液态工具扇期间在 document 捕获阶段监听 Escape（即使鼠标失焦也能一键仅关闭工具扇，不误清图表刷选或退出纠错）
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      if (hostRef.current?.matches(':focus-within')) triggerRef.current?.focus();
      setOpen(false);
      setHadFixOnOpen(false);
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [open]);

  const handleAction = (id: ActionId): void => {
    closeMenu();
    if (id === 'fix') {
      if (!canFix) {
        message.info('业务访客无修改权限，可联系价格获取专家安卓（60118213）反馈异常');
        return;
      }
      // 已开启时任何视图下都能退出；标签「退出纠错模式」与真实状态一致（审计 D-07）
      if (fixMode) {
        onToggleFixMode();
        return;
      }
      if (!fixAvailable) {
        message.info('当前视图没有可点击的价格点，请切回折线趋势图后再开启纠错模式');
        return;
      }
      onToggleFixMode();
      return;
    }
    setContactKey(id);
  };

  const copyText = async (text: string, label: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      message.success(`已复制${label}：${text}`);
    } catch {
      message.info(`请手动复制：${text}`);
    }
  };

  const labelOf = (id: ActionId): string => {
    if (id === 'fix') return fixMode ? '退出纠错模式' : '纠错模式：点击图上价格点直达修复';
    if (id === 'dev') return '优化功能 · 联系平台开发 周逸轩 00876281';
    return '增加数据 · 联系价格获取专家 安卓 60118213';
  };

  const pillLabelOf = (id: ActionId): string => {
    if (id === 'fix') return fixMode ? '退出纠错' : '纠错模式';
    if (id === 'dev') return '优化反馈';
    return '补充数据';
  };

  const handleTriggerClick = (): void => {
    setOpen((v) => {
      const next = !v;
      setHadFixOnOpen(next && fixEligible);
      if (next && f2Mode && briefing.open) setBriefingOpen(false);
      return next;
    });
  };

  const prepareCapture = () => {
    setAddHover(true);
    void loadCapture().catch(() => undefined);
  };

  const handleReportAdd = (kind: BriefingCaptureKind): void => {
    if (!onAddReport || reportBusy) return;
    if (open) {
      setOpen(false);
      setHadFixOnOpen(false);
    }
    onAddReport(kind);
  };

  const handleEditingUpdate = (kind?: BriefingCaptureKind): void => {
    if (reportBusy) return;
    if (open) {
      setOpen(false);
      setHadFixOnOpen(false);
    }
    if (onUpdateEditingSlide) {
      onUpdateEditingSlide(kind);
      return;
    }
    onAddReport?.(kind ?? 'chart');
  };

  const handleEditingSaveAsNew = (kind?: BriefingCaptureKind): void => {
    if (reportBusy) return;
    if (open) {
      setOpen(false);
      setHadFixOnOpen(false);
    }
    if (onSaveEditingAsNew) {
      onSaveEditingAsNew(kind);
      return;
    }
    onAddReport?.(kind ?? 'chart');
  };

  const contact = contactKey ? CONTACTS[contactKey] : null;
  const triggerTitle = fixMode ? '纠错模式进行中 · 点击展开工具' : '快捷工具：纠错 / 联系开发 / 增加数据';

  const metaballCore = (
    <>
      <svg
        className="lpl-mb-shapes"
        width={f2Mode ? 106 : 96}
        height={f2Mode ? 152 : 140}
        viewBox={f2Mode ? '-72 -76 106 152' : '-72 -70 96 140'}
        aria-hidden="true"
      >
        <defs>
          <filter
            id={filterId}
            filterUnits="userSpaceOnUse"
            x="-72"
            y={f2Mode ? '-76' : '-70'}
            width={f2Mode ? '106' : '96'}
            height={f2Mode ? '152' : '140'}
          >
            <feGaussianBlur in="SourceAlpha" stdDeviation="4.8" result="blurred" />
            <feColorMatrix in="blurred" type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 24 -9" result="silhouette" />
            <feFlood className="lpl-mb-flood" result="ink" />
            <feComposite in="ink" in2="silhouette" operator="in" />
          </filter>
        </defs>
        <g filter={`url(#${filterId})`}>
          <circle cx="0" cy="0" r={f2Mode ? 16 : 17} />
          {visibleActions.map((a) => (
            <circle key={a.id} className="lpl-mb-move" style={offsetStyle(a.x, a.y)} cx="0" cy="0" r="15" />
          ))}
        </g>
      </svg>

      <button
        ref={triggerRef}
        type="button"
        className={f2Mode ? 'lpl-mb-btn lpl-mb-trigger lpl-f2-mb-trigger' : 'lpl-mb-btn lpl-mb-trigger'}
        data-testid="floating-quick-trigger"
        title={open ? undefined : triggerTitle}
        aria-label={open ? '收起快捷工具' : '展开快捷工具'}
        aria-controls={`${filterId}-actions`}
        aria-expanded={open}
        onClick={handleTriggerClick}
      >
        {f2Mode ? (
          <span className="lpl-f2-more-icon" aria-hidden="true">
            {open ? <CloseOutlined style={{ fontSize: 13 }} /> : <EllipsisOutlined style={{ fontSize: 16 }} />}
          </span>
        ) : (
          <span className="lpl-mb-plus" aria-hidden="true">
            <PlusOutlined style={{ fontSize: 14 }} />
          </span>
        )}
        {fixMode && <span className="lpl-mb-active-dot" aria-hidden="true" />}
        {f2Mode && (
          <span className="lpl-f2-tip" aria-hidden="true">
            {fixMode ? '纠错进行中 · 工具' : '更多工具'}
          </span>
        )}
      </button>

      <div
        id={`${filterId}-actions`}
        className="lpl-mb-actions"
        role="group"
        aria-label="快捷工具"
        aria-hidden={!open}
        onClick={(ev) => {
          if (ev.target === ev.currentTarget) closeMenu();
        }}
      >
        {visibleActions.map((a) => {
          const activeFix = a.id === 'fix' && fixMode;
          const actionLabel = labelOf(a.id);
          return (
            <button
              key={a.id}
              type="button"
              className="lpl-mb-btn lpl-mb-move lpl-mb-action"
              data-testid={`floating-quick-${a.id}`}
              style={{ ...offsetStyle(a.x, a.y), color: activeFix ? selectAccent : color.onPrimary }}
              title={actionLabel}
              aria-label={actionLabel}
              aria-pressed={a.id === 'fix' ? fixMode : undefined}
              disabled={!open}
              onClick={() => handleAction(a.id)}
            >
              {a.icon}
              {open && (
                <span className="lpl-mb-label" aria-hidden="true">
                  {pillLabelOf(a.id)}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </>
  );

  const dockNode = f2Mode ? (
    <div
      ref={hostRef}
      className="lpl-metaball-dock lpl-f2-dock"
      data-testid="floating-quick-menu"
      data-f2="true"
      data-open={open ? 'true' : 'false'}
      data-report-open={briefing.open ? 'true' : 'false'}
      data-fix-active={fixMode ? 'true' : 'false'}
      onKeyDown={(ev) => {
        if (open && ev.key === 'Escape') {
          ev.stopPropagation();
          closeMenu();
        }
      }}
    >
      <div className={pulsing ? 'lpl-f2-pillar lpl-f2-pulse' : 'lpl-f2-pillar'}>
        {/* 顶舱：常规态蓝色「+」加入报告；调出修改态蓝色「✓」直接更新回当前报告页（悬停滑出「更新图+表 / 另存新页」） */}
        <div
          className="lpl-f2-add-slot"
          onMouseEnter={prepareCapture}
          onMouseLeave={() => setAddHover(false)}
          onFocus={prepareCapture}
          onBlur={(ev) => {
            if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) {
              setAddHover(false);
            }
          }}
        >
          <button
            type="button"
            className="lpl-f2-slot lpl-f2-slot-blue"
            data-testid="briefing-collect-btn"
            aria-label={isEditingSlide ? `更新报告第 ${editingSlideIndex} 页` : '加入报告'}
            title={isEditingSlide ? `更新回报告第 ${editingSlideIndex} 页` : undefined}
            disabled={reportBusy}
            onClick={() => (isEditingSlide ? handleEditingUpdate() : handleReportAdd('chart'))}
          >
            {reportBusy ? (
              <LoadingOutlined style={{ fontSize: 14 }} />
            ) : isEditingSlide ? (
              <CheckOutlined style={{ fontSize: 15 }} />
            ) : (
              <PlusOutlined style={{ fontSize: 15 }} />
            )}
          </button>
          <div
            className="lpl-f2-add-bar"
            role="group"
            aria-label={isEditingSlide ? '更新或另存报告页' : '加入报告方式'}
            aria-hidden={!addHover || briefing.open || open}
          >
            {isEditingSlide ? (
              <>
                <button
                  type="button"
                  className="lpl-f2-add-primary"
                  tabIndex={addHover && !briefing.open && !open ? 0 : -1}
                  aria-hidden={!addHover || briefing.open || open}
                  disabled={reportBusy}
                  onClick={() => handleEditingUpdate()}
                >
                  {reportBusy ? '更新中…' : `更新第 ${editingSlideIndex} 页`}
                </button>
                <span className="lpl-f2-bar-sep" aria-hidden="true" />
                <button
                  type="button"
                  className="lpl-f2-add-chip"
                  data-testid="briefing-update-chart-table"
                  tabIndex={addHover && !briefing.open && !open ? 0 : -1}
                  aria-hidden={!addHover || briefing.open || open}
                  aria-label={`更新报告第 ${editingSlideIndex} 页（图+明细表）`}
                  title={hasDetailTable === false ? '当前视图暂无价格明细表' : undefined}
                  disabled={reportBusy || hasDetailTable === false}
                  onClick={() => handleEditingUpdate('chart_table')}
                >
                  更新图+表
                </button>
                <button
                  type="button"
                  className="lpl-f2-add-chip"
                  data-testid="briefing-save-as-new"
                  tabIndex={addHover && !briefing.open && !open ? 0 : -1}
                  aria-hidden={!addHover || briefing.open || open}
                  aria-label="另存为报告新页"
                  disabled={reportBusy}
                  onClick={() => handleEditingSaveAsNew()}
                >
                  另存新页
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="lpl-f2-add-primary"
                  tabIndex={addHover && !briefing.open && !open ? 0 : -1}
                  aria-hidden={!addHover || briefing.open || open}
                  disabled={reportBusy}
                  onClick={() => handleReportAdd('chart')}
                >
                  {reportBusy ? '采集中…' : '加入报告'}
                </button>
                {Boolean(hasDetailTable) && (
                  <>
                    <span className="lpl-f2-bar-sep" aria-hidden="true" />
                    <button
                      type="button"
                      className="lpl-f2-add-chip"
                      data-testid="briefing-collect-chart-table"
                      tabIndex={addHover && !briefing.open && !open ? 0 : -1}
                      aria-hidden={!addHover || briefing.open || open}
                      aria-label="加入报告（图+明细表）"
                      disabled={reportBusy}
                      onClick={() => handleReportAdd('chart_table')}
                    >
                      图+表
                    </button>
                    <button
                      type="button"
                      className="lpl-f2-add-chip"
                      data-testid="briefing-collect-table"
                      tabIndex={addHover && !briefing.open && !open ? 0 : -1}
                      aria-hidden={!addHover || briefing.open || open}
                      aria-label="加入报告（仅明细表）"
                      disabled={reportBusy}
                      onClick={() => handleReportAdd('table')}
                    >
                      仅表
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        </div>

        {/* 中舱：报告页数徽章（仅报告非空或已有保存套组时生长出来；0 项态保持双舱极简） */}
        {showReportSlot && (
          <>
            <span className="lpl-f2-hsep" aria-hidden="true" />
            <button
              type="button"
              className={briefing.open ? 'lpl-f2-slot lpl-f2-slot-active' : 'lpl-f2-slot'}
              data-testid="report-pillar-open"
              onMouseEnter={prepareBriefing}
              onFocus={prepareBriefing}
              aria-label="打开报告"
              aria-pressed={briefing.open}
              onClick={() => {
                if (open) {
                  setOpen(false);
                  setHadFixOnOpen(false);
                }
                toggleBriefingOpen();
              }}
            >
              <FilePptOutlined style={{ fontSize: 14 }} aria-hidden />
              {briefing.slides.length > 0 && (
                <span
                  data-testid="report-pillar-count"
                  className="lpl-f2-cnt-tag tnum"
                  style={{ fontFamily: font.family, fontVariantNumeric: 'tabular-nums' }}
                >
                  {briefing.slides.length}
                </span>
              )}
              <span className="lpl-f2-tip" aria-hidden="true">
                {briefing.open
                  ? '收起报告'
                  : briefing.slides.length > 0
                    ? `打开报告（${briefing.slides.length} 项 · ${reportTotalPages} 页）`
                    : `打开报告（${briefing.decks.length} 套已存）`}
              </span>
            </button>
          </>
        )}

        <span className="lpl-f2-hsep" aria-hidden="true" />

        {/* 底舱：原液态融合快捷工具球 */}
        <div className="lpl-f2-mb-anchor">{metaballCore}</div>
      </div>
    </div>
  ) : (
    <div
      ref={hostRef}
      className="lpl-metaball-dock"
      data-testid="floating-quick-menu"
      data-open={open ? 'true' : 'false'}
      data-fix-active={fixMode ? 'true' : 'false'}
      onKeyDown={(ev) => {
        if (open && ev.key === 'Escape') {
          ev.stopPropagation();
          closeMenu();
        }
      }}
    >
      {metaballCore}
    </div>
  );

  return (
    <>
      {typeof document !== 'undefined' && document.body ? createPortal(dockNode, document.body) : dockNode}

      <Modal
        open={contact != null}
        title={contact?.modalTitle}
        width={400}
        footer={null}
        onCancel={() => setContactKey(null)}
        destroyOnHidden
      >
        {contact && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: space.md, paddingTop: space.xs }}>
            <p style={{ margin: 0, fontSize: fontSize.bodySm, color: color.body, lineHeight: '20px' }}>{contact.desc}</p>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: space.md,
                padding: `${space.md}px ${space.base}px`,
                borderRadius: radius.card,
                background: color.canvasSoft,
                border: `1px solid ${color.hairline}`,
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ fontSize: fontSize.caption, color: color.mute }}>{contact.roleLabel}</span>
                <span style={{ fontSize: 15, fontWeight: 600, color: color.ink }}>
                  {contact.name}
                  <span
                    className="tnum"
                    style={{
                      marginLeft: 8,
                      fontSize: fontSize.bodySm,
                      fontWeight: 500,
                      padding: '1px 7px',
                      borderRadius: radius.pill,
                      background: selectSoft,
                      color: selectSoftInk,
                    }}
                  >
                    {contact.empId}
                  </span>
                </span>
              </div>
              <Button
                size="small"
                type="primary"
                icon={<CopyOutlined />}
                onClick={() => void copyText(`${contact.name} ${contact.empId}`, '联系人')}
              >
                复制
              </Button>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: space.sm }}>
              <Button size="small" onClick={() => void copyText(contact.empId, '工号')}>
                仅复制工号
              </Button>
              <Button size="small" onClick={() => setContactKey(null)}>
                关闭
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
