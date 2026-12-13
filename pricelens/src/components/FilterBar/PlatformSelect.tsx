// ============================================================
// 平台选择器（2026-12-01 晚 Eason：「不用搞这么复杂的展示，直接和国家筛选器风格一样；只显示平台名字，
// 不要有自动取价选项——我们已经把店铺维度删了，每个平台的价格是唯一的；直接默认选中价格最多的平台，
// 什么都不要写，就单纯地显示」）：
// · 与国家筛选器同款的 antd 下拉，选项 = 当前国家有数据的平台名，别的一概不写
// · 默认 = 该国价格行数最多的平台（引擎侧 defaultPlatformOf 的兜底同一口径；state.platform 为 null 时
//   引擎本就按国家默认平台取数，这里只是把它显示出来）
// · 旧链接若带店铺口径（11-17 的渠道 / 卖家级选择）：触发器显示该店铺所属平台名并在悬停里说明，
//   再选任何一项即覆盖为平台口径（不静默改数据范围）
// ============================================================
import { useMemo } from 'react';
import { UndoOutlined } from '@ant-design/icons';
import { Select, Tooltip } from 'antd';
import { useFilters } from '../../state/FiltersContext';
import { useChartContent } from '../../state/chartContent';
import { useConfigVersion } from '../../state/benchmark';
import { dimChannel } from '../../data';
import { defaultPlatformOf } from '../../dataModel/aggregate';
import { color, fontSize, radius, selectAccent, selectSoft, selectSoftInk } from '../../theme/tokens';
import { FILTER_BAR_CONTROL_H } from './index';

export default function PlatformSelect() {
  const { state, actions } = useFilters();
  const { priceSubview } = useChartContent();
  const compareMode = priceSubview === 'platforms';
  const configVersion = useConfigVersion();
  const cc = state.countryCode;
  const platforms = useMemo(() => [...new Set(dimChannel.filter((c) => c.country_code === cc).map((c) => c.platform))], [cc, configVersion]);
  const fallback = useMemo(() => defaultPlatformOf(cc), [cc, configVersion]);
  const selShop = state.platform?.shopIds[0] ? dimChannel.find((c) => c.channel_id === state.platform!.shopIds[0]) ?? null : null;
  const pinnedSeller = state.platform?.seller ?? null;
  const multi = state.platform && state.platform.shopIds.length === 0 ? state.platform.platforms : [];
  const hasLegacyScope = Boolean(state.platform?.shopIds.length || state.platform?.seller || multi.length > 1);
  const value = selShop?.platform ?? multi[0] ?? fallback;

  const applyPlatform = (p: string): void => {
    const isDefault = fallback != null && p === fallback;
    actions.set({
      platform: isDefault ? null : { platforms: [p], shopIds: [], seller: null },
      platformScopeNotice: null,
    });
  };

  const tip = compareMode
    ? '当前处于多平台对比，顶部单平台筛选暂不生效；返回多产品对比后恢复'
    : selShop
      ? `旧链接带店铺口径：${selShop.display_name}${pinnedSeller ? ` · ${pinnedSeller}` : ''}。重新选一项或点右侧恢复平台口径`
      : pinnedSeller
        ? `旧链接带卖家口径：${pinnedSeller}。重新选一项或点右侧恢复平台口径`
        : multi.length > 1
          ? `旧链接带多平台口径：${multi.join('、')}。重新选一项或点右侧改为单平台`
          : undefined;

  const select = (
    <Select<string>
      aria-label="平台"
      data-testid="channel-scope-trigger"
      disabled={compareMode}
      value={value ?? undefined}
      options={platforms.map((p) => ({ value: p, label: p }))}
      onChange={applyPlatform}
      onSelect={applyPlatform}
      popupRender={(menu) =>
        hasLegacyScope && value ? (
          <div>
            <div style={{ padding: '4px 4px 2px', borderBottom: `1px solid ${color.hairline}` }}>
              <button
                type="button"
                data-testid="platform-reset-scope"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => applyPlatform(value)}
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '5px 8px',
                  border: `1px solid ${selectAccent}`,
                  borderRadius: radius.control,
                  background: selectSoft,
                  color: selectSoftInk,
                  font: 'inherit',
                  fontSize: fontSize.caption,
                  fontWeight: 600,
                  cursor: 'pointer',
                  textAlign: 'left',
                  whiteSpace: 'nowrap',
                }}
              >
                <UndoOutlined aria-hidden style={{ fontSize: 11 }} />
                <span>恢复平台口径（{value}）</span>
              </button>
            </div>
            {menu}
          </div>
        ) : (
          menu
        )
      }
      allowClear={false}
      popupMatchSelectWidth={false}
      getPopupContainer={(t) => (t.parentElement as HTMLElement) ?? document.body}
      style={{ flex: '1 1 0', minWidth: 0, width: '100%' }}
    />
  );

  const wrappedSelect = tip ? <Tooltip title={tip} styles={{ root: { maxWidth: 360 } }}>{select}</Tooltip> : select;

  if (hasLegacyScope && !compareMode && value != null) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, width: '100%', minWidth: 0 }}>
        {wrappedSelect}
        <Tooltip title={`恢复平台口径（${value}）`}>
          <button
            type="button"
            data-testid="platform-clear-legacy"
            aria-label={`恢复平台口径（${value}）`}
            onClick={() => applyPlatform(value)}
            style={{
              width: FILTER_BAR_CONTROL_H,
              height: FILTER_BAR_CONTROL_H,
              padding: 0,
              flexShrink: 0,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: radius.control,
              border: `1px solid ${selectAccent}`,
              background: selectSoft,
              color: selectSoftInk,
              cursor: 'pointer',
            }}
          >
            <UndoOutlined aria-hidden style={{ fontSize: 11 }} />
          </button>
        </Tooltip>
      </div>
    );
  }

  return wrappedSelect;
}
