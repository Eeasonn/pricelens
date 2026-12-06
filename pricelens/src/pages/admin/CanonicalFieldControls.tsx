// ============================================================
// 标准产品名（传播名 + 型号）与标准国家受控录入组件（Batch 4）：
// 100% 动态读取 dimProduct / dimRegion / treeRows，零硬编码品牌 / 型号 / 国家；
// 同时牵引录入时按「传播名 / 型号 / 模糊似曾相识」匹配已有标准品名，防同一产品 split。
// ============================================================
import { useMemo, type CSSProperties, type KeyboardEvent } from 'react';
import { AutoComplete, Button, Input, Select } from 'antd';
import { dimProduct, dimRegion } from '../../data';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import { brandLabelOf } from '../../dataModel/displayName';
import type { TableRow } from '../../data/adminApi';
import { color, radius, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { adminFont } from './adminUi';

/** 实体对齐键（与服务端 V.nk 同口径）：NFKC → 小写 → 去英寸/空白与标点，保留 + */
export function normalizeEntityKey(raw: string): string {
  return String(raw ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/英寸/g, '')
    .replace(/'/g, '')
    .replace(/[\s–—/\\()（）[\]【】"'“”‘’,，.。·:：;；|、\-_`]+/g, '');
}

function bigramDice(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const bi = (s: string): Map<string, number> => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i += 1) {
      const g = s.slice(i, i + 2);
      m.set(g, (m.get(g) ?? 0) + 1);
    }
    return m;
  };
  const ma = bi(a);
  const mb = bi(b);
  let overlap = 0;
  for (const [k, ca] of ma) overlap += Math.min(ca, mb.get(k) ?? 0);
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}

export interface CanonicalProductOption {
  value: string;
  brand: string;
  model: string;
  marketingName: string;
  series: string;
  industry: string;
  isOwn: boolean;
  searchText: string;
}

export function canonicalProductOptions(opts: {
  industry?: string;
  brand?: string;
  treeRows?: readonly TableRow[];
} = {}): CanonicalProductOption[] {
  const indFilter = (opts.industry ?? '').trim();
  const brandFilter = (opts.brand ?? '').trim().toLowerCase();
  const map = new Map<string, CanonicalProductOption>();

  const push = (p: { industry: string; brand: string; model: string; marketingName: string; series: string; isOwn: boolean }): void => {
    if (!p.model) return;
    if (indFilter && p.industry && p.industry !== indFilter) return;
    if (brandFilter && p.brand && p.brand.toLowerCase() !== brandFilter) return;
    const key = `${p.industry}|${p.brand}|${p.model}`;
    if (map.has(key)) return;
    map.set(key, {
      value: p.model,
      ...p,
      searchText: `${brandLabelOf(p.brand)} ${p.brand} ${p.marketingName} ${p.model} ${p.series}`.toLowerCase(),
    });
  };

  for (const p of dimProduct) {
    push({
      industry: INDUSTRY_LABELS[p.industry] ?? p.industry,
      brand: p.brand,
      model: p.model_name,
      marketingName: (p.marketing_name ?? '').trim(),
      series: p.series,
      isOwn: p.is_own,
    });
  }
  for (const r of opts.treeRows ?? []) {
    push({
      industry: (r['产业'] ?? '').trim(),
      brand: (r['品牌'] ?? '').trim(),
      model: (r['型号'] ?? '').trim(),
      marketingName: (r['传播名'] ?? '').trim(),
      series: (r['系列'] ?? '').trim(),
      isOwn: (r['是否我司'] ?? '').trim() === '是',
    });
  }

  return [...map.values()].sort(
    (a, b) => Number(b.isOwn) - Number(a.isOwn) || a.brand.localeCompare(b.brand, 'en') || a.model.localeCompare(b.model, 'en', { numeric: true }),
  );
}

export interface SimilarModelHit {
  option: CanonicalProductOption;
  matchType: 'exact_nk' | 'marketing_name' | 'fuzzy';
  score: number;
}

export function findSimilarModels(
  rawInput: string,
  opts: { industry?: string; brand?: string; treeRows?: readonly TableRow[] } = {},
): SimilarModelHit[] {
  const trimmed = rawInput.trim();
  const key = normalizeEntityKey(trimmed);
  if (!key) return [];
  const brandTrim = (opts.brand ?? '').trim();
  const brandLow = brandTrim.toLowerCase();
  const combinedKey = brandTrim ? normalizeEntityKey(`${brandTrim} ${trimmed}`) : '';
  const all = canonicalProductOptions({ industry: opts.industry, treeRows: opts.treeRows });

  // 如果已完全精准命中同一品牌+型号，则不发出「疑似重复」告警
  const exact = all.some(
    (o) => o.model === trimmed && (!brandLow || o.brand.toLowerCase() === brandLow),
  );
  if (exact) return [];

  const hits: SimilarModelHit[] = [];
  for (const opt of all) {
    const sameBrand = !brandLow || opt.brand.toLowerCase() === brandLow;
    const mKey = normalizeEntityKey(opt.model);
    const mktKey = normalizeEntityKey(opt.marketingName);

    if (mKey && mKey === key && sameBrand && opt.model !== trimmed) {
      hits.push({ option: opt, matchType: 'exact_nk', score: 1 });
      continue;
    }
    if (mktKey && (mktKey === key || (combinedKey && mktKey === combinedKey))) {
      if (sameBrand || (brandLow && mktKey.includes(brandLow))) {
        hits.push({ option: opt, matchType: 'marketing_name', score: 0.98 });
        continue;
      }
    }
    if (sameBrand) {
      const sModel = mKey ? bigramDice(key, mKey) : 0;
      const sMkt = mktKey ? bigramDice(key, mktKey) : 0;
      const best = Math.max(sModel, sMkt);
      if (best >= 0.72) {
        hits.push({ option: opt, matchType: 'fuzzy', score: Math.round(best * 1000) / 1000 });
      }
    }
  }

  return hits
    .sort((a, b) => b.score - a.score || a.option.model.localeCompare(b.option.model, 'en'))
    .slice(0, 4);
}

export interface CanonicalCountryOption {
  value: string;
  label: string;
  name: string;
  currency: string;
  region: string;
}

export function canonicalCountryOptions(): CanonicalCountryOption[] {
  return [...dimRegion]
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.sort - b.sort)
    .map((r) => ({
      value: r.country_code,
      label: `${r.country_name}（${r.country_code}${r.currency ? ` · ${r.currency}` : ''}）${r.enabled ? '' : ' · 停用'}`,
      name: r.country_name,
      currency: r.currency ?? '',
      region: r.region_name,
    }));
}

export interface CanonicalModelSelectProps {
  value: string;
  onChange: (next: string) => void;
  onAdopt?: (opt: CanonicalProductOption) => void;
  industry?: string;
  brand?: string;
  treeRows?: readonly TableRow[];
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  inlineHint?: boolean;
  style?: CSSProperties;
  onBlur?: () => void;
  onPressEnter?: () => void;
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
}

export function CanonicalModelSelect({
  value,
  onChange,
  onAdopt,
  industry,
  brand,
  treeRows,
  placeholder = '输入或从标准产品名选取',
  ariaLabel = '型号',
  disabled = false,
  autoFocus = false,
  inlineHint = true,
  style,
  onBlur,
  onPressEnter,
  onKeyDown,
}: CanonicalModelSelectProps) {
  const options = useMemo(
    () => canonicalProductOptions({ industry, brand, treeRows }),
    [industry, brand, treeRows],
  );
  const similar = useMemo(
    () => (inlineHint ? findSimilarModels(value, { industry, brand, treeRows }) : []),
    [inlineHint, value, industry, brand, treeRows],
  );
  const topHit = similar[0] ?? null;
  const byValue = useMemo(() => new Map(options.map((o) => [o.value, o])), [options]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, ...style }}>
      <AutoComplete
        size="small"
        value={value}
        disabled={disabled}
        popupMatchSelectWidth={false}
        style={{ width: '100%' }}
        options={options.map((o) => ({
          value: o.value,
          searchText: o.searchText,
          label: (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: space.sm, fontSize: adminFont.body }}>
              <span style={{ color: color.ink, fontWeight: 500 }}>
                {o.marketingName || o.model}
              </span>
              <span style={{ color: color.mute }}>
                {brandLabelOf(o.brand)} · {o.model}{o.series ? ` · ${o.series}` : ''}
              </span>
            </div>
          ),
        }))}
        filterOption={(input, opt) => {
          const q = input.trim().toLowerCase();
          if (!q) return true;
          const st = String((opt as { searchText?: string } | undefined)?.searchText ?? opt?.value ?? '');
          return st.includes(q);
        }}
        onChange={(next) => onChange(String(next ?? ''))}
        onSelect={(val) => {
          const hit = byValue.get(String(val));
          if (hit) {
            if (onAdopt) onAdopt(hit);
            else onChange(hit.model);
          }
        }}
      >
        <Input
          size="small"
          autoFocus={autoFocus}
          placeholder={placeholder}
          aria-label={ariaLabel}
          onBlur={onBlur}
          onPressEnter={onPressEnter}
          onKeyDown={onKeyDown}
        />
      </AutoComplete>
      {topHit && (
        <div
          role="status"
          data-testid="canonical-model-hint"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-start',
            gap: 4,
            padding: '6px 8px',
            lineHeight: 1.45,
            borderRadius: radius.control,
            background: selectSoft,
            border: `1px solid ${color.hairline}`,
            fontSize: adminFont.note,
            color: selectSoftInk,
          }}
        >
          <span>
            {topHit.matchType === 'marketing_name'
              ? `该写法对应已有传播名「${topHit.option.marketingName}」（标准型号：${topHit.option.model}）`
              : `已有相近标准型号「${topHit.option.model}」${topHit.option.marketingName ? `（${topHit.option.marketingName}）` : ''}，建议统一以免拆分为两款`}
          </span>
          <Button
            size="small"
            type="link"
            data-testid="canonical-adopt-model"
            style={{ padding: 0, height: 'auto', fontSize: adminFont.note, fontWeight: 600, color: selectSoftInk }}
            onClick={() => {
              if (onAdopt) onAdopt(topHit.option);
              else onChange(topHit.option.model);
            }}
          >
            采用已有标准名
          </Button>
        </div>
      )}
    </div>
  );
}

export interface CanonicalCountrySelectProps {
  value?: string | string[];
  onChange: (next: string | string[]) => void;
  mode?: 'multiple';
  placeholder?: string;
  ariaLabel?: string;
  allowClear?: boolean;
  style?: CSSProperties;
}

export function CanonicalCountrySelect({
  value,
  onChange,
  mode,
  placeholder = '选择标准国家',
  ariaLabel = '国家选择',
  allowClear = true,
  style,
}: CanonicalCountrySelectProps) {
  const options = useMemo(() => canonicalCountryOptions(), []);
  return (
    <Select
      size="small"
      showSearch
      allowClear={allowClear}
      mode={mode}
      popupMatchSelectWidth={false}
      optionFilterProp="label"
      value={value}
      onChange={onChange as (v: unknown) => void}
      options={options}
      placeholder={placeholder}
      aria-label={ariaLabel}
      style={{ width: '100%', ...style }}
    />
  );
}
