// ============================================================
// 按产品四列（2026-12-01 Figma 方案 A v3 F5-1 ~ F5-5 / R4）：品牌 → 系列 → 型号 → 配置。
// 固定列模板 136 / 168 / 1fr / 200（合计 768，不会横滚）；型号无配置时最后一列 → 0。
// 每行名称居左、价格 11 号右对齐；品牌 / 系列行用「已选 N」计数徽标代替半选框；
// 只有叶子（配置，或无配置的型号）才有勾选框。勾选写进编辑草稿：首个勾选的产品成为主关注品。
// ============================================================
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { color, font, formatPrice } from '../../theme/tokens';
import BrandDot, { brandLabelOf } from '../BrandMark';
import { CascadePanel, type CascadeColumnSpec, type CascadeRowItem } from '../ProductCascader';
import {
  brandOfModel,
  configTextOf,
  defaultColorSkuIds,
  defaultConfigOfModel,
  filterProductTreeByTier,
  modelEntryInfo,
  searchProductTree,
  sortModelNodes,
  tiersOfScope,
  type BrandNode,
  type ModelNode,
  type ModelSortMode,
  type RomramNode,
} from '../ProductCascader/tree';
import { colorLabelOf } from './pickerBits';
import { selKey } from '../../state/mainSelection';
import type { Industry } from '../../dataModel/types';
import type { ProductSelection } from '../../state/filtersTypes';
import type { Draft } from './recommend';
import { G } from './pickerGeometry';
import { tierLabelShort } from '../../chart/PriceTrend/helpers';
import { TIER_LABELS } from '../../dataModel/aggregate';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;
const norm = (s: string): string => s.replace(/\s+/g, '');
const nodeSelKey = (r: RomramNode): string => `${r.modelId}|${norm(r.romram)}`;

/** 右对齐价格（11 号 mute tnum；永不截断） */
const Price = ({ value, currency }: { value: number | null; currency: 'usd' | 'local' }) => (
  <span className="tnum" style={{ ...NUM, width: 40, flexShrink: 0, textAlign: 'right', fontSize: G.priceFont, color: value == null ? color.hairlineStrong : color.mute }}>
    {value == null ? '—' : formatPrice(Math.round(value), currency)}
  </span>
);

/** 版本小标（网络制式 / 材质 / 表盘）：最多 4 字，全名在 title */
const VersionTag = ({ node }: { node: RomramNode }) => {
  const label = colorLabelOf(node, defaultColorSkuIds(node));
  if (!label) return null;
  return (
    <span title={`版本 ${label}`} className="lpl-ellipsis" style={{ maxWidth: 36, height: 16, padding: '0 3px', border: `1px solid ${color.hairline}`, borderRadius: 4, fontSize: G.priceFont, lineHeight: '14px', color: color.mute, flexShrink: 0 }}>
      {label}
    </span>
  );
};

/** 「全部型号」成组的配置池：过滤无意义占位配置（仅剩一项时保留） */
const usableRomrams = (nodes: RomramNode[]): RomramNode[] => nodes.filter((r) => r.romram !== '—' || nodes.length === 1);

type Path = [string, string, string];

