// ============================================================
// 通用级联面板 + 触发器（按 AntD Cascader 视觉范式自绘）
// 列 = 层级；行 = 可勾选（Checkbox）/ 仅展开 / 带行尾内容（均值徽标 /「配置 SKU…」）
// 反馈 2.4：行选中/悬停高亮（active）由深灰改为浅蓝（selectSoft）；
// 反馈 2.2/2.3：触发器开启态聚焦边框浅蓝、徽标不撑破窄触发器。
// 第一百一十五轮（评审，对齐国家筛选器交互）：
//  - 父级行尾加右向小箭头；下一层只在「点击」后展开（移除悬停自动展开）；
//  - 每列宽度自适应内容（长产品名/型号不再省略号截断；上限防列失控）。
// 供 ProductBox（自有产品级联）与选择产品浮窗复用（平台 → 店铺级联已随「平台单层」收敛退役，2026-12-04）。
// 第一百一十七轮二次迭代：fill 模式——面板填满父容器宽度，列按内容基础宽 +
// 弹性权重分配剩余宽度，行文本不再省略号截断（窄容器时整面板横向滚动兜底），
// 高度固定（height 透传，不随内容自适应跳变）。
// 2026-11-27（修产品级联跳变）：①列按索引保持挂载（原 key 含首行 key，行集一变
// 整列重挂、滚动位置归零）；②新增 sticky 模式——行激活不再触发「滚动到选中行」，
// 只在 locateEpoch 变化（打开 / 当前路径失效重定位）时滚一次，勾选 / 搜索 / 换路径
// 不动用户已滚到的位置；③frameColumnWidth：按给定标签集算定宽，供调用方在打开
// 时刻按未过滤全量树冻结各列宽；④列可带 emptyText（固定列骨架下空列给出原因）。
// ============================================================
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Checkbox, Tooltip } from 'antd';
import { DownOutlined, LockOutlined, RightOutlined } from '@ant-design/icons';
import { color, fontSize, radius, selectAccent, selectSoft, space } from '../../theme/tokens';

export interface CascadeRowItem {
  key: string;
  label: string;
  /** 行首前置内容（品牌图标等，位于 checkbox 与文本之间） */
  leading?: ReactNode;
  /** undefined = 本层不可勾选（如 SKU 层） */
  checkState?: 'checked' | 'indeterminate' | 'none';
  onCheckChange?: (next: boolean) => void;
  /** 点击行 → 展开下一列（父子联动路径） */
  onActivate?: () => void;
  /** 点击行文本的附加行为（如平台树：点文字=勾选）；不传则点击仅激活 */
  onLabelClick?: () => void;
  /** 对比选择时，当前主品同档位里价格最近的型号使用轻量提示框。 */
  hint?: 'nearest';
  /** 窄屏单列：可下钻行在点击 / → 时进入下一级。焦点不触发，避免连跳两级 */
  onDrill?: () => void;
  active?: boolean;
  /** 行尾内容（均值徽标 /「配置 SKU…」按钮），点击不触发行激活 */
  trailing?: ReactNode;
  /** 置灰锁：#a1a1a1 文字 + 锁图标，可见不可点（§4.3） */
  locked?: boolean;
  /** 「已选 N」计数徽标（2026-12-01 Figma v3：品牌 / 系列行用它代替半选框）；0 / 缺省 = 不显示 */
  badge?: number;
  /** 选中行（叶子已勾选）：1px select-accent 内描边（与按档位看板行同一语言） */
  selected?: boolean;
}

const ROW_H = 32;

// ---------------- 文本宽度测量（列宽自适应用；懒建 canvas，缓存字体） ----------------

let measureCtx: CanvasRenderingContext2D | null = null;
const MEASURE_FONT = '13px -apple-system, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif';

/** 13px 正文下单行文本像素宽（容错：无 DOM 环境按 8px/字符粗估） */
export function measureText(s: string): number {
  if (!s) return 0;
  if (typeof document === 'undefined') return s.length * 8;
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
  if (!measureCtx) return s.length * 8;
  measureCtx.font = MEASURE_FONT;
  return measureCtx.measureText(s).width;
}

