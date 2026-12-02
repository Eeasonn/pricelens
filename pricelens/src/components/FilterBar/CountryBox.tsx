// ============================================================
// §5.1 框一：国家 —— 地区部 → 国家 级联（dimRegion）。
// 仅 欧亚 → R国 可选、默认选中；其余 27 国置灰（🔒，可见不可点）。
// 切换国家 = 重载该国家维度数据（demo 仅 R国实现）。
// 2026-12-02（第六轮③）：受控下拉抽到 RegionCountrySelect（数据管理台竞品对标 /
// 产品覆盖同款），本文件只剩主图筛选条的状态接线，行为不变。
// ============================================================
import { useMemo } from 'react';
import type { ReactNode } from 'react';
import { useFilters } from '../../state/FiltersContext';
import { dimRegion } from '../../data';
import RegionCountrySelect from './RegionCountrySelect';

export default function CountryBox(): ReactNode {
  const { state, actions } = useFilters();
  const current = useMemo(() => dimRegion.find((r) => r.country_code === state.countryCode), [state.countryCode]);
  // 数据未就绪（dimRegion 为空）时降级：值无法在维表中定位，展示 spec 默认路径文案
  const value = current ? [current.region_code, current.country_code] : undefined;

  return (
    <RegionCountrySelect
      id="scope-country"
      value={value}
      onChange={(path) => {
        const code = path[path.length - 1];
        if (typeof code === 'string') actions.set({ countryCode: code });
      }}
      placeholder={current ? '选择国家' : '欧亚 / R国'}
      ariaLabel="国家"
    />
  );
}
