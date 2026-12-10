// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type { ReactNode } from 'react';
import { CarryGapToggle } from '../ChartToolRow';
import ChartToolbar from '../ChartToolbar';
import LegendTools from '../LegendTools';
import TrendTables from '../TrendTables';
import PointPanel from '../PointPanel';
import { buildGeom, buildLabelPlan, buildOption, buildPriceSummary } from '../chartModel';
import { computeYAxis, dataBucketRange, enumerateBuckets, GRID } from '../helpers';
import { fixHrefOf } from '../fixMode';
import { selectedProductsOf } from '../selectedProducts';
import { dimProduct } from '../../../data';
import type { Series, SeriesPoint } from '../../../dataModel/types';
import type { FiltersActions, FiltersState, MainProduct, ProductSelection } from '../../../state/filtersTypes';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import { ChartContentProvider, useChartContent } from '../../../state/chartContent';
import { SlotUiProvider, useSlotUi } from '../../../components/ProductPicker/slotUi';
import {
  autoComparesFor,
  remapSelection,
  remapSelectionForCountry,
  selKey,
  withGroupSelections,
  withMain,
} from '../../../state/mainSelection';
import { decodeGroupConfigParam, readUrlOverrides, serializeGroupConfigParam } from '../../../state/urlSync';
import { buildProductTree, referencePriceOf } from '../../../components/ProductCascader/tree';
import { applyRecsToDraft, cardFromDraft, draftOfCard, swapDraftConfig } from '../../../components/ProductPicker/recommend';
import { endChangePatch } from '../../../components/FilterBar/TimeBox';
import PlatformSelect from '../../../components/FilterBar/PlatformSelect';
import ShareViewCapsule from '../../../components/leibox/ShareViewCapsule';
import FloatingQuickMenu from '../../../components/FloatingQuickMenu';
import { startAuthSession } from '../../../auth/session';
import { color } from '../../../theme/tokens';