/** 列宽自适应（第一百一十五轮）：最长行文本 + 行内 chrome（复选框/前置/箭头/行尾）
 *  + 呼吸位；min/max 钳制。extraW = 调用方对行尾内容（颜色胶囊等）的额外预留。
 *  第一百二十三轮起导出：选择产品浮窗按「四列自适应宽之和」定浮窗宽度，
 *  需在调用方拿到与面板一致的列宽计算。 */
export function autoColumnWidth(items: CascadeRowItem[], opts: { min?: number; max?: number; extraW?: number; noMaxClip?: boolean }): number {
  const textW = items.reduce((w, i) => Math.max(w, measureText(i.label) + (i.locked ? 14 : 0)), 0);
  return columnWidthOf(textW, {
    checkbox: items.some((i) => i.checkState),
    leading: items.some((i) => i.leading),
    extraW: opts.extraW ?? 0,
    min: opts.min ?? 148,
    max: opts.noMaxClip ? 1600 : (opts.max ?? 380),
  });
}

/** 列宽公式单一来源（autoColumnWidth 与 frameColumnWidth 共用）：行左右 padding 20 +
 *  文本前 gap 6 + 复选框 24 + 前置品牌点 18 + 行尾展开箭头 16 + 调用方行尾预留 extraW；
 *  文本按 14px 实际字号折算（measureText 13px 基准）× 1.06 呼吸位，再留 8。 */
function columnWidthOf(textW: number, opts: { checkbox: boolean; leading: boolean; extraW: number; min: number; max: number }): number {
  const chrome =
    2 * 10 + // 行左右 padding
    6 + // 文本前 gap
    (opts.checkbox ? 24 : 0) + // 复选框
    (opts.leading ? 18 : 0) + // 前置品牌点
    16 + // 父级行尾展开箭头（统一预留）
    opts.extraW;
  // 行文字实际渲染字号 = fontSize.bodySm（14px），measureText 按 13px 基准测量 →
  // 折算到实际字号再计呼吸位（第一百二十三轮：label + 行尾必须完整可见）
  return Math.min(opts.max, Math.max(opts.min, Math.ceil(textW * (fontSize.bodySm / 13) * 1.06) + chrome + 8));
}

/** 固定骨架列宽（2026-11-27）：按调用方给定的全部候选标签取最长者，用与自适应
 *  完全相同的公式算宽——调用方在打开时刻按未过滤全量树算一次并冻结，此后品牌 /
 *  系列 / 型号 / 勾选 / 搜索 / 档位变化都不再改变列宽。 */
export function frameColumnWidth(
  labels: readonly string[],
  opts: { checkbox?: boolean; leading?: boolean; extraW?: number; min?: number; max?: number } = {},
): number {
  const textW = labels.reduce((w, l) => Math.max(w, measureText(l)), 0);
  return columnWidthOf(textW, {
    checkbox: opts.checkbox === true,
    leading: opts.leading === true,
    extraW: opts.extraW ?? 0,
    min: opts.min ?? 148,
    max: opts.max ?? 1600,
  });
}

export interface CascadeColumnSpec {
  /** 固定列宽；缺省 = 按内容自适应（第一百一十五轮） */
  width?: number;
  /** 列无行时的空态文案（缺省「暂无数据」）；固定列骨架下用来区分「请先选择上级」
   *  与「该层级无内容」 */
  emptyText?: string;
  /** 列头（第一百六十二轮）：渲染在该列顶部、不随行滚动（如卖家列的「自动」胶囊） */
  header?: ReactNode;
  items: CascadeRowItem[];
  /** 自适应下限/上限（缺省 148 / 380；fill 模式上限放开到 1600，信息优先） */
  min?: number;
  max?: number;
  /** 行尾内容（颜色胶囊等）的宽度预留 */
  extraW?: number;
  /** fill 模式弹性权重（缺省 1）：剩余宽度按权重摊给各列 */
  flex?: number;
}

