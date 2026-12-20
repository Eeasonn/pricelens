import { useMemo } from 'react';
import { ConfigProvider, Select } from 'antd';
import { filterBarRowTheme } from '../../components/FilterBar';
import RegionCountrySelect, { buildRegionOptions } from '../../components/FilterBar/RegionCountrySelect';
import { dimRegion } from '../../data';
import { useConfigVersion } from '../../state/benchmark';
import type { OpsCountryOption } from './opsApi';

interface FilterProps {
  testId: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}

export function OpsCountryFilter({
  countries, allowAll, value, label, testId, onChange,
}: FilterProps & { countries: readonly OpsCountryOption[]; allowAll?: boolean }) {
  const version = useConfigVersion();
  const options = useMemo(() => {
    const codes = new Set(countries.map((c) => c.code));
    const regions = buildRegionOptions(dimRegion.filter((r) => codes.has(r.country_code) || !r.enabled));
    // 新增国家可能比看板维表先到，保留运营清单里的入口。
    const other = countries.filter((c) => !dimRegion.some((r) => r.country_code === c.code));
    if (other.length) {
      regions.push({
        value: 'other', label: '其他',
        children: other.map((c) => ({ value: c.code, label: c.name, disabled: false })),
      });
    }
    if (allowAll) regions.unshift({ value: 'ALL', label: '全部国家' });
    return regions;
  }, [countries, allowAll, version]);
  const region = options.find((r) => r.children?.some((c) => c.value === value));
  const path = region ? [region.value, value] : allowAll && value === 'ALL' ? ['ALL'] : undefined;
  return (
    <ConfigProvider theme={filterBarRowTheme}>
      <span className="lpl-ops-country" data-testid={testId}>
        <RegionCountrySelect
          options={options}
          ariaLabel={label}
          placeholder="选择国家"
          value={path}
          showSearch={{ limit: 8 }}
          onChange={(keys) => {
            const next = keys[keys.length - 1];
            if (next && next !== value) onChange(next);
          }}
        />
      </span>
    </ConfigProvider>
  );
}

export function OpsListFilter({
  testId, label, value, onChange, allLabel, items,
}: FilterProps & { allLabel: string; items: readonly string[] }) {
  return (
    <ConfigProvider theme={filterBarRowTheme}>
      <Select
        className="lpl-ops-filter"
        aria-label={label}
        data-testid={testId}
        showSearch
        optionFilterProp="label"
        popupMatchSelectWidth={false}
        listHeight={240}
        value={value}
        onChange={onChange}
        options={[{ label: allLabel, value: 'ALL' }, ...items.map((v) => ({ label: v, value: v }))]}
      />
    </ConfigProvider>
  );
}
