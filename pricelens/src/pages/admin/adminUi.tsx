// ============================================================
// 数据管理台共享小件（2026-12-01 B）：白卡、文字状态 tag、未保存条、数字单元格、外链。
// 全部取 tokens；数字一律 font.family + tabular-nums（不用 mono）；周次 / 行ID 等技术标记用 mono。
// ============================================================
import type { CSSProperties, ReactNode } from 'react';
import { Button } from 'antd';
import { ExportOutlined } from '@ant-design/icons';
import { color, font, fontSize, radius, selectAccent, selectSoft, selectSoftInk, shadow, space } from '../../theme/tokens';

export const cardStyle: CSSProperties = {
  background: color.canvas,
  borderRadius: radius.card,
  boxShadow: shadow.l1,
  padding: space.base,
  minWidth: 0,
};

export const numStyle: CSSProperties = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums', textAlign: 'right' };
export const monoStyle: CSSProperties = { fontFamily: font.mono, fontSize: fontSize.caption };

export function AdminCard({ title, extra, children, style }: { title?: ReactNode; extra?: ReactNode; children: ReactNode; style?: CSSProperties }) {
  return (
    <section style={{ ...cardStyle, ...style }}>
      {(title || extra) && (
        <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: space.sm, marginBottom: space.md, minHeight: 28 }}>
          {title ? <h2 style={{ margin: 0, fontSize: fontSize.bodySm, fontWeight: 600, color: color.ink }}>{title}</h2> : <span />}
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
        fontSize: fontSize.caption,
        lineHeight: '18px',
        whiteSpace: 'nowrap',
      }}
    >
      {children}
    </span>
  );
}

/** 「n 处未保存 · 保存 / 放弃」条 */
export function DirtyBar({ count, saving, onSave, onDiscard, disabled }: { count: number; saving?: boolean; onSave: () => void; onDiscard: () => void; disabled?: boolean }) {
  if (count <= 0) return null;
  return (
    <div
      role="status"
      data-testid="admin-dirty-bar"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: space.md,
        padding: `${space.sm}px ${space.md}px`,
        marginBottom: space.md,
        background: selectSoft,
        borderLeft: `2px solid ${selectAccent}`,
        borderRadius: radius.control,
        fontSize: fontSize.bodySm,
        color: selectSoftInk,
      }}
    >
      <span className="tnum" style={{ flex: 1 }}>{count} 处未保存</span>
      <Button size="small" onClick={onDiscard} disabled={saving}>
        放弃
      </Button>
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
        fontSize: fontSize.bodySm,
        color: color.body,
      }}
    >
      静态只读版：数据来自内置包，编辑请使用服务器版
    </div>
  );
}

/** 外链：蓝色下划线 + 外链图标 */
export function ExtLink({ href, children }: { href: string; children?: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      style={{ color: color.link, textDecoration: 'underline', textUnderlineOffset: 2, display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: '100%', minWidth: 0 }}
    >
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{children ?? href}</span>
      <ExportOutlined aria-hidden style={{ fontSize: 11, flexShrink: 0 }} />
    </a>
  );
}

/** 行左侧细蓝条（未保存行） */
export const dirtyRowClass = 'lpl-admin-row-dirty';
export const errorRowClass = 'lpl-admin-row-error';

export const formatInt = (n: number): string => n.toLocaleString('en-US');

/** YYYYWW → 2026W48（技术标记） */
export const weekLabel = (w: string): string => (w && /^\d{6}$/.test(w) ? `${w.slice(0, 4)}W${w.slice(4)}` : w || '—');
