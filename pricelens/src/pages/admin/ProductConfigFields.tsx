import { AutoComplete, Input, Select } from 'antd';
import { color } from '../../theme/tokens';
import { OPS_INDUSTRY_COLUMNS, type OpsIndustry, type OpsIndustryColumn } from '../ops/opsConfig';
import { adminFont } from './adminUi';

export function fieldsForIndustry(industry: string): readonly OpsIndustryColumn[] {
  return OPS_INDUSTRY_COLUMNS[industry as OpsIndustry] ?? [];
}

export const clearConfig = { 配置1: '', 配置2: '', 配置3: '', 配置4: '', 配置5: '' };

const examples: Record<string, string> = {
  'ROM+RAM': '如 12+512GB',
  'CPU/GPU': '如 Intel Core Ultra 7',
  表盘大小: '如 46mm',
  材质: '如 titanium',
  颜色: '仅填写需要单独跟踪的颜色',
};

/** 产品树、链接和销量使用运营台的同一份产业字段定义。 */
export default function ProductConfigFields({
  industry, values, suggestions, prefix = '', onChange,
}: {
  industry: string;
  values: Partial<typeof clearConfig>;
  suggestions: readonly string[];
  prefix?: string;
  onChange: (field: OpsIndustryColumn['slot'], value: string) => void;
}) {
  return fieldsForIndustry(industry).map(({ slot, label, presets }) => {
    const value = values[slot] ?? '';
    const name = prefix + slot;
    const isEnum = label === '网络制式' || label === '屏幕工艺';
    const opts = value && !presets.includes(value) ? [value, ...presets] : presets;
    const suggest = value.trim() ? suggestions.filter((s) => s.toLowerCase().includes(value.trim().toLowerCase())).slice(0, 6) : [];
    return (
      <div key={slot}>
        <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>
          {slot}（{label === '颜色' ? '特殊颜色' : label}，选填）
        </div>
        {slot === '配置1' ? (
          <AutoComplete
            size="small"
            popupMatchSelectWidth={false}
            style={{ width: '100%' }}
            value={value}
            options={suggest.map((v) => ({ value: v, label: v }))}
            onChange={(v) => onChange(slot, String(v ?? ''))}
          >
            <Input size="small" aria-label={name} placeholder={examples[label]} />
          </AutoComplete>
        ) : isEnum ? (
          <Select
            size="small"
            allowClear
            aria-label={name}
            placeholder={presets.join(' / ')}
            style={{ width: '100%' }}
            value={value || undefined}
            options={opts.map((v) => ({ value: v, label: v }))}
            onChange={(v) => onChange(slot, v ?? '')}
          />
        ) : (
          <Input size="small" aria-label={name} placeholder={examples[label]} value={value} onChange={(e) => onChange(slot, e.target.value)} />
        )}
      </div>
    );
  });
}
