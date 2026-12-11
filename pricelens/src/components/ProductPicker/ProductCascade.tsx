// ============================================================
// 按产品四列：品牌 → 系列 → 型号 → 配置。
// 2026-12-01 深夜 Eason：①各栏宽度按内容自适应（位置很大，没必要出现显示不下的情况）；②每一层级都带多选——
// 品牌勾选 = 该品牌下每个系列里价格最高的型号的最低配置；系列勾选 = 系列下所有产品的最低配置；
// 型号勾选 = 该型号下所有配置；③「已选 N」提示弱化（不再用蓝底徽标）。
// 列宽 = 全量树各列最长内容 + 行内控件（打开时按未过滤树算一次并冻结，搜索 / 档位 / 勾选不改列宽）；
// 四列之和不够面板内容宽时，余量给型号列；型号无配置时没有第四列。
// ============================================================
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Tooltip } from 'antd';
import { color, font, formatPrice, radius, selectAccent, selectSoft, selectSoftInk } from '../../theme/tokens';
import BrandDot, { brandLabelOf, fullModelName, modelNameWithoutBrand } from '../BrandMark';
import { CascadePanel, measureText, type CascadeColumnSpec, type CascadeRowItem } from '../ProductCascader';
import {
  brandOfModel,
  configTextOf,
  defaultColorSkuIds,
  filterProductTreeByTier,
  modelEntryInfo,
  modelNameOf,
  searchProductTree,
  sortModelNodes,
  tiersOfScope,
  type BrandNode,
  type ModelNode,
  type ModelSortMode,
  type RomramNode,
} from '../ProductCascader/tree';
import { colorLabelOf, EDITABLE_BORDER, POPOVER_Z } from './pickerBits';
import { groupsFromBenchmark, useConfigVersion } from '../../state/benchmark';
import { computeGroupIndexInfo } from './groupSplit';
import { primaryRomramOf } from './freeSelection';
import { isHuaweiModel, selKey } from '../../state/mainSelection';
import type { Industry, PlatformQuery } from '../../dataModel/types';
import type { ProductSelection } from '../../state/filtersTypes';
import type { Draft } from './recommend';
import { G } from './pickerGeometry';
import { tierLabelShort } from '../../chart/PriceTrend/helpers';
import { TIER_LABELS } from '../../dataModel/aggregate';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;
const norm = (s: string): string => s.replace(/\s+/g, '');
const nodeSelKey = (r: RomramNode): string => `${r.modelId}|${norm(r.romram)}`;
const textW = (s: string, px: number): number => measureText(s) * (px / 13);

/** 价格格最小宽（11 号；「—」与六位数以内的美元价都在这个宽内，更长的本币价把格子撑开） */
export const PRICE_MIN_W = 40;
/** 价格串在价格格里要占的宽：11 号测宽 + 余量（tnum 数字比测宽用的系统字体略宽），不低于最小宽 */
export const priceCellW = (text: string): number => Math.max(PRICE_MIN_W, Math.ceil(textW(text, G.priceFont)) + 6);

/** 右对齐价格（11 号 mute tnum）：最小宽 + 不折行——价格单行、完整，放不下时挤压的是名称，不是价格
 *  （2026-12-04 审计修复 D-23；列宽由 cascadeFrameOf 按同一币种的价格串留足） */
const Price = ({ value, currency }: { value: number | null; currency: 'usd' | 'local' }) => (
  <span data-testid="cascade-price" className="tnum" style={{ ...NUM, minWidth: PRICE_MIN_W, flexShrink: 0, textAlign: 'right', fontSize: G.priceFont, color: value == null ? color.hairlineStrong : color.mute, whiteSpace: 'nowrap' }}>
    {value == null ? '—' : formatPrice(Math.round(value), currency)}
  </span>
);

/** 版本小标（网络制式 / 材质 / 表盘）：随真实数据宽度撑开，上限 96px，全名在 title */
const VersionTag = ({ node }: { node: RomramNode }) => {
  const label = colorLabelOf(node, defaultColorSkuIds(node));
  if (!label) return null;
  return (
    <span title={`次级配置 ${label}`} className="lpl-ellipsis" style={{ maxWidth: 96, height: 16, padding: '0 4px', border: `1px solid ${color.hairline}`, borderRadius: 4, fontSize: G.priceFont, lineHeight: '14px', color: color.mute, flexShrink: 0 }}>
      {label}
    </span>
  );
};