export default function ProductCascade({
  fullTree, draft, countryCode, industry, currency, query, sort, tier, height, onToggle, onClearSearch,
}: {
  fullTree: BrandNode[];
  draft: Draft;
  countryCode: string;
  industry: Industry;
  currency: 'usd' | 'local';
  query: string;
  sort: ModelSortMode;
  tier: string;
  /** 内容区高 H（含列头 24） */
  height: number;
  /** 勾选 / 取消一个配置（或无配置型号） */
  onToggle: (sel: ProductSelection) => void;
  onClearSearch: () => void;
}) {
  const picked = useMemo(() => new Set([draft.main, ...draft.comps].filter((s): s is ProductSelection => s != null).map(selKey)), [draft]);
  const scopedTree = useMemo(() => (tier ? filterProductTreeByTier(fullTree, tier, countryCode) : fullTree), [fullTree, tier, countryCode]);
  const tree = useMemo(() => searchProductTree(scopedTree, query), [scopedTree, query]);
  const mainModelId = draft.main?.modelId;

  // 当前路径：打开时定位到草稿主品的型号；搜索 / 档位只在该路径失效时才重定位（各列滚动位置不动）
  const [path, setPath] = useState<Path | null>(null);
  const [locateEpoch, setLocateEpoch] = useState(0);
  useEffect(() => {
    const valid = (t: BrandNode[], p: Path | null): boolean =>
      !!p && t.some((b) => b.key === p[0] && b.series.some((s) => s.key === p[1] && s.models.some((m) => m.modelId === p[2])));
    if (valid(tree, path)) return;
    const locate = (t: BrandNode[]): Path | null => {
      for (const b of t) for (const s of b.series) if (s.models.some((m) => m.modelId === mainModelId)) return [b.key, s.key, mainModelId as string];
      const b = t[0];
      const s = b?.series[0];
      const m = s?.models[0];
      return b && s && m ? [b.key, s.key, m.modelId] : null;
    };
    setPath(locate(tree));
    setLocateEpoch((e) => e + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree, mainModelId]);
  const brand = tree.find((b) => b.key === path?.[0]) ?? tree[0];
  const series = brand?.series.find((s) => s.key === path?.[1]) ?? brand?.series[0];
  const model = series?.models.find((m) => m.modelId === path?.[2]) ?? series?.models[0];
  const degenerate = model ? usableRomrams(model.romrams).length === 1 && usableRomrams(model.romrams)[0].romram === '—' : false;

  const countUnder = (models: ModelNode[]): number => models.reduce((n, m) => n + m.romrams.filter((r) => picked.has(nodeSelKey(r))).length, 0);
  const selOf = (r: RomramNode): ProductSelection => ({ modelId: r.modelId, romram: r.romram, skuIds: defaultColorSkuIds(r) });
  const priceOf = (node: RomramNode | undefined): number | null => {
    if (!node) return null;
    const def = defaultColorSkuIds(node)[0];
    const c = node.colors.find((x) => x.skuId === def);
    return c ? (currency === 'usd' ? c.latestUsd : c.latestLocal) : null;
  };

  /** 型号列排序（2026-12-01 晚 Eason：价格要倒序）：价格 = 入门现价从高到低（无价殿后）；名称 = 自然倒序 */
  const sortedModels = useMemo<ModelNode[]>(() => {
    const models = series?.models ?? [];
    if (sort === 'name') return sortModelNodes(models, 'name', currency);
    const priceOf = (m: ModelNode): number => modelEntryInfo(m, currency).price ?? Number.NEGATIVE_INFINITY;
    return [...models].sort((a, b) => priceOf(b) - priceOf(a) || a.label.localeCompare(b.label, undefined, { numeric: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [series, sort, currency]);
  const columns: CascadeColumnSpec[] = useMemo(() => {
    if (!brand || !series) return [];
    const head = (text: string): ReactNode => <span className="tnum" style={{ fontSize: 11, color: color.mute }}>{text}</span>;
    const brandItems: CascadeRowItem[] = tree.map((b) => ({
      key: b.key,
      label: brandLabelOf(b.key),
      leading: <BrandDot brand={b.key} />,
      badge: countUnder(b.series.flatMap((s) => s.models)) || undefined,
      active: brand.key === b.key,
      onActivate: () => { const s = b.series[0]; setPath([b.key, s?.key ?? '', s?.models[0]?.modelId ?? '']); },
    }));
    const seriesItems: CascadeRowItem[] = (brand?.series ?? []).map((s) => ({
      key: s.key,
      label: s.title,
      badge: countUnder(s.models) || undefined,
      active: series?.key === s.key,
      onActivate: () => setPath([brand.key, s.key, s.models[0]?.modelId ?? '']),
      trailing: s.eol ? <span style={{ fontSize: 10, color: color.mute, border: `1px solid ${color.hairline}`, borderRadius: 4, padding: '0 4px', lineHeight: '14px', flexShrink: 0 }}>退市</span> : undefined,
    }));
    const eolTag = (m: ModelNode): ReactNode => (m.eol ? <span style={{ fontSize: 10, color: color.mute, border: `1px solid ${color.hairline}`, borderRadius: 4, padding: '0 4px', lineHeight: '14px', flexShrink: 0 }}>退市</span> : null);
    const leaf = (r: RomramNode): CascadeRowItem => {
      const selected = picked.has(nodeSelKey(r));
      return {
        key: r.key,
        label: configTextOf(r.romram) || '无配置',
        selected,
        checkState: selected ? 'checked' : 'none',
        onCheckChange: () => onToggle(selOf(r)),
        onLabelClick: () => onToggle(selOf(r)),
        trailing: <><VersionTag node={r} /><Price value={priceOf(r)} currency={currency} /></>,
      };
    };
    const modelItems: CascadeRowItem[] = sortedModels.map((m) => {
      const usable = usableRomrams(m.romrams);
      const direct = usable.length === 1 && usable[0].romram === '—' ? usable[0] : null;
      if (direct) {
        const l = leaf(direct);
        return {
          key: m.modelId,
          label: m.label,
          leading: <BrandDot brand={m.brand} />,
          selected: l.selected,
          checkState: l.checkState,
          onCheckChange: l.onCheckChange,
          onLabelClick: l.onLabelClick,
          trailing: <>{eolTag(m)}<Price value={priceOf(direct)} currency={currency} /></>,
        };
      }
      const n = m.romrams.filter((r) => picked.has(nodeSelKey(r))).length;
      return {
        key: m.modelId,
        label: m.label,
        leading: <BrandDot brand={m.brand} />,
        badge: n || undefined,
        active: model?.modelId === m.modelId,
        onActivate: () => setPath([brand.key, series.key, m.modelId]),
        trailing: <>{eolTag(m)}<Price value={modelEntryInfo(m, currency).price} currency={currency} /></>,
      };
    });
    const configItems: CascadeRowItem[] = model && !degenerate ? usableRomrams(model.romrams).map(leaf) : [];
    return [
      { items: brandItems, header: head(`品牌 ${tree.length}`), emptyText: '没有匹配的品牌' },
      { items: seriesItems, header: head(`系列 ${brand.series.length}`), emptyText: '没有匹配的系列' },
      { items: modelItems, header: head(`型号 ${series.models.length}`), emptyText: model ? '该型号暂无可选配置' : '没有匹配的型号' },
      ...(degenerate ? [] : [{ items: configItems, header: head(`配置 ${model ? usableRomrams(model.romrams).length : 0}`), emptyText: '该型号暂无可选配置' }]),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree, brand, series, model, sortedModels, currency, picked, onToggle, degenerate]);

  const template = degenerate
    ? `${G.casBrandW}px ${G.casSeriesW}px minmax(0, 1fr)`
    : `${G.casBrandW}px ${G.casSeriesW}px minmax(0, 1fr) ${G.casConfigW}px`;
  const empty = tree.length === 0;
  return (
    <div data-testid="product-cascade" style={{ position: 'relative', height }}>
      {empty ? (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6, color: color.mute, fontSize: 12, boxShadow: `0 0 0 1px ${color.hairline}`, borderRadius: 8 }}>
          <span>没有匹配的产品</span>
          <button type="button" className="lpl-pk-ghost" onClick={onClearSearch} style={{ height: 24, padding: '0 10px', border: `1px solid ${color.hairline}`, borderRadius: 6, background: color.canvas, color: color.body, font: 'inherit', fontSize: 12, cursor: 'pointer' }}>清除搜索</button>
        </div>
      ) : (
        <CascadePanel
          columns={columns}
          columnTemplate={template}
          height={height}
          rowHeight={G.rowH}
          sticky
          locateEpoch={locateEpoch}
          compact
        />
      )}
    </div>
  );
}

/** 档位筛选项（按产品右槽）：只列有产品的档位 */
export function tierFilterOptions(industry: Industry, countryCode: string): { value: string; label: string }[] {
  return [
    { value: '', label: '全部档位' },
    ...tiersOfScope(industry, countryCode).map((value) => ({ value, label: tierLabelShort(TIER_LABELS[value] ?? value).replace(/^(入门|旗舰)\s*·\s*/, '') })),
  ];
}
