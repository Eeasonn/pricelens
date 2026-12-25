// ============================================================
// 选品浮窗 · 产品组列表（2026-12-01 Figma 方案 A v3 F3-1 ~ F3-5 / R1）：
// 组卡全宽单列、列表全量纵向滚动（2026-12-04 Eason：「删除这个位置，直接在筛选器中上下滑动即可查看更多
// 产品；纵向上要出现和主图横向滚动条风格一致的滚动条」——顶行翻页器与「每页 3 组」退役，列表右侧是
// 分图横向滑动块同款的纵向滑动块 PickerListScrollBar）；一行一个产品、行高 28。
// 每行：色点 · 品牌（mute）· 型号（居左、唯一弹性元素）· 配置 chip（可切换）· 版本 chip（次级配置）
// · 价格（11 号 mute 右对齐、贴右缘）。任何情况下不出现内部横向滚动条。
// 2026-12-01 晚 Eason：产品组上不要多余信息（标记 / 跟随标签全部去掉），组名 = 主关注品名称，组卡真边框。
// 2026-12-01 深夜 Eason：①去掉产品组内第一行，标题行直接承载主品信息；②产品之间不画分割线，每个产品一个
// hairline 圆角框；③模板 chip 行回到面板最上方占一行（TemplateRow）。
// 2026-12-01 深夜第四轮 Eason：④组栏左上角放组名（产品组模式 = 主品名）；⑤「我的价格」再居右——行尾不再给
// 删除按钮留位，可删除的行悬停时行首色点换成 ×；⑥「显示」切到品牌 / 系列 / 档位时，列表按同一依据重排成
// 小卡片、左上角写分组名，与底下的分列图一致；⑦「添加产品组」只推一个主按钮，多选缩成小框。
// 2026-12-04 Eason（产品组卡）：主产品字体加粗；去掉 1 / 2 / 3 序号；产品组卡改成不规则圆角矩形——
// 顶部只留一个小圆角的「耳」承载存为模板 / 删除，左缘用凹圆角自然拐下来接住主品所在的卡身，
// 卡身左上角就是主品行（不再有整条组栏）。品牌卡不变（左上角仍写品牌名）。
// ============================================================
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Checkbox, Popconfirm, Popover, Switch, Tooltip } from 'antd';
import { isImeKeyboardEvent } from '../editGuard';
import { CheckOutlined, CloseOutlined, DeleteOutlined, DownOutlined, EditOutlined, LockOutlined, MergeOutlined, MinusOutlined, PartitionOutlined, PlusOutlined, SaveOutlined } from '@ant-design/icons';
import { useIsNormalGuest } from '../../auth/session';
import { useFilters } from '../../state/FiltersContext';
import type { MainProduct, ProductSelection } from '../../state/filtersTypes';
import type { Industry } from '../../dataModel/types';
import { isHuaweiModel, remapMainsForScope, remapSelection, selKey, withGroupSelections } from '../../state/mainSelection';
import { groupNodesByModel, syncGroupSpecs, useSpecSync } from '../../state/specSync';
import { color, font, formatPrice, radius, selectAccent, selectAccentFaint, selectSoft, selectSoftFaint, selectSoftInk } from '../../theme/tokens';
import TemplateRow from './TemplateRow';
import { TEMPLATE_SCOPE_CAP, type ComboScope, type StoredCombo } from './combos';
import BrandDot, { brandLabelOf, fullModelName, modelNameWithoutBrand } from '../BrandMark';
import {
  brandOfModel,
  configTextOf,
  defaultColorSkuIds,
  formatSellingCountriesText,
  modelNameOf,
  referencePriceOf,
  sellingCountryCodesOfSelection,
  type ModelNode,
  type RomramNode,
} from '../ProductCascader/tree';
import { ColorChip, colorLabelOf, EDITABLE_BORDER, ESC_SELF_ATTR, POPOVER_Z, useTopEscClose, useTreeData } from './pickerBits';
import { G } from './pickerGeometry';
import { columnsOf } from '../../chart/PriceTrend/columnsModel';
import type { DisplayBasis } from './DisplayBasisSwitch';
import PickerListScrollBar from './PickerListScrollBar';
import { groupDisplayName, splitCardByBenchmark } from './groupSplit';
import SplitPreviewBody from './SplitPreviewBody';
import { mutePickerTip, usePickerTipMuted } from './pickerTipMute';
import { mainsUndoListSig, useOptionalSlotUi } from './slotUi';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;

/** 复选框视觉微件（14×14，支持三态：已选 / 半选 / 未选，与按档位面板完全同款） */
function SpecCheckBox({ state }: { state: 'checked' | 'indeterminate' | 'none' }) {
  const checked = state === 'checked';
  const partial = state === 'indeterminate';
  return (
    <span
      aria-hidden
      style={{
        width: 14,
        height: 14,
        borderRadius: 3.5,
        border: `1px solid ${checked || partial ? selectAccent : color.hairlineStrong}`,
        background: checked ? selectAccent : partial ? selectSoft : color.canvas,
        color: checked ? color.onPrimary : selectAccent,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        fontSize: 9,
      }}
    >
      {checked ? <CheckOutlined /> : partial ? <MinusOutlined /> : null}
    </span>
  );
}

/** 首屏多配置勾选浮层（2026-12-14 方案 6A）：
 *  - 顶部首行左对齐三态「全选」复选框（与下方各配置复选框垂直对齐，无「仅主力」按钮）；
 *  - 统一纯复选框多选（整行点击勾选/取消）；
 *  - 包裹统一右对齐配置簇（单配置点规格胶囊或 `+` 均可展开，多配置点 `+` 展开，增减配置期间浮层不卸载）；
 *  - 底部仅在当前型号单配置时保留「同步同组规格」开关（默认关闭）。 */
