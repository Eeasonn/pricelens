import BrandDot from '../../components/BrandMark';
import { color, radius, selectAccent, selectAccentFaint, selectSoft, selectSoftInk, shadow } from '../../theme/tokens';
import type { RangeMode, RangeSummaryBox, RangeSummaryModel } from './rangeRuler';

function rowBadgeTone(row: { flat: boolean; dir: -1 | 0 | 1 }): { bg: string; fg: string; fw: number } {
  if (row.flat) return { bg: color.canvasSoft2, fg: color.mute, fw: 500 };
  if (row.dir === 1) return { bg: selectSoft, fg: selectSoftInk, fw: 600 };
  return { bg: color.warningSoft, fg: color.attentionInk, fw: 600 };
}

export default function RangeSummaryCard(props: {
  model: RangeSummaryModel;
  box: RangeSummaryBox;
  mode: RangeMode;
  selectable?: boolean;
  docked?: boolean;
  onSelectKey?: (key: string) => void;
  onHoverKey?: (key: string | null) => void;
  onCardHoverChange?: (hovering: boolean) => void;
  onAskAiRange?: () => void;
}) {
  const { model, box } = props;
  const visibleRows = model.rows;
  const shift = model.spreadShift;
  const canSelect = visibleRows.length >= 2 && (props.selectable ?? Boolean(props.onSelectKey));
  const docked = props.docked || box.side === 'below';

  return (
    <div
      data-testid="range-summary-card"
      data-side={docked ? 'below' : box.side}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onMouseEnter={(e) => {
        e.stopPropagation();
        props.onCardHoverChange?.(true);
      }}
      onMouseMove={(e) => {
        e.stopPropagation();
      }}
      onMouseLeave={(e) => {
        e.stopPropagation();
        props.onCardHoverChange?.(false);
        props.onHoverKey?.(null);
      }}
      style={
        docked
          ? {
              position: 'relative',
              width: '100%',
              maxWidth: 460,
              margin: '0 auto',
              boxSizing: 'border-box',
              background: color.canvas,
              border: `1px solid ${color.hairline}`,
              borderRadius: radius.card,
              boxShadow: shadow.l2,
              padding: '8px 10px',
              pointerEvents: 'auto',
              overflow: 'visible',
              zIndex: 18,
            }
          : {
              position: 'absolute',
              left: box.x,
              top: box.y,
              width: box.w,
              boxSizing: 'border-box',
              background: color.canvas,
              border: `1px solid ${color.hairline}`,
              borderRadius: radius.card,
              boxShadow: shadow.l2,
              padding: '7px 9px',
              pointerEvents: 'auto',
              overflow: 'visible',
              zIndex: 18,
            }
      }
    >
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: 4 }}>
        <span data-testid="range-summary-title" style={{ fontSize: 11, fontWeight: 600, color: color.ink, lineHeight: '14px' }}>
          {props.mode === 'trend' ? '区间涨跌' : '区间极差'}
        </span>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {visibleRows.map((row) => {
          const tone = rowBadgeTone(row);
          const isActive = canSelect && row.active;
          const rowContent = (
            <>
              <span style={{ display: 'inline-flex', alignItems: 'flex-start', gap: 5, minWidth: 0, flex: 1 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', height: 15, flexShrink: 0 }}>
                  <BrandDot brand={row.brand} />
                </span>
                <span
                  style={{
                    fontSize: 11,
                    lineHeight: '15px',
                    fontWeight: isActive ? 600 : 500,
                    color: color.ink,
                    whiteSpace: 'normal',
                    wordBreak: 'break-word',
                  }}
                >
                  {row.label}
                </span>
              </span>
              <span className="tnum" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                <span
                  style={{
                    fontSize: 10,
                    lineHeight: '14px',
                    padding: '1px 5px',
                    borderRadius: radius.control,
                    background: tone.bg,
                    color: tone.fg,
                    fontWeight: tone.fw,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {row.pctText}
                </span>
                <span style={{ fontSize: 11, lineHeight: '14px', color: row.flat ? color.mute : color.body, whiteSpace: 'nowrap' }}>
                  {row.absText}
                </span>
              </span>
            </>
          );
          const rowStyle = {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            minHeight: 20,
            padding: '2px 5px',
            borderRadius: radius.control,
            background: isActive ? selectSoft : 'transparent',
            boxShadow: isActive ? `inset 0 0 0 1px ${selectAccent}` : undefined,
            textAlign: 'left' as const,
          };
          if (!canSelect) {
            return (
              <div
                key={row.key}
                data-testid="range-summary-row"
                data-series-key={row.key}
                data-active="0"
                onMouseEnter={() => props.onHoverKey?.(row.key)}
                onMouseLeave={() => props.onHoverKey?.(null)}
                style={{
                  ...rowStyle,
                  cursor: 'default',
                }}
              >
                {rowContent}
              </div>
            );
          }
          return (
            <button
              key={row.key}
              type="button"
              data-testid="range-summary-row"
              data-series-key={row.key}
              data-active={isActive ? '1' : '0'}
              title={`点击切换量尺基准为 ${row.label}`}
              onClick={() => props.onSelectKey?.(row.key)}
              onMouseEnter={() => props.onHoverKey?.(row.key)}
              onMouseLeave={() => props.onHoverKey?.(null)}
              style={{
                ...rowStyle,
                width: '100%',
                border: 'none',
                cursor: 'pointer',
              }}
            >
              {rowContent}
            </button>
          );
        })}
      </div>

      {shift && (
        <div
          data-testid="range-spread-shift"
          style={{
            marginTop: 5,
            paddingTop: 5,
            borderTop: `1px solid ${color.hairline}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            fontSize: 11,
            lineHeight: '14px',
          }}
        >
          <span
            style={{
              color: color.mute,
              whiteSpace: 'normal',
              wordBreak: 'break-word',
              minWidth: 0,
            }}
            title={`${shift.baseLabel} vs ${shift.compLabel}（期初 ${shift.startDiffText} → 期末 ${shift.endDiffText}）`}
          >
            vs {shift.compLabel}
          </span>
          <span
            className="tnum"
            style={{
              fontWeight: 600,
              color:
                shift.deltaText === '价差持平'
                  ? color.mute
                  : shift.narrowed
                    ? selectSoftInk
                    : color.attentionInk,
              whiteSpace: 'nowrap',
              flexShrink: 0,
            }}
          >
            {shift.deltaText}
          </span>
        </div>
      )}

      {props.onAskAiRange && (
        <button
          type="button"
          data-testid="range-ask-ai"
          onClick={props.onAskAiRange}
          style={{
            marginTop: 5,
            width: '100%',
            height: 22,
            borderRadius: radius.control,
            border: `1px solid ${selectAccentFaint}`,
            background: selectSoft,
            color: selectSoftInk,
            fontSize: 11,
            fontWeight: 600,
            lineHeight: '14px',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 4,
          }}
        >
          问 PriceAgent 解读区间
        </button>
      )}
    </div>
  );
}
