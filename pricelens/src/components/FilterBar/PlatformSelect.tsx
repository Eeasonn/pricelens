// ============================================================
// 平台选择器 · 单层（2026-12-01 Eason「只有平台选择，不要到店铺粒度，也不要有多层级」；
// Figma 方案 A v3 F2-1 ~ F2-3）：「自动取价」+ 当前国家有数据的平台，没有渠道层、卖家层、行尾 ›。
// · 自动取价 = 和平台并列的选项，放第一位并附一行规则（每周取默认平台池最低价）；
// · 平台行：平台名 + 「默认池」（参与自动取价的平台）+ 「N 周有价」；点行 = 选中并关闭；
// · 超过 8 个平台才出现搜索；列表最多 8 行，之后只纵向滚动。
// 值域：自动 = state.platform null；指定平台 = { platforms: [p], shopIds: [], seller: null }。
// 旧链接若带店铺口径（11-17 的渠道 / 卖家级选择）仍按原口径取数——触发器显示「平台 · 店铺口径」
// 并在悬停里说明，再选任何一项即覆盖为新口径（不静默改数据范围）。
// ============================================================
import { useMemo, useState, type ReactNode } from 'react';
import { Input, Popover, Tooltip } from 'antd';
import { CheckOutlined, DownOutlined, LineChartOutlined, SearchOutlined } from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import { dimChannel, factPriceWeekly } from '../../data';
import type { DimChannel } from '../../dataModel/types';
import { defaultPlatformAnchorOf, effectiveChannelIds } from '../../dataModel/aggregate';
import { color, font, radius, selectSoft, selectSoftInk } from '../../theme/tokens';
import { useNarrowViewport } from '../../state/useNarrowViewport';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;
const SEARCH_THRESHOLD = 8;
const MAX_ROWS = 8;