function Column({ items, width, last, open, fillFlex, height, header, rowHeight, fluid, showExpandArrow, scrollEpoch, sticky, locateEpoch, emptyText, compact, gridCell }: { items: CascadeRowItem[]; width: number; last: boolean; open: boolean; fillFlex?: number; height?: number; header?: ReactNode; rowHeight?: number; fluid?: boolean; showExpandArrow?: boolean; scrollEpoch?: number; /** 2026-11-27：true = 滚动到选中行只随 locateEpoch 变化（见 CascadePanel sticky） */ sticky?: boolean; locateEpoch?: number; emptyText?: string; compact?: boolean; /** 2026-12-01 Figma v3：固定列模板单元（宽由 grid 分配，列内只纵滚） */ gridCell?: boolean }) {
  const noClip = fillFlex != null && !fluid;
  const rowH = rowHeight ?? ROW_H;
  const hasActive = items.some((item) => item.active);
  const activeKey = items.find((item) => item.active)?.key;
  const columnRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open || scrollEpoch != null) return;
    // sticky 模式：激活行变化不滚动（用户点到的行本就可见、勾选不动位置）；
    // 仅 locateEpoch 变化（打开 / 当前路径失效重定位）时把选中行滚入视野
    if (sticky && locateEpoch == null) return;
    const frame = requestAnimationFrame(() => {
      const column = columnRef.current;
      const selected = column?.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!column || !selected) return;
      const bounds = column.getBoundingClientRect();
      const row = selected.getBoundingClientRect();
      if (row.top < bounds.top) column.scrollTop += row.top - bounds.top;
      else if (row.bottom > bounds.bottom) column.scrollTop += row.bottom - bounds.bottom;
    });
    return () => cancelAnimationFrame(frame);
    // sticky 模式依赖 locateEpoch 而非 activeKey：行激活不触发重定位
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sticky ? locateEpoch : activeKey, open, scrollEpoch, sticky]);
  useEffect(() => {
    if (!open || scrollEpoch == null) return;
    const column = columnRef.current;
    if (column) column.scrollTop = 0;
  }, [scrollEpoch, open]);
  return (
    <div
      ref={columnRef}
      role="group"
      style={gridCell ? {
        minWidth: 0,
        height: height ?? 348,
        overflowY: 'auto',
        overflowX: 'hidden',
        borderRight: last ? undefined : `1px solid ${color.hairline}`,
        background: color.canvas,
        boxSizing: 'border-box',
      } : fluid ? {
        width: '100%',
        minWidth: 0,
        height: height ?? 348,
        overflowX: 'hidden',
        overflowY: 'auto',
        background: color.canvas,
        boxSizing: 'border-box',
      } : fillFlex != null ? {
        // fill 模式：基础宽 = 内容自适应（flex-basis），剩余宽度按权重摊入；
        // 不收缩（第一百二十三轮）：容器窄于列宽和时保持各列完整宽，由面板
        // 整体横向滚动兜底——列内文本与行尾内容永不截断
        flex: `${fillFlex} 0 ${width}px`,
        height: height ?? 348,
        overflowY: 'auto',
        borderRight: last ? undefined : `1px solid ${color.hairline}`,
        background: color.canvas,
        boxSizing: 'border-box',
      } : {
        width,
        maxHeight: height ?? 328,
        overflowY: 'auto',
        borderRight: last ? undefined : `1px solid ${color.hairline}`,
        background: color.canvas,
        flexShrink: 0,
      }}
    >
      {header != null && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: space.xs,
            width: '100%',
            boxSizing: 'border-box',
            // compact（选品浮窗 v3）：列头 24 高、11 号 mute；其他面板维持原 8/6 内边距
            height: compact ? 24 : undefined,
            padding: compact ? '0 8px' : `8px ${space.sm}px 6px`,
            borderBottom: `1px solid ${color.hairline}`,
            position: 'sticky',
            top: 0,
            background: color.canvas,
            zIndex: 1,
          }}
        >
          {header}
        </div>
      )}
      {items.map((item, index) => {
        const expandable = Boolean(item.onActivate) && (showExpandArrow || !last);
        return (
        <div
          key={item.key}
          role="treeitem"
          aria-label={item.label}
          data-hint={item.hint ?? undefined}
          aria-selected={Boolean(item.active)}
          aria-checked={item.checkState ? item.checkState === 'checked' : undefined}
          aria-expanded={expandable ? Boolean(item.active) : undefined}
          tabIndex={item.active || (!hasActive && index === 0) ? 0 : -1}
          onFocus={item.onActivate}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget) return;
            const rows = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLElement>(':scope > [role="treeitem"]') ?? []);
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              rows[Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
            } else if (event.key === 'ArrowRight' && item.onActivate) {
              event.preventDefault();
              const nextColumn = event.currentTarget.parentElement?.nextElementSibling;
              item.onActivate();
              item.onDrill?.();
              requestAnimationFrame(() => nextColumn?.querySelector<HTMLElement>('[role="treeitem"]')?.focus());
            } else if (event.key === 'ArrowLeft') {
              event.preventDefault();
              event.currentTarget.parentElement?.previousElementSibling?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
            } else if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              item.onActivate?.();
              item.onLabelClick?.();
              if (item.onActivate) item.onDrill?.();
            }
          }}
          onClick={() => {
            item.onActivate?.();
            item.onLabelClick?.();
            if (item.onActivate) item.onDrill?.();
          }}
          className="lpl-cascade-row"
          style={{
            height: rowH,
            display: 'flex',
            alignItems: 'center',
            gap: compact ? 6 : space.sm,
            padding: `0 ${compact ? 4 : space.md}px 0 ${compact ? 8 : space.md}px`,
            background: item.active && !item.selected ? selectSoft : item.selected ? selectSoft : 'transparent',
            cursor: item.onActivate || item.onLabelClick ? 'pointer' : 'default',
            outline: item.hint === 'nearest' ? `1px solid ${selectAccent}` : item.selected ? `1px solid ${selectAccent}` : undefined,
            outlineOffset: item.hint === 'nearest' ? 1 : item.selected ? -1 : undefined,
            borderRadius: compact ? 4 : item.hint === 'nearest' ? radius.control : undefined,
          }}
        >
          {item.checkState && (
            <Checkbox
              checked={item.checkState === 'checked'}
              indeterminate={item.checkState === 'indeterminate'}
              onChange={(e) => item.onCheckChange?.(e.target.checked)}
              onClick={(e) => e.stopPropagation()}
              style={{ marginRight: 0 }}
            />
          )}
          {item.leading}
          <span
            title={item.label}
            style={{
              flex: 1,
              minWidth: 0,
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              fontSize: compact ? fontSize.caption : fontSize.bodySm, // Kimi #5：选品器（compact）13 → 12
              color: item.locked ? color.hairlineStrong : color.ink,
              whiteSpace: 'nowrap',
              overflow: noClip ? 'visible' : 'hidden',
              textOverflow: noClip ? undefined : 'ellipsis',
            }}
          >
            <span style={noClip ? undefined : { overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {item.label}</span>
            {item.locked && <LockOutlined aria-hidden style={{ fontSize: 10, flexShrink: 0 }} />}
          </span>
          {item.badge ? <CountBadge count={item.badge} /> : null}
          {item.trailing}
          {/* 父级行尾展开箭头（第一百一十五轮，对齐国家筛选器）：提示可点击下钻 */}
          {expandable && (
            <RightOutlined aria-hidden style={{ fontSize: 9, color: color.mute, flexShrink: 0 }} />
          )}
        </div>
        );
      })}
      {!items.length && (
        <div style={{ padding: space.md, fontSize: fontSize.caption, color: color.mute }}>{emptyText ?? '暂无数据'}</div>
      )}
    </div>
  );
}

