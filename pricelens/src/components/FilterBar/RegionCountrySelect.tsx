// ============================================================
// 「地区部 → 国家」双层筛选器（受控组件，2026-12-02 第六轮③抽出）：
// 从主图筛选条的 CountryBox 抽出可复用部分——主图 CountryBox 与数据管理台
// （竞品对标 / 产品覆盖）共用同一个下拉：同一份 dimRegion 分组、置灰国家带锁、
// 下拉菜单自适应展开高度与动效。value = [region_code, country_code] 路径，
// onChange 回完整路径（末位是国家编码）。未启用的国家置灰（🔒，可见不可点）——
// 按维表的启用标记，与主图同一规则，不按国家写任何特判。
// ============================================================
import { useEffect, useMemo, useRef, type CSSProperties, type ReactNode } from 'react';
import { Cascader } from 'antd';
import type { CascaderProps } from 'antd';
import { LockOutlined } from '@ant-design/icons';
import { dimRegion } from '../../data';
import type { DimRegion } from '../../dataModel/types';
import { motion } from '../../theme/tokens';
import { prefersReducedMotion } from '../../theme/motion';
import { useConfigVersion } from '../../state/benchmark';

export interface RegionOption {
  value: string;
  label: string;
  children?: CountryOption[];
}

export interface CountryOption {
  value: string;
  label: string;
  disabled: boolean;
}

export function buildRegionOptions(rows: DimRegion[]): RegionOption[] {
  const regions = new Map<string, { name: string; sort: number; countries: CountryOption[] }>();
  for (const r of rows) {
    const region = regions.get(r.region_code) ?? { name: r.region_name, sort: r.sort, countries: [] };
    region.countries.push({ value: r.country_code, label: r.country_name, disabled: !r.enabled });
    regions.set(r.region_code, region);
  }
  return [...regions.entries()]
    .sort((a, b) => a[1].sort - b[1].sort)
    .map(([code, region]) => ({
      value: code,
      label: region.name,
      children: region.countries.sort((a, b) => a.label.localeCompare(b.label, 'zh')),
    }));
}

/** 选项尾缀：置灰国家带锁标（§4.3 禁用态） */
const optionRender: CascaderProps<RegionOption>['optionRender'] = (option) => {
  const disabled = (option as { disabled?: boolean }).disabled;
  return (
    <span>
      {option.label}
      {disabled ? <LockOutlined style={{ fontSize: 10 }} /> : null}
    </span>
  );
};

function CountryDropdown({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const frames = new Map<HTMLElement, number>();
    const fitMenus = (): void => {
      const menus = Array.from(root.querySelectorAll<HTMLElement>('.ant-cascader-menu'));
      for (const menu of menus) {
        const previous = frames.get(menu);
        if (previous != null) cancelAnimationFrame(previous);
        const startHeight = menu.getBoundingClientRect().height;
        menu.style.overflowY = 'visible';
        menu.style.maxHeight = 'none';
        menu.style.transition = prefersReducedMotion() ? 'none' : `height ${motion.base}ms ${motion.enter}`;
        menu.style.height = 'auto';
        const targetHeight = menu.scrollHeight;
        if (prefersReducedMotion() || startHeight === targetHeight) {
          menu.style.height = `${targetHeight}px`;
          frames.delete(menu);
          continue;
        }
        menu.style.height = `${startHeight}px`;
        void menu.offsetHeight;
        frames.set(menu, requestAnimationFrame(() => {
          menu.style.height = `${targetHeight}px`;
          frames.delete(menu);
        }));
      }
    };
    fitMenus();
    const observer = new MutationObserver(fitMenus);
    observer.observe(root, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      for (const frame of frames.values()) cancelAnimationFrame(frame);
      frames.clear();
    };
  }, []);

  return <div ref={ref} data-testid="country-cascader-dropdown">{children}</div>;
}

export function countryOptionMatches(term: string, option: Pick<CountryOption, 'label' | 'value'>): boolean {
  const query = term.trim().toLocaleLowerCase();
  if (!query) return false;
  return option.label.toLocaleLowerCase().includes(query) || option.value.toLocaleLowerCase() === query;
}

function countryPathMatches(term: string, path: RegionOption[]): boolean {
  const country = path[path.length - 1];
  return country ? countryOptionMatches(term, country) : false;
}

export interface RegionCountrySelectProps {
  /** 运营台按服务端清单限定可选范围，其他页面沿用国家维表。 */
  options?: RegionOption[];
  showSearch?: CascaderProps<RegionOption>['showSearch'];
  /** 受控路径：[地区部编码, 国家编码]；undefined = 未选（placeholder 态） */
  value?: string[];
  /** 选择回调：完整路径（末位 = 国家编码） */
  onChange?: (path: string[]) => void;
  size?: 'small' | 'middle';
  placeholder?: string;
  ariaLabel?: string;
  allowClear?: boolean;
  /** 主筛选条历史 id（#scope-country 的既有定位点）；管理台不传 */
  id?: string;
  style?: CSSProperties;
}

export default function RegionCountrySelect({
  value, onChange, size, placeholder, ariaLabel, allowClear = false, id, style, options: suppliedOptions, showSearch,
}: RegionCountrySelectProps): ReactNode {
  const configVersion = useConfigVersion();
  const options = useMemo(() => suppliedOptions ?? buildRegionOptions(dimRegion), [suppliedOptions, configVersion]);
  const effectiveSearch: CascaderProps<RegionOption>['showSearch'] = showSearch === false
    ? false
    : {
        filter: countryPathMatches,
        ...(typeof showSearch === 'object' ? showSearch : {}),
      };
  return (
    <Cascader
      id={id}
      aria-label={ariaLabel}
      options={options}
      showSearch={effectiveSearch}
      value={value}
      placeholder={placeholder}
      optionRender={options.length ? optionRender : undefined}
      popupClassName="lpl-country-cascader-popup"
      popupRender={(menus) => <CountryDropdown>{menus}</CountryDropdown>}
      allowClear={allowClear}
      size={size}
      style={{ width: '100%', ...style }}
      onChange={(keys) => onChange?.(keys as string[])}
    />
  );
}
