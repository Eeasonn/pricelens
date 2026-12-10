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
import { Select, Tooltip } from 'antd';
import { useFilters } from '../../state/FiltersContext';
import { useChartContent } from '../../state/chartContent';
import { useConfigVersion } from '../../state/benchmark';
import { dimChannel } from '../../data';
import { defaultPlatformOf } from '../../dataModel/aggregate';

export default function PlatformSelect() {
  const { state, actions } = useFilters();
  const { priceSubview } = useChartContent();
  const compareMode = priceSubview === 'platforms';
  const configVersion = useConfigVersion();
  const cc = state.countryCode;
  const platforms = useMemo(() => [...new Set(dimChannel.filter((c) => c.country_code === cc).map((c) => c.platform))], [cc, configVersion]);
  const fallback = useMemo(() => defaultPlatformOf(cc), [cc, configVersion]);
  const selShop = state.platform?.shopIds[0] ? dimChannel.find((c) => c.channel_id === state.platform!.shopIds[0]) ?? null : null;
  const pinnedSeller = selShop ? state.platform?.seller ?? null : null;
  const multi = state.platform && state.platform.shopIds.length === 0 ? state.platform.platforms : [];
  const value = selShop?.platform ?? multi[0] ?? fallback;
  const tip = compareMode
    ? '当前处于多平台对比，顶部单平台筛选暂不生效；返回多产品对比后恢复'
    : selShop
      ? `旧链接带店铺口径：${selShop.display_name}${pinnedSeller ? ` · ${pinnedSeller}` : ''}。重新选一项即改为平台口径`
      : multi.length > 1
        ? `旧链接带多平台口径：${multi.join('、')}。重新选一项即改为单平台`
        : undefined;
  const select = (
    <Select<string>
      aria-label="平台"
      data-testid="channel-scope-trigger"
      disabled={compareMode}
      value={value ?? undefined}
      options={platforms.map((p) => ({ value: p, label: p }))}
      onChange={(p) => {
        const hasShopOrSeller = Boolean(state.platform?.shopIds.length || state.platform?.seller);
        const isDefault = !hasShopOrSeller && fallback != null && p === fallback;
        actions.set({ platform: isDefault ? null : { platforms: [p], shopIds: [], seller: null } });
      }}
      allowClear={false}
      popupMatchSelectWidth={false}
      getPopupContainer={(t) => (t.parentElement as HTMLElement) ?? document.body}
      style={{ width: '100%' }}
    />
  );
  return tip ? <Tooltip title={tip} styles={{ root: { maxWidth: 360 } }}>{select}</Tooltip> : select;
}