function ConfigPopover({
  sels,
  model,
  currency,
  open,
  onOpenChange,
  onToggleOption,
  onToggleSelectAll,
  onSyncReplace,
  children,
}: {
  sels: ProductSelection[];
  model: ModelNode;
  currency: 'usd' | 'local';
  open: boolean;
  onOpenChange: (next: boolean) => void;
  onToggleOption: (option: RomramNode) => void;
  onToggleSelectAll: () => void;
  onSyncReplace: (option: RomramNode) => void;
  children: ReactNode;
}) {
  const [specSync, setSpecSync] = useSpecSync();
  // Esc 与焦点在哪无关地关掉本下拉（审计修复 D-26）
  useTopEscClose(open, () => onOpenChange(false));
  const primarySel = sels[0];
  const selectedKeySet = new Set(sels.map(selKey));
  const totalOpts = model.romrams.length;
  const selectedInModel = model.romrams.filter((opt) =>
    selectedKeySet.has(selKey({ modelId: opt.modelId, romram: opt.romram, skuIds: [] })),
  );
  const selectedCount = selectedInModel.length;
  const allSelected = selectedCount === totalOpts && totalOpts > 0;
  const selectAllState: 'checked' | 'indeterminate' | 'none' =
    allSelected ? 'checked' : selectedCount > 0 ? 'indeterminate' : 'none';
  const showSpecSync = sels.length === 1;

  return (
    <Popover
      trigger="click"
      open={open}
      onOpenChange={onOpenChange}
      placement="bottomRight"
      zIndex={POPOVER_Z}
      destroyOnHidden
      getPopupContainer={(node) => node.closest('[data-lpl-picker-panel]') ?? document.body}
      styles={{ body: { padding: 5, width: 'max-content', minWidth: 196, maxWidth: 300 } }}
      content={(
        <div onClick={(e) => e.stopPropagation()} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {/* 顶部第一行：左对齐三态「全选」复选框，与下方各配置复选框左缘严格对齐 */}
          <button
            type="button"
            data-testid="group-config-select-all"
            aria-label={`全选 ${modelNameOf(primarySel.modelId)} 全部配置`}
            aria-pressed={allSelected}
            className="lpl-pk-ghost"
            onClick={() => onToggleSelectAll()}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 7,
              height: 28,
              padding: '0 7px',
              border: 'none',
              borderRadius: radius.control,
              background: 'transparent',
              color: allSelected ? selectSoftInk : color.ink,
              font: 'inherit',
              fontSize: 12,
              fontWeight: 600,
              textAlign: 'left',
              cursor: 'pointer',
              width: '100%',
              boxSizing: 'border-box',
            }}
          >
            <SpecCheckBox state={selectAllState} />
            <span>全选</span>
            <span className="tnum" style={{ ...NUM, marginLeft: 'auto', fontSize: 11, fontWeight: 500, color: color.mute }}>
              {selectedCount}/{totalOpts}
            </span>
          </button>
          <div style={{ height: 1, background: color.hairline, margin: '2px 4px' }} />
          <div
            role="listbox"
            aria-multiselectable="true"
            aria-label={`配置 ${modelNameOf(primarySel.modelId)}`}
            style={{ display: 'flex', flexDirection: 'column', gap: 1, maxHeight: 240, overflowY: 'auto' }}
          >
            {model.romrams.map((option) => {
              const optKey = selKey({ modelId: option.modelId, romram: option.romram, skuIds: [] });
              const selected = selectedKeySet.has(optKey);
              const soleRemaining = selected && sels.length <= 1;
              const optPrice = referencePriceOf(option, currency);
              return (
                <button
                  key={option.key}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-testid="group-config-option"
                  title={soleRemaining ? '至少保留 1 个配置（移除产品请点行首 ×）' : undefined}
                  className={selected ? undefined : 'lpl-pk-ghost'}
                  onClick={() => {
                    if (showSpecSync && specSync && !selected) {
                      onSyncReplace(option);
                      onOpenChange(false);
                      return;
                    }
                    if (soleRemaining) return;
                    onToggleOption(option);
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 7,
                    minHeight: 27,
                    padding: '0 7px',
                    border: 'none',
                    borderRadius: radius.control,
                    background: selected ? selectSoft : 'transparent',
                    color: selected ? selectSoftInk : color.ink,
                    font: 'inherit',
                    fontSize: 12,
                    fontWeight: selected ? 600 : 400,
                    textAlign: 'left',
                    cursor: soleRemaining ? 'default' : 'pointer',
                    boxSizing: 'border-box',
                    width: '100%',
                  }}
                >
                  <SpecCheckBox state={selected ? 'checked' : 'none'} />
                  <span className="tnum lpl-ellipsis" style={{ ...NUM, whiteSpace: 'nowrap' }}>
                    {configTextOf(option.romram) || '标准版'}
                  </span>
                  {optPrice != null && (
                    <span
                      className="tnum"
                      style={{
                        ...NUM,
                        marginLeft: 'auto',
                        paddingLeft: 8,
                        fontSize: 11,
                        fontWeight: 400,
                        color: selected ? selectSoftInk : color.mute,
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}
                    >
                      {formatPrice(Math.round(optPrice), currency)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {showSpecSync && (
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                padding: '6px 7px 2px',
                marginTop: 2,
                borderTop: `1px solid ${color.hairline}`,
              }}
            >
              <Tooltip title="开启后，点选其他配置将同步替换同组其余产品到最匹配规格" mouseEnterDelay={0.4} zIndex={POPOVER_Z + 10}>
                <span style={{ fontSize: 11, fontWeight: specSync ? 600 : 400, color: specSync ? selectSoftInk : color.mute, whiteSpace: 'nowrap' }}>
                  同步同组规格
                </span>
              </Tooltip>
              <Switch size="small" checked={specSync} onChange={setSpecSync} aria-label="同步同组规格" data-testid="spec-sync-switch" />
            </div>
          )}
        </div>
      )}
    >
      {children}
    </Popover>
  );
}

/** 方案 6A 统一配置胶囊样式（单 SKU / 多 SKU 单选 / 多配置多选共用同一视觉家族） */
const UNIFIED_PILL_BASE: CSSProperties = {
  ...NUM,
  display: 'inline-flex',
  alignItems: 'center',
  height: 22,
  borderRadius: radius.control,
  background: color.canvasSoft2,
  border: `1px solid ${color.hairline}`,
  fontSize: 11.5,
  fontWeight: 500,
  lineHeight: '20px',
  color: color.body,
  whiteSpace: 'nowrap',
  boxSizing: 'border-box',
  minWidth: 0,
  flexShrink: 0,
};
/** 视觉方案 A：无内框产品行，单行高 33px（多配置超长自然在右侧配置区折行） */
const ROW_BOX: CSSProperties = { boxSizing: 'border-box', minHeight: 33 };
/** 行首槽位宽：平时是品牌色点；可删除的行悬停时色点换成 ×（位置相同、不占额外空间） */
const LEAD_W = 14;
/** 组顶栏右侧操作图标按钮（存为模板 / 删除）：统一 22×22 / 5px 圆角 */
const TAB_BTN: CSSProperties = { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 22, height: 22, padding: 0, border: 'none', borderRadius: 5, background: 'transparent', color: color.mute, cursor: 'pointer', flexShrink: 0 };

/** 产品行（方案 6A：单配置与多配置统一右侧柔和胶囊家族 + 独立 22×22 `+` 按钮 + 可切换显示价格） */
export function GroupRow({
  card,
  sel,
  sels,
  isMain,
  deletable,
  cardRowCount,
  readOnly,
  showPrice = true,
  mains,
  onChangeMains,
  editingTemplateScope,
}: {
  card: MainProduct;
  sel: ProductSelection;
  /** 同型号已选全部配置（按型号归并时传入；单配置或独立调用可省略） */
  sels?: ProductSelection[];
  isMain: boolean;
  deletable?: boolean;
  /** 所在卡的总配置条目数（用于多药丸场景独立判断单药丸可删 vs 整型号可删） */
  cardRowCount?: number;
  readOnly?: boolean;
  /** 是否在行尾显示价格/价格区间（默认 true，由首屏「显示价格」开关控制） */
  showPrice?: boolean;
  mains?: MainProduct[];
  onChangeMains?: (next: MainProduct[]) => void;
  editingTemplateScope?: ComboScope | null;
}) {
  const { state, actions } = useFilters();
  const { romramByKey, fullTree, industryTree, industryRomramByKey } = useTreeData();
  const [configOpen, setConfigOpen] = useState(false);
  const currentMains = mains ?? state.mains;
  const applyMains = onChangeMains ?? actions.setMains;
  const selectedList = sels && sels.length > 0 ? sels : [sel];
  const primarySel = selectedList[0];
  const brand = brandOfModel(primarySel.modelId);
  const resolveNode = (target: ProductSelection) => {
    const k = selKey(target);
    const local =
      romramByKey.get(`${target.modelId}|${target.romram}`)
      ?? [...romramByKey.values()].find((r) => selKey({ modelId: r.modelId, romram: r.romram, skuIds: [] }) === k);
    const fallback = !local
      ? (industryRomramByKey.get(`${target.modelId}|${target.romram}`)
        ?? [...industryRomramByKey.values()].find((r) => selKey({ modelId: r.modelId, romram: r.romram, skuIds: [] }) === k))
      : undefined;
    return { local, fallback, node: local ?? fallback };
  };
  const { local: localNode, fallback: fallbackNode, node } = resolveNode(primarySel);
  const localModel = fullTree.flatMap((item) => item.series).flatMap((series) => series.models).find((item) => item.modelId === primarySel.modelId);
  const industryModel = industryTree.flatMap((item) => item.series).flatMap((series) => series.models).find((item) => item.modelId === primarySel.modelId);
  const model = editingTemplateScope === 'public' ? (industryModel ?? localModel) : (localModel ?? (editingTemplateScope != null ? industryModel : undefined));
  const modelCountries = industryModel?.sellingCountries ?? sellingCountryCodesOfSelection(primarySel.modelId, null, state.industry);
  const specCountries = (localNode ?? fallbackNode)?.sellingCountries ?? sellingCountryCodesOfSelection(primarySel.modelId, primarySel.romram, state.industry);
  const isModelMissingInCurrentCountry = modelCountries.length > 0 && !modelCountries.includes(state.countryCode);
  const isSpecMissingInCurrentCountry = !isModelMissingInCurrentCountry && specCountries.length > 0 && !specCountries.includes(state.countryCode);
  const isMissingInCurrentCountry = isModelMissingInCurrentCountry || isSpecMissingInCurrentCountry;
  const isMissingOnCurrentChannelOnly = !isMissingInCurrentCountry && !localNode && editingTemplateScope != null;
  const displayModelOnly = modelNameWithoutBrand(brand, modelNameOf(primarySel.modelId));
  const fullName = [
    fullModelName(brand, modelNameOf(primarySel.modelId)),
    selectedList.map((s) => configTextOf(s.romram)).filter(Boolean).join(' / '),
  ].filter(Boolean).join(' ');
  const selections = (): ProductSelection[] => [card.main, ...card.compares].filter((item): item is ProductSelection => item != null);
  /** 本行所在卡换成给定选择后的整份选品（删空最后一款产品时直接移除该空组；模板编辑态禁用本国矩阵自动改写防跨国丢品） */
  const mainsAfter = (next: ProductSelection[]): MainProduct[] =>
    next.length === 0
      ? currentMains.filter((item) => item.id !== card.id)
      : currentMains.map((item) =>
          item.id === card.id
            ? withGroupSelections(editingTemplateScope != null ? { ...item, auto: false } : item, next, state.countryCode)
            : item,
        );
  const write = (next: ProductSelection[]): void => applyMains(mainsAfter(next));
  const removeSingle = (target: ProductSelection): void => {
    const k = selKey(target);
    write(selections().filter((item) => selKey(item) !== k));
  };
  const removeWholeModel = (): void => {
    write(selections().filter((item) => item.modelId !== primarySel.modelId));
  };
  const toggleOption = (option: RomramNode): void => {
    const optKey = selKey({ modelId: option.modelId, romram: option.romram, skuIds: [] });
    const list = selections();
    const exists = list.some((item) => selKey(item) === optKey);
    if (exists) {
      if (selectedList.length <= 1) return;
      write(list.filter((item) => selKey(item) !== optKey));
      return;
    }
    const added: ProductSelection = {
      modelId: option.modelId,
      romram: option.romram,
      skuIds: defaultColorSkuIds(option),
    };
    let lastIdx = -1;
    list.forEach((item, idx) => {
      if (item.modelId === primarySel.modelId) lastIdx = idx;
    });
    const next = [...list];
    if (lastIdx >= 0) next.splice(lastIdx + 1, 0, added);
    else next.push(added);
    write(next);
  };
  const toggleSelectAll = (): void => {
    if (!model || model.romrams.length <= 1) return;
    const list = selections();
    const selKeySet = new Set(selectedList.map(selKey));
    const allChecked = model.romrams.every((opt) =>
      selKeySet.has(selKey({ modelId: opt.modelId, romram: opt.romram, skuIds: [] })),
    );
    if (allChecked) {
      // 保留首个已选配置，避免在首屏浮层打开状态下把整行删空
      const keepKey = selKey(primarySel);
      write(list.filter((item) => item.modelId !== primarySel.modelId || selKey(item) === keepKey));
      return;
    }
    const existingKeys = new Set(list.map(selKey));
    const toInsert: ProductSelection[] = model.romrams
      .filter((opt) => !existingKeys.has(selKey({ modelId: opt.modelId, romram: opt.romram, skuIds: [] })))
      .map((opt) => ({
        modelId: opt.modelId,
        romram: opt.romram,
        skuIds: defaultColorSkuIds(opt),
      }));
    if (!toInsert.length) return;
    let lastIdx = -1;
    list.forEach((item, idx) => {
      if (item.modelId === primarySel.modelId) lastIdx = idx;
    });
    const next = [...list];
    if (lastIdx >= 0) next.splice(lastIdx + 1, 0, ...toInsert);
    else next.push(...toInsert);
    write(next);
  };
  const syncReplaceSingle = (option: RomramNode): void => {
    const currentNode = model?.romrams.find((r) => selKey({ modelId: r.modelId, romram: r.romram, skuIds: [] }) === selKey(primarySel));
    const remapped = remapSelection(primarySel, currentNode, option);
    const nodesByModel = groupNodesByModel(romramByKey.values());
    const nextMains = currentMains.map((item) => {
      if (item.id !== card.id) return item;
      return syncGroupSpecs(item, primarySel, remapped, nodesByModel, state.currency, state.countryCode).card;
    });
    applyMains(nextMains);
  };

  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  void cardRowCount;
  const isMultiSelected = selectedList.length >= 2;
  const hasMultiAvailable = Boolean(model && model.romrams.length > 1);
  const totalOpts = model?.romrams.length ?? 0;
  const selectedKeySet = new Set(selectedList.map(selKey));
  const selectedCount = model
    ? model.romrams.filter((opt) => selectedKeySet.has(selKey({ modelId: opt.modelId, romram: opt.romram, skuIds: [] }))).length
    : selectedList.length;
  const canDeleteRow = !readOnly && (isMultiSelected ? true : !!deletable);
  const canDeleteSinglePill = !readOnly;
  const specLabel = configTextOf(primarySel.romram);
  const primarySpecLabel = specLabel || '标准版';
  const colorText = colorLabelOf(node, primarySel.skuIds);
  const hasEditableColorChip = !readOnly && !isMultiSelected && Boolean(colorText);

  // 价格区读数（单配置显示单价或跨国缺数徽标；多配置显示区间价）
  const priceNode: ReactNode = !showPrice ? null : isMultiSelected ? (() => {
    const prices = selectedList
      .map((s) => {
        const { local } = resolveNode(s);
        return local ? referencePriceOf(local, state.currency, s.skuIds) : null;
      })
      .filter((v): v is number => v != null);
    const minP = prices.length ? Math.min(...prices) : null;
    const maxP = prices.length ? Math.max(...prices) : null;
    const rangeLabel =
      minP == null
        ? (isModelMissingInCurrentCountry ? '本国无数据' : '暂无价格')
        : minP === maxP
          ? formatPrice(Math.round(minP), state.currency)
          : `${formatPrice(Math.round(minP), state.currency)}–${formatPrice(Math.round(maxP!), state.currency)}`;
    return (
      <span
        data-testid="product-group-price"
        className="tnum"
        title={prices.length >= 2 && minP !== maxP ? '已选多配置价格区间（悬停各配置胶囊可看单价）' : undefined}
        style={{ ...NUM, minWidth: G.priceMinW, flexShrink: 0, textAlign: 'right', fontSize: 12, lineHeight: '22px', height: 22, color: color.mute, whiteSpace: 'nowrap' }}
      >
        {rangeLabel}
      </span>
    );
  })() : (() => {
    const price = localNode ? referencePriceOf(localNode, state.currency, primarySel.skuIds) : null;
    const crossCountryInfo = isMissingInCurrentCountry
      ? formatSellingCountriesText(specCountries, state.countryCode)
      : null;
    return (
      <span
        data-testid="product-group-price"
        className="tnum"
        style={{ ...NUM, minWidth: G.priceMinW, flexShrink: 0, textAlign: 'right', fontSize: 12, lineHeight: '22px', height: 22, color: color.mute, whiteSpace: 'nowrap' }}
      >
        {isMissingInCurrentCountry ? (
          (() => {
            const badgeText = isModelMissingInCurrentCountry ? '本国无数据' : '本国无此规格';
            const wherePart = crossCountryInfo && crossCountryInfo.count > 0 ? `在 ${crossCountryInfo.summary} 有数据` : '当前国家无数据';
            const actionPart = editingTemplateScope === 'country'
              ? `存为本国模板时将${isModelMissingInCurrentCountry ? '自动剔除' : '自动适配本国在售规格'}`
              : `保存公共模板时原样保留，套用本国时自动${isModelMissingInCurrentCountry ? '跳过' : '适配本国规格'}`;
            return (
              <Tooltip title={`${wherePart} · ${actionPart}`} mouseEnterDelay={0.35} zIndex={POPOVER_Z + 10}>
                <span
                  data-testid="product-group-cross-country-tag"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    height: 20,
                    padding: '0 6px',
                    borderRadius: 4,
                    background: color.canvasSoft2,
                    color: color.mute,
                    fontSize: 11,
                    fontWeight: 500,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {badgeText}
                </span>
              </Tooltip>
            );
          })()
        ) : isMissingOnCurrentChannelOnly ? (
          <Tooltip title="本国其他渠道在售，当前所选渠道暂无报价" mouseEnterDelay={0.35} zIndex={POPOVER_Z + 10}>
            <span style={{ fontSize: 11, color: color.mute }}>其他渠道在售</span>
          </Tooltip>
        ) : price == null ? (
          '暂无价格'
        ) : (
          formatPrice(Math.round(price), state.currency)
        )}
      </span>
    );
  })();

  const clusterStyle: CSSProperties = {
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 4,
    flex: '0 1 auto',
    minWidth: 0,
  };

  const renderMultiConfigPills = (): ReactNode =>
    selectedList.map((item) => {
      const itemRes = resolveNode(item);
      const itemPrice = itemRes.local ? referencePriceOf(itemRes.local, state.currency, item.skuIds) : null;
      const itemSpecCountries = itemRes.node?.sellingCountries ?? sellingCountryCodesOfSelection(item.modelId, item.romram, state.industry);
      const itemMissing = itemSpecCountries.length > 0 && !itemSpecCountries.includes(state.countryCode);
      const itemSpecText = configTextOf(item.romram) || '标准版';
      const tipText = itemMissing
        ? (() => {
            const info = formatSellingCountriesText(itemSpecCountries, state.countryCode);
            return info.count > 0 ? `${itemSpecText} · 本国无数据（在 ${info.summary} 有数据）` : `${itemSpecText} · 本国无数据`;
          })()
        : `${itemSpecText} · ${itemPrice != null ? formatPrice(Math.round(itemPrice), state.currency) : '暂无价格'}`;
      return (
        <Tooltip key={selKey(item)} title={tipText} mouseEnterDelay={0.3} zIndex={POPOVER_Z + 10}>
          <span
            data-testid="product-group-config-pill"
            className="tnum"
            style={{
              ...UNIFIED_PILL_BASE,
              gap: 3,
              padding: canDeleteSinglePill ? '0 3px 0 7px' : '0 7px',
              background: itemMissing ? color.canvasSoft : color.canvasSoft2,
              border: `1px ${itemMissing ? 'dashed' : 'solid'} ${itemMissing ? color.hairlineStrong : color.hairline}`,
              color: itemMissing ? color.mute : color.body,
              cursor: hasMultiAvailable ? 'pointer' : 'default',
              maxWidth: '100%',
            }}
          >
            <span className="lpl-ellipsis">{itemSpecText}</span>
            {canDeleteSinglePill && (
              <button
                type="button"
                data-testid="product-group-config-pill-remove"
                aria-label={`移除配置 ${modelNameOf(item.modelId)} ${itemSpecText}`}
                onClick={(e) => {
                  e.stopPropagation();
                  removeSingle(item);
                }}
                className="lpl-pk-pill-x"
                style={{
                  width: 15,
                  height: 15,
                  border: 'none',
                  borderRadius: 4,
                  background: 'transparent',
                  color: color.mute,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  padding: 0,
                  flexShrink: 0,
                }}
              >
                <CloseOutlined aria-hidden style={{ fontSize: 9 }} />
              </button>
            )}
          </span>
        </Tooltip>
      );
    });

  // 统一配置簇：单配置 / 多配置 / 单 SKU / 只读均采用同一柔和胶囊与右对齐锚点
  const configClusterNode: ReactNode = readOnly ? (() => {
    const pills = selectedList
      .map((item) => ({ key: selKey(item), label: configTextOf(item.romram) }))
      .filter((p) => p.label);
    if (!pills.length && !colorText) return null;
    return (
      <div data-testid="product-group-config-pills" style={clusterStyle}>
        {pills.map((p) => (
          <span
            key={p.key}
            data-testid="product-group-config-pill"
            className="tnum"
            style={{ ...UNIFIED_PILL_BASE, padding: '0 7px', maxWidth: '100%' }}
          >
            <span className="lpl-ellipsis">{p.label}</span>
          </span>
        ))}
        {!isMultiSelected && colorText && (
          <span
            className="lpl-ellipsis"
            title={colorText}
            style={{
              ...UNIFIED_PILL_BASE,
              padding: '0 7px',
              color: color.mute,
              fontWeight: 400,
              maxWidth: 140,
            }}
          >
            {colorText}
          </span>
        )}
      </div>
    );
  })() : hasMultiAvailable && model ? (
    <ConfigPopover
      sels={selectedList}
      model={model}
      currency={state.currency}
      open={configOpen}
      onOpenChange={setConfigOpen}
      onToggleOption={toggleOption}
      onToggleSelectAll={toggleSelectAll}
      onSyncReplace={syncReplaceSingle}
    >
      <div
        data-testid="product-group-config-pills"
        onClick={stop}
        onKeyDown={stop}
        style={clusterStyle}
      >
        {!isMultiSelected ? (
          <Tooltip
            title={`共 ${totalOpts} 个配置，点击可多选添加或调整`}
            mouseEnterDelay={0.45}
            zIndex={POPOVER_Z + 10}
            open={configOpen ? false : undefined}
          >
            <button
              type="button"
              aria-label={`更换配置：${modelNameOf(primarySel.modelId)} 当前 ${primarySpecLabel}`}
              aria-haspopup="listbox"
              aria-expanded={configOpen}
              data-testid="group-config-trigger"
              className="tnum lpl-pk-spec-chip"
              style={{
                ...UNIFIED_PILL_BASE,
                padding: '0 7px',
                maxWidth: 184,
                cursor: 'pointer',
              }}
            >
              <span className="lpl-ellipsis">{primarySpecLabel}</span>
            </button>
          </Tooltip>
        ) : (
          renderMultiConfigPills()
        )}
        <button
          type="button"
          title="增减配置"
          aria-label={`选择或增减配置：${modelNameOf(primarySel.modelId)}（已选 ${selectedCount}/${totalOpts}）`}
          aria-haspopup="listbox"
          aria-expanded={configOpen}
          data-testid="group-config-add-pill"
          className="lpl-pk-spec-add-pill"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 22,
            height: 22,
            padding: 0,
            borderRadius: radius.control,
            border: `1px solid ${configOpen ? selectAccent : selectAccentFaint}`,
            background: configOpen ? selectSoft : selectSoftFaint,
            color: selectSoftInk,
            font: 'inherit',
            cursor: 'pointer',
            flexShrink: 0,
            boxSizing: 'border-box',
          }}
        >
          <PlusOutlined aria-hidden style={{ fontSize: 10 }} />
        </button>
      </div>
    </ConfigPopover>
  ) : isMultiSelected ? (
    <div data-testid="product-group-config-pills" onClick={stop} onKeyDown={stop} style={clusterStyle}>
      {renderMultiConfigPills()}
    </div>
  ) : specLabel ? (
    <div data-testid="product-group-config-pills" onClick={stop} onKeyDown={stop} style={clusterStyle}>
      <span
        data-testid="product-group-config-pill"
        className="tnum"
        style={{ ...UNIFIED_PILL_BASE, padding: '0 7px', maxWidth: 184 }}
      >
        <span className="lpl-ellipsis">{specLabel}</span>
      </span>
    </div>
  ) : null;

  return (
    <div
      data-testid="product-group-row"
      data-main={isMain ? 'true' : undefined}
      data-multi-config={isMultiSelected ? 'true' : undefined}
      data-readonly={readOnly ? 'true' : undefined}
      className="lpl-product-row"
      style={{
        position: 'relative',
        display: 'flex',
        alignItems: 'flex-start',
        columnGap: 8,
        minWidth: 0,
        ...ROW_BOX,
        padding: '5.5px 11px',
        background: color.canvas,
        cursor: 'default',
      }}
    >
      <span
        className={canDeleteRow ? 'lpl-row-lead has-delete' : 'lpl-row-lead'}
        style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: LEAD_W, height: 22, flexShrink: 0 }}
      >
        <span className="lpl-dot" style={{ display: 'inline-flex', transition: 'opacity 120ms ease' }}><BrandDot brand={brand} /></span>
        {canDeleteRow && (
          <button
            type="button"
            className="lpl-row-delete lpl-hit"
            aria-label={isMultiSelected ? `移除整款型号 ${fullModelName(brand, modelNameOf(primarySel.modelId))}` : `移除产品 ${fullName}`}
            title={isMultiSelected ? `移除 ${fullModelName(brand, modelNameOf(primarySel.modelId))} 全部 ${selectedList.length} 个配置` : `移除 ${fullName}`}
            onClick={(event) => {
              event.stopPropagation();
              if (isMultiSelected) removeWholeModel();
              else removeSingle(primarySel);
            }}
            style={{ position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%, -50%)', width: 18, height: 18, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 'none', borderRadius: 999, background: 'transparent', color: color.mute, cursor: 'pointer', padding: 0 }}
          >
            <CloseOutlined style={{ fontSize: 10 }} />
          </button>
        )}
      </span>
      <span
        data-testid="product-group-name"
        title={readOnly ? `${fullName} · 仅预览，请在「产品组」编辑` : fullName}
        style={{ display: 'inline-flex', alignItems: 'center', flex: '1 1 auto', gap: 5, minWidth: 110, height: 22, textAlign: 'left', whiteSpace: 'nowrap' }}
      >
        <span style={{ flexShrink: 0, fontSize: 12, fontWeight: 400, color: color.mute }}>{brandLabelOf(brand)}</span>
        <span className="lpl-ellipsis" style={{ minWidth: 0, fontSize: 12.5, fontWeight: 500, color: color.ink }}>{displayModelOnly}</span>
      </span>
      {configClusterNode}
      {hasEditableColorChip && (
        <span onClick={stop} onKeyDown={stop} style={{ display: 'inline-flex', alignItems: 'center', height: 22, flexShrink: 0 }}>
          <ColorChip
            node={node}
            skuIds={primarySel.skuIds}
            tone="soft"
            currency={state.currency}
            onToggle={(skuId, next) => {
              const skuIds = next ? [...new Set([...primarySel.skuIds, skuId])] : primarySel.skuIds.filter((id) => id !== skuId);
              if (skuIds.length) {
                const k = selKey(primarySel);
                write(selections().map((item) => (selKey(item) === k ? { ...primarySel, skuIds } : item)));
              }
            }}
            onReset={() => { if (node) { const k = selKey(primarySel); write(selections().map((item) => (selKey(item) === k ? { ...primarySel, skuIds: defaultColorSkuIds(node) } : item))); } }}
          />
        </span>
      )}
      {priceNode}
    </div>
  );
}

/** 组名（优先用户自定义名，否则按组内产品自动派生） */
export function cardTitle(card: MainProduct): string {
  return groupDisplayName(card);
}

export interface CardRow { sel: ProductSelection; card: MainProduct; isMain: boolean }
export interface ListCard { key: string; /** 卡左上角的标（产品组 = 序号 1 / 2 / 3；品牌 = 品牌名；合并 = 合并展示） */ title: string; /** 无障碍名（产品组 = 主品名） */ ariaLabel: string; /** 卡的形态：产品组卡（可编辑）/ 品牌卡（只读）/ 合并卡（只读） */ kind: 'compare' | 'brand' | 'merge'; card: MainProduct | null; brand?: string; rows: CardRow[] }

/** 列表卡片（纯函数）：产品组 = 每组一张可编辑卡；品牌 = 按分列图同一依据重排（只读预览）；
 *  合并 = 全部在册产品合并去重单卡（只读预览） */
export function listCardsOf(
  mains: readonly MainProduct[],
  basis: DisplayBasis,
  ctx: { industry: Industry; countryCode: string; brandOrder: readonly string[] },
): ListCard[] {
  if (basis === 'compare') {
    // Eason 2026-12-02：卡左上角不写产品名（和标题行重复），改成序号 1 / 2 / 3
    return mains.map((card, index) => ({
      key: card.id,
      title: String(index + 1),
      ariaLabel: cardTitle(card),
      kind: 'compare',
      card,
      rows: [card.main ? { sel: card.main, card, isMain: true } : null, ...card.compares.map((sel) => ({ sel, card, isMain: false }))]
        .filter((r): r is CardRow => r != null),
    }));
  }
  if (basis === 'merge') {
    if (!mains.length) return [];
    const seen = new Set<string>();
    const rows: CardRow[] = [];
    for (const c of mains) {
      if (!c.main) continue;
      const k = selKey(c.main);
      if (seen.has(k)) continue;
      seen.add(k);
      rows.push({ sel: c.main, card: c, isMain: true });
    }
    for (const c of mains) {
      for (const sel of c.compares) {
        const k = selKey(sel);
        if (seen.has(k)) continue;
        seen.add(k);
        rows.push({ sel, card: c, isMain: false });
      }
    }
    return [{ key: 'merge|all', title: '合并展示', ariaLabel: '合并展示', kind: 'merge', card: null, rows }];
  }
  const ownerOf = (sel: ProductSelection): CardRow => {
    const k = selKey(sel);
    const own = mains.find((m) => m.main && selKey(m.main) === k);
    if (own && own.main) return { sel: own.main, card: own, isMain: true };
    const holder = mains.find((m) => m.compares.some((c) => selKey(c) === k)) ?? mains[0];
    const match = holder?.compares.find((c) => selKey(c) === k) ?? sel;
    return { sel: match, card: holder, isMain: false };
  };
  return columnsOf(mains, ctx).map((g) => ({
    key: g.key,
    title: g.label,
    ariaLabel: g.label,
    kind: 'brand',
    card: null,
    brand: g.brand,
    rows: g.sels.map(ownerOf),
  }));
}

/** 卡片单位（产品组 = 组，品牌 = 品牌，合并 = 合并） */
export const cardUnitOf = (basis: DisplayBasis): string => (basis === 'brand' ? '品牌' : basis === 'merge' ? '合并' : '组');

/** 「添加产品组」按钮（浅蓝实线框占满左侧，保持黑底「应用」为唯一主按钮） */
const ADD_MAIN: CSSProperties = {
  flex: '1 1 0',
  minWidth: 0,
  height: 30,
  padding: '0 14px',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 5,
  border: '1px solid #c7d9f8',
  borderRadius: 7,
  background: '#f5f9ff',
  color: selectSoftInk,
  font: 'inherit',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};
/** 底栏右侧「应用」主按钮：墨色高对比提交，与工作区「应用产品组」同款层级 */
const APPLY_MAIN: CSSProperties = {
  height: 30,
  minWidth: 68,
  padding: '0 16px',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  border: `1px solid ${color.ink}`,
  borderRadius: 7,
  background: color.ink,
  color: color.onPrimary,
  font: 'inherit',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  flexShrink: 0,
};

export interface SplitBannerState {
  totalGroups: number;
  benchGroups: number;
  ungroupedItems: number;
  /** 点击「重新合并」后写回的合并态产品组列表（组内闭环，不占底栏空间） */
  mergedMains: MainProduct[];
  /** 本次拆出的各卡片 ID（用于在列表内原地包框并贴顶挂「重新合并」条） */
  splitCardIds: string[];
  afterSig: string;
}

export function mainsListSig(mains: readonly MainProduct[]): string {
  return mainsUndoListSig(mains);
}

export interface TemplateEditBarProps {
  targetId: string;
  name: string;
  scope: ComboScope;
  countryCount: number;
  publicCount: number;
  countryName: string;
  industryLabel: string;
  error: string | null;
  canSave: boolean;
  /** 切到「本国」保存时将自动剔除的本国无数据产品数 */
  pruneCountryMissingCount?: number;
  /** 切到「本国」保存时将保留的本国可用产品数 */
  retainedCountryCount?: number;
}

export default function GroupCardList({
  renderHeader,
  cards,
  basis,
  mains,
  onChangeMains,
  onApply,
  hasPendingChanges,
  showPrice,
  onShowPriceChange,
  scrollToEndKey,
  onOpenGroup,
  onCreateGroup,
  onReorderGroup,
  onSaveTemplate,
  onSaveAllTemplate,
  onSwitchToGroup,
  externalSplitBanner,
  onDismissExternalSplitBanner,
  editingTemplate,
  onEditTemplate,
  onDeletedTemplate,
  onChangeEditTemplateName,
  onChangeEditTemplateScope,
  onConfirmEditTemplate,
  onSaveAndApplyEditTemplate,
  onCancelEditTemplate,
  disableSplit,
}: {
  renderHeader?: (actions: ReactNode) => ReactNode;
  /** listCardsOf 产出（全部卡片，已按当前显示依据排好；全量渲染，列表上下滚动） */
  cards: ListCard[];
  basis: DisplayBasis;
  /** 列表态暂存的产品组（未传时回退全局 state.mains，兼容独立测试调用） */
  mains?: MainProduct[];
  onChangeMains?: (next: MainProduct[]) => void;
  /** 点击底栏「应用」提交全部暂存编辑并收起面板 */
  onApply?: () => void;
  hasPendingChanges?: boolean;
  /** 首屏列表是否显示价格（受控时由 ProductPickerModal 保持会话态，默认 true） */
  showPrice?: boolean;
  onShowPriceChange?: (next: boolean) => void;
  /** 变化即把列表滚到底（新建产品组后让加在末尾的新组入眼；0 = 不滚） */
  scrollToEndKey?: number;
  /** 点组卡或产品行 → 默认按档位进入编辑态 */
  onOpenGroup: (cardId: string, mode: 'tier' | 'product') => void;
  /** 添加产品组（单轨统一入口；批量分拆收口至工作区与卡片底缘「按对标拆组」） */
  onCreateGroup: () => void;
  /** 调整产品组顺序（上移 / 下移 / 拖拽排序） */
  onReorderGroup?: (fromIdx: number, toIdx: number) => void;
  onSaveTemplate: (card: MainProduct) => void;
  /** 模板栏「存为模板」按钮：默认勾选当前全部分组存为大模板 */
  onSaveAllTemplate?: () => void;
  /** 品牌 / 合并只读视图下点击「去产品组编辑」切回产品组模式 */
  onSwitchToGroup?: () => void;
  /** 来自工作区「按我司对标拆为 K 组」回写列表后的撤回条状态（与列表拆组共用底栏中间槽） */
  externalSplitBanner?: SplitBannerState | null;
  onDismissExternalSplitBanner?: () => void;
  /** M2 原地编辑模板条 */
  editingTemplate?: TemplateEditBarProps | null;
  onEditTemplate?: (combo: StoredCombo) => void;
  onDeletedTemplate?: (combo: StoredCombo) => void;
  onChangeEditTemplateName?: (name: string) => void;
  onChangeEditTemplateScope?: (scope: ComboScope) => void;
  onConfirmEditTemplate?: () => void;
  onSaveAndApplyEditTemplate?: () => void;
  onCancelEditTemplate?: () => void;
  /** 访客普通版：隐藏「按对标拆组」与「重新合并」拆组闭环条 */
  disableSplit?: boolean;
}) {
  const { state, actions } = useFilters();
  const isNormalGuest = useIsNormalGuest();
  const splitDisabled = Boolean(disableSplit) || isNormalGuest;
  const slotUi = useOptionalSlotUi();
  const currentMains = mains ?? state.mains;
  const rawApplyMains = onChangeMains ?? actions.setMains;
  const readOnly = basis !== 'compare';
  const listRef = useRef<HTMLDivElement | null>(null);
  const splitClusterRef = useRef<HTMLDivElement | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const splitMuted = usePickerTipMuted('split');
  const [splitConfirmId, setSplitConfirmId] = useState<string | null>(null);
  const [splitBanner, setSplitBanner] = useState<SplitBannerState | null>(null);
  const [templatesOpen, setTemplatesOpen] = useState(Boolean(editingTemplate));
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [internalShowPrice, setInternalShowPrice] = useState(true);
  const effectiveShowPrice = showPrice ?? internalShowPrice;
  const handleShowPriceChange = (next: boolean): void => {
    if (onShowPriceChange) onShowPriceChange(next);
    else setInternalShowPrice(next);
  };
  const [dragFromIdx, setDragFromIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);
  useTopEscClose(splitConfirmId != null, () => setSplitConfirmId(null));
  useTopEscClose(clearConfirmOpen, () => setClearConfirmOpen(false));
  const applyMains = (next: MainProduct[], keepSplitAfterSig?: string): void => {
    const nextSig = mainsListSig(next);
    if (!editingTemplate && slotUi?.autoSplitUndo && nextSig !== (keepSplitAfterSig ?? '')) {
      slotUi.setAutoSplitUndo(null);
    }
    if (splitBanner && nextSig !== (keepSplitAfterSig ?? '')) {
      setSplitBanner(null);
    }
    rawApplyMains(next);
  };
  const currentMainsSig = mainsListSig(currentMains);
  const persistedSplitBanner: SplitBannerState | null =
    !editingTemplate &&
    slotUi?.autoSplitUndo &&
    slotUi.autoSplitUndo.countryCode === state.countryCode &&
    slotUi.autoSplitUndo.industry === state.industry
      ? slotUi.autoSplitUndo
      : null;
  const candidateSplitBanner = splitDisabled ? null : (splitBanner ?? externalSplitBanner ?? persistedSplitBanner ?? null);
  const activeSplitBanner = candidateSplitBanner && candidateSplitBanner.afterSig === currentMainsSig ? candidateSplitBanner : null;
  useLayoutEffect(() => {
    if (!scrollToEndKey) return;
    const el = listRef.current;
    if (!el) return;
    if (splitClusterRef.current) {
      el.scrollTop = Math.max(0, splitClusterRef.current.offsetTop - 4);
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, [scrollToEndKey]);
  const deleteGroup = (card: MainProduct): void => {
    const next = currentMains.filter((c) => c.id !== card.id);
    applyMains(next);
  };
  const reorderGroup = (fromIdx: number, toIdx: number): void => {
    if (
      fromIdx === toIdx
      || fromIdx < 0
      || toIdx < 0
      || fromIdx >= currentMains.length
      || toIdx >= currentMains.length
    ) {
      return;
    }
    setSplitBanner(null);
    onDismissExternalSplitBanner?.();
    if (!editingTemplate) slotUi?.setAutoSplitUndo?.(null);
    if (onReorderGroup) {
      onReorderGroup(fromIdx, toIdx);
      return;
    }
    const next = [...currentMains];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    applyMains(next);
  };
  const startRename = (card: MainProduct): void => {
    setEditingId(card.id);
    setEditingText(card.label?.trim() || groupDisplayName(card));
  };
  const commitRename = (card: MainProduct, raw: string): void => {
    setEditingId(null);
    const trimmed = raw.trim();
    const prevLabel = card.label?.trim() ?? '';
    const autoName = groupDisplayName({ ...card, label: undefined });
    const nextLabel = !trimmed || trimmed === autoName ? undefined : trimmed;
    if ((nextLabel ?? '') === prevLabel) return;
    const next = currentMains.map((c) => {
      if (c.id !== card.id) return c;
      if (nextLabel) return { ...c, label: nextLabel };
      const { label: _removed, ...rest } = c;
      void _removed;
      return rest;
    });
    applyMains(next);
  };
  const splitGroup = (card: MainProduct, groups: MainProduct[]): void => {
    const idx = currentMains.findIndex((c) => c.id === card.id);
    if (idx < 0) return;
    const prevSnapshot = currentMains;
    const rawNext = [...currentMains.slice(0, idx), ...groups, ...currentMains.slice(idx + 1)];
    // 编辑模板期间保持跨国选品无损，不按当前国家裁剪剔除他国机型
    const next = editingTemplate != null
      ? rawNext
      : (remapMainsForScope(rawNext, state.countryCode, state.industry, state.platform) ?? rawNext);
    const groupIdSet = new Set(groups.map((g) => g.id));
    const surviving = next.filter((c) => groupIdSet.has(c.id));
    const afterSig = mainsListSig(next);
    const ungroupedCard = surviving.find((g) => g.label === '未分组');
    const ungroupedItems = ungroupedCard ? (ungroupedCard.main ? 1 : 0) + ungroupedCard.compares.length : 0;
    const benchGroups = ungroupedCard ? surviving.length - 1 : surviving.length;
    const bannerPayload: SplitBannerState = {
      totalGroups: surviving.length,
      benchGroups,
      ungroupedItems,
      mergedMains: prevSnapshot,
      splitCardIds: surviving.map((g) => g.id),
      afterSig,
    };
    setSplitConfirmId(null);
    onDismissExternalSplitBanner?.();
    if (!editingTemplate && slotUi?.setAutoSplitUndo) {
      setSplitBanner(null);
      slotUi.setAutoSplitUndo({
        ...bannerPayload,
        countryCode: state.countryCode,
        industry: state.industry,
        pendingLiveSig: mainsListSig(state.mains),
      });
    } else {
      setSplitBanner(bannerPayload);
    }
    applyMains(next, afterSig);
  };
  const mergeSplitGroup = (): void => {
    if (!activeSplitBanner) return;
    const merged = activeSplitBanner.mergedMains;
    setSplitBanner(null);
    onDismissExternalSplitBanner?.();
    if (!editingTemplate) slotUi?.setAutoSplitUndo?.(null);
    applyMains(merged);
  };
  const dismissSplitBanner = (): void => {
    setSplitBanner(null);
    onDismissExternalSplitBanner?.();
    if (!editingTemplate) slotUi?.setAutoSplitUndo?.(null);
  };
  const clearAllGroups = (): void => {
    if (currentMains.length === 0) return;
    setSplitBanner(null);
    onDismissExternalSplitBanner?.();
    if (!editingTemplate) slotUi?.setAutoSplitUndo?.(null);
    applyMains([]);
  };
  const switchToGroupBtn = onSwitchToGroup && (
    <button
      type="button"
      data-testid="picker-switch-to-group-edit"
      onClick={onSwitchToGroup}
      className="lpl-pk-ghost lpl-pk-add"
      style={{
        height: 26,
        padding: '0 10px',
        borderRadius: radius.control,
        border: `1px solid ${EDITABLE_BORDER}`,
        background: selectSoft,
        color: selectSoftInk,
        font: 'inherit',
        fontSize: 12,
        fontWeight: 600,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
        flexShrink: 0,
      }}
    >
      去产品组编辑
    </button>
  );

  const renderCard = (item: ListCard, cardIndex: number, singleCardScroll = false) => {
    const card = item.card;
    const splitGroups = !splitDisabled && item.kind === 'compare' && card && !readOnly
      ? splitCardByBenchmark(card, state.countryCode, state.platform, {
          crossCountryFallback: editingTemplate != null,
        })
      : null;
    const ownCount = splitGroups ? new Set(item.rows.filter((r) => isHuaweiModel(r.sel.modelId)).map((r) => r.sel.modelId)).size : 0;
    // 方案 1B：同卡内按型号归并（单配置保持 33px 单行，同型号 ≥2 配置合为单块多药丸）
    const groupedByModel: { key: string; owner: MainProduct; isMain: boolean; sels: ProductSelection[] }[] = [];
    const modelBucket = new Map<string, number>();
    for (const row of item.rows) {
      const bucketKey = `${row.card.id}|${row.sel.modelId}`;
      const hit = modelBucket.get(bucketKey);
      if (hit != null) {
        groupedByModel[hit].sels.push(row.sel);
        if (row.isMain) groupedByModel[hit].isMain = true;
      } else {
        modelBucket.set(bucketKey, groupedByModel.length);
        groupedByModel.push({ key: bucketKey, owner: row.card, isMain: row.isMain, sels: [row.sel] });
      }
    }
    const rowsContent = (
      <>
        {item.rows.length === 0 && card && (
          <div style={{ ...ROW_BOX, display: 'flex', alignItems: 'center', padding: '0 11px', fontSize: 12, color: color.mute }}>
            <span style={{ width: LEAD_W, flexShrink: 0 }} />
            <span style={{ flex: 1 }}>未选主品</span>
          </div>
        )}
        {groupedByModel.map((entry) => (
          <GroupRow
            key={entry.key}
            card={entry.owner}
            sel={entry.sels[0]}
            sels={entry.sels}
            isMain={entry.isMain}
            readOnly={readOnly}
            showPrice={effectiveShowPrice}
            cardRowCount={item.rows.length}
            deletable={!readOnly}
            mains={currentMains}
            onChangeMains={(next) => applyMains(next)}
            editingTemplateScope={editingTemplate?.scope ?? null}
          />
        ))}
      </>
    );
    const canReorder = !readOnly && item.kind === 'compare' && cards.length > 1 && editingId !== card?.id;
    const isDropTarget = canReorder && dragFromIdx != null && dragOverIdx === cardIndex && dragFromIdx !== cardIndex;
    return (
      <section
        key={item.key}
        data-testid="group-card"
        data-basis={item.kind}
        aria-label={item.ariaLabel}
        className="lpl-pk-group-card"
        onDragOver={
          canReorder
            ? (e) => {
                if (dragFromIdx == null) return;
                e.preventDefault();
                if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
                if (dragOverIdx !== cardIndex) setDragOverIdx(cardIndex);
              }
            : undefined
        }
        onDragLeave={
          canReorder
            ? () => {
                if (dragOverIdx === cardIndex) setDragOverIdx(null);
              }
            : undefined
        }
        onDrop={
          canReorder
            ? (e) => {
                e.preventDefault();
                const raw = e.dataTransfer?.getData('text/plain');
                const from = dragFromIdx ?? (raw ? Number(raw) : -1);
                setDragFromIdx(null);
                setDragOverIdx(null);
                if (Number.isInteger(from) && from >= 0 && from !== cardIndex) {
                  reorderGroup(from, cardIndex);
                }
              }
            : undefined
        }
        style={{
          flexShrink: 0,
          position: 'relative',
          boxSizing: 'border-box',
          borderRadius: 10,
          border: `1px solid ${isDropTarget ? selectAccent : color.hairline}`,
          background: color.canvas,
          padding: 0,
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          gap: 0,
          ...(singleCardScroll ? { maxHeight: 'min(440px, calc(100vh - 332px))' } : {}),
        }}
      >
        {item.kind === 'compare' ? (
          card && (() => {
            const isEditing = editingId === card.id;
            const displayName = groupDisplayName(card);
            return (
              <div
                data-testid="group-header-bar"
                draggable={canReorder}
                onDragStart={
                  canReorder
                    ? (e) => {
                        setDragFromIdx(cardIndex);
                        e.dataTransfer?.setData('text/plain', String(cardIndex));
                        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
                      }
                    : undefined
                }
                onDragEnd={
                  canReorder
                    ? () => {
                        setDragFromIdx(null);
                        setDragOverIdx(null);
                      }
                    : undefined
                }
                onClick={(e) => e.stopPropagation()}
                style={{
                  flexShrink: 0,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 7,
                  minHeight: 36,
                  padding: '6px 10px 6px 11px',
                  background: color.canvasSoft,
                  borderBottom: '1px solid #f0f0f2',
                  boxSizing: 'border-box',
                  minWidth: 0,
                }}
              >
                <span
                  data-testid="group-index-badge"
                  className="tnum"
                  aria-label={`第 ${cardIndex + 1} 组`}
                  style={{
                    ...NUM,
                    width: 18,
                    height: 18,
                    borderRadius: 5,
                    border: 'none',
                    background: '#ededef',
                    color: '#52525b',
                    fontSize: 11,
                    fontWeight: 600,
                    lineHeight: '18px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    boxSizing: 'border-box',
                  }}
                >
                  {cardIndex + 1}
                </span>
                {isEditing ? (
                  <input
                    type="text"
                    data-testid="group-rename-input"
                    {...{ [ESC_SELF_ATTR]: '1' }}
                    aria-label="编辑产品组名称"
                    value={editingText}
                    maxLength={32}
                    autoFocus
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => setEditingText(e.target.value)}
                    onBlur={() => commitRename(card, editingText)}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      e.nativeEvent.stopPropagation();
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitRename(card, editingText);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        setEditingId(null);
                      }
                    }}
                    style={{
                      flex: '1 1 80px',
                      minWidth: 64,
                      maxWidth: 220,
                      height: 22,
                      padding: '0 6px',
                      borderRadius: radius.control,
                      border: `1px solid ${selectAccent}`,
                      background: color.canvas,
                      color: color.ink,
                      font: 'inherit',
                      fontSize: 12,
                      fontWeight: 600,
                      outline: 'none',
                    }}
                  />
                ) : (
                  <Tooltip title="点击修改产品组名称（同步为下方图表分组标题）" zIndex={1650} mouseEnterDelay={0.45}>
                    <button
                      type="button"
                      data-testid="group-name"
                      aria-label={`产品组名称：${displayName}，点击修改`}
                      onClick={(e) => {
                        e.stopPropagation();
                        startRename(card);
                      }}
                      className="lpl-pk-group-name"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        height: 22,
                        padding: '0 4px',
                        border: 'none',
                        borderRadius: 4,
                        background: 'transparent',
                        color: color.ink,
                        font: 'inherit',
                        fontSize: 12.5,
                        fontWeight: 600,
                        cursor: 'pointer',
                        minWidth: 0,
                        maxWidth: '100%',
                      }}
                    >
                      <span className="lpl-ellipsis">{displayName}</span>
                      <EditOutlined aria-hidden className="lpl-pk-name-pen" style={{ fontSize: 10, color: color.mute, flexShrink: 0 }} />
                    </button>
                  </Tooltip>
                )}
                <span style={{ flex: '1 1 8px' }} />
                {splitGroups && (() => {
                  const splitBtn = (
                    <button
                      type="button"
                      data-testid="group-split-benchmark"
                      className="lpl-pk-split-btn"
                      aria-label={`按对标拆分为 ${splitGroups.length} 个产品组`}
                      title={
                        ownCount >= 2
                          ? `含 ${ownCount} 款我司产品 · 可按官方对标拆为 ${splitGroups.length} 组`
                          : `含非对标竞品 · 可按官方对标拆为 ${splitGroups.length} 组`
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        splitGroup(card, splitGroups);
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        height: 24,
                        padding: '0 8px',
                        borderRadius: 6,
                        border: '1px solid #e4e4e7',
                        background: color.canvas,
                        color: color.body,
                        font: 'inherit',
                        fontSize: 11.5,
                        fontWeight: 500,
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}
                    >
                      <PartitionOutlined aria-hidden style={{ fontSize: 11 }} />
                      <span>按对标拆组</span>
                    </button>
                  );
                  if (splitMuted) return splitBtn;
                  return (
                    <Popover
                      trigger="hover"
                      mouseEnterDelay={0.18}
                      mouseLeaveDelay={0.12}
                      placement="bottomRight"
                      zIndex={POPOVER_Z + 10}
                      open={splitConfirmId === card.id}
                      onOpenChange={(nextOpen) => setSplitConfirmId(nextOpen ? card.id : null)}
                      getPopupContainer={(node) => node.closest('[data-lpl-picker-panel]') ?? document.body}
                      styles={{ body: { padding: '10px 12px', width: 380, maxWidth: 'calc(100vw - 80px)' } }}
                      content={(
                        <div
                          data-testid="group-split-confirm-popover"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <SplitPreviewBody
                            groups={splitGroups}
                            closeTestId="group-split-close"
                            muteTestId="group-split-mute"
                            onDismiss={() => setSplitConfirmId(null)}
                            onMuteSession={() => {
                              mutePickerTip('split');
                              setSplitConfirmId(null);
                            }}
                          />
                        </div>
                      )}
                    >
                      {splitBtn}
                    </Popover>
                  );
                })()}
                <div
                  data-testid="group-strip"
                  role="group"
                  aria-label="产品组操作"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}
                >
                  <Tooltip title="进入选品界面增删或调整本组产品" zIndex={1650} mouseEnterDelay={0.4}>
                    <button
                      type="button"
                      aria-label={`编辑产品组 ${displayName}`}
                      data-testid="group-edit"
                      className="lpl-pk-edit"
                      onClick={(e) => { e.stopPropagation(); onOpenGroup(card.id, 'product'); }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 4,
                        height: 24,
                        padding: '0 9px',
                        borderRadius: 6,
                        border: '1px solid rgba(0, 112, 243, 0.28)',
                        background: selectSoft,
                        color: selectSoftInk,
                        font: 'inherit',
                        fontSize: 11.5,
                        fontWeight: 600,
                        lineHeight: '14px',
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}
                    >
                      <EditOutlined aria-hidden style={{ fontSize: 11 }} />
                      <span>编辑产品</span>
                    </button>
                  </Tooltip>
                  <Tooltip title="仅此组存为模板" zIndex={1650}>
                    <button type="button" aria-label="存为模板" data-testid="group-save-template" className="lpl-pk-ghost" onClick={(e) => { e.stopPropagation(); onSaveTemplate(card); }} style={TAB_BTN}>
                      <SaveOutlined aria-hidden style={{ fontSize: 12 }} />
                    </button>
                  </Tooltip>
                  <Tooltip title="删除产品组" zIndex={1650}>
                    <button
                      type="button"
                      aria-label={`删除产品组 ${displayName}`}
                      data-testid="group-delete"
                      className="lpl-pk-ghost lpl-pk-del"
                      onClick={(e) => { e.stopPropagation(); deleteGroup(card); }}
                      style={TAB_BTN}
                    >
                      <CloseOutlined aria-hidden style={{ fontSize: 11 }} />
                    </button>
                  </Tooltip>
                </div>
              </div>
            );
          })()
        ) : (
          // 品牌 / 合并只读卡：统一完整圆角矩形顶栏
          <div data-testid="group-strip" style={{ minHeight: 34, display: 'flex', alignItems: 'center', gap: 7, padding: '7px 10px 7px 11px', background: color.canvasSoft, borderBottom: '1px solid #f0f0f2' }}>
            <span data-testid="group-title" className="lpl-ellipsis" style={{ flex: 1, minWidth: 0, display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 600, color: color.ink }}>
              {item.brand && <BrandDot brand={item.brand} />}
              <span className="lpl-ellipsis">{item.title}</span>
            </span>
            <span className="tnum" style={{ ...NUM, fontSize: 11, color: color.mute, flexShrink: 0 }}>{item.rows.length} 款</span>
          </div>
        )}
        {singleCardScroll ? (
          <div className="lpl-vbar-row" style={{ flex: '1 1 auto', minHeight: 0 }}>
            <div
              ref={listRef}
              className="lpl-tier-scroll lpl-picker-list lpl-group-rows"
              data-testid={basis === 'compare' ? undefined : 'grouped-card-list'}
              style={{ flex: '1 1 auto', minWidth: 0, minHeight: 0, overflowY: 'auto', padding: '2px 0' }}
            >
              {rowsContent}
            </div>
            <PickerListScrollBar listRef={listRef} />
          </div>
        ) : (
          <div
            className="lpl-group-rows"
            style={{
              padding: '2px 0',
              ...(item.rows.length > 10 ? { maxHeight: 280, overflowY: 'auto' } : {}),
            }}
          >
            {rowsContent}
          </div>
        )}
      </section>
    );
  };

  const renderSplitMergeBar = (banner: SplitBannerState) => {
    const splitDetail = banner.ungroupedItems > 0
      ? `已按官方对标拆为 ${banner.totalGroups} 组（${banner.benchGroups} 个对标组 + 未分组 ${banner.ungroupedItems} 款）`
      : `已按官方对标拆为 ${banner.totalGroups} 组`;
    return (
      <div
        data-testid="group-split-merge-bar"
        role="status"
        title={splitDetail}
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 4,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          height: 28,
          padding: '0 4px 0 8px',
          borderRadius: G.rowRadius + 2,
          border: `1px solid ${selectAccent}`,
          background: selectSoft,
          color: selectSoftInk,
          fontSize: 12,
          boxSizing: 'border-box',
        }}
      >
        <PartitionOutlined aria-hidden style={{ fontSize: 11, flexShrink: 0 }} />
        <span className="lpl-ellipsis" style={{ flex: '1 1 0', minWidth: 0, fontWeight: 500 }}>
          已按官方对标拆为 <strong className="tnum" style={NUM}>{banner.totalGroups}</strong> 组
        </span>
        <button
          type="button"
          data-testid="group-split-merge-btn"
          onClick={mergeSplitGroup}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            height: 22,
            padding: '0 8px',
            borderRadius: radius.control,
            border: `1px solid ${selectAccent}`,
            background: color.canvas,
            color: selectSoftInk,
            font: 'inherit',
            fontSize: 11,
            fontWeight: 600,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
            flexShrink: 0,
          }}
        >
          <MergeOutlined aria-hidden style={{ fontSize: 11 }} />
          <span>重新合并</span>
        </button>
        <button
          type="button"
          aria-label="关闭合并提示"
          onClick={dismissSplitBanner}
          className="lpl-pk-ghost"
          style={{
            width: 20,
            height: 20,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            border: 'none',
            borderRadius: radius.control,
            background: 'transparent',
            color: selectSoftInk,
            cursor: 'pointer',
            padding: 0,
            flexShrink: 0,
          }}
        >
          <CloseOutlined aria-hidden style={{ fontSize: 10 }} />
        </button>
      </div>
    );
  };

  // 定位拆组后的连续组片，直接在列表内原地框选并在组顶挂「重新合并」闭环条（完全不占底部空间）
  const splitSlice = (() => {
    if (!activeSplitBanner || readOnly) return null;
    const idSet = new Set(activeSplitBanner.splitCardIds);
    const first = cards.findIndex((c) => c.card != null && idSet.has(c.card.id));
    if (first < 0) return { first: -1, last: -1 };
    let last = first;
    while (last + 1 < cards.length && cards[last + 1].card != null && idSet.has(cards[last + 1].card!.id)) {
      last += 1;
    }
    return { first, last };
  })();

  const totalProductCount = currentMains.reduce(
    (sum, c) => sum + (c.main ? 1 : 0) + c.compares.length,
    0,
  );
  const totalModelCount = currentMains.reduce((sum, c) => {
    const ids = new Set<string>();
    if (c.main) ids.add(c.main.modelId);
    for (const s of c.compares) ids.add(s.modelId);
    return sum + ids.size;
  }, 0);
  const extraConfigCount = Math.max(0, totalProductCount - totalModelCount);
  const hasMultiConfigInList = extraConfigCount > 0;
  // 非受控独立渲染兜底：同一型号加了不止一个配置时自动取消勾选「显示价格」
  const prevStandaloneExtraRef = useRef<number | null>(null);
  useEffect(() => {
    if (onShowPriceChange) return;
    const prev = prevStandaloneExtraRef.current;
    prevStandaloneExtraRef.current = extraConfigCount;
    if ((prev == null ? extraConfigCount > 0 : extraConfigCount > prev) && internalShowPrice) {
      setInternalShowPrice(false);
    }
  }, [onShowPriceChange, extraConfigCount, internalShowPrice]);

  const headerActions = !readOnly && (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
      <button
        type="button"
        data-testid="picker-template-toggle"
        aria-expanded={templatesOpen}
        onClick={() => setTemplatesOpen(!templatesOpen)}
        className="lpl-pk-ghost"
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 5, height: 24, padding: '0 6px',
          border: 'none', borderRadius: radius.control, background: templatesOpen ? selectSoft : 'transparent',
          color: templatesOpen ? selectSoftInk : color.body, font: 'inherit', fontSize: 12, cursor: 'pointer',
        }}
      >
        模板 <DownOutlined aria-hidden rotate={templatesOpen ? 180 : 0} style={{ fontSize: 10 }} />
      </button>
      {currentMains.length > 0 && (
        <Popconfirm
          open={clearConfirmOpen}
          onOpenChange={setClearConfirmOpen}
          zIndex={POPOVER_Z + 10}
          placement="bottomRight"
          title={`清空全部 ${currentMains.length} 组产品？`}
          description="清空后当前所选产品将移除，点「应用」后生效"
          okText="确认清空"
          cancelText="取消"
          okButtonProps={{ danger: true, size: 'small' }}
          cancelButtonProps={{ size: 'small' }}
          onConfirm={() => {
            setClearConfirmOpen(false);
            clearAllGroups();
          }}
        >
          <button
            type="button"
            aria-label="清空全部产品组"
            data-testid="picker-list-clear"
            onClick={(e) => e.stopPropagation()}
            className="lpl-pk-clear-all"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              height: 24,
              padding: '0 8px',
              borderRadius: 6,
              border: `1px solid ${color.hairline}`,
              background: color.canvas,
              color: color.body,
              font: 'inherit',
              fontSize: 12,
              fontWeight: 500,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              flexShrink: 0,
            }}
          >
            <DeleteOutlined aria-hidden style={{ fontSize: 11 }} />
            <span>清空全部</span>
          </button>
        </Popconfirm>
      )}
    </div>
  );

  // 列表区按内容自适应撑宽，上限由 ProductPickerFlyout（920px / 100vw - 48）控制；多配置胶囊与「+」按钮同排显示不折行
  return (
    <div data-testid="group-card-list" style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
      {renderHeader ? renderHeader(headerActions) : headerActions}
      {!readOnly && templatesOpen && (
        <TemplateRow
          mains={currentMains}
          onChangeMains={(next) => applyMains(next)}
          editingTemplateId={editingTemplate?.targetId ?? null}
          onEditTemplate={onEditTemplate}
          onDeletedTemplate={onDeletedTemplate}
        />
      )}
      {!readOnly && editingTemplate && (
        <div
          data-testid="template-edit-banner"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            padding: `8px ${G.panelPadX}px`,
            background: '#f3f8ff',
            borderBottom: `1px solid ${selectAccentFaint}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span
              style={{
                fontSize: 11,
                fontWeight: 600,
                padding: '2px 7px',
                borderRadius: 4,
                background: selectSoft,
                color: selectSoftInk,
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              正在编辑模板
            </span>
            <input
              type="text"
              data-testid="template-edit-name"
              aria-label="编辑模板名称"
              {...{ [ESC_SELF_ATTR]: '1' }}
              value={editingTemplate.name}
              maxLength={40}
              placeholder="模板名称"
              onChange={(e) => onChangeEditTemplateName?.(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                e.nativeEvent.stopPropagation();
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (!isImeKeyboardEvent(e) && editingTemplate.canSave) onConfirmEditTemplate?.();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  onCancelEditTemplate?.();
                }
              }}
              style={{
                flex: '1 1 130px',
                minWidth: 110,
                height: 26,
                padding: '0 8px',
                borderRadius: 6,
                border: `1px solid ${editingTemplate.error ? color.error : '#c7d9f8'}`,
                background: color.canvas,
                color: color.ink,
                font: 'inherit',
                fontSize: 12,
                fontWeight: 600,
                outline: 'none',
                boxSizing: 'border-box',
              }}
            />
            <div
              role="radiogroup"
              aria-label="模板保存层级"
              data-testid="template-edit-scope"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                padding: 2,
                borderRadius: 6,
                background: '#e5effd',
                gap: 2,
                flexShrink: 0,
              }}
            >
              {(['country', 'public'] as const).map((sc) => {
                const active = editingTemplate.scope === sc;
                const cnt = sc === 'country' ? editingTemplate.countryCount : editingTemplate.publicCount;
                const title = sc === 'country'
                  ? `仅${editingTemplate.countryName}可见（当前 ${cnt}/${TEMPLATE_SCOPE_CAP}）`
                  : `${editingTemplate.industryLabel}全国家共享（当前 ${cnt}/${TEMPLATE_SCOPE_CAP}）`;
                return (
                  <button
                    key={sc}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    data-testid={sc === 'country' ? 'template-edit-scope-country' : 'template-edit-scope-public'}
                    title={title}
                    onClick={() => onChangeEditTemplateScope?.(sc)}
                    style={{
                      height: 22,
                      padding: '0 8px',
                      border: 'none',
                      borderRadius: 4,
                      background: active ? color.canvas : 'transparent',
                      color: active ? selectSoftInk : '#52525b',
                      font: 'inherit',
                      fontSize: 11,
                      fontWeight: active ? 600 : 500,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      boxShadow: active ? '0 1px 2px rgba(0,0,0,0.06)' : undefined,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                    }}
                  >
                    <span>{sc === 'country' ? '本国' : '公共'}</span>
                    <span className="tnum" style={{ ...NUM, fontSize: 10.5, opacity: 0.78 }}>{cnt}/{TEMPLATE_SCOPE_CAP}</span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              data-testid="template-edit-save"
              disabled={!editingTemplate.canSave}
              onClick={() => onConfirmEditTemplate?.()}
              style={{
                height: 26,
                padding: '0 10px',
                border: `1px solid ${selectAccent}`,
                borderRadius: 6,
                background: selectAccent,
                color: color.onPrimary,
                font: 'inherit',
                fontSize: 11.5,
                fontWeight: 600,
                cursor: editingTemplate.canSave ? 'pointer' : 'not-allowed',
                opacity: editingTemplate.canSave ? 1 : 0.45,
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              保存覆盖
            </button>
            <button
              type="button"
              data-testid="template-edit-cancel"
              onClick={() => onCancelEditTemplate?.()}
              className="lpl-pk-ghost"
              style={{
                height: 26,
                padding: '0 9px',
                border: `1px solid ${color.hairlineStrong}`,
                borderRadius: 6,
                background: color.canvas,
                color: color.body,
                font: 'inherit',
                fontSize: 11.5,
                fontWeight: 500,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              取消
            </button>
          </div>
          {editingTemplate.error ? (
            <div role="alert" data-testid="template-edit-error" style={{ fontSize: 11.5, color: color.error }}>
              {editingTemplate.error}
            </div>
          ) : editingTemplate.scope === 'country' && (editingTemplate.pruneCountryMissingCount ?? 0) > 0 ? (
            <div
              role="status"
              data-testid="template-edit-country-prune-hint"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '3px 8px',
                borderRadius: radius.control,
                background: color.warningSoft,
                color: color.warningInk,
                fontSize: 11.5,
                fontWeight: 500,
              }}
            >
              <span>
                存为{editingTemplate.countryName}本国模板时，将自动剔除{' '}
                <strong className="tnum" style={NUM}>{editingTemplate.pruneCountryMissingCount}</strong> 款本国无数据产品（保留{' '}
                <strong className="tnum" style={NUM}>{editingTemplate.retainedCountryCount ?? 0}</strong> 款）
              </span>
            </div>
          ) : (
            <div style={{ fontSize: 11, color: selectSoftInk }}>
              下方卡片即为该模板内容（可直接增删改产品组、调规格或拆组）；保存或取消后自动恢复原看板选品
            </div>
          )}
        </div>
      )}
      <div style={{ padding: `10px ${G.panelPadX}px 12px` }}>
        {!readOnly && currentMains.length > 0 && (
          <div
            data-testid="picker-list-meta-bar"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              minHeight: 24,
              marginBottom: 8,
              padding: '0 2px',
            }}
          >
            <span className="tnum" style={{ ...NUM, fontSize: 12, color: color.mute, display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
              <span>
                共 <b style={{ color: color.body, fontWeight: 600 }}>{currentMains.length}</b> 组 ·{' '}
                <b style={{ color: color.body, fontWeight: 600 }}>{totalModelCount}</b> 款产品
              </span>
              {hasMultiConfigInList && (
                <span
                  data-testid="picker-list-config-count"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    height: 18,
                    padding: '0 6px',
                    borderRadius: 4,
                    background: selectSoft,
                    color: selectSoftInk,
                    fontSize: 11,
                    fontWeight: 500,
                  }}
                >
                  共 {totalProductCount} 个配置
                </span>
              )}
            </span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
              <Checkbox
                data-testid="picker-home-show-price"
                checked={effectiveShowPrice}
                onChange={(e) => handleShowPriceChange(e.target.checked)}
                style={{ fontSize: 12, color: color.body, whiteSpace: 'nowrap', flexShrink: 0 }}
              >
                显示价格
              </Checkbox>
              {!editingTemplate && onSaveAllTemplate && (
                <Tooltip title="将当前已选产品组保存为本国或公共模板" mouseEnterDelay={0.45} zIndex={POPOVER_Z + 10}>
                  <button
                    type="button"
                    data-testid="template-save-current"
                    aria-label="将当前产品组存为模板"
                    className="lpl-pk-tpl-save"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSaveAllTemplate();
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      height: 24,
                      padding: '0 8px',
                      borderRadius: 6,
                      border: `1px solid ${selectAccentFaint}`,
                      background: selectSoftFaint,
                      color: selectSoftInk,
                      font: 'inherit',
                      fontSize: 12,
                      fontWeight: 500,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      flexShrink: 0,
                    }}
                  >
                    <SaveOutlined aria-hidden style={{ fontSize: 11 }} />
                    <span>存为模板</span>
                  </button>
                </Tooltip>
              )}
            </div>
          </div>
        )}
        {currentMains.length === 0 ? (
          <div data-testid="picker-empty" style={{ borderRadius: 10, border: '1px solid #e6e6e8', padding: 24, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
            {readOnly ? (
              <>
                <span style={{ fontSize: 12, color: color.mute }}>还没有产品，请前往「产品组」添加</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  {switchToGroupBtn}
                  {hasPendingChanges && onApply && (
                    <button type="button" aria-label="应用" data-testid="picker-list-apply" className="lpl-pk-primary" onClick={onApply} style={{ ...APPLY_MAIN, height: 26, minWidth: 64, padding: '0 14px' }}>
                      应用
                    </button>
                  )}
                </span>
              </>
            ) : (
              <span style={{ fontSize: 12, color: color.mute }}>还没有产品组：点击下方「添加产品组」自由选择产品</span>
            )}
          </div>
        ) : cards.length === 1 && !activeSplitBanner ? (
          // 单组长列表：圆角矩形外框与组头完整固定在最上方不动，产品行在圆角框内纵向滚动（永不截断圆角顶边或露字）
          renderCard(cards[0], 0, true)
        ) : (
          <div className="lpl-vbar-row">
            {/* 滚动的是列表本身（触控板 / 滚轮），原生滚动条隐藏；右侧是与分图横向滑动块同款的纵向滑动块 */}
            <div ref={listRef} className="lpl-tier-scroll lpl-picker-list" data-testid={basis === 'compare' ? undefined : 'grouped-card-list'} style={{ position: 'relative', flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 'min(440px, calc(100vh - 332px))', overflowY: 'auto', padding: 0 }}>
              {activeSplitBanner && splitSlice && splitSlice.first >= 0 ? (
                <>
                  {cards.slice(0, splitSlice.first).map((item, idx) => renderCard(item, idx))}
                  <div
                    ref={splitClusterRef}
                    data-testid="group-split-cluster"
                    style={{
                      flexShrink: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                      padding: 6,
                      borderRadius: 12,
                      border: `1px solid ${selectAccentFaint}`,
                      background: selectSoftFaint,
                    }}
                  >
                    {renderSplitMergeBar(activeSplitBanner)}
                    {cards.slice(splitSlice.first, splitSlice.last + 1).map((item, offset) => renderCard(item, splitSlice.first + offset))}
                  </div>
                  {cards.slice(splitSlice.last + 1).map((item, offset) => renderCard(item, splitSlice.last + 1 + offset))}
                </>
              ) : (
                <>
                  {activeSplitBanner && renderSplitMergeBar(activeSplitBanner)}
                  {cards.map((item, idx) => renderCard(item, idx))}
                </>
              )}
              {cards.length === 0 && (
                <div style={{ borderRadius: 10, border: '1px dashed #e4e4e7', padding: 16, fontSize: 12, color: color.mute }}>该显示依据下没有可列的产品</div>
              )}
            </div>
            <PickerListScrollBar listRef={listRef} />
          </div>
        )}
      </div>
      {!readOnly ? (
        <div
          data-testid="picker-add-group"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: `10px ${G.panelPadX}px`,
            borderTop: '1px solid #f0f0f0',
            background: color.canvasSoft,
          }}
        >
          <button type="button" aria-label="添加产品组" className="lpl-pk-ghost lpl-pk-add" onClick={() => onCreateGroup()} style={ADD_MAIN}>
            <PlusOutlined aria-hidden style={{ fontSize: 13 }} /> 添加产品组
          </button>
          {editingTemplate ? (
            <>
              <button
                type="button"
                aria-label="保存模板"
                data-testid="picker-list-save-template"
                disabled={!editingTemplate.canSave}
                onClick={() => onConfirmEditTemplate?.()}
                className={editingTemplate.canSave ? 'lpl-pk-ghost' : undefined}
                style={{
                  ...APPLY_MAIN,
                  border: `1px solid ${selectAccent}`,
                  background: selectSoft,
                  color: selectSoftInk,
                  opacity: editingTemplate.canSave ? 1 : 0.45,
                  cursor: editingTemplate.canSave ? 'pointer' : 'not-allowed',
                }}
              >
                保存模板
              </button>
              <button
                type="button"
                aria-label="保存并应用"
                data-testid="picker-list-save-and-apply-template"
                disabled={!editingTemplate.canSave}
                onClick={() => onSaveAndApplyEditTemplate?.()}
                className={editingTemplate.canSave ? 'lpl-pk-primary' : undefined}
                style={{
                  ...APPLY_MAIN,
                  opacity: editingTemplate.canSave ? 1 : 0.45,
                  cursor: editingTemplate.canSave ? 'pointer' : 'not-allowed',
                }}
              >
                保存并应用
              </button>
            </>
          ) : (
            <button
              type="button"
              aria-label="应用"
              data-testid="picker-list-apply"
              className="lpl-pk-primary"
              onClick={() => onApply?.()}
              style={APPLY_MAIN}
            >
              应用
            </button>
          )}
        </div>
      ) : (
        currentMains.length > 0 && (
          <div
            data-testid="picker-readonly-bar"
            style={{
              boxSizing: 'border-box',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '6px 10px',
              borderRadius: radius.control,
              border: `1px solid ${color.hairline}`,
              background: color.canvasSoft,
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: color.body, minWidth: 0 }}>
              <LockOutlined aria-hidden style={{ fontSize: 12, color: color.mute, flexShrink: 0 }} />
              <span className="lpl-ellipsis">{basis === 'brand' ? '品牌' : '合并'}视图仅预览，请在「产品组」编辑</span>
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
              {switchToGroupBtn}
              {hasPendingChanges && onApply && (
                <button
                  type="button"
                  aria-label="应用"
                  data-testid="picker-list-apply"
                  className="lpl-pk-primary"
                  onClick={onApply}
                  style={{ ...APPLY_MAIN, height: 26, minWidth: 64, padding: '0 14px' }}
                >
                  应用
                </button>
              )}
            </span>
          </div>
        )
      )}
    </div>
  );
}