/** 弱化的「已选 N」：14 高的小圆点数字，canvas-soft-2 底、mute 字，不用蓝底 */
const SelectedDot = ({ count }: { count: number }) => (
  <span aria-label={`已选 ${count}`} className="tnum" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: 14, height: 14, padding: '0 4px', borderRadius: 7, background: color.canvasSoft2, color: color.mute, fontSize: 10, lineHeight: '14px', flexShrink: 0 }}>
    {count}
  </span>
);

/** 「全部型号」成组的配置池：过滤无意义占位配置（仅剩一项时保留） */
const usableRomrams = (nodes: RomramNode[]): RomramNode[] => nodes.filter((r) => r.romram !== '—' || nodes.length === 1);

/** 型号的最低配置（容量最小；无配置层级 = 唯一的「—」） */
const lowestConfigOf = (m: ModelNode): RomramNode => usableRomrams(m.romrams)[0] ?? m.romrams[0];

export interface CascadeFrame { brand: number; series: number; model: number; romram: number; total: number }

/** 各列内容宽（纯函数，按全量树算一次）：行内控件 = 勾选 16 + 色点 8 + 已选点 14 + 箭头 9 + 价格格（按币种量）+ 版本标 36 + 间距 6。
 *  价格格宽 = 当前币种下全树最高的现价格式化后的宽：型号 / 配置两列显示的都是各配置默认版本的现价，不会高于它，
 *  所以一定够；不逐个配置去查默认版本，免得每次打开都对全树跑一遍有价周数统计。 */
export function cascadeFrameOf(tree: readonly BrandNode[], currency: 'usd' | 'local' = 'usd'): CascadeFrame {
  const seriesAll = tree.flatMap((b) => b.series);
  const modelsAll = seriesAll.flatMap((s) => s.models);
  const romramsAll = modelsAll.flatMap((m) => m.romrams).filter((r) => r.romram !== '—');
  const GAP = 6;
  const PAD = 12;
  const DOT_W = 24;
  const SCROLL_BUF = 14;
  const EOL = 30;
  const widest = (texts: readonly string[], px: number): number =>
    Math.ceil(texts.reduce((w, t) => Math.max(w, textW(t, px)), 0) * 1.08);
  let topPrice = 0;
  for (const m of modelsAll) for (const r of m.romrams) for (const c of r.colors) {
    const v = currency === 'usd' ? c.latestUsd : c.latestLocal;
    if (v != null && v > topPrice) topPrice = v;
  }
  const priceW = topPrice > 0 ? priceCellW(formatPrice(Math.round(topPrice), currency)) : PRICE_MIN_W;
  const verW = Math.min(96, Math.max(36, widest(romramsAll.map((r) => colorLabelOf(r, defaultColorSkuIds(r))), G.priceFont) + 8));
  const brand = Math.max(120, widest(tree.map((b) => brandLabelOf(b.key)), 13) + 16 + 8 + DOT_W + 9 + GAP * 4 + PAD + SCROLL_BUF);
  const series = Math.max(120, widest(seriesAll.map((s) => s.title), 12) + 16 + DOT_W + 9 + GAP * 3 + PAD + (seriesAll.some((s) => s.eol) ? EOL + GAP : 0) + SCROLL_BUF);
  const model = Math.ceil(widest(modelsAll.map((m) => m.label), 12) + 16 + 8 + priceW + DOT_W + 9 + GAP * 5 + PAD + (modelsAll.some((m) => m.eol) ? EOL + GAP : 0) + SCROLL_BUF);
  const romram = Math.max(150, widest(romramsAll.map((r) => configTextOf(r.romram)), 12) + 16 + verW + priceW + GAP * 3 + PAD + 8);
  return { brand, series, model, romram, total: brand + series + model + romram };
}

type Path = [string, string, string];

