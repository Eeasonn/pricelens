import type { DimProduct } from './types';

/** 显示可以省略空项，标识、比较和写回都必须保留五个位置。 */
export const CONFIG_SLOTS = ['配置1', '配置2', '配置3', '配置4', '配置5'] as const;
export type ConfigTuple = [string, string, string, string, string];
export type ConfigValues = { cat1: string; cat2: string; cat3?: string; cat4?: string; cat5?: string };

export function productConfig(p?: Pick<DimProduct, 'cat1' | 'cat2' | 'cat3' | 'cat4' | 'cat5'> & Partial<Pick<DimProduct, 'romram' | 'industry'>>): ConfigTuple {
  const fields: ConfigTuple = [
    (p?.cat1 ?? '').trim(), (p?.cat2 ?? '').trim(), (p?.cat3 ?? '').trim(),
    (p?.cat4 ?? '').trim(), (p?.cat5 ?? '').trim(),
  ];
  // 早期 V2.1 数据包只下发前三个位置。精确移除结构化前缀，避免拆开 CPU / GPU。
  if (p && p.cat5 === undefined && p.romram && p.romram !== '—') {
    const prefix = fields.slice(0, 3).filter(Boolean).join(' / ');
    if (prefix && p.romram.startsWith(prefix + ' / ')) {
      fields[4] = p.romram.slice(prefix.length + 3).trim();
    } else if (!prefix && (p.industry === 'audio' || p.industry === 'iot' || 'cat3' in p)) {
      fields[4] = p.romram.trim();
    }
  }
  return fields;
}

export function configValues([cat1, cat2, cat3, cat4, cat5]: ConfigTuple): ConfigValues {
  return { cat1, cat2, ...(cat3 && { cat3 }), ...(cat4 && { cat4 }), ...(cat5 && { cat5 }) };
}

export function rowConfig(row: Record<string, string>, prefix = ''): ConfigTuple {
  return CONFIG_SLOTS.map((slot) => (row[prefix + slot] ?? '').trim()) as ConfigTuple;
}
