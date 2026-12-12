// ============================================================
// 右侧悬浮快捷球（SVG Metaball 液态融合菜单，2026-12-03 Eason）：
// 位于看板右侧边缘垂直居中，不占图表卡片横向宽度（1440px 下分图维持一排 3 卡）。
// 点击主球（+）液态向左扇形展开 3 枚操作球：
//  1. 纠错模式（点击图上任意价格点直跳「数据管理 → 价格明细」修复）
//  2. 优化功能 → 联系平台开发 周逸轩 00876281（弹窗卡片 + 一键复制）
//  3. 增加数据 → 联系价格获取专家 安卓 60118213（弹窗卡片 + 一键复制）
// ============================================================
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { App, Button, Modal } from 'antd';
import { CodeOutlined, CopyOutlined, DatabaseOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import { canAccessAdmin, canEditConfig, useRole } from '../access/role';
import { useAuthSession } from '../auth/session';
import { useFilters } from '../state/FiltersContext';
import { color, fontSize, radius, selectAccent, selectSoft, selectSoftInk, space } from '../theme/tokens';
import { useBriefingStore } from '../briefing/store';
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
}: {
  fixMode: boolean;
  /** 摆位等无价格点视图下禁用纠错点选提示 */
  fixAvailable?: boolean;
  onToggleFixMode: () => void;
}) {
  const filterId = useId();
  const hostRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [contactKey, setContactKey] = useState<'dev' | 'data' | null>(null);
  const { message } = App.useApp();
  const { state } = useFilters();
  const briefing = useBriefingStore();
  const session = useAuthSession();
  // 角色取响应式来源（useRole 订阅会话变化）：菜单展开期间会话被改写，点「纠错模式」时用的是当前角色，
  // 不是上一次渲染时读到的 localStorage（2026-12-04 审计修复 D-06）
  const role = useRole();
  const canFix = canEditConfig(role) || (canAccessAdmin(role) && session?.mode === 'server');
  const inPlacement = state.viewMode === 'columns' && state.columns.layout === 'placement';
  const fixEligible = canFix && !inPlacement;
  // 若管理员已展开菜单期间会话被降级为 viewer，保持本轮展开内的按钮挂载以便点击给出明确无权限提示；收起或初始只读时不渲染
  const [hadFixOnOpen, setHadFixOnOpen] = useState(false);
  const showFixOrb = fixEligible || (open && hadFixOnOpen);
  const visibleActions = showFixOrb
    ? ORB_ACTIONS
    : [
        { id: 'dev' as const, x: -38, y: -26, icon: <CodeOutlined style={{ fontSize: 13 }} aria-hidden /> },
        { id: 'data' as const, x: -38, y: 26, icon: <DatabaseOutlined style={{ fontSize: 13 }} aria-hidden /> },
      ];

  // 点外部自动收起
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

  const contact = contactKey ? CONTACTS[contactKey] : null;

  const triggerTitle = fixMode ? '纠错模式进行中 · 点击展开工具' : '快捷工具：纠错 / 联系开发 / 增加数据';
  const dockNode = (
    <div
      ref={hostRef}
      className="lpl-metaball-dock"
      data-testid="floating-quick-menu"
      data-open={open ? 'true' : 'false'}
      data-fix-active={fixMode ? 'true' : 'false'}
      style={briefing.open ? { right: 364 } : undefined}
      onKeyDown={(ev) => {
        if (open && ev.key === 'Escape') {
          ev.stopPropagation();
          closeMenu();
        }
      }}
    >
      <svg className="lpl-mb-shapes" width="96" height="140" viewBox="-72 -70 96 140" aria-hidden="true">
        <defs>
          <filter id={filterId} filterUnits="userSpaceOnUse" x="-72" y="-70" width="96" height="140">
            <feGaussianBlur in="SourceAlpha" stdDeviation="4.8" result="blurred" />
            <feColorMatrix in="blurred" type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 24 -9" result="silhouette" />
            <feFlood className="lpl-mb-flood" result="ink" />
            <feComposite in="ink" in2="silhouette" operator="in" />
          </filter>
        </defs>
        <g filter={`url(#${filterId})`}>
          <circle cx="0" cy="0" r="17" />
          {visibleActions.map((a) => (
            <circle key={a.id} className="lpl-mb-move" style={offsetStyle(a.x, a.y)} cx="0" cy="0" r="15" />
          ))}
        </g>
      </svg>

      <button
        ref={triggerRef}
        type="button"
        className="lpl-mb-btn lpl-mb-trigger"
        data-testid="floating-quick-trigger"
        title={open ? undefined : triggerTitle}
        aria-label={open ? '收起快捷工具' : '展开快捷工具'}
        aria-controls={`${filterId}-actions`}
        aria-expanded={open}
        onClick={() =>
          setOpen((v) => {
            const next = !v;
            setHadFixOnOpen(next && fixEligible);
            return next;
          })
        }
      >
        <span className="lpl-mb-plus" aria-hidden="true">
          <PlusOutlined style={{ fontSize: 14 }} />
        </span>
        {fixMode && <span className="lpl-mb-active-dot" aria-hidden="true" />}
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
