// ============================================================
// 数据管理台共享小件（2026-12-02 风格整改，Eason）：
//  · 字号只有 12（正文）/ 13（标题、600）/ 11（说明），不再出现 14 以上的正文
//    （此前 antd 默认 14px 与手写 16px 混用，是管理台与主界面拉不齐的主因之一）。
//  · 所有可见数字 = 界面字体 + tabular-nums（tnum）；不再使用等宽字体——
//    weekLabel（2026W48）是可见内容，行ID / 备份编号等 IT 键值不作为列内容展示
//    （去掉或放悬停）。monoStyle 因此重定义为非等宽的 tnum 样式（保留导出名）。
//  · 国家一律显示中文名（countryNameOf / countryOptions）。
//  · antd 控件统一 size="small"，页面内容包 AdminProvider（= filterBarTheme，
//    与主界面筛选条同一套控件主题），对齐控件高 24 / 字号 13 / 选中浅蓝。
// 全部取 tokens；ExtLink 上移共享组件并保留兼容导出，行内编辑共用 IME/Enter/blur 守卫。
// 决策见 DESIGN.md「Data admin console」与 .impeccable/surfaces/admin-*.md。
// ============================================================
import { useId, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { Button, ConfigProvider, Input, Popconfirm } from 'antd';
import { EditOutlined } from '@ant-design/icons';
import { dimRegion } from '../../data';
import { filterBarTheme } from '../../components/FilterBar';
import { consumeImeKeyboardEvent, useInlineEditGuard } from '../../components/editGuard';
import { discardPendingText, pendingText } from '../../components/dirtyCopy';
import { color, font, radius, selectAccent, selectSoft, selectSoftInk, shadow, space } from '../../theme/tokens';
import { ROLE_LABELS, type AccessRole } from '../../access/role';

export { default as ExtLink } from '../../components/ExtLink';

export const cardStyle: CSSProperties = {
  background: color.canvas,
  borderRadius: radius.card,
  boxShadow: shadow.l1,
  padding: space.base,
  minWidth: 0,
};

/** 侧栏角标实时刷新事件（价格明细裁决 / 竞品对标配对变动时触发） */
export const ADMIN_BADGE_EVENT = 'lpl:admin-badges';
export interface AdminBadgePatch {
  priceSpread?: number | null;
  benchUnpaired?: number | null;
  refresh?: boolean;
}
export type AdminBadgeDetail = AdminBadgePatch;
export type AdminBadgeCounts = Pick<AdminBadgePatch, 'priceSpread' | 'benchUnpaired'>;
export function emitAdminBadges(patch: AdminBadgePatch): void {
  try {
    window.dispatchEvent(new CustomEvent<AdminBadgePatch>(ADMIN_BADGE_EVENT, { detail: patch }));
  } catch {
    /* 非浏览器测试环境忽略 */
  }
}

/** 价格表数值显示：整数去掉 .0 并加千分位，美元带 $（编辑态仍取原始值） */
export function formatTablePrice(raw: string | undefined, opts: { usd?: boolean } = {}): string {
  const s = (raw ?? '').trim();
  if (!s) return '';
  const n = Number(s);
  if (!Number.isFinite(n)) return s;
  const rounded = Math.round(n);
  const txt = Math.abs(n - rounded) < 0.005 ? rounded.toLocaleString('en-US') : n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return opts.usd ? `$${txt}` : txt;
}

/** 汇率统一显示精度：去尾部多余 0，最多保留 4 位小数 */
export function formatTableFx(raw: string | undefined): string {
  const s = (raw ?? '').trim();
  if (!s) return '';
  const n = Number(s);
  if (!Number.isFinite(n)) return s;
  return n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 4 });
}

/** 管理台无外层卡片的平铺页头（一行：标题 13/600 + 统计 12/mute + 右侧动作） */
export function AdminPageHeader({
  title,
  meta,
  extra,
}: {
  title: ReactNode;
  meta?: ReactNode;
  extra?: ReactNode;
}) {
  return (
    <header className="lpl-admin-phead">
      <div className="lpl-admin-phead-left">
        <h1 className="lpl-admin-phead-title">{title}</h1>
        {meta && <span className="lpl-admin-phead-meta tnum">{meta}</span>}
      </div>
      {extra && <div className="lpl-admin-phead-right">{extra}</div>}
    </header>
  );
}