/** 「已选 N」计数徽标（2026-12-01 Figma v3）：16 高、select-accent 底白字、11 号 tnum */
export function CountBadge({ count }: { count: number }) {
  return (
    <span className="tnum" aria-label={`已选 ${count}`} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: 16, height: 16, padding: '0 5px', borderRadius: radius.pill, background: selectAccent, color: '#fff', fontSize: 11, lineHeight: '16px', flexShrink: 0 }}>
      {count}
    </span>
  );
}

const STEP_ROW_H = 44;

/** 窄屏单列：一次只显示一级，顶部面包屑可返回或跳回已选层级。桌面多列不走这里。 */
function SteppedCascade({
  columns,
  open,
  height,
  levelLabels,
  compact,
}: {
  columns: CascadeColumnSpec[];
  open: boolean;
  height?: number;
  levelLabels?: string[];
  compact?: boolean;
}) {
  const [step, setStep] = useState(0);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current) setStep(0);
    wasOpen.current = open;
  }, [open]);
  const count = columns.length;
  const safe = count === 0 ? 0 : Math.min(step, count - 1);
  if (count === 0) {
    return <div style={{ padding: space.md, fontSize: fontSize.caption, color: color.mute }}>暂无数据</div>;
  }
  const col = columns[safe];
  const crumbs = columns.slice(0, safe).flatMap((c, index) => {
    const label = c.items.find((it) => it.active)?.label ?? levelLabels?.[index] ?? '';
    return label ? [{ index, label }] : [];
  });
  const items = col.items.map((item) => (item.onActivate ? { ...item, onDrill: () => setStep((s) => s + 1) } : item));
  const canDrill = col.items.some((item) => item.onActivate);
  return (
    <div style={{ width: '100%', minWidth: 0 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          minHeight: STEP_ROW_H,
          padding: '4px 8px',
          borderBottom: `1px solid ${color.hairline}`,
          background: color.canvas,
        }}
      >
        {safe > 0 && (
          <button
            type="button"
            aria-label="返回上一级"
            onClick={() => setStep(safe - 1)}
            style={{
              height: STEP_ROW_H,
              padding: '0 12px',
              borderRadius: radius.control,
              border: `1px solid ${color.hairline}`,
              background: color.canvas,
              color: color.body,
              font: 'inherit',
              fontSize: fontSize.bodySm,
              fontWeight: 600,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            返回
          </button>
        )}
        <nav aria-label="选择路径" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, minWidth: 0, flex: 1 }}>
          {crumbs.map((c) => (
            <button
              key={c.index}
              type="button"
              onClick={() => setStep(c.index)}
              style={{
                minHeight: STEP_ROW_H,
                padding: '0 6px',
                border: 'none',
                background: 'transparent',
                color: color.mute,
                font: 'inherit',
                fontSize: fontSize.caption,
                cursor: 'pointer',
              }}
            >
              {c.label}
            </button>
          ))}
          <span style={{ fontSize: fontSize.bodySm, fontWeight: 600, color: color.ink, padding: '0 4px' }}>
            {levelLabels?.[safe] ? `选择${levelLabels[safe]}` : '请选择'}
          </span>
        </nav>
      </div>
      <Column
        items={items}
        width={0}
        last
        open={open}
        fluid
        height={height ?? 348}
        header={col.header}
        rowHeight={STEP_ROW_H}
        showExpandArrow={canDrill}
        scrollEpoch={safe}
        compact={compact}
      />
    </div>
  );
}