beforeEach(() => {
  const w = window as unknown as { localStorage?: Storage };
  if (!w.localStorage) {
    const mem = new Map<string, string>();
    const shim: Storage = {
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => void mem.set(k, String(v)),
      removeItem: (k) => void mem.delete(k),
      clear: () => void mem.clear(),
      key: (i) => [...mem.keys()][i] ?? null,
      get length() {
        return mem.size;
      },
    };
    Object.defineProperty(w, 'localStorage', { configurable: true, value: shim });
  }
  window.history.replaceState(null, '', '/');
  sessionStorage.clear();
  try {
    localStorage.clear();
  } catch {
    /* ignore */
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const mkPt = (idx: number, price: number | null, rrp: number | null): SeriesPoint => ({
  bucketId: `20264${idx}`,
  xLabel: `10-0${idx}`,
  anchorDate: `2026-10-0${idx}`,
  price,
  rrp,
  missing: price == null,
  offer: null,
  url: '',
  shopName: 'OZON',
  platform: 'OZON',
});

const mkSeries = (key: string, points: SeriesPoint[], isOwn = true): Series => ({
  key,
  isOwn,
  brand: isOwn ? 'HUAWEI' : 'APPLE',
  label: `${isOwn ? 'HUAWEI' : 'APPLE'} ${key}`,
  skuIds: ['sku-1'],
  color: color.link,
  points,
  platform: null,
  channelBadge: null,
});

describe('2026-12-09 Dashboard / Picker / URL Interaction Audit Regressions', () => {
  it('P1-1: CarryGapToggle disabled state + RRP-only isolated point marker & gap bridge', () => {
    const onToggle = vi.fn();
    render(
      <CarryGapToggle
        active
        disabled
        disabledReason="仅在显示折后价时支持缺周沿用（RRP 参照线不沿用）"
        onToggle={onToggle}
      />,
    );
    const btn = screen.getByTestId('carry-gap-toggle') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute('aria-disabled')).toBe('true');
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(btn.title).toContain('RRP 参照线不沿用');
    fireEvent.click(btn);
    expect(onToggle).not.toHaveBeenCalled();

    // RRP-only isolated point gets 6px circle marker and missing RRP gap gets dashed bridge
    const rrpOnly = { discounted: false, rrp: true };
    const s = mkSeries('rrp-s', [
      mkPt(1, null, 1200),
      mkPt(2, null, null),
      mkPt(3, null, 1180),
      mkPt(4, null, null),
    ]);
    const scale = computeYAxis({ series: [s], priceTypes: rrpOnly, sliderScale: 1 });
    const geom = buildGeom({
      width: 800,
      totalH: 96 + scale.plotHeight + GRID.bottom,
      gridTop: 96,
      series: [s],
      scale,
      currency: 'usd',
    })!;
    const plan = buildLabelPlan({ geom, series: [s], granularity: 'week', priceTypes: rrpOnly, endpointMarks: new Map() });
    const opt = buildOption({ geom, series: [s], priceTypes: rrpOnly, granularity: 'week', labelPlan: plan, gridTop: 96, endpointMarks: new Map() })!;
    const optSeries = opt.series as Array<{ data: Array<{ symbol?: string; symbolSize?: number }>; connectNulls?: boolean }>;
    expect(optSeries.length).toBe(2); // RRP line + 1 RRP gap bridge
    expect(optSeries[0].data[2].symbol).toBe('circle');
    expect(optSeries[0].data[2].symbolSize).toBe(6);
    expect(optSeries[1].connectNulls).toBe(true);
  });

  it('P1-2: 3-way main config switch strips old matrix compares without blacklisting new benchmark items, and manual new card keeps auto=false', () => {
    const ownRows = dimProduct.filter((p) => p.is_own && p.industry === 'phone' && p.countries.includes('RU'));
    const byModel = new Map<string, string[]>();
    for (const r of ownRows) {
      const list = byModel.get(r.model_id) ?? [];
      if (!list.includes(r.romram)) list.push(r.romram);
      byModel.set(r.model_id, list);
    }
    const multiCfgEntry = [...byModel.entries()].find(([m, roms]) => {
      if (roms.length < 2) return false;
      const c0 = autoComparesFor({ id: 'x', main: { modelId: m, romram: roms[0], skuIds: [] }, compares: [], auto: true }, 'RU');
      const c1 = autoComparesFor({ id: 'x', main: { modelId: m, romram: roms[1], skuIds: [] }, compares: [], auto: true }, 'RU');
      return c0.length > 0 && c1.length > 0 && c0.map(selKey).join(',') !== c1.map(selKey).join(',');
    });
    if (multiCfgEntry) {
      const [modelId, [rom0, rom1]] = multiCfgEntry;
      const sel0: ProductSelection = { modelId, romram: rom0, skuIds: [] };
      const sel1: ProductSelection = { modelId, romram: rom1, skuIds: [] };
      const baseCard = withMain({ id: 'g1', main: null, compares: [] }, sel0, 'RU');
      expect(baseCard.auto).toBe(true);
      const expectedNewMatrix = autoComparesFor({ id: 'g1', main: sel1, compares: [], auto: true }, 'RU').map(selKey);

      // 1) List-view inline config switch via withGroupSelections
      const viaList = withGroupSelections(baseCard, [sel1, ...baseCard.compares], 'RU');
      expect(viaList.excluded ?? []).toEqual([]);
      expect(viaList.compareSources).toBeUndefined();
      expect(viaList.compares.map(selKey)).toEqual(expectedNewMatrix);

      // 2) Workspace config switch via draftOfCard -> swapDraftConfig -> applyRecsToDraft -> cardFromDraft
      let draft = draftOfCard(baseCard);
      draft = swapDraftConfig(draft, sel0, sel1, 'RU');
      expect(draft.comps).toEqual([]);
      draft = applyRecsToDraft(
        draft,
        autoComparesFor({ id: 'g1', main: sel1, compares: [], auto: true }, 'RU'),
        new Set(),
      );
      const viaWs = cardFromDraft(baseCard, draft, 'RU', { autoBring: false })!;
      expect(viaWs.excluded ?? []).toEqual([]);
      expect(viaWs.compareSources).toBeUndefined();
      expect(viaWs.compares.map(selKey)).toEqual(expectedNewMatrix);
    }

    // Manual-only new card keeps auto=false
    const anyOwn = ownRows[0];
    const manualCard = cardFromDraft(
      null,
      { main: { modelId: anyOwn.model_id, romram: anyOwn.romram, skuIds: [anyOwn.sku_id] }, comps: [], src: {} },
      'RU',
      { autoBring: false },
    )!;
    expect(manualCard.auto).toBe(false);
  });

  it('P1-3: referencePriceOf respects secondary skuIds, multi-select remap preserves all matching SKUs, and selectedProducts keeps distinct SKU variants', () => {
    const tree = buildProductTree('wearable', 'DE');
    const multiColorNode = tree
      .flatMap((b) => b.series.flatMap((s) => s.models.flatMap((m) => m.romrams)))
      .find((r) => {
        const priced = r.colors.filter((c) => c.latestUsd != null);
        return priced.length >= 2 && priced[0].latestUsd !== priced[1].latestUsd;
      });
    if (multiColorNode) {
      const [c0, c1] = multiColorNode.colors.filter((c) => c.latestUsd != null);
      expect(referencePriceOf(multiColorNode, 'usd', [c0.skuId])).toBeCloseTo(c0.latestUsd!, 5);
      expect(referencePriceOf(multiColorNode, 'usd', [c1.skuId])).toBeCloseTo(c1.latestUsd!, 5);
      expect(referencePriceOf(multiColorNode, 'usd', [c0.skuId, c1.skuId])).toBeCloseTo((c0.latestUsd! + c1.latestUsd!) / 2, 5);

      const remapped = remapSelection(
        { modelId: multiColorNode.modelId, romram: multiColorNode.romram, skuIds: [c0.skuId, c1.skuId] },
        multiColorNode,
        multiColorNode,
      );
      expect(remapped.skuIds).toEqual([c0.skuId, c1.skuId]);

      const countryRemapped = remapSelectionForCountry(
        { modelId: multiColorNode.modelId, romram: multiColorNode.romram, skuIds: [c0.skuId, c1.skuId] },
        'DE',
        'wearable',
      );
      expect(countryRemapped?.skuIds).toEqual([c0.skuId, c1.skuId]);

      const picks = selectedProductsOf([
        {
          id: 'p1',
          main: { modelId: multiColorNode.modelId, romram: multiColorNode.romram, skuIds: [c0.skuId] },
          compares: [{ modelId: multiColorNode.modelId, romram: multiColorNode.romram, skuIds: [c1.skuId] }],
        },
      ]);
      expect(picks).toHaveLength(2);
    }
  });

  it('P1-5: PlatformSelect emits null for country default, TimeBox preserves window span, and coarse->fine setGranularity caps span', () => {
    let latestState: FiltersState | null = null;
    let latestActions: FiltersActions | null = null;
    function Probe(): ReactNode {
      const { state, actions } = useFilters();
      latestState = state;
      latestActions = actions;
      return <PlatformSelect />;
    }
    render(
      <FiltersProvider>
        <ChartContentProvider>
          <Probe />
        </ChartContentProvider>
      </FiltersProvider>,
    );
    act(() => latestActions!.set({ countryCode: 'DE', platform: { platforms: ['MediaMarkt'], shopIds: [], seller: null } }));
    // Switching country DE -> RU restores target scope snapshot (null on first visit = RU default platform)
    act(() => latestActions!.set({ countryCode: 'RU' }));
    expect(latestState!.platform).toBeNull();

    // TimeBox endChangePatch with 4th arg rangeEnd preserves previous window span
    const [dStart, dEnd] = dataBucketRange('week');
    const weekBuckets = enumerateBuckets('week', dStart, dEnd);
    const sIdx = 12;
    const eIdx = 19; // 8-week window (span = 7)
    const targetIdx = 10;
    const patch = endChangePatch(weekBuckets[sIdx].id, weekBuckets, weekBuckets[targetIdx].id, weekBuckets[eIdx].id)!;
    expect(patch.rangeEnd).toBe(weekBuckets[targetIdx].id);
    expect(patch.rangeStart).toBe(weekBuckets[targetIdx - (eIdx - sIdx)].id);

    // Week -> Quarter -> TimeBox anchor pick -> Week caps converted range to 8 weeks instead of 36+ weeks
    act(() => latestActions!.setGranularity('quarter'));
    const [qStart, qEnd] = dataBucketRange('quarter');
    const qBuckets = enumerateBuckets('quarter', qStart, qEnd);
    if (qBuckets.length >= 2) {
      act(() => latestActions!.set({ adaptive: false, rangeStart: qBuckets[0].id, rangeEnd: qBuckets[qBuckets.length - 1].id }));
      act(() => latestActions!.setGranularity('week'));
      const rsIdx = weekBuckets.findIndex((b) => b.id === latestState!.rangeStart);
      const reIdx = weekBuckets.findIndex((b) => b.id === latestState!.rangeEnd);
      expect(reIdx - rsIdx + 1).toBeLessThanOrEqual(8);
    }
  });

  it('P1-7 & P1-9: TrendTables respects per-group highlightBucketIds, RRP-only row gating, carried cell marker, and PointPanel RRP-only summary', () => {
    const ptsOwn = [mkPt(1, 1000, 1200), mkPt(2, null, 1200), mkPt(3, 980, 1200)];
    const ptsCmp = [mkPt(1, 1100, 1300), mkPt(2, 1080, 1300), mkPt(3, 1050, 1300)];
    const buckets = ptsOwn.map((p) => ({ id: p.bucketId, xLabel: p.xLabel, anchorDate: p.anchorDate }));

    // Carried week marker in detail table
    const { unmount } = render(
      <TrendTables
        groups={[
          { id: 'g1', mainKey: 'own', series: [mkSeries('own', ptsOwn, true)], highlightBucketIds: ['202641'] },
          { id: 'g2', mainKey: 'cmp', series: [mkSeries('cmp', ptsCmp, false)], highlightBucketIds: ['202643'] },
        ]}
        buckets={buckets}
        currency="usd"
        granularity="week"
        carrySingleGap
      />,
    );
    expect(document.querySelector('[data-carried-cell="true"]')?.textContent).toContain('(沿用)');
    unmount();

    // RRP-only hides 折后价 & 折扣率 rows in TrendTables and displays RRP cleanly in PointPanel
    const rrpTypes = { discounted: false, rrp: true };
    render(
      <>
        <TrendTables
          groups={[{ id: 'g1', mainKey: 'own', series: [mkSeries('own', ptsOwn, true)] }]}
          buckets={buckets}
          currency="usd"
          granularity="week"
          priceTypes={rrpTypes}
        />
        <PointPanel
          open
          onCollapse={() => {}}
          items={buildPriceSummary([mkSeries('own', ptsOwn, true)], undefined, rrpTypes)}
          currency="usd"
          granularity="week"
          priceTypes={rrpTypes}
        />
      </>,
    );
    expect(screen.queryByText('折后价')).toBeNull();
    expect(screen.queryByText('折扣率')).toBeNull();
    expect(screen.getAllByText('RRP').length).toBeGreaterThanOrEqual(2);
  });

  it('P1-8: ChartToolbar keeps panel selector pills visible when current panel has no visible lines', () => {
    const onSelectPanel = vi.fn();
    render(
      <ChartToolbar
        mode="gear"
        compactLeft
        onYLimit={vi.fn()}
        yRangeScale={null}
        panelOptions={[
          { key: 'c1', label: '面板一' },
          { key: 'c2', label: '面板二' },
        ]}
        activePanelKey="c1"
        onSelectPanel={onSelectPanel}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /设置|显示设置|Y 轴/i }));
    expect(screen.getByText('当前面板暂无可见折线')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '面板二' }));
    expect(onSelectPanel).toHaveBeenCalledWith('c2');
  });

  it('P1-10: ShareViewCapsule strips preview=draft with inline notice, sub=platforms & view=merged & gcfg round-trip cleanly', () => {
    window.history.replaceState(null, '', '/?c=RU&preview=draft&sub=platforms&view=merged');
    render(
      <AntdApp>
        <ShareViewCapsule user="admin" role="admin" viewLabel="RU · 手机" />
      </AntdApp>,
    );
    fireEvent.click(screen.getByTestId('header-share-btn'));
    const input = screen.getByTestId('header-share-url') as HTMLInputElement;
    expect(input.value).not.toContain('preview=draft');
    expect(input.value).toContain('sub=platforms');
    expect(input.value).toContain('view=merged');
    expect(screen.getByTestId('header-share-draft-note').textContent).toContain('已自动指向正式看板');

    // Subview & mergeView initialize from URL
    let subview = '';
    let merged = false;
    function SubProbe(): ReactNode {
      subview = useChartContent().priceSubview;
      merged = useSlotUi().mergeView;
      return null;
    }
    render(
      <FiltersProvider>
        <ChartContentProvider>
          <SlotUiProvider>
            <SubProbe />
          </SlotUiProvider>
        </ChartContentProvider>
      </FiltersProvider>,
    );
    expect(subview).toBe('platforms');
    expect(merged).toBe(true);

    // gcfg encodes and decodes empty-main card + manual compare
    const cmpRow = dimProduct.find((p) => !p.is_own && p.industry === 'phone' && p.countries.includes('RU'))!;
    const customCards: MainProduct[] = [
      {
        id: 'empty-main',
        main: null,
        compares: [{ modelId: cmpRow.model_id, romram: cmpRow.romram, skuIds: [cmpRow.sku_id] }],
        auto: false,
        compareSources: { [`${cmpRow.model_id}|${cmpRow.romram.replace(/\s+/g, '')}`]: 'manual' },
      },
    ];
    const encoded = serializeGroupConfigParam(customCards, 'RU');
    expect(encoded).toBeTruthy();
    const decoded = decodeGroupConfigParam(encoded!, 'RU')!;
    expect(decoded).toHaveLength(1);
    expect(decoded[0].main).toBeNull();
    expect(decoded[0].compares[0].modelId).toBe(cmpRow.model_id);
    window.history.replaceState(null, '', `/?c=RU&gcfg=${encodeURIComponent(encoded!)}`);
    expect(readUrlOverrides().hasGroupConfig).toBe(true);
  });

  it('P1-11 & P1-12 & P2-5: fixHrefOf includes view=table, FloatingQuickMenu hides fix orb for viewer/placement, LegendTools Esc clears hover, and index.css widens 1120px breakpoint', async () => {
    const sku = dimProduct.find((p) => p.is_own && p.industry === 'phone')!;
    const href = fixHrefOf({ skuId: sku.sku_id, platform: 'DNS', bucketId: '202644' }, 'RU', 'week');
    expect(href).toContain('view=table');
    expect(href).toContain('platform=DNS');

    // Viewer role does not see floating-quick-fix orb
    startAuthSession(Date.now(), { user: 'guest', role: 'viewer', mode: 'server' });
    render(
      <AntdApp>
        <FloatingQuickMenu fixMode={false} onToggleFixMode={vi.fn()} />
      </AntdApp>,
    );
    expect(screen.queryByTestId('floating-quick-fix')).toBeNull();
    cleanup();

    // LegendTools clears ghost hover on Esc and on isolate/hide clicks
    const onHover = vi.fn();
    const s1 = mkSeries('s1', [mkPt(1, 900, 1000)]);
    const s2 = mkSeries('s2', [mkPt(1, 950, 1050)], false);
    render(
      <LegendTools
        series={[s1, s2]}
        hiddenKeys={new Set()}
        onSetHidden={vi.fn()}
        onHover={onHover}
      />,
    );
    fireEvent.click(within(screen.getByTestId('legend-tools')).getByRole('button'));
    const rows = screen.getAllByTestId('legend-row');
    fireEvent.mouseEnter(rows[0]);
    expect(onHover).toHaveBeenLastCalledWith('s1', null);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onHover).toHaveBeenLastCalledWith(null, null);

    // P2-5: index.css places .lpl-analysis-main / .lpl-card-body-pad compact padding inside @media (max-width: 1120px)
    const fsMod = (await import(/* @vite-ignore */ 'node:fs' as string)) as {
      readFileSync(p: string, enc: 'utf8'): string;
    };
    const cwd = (globalThis as { process?: { cwd(): string } }).process?.cwd() ?? '.';
    const css = fsMod.readFileSync(`${cwd}/src/index.css`, 'utf8');
    const media1120 = css.slice(css.indexOf('@media (max-width: 1120px)'), css.indexOf('@media (max-width: 900px)'));
    expect(media1120).toContain('.lpl-analysis-main');
    expect(media1120).toContain('.lpl-card-body-pad');
  });
});
