// ============================================================
// 2026-12-12 F2 报告水银柱 + 零挤压报告浮板 + W49 原生 PPTX 导出与预览测试：
// · 校验静默加入报告（不强制弹出遮挡画布）、按国家自动归组插入、上下换序、套组存取（上限 10）；
// · 校验 buildW49PptxBytes 产出合法 OpenXML ZIP（fflate.unzipSync 解包验 16:9 尺寸、
//   W49 国家封面 XML、图表 PNG 媒体与关系、原生 <a:tbl> 表格 XML 及特殊字符转义）；
// · 校验 F2 竖向双舱水银柱（0 项双舱 → 蓝「+」静默加入并生长出中舱「📄 N」→ 浮卡/横轨切换
//   → 调出修改自动收起 → 底舱「⋯」液态工具扇互斥展开）与 16:9 预览弹窗。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App as AntdApp } from 'antd';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { strFromU8, unzipSync } from 'fflate';
import {
  BRIEFING_DECK_CAP,
  addBriefingSlide,
  buildDeckOutline,
  deleteBriefingDeck,
  getBriefingSnapshot,
  loadBriefingDeck,
  moveBriefingSlide,
  removeBriefingSlide,
  resetBriefingStoreForTest,
  saveBriefingDeck,
  setAutoCountryCover,
  setBriefingOpen,
  startEditingBriefingSlide,
} from '../store';
import { SLIDE_H_EMU, SLIDE_W_EMU, buildW49PptxBytes, buildW49PptxFilename } from '../pptxExport';
import { extractBriefingTableSnapshot, formatBriefingPricePeriod } from '../capture';
import BriefingSidebar from '../BriefingSidebar';
import BriefingEditBanner from '../BriefingEditBanner';
import FloatingQuickMenu from '../../components/FloatingQuickMenu';
import { startAuthSession } from '../../auth/session';
import type { BriefingCaptureKind, BriefingFilterRecipe, BriefingSlide } from '../types';

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC';

const dummyRecipe = (countryCode: string): BriefingFilterRecipe => ({
  countryCode,
  industry: 'phone',
  mains: [],
  viewMode: 'columns',
  columns: { groupBy: 'brand', baselineKey: null, layout: 'placement', placementMode: 'exact', dualCurrency: true },
  mergeView: false,
  priceSubview: 'products',
  platform: null,
  granularity: 'week',
  adaptive: true,
  rangeStart: '202642',
  rangeEnd: '202649',
  currency: 'usd',
  priceTypes: { discounted: true, rrp: false },
  agg: 'avg',
});

const makeSlideInput = (
  countryCode: string,
  countryName: string,
  title: string,
  extra?: Partial<Omit<BriefingSlide, 'id' | 'createdAt' | 'updatedAt'>>,
): Omit<BriefingSlide, 'id' | 'createdAt' | 'updatedAt'> => ({
  countryCode,
  countryName,
  industryLabel: '手机',
  channelLabel: 'Amazon',
  weekLabel: 'W49',
  periodLabel: '2026W49（12-02）',
  currencyLabel: 'USD/本币',
  title,
  footnote: `注：数据来源于${countryName}Amazon电渠 · 2026W49（12-02）`,
  viewTag: '价格摆位 · 精确',
  captureKind: 'chart',
  imageDataUrl: TINY_PNG,
  imageWidth: 1200,
  imageHeight: 620,
  recipe: dummyRecipe(countryCode),
  ...extra,
});

const installStorage = (): void => {
  const w = window as unknown as { localStorage?: Storage };
  if (
    w.localStorage &&
    typeof w.localStorage.setItem === 'function' &&
    (() => {
      try {
        w.localStorage.setItem('__probe', '1');
        w.localStorage.removeItem('__probe');
        return true;
      } catch {
        return false;
      }
    })()
  ) {
    return;
  }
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
};