/** 多列级联面板（点击展开 + 父子联动勾选，AntD Cascader 范式；列宽自适应）。
 *  fill = 填满父容器宽度（列弹性分配、文本不截断、整面板横滚兜底）；
 *  height = 列固定高度（fill 模式默认 348，普通模式仍 maxHeight 328）。
 *  stepped = 窄屏单列逐级（面包屑 + 返回）；桌面不传，多列布局不变。 */
export function CascadePanel({
  columns,
  open = true,
  fill = false,
  height,
  stepped = false,
  levelLabels,
  rowHeight,
  sticky,
  locateEpoch,
  compact = false,
  columnTemplate,
}: {
  columns: CascadeColumnSpec[];
  open?: boolean;
  fill?: boolean;
  height?: number;
  stepped?: boolean;
  levelLabels?: string[];
  /** 非逐级模式的行高。窄屏搜索结果不是逐级面板，但仍要 44px 触达。 */
  rowHeight?: number;
  /** 2026-11-27：true = 各列保留用户滚动位置，激活行变化不滚动到选中行；仅
   *  locateEpoch 变化时重定位。缺省 false = 原行为（激活行变化即滚入视野） */
  sticky?: boolean;
  /** sticky 模式的重定位纪元：调用方在打开 / 当前路径失效重定位时 +1 */
  locateEpoch?: number;
  compact?: boolean;
  /** 2026-12-01 Figma v3：固定列模板（CSS grid-template-columns，如 `136px 168px minmax(0,1fr) 200px`）——
   *  各列宽不随内容 / 搜索 / 勾选变化，面板内永不横向滚动；缺省 = 原自适应 / fill 行为 */
  columnTemplate?: string;
}) {
  if (stepped) return <SteppedCascade columns={columns} open={open} height={height} levelLabels={levelLabels} compact={compact} />;
  return (
    <div
      role="tree"
      style={{
        display: columnTemplate ? 'grid' : 'flex',
        gridTemplateColumns: columnTemplate,
        width: fill || columnTemplate ? '100%' : undefined,
        background: color.canvas,
        borderRadius: radius.control,
        boxShadow: `0 0 0 1px ${color.hairline}`,
        overflowX: columnTemplate ? 'hidden' : fill ? 'auto' : 'hidden',
        overflowY: 'hidden',
      }}
    >
      {columns.map((c, i) => (
        <Column
          // 按列序保持挂载（2026-11-27）：原 key 含首行 key，行集一变（搜索 / 换品牌 /
          // 勾选）整列重挂、滚动位置归零
          key={i}
          gridCell={columnTemplate != null}
          width={columnTemplate ? 0 : c.width ?? autoColumnWidth(c.items, { ...c, noMaxClip: fill })}
          items={c.items}
          header={c.header}
          last={i === columns.length - 1}
          open={open}
          fillFlex={fill ? (c.flex ?? 1) : undefined}
          height={height}
          rowHeight={rowHeight}
          sticky={sticky}
          locateEpoch={locateEpoch}
          emptyText={c.emptyText}
          compact={compact}
        />
      ))}
    </div>
  );
}

