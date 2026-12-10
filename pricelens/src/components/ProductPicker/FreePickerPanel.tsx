// ============================================================
// 自由选品一屏多选面板（2026-12-10 策略 1）：
// - 纯手动平权多选，彻底不含「主品 / 产品组 / 竞品对标矩阵 / 自动带出」。
// - 顶栏快捷筛选：搜索 + 多选价格档位 + 「全选我司 / 全选竞品」+「主力配置 | 全部配置」切换。
// - 三栏一屏工作区：左栏品牌勾选（三态） · 中栏系列/型号与内联配置胶囊（直接单点切换，搜索时跨品牌聚合）·
//   右栏已选清单（按品牌分组、支持次级配置 ColorChip 与单行移除）。
// - 底栏直接指定应用后的展示方式（品牌分图 | 合并一图、趋势 | 摆位），勾完一键「应用」出图。
// ============================================================
import { useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { Checkbox, ConfigProvider, Input, Popconfirm, Segmented, Tooltip } from 'antd';
import { CloseOutlined, DeleteOutlined, SaveOutlined, SearchOutlined } from '@ant-design/icons';
import type { ColumnsLayout, ProductSelection } from '../../state/filtersTypes';
import type { Industry } from '../../dataModel/types';
import { selKey } from '../../state/mainSelection';
import { color, font, formatPrice, radius, selectAccent, selectSoft, selectSoftInk } from '../../theme/tokens';
import BrandDot, { brandLabelOf, modelNameWithoutBrand } from '../BrandMark';
import { filterBarTheme } from '../FilterBar';
import {
  brandOfModel,
  configTextOf,
  defaultColorSkuIds,
  modelEntryInfo,
  modelNameOf,
  ownBrand,
  referencePriceOf,
  searchProductTree,
  sortModelNodes,
  tiersOfScope,
  toggleSku,
  type BrandNode,
  type ModelNode,
  type ModelSortMode,
  type RomramNode,
} from '../ProductCascader/tree';
import { TIER_LABELS } from '../../dataModel/aggregate';
import { tierLabelShort } from '../../chart/PriceTrend/helpers';
import { ColorChip, POPOVER_Z, TIP_Z } from './pickerBits';
import { G } from './pickerGeometry';
import { contentSignature, readCombosOf, readCombosSnapshot, subscribeCombos, writeCombosOf, type StoredCombo } from './combos';
import { selectionValidFor } from '../../state/mainSelection';
import {
  applyFreeToggleMany,
  checkStateForTargets,
  filterTreeByTiers,
  freeSelectionsFromMains,
  picksForBrand,
  picksForBrands,
  picksForCompetitors,
  picksForModel,
  picksForOwn,
  picksForSeries,
  selectionOfRomram,
  usableRomramsOf,
  type ConfigPickScope,
  type TriCheckState,
} from './freeSelection';

const NUM: CSSProperties = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' };

export type FreeTargetDisplay = 'brand' | 'merge';

export interface FreePickerPanelProps {
  fullTree: BrandNode[];
  romramByKey: ReadonlyMap<string, RomramNode>;
  countryCode: string;
  industry: Industry;
  currency: 'usd' | 'local';
  contentH: number;
  selected: ProductSelection[];
  onChangeSelected: (next: ProductSelection[]) => void;
  targetDisplay: FreeTargetDisplay;
  onChangeTargetDisplay: (next: FreeTargetDisplay) => void;
  targetLayout: ColumnsLayout;
  onChangeTargetLayout: (next: ColumnsLayout) => void;
  onApply: () => void;
  onCancel: () => void;
  onSaveTemplate: () => void;
}

const allKeysOfBrand = (b: BrandNode): string[] =>
  b.series.flatMap((s) => s.models.flatMap((m) => usableRomramsOf(m.romrams).map((r) => selKey({ modelId: r.modelId, romram: r.romram, skuIds: [] }))));

const allKeysOfSeries = (s: BrandNode['series'][number]): string[] =>
  s.models.flatMap((m) => usableRomramsOf(m.romrams).map((r) => selKey({ modelId: r.modelId, romram: r.romram, skuIds: [] })));

const allKeysOfModel = (m: ModelNode): string[] =>
  usableRomramsOf(m.romrams).map((r) => selKey({ modelId: r.modelId, romram: r.romram, skuIds: [] }));

const pillStyle = (active: boolean): CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  height: 24,
  padding: '0 9px',
  borderRadius: radius.control,
  border: `1px solid ${active ? selectAccent : color.hairline}`,
  background: active ? selectSoft : color.canvas,
  color: active ? selectSoftInk : color.body,
  fontSize: 12,
  fontWeight: active ? 600 : 400,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  flexShrink: 0,
});