beforeEach(() => {
  installStorage();
  try {
    localStorage.clear();
  } catch {
    /* ignore */
  }
  resetBriefingStoreForTest();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('briefing store & W49 PPTX 导出引擎', () => {
  it('静默加入报告不自动弹出浮板；按国家自动归组插入，避免重复国家封面页；支持换序、删除与套组上限 10', () => {
    const s1 = addBriefingSlide(makeSlideInput('SA', '沙特', '沙特手机价格监测——价格摆位'));
    expect(getBriefingSnapshot().open).toBe(false);
    expect(getBriefingSnapshot().lastAddedAt).toBeGreaterThan(0);

    const s2 = addBriefingSlide(makeSlideInput('MY', '马来西亚', '马来西亚手机价格监测——价格摆位'));
    const s3 = addBriefingSlide(makeSlideInput('SA', '沙特', '沙特平板价格监测——分品牌走势', { industryLabel: '平板' }));

    // SA 的第 2 页应自动聚拢到 SA 第 1 页之后，MY 在后
    expect(getBriefingSnapshot().slides.map((s) => s.id)).toEqual([s1.id, s3.id, s2.id]);
    const outline = buildDeckOutline(getBriefingSnapshot().slides, true);
    // 2 张国家封面（SA + MY）+ 3 张内容页 = 5 页
    expect(outline.filter((x) => x.kind === 'cover')).toHaveLength(2);
    expect(outline).toHaveLength(5);

    moveBriefingSlide(s3.id, -1);
    expect(getBriefingSnapshot().slides[0].id).toBe(s3.id);

    // 保存套组（含上限 10 校验）
    for (let i = 0; i < BRIEFING_DECK_CAP; i += 1) {
      expect(saveBriefingDeck(`套组-${i + 1}`).ok).toBe(true);
    }
    expect(saveBriefingDeck('套组-11').ok).toBe(false);

    const firstDeckId = getBriefingSnapshot().decks[0].id;
    removeBriefingSlide(s2.id);
    expect(getBriefingSnapshot().slides).toHaveLength(2);
    loadBriefingDeck(firstDeckId);
    expect(getBriefingSnapshot().slides).toHaveLength(3);
    deleteBriefingDeck(firstDeckId);
    expect(getBriefingSnapshot().decks).toHaveLength(BRIEFING_DECK_CAP - 1);
  });

  it('buildW49PptxBytes 产出完整合法 16:9 OpenXML .pptx（含封面、图表 PNG 与原生可编辑表格）', () => {
    addBriefingSlide(
      makeSlideInput('SA', '沙特', '沙特手机价格监测——精确价格摆位 & 对比', {
        captureKind: 'chart_table',
        table: {
          currencyCode: 'USD',
          headers: ['产品', '配置', '指标 (USD)', 'W48 (11-25)', 'W49 (12-02)'],
          rows: [
            ['Huawei Mate X7', '16+512GB', '折后价', '1,466', '1,466'],
            ['Apple iPhone 18 Pro', '12+512GB', '折后价', '1,800', '1,786'],
          ],
          totalRows: 2,
        },
      }),
    );
    addBriefingSlide(makeSlideInput('MY', '马来西亚', '马来西亚手机价格监测——产品组走势'));

    const slides = getBriefingSnapshot().slides;
    expect(buildW49PptxFilename(slides)).toBe('各国家产业价格监测_W49（沙特_马来西亚）.pptx');

    const { bytes, outline } = buildW49PptxBytes(slides, true);
    // SA 封面(1) + SA 图(2) + SA 明细表(3) + MY 封面(4) + MY 图(5) = 5 页
    expect(outline).toHaveLength(5);

    const files = unzipSync(bytes);
    expect(files['[Content_Types].xml']).toBeTruthy();
    expect(files['ppt/presentation.xml']).toBeTruthy();
    expect(files['ppt/slideMasters/slideMaster1.xml']).toBeTruthy();
    expect(files['ppt/slideLayouts/slideLayout1.xml']).toBeTruthy();
    expect(files['ppt/theme/theme1.xml']).toBeTruthy();
    expect(files['ppt/media/image1.png']).toBeTruthy();
    expect(files['ppt/media/image2.png']).toBeTruthy();

    const presXml = strFromU8(files['ppt/presentation.xml']);
    expect(presXml).toContain(`cx="${SLIDE_W_EMU}"`);
    expect(presXml).toContain(`cy="${SLIDE_H_EMU}"`);
    expect(presXml).toContain('type="screen16x9"');

    // Slide 1: SA 国家章节封面（含完整带日期价格周期）
    const slide1 = strFromU8(files['ppt/slides/slide1.xml']);
    expect(slide1).toContain('沙特各产业价格监测');
    expect(slide1).toContain('——数据来自于 Amazon 电渠 2026W49（12-02） 数据');
    expect(slide1).toContain('价格数据（USD/本币）');
    expect(slide1).toContain('sz="3200"');

    // Slide 2: SA 图表页（含 XML & 转义 + 价格周期右上时间标 + 含时间注记 + <p:pic>）
    const slide2 = strFromU8(files['ppt/slides/slide2.xml']);
    expect(slide2).toContain('沙特手机价格监测——精确价格摆位 &amp; 对比');
    expect(slide2).toContain('价格周期：2026W49（12-02）');
    expect(slide2).toContain('<p:pic>');
    expect(slide2).toContain('注：数据来源于沙特Amazon电渠 · 2026W49（12-02）');

    // Slide 3: SA 原生可编辑明细表页（<a:tbl> + 价格周期右上时间标）
    const slide3 = strFromU8(files['ppt/slides/slide3.xml']);
    expect(slide3).toContain('<a:tbl>');
    expect(slide3).toContain('价格周期：2026W49（12-02）');
    expect(slide3).toContain('Huawei Mate X7');
    expect(slide3).toContain('1,466');
    expect(slide3).toContain('Apple iPhone 18 Pro');

    // 区间走势时间口径派生（起止周含日期）
    expect(
      formatBriefingPricePeriod({
        buckets: [
          { id: '202642', xLabel: '10-14', anchorDate: '2026-10-14' },
          { id: '202649', xLabel: '12-02', anchorDate: '2026-12-02' },
        ],
        rangeStart: '202642',
        rangeEnd: '202649',
        granularity: 'week',
        singlePoint: false,
      }),
    ).toBe('2026W42 – 2026W49（10-14 至 12-02）');
    expect(
      formatBriefingPricePeriod({
        buckets: [
          { id: '202642', xLabel: '10-14', anchorDate: '2026-10-14' },
          { id: '202649', xLabel: '12-02', anchorDate: '2026-12-02' },
        ],
        rangeStart: '202642',
        rangeEnd: '202649',
        granularity: 'week',
        singlePoint: true,
      }),
    ).toBe('2026W49（12-02）');
  });

  it('F2 悬浮报告浮板：浮卡/横轨双形态切换、原地改标题、调出修改自动收起与 16:9 预览弹窗', async () => {
    const s = addBriefingSlide(makeSlideInput('SA', '沙特', '沙特手机价格监测——价格摆位'));
    setBriefingOpen(true);
    setAutoCountryCover(true);
    const onReEdit = vi.fn((slide: BriefingSlide) => {
      startEditingBriefingSlide(slide.id, dummyRecipe('SA'));
    });

    render(
      <AntdApp>
        <BriefingSidebar onReEditSlide={onReEdit} />
      </AntdApp>,
    );

    const panel = screen.getByTestId('briefing-sidebar');
    expect(panel.getAttribute('data-layout')).toBe('popover');
    expect(within(panel).getByTestId('briefing-cover-chip').textContent).toContain('沙特各产业价格监测');
    expect(within(panel).getByTestId('briefing-page-summary').textContent).toContain('2 页');

    // 切为底部横向 16:9 胶片轨，再切回浮卡
    fireEvent.click(within(panel).getByTestId('briefing-layout-toggle'));
    expect(screen.getByTestId('briefing-sidebar').getAttribute('data-layout')).toBe('filmstrip');
    fireEvent.click(within(screen.getByTestId('briefing-sidebar')).getByTestId('briefing-layout-toggle'));
    expect(screen.getByTestId('briefing-sidebar').getAttribute('data-layout')).toBe('popover');

    // 原地修改 PPT 页顶标题
    fireEvent.click(within(screen.getByTestId('briefing-sidebar')).getByTestId('briefing-slide-title'));
    const input = await within(screen.getByTestId('briefing-sidebar')).findByTestId('briefing-slide-title-input');
    fireEvent.change(input, { target: { value: '沙特手机高端档位摆位' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);
    await waitFor(() => expect(getBriefingSnapshot().slides[0].title).toBe('沙特手机高端档位摆位'));

    // 打开 16:9 预览弹窗，校验封面与内容页切换
    fireEvent.click(within(screen.getByTestId('briefing-sidebar')).getByTestId('briefing-preview-btn'));
    const modal = await screen.findByTestId('briefing-preview-modal');
    expect(within(modal).getByTestId('briefing-preview-cover').textContent).toContain('沙特各产业价格监测');
    const thumbs = within(modal).getAllByTestId('briefing-preview-thumb');
    expect(thumbs).toHaveLength(2);
    fireEvent.click(thumbs[1]);
    expect(await within(modal).findByTestId('briefing-preview-chart')).toBeTruthy();
    expect(within(modal).getByTestId('briefing-preview-period').textContent).toContain('2026W49（12-02）');

    // 点击「调出修改」自动收起浮板把满宽画布归还用户
    fireEvent.click(within(screen.getByTestId('briefing-sidebar')).getByTestId('briefing-slide-reedit'));
    expect(onReEdit).toHaveBeenCalledTimes(1);
    expect(onReEdit.mock.calls[0][0].id).toBe(s.id);
    expect(screen.queryByTestId('briefing-sidebar')).toBeNull();
  });

  it('F2 竖向双舱水银柱：0 项隐去中舱 → 点蓝「+」静默加入并生长出计数 → 打开浮板与底舱工具扇互斥', () => {
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'server' });
    const onAdd = vi.fn((kind: BriefingCaptureKind) => {
      addBriefingSlide(makeSlideInput('SA', '沙特', `沙特手机-${kind}`, { captureKind: kind }));
    });
    render(
      <AntdApp>
        <BriefingSidebar onReEditSlide={vi.fn()} />
        <FloatingQuickMenu
          fixMode={false}
          onToggleFixMode={vi.fn()}
          onAddReport={onAdd}
          hasDetailTable
        />
      </AntdApp>,
    );

    // 0 项态：只有顶舱蓝「+」和底舱「⋯」，不显示中舱
    expect(screen.getByTestId('floating-quick-menu').getAttribute('data-f2')).toBe('true');
    expect(screen.queryByTestId('report-pillar-open')).toBeNull();
    expect(screen.queryByTestId('briefing-sidebar')).toBeNull();

    // 点蓝「+」一键加入报告：静默脉冲不弹浮板，中舱生长出来显示 1
    fireEvent.click(screen.getByTestId('briefing-collect-btn'));
    expect(onAdd).toHaveBeenCalledWith('chart');
    expect(screen.queryByTestId('briefing-sidebar')).toBeNull();
    expect(screen.getByTestId('report-pillar-count').textContent).toBe('1');

    // 点「图+表」快选芯片
    fireEvent.click(screen.getByTestId('briefing-collect-chart-table'));
    expect(onAdd).toHaveBeenCalledWith('chart_table');
    expect(screen.getByTestId('report-pillar-count').textContent).toBe('2');

    // 点中舱「打开报告」唤出零挤压浮板
    fireEvent.click(screen.getByTestId('report-pillar-open'));
    expect(screen.getByTestId('briefing-sidebar')).toBeTruthy();

    // 点底舱「⋯」展开液态工具扇：自动收起报告浮板避免遮挡
    fireEvent.click(screen.getByTestId('floating-quick-trigger'));
    expect(screen.getByTestId('floating-quick-menu').getAttribute('data-open')).toBe('true');
    expect(screen.queryByTestId('briefing-sidebar')).toBeNull();
  });

  it('BriefingEditBanner 展示修改页号并触发覆盖 / 另存 / 退出回调', () => {
    const s = addBriefingSlide(makeSlideInput('SA', '沙特', '测试标题'));
    const onSave = vi.fn();
    const onSaveAs = vi.fn();
    const onCancel = vi.fn();
    render(
      <BriefingEditBanner
        slide={s}
        slideIndex={2}
        busy={false}
        onSaveOverwrite={onSave}
        onSaveAsNew={onSaveAs}
        onCancel={onCancel}
      />,
    );
    const banner = screen.getByTestId('briefing-edit-banner');
    expect(banner.textContent).toContain('第 2 页');
    expect(banner.textContent).toContain('保存更新回报告');
    fireEvent.click(within(banner).getByTestId('briefing-edit-save'));
    fireEvent.click(within(banner).getByTestId('briefing-edit-save-as'));
    fireEvent.click(within(banner).getByTestId('briefing-edit-cancel'));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSaveAs).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('extractBriefingTableSnapshot 价格摆位单时点快照：含历史回填与当期无价排序，且可无错导出 16:9 PPTX', () => {
    const snap = extractBriefingTableSnapshot({
      groups: [
        {
          id: 'columns-brand|HUAWEI',
          label: '华为',
          mainKey: null,
          series: [
            {
              key: 'hw-miss__8+256gb',
              isOwn: true,
              brand: 'HUAWEI',
              label: 'nova 15',
              skuIds: ['s-miss'],
              color: '#c7000b',
              points: [{ bucketId: '202650', xLabel: '12-09', anchorDate: '2026-12-09', price: null, rrp: null, missing: true, offer: null, url: '', shopName: null }],
            },
            {
              key: 'hw-bf__12+256gb',
              isOwn: true,
              brand: 'HUAWEI',
              label: 'Pura 90s',
              skuIds: ['s-bf'],
              color: '#c7000b',
              points: [{ bucketId: '202650', xLabel: '12-09', anchorDate: '2026-12-09', price: null, rrp: null, missing: true, offer: null, url: '', shopName: null }],
            },
            {
              key: 'hw-top__16+512gb',
              isOwn: true,
              brand: 'HUAWEI',
              label: 'Mate XT',
              skuIds: ['s-top'],
              color: '#c7000b',
              points: [{ bucketId: '202650', xLabel: '12-09', anchorDate: '2026-12-09', price: 2100, rrp: 2500, missing: false, offer: null, url: '', shopName: null }],
            },
          ],
          placementBackfill: {
            'hw-bf__12+256gb': { price: 900, rrp: 1000, weekId: '202648', targetBucketId: '202650' },
          },
        },
      ],
      buckets: [
        { id: '202648', xLabel: '11-25', anchorDate: '2026-11-25' },
        { id: '202650', xLabel: '12-09', anchorDate: '2026-12-09' },
      ],
      currency: 'usd',
      countryCode: 'SA',
      granularity: 'week',
      priceTypes: { discounted: true, rrp: true },
      carrySingleGap: false,
      placementSnapshot: true,
      highlightBucketIds: ['202650'],
    })!;

    expect(snap).toBeDefined();
    expect(snap.headers).toEqual(['产品', '配置', '品牌', '折后价 (USD)', 'RRP (USD)', '折扣率']);
    expect(snap.periodLabel).toBe('2026W50（12-09）');
    expect(snap.rows).toEqual([
      ['Mate XT', '16+512gb', '华为', '2,100', '2,500', '−16.0%'],
      ['Pura 90s', '12+256gb', '华为', '900 (W48)', '1,000', '−10.0%'],
      ['nova 15', '8+256gb', '华为', '当期无价', '—', '—'],
    ]);

    const slide = addBriefingSlide(
      makeSlideInput('SA', '沙特', '沙特手机价格监测——价格摆位明细', {
        captureKind: 'table',
        imageDataUrl: undefined,
        periodLabel: snap.periodLabel,
        table: snap,
      }),
    );
    const { bytes } = buildW49PptxBytes([slide], false);
    const slideXml = strFromU8(unzipSync(bytes)['ppt/slides/slide1.xml']);
    expect(slideXml).toContain('<a:tbl>');
    expect(slideXml).toContain('900 (W48)');
    expect(slideXml).toContain('当期无价');
  });
});
