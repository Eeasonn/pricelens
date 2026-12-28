// ============================================================
// 模板行（选品浮窗列表态顶部，2026-12-15 固定宽溢出下拉 + 一键清空升级）：
// · T4 双层两行：上行「本国」（浅蓝 2 字胶囊，仅当前国家可见，最多 10 个），
//   下行「公共」（浅灰 2 字胶囊，本产业全国家共享，最多 10 个，按当前国可用度排序并标出可用数）；
// · 溢出固定宽下拉：每行严格保持单行不折行，超出槽宽的模板收纳进右侧「+K ▾」定宽下拉菜单（非自适应宽度）；
// · 简洁一键清空：非空层级右侧提供轻量「清空」按钮（带二次确认）；
// · M2 原地编辑：每个模板项含「✎ 编辑」与「🗑 删除」，点 ✎ 回调外层进入原地编辑条。
// ============================================================
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { App, Popconfirm, Popover, Tooltip } from 'antd';
import { DeleteOutlined, DownOutlined, EditOutlined, SaveOutlined, UpOutlined } from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import type { MainProduct, PlatformSelection, ProductSelection } from '../../state/filtersTypes';
import { dimChannel } from '../../data';
import { scopeLabels } from '../../dataModel/scope';
import { color, font, radius, selectAccent, selectSoft, selectSoftInk } from '../../theme/tokens';
import BrandDot from '../BrandMark';
import { brandOfModel, configTextOf, modelNameOf } from '../ProductCascader/tree';
import {
  TEMPLATE_SCOPE_CAP,
  clearScopedCombos,
  comboCountryAvailability,
  comboIdentity,
  comboScopeOf,
  planAppend,
  readCombosSnapshot,
  removeScopedCombo,
  subscribeCombos,
  type ComboScope,
  type StoredCombo,
} from './combos';
import { selectionValidFor, withCompares } from '../../state/mainSelection';
import { G } from './pickerGeometry';
import { POPOVER_Z, useTopEscClose } from './pickerBits';

export const TEMPLATE_CHIP_GAP = 6;
export const TEMPLATE_TOGGLE_RESERVE = 64;
export const TEMPLATE_ROW_SAFETY_PX = 8;
export const DEFAULT_TEMPLATE_TRACK_W = 340;
/** 模板超出单行时，「+N ▾」弹出的固定宽度下拉列表宽度（px，严禁 max-content 自适应伸缩） */
export const TEMPLATE_DROPDOWN_WIDTH = 264;
const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;
const MAX_CHIP_W = 260;

/** 无真实 DOM 布局（如 jsdom）时按标签与徽标估算单个模板芯片宽度（px） */
export function estimateTemplateChipWidth(c: StoredCombo): number {
  let textW = 0;
  for (const ch of c.label) {
    textW += /[^\u0000-\u00ff]/.test(ch) ? 12 : 7;
  }
  const dotW = c.cards[0]?.main ? 11 : 0;
  const badgeW = c.cards.length > 1 ? 30 : 0;
  // 含 ✎ 编辑与删除两个紧凑图标槽
  return Math.min(MAX_CHIP_W, Math.round(textW + dotW + badgeW + 56));
}

/** 计算单行折叠态下最多展示几个模板芯片（留出 safetyPx 缓冲与「+N ▾」空间） */
export function singleRowVisibleCount(
  chipWidths: readonly number[],
  trackW: number,
  gap: number = TEMPLATE_CHIP_GAP,
  toggleReserve: number = TEMPLATE_TOGGLE_RESERVE,
  safetyPx: number = TEMPLATE_ROW_SAFETY_PX,
): number {
  const n = chipWidths.length;
  if (n <= 1 || trackW <= 0) return n;
  const usable = Math.max(0, trackW - safetyPx);
  const totalW = chipWidths.reduce((sum, w) => sum + w, 0) + gap * (n - 1);
  if (totalW <= usable) return n;
  const budget = Math.max(0, usable - toggleReserve);
  let used = 0;
  let count = 0;
  for (const w of chipWidths) {
    const nextUsed = count === 0 ? w : used + gap + w;
    if (nextUsed > budget) break;
    used = nextUsed;
    count += 1;
  }
  return Math.max(1, Math.min(n - 1, count));
}

interface ComboWithAvail {
  combo: StoredCombo;
  avail: { total: number; available: number; remappedCards: MainProduct[] };
  countryAvail: { total: number; available: number; remappedCards: MainProduct[] };
}

