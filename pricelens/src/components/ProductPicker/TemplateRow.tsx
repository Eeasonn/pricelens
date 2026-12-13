// ============================================================
// 模板行（选品浮窗列表态顶部，2026-12-12 T4 + E1 + M2 升级）：
// · T4 双层两行：上行「本国」（浅蓝 2 字胶囊，仅当前国家可见，最多 10 个），
//   下行「公共」（浅灰 2 字胶囊，本产业全国家共享，最多 10 个，按当前国可用度排序并标出可用数）；
// · E1 各自独立原地换行展开：每行按真实槽宽独立折叠，点「+K ▾」仅该行原地换行展开（不遮挡下方组卡）；
// · M2 原地编辑：每个模板芯片含「✎ 编辑」与「🗑 删除」，点 ✎ 回调外层进入原地编辑条。
// ============================================================
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { App, Popconfirm, Tooltip } from 'antd';
import { DeleteOutlined, DownOutlined, EditOutlined, SaveOutlined, UpOutlined } from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import type { MainProduct, PlatformSelection, ProductSelection } from '../../state/filtersTypes';
import { dimChannel } from '../../data';
import { scopeLabels } from '../../dataModel/scope';
import { color, font, selectAccent, selectSoft, selectSoftInk } from '../../theme/tokens';
import BrandDot from '../BrandMark';
import { brandOfModel, configTextOf, modelNameOf } from '../ProductCascader/tree';
import {
  TEMPLATE_SCOPE_CAP,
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

  const [expandedCountry, setExpandedCountry] = useState(false);
  const [expandedPublic, setExpandedPublic] = useState(false);
  const [deleteTargetKey, setDeleteTargetKey] = useState<string | null>(null);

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

  useTopEscClose(deleteTargetKey != null, () => setDeleteTargetKey(null));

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
    measureScope(countryEntries, probeCountryRef.current, saveW + countryCapW, visCountryRef.current, setVisibleCountry, visCountryRef);
    measureScope(publicEntries, probePublicRef.current, publicCapW, visPublicRef.current, setVisiblePublic, visPublicRef);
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
    if (visibleCountry >= countryEntries.length && expandedCountry) setExpandedCountry(false);
  }, [visibleCountry, countryEntries.length, expandedCountry]);

  useEffect(() => {
    if (visiblePublic >= publicEntries.length && expandedPublic) setExpandedPublic(false);
  }, [visiblePublic, publicEntries.length, expandedPublic]);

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
        message.info(`已套用模板「${c.label}」，已跳过 ${platformOnlySkipped} 款当前平台无数据产品`);
      } else if (platformOnlySkipped > 0 && countrySkipped > 0) {
        message.info(`已套用模板「${c.label}」，已跳过 ${platformOnlySkipped} 款当前平台无数据产品、${countrySkipped} 款当前国家无数据产品`);
      } else {
        message.info(`已套用模板「${c.label}」，跳过 ${skipped} 款当前国家无数据产品`);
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

  const renderChip = (entry: ComboWithAvail, scope: ComboScope, keyStr: string): ReactNode => {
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
        : `「${c.label}」· ${scopeText} · 点击加入当前选择（${c.cards.length} 组）：${summary}`;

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
            className="lpl-pk-ghost lpl-pk-del"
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

  const renderScopeRow = ({
    scope,
    entries,
    visibleCount,
    expanded,
    setExpanded,
    probeRef,
    rightAction,
  }: {
    scope: ComboScope;
    entries: readonly ComboWithAvail[];
    visibleCount: number;
    expanded: boolean;
    setExpanded: (fn: (prev: boolean) => boolean) => void;
    probeRef: React.MutableRefObject<HTMLDivElement | null>;
    rightAction?: ReactNode;
  }): ReactNode => {
    const shownCount = Math.min(entries.length, Math.max(0, visibleCount));
    const hasOverflow = entries.length > shownCount;
    const shownEntries = expanded || !hasOverflow ? entries : entries.slice(0, shownCount);
    const isCountry = scope === 'country';
    const isFull = entries.length >= TEMPLATE_SCOPE_CAP;
    const showCap = entries.length >= 8 || expanded;

    // 防止同层级偶发历史同名导致 key 冲突
    const keyCounts = new Map<string, number>();
    const makeKey = (c: StoredCombo): string => {
      const base = `${scope}:${comboIdentity(c)}`;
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
        data-expanded={expanded ? 'true' : undefined}
        style={{
          position: 'relative',
          display: 'flex',
          alignItems: expanded ? 'flex-start' : 'center',
          gap: 8,
          minHeight: 28,
          padding: expanded ? '4px 6px' : '2px 0',
          margin: expanded ? '2px -6px' : 0,
          borderRadius: expanded ? 7 : 0,
          background: expanded ? (isCountry ? '#f5f9ff' : '#f7f8fa') : 'transparent',
          border: expanded ? `1px solid ${isCountry ? '#d6e6ff' : '#e6e6e8'}` : '1px solid transparent',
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
              marginTop: expanded ? 1 : 0,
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
            {isCountry ? '本国' : '公共'}
          </span>
        </Tooltip>

        {/* E1 芯片区：折叠单行，展开原地 2–3 行换行（maxHeight: 112px） */}
        <div
          className={expanded ? 'lpl-tier-scroll' : undefined}
          style={{
            flex: '1 1 0',
            minWidth: 0,
            display: 'flex',
            alignItems: 'center',
            gap: TEMPLATE_CHIP_GAP,
            flexWrap: expanded ? 'wrap' : 'nowrap',
            overflow: expanded ? 'auto' : 'hidden',
            maxHeight: expanded ? 112 : 24,
            minHeight: 22,
          }}
        >
          {entries.length === 0 ? (
            <span style={{ fontSize: 11.5, lineHeight: '22px', color: color.mute }}>暂无</span>
          ) : (
            shownEntries.map((entry) => renderChip(entry, scope, makeKey(entry.combo)))
          )}
        </div>

        {/* 右侧控制槽：容量提示（≥8 或展开时显示）+ E1 独立展开/收起 + 第 1 行保存按钮 */}
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0, marginTop: expanded ? 0 : 0 }}>
          {showCap && (
            <span
              data-testid={isCountry ? 'template-cap-country' : 'template-cap-public'}
              className="tnum"
              title={isFull ? `${isCountry ? '本国' : '公共'}模板已达 ${TEMPLATE_SCOPE_CAP} 个上限` : `已存 ${entries.length} / ${TEMPLATE_SCOPE_CAP} 个`}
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
            <button
              type="button"
              data-testid={isCountry ? 'template-row-toggle-country' : 'template-row-toggle-public'}
              aria-expanded={expanded}
              className="lpl-pk-ghost"
              onClick={() => setExpanded((v) => !v)}
              style={{
                height: 22,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                padding: '0 6px',
                borderRadius: 5,
                border: `1px solid ${expanded ? selectAccent : '#e4e4e7'}`,
                background: expanded ? selectSoft : '#f5f5f6',
                font: 'inherit',
                fontSize: 11,
                fontWeight: 500,
                color: expanded ? selectSoftInk : '#52525b',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              {expanded ? (
                <>收起 <UpOutlined aria-hidden style={{ fontSize: 9 }} /></>
              ) : (
                <>
                  <span className="tnum" style={NUM}>+{entries.length - shownCount}</span>
                  <DownOutlined aria-hidden style={{ fontSize: 9 }} />
                </>
              )}
            </button>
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
      <SaveOutlined aria-hidden style={{ fontSize: 11 }} /> 全部存为模板
    </button>
  ) : null;

  return (
    <div
      ref={rootRef}
      data-testid="template-row"
      style={{
        position: 'relative',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: 3,
        padding: `4px ${G.panelPadX}px`,
        borderBottom: '1px solid #f0f0f0',
        background: color.canvas,
      }}
    >
      {renderScopeRow({
        scope: 'country',
        entries: countryEntries,
        visibleCount: visibleCountry,
        expanded: expandedCountry,
        setExpanded: setExpandedCountry,
        probeRef: probeCountryRef,
        rightAction: saveAllButton,
      })}
      {renderScopeRow({
        scope: 'public',
        entries: publicEntries,
        visibleCount: visiblePublic,
        expanded: expandedPublic,
        setExpanded: setExpandedPublic,
        probeRef: probePublicRef,
      })}
    </div>
  );
}
