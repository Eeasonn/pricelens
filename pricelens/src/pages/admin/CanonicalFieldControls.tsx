// ============================================================
// 标准产品名（传播名 + 型号）与标准国家受控录入组件（Batch 4）：
// 100% 动态读取 dimProduct / dimRegion / treeRows，零硬编码品牌 / 型号 / 国家；
// 同时牵引录入时按「传播名 / 型号 / 模糊似曾相识」匹配已有标准品名，防同一产品 split。
// ============================================================
import { useMemo, type CSSProperties, type KeyboardEvent } from 'react';
import { AutoComplete, Button, Input, Select } from 'antd';
import { dimProduct, dimRegion } from '../../data';
import { useConfigVersion } from '../../state/benchmark';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import { brandLabelOf } from '../../dataModel/displayName';
import type { TableRow } from '../../data/adminApi';
import { color, radius, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { adminFont } from './adminUi';

/** 品牌中英文别名归一化 */
const BRAND_ALIASES: Record<string, string> = {
  华为: 'HUAWEI',
  huawei: 'HUAWEI',
  苹果: 'APPLE',
  apple: 'APPLE',
  三星: 'SAMSUNG',
  samsung: 'SAMSUNG',
  荣耀: 'HONOR',
  honor: 'HONOR',
  小米: 'XIAOMI',
  xiaomi: 'XIAOMI',
};

const BRAND_ALIAS_GROUPS = new Map<string, string[]>();
for (const [k, v] of Object.entries(BRAND_ALIASES)) {
  const list = BRAND_ALIAS_GROUPS.get(v) ?? [];
  if (!list.includes(k)) list.push(k);
  if (!list.includes(v.toLowerCase())) list.push(v.toLowerCase());
  BRAND_ALIAS_GROUPS.set(v, list);
}

/** 品牌别名归一化（如 华为/huawei -> HUAWEI）；若传入 knownBrands 则优先对齐已知写法 */
export function normalizeBrandAlias(rawBrand: string, knownBrands?: Iterable<string>): string {
  const s = String(rawBrand ?? '').trim();
  if (!s) return '';
  const canon = BRAND_ALIASES[s.toLowerCase()] ?? BRAND_ALIASES[normalizeEntityKey(s)];
  if (knownBrands) {
    const target = canon ?? s;
    const tLow = target.toLowerCase();
    const tNk = normalizeEntityKey(target);
    for (const kb of knownBrands) {
      if (kb === target || kb.toLowerCase() === tLow || (tNk && normalizeEntityKey(kb) === tNk)) {
        return kb;
      }
    }
  }
  return canon ?? s;
}

/** 剥离型号开头的重复品牌前缀（支持品牌及其已知中英文别名） */
export function stripBrandPrefix(modelText: string, ...brands: (string | undefined)[]): string {
  const txt = String(modelText ?? '').trim().replace(/\s+/g, ' ');
  if (!txt) return '';
  const seen = new Set<string>();
  const prefixes: string[] = [];
  for (const b of brands) {
    const bs = String(b ?? '').trim();
    if (!bs) continue;
    const canon = normalizeBrandAlias(bs);
    const cands = [bs, canon, ...(BRAND_ALIAS_GROUPS.get(canon) ?? [])];
    for (const p of cands) {
      const ps = p.trim();
      if (ps && !seen.has(ps.toLowerCase())) {
        seen.add(ps.toLowerCase());
        prefixes.push(ps);
      }
    }
  }
  if (!prefixes.length) return txt;
  prefixes.sort((a, b) => b.length - a.length);
  for (const p of prefixes) {
    const hasCjk = /[\u4e00-\u9fff]/.test(p);
    const escaped = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`^${escaped}${hasCjk ? '[\\s\\-_/·:：]*' : '[\\s\\-_/·:：]+'}(.+)$`, 'i');
    const m = re.exec(txt);
    if (m && m[1].trim()) return m[1].trim();
  }
  return txt;
}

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