export default function TemplateRow({
  onSaveCurrent,
  mains,
  onChangeMains,
  editingTemplateId,
  onEditTemplate,
  onDeletedTemplate,
}: {
  onSaveCurrent?: () => void;
  mains?: MainProduct[];
  onChangeMains?: (next: MainProduct[]) => void;
  /** M2 当前正在原地编辑的模板 ID（高亮对应芯片） */
  editingTemplateId?: string | null;
  /** M2 点击芯片 ✎ 进入原地编辑 */
  onEditTemplate?: (combo: StoredCombo) => void;
  /** 删除正在编辑的模板时通知外层收起编辑态 */
  onDeletedTemplate?: (combo: StoredCombo) => void;
} = {}) {
  const { state, actions } = useFilters();
  const { message } = App.useApp();
  const industry = state.industry;
  const countryCode = state.countryCode;
  const labels = useMemo(() => scopeLabels({ countryCode, industry }), [countryCode, industry]);
  const currentMains = mains ?? state.mains;
  const applyMains = onChangeMains ?? actions.setMains;

  const rawCombos = useSyncExternalStore(subscribeCombos, () => readCombosSnapshot(industry));

  const countryWidePlatform = useMemo<PlatformSelection | undefined>(() => {
    const platforms = [...new Set(dimChannel.filter((c) => c.country_code === countryCode).map((c) => c.platform))];
    return platforms.length > 0 ? { platforms, shopIds: [], seller: null } : undefined;
  }, [countryCode]);

  const { countryEntries, publicEntries } = useMemo(() => {
    const cList: ComboWithAvail[] = [];
    const pList: (ComboWithAvail & { idx: number })[] = [];
    rawCombos.forEach((combo, idx) => {
      const avail = comboCountryAvailability(combo, countryCode, industry, state.platform);
      const countryAvail = comboCountryAvailability(combo, countryCode, industry, countryWidePlatform);
      if (comboScopeOf(combo) === 'country') {
        if (combo.countryCode === countryCode) cList.push({ combo, avail, countryAvail });
      } else {
        pList.push({ combo, avail, countryAvail, idx });
      }
    });
    // 公共模板按当前可用度自动排序（当前平台可用 → 本国其他平台可用 → 本国无数据）
    pList.sort((a, b) => {
      const aRank = a.avail.available > 0 ? 0 : a.countryAvail.available > 0 ? 1 : 2;
      const bRank = b.avail.available > 0 ? 0 : b.countryAvail.available > 0 ? 1 : 2;
      return aRank - bRank || a.idx - b.idx;
    });
    return {
      countryEntries: cList,
      publicEntries: pList.map(({ combo, avail, countryAvail }) => ({ combo, avail, countryAvail })),
    };
  }, [rawCombos, countryCode, industry, state.platform, countryWidePlatform]);

  const [openDropdownScope, setOpenDropdownScope] = useState<ComboScope | null>(null);
  const [deleteTargetKey, setDeleteTargetKey] = useState<string | null>(null);
  const [clearConfirmScope, setClearConfirmScope] = useState<ComboScope | null>(null);

  const [visibleCountry, setVisibleCountry] = useState<number>(() =>
    singleRowVisibleCount(countryEntries.map((e) => estimateTemplateChipWidth(e.combo)), DEFAULT_TEMPLATE_TRACK_W),
  );
  const [visiblePublic, setVisiblePublic] = useState<number>(() =>
    singleRowVisibleCount(publicEntries.map((e) => estimateTemplateChipWidth(e.combo)), DEFAULT_TEMPLATE_TRACK_W),
  );
  const visCountryRef = useRef(visibleCountry);
  visCountryRef.current = visibleCountry;
  const visPublicRef = useRef(visiblePublic);
  visPublicRef.current = visiblePublic;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const saveBtnRef = useRef<HTMLButtonElement | null>(null);
  const probeCountryRef = useRef<HTMLDivElement | null>(null);
  const probePublicRef = useRef<HTMLDivElement | null>(null);

  // 注意注册顺序：内层确认框优先响应 Esc，再关闭溢出下拉菜单，不误关外层选品浮窗
  useTopEscClose(openDropdownScope != null, () => setOpenDropdownScope(null));
  useTopEscClose(deleteTargetKey != null, () => setDeleteTargetKey(null));
  useTopEscClose(clearConfirmScope != null, () => setClearConfirmScope(null));

  const measureScope = useCallback(
    (
      entries: readonly ComboWithAvail[],
      probeEl: HTMLDivElement | null,
      rightReserveExtra: number,
      currentVis: number,
      setVis: (n: number) => void,
      visRef: React.MutableRefObject<number>,
    ) => {
      if (entries.length === 0) {
        if (currentVis !== 0) {
          visRef.current = 0;
          setVis(0);
        }
        return;
      }
      const rootEl = rootRef.current;
      const nodes = probeEl ? Array.from(probeEl.querySelectorAll<HTMLElement>('[data-probe-chip]')) : [];
      const widths = nodes.map((node) => node.getBoundingClientRect().width);
      const hasDomLayout =
        !!rootEl
        && rootEl.clientWidth > 0
        && widths.length === entries.length
        && widths.every((w) => w > 0);
      const chipWidths = hasDomLayout ? widths : entries.map((e) => estimateTemplateChipWidth(e.combo));
      const trackW = hasDomLayout
        ? Math.max(
            0,
            rootEl.clientWidth
              - G.panelPadX * 2
              - 36 // 2-char pill rail
              - 8 // gap after rail
              - rightReserveExtra,
          )
        : DEFAULT_TEMPLATE_TRACK_W;
      const next = singleRowVisibleCount(chipWidths, trackW);
      if (next !== visRef.current) {
        visRef.current = next;
        setVis(next);
      }
    },
    [],
  );

  const hasSaveBtn = onSaveCurrent != null;
  const measureAll = useCallback(() => {
    const saveW = saveBtnRef.current ? saveBtnRef.current.offsetWidth + 8 : 0;
    const countryCapW = countryEntries.length >= 8 ? 38 : 0;
    const publicCapW = publicEntries.length >= 8 ? 38 : 0;
    const countryClearW = countryEntries.length > 0 ? 40 : 0;
    const publicClearW = publicEntries.length > 0 ? 40 : 0;
    measureScope(
      countryEntries,
      probeCountryRef.current,
      saveW + countryCapW + countryClearW,
      visCountryRef.current,
      setVisibleCountry,
      visCountryRef,
    );
    measureScope(
      publicEntries,
      probePublicRef.current,
      publicCapW + publicClearW,
      visPublicRef.current,
      setVisiblePublic,
      visPublicRef,
    );
  }, [countryEntries, publicEntries, measureScope]);

  useLayoutEffect(() => {
    measureAll();
  }, [measureAll, hasSaveBtn]);

  useEffect(() => {
    const rootEl = rootRef.current;
    const ro = typeof ResizeObserver === 'undefined' || !rootEl ? null : new ResizeObserver(() => measureAll());
    if (rootEl && ro) ro.observe(rootEl);
    let alive = true;
    document.fonts?.ready?.then(() => {
      if (alive) measureAll();
    }).catch(() => {});
    return () => {
      alive = false;
      ro?.disconnect();
    };
  }, [measureAll]);

  useEffect(() => {
    if (openDropdownScope === 'country' && visibleCountry >= countryEntries.length) {
      setOpenDropdownScope(null);
    }
  }, [visibleCountry, countryEntries.length, openDropdownScope]);

  useEffect(() => {
    if (openDropdownScope === 'public' && visiblePublic >= publicEntries.length) {
      setOpenDropdownScope(null);
    }
  }, [visiblePublic, publicEntries.length, openDropdownScope]);

  /** 套用模板：按当前国家与平台适配规格并剔除缺席型号后，追加到当前暂存选品 */
  const appendCombo = (entry: ComboWithAvail): void => {
    const { combo: c, avail, countryAvail } = entry;
    const unavailableOnPlatformOnly = avail.available === 0 && countryAvail.available > 0;
    const countrySkipped = Math.max(0, countryAvail.total - countryAvail.available);
    const platformOnlySkipped = Math.max(0, countryAvail.available - avail.available);
    if (avail.available === 0 || avail.remappedCards.length === 0) {
      message.info(
        unavailableOnPlatformOnly
          ? '当前所选平台暂无该模板数据（切换平台可查看）'
          : '当前国家暂无该模板产品数据',
      );
      return;
    }
    const valid = (s: ProductSelection): boolean => selectionValidFor(s, countryCode, industry);
    const plan = planAppend(currentMains, avail.remappedCards);
    let next = [...currentMains];
    let wrote = false;
    for (const card of plan.fresh) {
      if (card.main == null) {
        const validComps = card.compares.filter(valid);
        if (!validComps.length) continue;
        next.push({ ...card, main: null, compares: validComps });
        wrote = true;
        continue;
      }
      if (!valid(card.main)) continue;
      next.push({ ...card, compares: card.compares.filter(valid) });
      wrote = true;
    }
    for (const m of plan.merges) {
      const existing = next.find((x) => x.id === m.cardId);
      if (!existing) continue;
      const adds = m.compares.filter(valid);
      if (!adds.length) continue;
      next = next.map((card) => (card.id === m.cardId ? withCompares(card, [...existing.compares, ...adds], countryCode) : card));
      wrote = true;
    }
    if (!wrote) {
      if (platformOnlySkipped > 0 && countrySkipped === 0) {
        message.info(`已跳过 ${platformOnlySkipped} 款当前平台无数据产品，其余产品已在当前选择中`);
      } else if (avail.available < avail.total) {
        message.info('模板内有产品在当前国家没有数据，未加入');
      } else {
        message.info('模板内可用产品均已在当前选择中');
      }
      return;
    }
    const skipped = Math.max(0, avail.total - avail.available);
    if (skipped > 0) {
      if (platformOnlySkipped > 0 && countrySkipped === 0) {
        message.info(`模板「${c.label}」待应用，已跳过 ${platformOnlySkipped} 款当前平台无数据产品`);
      } else if (platformOnlySkipped > 0 && countrySkipped > 0) {
        message.info(`模板「${c.label}」待应用，已跳过 ${platformOnlySkipped} 款当前平台无数据产品、${countrySkipped} 款当前国家无数据产品`);
      } else {
        message.info(`模板「${c.label}」待应用，跳过 ${skipped} 款当前国家无数据产品`);
      }
    }
    applyMains(next);
  };

  const handleDelete = (target: StoredCombo): void => {
    removeScopedCombo(industry, target);
    setDeleteTargetKey(null);
    onDeletedTemplate?.(target);
    message.success(`已删除模板「${target.label}」`);
  };

  const handleClearScope = (scope: ComboScope): void => {
    const removed = clearScopedCombos(industry, scope, countryCode);
    setClearConfirmScope(null);
    if (openDropdownScope === scope) setOpenDropdownScope(null);
    if (removed.length === 0) return;
    if (editingTemplateId != null && onDeletedTemplate) {
      const matched = removed.find((c) => comboIdentity(c) === editingTemplateId);
      if (matched) onDeletedTemplate(matched);
    }
    message.success(`已清空 ${removed.length} 个${scope === 'country' ? '本国' : '公共'}模板`);
  };

  const describeEntry = (entry: ComboWithAvail, scope: ComboScope) => {
    const { combo: c, avail, countryAvail } = entry;
    const unavailable = avail.available === 0;
    const unavailableOnPlatformOnly = unavailable && countryAvail.available > 0;
    const partial = avail.available > 0 && avail.available < avail.total;
    const countrySkipped = Math.max(0, countryAvail.total - countryAvail.available);
    const platformOnlySkipped = Math.max(0, countryAvail.available - avail.available);
    const isEditing = editingTemplateId != null && comboIdentity(c) === editingTemplateId;
    const summary = c.cards
      .map((x) => (x.main ? [modelNameOf(x.main.modelId), configTextOf(x.main.romram)].filter(Boolean).join(' ') : '对比产品'))
      .join('、');
    const scopeText = scope === 'country' ? `本国（${labels.country}）` : `公共（${labels.industry}全国家）`;
    const unavailableReasonText = unavailableOnPlatformOnly
      ? '当前所选平台暂无该模板数据（切换平台可查看）'
      : '当前国家暂无该模板产品数据';
    const partialReasonText = platformOnlySkipped > 0 && countrySkipped === 0
      ? `当前平台可用 ${avail.available}/${avail.total} 款（已跳过 ${platformOnlySkipped} 款当前平台无数据产品）`
      : platformOnlySkipped > 0 && countrySkipped > 0
        ? `当前可用 ${avail.available}/${avail.total} 款（已跳过 ${platformOnlySkipped} 款当前平台无数据产品、${countrySkipped} 款当前国家无数据产品）`
        : `当前国家可用 ${avail.available}/${avail.total} 款（缺席款自动跳过）`;
    const tipText = unavailable
      ? `「${c.label}」· ${scopeText} · ${unavailableReasonText}`
      : partial
        ? `「${c.label}」· ${scopeText} · ${partialReasonText}：${summary}`
        : `「${c.label}」· ${scopeText} · 点击预览 ${c.cards.length} 组，点「应用」后生效 · ${summary}`;
    return {
      unavailable,
      unavailableOnPlatformOnly,
      partial,
      isEditing,
      unavailableReasonText,
      partialReasonText,
      tipText,
    };
  };

  const renderChip = (entry: ComboWithAvail, scope: ComboScope, keyStr: string): ReactNode => {
    const { combo: c, avail } = entry;
    const {
      unavailable,
      unavailableOnPlatformOnly,
      partial,
      isEditing,
      unavailableReasonText,
      partialReasonText,
      tipText,
    } = describeEntry(entry, scope);

    const chipBg = isEditing
      ? selectSoft
      : unavailable
        ? color.canvasSoft
        : scope === 'country'
          ? '#f5f9ff'
          : '#f5f5f6';
    const chipBorder = isEditing
      ? `1px solid ${selectAccent}`
      : scope === 'country'
        ? '1px solid #d6e6ff'
        : '1px solid #e9e9ec';

    return (
      <span
        key={keyStr}
        data-testid="template-chip"
        data-scope={scope}
        data-editing={isEditing ? 'true' : undefined}
        data-unavailable={unavailable ? '1' : undefined}
        data-unavailable-reason={unavailable ? (unavailableOnPlatformOnly ? 'platform' : 'country') : undefined}
        title={unavailable ? unavailableReasonText : partial ? partialReasonText : undefined}
        style={{
          boxSizing: 'border-box',
          height: 22,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 1,
          padding: '0 2px 0 1px',
          borderRadius: 5,
          border: chipBorder,
          background: chipBg,
          fontSize: 11.5,
          color: isEditing ? selectSoftInk : unavailable ? color.mute : '#3f3f46',
          opacity: unavailable && !isEditing ? 0.55 : 1,
          whiteSpace: 'nowrap',
          maxWidth: MAX_CHIP_W,
          flexShrink: 0,
        }}
      >
        <Tooltip title={tipText} mouseEnterDelay={0.5} zIndex={POPOVER_Z}>
          <button
            type="button"
            disabled={unavailable}
            aria-label={`加入模板 ${c.label}`}
            className={unavailable ? undefined : 'lpl-pk-tpl-chip'}
            onClick={() => { if (!unavailable) appendCombo(entry); }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              height: '100%',
              padding: '0 5px 0 6px',
              border: 'none',
              borderRadius: 4,
              background: 'transparent',
              font: 'inherit',
              fontSize: 11.5,
              fontWeight: isEditing ? 600 : 400,
              color: isEditing ? selectSoftInk : unavailable ? color.mute : '#3f3f46',
              cursor: unavailable ? 'not-allowed' : 'pointer',
              whiteSpace: 'nowrap',
              minWidth: 0,
              maxWidth: 196,
            }}
          >
            {c.cards[0]?.main && <BrandDot brand={brandOfModel(c.cards[0].main.modelId)} />}
            <span className="lpl-ellipsis" style={{ minWidth: 0 }}>{c.label}</span>
            {c.cards.length > 1 && (
              <span
                data-testid="template-chip-count"
                className="tnum"
                style={{ ...NUM, fontSize: 10, lineHeight: '14px', fontWeight: 600, padding: '0 4px', borderRadius: 4, background: selectSoft, color: selectSoftInk, flexShrink: 0 }}
              >
                {c.cards.length}组
              </span>
            )}
            {scope === 'public' && partial && (
              <span
                data-testid="template-chip-avail"
                className="tnum"
                style={{ ...NUM, fontSize: 10, lineHeight: '14px', padding: '0 3px', borderRadius: 3, background: '#ededf0', color: color.mute, flexShrink: 0 }}
              >
                {avail.available}/{avail.total}
              </span>
            )}
          </button>
        </Tooltip>
        {onEditTemplate && (
          <Tooltip title="编辑该模板（改名 / 调整本国或公共 / 改产品）" mouseEnterDelay={0.4} zIndex={POPOVER_Z}>
            <button
              type="button"
              data-testid="template-chip-edit"
              aria-label={`编辑模板 ${c.label}`}
              className="lpl-pk-ghost"
              onClick={(e) => {
                e.stopPropagation();
                onEditTemplate(c);
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '2px 3px',
                border: 'none',
                borderLeft: `1px solid ${isEditing ? 'rgba(0, 112, 243, 0.25)' : '#e4e4e7'}`,
                background: 'transparent',
                color: isEditing ? selectSoftInk : color.mute,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <EditOutlined aria-hidden style={{ fontSize: 10 }} />
            </button>
          </Tooltip>
        )}
        <Popconfirm
          zIndex={POPOVER_Z + 10}
          open={deleteTargetKey === keyStr}
          onOpenChange={(open) => setDeleteTargetKey(open ? keyStr : null)}
          title={`删除模板「${c.label}」？`}
          okText="删除"
          cancelText="取消"
          okButtonProps={{ danger: true, size: 'small' }}
          cancelButtonProps={{ size: 'small' }}
          onConfirm={() => handleDelete(c)}
        >
          <button
            type="button"
            data-testid="template-chip-delete"
            aria-label={`删除模板 ${c.label}`}
            title="删除模板"
            className="lpl-pk-del"
            onClick={(e) => e.stopPropagation()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '2px 3px',
              border: 'none',
              borderLeft: `1px solid ${isEditing ? 'rgba(0, 112, 243, 0.25)' : '#e4e4e7'}`,
              background: 'transparent',
              color: color.mute,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <DeleteOutlined aria-hidden style={{ fontSize: 10 }} />
          </button>
        </Popconfirm>
      </span>
    );
  };

  /** 固定宽度溢出下拉菜单行：每行铺满 100% 宽度，左侧单行截断名称 + 徽标，右侧固定编辑与删除图标 */
  const renderDropdownRow = (entry: ComboWithAvail, scope: ComboScope, keyStr: string): ReactNode => {
    const { combo: c, avail } = entry;
    const {
      unavailable,
      unavailableOnPlatformOnly,
      partial,
      isEditing,
      unavailableReasonText,
      partialReasonText,
      tipText,
    } = describeEntry(entry, scope);

    return (
      <div
        key={keyStr}
        role="menuitem"
        data-testid="template-dropdown-item"
        data-scope={scope}
        data-editing={isEditing ? 'true' : undefined}
        data-unavailable={unavailable ? '1' : undefined}
        data-unavailable-reason={unavailable ? (unavailableOnPlatformOnly ? 'platform' : 'country') : undefined}
        title={unavailable ? unavailableReasonText : partial ? partialReasonText : undefined}
        style={{
          boxSizing: 'border-box',
          width: '100%',
          height: 28,
          display: 'flex',
          alignItems: 'center',
          gap: 2,
          padding: '0 2px',
          borderRadius: radius.control,
          border: isEditing ? `1px solid ${selectAccent}` : '1px solid transparent',
          background: isEditing ? selectSoft : 'transparent',
          opacity: unavailable && !isEditing ? 0.55 : 1,
        }}
      >
        <Tooltip title={tipText} placement="left" mouseEnterDelay={0.5} zIndex={POPOVER_Z + 8}>
          <button
            type="button"
            disabled={unavailable}
            aria-label={`加入模板 ${c.label}`}
            className={unavailable ? undefined : 'lpl-pk-ghost'}
            onClick={() => {
              if (unavailable) return;
              appendCombo(entry);
              setOpenDropdownScope(null);
            }}
            style={{
              flex: '1 1 0',
              minWidth: 0,
              height: 24,
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '0 6px',
              border: 'none',
              borderRadius: 4,
              background: 'transparent',
              font: 'inherit',
              fontSize: 12,
              fontWeight: isEditing ? 600 : 400,
              color: isEditing ? selectSoftInk : unavailable ? color.mute : color.ink,
              cursor: unavailable ? 'not-allowed' : 'pointer',
              textAlign: 'left',
              whiteSpace: 'nowrap',
            }}
          >
            <span style={{ width: 8, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              {c.cards[0]?.main && <BrandDot brand={brandOfModel(c.cards[0].main.modelId)} />}
            </span>
            <span className="lpl-ellipsis" style={{ flex: '1 1 0', minWidth: 0 }}>
              {c.label}
            </span>
            {c.cards.length > 1 && (
              <span
                data-testid="template-chip-count"
                className="tnum"
                style={{ ...NUM, fontSize: 10, lineHeight: '14px', fontWeight: 600, padding: '0 4px', borderRadius: 4, background: selectSoft, color: selectSoftInk, flexShrink: 0 }}
              >
                {c.cards.length}组
              </span>
            )}
            {scope === 'public' && partial && (
              <span
                data-testid="template-chip-avail"
                className="tnum"
                style={{ ...NUM, fontSize: 10, lineHeight: '14px', padding: '0 3px', borderRadius: 3, background: '#ededf0', color: color.mute, flexShrink: 0 }}
              >
                {avail.available}/{avail.total}
              </span>
            )}
          </button>
        </Tooltip>
        {onEditTemplate && (
          <Tooltip title="编辑该模板" mouseEnterDelay={0.4} zIndex={POPOVER_Z + 8}>
            <button
              type="button"
              data-testid="template-chip-edit"
              aria-label={`编辑模板 ${c.label}`}
              className="lpl-pk-ghost"
              onClick={(e) => {
                e.stopPropagation();
                setOpenDropdownScope(null);
                onEditTemplate(c);
              }}
              style={{
                width: 22,
                height: 22,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 0,
                border: 'none',
                borderRadius: 4,
                background: 'transparent',
                color: isEditing ? selectSoftInk : color.mute,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <EditOutlined aria-hidden style={{ fontSize: 11 }} />
            </button>
          </Tooltip>
        )}
        <Popconfirm
          zIndex={POPOVER_Z + 12}
          open={deleteTargetKey === keyStr}
          onOpenChange={(open) => setDeleteTargetKey(open ? keyStr : null)}
          title={`删除模板「${c.label}」？`}
          okText="删除"
          cancelText="取消"
          okButtonProps={{ danger: true, size: 'small' }}
          cancelButtonProps={{ size: 'small' }}
          onConfirm={() => handleDelete(c)}
        >
          <button
            type="button"
            data-testid="template-chip-delete"
            aria-label={`删除模板 ${c.label}`}
            title="删除模板"
            className="lpl-pk-del"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 22,
              height: 22,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 0,
              border: 'none',
              borderRadius: 4,
              background: 'transparent',
              color: color.mute,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <DeleteOutlined aria-hidden style={{ fontSize: 11 }} />
          </button>
        </Popconfirm>
      </div>
    );
  };

  const renderScopeRow = ({
    scope,
    entries,
    visibleCount,
    probeRef,
    rightAction,
  }: {
    scope: ComboScope;
    entries: readonly ComboWithAvail[];
    visibleCount: number;
    probeRef: React.MutableRefObject<HTMLDivElement | null>;
    rightAction?: ReactNode;
  }): ReactNode => {
    const shownCount = Math.min(entries.length, Math.max(0, visibleCount));
    const hasOverflow = entries.length > shownCount;
    const shownEntries = hasOverflow ? entries.slice(0, shownCount) : entries;
    const overflowEntries = hasOverflow ? entries.slice(shownCount) : [];
    const isCountry = scope === 'country';
    const isDropdownOpen = hasOverflow && openDropdownScope === scope;
    const isFull = entries.length >= TEMPLATE_SCOPE_CAP;
    const showCap = entries.length >= 8;
    const scopeName = isCountry ? '本国' : '公共';

    // 防止同层级偶发历史同名导致 key 冲突
    const keyCounts = new Map<string, number>();
    const makeKey = (c: StoredCombo, prefix: string = scope): string => {
      const base = `${prefix}:${comboIdentity(c)}`;
      const n = keyCounts.get(base) ?? 0;
      keyCounts.set(base, n + 1);
      return n ? `${base}#${n}` : base;
    };

    const pillTip = isCountry
      ? `本国专属模板（仅${labels.country}可见，上限 ${TEMPLATE_SCOPE_CAP} 个）`
      : `产业公共模板（${labels.industry}全国家共享，按当前国家可用度自动匹配，上限 ${TEMPLATE_SCOPE_CAP} 个）`;

    return (
      <div
        data-testid={isCountry ? 'template-row-country' : 'template-row-public'}
        style={{
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          minHeight: 24,
          padding: 0,
          margin: 0,
          border: '1px solid transparent',
          boxSizing: 'border-box',
        }}
      >
        {/* 离屏镜像：单行真实宽度量测 */}
        {entries.length > 0 && (
          <div aria-hidden="true" style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none', visibility: 'hidden' }}>
            <div ref={probeRef} style={{ display: 'inline-flex', alignItems: 'center', gap: TEMPLATE_CHIP_GAP, whiteSpace: 'nowrap' }}>
              {entries.map(({ combo: c, avail }, idx) => (
                <span
                  key={idx}
                  data-probe-chip
                  style={{ boxSizing: 'border-box', height: 22, display: 'inline-flex', alignItems: 'center', gap: 1, padding: '0 2px 0 1px', borderRadius: 5, border: '1px solid transparent', fontSize: 11.5, whiteSpace: 'nowrap', maxWidth: MAX_CHIP_W }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, height: '100%', padding: '0 5px 0 6px', minWidth: 0, maxWidth: 196 }}>
                    {c.cards[0]?.main && <span style={{ width: 6, height: 6, flexShrink: 0 }} />}
                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.label}</span>
                    {c.cards.length > 1 && (
                      <span className="tnum" style={{ ...NUM, fontSize: 10, fontWeight: 600, padding: '0 4px', flexShrink: 0 }}>{c.cards.length}组</span>
                    )}
                    {!isCountry && avail.available > 0 && avail.available < avail.total && (
                      <span className="tnum" style={{ ...NUM, fontSize: 10, padding: '0 3px', flexShrink: 0 }}>{avail.available}/{avail.total}</span>
                    )}
                  </span>
                  {onEditTemplate && <span style={{ width: 17, padding: '2px 3px', boxSizing: 'border-box', flexShrink: 0 }} />}
                  <span style={{ width: 17, padding: '2px 3px', boxSizing: 'border-box', flexShrink: 0 }} />
                </span>
              ))}
            </div>
          </div>
        )}

        {/* T4 左侧固定 36px 双字胶囊标签：「本国」/「公共」 */}
        <Tooltip title={pillTip} mouseEnterDelay={0.4} zIndex={POPOVER_Z}>
          <span
            data-testid={isCountry ? 'template-label-country' : 'template-label-public'}
            style={{
              width: 36,
              height: 20,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: 4,
              background: isCountry ? '#e8f1ff' : '#f1f2f4',
              color: isCountry ? '#0053c2' : '#52525b',
              fontSize: 11,
              fontWeight: 600,
              lineHeight: '20px',
              flexShrink: 0,
              userSelect: 'none',
            }}
          >
            {scopeName}
          </span>
        </Tooltip>

        {/* 单行芯片槽：始终单行不折行，超出的模板收纳进右侧定宽下拉框 */}
        <div
          style={{
            flex: '1 1 0',
            minWidth: 0,
            display: 'flex',
            alignItems: 'center',
            gap: TEMPLATE_CHIP_GAP,
            flexWrap: 'nowrap',
            overflow: 'hidden',
            maxHeight: 24,
            minHeight: 22,
          }}
        >
          {entries.length === 0 ? (
            <span style={{ fontSize: 11.5, lineHeight: '22px', color: color.mute }}>暂无</span>
          ) : (
            shownEntries.map((entry) => renderChip(entry, scope, makeKey(entry.combo)))
          )}
        </div>

        {/* 右侧控制槽：容量提示（≥8 显示）+ 固定宽溢出下拉菜单 + 简洁一键清空 */}
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
          {showCap && (
            <span
              data-testid={isCountry ? 'template-cap-country' : 'template-cap-public'}
              className="tnum"
              title={isFull ? `${scopeName}模板已达 ${TEMPLATE_SCOPE_CAP} 个上限` : `已存 ${entries.length} / ${TEMPLATE_SCOPE_CAP} 个`}
              style={{
                ...NUM,
                fontSize: 10.5,
                lineHeight: '18px',
                padding: '0 5px',
                borderRadius: 4,
                fontWeight: isFull ? 600 : 500,
                background: isFull ? color.warningSoft : color.canvasSoft2,
                color: isFull ? color.warningInk : color.mute,
                whiteSpace: 'nowrap',
              }}
            >
              {entries.length}/{TEMPLATE_SCOPE_CAP}
            </span>
          )}
          {hasOverflow && (
            <Popover
              trigger="click"
              open={isDropdownOpen}
              onOpenChange={(next) => {
                // 下拉菜单内正弹出单条删除确认时不抢先收起下拉菜单
                if (!next && deleteTargetKey != null && deleteTargetKey.startsWith(`${scope}-menu:`)) return;
                setOpenDropdownScope(next ? scope : null);
              }}
              placement="bottomRight"
              arrow={false}
              zIndex={POPOVER_Z + 6}
              destroyOnHidden
              getPopupContainer={(node) => node.closest('[data-lpl-picker-panel]') ?? document.body}
              styles={{
                body: {
                  padding: 4,
                  width: TEMPLATE_DROPDOWN_WIDTH,
                  minWidth: TEMPLATE_DROPDOWN_WIDTH,
                  maxWidth: TEMPLATE_DROPDOWN_WIDTH,
                  boxSizing: 'border-box',
                },
              }}
              content={(
                <div
                  role="menu"
                  aria-label={`${scopeName}更多模板`}
                  data-testid={isCountry ? 'template-overflow-dropdown-country' : 'template-overflow-dropdown-public'}
                  className="lpl-card-scroll"
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    width: TEMPLATE_DROPDOWN_WIDTH - 8,
                    maxHeight: 240,
                    overflowY: 'auto',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                    boxSizing: 'border-box',
                  }}
                >
                  {overflowEntries.map((entry) =>
                    renderDropdownRow(entry, scope, makeKey(entry.combo, `${scope}-menu`)),
                  )}
                </div>
              )}
            >
              <button
                type="button"
                data-testid={isCountry ? 'template-row-toggle-country' : 'template-row-toggle-public'}
                aria-haspopup="menu"
                aria-expanded={isDropdownOpen}
                aria-label={`展开其余 ${entries.length - shownCount} 个${scopeName}模板`}
                className="lpl-pk-ghost"
                style={{
                  height: 22,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  padding: '0 6px',
                  borderRadius: 5,
                  border: `1px solid ${isDropdownOpen ? selectAccent : '#e4e4e7'}`,
                  background: isDropdownOpen ? selectSoft : '#f5f5f6',
                  font: 'inherit',
                  fontSize: 11,
                  fontWeight: 500,
                  color: isDropdownOpen ? selectSoftInk : '#52525b',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                <span className="tnum" style={NUM}>+{entries.length - shownCount}</span>
                {isDropdownOpen ? (
                  <UpOutlined aria-hidden style={{ fontSize: 9 }} />
                ) : (
                  <DownOutlined aria-hidden style={{ fontSize: 9 }} />
                )}
              </button>
            </Popover>
          )}
          {entries.length > 0 && (
            <Popconfirm
              zIndex={POPOVER_Z + 10}
              open={clearConfirmScope === scope}
              onOpenChange={(open) => setClearConfirmScope(open ? scope : null)}
              title={`清空${scopeName}全部 ${entries.length} 个模板？`}
              okText="清空"
              cancelText="取消"
              okButtonProps={{ danger: true, size: 'small' }}
              cancelButtonProps={{ size: 'small' }}
              onConfirm={() => handleClearScope(scope)}
            >
              <button
                type="button"
                data-testid={isCountry ? 'template-clear-country' : 'template-clear-public'}
                aria-label={`清空${scopeName}模板`}
                title={`一键清空${scopeName}模板`}
                className="lpl-pk-del"
                onClick={(e) => e.stopPropagation()}
                style={{
                  height: 22,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '0 6px',
                  borderRadius: 5,
                  border: 'none',
                  background: 'transparent',
                  font: 'inherit',
                  fontSize: 11,
                  fontWeight: 400,
                  color: color.mute,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                清空
              </button>
            </Popconfirm>
          )}
          {rightAction}
        </div>
      </div>
    );
  };

  const saveAllButton = onSaveCurrent ? (
    <button
      ref={saveBtnRef}
      type="button"
      data-testid="template-save-current"
      aria-label="将当前全部产品组存为模板"
      title="将当前全部产品组存为本国或公共模板"
      className="lpl-pk-tpl-save"
      onClick={() => onSaveCurrent()}
      style={{
        height: 22,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '0 8px',
        borderRadius: 5,
        border: 'none',
        background: '#eef5ff',
        font: 'inherit',
        fontSize: 11.5,
        fontWeight: 500,
        color: selectSoftInk,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
        flexShrink: 0,
      }}
    >
      <SaveOutlined aria-hidden style={{ fontSize: 11 }} /> 存为模板
    </button>
  ) : null;

  const empty = !countryEntries.length && !publicEntries.length && !saveAllButton;
  return (
    <div
      ref={rootRef}
      data-testid="template-row"
      style={{
        position: 'relative',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: empty ? 'row' : 'column',
        gap: empty ? 20 : 2,
        padding: `3px ${G.panelPadX}px`,
        borderBottom: '1px solid #f0f0f0',
        background: color.canvas,
      }}
    >
      {renderScopeRow({
        scope: 'country',
        entries: countryEntries,
        visibleCount: visibleCountry,
        probeRef: probeCountryRef,
        rightAction: saveAllButton,
      })}
      {renderScopeRow({
        scope: 'public',
        entries: publicEntries,
        visibleCount: visiblePublic,
        probeRef: probePublicRef,
      })}
    </div>
  );
}