export default function PlatformSelect() {
  const { state, actions } = useFilters();
  const cc = state.countryCode;
  const narrow = useNarrowViewport();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  // 当前国家有数据的平台（维表序去重）
  const platforms = useMemo(() => [...new Set(dimChannel.filter((c) => c.country_code === cc).map((c) => c.platform))], [cc]);
  // 默认平台池（参与自动取价）：该国自动口径的有效渠道 → 平台
  const defaultPool = useMemo(() => {
    const channels = new Set(effectiveChannelIds(cc, null));
    return new Set(dimChannel.filter((c) => c.country_code === cc && channels.has(c.channel_id)).map((c) => c.platform));
  }, [cc]);
  // 各平台在该国的有价周数
  const weeksByPlatform = useMemo(() => {
    const byChannel = new Map<string, string>();
    for (const c of dimChannel) if (c.country_code === cc) byChannel.set(c.channel_id, c.platform);
    const weeks = new Map<string, Set<string>>();
    for (const row of factPriceWeekly) {
      if (row.country_code !== cc || row.price_usd == null) continue;
      const p = byChannel.get(row.channel_id);
      if (!p) continue;
      let set = weeks.get(p);
      if (!set) weeks.set(p, (set = new Set()));
      set.add(row.week_id);
    }
    const out = new Map<string, number>();
    for (const [p, set] of weeks) out.set(p, set.size);
    return out;
  }, [cc]);

  const selShop = state.platform?.shopIds[0] ? dimChannel.find((c) => c.channel_id === state.platform!.shopIds[0]) ?? null : null;
  const selSeller = selShop ? state.platform?.seller ?? null : null;
  const selPlatforms = state.platform && state.platform.shopIds.length === 0 ? state.platform.platforms : [];
  const isAuto = state.platform == null || (state.platform.platforms.length === 0 && state.platform.shopIds.length === 0);
  const selectedPlatform = selShop?.platform ?? selPlatforms[0] ?? null;
  const pinnedShop = selShop != null;
  const multi = selPlatforms.length > 1 ? selPlatforms.join('、') : null;
  const anchor = defaultPlatformAnchorOf(cc);
  const poolText = [...defaultPool].join(' / ') || '暂无';

  const triggerLabel = isAuto
    ? `自动取价${platforms.length ? ` · ${platforms.length} 平台` : ''}`
    : pinnedShop
      ? `${selShop!.platform} · 店铺口径`
      : multi ?? selectedPlatform ?? '未筛选';
  const triggerTip = pinnedShop
    ? `旧链接带店铺口径：${selShop!.display_name}${selSeller ? ` · ${selSeller}` : ''}。重新选一项即可改为平台口径`
    : isAuto
      ? `自动取价：每周取默认平台池（${poolText}）里的最低价`
      : `只看 ${triggerLabel} 的价格`;

  const commit = (next: Parameters<typeof actions.set>[0]['platform']): void => {
    actions.set({ platform: next });
    setOpen(false);
    setQuery('');
  };
  const q = query.trim().toLowerCase();
  const rows = platforms.filter((p) => !q || p.toLowerCase().includes(q));
  const showSearch = platforms.length > SEARCH_THRESHOLD;
  const listMaxH = MAX_ROWS * 36;

  const optionRow = (key: string, selected: boolean, onPick: () => void, body: ReactNode) => (
    <div
      key={key}
      role="option"
      aria-selected={selected}
      data-testid={`platform-option-${key}`}
      className="lpl-picker-row"
      onClick={onPick}
      tabIndex={0}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(); } }}
      style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 36, padding: '6px 10px', borderRadius: radius.control, background: selected ? selectSoft : 'transparent', cursor: 'pointer', outline: 'none' }}
    >
      {body}
      <span style={{ marginLeft: 'auto', width: 16, flexShrink: 0, color: selectSoftInk }}>{selected ? <CheckOutlined aria-hidden style={{ fontSize: 12 }} /> : null}</span>
    </div>
  );

  return (
    <Popover
      trigger="click"
      open={open}
      onOpenChange={(next) => { setOpen(next); if (!next) setQuery(''); }}
      arrow={false}
      placement="bottomRight"
      destroyOnHidden
      getPopupContainer={(t) => (t.parentElement as HTMLElement) ?? document.body}
      zIndex={1600}
      styles={{ body: { padding: 6 } as const }}
      content={(
        <div role="listbox" aria-label="平台" data-testid="platform-select-list" style={{ width: narrow ? 'min(300px, calc(100vw - 48px))' : 300, fontSize: 12 }}>
          {showSearch && (
            <Input
              size="small"
              allowClear
              prefix={<SearchOutlined style={{ color: color.mute, fontSize: 12 }} />}
              placeholder="搜索平台"
              aria-label="搜索平台"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              style={{ marginBottom: 6 }}
            />
          )}
          {optionRow('auto', isAuto, () => commit(null), (
            <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600, color: color.ink }}>
                <LineChartOutlined aria-hidden style={{ fontSize: 13, color: selectSoftInk }} />自动取价
              </span>
              <span style={{ fontSize: 11, color: color.mute, paddingLeft: 19 }}>每周取默认平台池最低价 · {poolText}</span>
            </span>
          ))}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, height: 28, padding: '0 10px', marginTop: 2, borderTop: `1px solid ${color.hairline}`, borderBottom: `1px solid ${color.hairline}` }}>
            <span style={{ fontSize: 12, color: color.body }}>指定平台 · 只看该平台价格</span>
            <span className="tnum" style={{ ...NUM, marginLeft: 'auto', fontSize: 11, color: color.mute }}>{platforms.length} 个</span>
          </div>
          <div style={{ maxHeight: listMaxH, overflowY: 'auto' }}>
            {rows.length === 0 && <div style={{ padding: '10px 12px', fontSize: 12, color: color.mute }}>没有匹配的平台</div>}
            {rows.map((p) => optionRow(p, !isAuto && selectedPlatform === p, () => commit({ platforms: [p], shopIds: [], seller: null }), (
              <>
                <span style={{ fontSize: 13, fontWeight: 500, color: selectedPlatform === p && !isAuto ? selectSoftInk : color.ink }}>{p}</span>
                {defaultPool.has(p) && (
                  <Tooltip title={`默认池：自动取价会在 ${p} 等平台间取每周最低价`}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', height: 16, padding: '0 5px', borderRadius: radius.pill, border: `1px solid ${color.hairline}`, fontSize: 11, lineHeight: '14px', color: color.mute, whiteSpace: 'nowrap' }}>默认池</span>
                  </Tooltip>
                )}
                <span className="tnum" data-testid={`platform-weeks-${p}`} style={{ ...NUM, fontSize: 11, color: color.mute, whiteSpace: 'nowrap' }}>{weeksByPlatform.get(p) ?? 0} 周有价</span>
              </>
            )))}
          </div>
        </div>
      )}
    >
      <Tooltip title={triggerTip} styles={{ root: { maxWidth: 360 } }}>
        <button
          type="button"
          data-testid="channel-scope-trigger"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label="平台"
          style={{ width: '100%', minWidth: 0, height: 32, display: 'flex', alignItems: 'center', gap: 8, padding: `0 12px`, border: `1px solid ${open ? '#0070f3' : color.hairline}`, borderRadius: radius.control, background: color.canvas, cursor: 'pointer', font: 'inherit' }}
        >
          <span className="tnum lpl-ellipsis" style={{ ...NUM, fontSize: 13, color: color.ink, textAlign: 'left' }}>{triggerLabel}</span>
          <DownOutlined style={{ marginLeft: 'auto', fontSize: 10, color: color.mute, flexShrink: 0 }} />
        </button>
      </Tooltip>
    </Popover>
  );
}