/** 默认只读纯文本单元格：双击或点悬停 ✎ 进入编辑，共享守卫处理失焦/回车、Esc、IME/229 与重复提交；新建行可直接处于编辑态 */
export function ReadOnlyEditCell({
  value,
  canEdit,
  ariaLabel,
  placeholder = '',
  emptyText = '未设置',
  bold = false,
  tnum = false,
  title,
  initialEditing = false,
  onChange,
  renderEditor,
}: {
  value: string;
  canEdit: boolean;
  ariaLabel: string;
  placeholder?: string;
  emptyText?: string;
  bold?: boolean;
  tnum?: boolean;
  title?: string;
  initialEditing?: boolean;
  onChange: (next: string) => void;
  renderEditor?: (opts: {
    value: string;
    setValue: (next: string) => void;
    commitNow: (next?: string, event?: Parameters<typeof consumeImeKeyboardEvent>[0]) => void;
    cancel: () => void;
    autoFocus: boolean;
    ariaLabel: string;
    placeholder: string;
  }) => ReactNode;
}) {
  const [editing, setEditing] = useState(initialEditing);
  const [draftVal, setDraftVal] = useState(value);
  const activeEditRef = useRef(initialEditing);
  const skipInitialCommitRef = useRef(false);
  const editGuard = useInlineEditGuard();

  const start = (): void => {
    if (!canEdit) return;
    editGuard.start();
    activeEditRef.current = true;
    skipInitialCommitRef.current = false;
    setDraftVal(value);
    setEditing(true);
  };

  const commit = (override?: string): void => {
    if (!activeEditRef.current) return;
    activeEditRef.current = false;
    const finalVal = override ?? draftVal;
    setEditing(false);
    if (finalVal !== value) onChange(finalVal);
  };

  const cancel = (): void => {
    activeEditRef.current = false;
    if (initialEditing) skipInitialCommitRef.current = true;
    setDraftVal(value);
    setEditing(false);
  };

  if (canEdit && (editing || initialEditing)) {
    const curVal = initialEditing ? value : draftVal;
    if (renderEditor) {
      return renderEditor({
        value: curVal,
        setValue: (next) => {
          skipInitialCommitRef.current = false;
          setDraftVal(next);
          if (initialEditing) onChange(next);
        },
        commitNow: (override, event) => {
          if (event?.key === 'Enter' && consumeImeKeyboardEvent(event)) return;
          if (event?.key === 'Enter') event.preventDefault();
          if (initialEditing) {
            if (skipInitialCommitRef.current) {
              skipInitialCommitRef.current = false;
              return;
            }
            const finalVal = override ?? curVal;
            if (finalVal !== value) onChange(finalVal);
          } else {
            editGuard.submit(() => commit(override ?? curVal));
          }
        },
        cancel: () => {
          editGuard.cancel();
          cancel();
        },
        autoFocus: editing && !initialEditing,
        ariaLabel,
        placeholder,
      });
    }
    return (
      <Input
        size="small"
        autoFocus={editing && !initialEditing}
        value={curVal}
        placeholder={placeholder}
        aria-label={ariaLabel}
        onChange={(e) => {
          const v = e.target.value;
          skipInitialCommitRef.current = false;
          setDraftVal(v);
          if (initialEditing) onChange(v);
        }}
        onBlur={initialEditing ? undefined : () => editGuard.handleBlur(() => commit())}
        onKeyDown={
          initialEditing
            ? undefined
            : (e) => editGuard.handleKeyDown(e, { submit: () => commit(), cancel })
        }
      />
    );
  }

  const trimmed = (value ?? '').trim();
  const display = trimmed || (canEdit ? emptyText : '—');

  if (!canEdit) {
    return (
      <span
        className={tnum ? 'tnum' : undefined}
        title={title ?? (trimmed || undefined)}
        style={{ color: trimmed ? color.ink : color.mute, fontWeight: bold ? 600 : undefined }}
      >
        {display}
      </span>
    );
  }

  return (
    <div
      className="lpl-ro-cell"
      title={title ?? (trimmed || '未设置，双击编辑')}
      onDoubleClick={start}
    >
      <span
        className={`lpl-ro-cell-text${tnum ? ' tnum' : ''}`}
        style={{
          color: trimmed ? color.ink : color.mute,
          fontWeight: bold && trimmed ? 600 : undefined,
        }}
      >
        {display}
      </span>
      <button
        type="button"
        className="lpl-ro-cell-edit"
        aria-label={`编辑${ariaLabel}`}
        onClick={(e) => {
          e.stopPropagation();
          start();
        }}
      >
        <EditOutlined />
      </button>
    </div>
  );
}

