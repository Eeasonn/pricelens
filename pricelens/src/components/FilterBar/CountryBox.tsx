// ============================================================
// §5.1 框一：国家 —— 地区部 → 国家 级联（dimRegion）。
// 哪些国家可选由维表的启用标记决定：启用的可选、未启用的带锁置灰（🔒，可见不可点），不按国家写任何特判。
// 切换国家 = 重载该国家维度数据。
// 2026-12-02（第六轮③）：受控下拉抽到 RegionCountrySelect（数据管理台竞品对标 /
// 产品覆盖同款），本文件只剩主图筛选条的状态接线，行为不变。
// ============================================================
import { useMemo } from 'react';
import type { ReactNode } from 'react';
import { useFilters } from '../../state/FiltersContext';
import { useConfigVersion } from '../../state/benchmark';
import { dimRegion } from '../../data';
import RegionCountrySelect from './RegionCountrySelect';

export default function CountryBox(): ReactNode {
  const { state, actions } = useFilters();
  const configVersion = useConfigVersion();
  const current = useMemo(() => dimRegion.find((r) => r.country_code === state.countryCode), [state.countryCode, configVersion]);
  // 数据未就绪（dimRegion 为空）时值为空，只显示通用占位符——不写死某个国家（2026-12-04 审计修复 D-14）
  const value = current ? [current.region_code, current.country_code] : undefined;

  return (
    <RegionCountrySelect
      id="scope-country"
      value={value}
      onChange={(path) => {
        const code = path[path.length - 1];
        if (typeof code === 'string') actions.set({ countryCode: code });
      }}
      placeholder="选择国家"
      ariaLabel="国家"
    />
  );
}