export default function FreePickerPanel({
  fullTree,
  romramByKey,
  countryCode,
  industry,
  currency,
  contentH,
  selected,
  onChangeSelected,
  targetDisplay,
  onChangeTargetDisplay,
  targetLayout,
  onChangeTargetLayout,
  onApply,
  onCancel,
  onSaveTemplate,
}: FreePickerPanelProps): ReactNode {
  const [query, setQuery] = useState('');
  const [selectedTiers, setSelectedTiers] = useState<ReadonlySet<string>>(new Set());
  const [configScope, setConfigScope] = useState<ConfigPickScope>('primary');
  const [sort, setSort] = useState<ModelSortMode>('default');
  const [activeBrandKey, setActiveBrandKey] = useState<string | null>(null);

  const ob = ownBrand();
  const tierCodes = useMemo(() => tiersOfScope(industry, countryCode), [industry, countryCode]);
  const allCombos = useSyncExternalStore(subscribeCombos, () => readCombosSnapshot(industry));
  const freeCombos = useMemo(() => allCombos.filter((c) => c.pickerMode === 'free'), [allCombos]);

  const applyFreeCombo = (combo: StoredCombo): void => {
    const valid = freeSelectionsFromMains(combo.cards).filter((s) => selectionValidFor(s, countryCode, industry));
    onChangeSelected(valid);
  };
  const deleteFreeCombo = (combo: StoredCombo): void => {
    const sig = contentSignature(combo.cards);
    const all = readCombosOf(industry);
    const next = all.filter((c) => !(c.label === combo.label && contentSignature(c.cards) === sig));
    writeCombosOf(industry, next);
  };

  // 切换国家/产业时清掉失效的档位筛选
  useEffect(() => {
    setSelectedTiers(new Set());
    setQuery('');
  }, [countryCode, industry]);

  const tierFilteredTree = useMemo(
    () => filterTreeByTiers(fullTree, selectedTiers, countryCode),
    [fullTree, selectedTiers, countryCode],
  );
  const visibleTree = useMemo(
    () => searchProductTree(tierFilteredTree, query),
    [tierFilteredTree, query],
  );

  // 保持激活品牌有效
  useEffect(() => {
    if (!visibleTree.length) {
      setActiveBrandKey(null);
      return;
    }
    if (activeBrandKey && visibleTree.some((b) => b.key === activeBrandKey)) return;
    setActiveBrandKey(visibleTree[0].key);
  }, [visibleTree, activeBrandKey]);

  const activeBrand = useMemo(
    () => visibleTree.find((b) => b.key === activeBrandKey) ?? visibleTree[0] ?? null,
    [visibleTree, activeBrandKey],
  );

  const selectedKeys = useMemo(() => new Set(selected.map(selKey)), [selected]);

  // 快捷全选目标集（始终作用于当前档位/搜索可见范围）
  const ownTargets = useMemo(
    () => picksForOwn(visibleTree, configScope, countryCode, industry),
    [visibleTree, configScope, countryCode, industry],
  );
  const compTargets = useMemo(
    () => picksForCompetitors(visibleTree, configScope, countryCode, industry),
    [visibleTree, configScope, countryCode, industry],
  );
  const allVisibleTargets = useMemo(
    () => picksForBrands(visibleTree, configScope, countryCode, industry),
    [visibleTree, configScope, countryCode, industry],
  );

  const ownAllKeys = useMemo(
    () => visibleTree.filter((b) => b.key === ob).flatMap(allKeysOfBrand),
    [visibleTree, ob],
  );
  const compAllKeys = useMemo(
    () => visibleTree.filter((b) => b.key !== ob).flatMap(allKeysOfBrand),
    [visibleTree, ob],
  );
  const allVisibleKeys = useMemo(() => visibleTree.flatMap(allKeysOfBrand), [visibleTree]);

  const ownState: TriCheckState = useMemo(
    () => checkStateForTargets(selectedKeys, ownTargets, ownAllKeys),
    [selectedKeys, ownTargets, ownAllKeys],
  );
  const compState: TriCheckState = useMemo(
    () => checkStateForTargets(selectedKeys, compTargets, compAllKeys),
    [selectedKeys, compTargets, compAllKeys],
  );
  const allBrandState: TriCheckState = useMemo(
    () => checkStateForTargets(selectedKeys, allVisibleTargets, allVisibleKeys),
    [selectedKeys, allVisibleTargets, allVisibleKeys],
  );

  const toggleTargets = (
    targets: ProductSelection[],
    state: TriCheckState,
    dropKeys: string[],
  ): void => {
    if (!targets.length) return;
    if (state === 'checked') {
      onChangeSelected(applyFreeToggleMany(selected, targets, false, new Set(dropKeys)));
    } else {
      onChangeSelected(applyFreeToggleMany(selected, targets, true));
    }
  };

  const toggleSingleRomram = (node: RomramNode): void => {
    const k = selKey({ modelId: node.modelId, romram: node.romram, skuIds: [] });
    if (selectedKeys.has(k)) {
      onChangeSelected(selected.filter((s) => selKey(s) !== k));
    } else {
      onChangeSelected([...selected, selectionOfRomram(node, countryCode)]);
    }
  };

  const toggleTier = (tierCode: string): void => {
    setSelectedTiers((prev) => {
      const next = new Set(prev);
      if (next.has(tierCode)) next.delete(tierCode);
      else next.add(tierCode);
      return next;
    });
  };

  // 已选清单按品牌归组（顺序遵循产品树品牌顺序）
  const brandOrderRank = useMemo(() => {
    const m = new Map<string, number>();
    fullTree.forEach((b, i) => m.set(b.key, i));
    return m;
  }, [fullTree]);

  const selectedByBrand = useMemo(() => {
    const map = new Map<string, ProductSelection[]>();
    for (const sel of selected) {
      const b = brandOfModel(sel.modelId);
      const list = map.get(b);
      if (list) list.push(sel);
      else map.set(b, [sel]);
    }
    return [...map.entries()].sort(
      (a, b) => (brandOrderRank.get(a[0]) ?? 999) - (brandOrderRank.get(b[0]) ?? 999) || a[0].localeCompare(b[0]),
    );
  }, [selected, brandOrderRank]);

  const isSearching = query.trim().length > 0;
  const middleBrands = isSearching ? visibleTree : activeBrand ? [activeBrand] : [];
  const middleModelTotal = middleBrands.reduce((n, b) => n + b.modelCount, 0);

  // 可视区域高度：留出快捷栏与可选档位栏 / 模板栏
  const listH = Math.max(200, contentH - (tierCodes.length > 0 ? 34 : 0) - (freeCombos.length > 0 ? 32 : 0));

  return (
    <ConfigProvider theme={filterBarTheme}>
      <div data-testid="free-picker-panel" style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        {/* 快捷筛选与批量动作条 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: `8px ${G.panelPadX}px`,
            borderBottom: `1px solid ${color.hairline}`,
            flexWrap: 'wrap',
          }}
        >
          <Input
            allowClear
            size="small"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="搜索品牌 / 系列 / 型号 / 配置"
            aria-label="搜索产品"
            data-testid="free-picker-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ width: 212 }}
          />
          {ownTargets.length > 0 && (
            <button
              type="button"
              data-testid="free-pick-own"
              aria-pressed={ownState === 'checked'}
              onClick={() => toggleTargets(ownTargets, ownState, ownAllKeys)}
              style={pillStyle(ownState === 'checked')}
            >
              <span>全选我司</span>
              <span className="tnum" style={{ ...NUM, fontSize: 11, opacity: 0.78 }}>
                {ownTargets.length}
              </span>
            </button>
          )}
          {compTargets.length > 0 && (
            <button
              type="button"
              data-testid="free-pick-comp"
              aria-pressed={compState === 'checked'}
              onClick={() => toggleTargets(compTargets, compState, compAllKeys)}
              style={pillStyle(compState === 'checked')}
            >
              <span>全选竞品</span>
              <span className="tnum" style={{ ...NUM, fontSize: 11, opacity: 0.78 }}>
                {compTargets.length}
              </span>
            </button>
          )}
          <span style={{ flex: 1 }} />
          <Tooltip
            title="勾选品牌/系列或快捷全选时：主力配置每型号选 1 个核心版本（防摆位图/折线拥挤）；全部配置则勾选该型号所有在售配置"
            zIndex={TIP_Z}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <span style={{ fontSize: 11, color: color.mute }}>批量粒度</span>
              <Segmented
                size="small"
                aria-label="批量勾选配置粒度"
                data-testid="free-config-scope"
                value={configScope}
                onChange={(v) => setConfigScope(v as ConfigPickScope)}
                options={[
                  { value: 'primary', label: '主力配置' },
                  { value: 'all', label: '全部配置' },
                ]}
              />
            </span>
          </Tooltip>
        </div>

        {/* 自由选品已存模板行（有保存时自动出现，不占空位） */}
        {freeCombos.length > 0 && (
          <div
            data-testid="free-template-bar"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: `4px ${G.panelPadX}px`,
              borderBottom: `1px solid ${color.hairline}`,
              overflowX: 'auto',
              scrollbarWidth: 'none',
            }}
          >
            <span style={{ fontSize: 11, color: color.mute, flexShrink: 0 }}>模板</span>
            {freeCombos.map((c) => (
              <span
                key={`${c.label}-${contentSignature(c.cards)}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  height: 22,
                  padding: '0 4px 0 8px',
                  borderRadius: radius.control,
                  border: `1px solid ${color.hairline}`,
                  background: color.canvas,
                  flexShrink: 0,
                }}
              >
                <button
                  type="button"
                  data-testid="free-template-chip"
                  onClick={() => applyFreeCombo(c)}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    padding: 0,
                    fontSize: 11,
                    color: color.ink,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {c.label} <span className="tnum" style={{ ...NUM, color: color.mute }}>({c.cards.length})</span>
                </button>
                <Popconfirm
                  title={`删除模板「${c.label}」？`}
                  okText="删除"
                  cancelText="取消"
                  zIndex={POPOVER_Z}
                  onConfirm={() => deleteFreeCombo(c)}
                >
                  <button
                    type="button"
                    aria-label={`删除模板 ${c.label}`}
                    style={{
                      width: 16,
                      height: 16,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      border: 'none',
                      background: 'transparent',
                      color: color.mute,
                      cursor: 'pointer',
                      padding: 0,
                    }}
                  >
                    <DeleteOutlined style={{ fontSize: 10 }} />
                  </button>
                </Popconfirm>
              </span>
            ))}
          </div>
        )}

        {/* 多选价格档位筛选条 */}
        {tierCodes.length > 0 && (
          <div
            data-testid="free-tier-bar"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: `5px ${G.panelPadX}px`,
              borderBottom: `1px solid ${color.hairline}`,
              background: color.canvasSoft,
              overflowX: 'auto',
              scrollbarWidth: 'none',
            }}
          >
            <span style={{ fontSize: 11, color: color.mute, flexShrink: 0 }}>档位</span>
            <button
              type="button"
              data-testid="free-tier-all"
              aria-pressed={selectedTiers.size === 0}
              onClick={() => setSelectedTiers(new Set())}
              style={{ ...pillStyle(selectedTiers.size === 0), height: 22, fontSize: 11, padding: '0 8px' }}
            >
              全部
            </button>
            {tierCodes.map((code) => {
              const on = selectedTiers.has(code);
              const label = tierLabelShort(TIER_LABELS[code] ?? code);
              return (
                <button
                  key={code}
                  type="button"
                  data-testid={`free-tier-${code}`}
                  aria-pressed={on}
                  onClick={() => toggleTier(code)}
                  style={{ ...pillStyle(on), height: 22, fontSize: 11, padding: '0 8px' }}
                >
                  <span className="tnum" style={NUM}>{label}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* 三栏主体：左品牌 · 中系列/型号/配置 · 右已选清单 */}
        <div
          style={{
            display: 'flex',
            height: listH,
            minHeight: 220,
            borderBottom: `1px solid ${color.hairline}`,
            overflow: 'hidden',
          }}
        >
          {/* 左栏：品牌勾选 */}
          <div
            data-testid="free-brand-col"
            style={{
              width: 184,
              flexShrink: 0,
              borderRight: `1px solid ${color.hairline}`,
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
            }}
          >
            <div
              style={{
                height: 30,
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '0 10px',
                borderBottom: `1px solid ${color.hairline}`,
                background: color.canvasSoft,
                flexShrink: 0,
              }}
            >
              <Checkbox
                aria-label="全选全部品牌"
                data-testid="free-brand-check-all"
                checked={allBrandState === 'checked'}
                indeterminate={allBrandState === 'indeterminate'}
                disabled={allVisibleTargets.length === 0}
                onChange={() => toggleTargets(allVisibleTargets, allBrandState, allVisibleKeys)}
              />
              <span style={{ fontSize: 11, fontWeight: 600, color: color.body }}>品牌</span>
              <span className="tnum" style={{ ...NUM, marginLeft: 'auto', fontSize: 11, color: color.mute }}>
                {visibleTree.length}
              </span>
            </div>
            <div style={{ flex: 1, overflowY: 'auto', padding: 4 }}>
              {visibleTree.length === 0 ? (
                <div style={{ padding: 16, fontSize: 12, color: color.mute, textAlign: 'center' }}>无匹配品牌</div>
              ) : (
                visibleTree.map((b) => {
                  const targets = picksForBrand(b, configScope, countryCode, industry);
                  const allKeys = allKeysOfBrand(b);
                  const cState = checkStateForTargets(selectedKeys, targets, allKeys);
                  const selCount = allKeys.filter((k) => selectedKeys.has(k)).length;
                  const active = !isSearching && activeBrand?.key === b.key;
                  return (
                    <div
                      key={b.key}
                      data-testid={`free-brand-row-${b.key}`}
                      onClick={() => {
                        setActiveBrandKey(b.key);
                        if (isSearching) setQuery('');
                      }}
                      style={{
                        height: 30,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '0 6px',
                        borderRadius: radius.control,
                        background: active ? selectSoft : 'transparent',
                        cursor: 'pointer',
                      }}
                    >
                      <span onClick={(e) => e.stopPropagation()}>
                        <Checkbox
                          aria-label={`选择品牌 ${brandLabelOf(b.key)}`}
                          data-testid={`free-brand-check-${b.key}`}
                          checked={cState === 'checked'}
                          indeterminate={cState === 'indeterminate'}
                          onChange={() => toggleTargets(targets, cState, allKeys)}
                        />
                      </span>
                      <BrandDot brand={b.key} />
                      <span
                        className="lpl-ellipsis"
                        style={{
                          flex: 1,
                          minWidth: 0,
                          fontSize: 12,
                          fontWeight: active || selCount > 0 ? 600 : 400,
                          color: active ? selectSoftInk : color.ink,
                        }}
                      >
                        {brandLabelOf(b.key)}
                      </span>
                      <span
                        className="tnum"
                        style={{
                          ...NUM,
                          fontSize: 11,
                          color: selCount > 0 ? selectSoftInk : color.mute,
                          flexShrink: 0,
                        }}
                      >
                        {selCount > 0 ? `${selCount}/${b.modelCount}` : b.modelCount}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* 中栏：系列 / 型号 / 内联配置胶囊 */}
          <div
            data-testid="free-model-col"
            style={{
              flex: 1,
              minWidth: 0,
              borderRight: `1px solid ${color.hairline}`,
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
            }}
          >
            <div
              style={{
                height: 30,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '0 12px',
                borderBottom: `1px solid ${color.hairline}`,
                background: color.canvasSoft,
                flexShrink: 0,
              }}
            >
              <span style={{ fontSize: 11, fontWeight: 600, color: color.body }}>
                {isSearching
                  ? `跨品牌搜索结果 · ${middleModelTotal} 款型号`
                  : activeBrand
                    ? `${brandLabelOf(activeBrand.key)} · ${activeBrand.modelCount} 款型号`
                    : '型号与配置'}
              </span>
              <span style={{ flex: 1 }} />
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <button
                  type="button"
                  onClick={() => setSort('default')}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    padding: '0 4px',
                    fontSize: 11,
                    fontWeight: sort === 'default' ? 600 : 400,
                    color: sort === 'default' ? selectSoftInk : color.mute,
                    cursor: 'pointer',
                  }}
                >
                  默认
                </button>
                <span style={{ fontSize: 10, color: color.hairline }}>|</span>
                <button
                  type="button"
                  onClick={() => setSort('price')}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    padding: '0 4px',
                    fontSize: 11,
                    fontWeight: sort === 'price' ? 600 : 400,
                    color: sort === 'price' ? selectSoftInk : color.mute,
                    cursor: 'pointer',
                  }}
                >
                  价格
                </button>
              </span>
            </div>
            <div style={{ flex: 1, overflowY: 'auto', padding: '6px 10px 10px' }}>
              {middleBrands.length === 0 ? (
                <div style={{ padding: 32, textAlign: 'center', fontSize: 12, color: color.mute }}>
                  没有匹配的产品，试试清空搜索词或放宽档位筛选
                </div>
              ) : (
                middleBrands.map((b) => (
                  <div key={b.key} style={{ marginBottom: isSearching ? 10 : 0 }}>
                    {isSearching && (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '4px 4px 2px',
                          fontSize: 11,
                          fontWeight: 600,
                          color: color.mute,
                        }}
                      >
                        <BrandDot brand={b.key} />
                        <span>{brandLabelOf(b.key)}</span>
                      </div>
                    )}
                    {b.series.map((s) => {
                      const sTargets = picksForSeries(s, configScope, countryCode, industry);
                      const sAllKeys = allKeysOfSeries(s);
                      const sState = checkStateForTargets(selectedKeys, sTargets, sAllKeys);
                      const sortedModels = sortModelNodes(s.models, sort, currency);
                      return (
                        <div key={s.key} style={{ marginBottom: 8 }}>
                          <div
                            style={{
                              height: 26,
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                              padding: '0 6px',
                              borderRadius: radius.control,
                              background: color.canvasSoft,
                              marginBottom: 4,
                            }}
                          >
                            <Checkbox
                              aria-label={`选择系列 ${s.title}`}
                              data-testid={`free-series-check-${s.key}`}
                              checked={sState === 'checked'}
                              indeterminate={sState === 'indeterminate'}
                              onChange={() => toggleTargets(sTargets, sState, sAllKeys)}
                            />
                            <span style={{ fontSize: 11, fontWeight: 600, color: color.body }}>{s.title}</span>
                            {s.eol && <span style={{ fontSize: 10, color: color.mute }}>退市</span>}
                            <span className="tnum" style={{ ...NUM, marginLeft: 'auto', fontSize: 11, color: color.mute }}>
                              {s.models.length} 款
                            </span>
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, paddingLeft: 4 }}>
                            {sortedModels.map((m) => {
                              const usable = usableRomramsOf(m.romrams);
                              const degenerate = usable.length === 1 && usable[0].romram === '—';
                              const mTargets = picksForModel(m, configScope, countryCode, industry);
                              const mAllKeys = allKeysOfModel(m);
                              const mState = checkStateForTargets(selectedKeys, mTargets, mAllKeys);
                              const entry = modelEntryInfo(m, currency);
                              return (
                                <div
                                  key={m.modelId}
                                  data-testid={`free-model-row-${m.modelId}`}
                                  style={{
                                    padding: '4px 6px',
                                    borderRadius: radius.control,
                                    border: `1px solid ${mState !== 'none' ? selectSoft : 'transparent'}`,
                                    background: mState !== 'none' ? color.canvasSoft : 'transparent',
                                  }}
                                >
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                                    <Checkbox
                                      aria-label={`选择型号 ${m.label}`}
                                      data-testid={`free-model-check-${m.modelId}`}
                                      checked={mState === 'checked'}
                                      indeterminate={mState === 'indeterminate'}
                                      onChange={() => toggleTargets(mTargets, mState, mAllKeys)}
                                    />
                                    <span
                                      onClick={() => toggleTargets(mTargets, mState, mAllKeys)}
                                      className="lpl-ellipsis"
                                      style={{
                                        fontSize: 12,
                                        fontWeight: mState !== 'none' ? 600 : 500,
                                        color: m.eol ? color.mute : color.ink,
                                        cursor: 'pointer',
                                        flex: 1,
                                        minWidth: 0,
                                      }}
                                    >
                                      {modelNameWithoutBrand(m.brand, m.label)}
                                    </span>
                                    {m.eol && <span style={{ fontSize: 10, color: color.mute, flexShrink: 0 }}>退市</span>}
                                    <span
                                      className="tnum"
                                      style={{
                                        ...NUM,
                                        fontSize: 11,
                                        color: entry.price == null ? color.hairlineStrong : color.mute,
                                        flexShrink: 0,
                                        whiteSpace: 'nowrap',
                                      }}
                                    >
                                      {entry.price == null ? '—' : formatPrice(Math.round(entry.price), currency)}
                                    </span>
                                  </div>
                                  {!degenerate && (
                                    <div
                                      style={{
                                        display: 'flex',
                                        flexWrap: 'wrap',
                                        gap: 4,
                                        paddingLeft: 22,
                                        marginTop: 4,
                                      }}
                                    >
                                      {usable.map((r) => {
                                        const rk = selKey({ modelId: r.modelId, romram: r.romram, skuIds: [] });
                                        const on = selectedKeys.has(rk);
                                        const rp = referencePriceOf(r, currency);
                                        const cfgTxt = configTextOf(r.romram) || '默认';
                                        return (
                                          <button
                                            key={r.key}
                                            type="button"
                                            role="checkbox"
                                            aria-checked={on}
                                            data-testid={`free-cfg-${r.modelId}__${r.romram.replace(/\s+/g, '')}`}
                                            onClick={() => toggleSingleRomram(r)}
                                            style={{
                                              display: 'inline-flex',
                                              alignItems: 'center',
                                              gap: 4,
                                              height: 22,
                                              padding: '0 7px',
                                              borderRadius: radius.control,
                                              border: `1px solid ${on ? selectAccent : color.hairline}`,
                                              background: on ? selectSoft : color.canvas,
                                              color: on ? selectSoftInk : color.body,
                                              fontSize: 11,
                                              fontWeight: on ? 600 : 400,
                                              cursor: 'pointer',
                                              whiteSpace: 'nowrap',
                                            }}
                                          >
                                            <span className="tnum" style={NUM}>{cfgTxt}</span>
                                            {usable.length > 1 && rp != null && (
                                              <span className="tnum" style={{ ...NUM, fontSize: 10, color: on ? selectSoftInk : color.mute, opacity: 0.85 }}>
                                                {formatPrice(Math.round(rp), currency)}
                                              </span>
                                            )}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* 右栏：已选清单（按品牌分组 + 次级配置微调 + 单行删） */}
          <div
            data-testid="free-selected-col"
            style={{
              width: 268,
              flexShrink: 0,
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
              background: color.canvasSoft,
            }}
          >
            <div
              style={{
                height: 30,
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '0 10px',
                borderBottom: `1px solid ${color.hairline}`,
                flexShrink: 0,
              }}
            >
              <span className="tnum" style={{ ...NUM, fontSize: 11, fontWeight: 600, color: color.ink }}>
                已选 {selected.length} 款
              </span>
              {selectedByBrand.length > 0 && (
                <span className="tnum" style={{ ...NUM, fontSize: 11, color: color.mute }}>
                  · {selectedByBrand.length} 品牌
                </span>
              )}
              <span style={{ flex: 1 }} />
              {selected.length > 0 && (
                <button
                  type="button"
                  data-testid="free-clear-all"
                  onClick={() => onChangeSelected([])}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    padding: 0,
                    fontSize: 11,
                    color: color.mute,
                    cursor: 'pointer',
                  }}
                >
                  清空
                </button>
              )}
            </div>
            <div style={{ flex: 1, overflowY: 'auto', padding: '6px 8px 10px' }}>
              {selected.length === 0 ? (
                <div style={{ padding: '32px 10px', textAlign: 'center', fontSize: 12, color: color.mute, lineHeight: 1.6 }}>
                  勾选左侧品牌或型号，或点上方「全选我司 / 全选竞品」快速批量选品
                </div>
              ) : (
                selectedByBrand.map(([brandKey, items]) => (
                  <div key={brandKey} style={{ marginBottom: 8 }}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 5,
                        padding: '2px 4px',
                        fontSize: 11,
                        fontWeight: 600,
                        color: color.body,
                      }}
                    >
                      <BrandDot brand={brandKey} />
                      <span>{brandLabelOf(brandKey)}</span>
                      <span className="tnum" style={{ ...NUM, color: color.mute, fontWeight: 400 }}>
                        {items.length}
                      </span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 2 }}>
                      {items.map((sel) => {
                        const k = selKey(sel);
                        const node = romramByKey.get(`${sel.modelId}|${sel.romram}`);
                        const cfg = configTextOf(sel.romram);
                        const shortName = modelNameWithoutBrand(brandKey, modelNameOf(sel.modelId));
                        return (
                          <div
                            key={k}
                            data-testid="free-selected-row"
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 4,
                              minHeight: 26,
                              padding: '2px 6px',
                              borderRadius: radius.control,
                              border: `1px solid ${color.hairline}`,
                              background: color.canvas,
                            }}
                          >
                            <span className="lpl-ellipsis" title={`${shortName} ${cfg}`} style={{ flex: 1, minWidth: 0, fontSize: 12, color: color.ink }}>
                              {shortName}
                            </span>
                            {cfg && (
                              <span
                                className="tnum lpl-ellipsis"
                                title={cfg}
                                style={{
                                  ...NUM,
                                  fontSize: 10.5,
                                  color: color.body,
                                  background: color.canvasSoft2,
                                  padding: '0 5px',
                                  borderRadius: radius.control,
                                  maxWidth: 92,
                                  flexShrink: 0,
                                }}
                              >
                                {cfg}
                              </span>
                            )}
                            {node && node.selectableColors.length > 0 && (
                              <ColorChip
                                node={node}
                                skuIds={sel.skuIds}
                                tone="soft"
                                currency={currency}
                                onToggle={(skuId, next) => {
                                  const nextList = toggleSku(selected, node, skuId, next);
                                  onChangeSelected(nextList);
                                }}
                                onReset={() => {
                                  const def = defaultColorSkuIds(node, countryCode);
                                  onChangeSelected(selected.map((x) => (selKey(x) === k ? { ...x, skuIds: def } : x)));
                                }}
                              />
                            )}
                            <button
                              type="button"
                              aria-label={`移除 ${shortName}`}
                              onClick={() => onChangeSelected(selected.filter((x) => selKey(x) !== k))}
                              style={{
                                width: 18,
                                height: 18,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                border: 'none',
                                borderRadius: radius.control,
                                background: 'transparent',
                                color: color.mute,
                                cursor: 'pointer',
                                padding: 0,
                                flexShrink: 0,
                              }}
                            >
                              <CloseOutlined style={{ fontSize: 10 }} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* 底部操作栏：应用后视图直选 + 存为模板 + 取消 / 应用 */}
        <div
          style={{
            boxSizing: 'border-box',
            height: G.footerH,
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: `0 ${G.panelPadX}px`,
            flexShrink: 0,
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <span style={{ fontSize: 12, color: color.mute }}>显示</span>
            <Segmented
              size="small"
              aria-label="自由选品显示方式"
              data-testid="free-display-switch"
              value={targetDisplay}
              onChange={(v) => onChangeTargetDisplay(v as FreeTargetDisplay)}
              options={[
                { value: 'brand', label: '品牌分图' },
                { value: 'merge', label: '合并一图' },
              ]}
            />
          </span>
          {targetDisplay === 'brand' && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <span style={{ fontSize: 12, color: color.mute }}>形态</span>
              <Segmented
                size="small"
                aria-label="自由选品图表形态"
                data-testid="free-layout-switch"
                value={targetLayout}
                onChange={(v) => onChangeTargetLayout(v as ColumnsLayout)}
                options={[
                  { value: 'trend', label: '趋势' },
                  { value: 'placement', label: '摆位' },
                ]}
              />
            </span>
          )}
          <span style={{ flex: 1 }} />
          <button
            type="button"
            data-testid="free-save-template"
            disabled={selected.length === 0}
            onClick={onSaveTemplate}
            style={{
              height: 30,
              padding: '0 10px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              borderRadius: radius.control,
              border: `1px solid ${color.hairline}`,
              background: color.canvas,
              color: color.body,
              fontSize: 12,
              cursor: selected.length === 0 ? 'not-allowed' : 'pointer',
              opacity: selected.length === 0 ? 0.45 : 1,
            }}
          >
            <SaveOutlined style={{ fontSize: 12 }} /> 存为模板
          </button>
          <button
            type="button"
            data-testid="free-picker-cancel"
            onClick={onCancel}
            style={{
              height: 30,
              padding: '0 12px',
              borderRadius: radius.control,
              border: `1px solid ${color.hairline}`,
              background: color.canvas,
              color: color.body,
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            取消
          </button>
          <button
            type="button"
            data-testid="free-picker-apply"
            className="lpl-pk-primary"
            onClick={onApply}
            style={{
              height: 30,
              minWidth: 78,
              padding: '0 16px',
              borderRadius: radius.control,
              border: 'none',
              background: color.ink,
              color: color.onPrimary,
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <span className="tnum" style={NUM}>
              {selected.length > 0 ? `应用（${selected.length} 款）` : '应用'}
            </span>
          </button>
        </div>
      </div>
    </ConfigProvider>
  );
}