/** 管理台全宽筛选条（页头之下、内容之上，1px 底分隔线） */
export function AdminFilterBar({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return (
    <div className="lpl-admin-fbar" style={style}>
      {children}
    </div>
  );
}

/** 管理台字号（2026-12-02 Eason）：正文 12 / 标题 13（600）/ 说明 11，没有 14 以上的正文 */
export const adminFont = { body: 12, title: 13, note: 11 } as const;

export const numStyle: CSSProperties = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums', textAlign: 'right' };
/** 兼容旧调用名的「非等宽」tnum 小字样式（行ID / 备份编号列已下线；weekLabel 等可见内容用 tnum） */
export const monoStyle: CSSProperties = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums', fontSize: adminFont.note };

/** 管理台控件主题 = 主界面筛选条同款（24 高控件、13/12 字号、浅蓝选中），页面根部包一次 */
export function AdminProvider({ children }: { children: ReactNode }): ReactNode {
  return <ConfigProvider theme={filterBarTheme}>{children}</ConfigProvider>;
}

/** 国家编码 → 中文名（管理台一律显示中文名）；未知编码原样返回 */
export function countryNameOf(code: string): string {
  return dimRegion.find((r) => r.country_code === code)?.country_name ?? code;
}

/** 国家下拉选项（启用国家，默认平台表序；label = 中文名） */
export function countryOptions(): { value: string; label: string }[] {
  return [...dimRegion]
    .filter((r) => r.enabled)
    .sort((a, b) => a.sort - b.sort)
    .map((r) => ({ value: r.country_code, label: r.country_name }));
}

export function AdminCard({ title, extra, children, style }: { title?: ReactNode; extra?: ReactNode; children: ReactNode; style?: CSSProperties }) {
  return (
    <section style={{ ...cardStyle, ...style }}>
      {(title || extra) && (
        <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: space.sm, marginBottom: space.md, minHeight: 28 }}>
          {title ? <h2 style={{ margin: 0, fontSize: adminFont.title, fontWeight: 600, color: color.ink }}>{title}</h2> : <span />}
          {extra}
        </header>
      )}
      {children}
    </section>
  );
}

export type TagTone = 'neutral' | 'ok' | 'new' | 'warn' | 'error' | 'dirty';

const TONE: Record<TagTone, { fg: string; bg: string; border: string }> = {
  neutral: { fg: color.body, bg: color.canvas, border: color.hairline },
  ok: { fg: color.body, bg: color.canvasSoft2, border: color.hairline },
  new: { fg: selectSoftInk, bg: selectSoft, border: selectSoft },
  dirty: { fg: selectSoftInk, bg: selectSoft, border: selectSoft },
  warn: { fg: color.warningInk, bg: color.warningSoft, border: color.warningSoft },
  error: { fg: color.error, bg: color.canvas, border: color.error },
};

/** 文字状态 tag（状态靠文字表达，颜色只是辅助） */
export function StatusTag({ tone = 'neutral', children }: { tone?: TagTone; children: ReactNode }) {
  const t = TONE[tone];
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        height: 20,
        padding: `0 ${space.sm - 2}px`,
        borderRadius: radius.pill,
        border: `1px solid ${t.border}`,
        background: t.bg,
        color: t.fg,
        fontSize: adminFont.body,
        lineHeight: '18px',
        whiteSpace: 'nowrap',
      }}
    >
      {children}
    </span>
  );
}

function isOperableFocusTarget(element: HTMLElement | null): element is HTMLElement {
  return Boolean(
    element?.isConnected
    && !element.hasAttribute('disabled')
    && element.getAttribute('aria-disabled') !== 'true'
    && !element.classList.contains('ant-btn-loading'),
  );
}

function sharedDirtyFocusFallback(): HTMLElement | null {
  const candidates = document.querySelectorAll<HTMLElement>(
    '.lpl-admin-phead-right button, .lpl-admin-fbar input, .lpl-admin-content-pad button, .lpl-admin-content-pad input',
  );
  return [...candidates].find((element) => isOperableFocusTarget(element)) ?? null;
}