function lcsRatio(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const n = a.length;
  const m = b.length;
  let prev = new Array<number>(m + 1).fill(0);
  let curr = new Array<number>(m + 1).fill(0);
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      curr[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], curr[j - 1]);
    }
    [prev, curr] = [curr, prev];
    curr.fill(0);
  }
  return (2 * prev[m]) / (n + m);
}

function tokenizeModel(raw: string): string[] {
  const norm = String(raw ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/英寸/g, '')
    .replace(/['"]/g, '');
  return norm.match(/[a-z0-9+]+(?:\.[0-9]+)?|[\u4e00-\u9fff]+/g) ?? [];
}

function combinedModelSimilarity(aText: string, bText: string): number {
  const aNk = normalizeEntityKey(aText);
  const bNk = normalizeEntityKey(bText);
  if (!aNk || !bNk) return 0;
  if (aNk === bNk) return 1;
  const charSim = Math.max(bigramDice(aNk, bNk), lcsRatio(aNk, bNk));
  const ta = tokenizeModel(aText);
  const tb = tokenizeModel(bText);
  if (ta.length && tb.length) {
    const sa = new Set(ta);
    const sb = new Set(tb);
    let inter = 0;
    for (const x of sa) if (sb.has(x)) inter += 1;
    const union = sa.size + sb.size - inter;
    const jaccard = union > 0 ? inter / union : 0;
    const sortedA = [...ta].sort().join('');
    const sortedB = [...tb].sort().join('');
    const sortedChar = Math.max(bigramDice(sortedA, sortedB), lcsRatio(sortedA, sortedB));
    const tokenSim = 0.5 * jaccard + 0.5 * sortedChar;
    return Math.max(charSim, 0.3 * charSim + 0.7 * tokenSim);
  }
  return charSim;
}

const GEN_NUM_RE = /(?<![0-9.])([0-9]+)(?![0-9.]|mm\b|gb\b|tb\b|hz\b|mah\b|w\b)/gi;

function generationSignature(text: string): { skel: string; nums: number[] } {
  const norm = String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
  const nums: number[] = [];
  const skel = norm
    .replace(GEN_NUM_RE, (_all, g1: string) => {
      nums.push(Number(g1));
      return '{N}';
    })
    .replace(/\s+/g, ' ')
    .trim();
  return { skel, nums };
}

/** 相邻代际守卫：检测是否仅末尾代际整数相差一个代际步长（如 Pura 70 vs Pura 80、iPhone 17 vs 18） */
export function isGenerationSiblingModel(aText: string, bText: string): boolean {
  const a = generationSignature(aText);
  const b = generationSignature(bText);
  if (!a.skel || a.skel !== b.skel || !a.nums.length || a.nums.length !== b.nums.length) return false;
  const diffs: number[] = [];
  for (let i = 0; i < a.nums.length; i += 1) {
    if (a.nums[i] !== b.nums[i]) diffs.push(i);
  }
  if (diffs.length !== 1 || diffs[0] !== a.nums.length - 1) return false;
  const x = a.nums[diffs[0]];
  const y = b.nums[diffs[0]];
  const d = Math.abs(x - y);
  if (d === 1 && Math.max(x, y) <= 2100) return true;
  if (d === 10 && x % 10 === 0 && y % 10 === 0 && Math.min(x, y) >= 10 && Math.max(x, y) <= 200) return true;
  if (d === 100 && x % 100 === 0 && y % 100 === 0 && Math.min(x, y) >= 100 && Math.max(x, y) <= 900) return true;
  return false;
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
  const brandCanon = normalizeBrandAlias(opts.brand ?? '').toLowerCase();
  const map = new Map<string, CanonicalProductOption>();

  const push = (p: { industry: string; brand: string; model: string; marketingName: string; series: string; isOwn: boolean }): void => {
    if (!p.model) return;
    if (indFilter && p.industry && p.industry !== indFilter) return;
    if (brandCanon && p.brand && normalizeBrandAlias(p.brand).toLowerCase() !== brandCanon) return;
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
  const ownBrands = new Set(dimProduct.filter((p) => p.is_own).map((p) => p.brand.trim().toUpperCase()));
  for (const r of opts.treeRows ?? []) {
    const b = (r['品牌'] ?? '').trim();
    const explicitOwn = (r['是否我司'] ?? '').trim();
    push({
      industry: (r['产业'] ?? '').trim(),
      brand: b,
      model: (r['型号'] ?? '').trim(),
      marketingName: (r['传播名'] ?? '').trim(),
      series: (r['系列'] ?? '').trim(),
      isOwn: explicitOwn ? explicitOwn === '是' : ownBrands.has(b.toUpperCase()),
    });
  }

  return [...map.values()].sort(
    (a, b) => Number(b.isOwn) - Number(a.isOwn) || a.brand.localeCompare(b.brand, 'en') || a.model.localeCompare(b.model, 'en', { numeric: true }),
  );
}

export interface SimilarModelHit {
  option: CanonicalProductOption;
  matchType: 'exact_nk' | 'marketing_name' | 'fuzzy' | 'cross_brand';
  score: number;
  isGenerationSibling?: boolean;
  isCrossBrand?: boolean;
}

export function findSimilarModels(
  rawInput: string,
  opts: { industry?: string; brand?: string; treeRows?: readonly TableRow[] } = {},
): SimilarModelHit[] {
  const trimmed = rawInput.trim();
  const key = normalizeEntityKey(trimmed);
  if (!key) return [];
  const brandTrim = (opts.brand ?? '').trim();
  const canonBrand = normalizeBrandAlias(brandTrim);
  const brandLow = canonBrand.toLowerCase();
  const strippedInput = stripBrandPrefix(trimmed, brandTrim, canonBrand);
  const strippedKey = normalizeEntityKey(strippedInput);
  const combinedKey = brandTrim ? normalizeEntityKey(`${brandTrim} ${trimmed}`) : '';
  const canonCombinedKey = canonBrand ? normalizeEntityKey(`${canonBrand} ${strippedInput}`) : '';
  const all = canonicalProductOptions({ industry: opts.industry, treeRows: opts.treeRows });

  // 如果已完全精准命中同一品牌+型号，则不发出「疑似重复」告警
  const exact = all.some(
    (o) => o.model === trimmed && (!brandLow || normalizeBrandAlias(o.brand).toLowerCase() === brandLow),
  );
  if (exact) return [];

  const hits: SimilarModelHit[] = [];
  for (const opt of all) {
    const optCanonBrand = normalizeBrandAlias(opt.brand);
    const sameBrand = !brandLow || !optCanonBrand || optCanonBrand.toLowerCase() === brandLow;
    const mKey = normalizeEntityKey(opt.model);
    const mktKey = normalizeEntityKey(opt.marketingName);
    const optModelStripped = stripBrandPrefix(opt.model, opt.brand, optCanonBrand);
    const optMktStripped = opt.marketingName ? stripBrandPrefix(opt.marketingName, opt.brand, optCanonBrand) : '';
    const msKey = normalizeEntityKey(optModelStripped);
    const mktStrippedKey = normalizeEntityKey(optMktStripped);
    const genSib = isGenerationSiblingModel(strippedInput, optModelStripped);

    if (sameBrand) {
      if (mKey && mKey === key && opt.model !== trimmed) {
        hits.push({ option: opt, matchType: 'exact_nk', score: 1, isGenerationSibling: false, isCrossBrand: false });
        continue;
      }
      if (
        mktKey &&
        (mktKey === key ||
          (combinedKey && mktKey === combinedKey) ||
          (canonCombinedKey && mktKey === canonCombinedKey) ||
          (strippedKey && mktStrippedKey && strippedKey === mktStrippedKey))
      ) {
        hits.push({ option: opt, matchType: 'marketing_name', score: 0.98, isGenerationSibling: genSib, isCrossBrand: false });
        continue;
      }
      if (strippedKey && msKey && strippedKey === msKey && !genSib) {
        hits.push({ option: opt, matchType: 'exact_nk', score: 0.96, isGenerationSibling: false, isCrossBrand: false });
        continue;
      }
      const sModel = optModelStripped ? combinedModelSimilarity(strippedInput, optModelStripped) : 0;
      const sMkt = optMktStripped ? combinedModelSimilarity(strippedInput, optMktStripped) : 0;
      const best = Math.max(sModel, sMkt);
      if (best >= 0.72) {
        hits.push({
          option: opt,
          matchType: 'fuzzy',
          score: Math.round(best * 1000) / 1000,
          isGenerationSibling: genSib,
          isCrossBrand: false,
        });
      }
    } else {
      const crossInput = stripBrandPrefix(trimmed, brandTrim, canonBrand, opt.brand, optCanonBrand);
      const sModel = optModelStripped ? combinedModelSimilarity(crossInput, optModelStripped) : 0;
      const sMkt = optMktStripped ? combinedModelSimilarity(crossInput, optMktStripped) : 0;
      const best = Math.max(sModel, sMkt);
      if (best >= 0.85) {
        hits.push({
          option: opt,
          matchType: 'cross_brand',
          score: Math.round(Math.min(0.95, best) * 1000) / 1000,
          isGenerationSibling: isGenerationSiblingModel(crossInput, optModelStripped),
          isCrossBrand: true,
        });
      }
    }
  }

  return hits
    .sort((a, b) => b.score - a.score || Number(Boolean(a.isCrossBrand)) - Number(Boolean(b.isCrossBrand)) || a.option.model.localeCompare(b.option.model, 'en'))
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
  const configVersion = useConfigVersion();
  const options = useMemo(() => {
    void configVersion;
    return canonicalProductOptions({ industry, brand, treeRows });
  }, [industry, brand, treeRows, configVersion]);
  const similar = useMemo(() => {
    void configVersion;
    return inlineHint ? findSimilarModels(value, { industry, brand, treeRows }) : [];
  }, [inlineHint, value, industry, brand, treeRows, configVersion]);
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
            {topHit.isGenerationSibling
              ? `可能为相邻代际新品（非误拼）：与已有型号「${topHit.option.model}」仅代际数字不同`
              : topHit.isCrossBrand
                ? `跨品牌相近型号：${brandLabelOf(topHit.option.brand)} · ${topHit.option.model}（如属品牌录入有误可采用）`
                : topHit.matchType === 'marketing_name'
                  ? `该写法对应已有传播名「${topHit.option.marketingName}」（标准型号：${topHit.option.model}）`
                  : `已有相近标准型号「${topHit.option.model}」${topHit.option.marketingName ? `（${topHit.option.marketingName}）` : ''}，建议统一以免拆分为两款`}
          </span>
          {!topHit.isGenerationSibling && (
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
          )}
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
  const configVersion = useConfigVersion();
  const options = useMemo(() => {
    void configVersion;
    return canonicalCountryOptions();
  }, [configVersion]);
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

/** 获取指定「产业 × 品牌」下全部已有产品系列（合并服务端产品树选项 + 现网 dimProduct，按出现频次倒序） */
export function canonicalSeriesOptions(opts: {
  industry?: string;
  brand?: string;
  extraOptions?: readonly string[];
} = {}): string[] {
  const indFilter = (opts.industry ?? '').trim();
  const brandCanon = normalizeBrandAlias(opts.brand ?? '').toLowerCase();
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (s: string) => {
    const v = s.trim();
    if (!v || seen.has(v.toLowerCase())) return;
    seen.add(v.toLowerCase());
    out.push(v);
  };
  for (const s of opts.extraOptions ?? []) add(s);
  const counts = new Map<string, Set<string>>();
  for (const p of dimProduct) {
    const pInd = INDUSTRY_LABELS[p.industry] ?? p.industry;
    if (indFilter && pInd !== indFilter) continue;
    if (brandCanon && normalizeBrandAlias(p.brand).toLowerCase() !== brandCanon) continue;
    const ser = (p.series ?? '').trim();
    if (!ser) continue;
    const set = counts.get(ser) ?? new Set<string>();
    set.add(p.model_name);
    counts.set(ser, set);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]));
  for (const [ser] of sorted) add(ser);
  return out;
}

/** 前端本地快速推断新产品所属系列（与服务端 _infer_suggested_series 同口径） */
export function inferSeriesSuggestion(opts: {
  industry?: string;
  brand?: string;
  model: string;
  extraOptions?: readonly string[];
}): string {
  const seriesList = canonicalSeriesOptions(opts);
  const mClean = stripBrandPrefix(opts.model, opts.brand).trim();
  const mLow = mClean.toLowerCase();
  if (!seriesList.length || !mLow) return '';
  const scored: { negLen: number; idx: number; ser: string }[] = [];
  seriesList.forEach((ser, idx) => {
    const core = stripBrandPrefix(ser, opts.brand).replace(/\s*系列$/, '').trim();
    const sLow = core.toLowerCase();
    if (!sLow) return;
    let matched = false;
    if (mLow === sLow) {
      matched = true;
    } else if (mLow.startsWith(sLow)) {
      const rest = mLow.slice(sLow.length);
      if (!rest || /^[\s\-_/]/.test(rest) || (/[a-z]$/i.test(sLow) && /^[0-9]/.test(rest))) {
        matched = true;
      }
    }
    if (matched) scored.push({ negLen: -sLow.length, idx, ser });
  });
  if (scored.length) {
    scored.sort((a, b) => a.negLen - b.negLen || a.idx - b.idx);
    return scored[0].ser;
  }
  if (/^[0-9]/.test(mLow)) {
    const numSer = seriesList.find((s) => s.includes('数字'));
    if (numSer) return numSer;
  }
  if (seriesList.length === 1) return seriesList[0];
  return '';
}

export interface CanonicalSeriesSelectProps {
  value: string;
  onChange: (next: string) => void;
  onSelectSeries?: (val: string) => void;
  industry?: string;
  brand?: string;
  extraOptions?: readonly string[];
  placeholder?: string;
  ariaLabel?: string;
  inputTestId?: string;
  disabled?: boolean;
  style?: CSSProperties;
  onBlur?: React.FocusEventHandler<HTMLInputElement>;
  onPressEnter?: () => void;
}

/** 产品系列选择器：下拉展示该品牌在产品树中的全部已有系列，也支持直接输入新系列名 */
export function CanonicalSeriesSelect({
  value,
  onChange,
  onSelectSeries,
  industry,
  brand,
  extraOptions,
  placeholder = '选择或输入系列',
  ariaLabel = '产品系列',
  inputTestId,
  disabled,
  style,
  onBlur,
  onPressEnter,
}: CanonicalSeriesSelectProps) {
  const configVersion = useConfigVersion();
  const options = useMemo(() => {
    void configVersion;
    const list = canonicalSeriesOptions({ industry, brand, extraOptions });
    return list.map((s) => ({ value: s, label: s }));
  }, [industry, brand, extraOptions, configVersion]);

  return (
    <AutoComplete
      value={value}
      disabled={disabled}
      popupMatchSelectWidth={false}
      style={{ width: 148, ...style }}
      options={options}
      filterOption={(input, opt) =>
        !input.trim() || String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
      }
      onChange={(next) => onChange(String(next ?? ''))}
      onSelect={(next) => {
        const v = String(next ?? '');
        onChange(v);
        onSelectSeries?.(v);
      }}
    >
      <Input
        size="small"
        disabled={disabled}
        data-testid={inputTestId}
        aria-label={ariaLabel}
        placeholder={placeholder}
        onBlur={onBlur}
        onPressEnter={onPressEnter}
      />
    </AutoComplete>
  );
}