/** 级联触发器（类 Select）：高 32px / hairline 边框 / 6px 圆角 / 白底（§4.3）；
 * open = 面板展开态 → 聚焦边框浅蓝（反馈 2.4）；leading = 行首品牌图标等前置内容 */
export function CascadeTrigger({
  labels,
  badges,
  placeholder,
  open,
  leading,
  onClick,
}: {
  labels: string[];
  badges?: ReactNode;
  placeholder: string;
  open?: boolean;
  leading?: ReactNode;
  onClick?: () => void;
}) {
  const shown = labels.slice(0, 2).join('、');
  const rest = labels.length - 2;
  return (
    <Tooltip title={labels.join('、')} styles={{ root: { maxWidth: 420 } }}>
      <div
        onClick={onClick}
        style={{
          height: 32,
          border: `1px solid ${open ? selectAccent : color.hairline}`,
          borderRadius: radius.control,
          background: color.canvas,
          display: 'flex',
          alignItems: 'center',
          gap: space.sm,
          padding: `0 ${space.sm + 4}px`,
          cursor: 'pointer',
          minWidth: 0,
          overflow: 'hidden',
        }}
      >
        {leading}
        {labels.length ? (
          <span
            className="tnum"
            style={{
              fontSize: fontSize.bodySm,
              color: color.ink,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {shown}
            {rest > 0 ? ` 等 ${labels.length} 个` : ''}
          </span>
        ) : (
          <span
            style={{
              fontSize: fontSize.bodySm,
              color: color.mute,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {placeholder}
          </span>
        )}
        {badges}
        <DownOutlined style={{ marginLeft: 'auto', fontSize: 10, color: color.mute, flexShrink: 0 }} />
      </div>
    </Tooltip>
  );
}