/** 「待保存 n 处 · 保存 / 放弃」条（滚过长表时吸顶于 52px 页头下方，防止 40+ 行表格编辑时保存入口滚出视口） */
export function DirtyBar({
  count,
  label,
  subject = '处',
  saving,
  onSave,
  onDiscard,
  disabled,
  fallbackFocus,
}: {
  count: number;
  label?: ReactNode;
  subject?: string;
  saving?: boolean;
  onSave: () => void;
  onDiscard: () => void;
  disabled?: boolean;
  fallbackFocus?: RefObject<HTMLElement>;
}) {
  const confirmHandledRef = useRef(false);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const confirmId = useId().replace(/:/g, '');
  if (count <= 0) return null;
  return (
    <div
      role="status"
      data-testid="admin-dirty-bar"
      style={{
        position: 'sticky',
        top: 60,
        zIndex: 25,
        display: 'flex',
        alignItems: 'center',
        gap: space.md,
        padding: `${space.sm}px ${space.md}px`,
        marginBottom: space.md,
        background: selectSoft,
        borderLeft: `2px solid ${selectAccent}`,
        borderRadius: radius.control,
        boxShadow: shadow.l1,
        fontSize: adminFont.body,
        color: selectSoftInk,
      }}
    >
      <span className="tnum" style={{ flex: 1 }}>
        {label ?? pendingText(count, subject)}
      </span>
      <Popconfirm
        overlayClassName={`lpl-admin-dirty-confirm-${confirmId}`}
        title={discardPendingText(count, subject)}
        okText="放弃修改"
        cancelText="继续编辑"
        okButtonProps={{ danger: true, size: 'small' }}
        cancelButtonProps={{ size: 'small', autoFocus: true }}
        onConfirm={() => {
          if (confirmHandledRef.current) return;
          confirmHandledRef.current = true;
          onDiscard();
        }}
        onOpenChange={(open) => {
          if (open) {
            confirmHandledRef.current = false;
            returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            window.setTimeout(() => {
              document.querySelector<HTMLElement>(`.lpl-admin-dirty-confirm-${confirmId} .ant-popconfirm-buttons button`)?.focus();
            }, 0);
            return;
          }
          const trigger = returnFocusRef.current;
          returnFocusRef.current = null;
          window.setTimeout(() => {
            const explicitFallback = fallbackFocus?.current ?? null;
            const target = isOperableFocusTarget(trigger)
              ? trigger
              : isOperableFocusTarget(explicitFallback)
                ? explicitFallback
                : sharedDirtyFocusFallback();
            if (isOperableFocusTarget(target)) target.focus();
          }, 0);
        }}
      >
        <Button size="small" disabled={saving}>
          放弃
        </Button>
      </Popconfirm>
      <Button size="small" type="primary" onClick={onSave} loading={saving} disabled={disabled}>
        保存
      </Button>
    </div>
  );
}

/** 静态只读版顶部说明（中性） */
export function StaticNotice() {
  return (
    <div
      role="note"
      data-testid="admin-static-notice"
      style={{
        padding: `${space.sm}px ${space.md}px`,
        marginBottom: space.md,
        background: color.canvasSoft2,
        border: `1px solid ${color.hairline}`,
        borderRadius: radius.control,
        fontSize: adminFont.body,
        color: color.body,
      }}
    >
      静态只读版：数据来自内置包，编辑请使用服务器版
    </div>
  );
}

/** 首格状态提示（待保存行和错误行） */
export const dirtyRowClass = 'lpl-admin-row-dirty';
export const errorRowClass = 'lpl-admin-row-error';

export const formatInt = (n: number): string => n.toLocaleString('en-US');

/** YYYYWW → 2026W48（可见内容：界面字体 + tnum，不是技术标记） */
export const weekLabel = (w: string): string => (w && /^\d{6}$/.test(w) ? `${w.slice(0, 4)}W${w.slice(4)}` : w || '—');

/** 服务器时间戳（ISO）→ YYYY-MM-DD HH:mm:ss；空值显示 empty（账号页写「从未登录」，其余「—」） */
export const formatTs = (ts: string | null | undefined, empty = '—'): string => (ts ? ts.replace('T', ' ').slice(0, 19) : empty);

/** 角色代码 → 中文名；未知 / 空值显示「—」 */
export const roleLabelOf = (r: string): string => ROLE_LABELS[r as AccessRole] ?? (r || '—');

/** 本机时间戳 YYYY-MM-DD HH:mm:ss（任务创建时间 / 导出文件名用）。此前用 toISOString 写的是 UTC，
 *  补采任务的创建时间比本机慢 8 小时——第六轮复核 */
export const localStamp = (): string => {
  const d = new Date();
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

/** 浏览器端生成文件并保存（前端按屏幕上的筛选结果生成导出文件时用） */
export const saveBlob = (blob: Blob, name: string): void => {
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  try {
    a.click();
  } finally {
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(href), 1000);
  }
};
