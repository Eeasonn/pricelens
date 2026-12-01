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
// 全部取 tokens；决策见 DESIGN.md「Data admin console」与 .impeccable/surfaces/admin-*.md。
// ============================================================
import type { CSSProperties, ReactNode } from 'react';
import { Button, ConfigProvider } from 'antd';
import { ExportOutlined } from '@ant-design/icons';
import { dimRegion } from '../../data';
import { filterBarTheme } from '../../components/FilterBar';
import { color, font, radius, selectAccent, selectSoft, selectSoftInk, shadow, space } from '../../theme/tokens';

export const cardStyle: CSSProperties = {
  background: color.canvas,
  borderRadius: radius.card,
  boxShadow: shadow.l1,
  padding: space.base,
  minWidth: 0,
};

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
        fontSize: adminFont.body,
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
        fontSize: adminFont.body,
        color: color.body,
      }}
    >
      静态只读版：数据来自内置包，编辑请使用服务器版
    </div>
  );
}

/** 外链：蓝色下划线 + 外链图标；默认文字 = 平台名（title 放完整 URL，行ID 这类键值不再作为内容展示） */
export function ExtLink({ href, children, title }: { href: string; children?: ReactNode; title?: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      title={title ?? href}
      style={{ color: color.link, textDecoration: 'underline', textUnderlineOffset: 2, display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: '100%', minWidth: 0 }}
    >
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{children ?? '链接'}</span>
      <ExportOutlined aria-hidden style={{ fontSize: 11, flexShrink: 0 }} />
    </a>
  );
}

/** 行左侧细蓝条（未保存行） */
export const dirtyRowClass = 'lpl-admin-row-dirty';
export const errorRowClass = 'lpl-admin-row-error';

export const formatInt = (n: number): string => n.toLocaleString('en-US');

/** YYYYWW → 2026W48（可见内容：界面字体 + tnum，不是技术标记） */
export const weekLabel = (w: string): string => (w && /^\d{6}$/.test(w) ? `${w.slice(0, 4)}W${w.slice(4)}` : w || '—');