export default function ProductCascade({
  fullTree, draft, countryCode, industry, platform, currency, query, sort, tier, height, matrixModelIds, onToggle, onToggleMany, onBringBenchmarks, onRemoveBenchmarks, onClearSearch, frame,
}: {
  fullTree: BrandNode[];
  draft: Draft;
  countryCode: string;
  industry: Industry;
  platform?: PlatformQuery | null;
  currency: 'usd' | 'local';
  query: string;
  sort: ModelSortMode;
  tier: string;
  /** 内容区高 H（含列头 24） */
  height: number;
  /** 当前已选产品对标矩阵竞品型号 ID */
  matrixModelIds?: ReadonlySet<string>;
  /** 勾选 / 取消一个配置（或无配置型号） */
  onToggle: (sel: ProductSelection) => void;
  /** 层级多选：品牌 / 系列 / 型号行首勾选框（勾 = 规则展开的一组配置；取消 = 整组移出） */
  onToggleMany: (sels: ProductSelection[], add: boolean) => void;
  /** 单个产品一键带入其对标矩阵竞品（同时确保该产品本身已勾选） */
  onBringBenchmarks?: (sourceSel: ProductSelection, benchSels: ProductSelection[]) => void;
  /** 单个产品一键取消其对标矩阵竞品（保留源产品本身） */
  onRemoveBenchmarks?: (sourceSel: ProductSelection, benchSels: ProductSelection[]) => void;
  onClearSearch: () => void;
  /** 打开时按全量树冻结的列宽（cascadeFrameOf） */
  frame: CascadeFrame;
}) {
  const configVersion = useConfigVersion();
  const allDraftSels = useMemo(() => [draft.main, ...draft.comps].filter((s): s is ProductSelection => s != null), [draft]);
  const picked = useMemo(() => new Set(allDraftSels.map(selKey)), [allDraftSels]);
  const pickedModelIds = useMemo(() => new Set(allDraftSels.map((s) => s.modelId)), [allDraftSels]);
  const groupIndexInfo = useMemo(() => {
    const orderedOwn: string[] = [];
    const seen = new Set<string>();
    for (const b of fullTree) {
      for (const s of b.series) {
        for (const m of s.models) {
          if (isHuaweiModel(m.modelId) && pickedModelIds.has(m.modelId) && !seen.has(m.modelId)) {
            seen.add(m.modelId);
            orderedOwn.push(m.modelId);
          }
        }
      }
    }
    for (const sel of allDraftSels) {
      if (isHuaweiModel(sel.modelId) && !seen.has(sel.modelId)) {
        seen.add(sel.modelId);
        orderedOwn.push(sel.modelId);
      }
    }
    return computeGroupIndexInfo(orderedOwn, allDraftSels, countryCode, platform);
  }, [fullTree, allDraftSels, pickedModelIds, countryCode, platform, configVersion]);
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

  const selOf = (r: RomramNode): ProductSelection => ({ modelId: r.modelId, romram: r.romram, skuIds: defaultColorSkuIds(r) });
  /** 每个型号取 1 个主力配置（与按档位品牌全选 / 全选我司 / 全选竞品同口径，防炸图） */
  const primaryPickOf = (m: ModelNode): ProductSelection => {
    const prim = primaryRomramOf(m, countryCode, industry);
    return selOf(prim ?? lowestConfigOf(m));
  };
  /** 品牌 / 系列下所有型号的主力配置 */
  const primaryPicksOf = (models: ModelNode[]): ProductSelection[] => models.map(primaryPickOf);
  /** 型号下所有配置 */
  const allPicksOf = (m: ModelNode): ProductSelection[] => usableRomrams(m.romrams).map(selOf);
  const checkStateOfModels = (models: ModelNode[]): CascadeRowItem['checkState'] => {
    if (!models.length) return 'none';
    const hit = models.filter((m) => m.romrams.some((r) => picked.has(nodeSelKey(r)))).length;
    return hit === models.length ? 'checked' : hit > 0 ? 'indeterminate' : 'none';
  };
  const toggleModels = (models: ModelNode[]): void => {
    if (!models.length) return;
    const allHit = models.every((m) => m.romrams.some((r) => picked.has(nodeSelKey(r))));
    if (allHit) {
      const toRemove = models.flatMap((m) => m.romrams.filter((r) => picked.has(nodeSelKey(r))).map(selOf));
      if (toRemove.length) onToggleMany(toRemove, false);
      return;
    }
    const toAdd = models.filter((m) => !m.romrams.some((r) => picked.has(nodeSelKey(r)))).map(primaryPickOf);
    if (toAdd.length) onToggleMany(toAdd, true);
  };
  const checkStateOf = (sels: ProductSelection[]): CascadeRowItem['checkState'] => {
    if (!sels.length) return 'none';
    const hit = sels.filter((s) => picked.has(selKey(s))).length;
    return hit === sels.length ? 'checked' : hit > 0 ? 'indeterminate' : 'none';
  };
  const toggleMany = (sels: ProductSelection[]): void => {
    if (!sels.length) return;
    const all = sels.every((s) => picked.has(selKey(s)));
    onToggleMany(all ? sels : sels.filter((s) => !picked.has(selKey(s))), !all);
  };
  const pickedUnder = (models: ModelNode[]): number => models.reduce((n, m) => n + m.romrams.filter((r) => picked.has(nodeSelKey(r))).length, 0);
  const priceOf = (node: RomramNode | undefined): number | null => {
    if (!node) return null;
    const def = defaultColorSkuIds(node)[0];
    const c = node.colors.find((x) => x.skuId === def);
    return c ? (currency === 'usd' ? c.latestUsd : c.latestLocal) : null;
  };

  /** 型号列排序（Eason 12-01 晚：价格要倒序）：价格 = 入门现价从高到低（无价殿后）；名称 = 自然倒序 */
  const sortedModels = useMemo<ModelNode[]>(() => {
    const models = series?.models ?? [];
    if (sort === 'name') return sortModelNodes(models, 'name', currency);
    const priceOfM = (m: ModelNode): number => modelEntryInfo(m, currency).price ?? Number.NEGATIVE_INFINITY;
    return [...models].sort((a, b) => priceOfM(b) - priceOfM(a) || a.label.localeCompare(b.label, undefined, { numeric: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [series, sort, currency]);

  const benchBySelKey = useMemo(() => {
    const map = new Map<string, ProductSelection[]>();
    if (!onBringBenchmarks || !series) return map;
    for (const m of series.models) {
      for (const r of usableRomrams(m.romrams)) {
        const sel: ProductSelection = { modelId: r.modelId, romram: r.romram, skuIds: defaultColorSkuIds(r) };
        const k = selKey(sel);
        if (!map.has(k)) map.set(k, groupsFromBenchmark([sel], countryCode, platform));
      }
    }
    return map;
  }, [onBringBenchmarks, series, countryCode, platform, configVersion]);

  const columns: CascadeColumnSpec[] = useMemo(() => {
    if (!brand || !series) return [];
    const head = (text: string): ReactNode => <span className="tnum" style={{ fontSize: 11, color: color.mute }}>{text}</span>;
    const eolTag = (text = '退市'): ReactNode => <span style={{ fontSize: 10, color: color.mute, border: `1px solid ${color.hairline}`, borderRadius: 4, padding: '0 4px', lineHeight: '14px', flexShrink: 0 }}>{text}</span>;
    const brandItems: CascadeRowItem[] = tree.map((b) => {
      const models = b.series.flatMap((s) => s.models);
      return {
        key: b.key,
        label: brandLabelOf(b.key),
        leading: <BrandDot brand={b.key} />,
        checkState: checkStateOfModels(models),
        onCheckChange: () => toggleModels(models),
        active: brand.key === b.key,
        onActivate: () => { const s = b.series[0]; setPath([b.key, s?.key ?? '', s?.models[0]?.modelId ?? '']); },
        trailing: pickedUnder(models) ? <SelectedDot count={pickedUnder(models)} /> : undefined,
      };
    });
    const seriesItems: CascadeRowItem[] = (brand?.series ?? []).map((s) => {
      return {
        key: s.key,
        label: s.title,
        checkState: checkStateOfModels(s.models),
        onCheckChange: () => toggleModels(s.models),
        active: series?.key === s.key,
        onActivate: () => setPath([brand.key, s.key, s.models[0]?.modelId ?? '']),
        trailing: (
          <>
            {s.eol && eolTag()}
            {pickedUnder(s.models) ? <SelectedDot count={pickedUnder(s.models)} /> : null}
          </>
        ),
      };
    });
    const bringBenchBtnOf = (sourceSel: ProductSelection, labelName: string): ReactNode => {
      if (!onBringBenchmarks) return null;
      const benchList = benchBySelKey.get(selKey(sourceSel)) ?? groupsFromBenchmark([sourceSel], countryCode, platform);
      if (benchList.length === 0) return null;
      const missingBench = benchList.filter((b) => !picked.has(selKey(b)));
      const benchNames = (items: readonly ProductSelection[]): string =>
        items.map((b) => [fullModelName(brandOfModel(b.modelId), modelNameOf(b.modelId)), configTextOf(b.romram)].filter(Boolean).join(' ')).join('、');
      const tip = missingBench.length > 0
        ? `点击带入竞品：${benchNames(missingBench)}`
        : `点击取消竞品：${benchNames(benchList)}`;
      if (missingBench.length > 0) {
        return (
          <Tooltip title={tip} zIndex={POPOVER_Z} mouseEnterDelay={0.35}>
            <button
              type="button"
              data-testid="cascade-row-bring-bench"
              aria-pressed={false}
              aria-label={`为 ${labelName} 带入 ${missingBench.length} 款竞品`}
              onClick={(e) => {
                e.stopPropagation();
                onBringBenchmarks(sourceSel, missingBench);
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                height: 18,
                padding: '0 6px',
                borderRadius: radius.control,
                border: `1px solid ${color.hairline}`,
                background: color.canvas,
                color: color.body,
                font: 'inherit',
                fontSize: 10,
                fontWeight: 500,
                lineHeight: '14px',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              竞品
            </button>
          </Tooltip>
        );
      }
      return (
        <Tooltip title={tip} zIndex={POPOVER_Z} mouseEnterDelay={0.35}>
          <button
            type="button"
            data-testid="cascade-row-bench-done"
            aria-pressed={true}
            aria-label={`取消 ${labelName} 的 ${benchList.length} 款竞品`}
            onClick={(e) => {
              e.stopPropagation();
              onRemoveBenchmarks?.(sourceSel, benchList);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              height: 18,
              padding: '0 6px',
              borderRadius: radius.control,
              border: `1px solid ${selectAccent}`,
              background: selectSoft,
              color: selectSoftInk,
              font: 'inherit',
              fontSize: 10,
              fontWeight: 600,
              lineHeight: '14px',
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              flexShrink: 0,
            }}
          >
            竞品
          </button>
        </Tooltip>
      );
    };
    const circleIdx = (idx: number, opts?: { muted?: boolean; title?: string; key?: string | number }) => (
      <span
        key={opts?.key}
        data-testid="cascade-group-index-badge"
        title={opts?.title}
        className="tnum"
        style={{
          ...NUM,
          width: 17,
          height: 17,
          borderRadius: 999,
          border: opts?.muted ? `1px dashed ${selectAccent}` : `1.5px solid ${selectAccent}`,
          background: opts?.muted ? color.canvas : selectSoft,
          color: selectSoftInk,
          opacity: opts?.muted ? 0.78 : 1,
          fontSize: 10.5,
          fontWeight: opts?.muted ? 600 : 700,
          lineHeight: '14px',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          boxSizing: 'border-box',
        }}
      >
        {idx}
      </span>
    );
    const ownBadgeOf = (modelId: string): ReactNode => {
      const idx = groupIndexInfo.ownIndexByModelId.get(modelId);
      if (idx == null) return null;
      return circleIdx(idx, { title: `第 ${idx} 组主品` });
    };
    const matchBadgeOf = (modelId: string): ReactNode => {
      const indices = !isHuaweiModel(modelId) ? (groupIndexInfo.compIndicesByModelId.get(modelId) ?? []) : [];
      if (indices.length > 0) {
        const selectedM = pickedModelIds.has(modelId);
        const title = `${selectedM ? '对应' : '推荐竞品 · 对应'} ${indices.map((i) => `组 ${i}（${groupIndexInfo.ownLabelByIndex.get(i) ?? ''}）`).join('、')}`;
        return (
          <span data-testid="cascade-match-badge" title={title} style={{ display: 'inline-flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
            {indices.map((i) => circleIdx(i, { key: i, muted: !selectedM }))}
          </span>
        );
      }
      if (matrixModelIds?.has(modelId)) {
        return <span data-testid="cascade-match-badge" style={{ fontSize: 10, fontWeight: 600, lineHeight: '14px', padding: '0 4px', borderRadius: 4, background: selectSoft, color: selectSoftInk, flexShrink: 0, whiteSpace: 'nowrap' }}>竞品</span>;
      }
      return null;
    };
    const leaf = (r: RomramNode): CascadeRowItem => {
      const key = nodeSelKey(r);
      const selected = picked.has(key);
      const rSel = selOf(r);
      return {
        key: r.key,
        label: configTextOf(r.romram) || '无配置',
        // 2026-12-01 深夜 Eason：这里不用高亮——勾选框已经说明选中
        selected: false,
        checkState: selected ? 'checked' : 'none',
        onCheckChange: () => onToggle(rSel),
        onLabelClick: () => onToggle(rSel),
        trailing: <>{bringBenchBtnOf(rSel, configTextOf(r.romram) || modelNameOf(r.modelId))}<VersionTag node={r} /><Price value={priceOf(r)} currency={currency} /></>,
      };
    };
    const modelItems: CascadeRowItem[] = sortedModels.map((m) => {
      const usable = usableRomrams(m.romrams);
      const direct = usable.length === 1 && usable[0].romram === '—' ? usable[0] : null;
      const n = m.romrams.filter((r) => picked.has(nodeSelKey(r))).length;
      const chosenCfg = m.romrams.find((r) => picked.has(nodeSelKey(r)));
      const repSel = chosenCfg ? selOf(chosenCfg) : primaryPickOf(m);
      const benchBtn = bringBenchBtnOf(repSel, m.label);
      if (direct) {
        const l = leaf(direct);
        return {
          key: m.modelId,
          label: m.label,
          leading: <BrandDot brand={m.brand} />,
          selected: false,
          checkState: l.checkState,
          onCheckChange: l.onCheckChange,
          onLabelClick: l.onLabelClick,
          trailing: <>{ownBadgeOf(m.modelId)}{benchBtn}{!benchBtn && matchBadgeOf(m.modelId)}{m.eol && eolTag()}<Price value={priceOf(direct)} currency={currency} /></>,
        };
      }
      return {
        key: m.modelId,
        label: m.label,
        leading: <BrandDot brand={m.brand} />,
        checkState: checkStateOf(allPicksOf(m)),
        onCheckChange: () => toggleMany(allPicksOf(m)),
        active: model?.modelId === m.modelId,
        onActivate: () => setPath([brand.key, series.key, m.modelId]),
        trailing: <>{ownBadgeOf(m.modelId)}{benchBtn}{!benchBtn && matchBadgeOf(m.modelId)}{m.eol && eolTag()}{n ? <SelectedDot count={n} /> : null}<Price value={modelEntryInfo(m, currency).price} currency={currency} /></>,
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
  }, [tree, brand, series, model, sortedModels, currency, picked, pickedModelIds, groupIndexInfo, mainModelId, matrixModelIds, onToggle, onToggleMany, onBringBenchmarks, onRemoveBenchmarks, degenerate]);

  // 列模板：给定的列宽之和 < 内容宽时余量给型号列；超出时型号列收缩（min-width 0）
  const innerW = Math.max(frame.total, G.innerW);
  const modelW = Math.max(frame.model, innerW - frame.brand - frame.series - frame.romram);
  const template = degenerate
    ? `${frame.brand}px ${frame.series}px minmax(0, 1fr)`
    : `${frame.brand}px ${frame.series}px ${modelW}px ${frame.romram}px`;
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
export function tierFilterOptions(
  industry: Industry,
  countryCode: string,
  platform?: PlatformQuery | null,
): { value: string; label: string }[] {
  return [
    { value: '', label: '全部档位' },
    ...tiersOfScope(industry, countryCode, platform).map((value) => ({ value, label: tierLabelShort(TIER_LABELS[value] ?? value).replace(/^(入门|旗舰)\s*·\s*/, '') })),
  ];
}
