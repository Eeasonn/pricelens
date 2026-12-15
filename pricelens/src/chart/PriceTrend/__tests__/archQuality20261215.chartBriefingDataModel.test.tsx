// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { strFromU8, unzipSync } from 'fflate';
import { dimProduct } from '../../../data';
import {
  implausiblyLowRow,
  lifecycleDeltaOf,
  minPriceOfRows,
  resetAggregateCaches,
} from '../../../dataModel/aggregate';
import {
  pickCurrentPrice,
  priceBandOf,
  type PricePoint,
} from '../../../dataModel/tierPrice';
import { buildXlsx, downloadXlsx } from '../../../dataModel/xlsx';
import type { Series, SeriesPoint } from '../../../dataModel/types';
import {
  computeYAxis,
  minMaxOf,
  seriesDataBoundsOf,
} from '../helpers';
import { placementDomainOf } from '../columnsModel';
import { buildSmoothPriceSegments } from '../smoothPricePaths';
import ChartHeightResizeBar from '../ChartHeightResizeBar';
import {
  downloadW49Pptx,
  pictureXml,
  textBoxXml,
} from '../../../briefing/pptxExport';
import {
  buildFilterRecipe,
  captureElementToPng,
} from '../../../briefing/capture';
import type { BriefingSlide } from '../../../briefing/types';
import type { FiltersState } from '../../../state/filtersTypes';

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const mkPoint = (bucketId: string, price: number | null, rrp: number | null = null): SeriesPoint => ({
  bucketId,
  xLabel: bucketId,
  anchorDate: '2026-11-04',
  rrp,
  price,
  missing: price == null,
  offer: null,
  url: '',
  shopName: null,
  platform: 'Amazon',
});

describe('2026-12-15 Track B · dataModel 数值安全与索引硬化', () => {
  it('implausiblyLowRow 与 minPriceOfRows 过滤 NaN / ±Infinity / 非正数，绝不污染有限最低价', () => {
    expect(implausiblyLowRow({ price_usd: Number.NaN, price_local: 500 })).toBe(true);
    expect(implausiblyLowRow({ price_usd: Number.POSITIVE_INFINITY, price_local: 500 })).toBe(true);
    expect(implausiblyLowRow({ price_usd: Number.NEGATIVE_INFINITY, price_local: 500 })).toBe(true);
    expect(implausiblyLowRow({ price_usd: 500, price_local: Number.NaN })).toBe(true);
    expect(implausiblyLowRow({ price_usd: 500, price_local: 1800, rrp_usd: Number.POSITIVE_INFINITY })).toBe(false);

    const rows = [
      { id: 'nan', bundle: false, price_usd: Number.NaN, price_local: 100 },
      { id: 'inf', bundle: false, price_usd: Number.POSITIVE_INFINITY, price_local: 100 },
      { id: 'ninf', bundle: false, price_usd: Number.NEGATIVE_INFINITY, price_local: 100 },
      { id: 'zero', bundle: false, price_usd: 0, price_local: 0 },
      { id: 'ok-high', bundle: false, price_usd: 499, price_local: 1899 },
      { id: 'ok-low', bundle: false, price_usd: 429, price_local: 1599 },
    ];
    const hit = minPriceOfRows(rows, (r) => r.price_usd);
    expect(hit).not.toBeNull();
    expect(hit?.row.id).toBe('ok-low');
    expect(hit?.price).toBe(429);

    // priceOf 返回 NaN / +Infinity（即使行内原字段正常）同样被拦截
    const injected = minPriceOfRows(
      [
        { id: 'bad-cb-1', bundle: false, price_usd: 300 },
        { id: 'bad-cb-2', bundle: false, price_usd: 300 },
        { id: 'good-cb', bundle: false, price_usd: 350 },
      ],
      (r) => (r.id === 'bad-cb-1' ? Number.NaN : r.id === 'bad-cb-2' ? Number.POSITIVE_INFINITY : r.price_usd),
    );
    expect(injected?.row.id).toBe('good-cb');
    expect(injected?.price).toBe(350);
  });

  it('pickCurrentPrice 与 priceBandOf 忽略 NaN / ±Infinity，杜绝 +Infinity 拉爆均值误剔全部正常点', () => {
    const pt = (usd: number, local: number | null = null): PricePoint => ({
      usd,
      local,
      sku: 'sku-1',
      channel: 'ch-1',
    });

    const cur = pickCurrentPrice(
      [
        pt(Number.NaN, 1000),
        pt(Number.POSITIVE_INFINITY, 999999),
        pt(Number.NEGATIVE_INFINITY, -10),
        pt(520, 1950),
        pt(500, Number.NaN),
      ],
      '202650',
    );
    expect(cur.usd).toBe(500);
    expect(cur.local).toBeNull();
    expect(cur.points).toBe(2);
    expect(cur.dropped).toEqual([]);

    expect( pickCurrentPrice([pt(Number.NaN), pt(Number.POSITIVE_INFINITY)], '202650') ).toEqual({
      usd: null,
      local: null,
      period: '202650',
      points: 0,
      dropped: [],
    });

    expect(priceBandOf('phone', Number.NaN)).toBeNull();
    expect(priceBandOf('phone', Number.POSITIVE_INFINITY)).toBeNull();
    expect(priceBandOf('phone', Number.NEGATIVE_INFINITY)).toBeNull();
    expect(priceBandOf('phone', -1)).toBeNull();
    expect(priceBandOf('phone', 0)).toBe('<200');
    expect(priceBandOf('phone', 450)).toBe('400-600');
  });

  it('lifecycleDeltaOf 使用 timeRowByWeek 哈希速查并在 resetAggregateCaches 后保持一致', () => {
    const sample = dimProduct.find((p) => p.industry === 'phone');
    expect(sample).toBeDefined();
    const before = lifecycleDeltaOf([sample!.sku_id], sample!.countries[0] ?? 'SA');
    resetAggregateCaches();
    const after = lifecycleDeltaOf([sample!.sku_id], sample!.countries[0] ?? 'SA');
    expect(after).toEqual(before);
  });
});

describe('2026-12-15 Track B · ChartHeightResizeBar 僵尸拖拽与指针捕获防护', () => {
  it('pointerdown → 移动 < 3px → pointerup 后，后续无按键（buttons: 0）pointermove 绝不进入僵尸拖拽', () => {
    const onCommit = vi.fn();
    render(<ChartHeightResizeBar scale={1} onCommit={onCommit} />);
    const bar = screen.getByTestId('chart-height-resize-bar');

    // 微移 1px（< 3px 阈值）即松手
    fireEvent.pointerDown(bar, { pointerId: 11, button: 0, buttons: 1, pointerType: 'mouse', clientY: 100 });
    fireEvent.pointerMove(bar, { pointerId: 11, buttons: 1, pointerType: 'mouse', clientY: 101 });
    fireEvent.pointerUp(bar, { pointerId: 11, buttons: 0, pointerType: 'mouse', clientY: 101 });

    // 之后鼠标无按键滑过大量位移：不应出现延展预览条，也不应提交高度变更
    fireEvent.pointerMove(bar, { pointerId: 11, buttons: 0, pointerType: 'mouse', clientY: 280 });
    expect(screen.queryByTestId('chart-height-expand-preview')).toBeNull();
    expect(onCommit).not.toHaveBeenCalled();

    // 即使外部系统吞掉 pointerup（未派发 pointerup），下一次 buttons: 0 鼠标移动也立即自动收尾退出
    fireEvent.pointerDown(bar, { pointerId: 12, button: 0, buttons: 1, pointerType: 'mouse', clientY: 100 });
    fireEvent.pointerMove(bar, { pointerId: 12, buttons: 0, pointerType: 'mouse', clientY: 260 });
    expect(screen.queryByTestId('chart-height-expand-preview')).toBeNull();
    fireEvent.pointerMove(bar, { pointerId: 12, buttons: 1, pointerType: 'mouse', clientY: 260 });
    expect(screen.queryByTestId('chart-height-expand-preview')).toBeNull();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('过滤异源 pointerId 干扰，且 setPointerCapture / releasePointerCapture 抛错时安全降级', () => {
    const onCommit = vi.fn();
    render(<ChartHeightResizeBar scale={1} onCommit={onCommit} />);
    const bar = screen.getByTestId('chart-height-resize-bar');

    Object.defineProperty(bar, 'setPointerCapture', {
      configurable: true,
      value: () => {
        throw new DOMException('InvalidPointerId', 'NotFoundError');
      },
    });
    Object.defineProperty(bar, 'hasPointerCapture', {
      configurable: true,
      value: () => true,
    });
    Object.defineProperty(bar, 'releasePointerCapture', {
      configurable: true,
      value: () => {
        throw new DOMException('InvalidPointerId', 'NotFoundError');
      },
    });

    fireEvent.pointerDown(bar, { pointerId: 21, button: 0, clientY: 100 });
    // 另一触点 pointerId=99 的移动和抬起不应篡改或提前结束 pointerId=21 的手势
    fireEvent.pointerMove(bar, { pointerId: 99, clientY: 280 });
    expect(screen.queryByTestId('chart-height-expand-preview')).toBeNull();
    fireEvent.pointerUp(bar, { pointerId: 99, clientY: 280 });

    fireEvent.pointerMove(bar, { pointerId: 21, clientY: 250 });
    expect(screen.getByTestId('chart-height-expand-preview')).toBeTruthy();
    expect(() => fireEvent.pointerUp(bar, { pointerId: 21, clientY: 250 })).not.toThrow();
    expect(onCommit).toHaveBeenCalledWith(1.5);
  });
});

describe('2026-12-15 Track B · smoothPricePaths 重合锚点（dx === 0）与 100,000 点栈安全', () => {
  it('buildSmoothPriceSegments 处理 dx === 0 重合锚点时切线有限，SVG path d 绝不含 NaN / Infinity', () => {
    const sameY = buildSmoothPriceSegments([
      { x: 0, y: 100, missing: false },
      { x: 20, y: 120, missing: false },
      { x: 20, y: 120, missing: false },
      { x: 40, y: 140, missing: false },
    ]);
    expect(sameY).toHaveLength(2);
    for (const seg of sameY) {
      expect(seg.d).not.toContain('NaN');
      expect(seg.d).not.toContain('Infinity');
      expect(Number.isFinite(seg.c1.x) && Number.isFinite(seg.c1.y)).toBe(true);
      expect(Number.isFinite(seg.c2.x) && Number.isFinite(seg.c2.y)).toBe(true);
    }

    const diffY = buildSmoothPriceSegments([
      { x: 0, y: 100, missing: false },
      { x: 20, y: 115, missing: false },
      { x: 20, y: 150, missing: false },
      { x: 40, y: 165, missing: false },
    ]);
    expect(diffY).toHaveLength(2);
    for (const seg of diffY) {
      expect(seg.d).not.toContain('NaN');
      expect(seg.d).not.toContain('Infinity');
    }
  });

  it('minMaxOf / computeYAxis / seriesDataBoundsOf / placementDomainOf 处理 100,000 点不栈溢出且自动跳过非有限值', () => {
    const count = 100_000;
    const rawValues = new Array<number>(count);
    const points = new Array<SeriesPoint>(count);
    for (let i = 0; i < count; i++) {
      const v =
        i === 17
          ? Number.NaN
          : i === 42
            ? Number.POSITIVE_INFINITY
            : 200 + (i % 800);
      rawValues[i] = v;
      points[i] = mkPoint(`2026${String(i).padStart(6, '0')}`, v, v + 50);
    }

    const mm = minMaxOf(rawValues);
    expect(mm).toEqual({ min: 200, max: 999 });

    const dom = placementDomainOf(rawValues);
    expect(dom).not.toBeNull();
    expect(Number.isFinite(dom!.min) && Number.isFinite(dom!.max)).toBe(true);

    const series: Series[] = [
      {
        key: 'huge-series',
        isOwn: true,
        brand: 'HUAWEI',
        label: 'HUAWEI Huge 100k',
        skuIds: ['sku-1'],
        color: '#D92626',
        points,
        platform: null,
      },
    ];

    const bounds = seriesDataBoundsOf(series, { discounted: true, rrp: true });
    expect(bounds).toEqual({ dataMin: 200, dataMax: 1049 });

    const yScale = computeYAxis({
      series,
      priceTypes: { discounted: true, rrp: true },
      sliderScale: 1,
    });
    expect(Number.isFinite(yScale.min)).toBe(true);
    expect(Number.isFinite(yScale.max)).toBe(true);
    expect(yScale.max).toBeGreaterThanOrEqual(1049);
    expect(Number.isFinite(yScale.plotHeight)).toBe(true);
  });
});

describe('2026-12-15 Track B · OpenXML（xlsx / pptxExport）与截图资源释放硬化', () => {
  it('buildXlsx 过滤非正/非有限列宽与非法合并区域，保持 OpenXML count 与标签严格合法', () => {
    const bytes = buildXlsx([
      {
        name: '边界校验',
        rows: [
          ['列A', '列B', '列C'],
          [100, 200, 300],
        ],
        widths: [Number.NaN, 18, 0, -5, Number.POSITIVE_INFINITY, 24],
        merges: [
          { s: { r: -1, c: 0 }, e: { r: 0, c: 1 } }, // 负行：剔除
          { s: { r: 1, c: 2 }, e: { r: 1, c: 1 } }, // 终点小于起点：剔除
          { s: { r: Number.NaN, c: 0 }, e: { r: 0, c: 1 } }, // NaN：剔除
          { s: { r: 0.9, c: 0.2 }, e: { r: 0.9, c: 1.8 } }, // 合法浮点：Math.floor → A1:B1
        ],
      },
      {
        name: '全非法列宽',
        rows: [['X']],
        widths: [0, -2, Number.NaN],
        merges: [{ s: { r: 2, c: 2 }, e: { r: 1, c: 1 } }],
      },
    ]);

    const files = unzipSync(bytes);
    const sheet1 = strFromU8(files['xl/worksheets/sheet1.xml']);
    expect(sheet1).toContain('<col min="2" max="2" width="18" customWidth="1"/>');
    expect(sheet1).toContain('<col min="6" max="6" width="24" customWidth="1"/>');
    expect(sheet1).not.toContain('NaN');
    expect(sheet1).not.toContain('Infinity');
    expect(sheet1).not.toContain('width="0"');
    expect(sheet1).not.toContain('width="-5"');
    expect(sheet1).toContain('<mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>');

    const sheet2 = strFromU8(files['xl/worksheets/sheet2.xml']);
    expect(sheet2).not.toContain('<cols>');
    expect(sheet2).not.toContain('<mergeCells');
  });

  it('pptxExport 校验 6 位十六进制颜色、转义 rId 并钳制非有限 EMU 坐标', () => {
    const tb = textBoxXml({
      id: Number.NaN,
      name: 'Title"Box',
      x: Number.NaN,
      y: Number.POSITIVE_INFINITY,
      cx: -500,
      cy: 340000.7,
      paragraphs: [
        { text: '非法色值回退', sizePt: 18, colorHex: 'GGGGGG" bad="1' },
        { text: '合法色值归一', sizePt: Number.NaN, colorHex: '#0070f3' },
      ],
    });
    expect(tb).toContain('id="2"');
    expect(tb).toContain('<a:off x="0" y="0"/>');
    expect(tb).toContain('<a:ext cx="0" cy="340001"/>');
    expect(tb).toContain('<a:srgbClr val="0D0D12"/>');
    expect(tb).toContain('<a:srgbClr val="0070F3"/>');
    expect(tb).not.toContain('bad="1"');
    expect(tb).not.toContain('NaN');
    expect(tb).not.toContain('Infinity');

    const pic = pictureXml({
      id: 3,
      name: 'ChartPic',
      rId: 'rId2" inject="1',
      x: 100.4,
      y: Number.NEGATIVE_INFINITY,
      cx: Number.NaN,
      cy: 500,
    });
    expect(pic).toContain('r:embed="rId2&quot; inject=&quot;1"');
    expect(pic).toContain('<a:off x="100" y="0"/>');
    expect(pic).toContain('<a:ext cx="0" cy="500"/>');
  });

  it('downloadXlsx 与 downloadW49Pptx 在 a.click() 抛错时仍移除 DOM 节点并调度 revokeObjectURL', () => {
    vi.useFakeTimers();
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const createUrlSpy = vi.fn(() => 'blob:mock-download');
    const revokeUrlSpy = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createUrlSpy });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: revokeUrlSpy });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      throw new Error('Blocked by sandbox');
    });

    try {
      expect(() => downloadXlsx([{ name: 'Sheet1', rows: [['A']] }], '导出测试')).toThrow('Blocked by sandbox');
      expect(document.body.querySelectorAll('a[href="blob:mock-download"]').length).toBe(0);
      vi.advanceTimersByTime(1500);
      expect(createUrlSpy).toHaveBeenCalledTimes(1);
      expect(revokeUrlSpy).toHaveBeenCalledWith('blob:mock-download');

      revokeUrlSpy.mockClear();
      const minFilters: FiltersState = {
        countryCode: 'SA',
        industry: 'phone',
        mains: [],
        viewMode: 'columns',
        columns: { groupBy: 'brand', baselineKey: null, layout: 'placement', placementMode: 'exact', dualCurrency: true },
        platform: null,
        granularity: 'week',
        adaptive: false,
        rangeStart: '202642',
        rangeEnd: '202649',
        currency: 'usd',
        priceTypes: { discounted: true, rrp: false },
        agg: 'avg',
      };
      const slide: BriefingSlide = {
        id: 'slide-1',
        countryCode: 'SA',
        countryName: '沙特',
        industryLabel: '手机',
        channelLabel: 'Amazon',
        weekLabel: 'W49',
        currencyLabel: 'USD',
        title: '沙特手机价格监测',
        footnote: '注：数据来源于沙特Amazon电渠',
        viewTag: '价格摆位 · 精确',
        captureKind: 'chart',
        imageDataUrl: TINY_PNG,
        imageWidth: 800,
        imageHeight: 450,
        recipe: buildFilterRecipe(minFilters, false, 'products'),
        createdAt: 1,
        updatedAt: 1,
      };

      expect(() => downloadW49Pptx([slide], false)).toThrow('Blocked by sandbox');
      expect(document.body.querySelectorAll('a[href="blob:mock-download"]').length).toBe(0);
      vi.advanceTimersByTime(4500);
      expect(revokeUrlSpy).toHaveBeenCalledWith('blob:mock-download');
    } finally {
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: origCreate });
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: origRevoke });
    }
  });

  it('captureElementToPng 在字体瞬时拉取失败后不永久污染缓存，且超时后清理 Image 句柄并转义 CDATA', async () => {
    vi.useFakeTimers();

    const origin = window.location.origin && window.location.origin !== 'null' ? window.location.origin : 'http://localhost:3000';
    if (!window.location.origin || window.location.origin === 'null') {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: new URL(`${origin}/`),
      });
    }

    const fakeFontRule = {
      type: 5,
      cssText: `@font-face { font-family: 'Inter Variable'; src: url("${origin}/fonts/inter-var.woff2") format("woff2"); } /* ]]> */`,
    };
    vi.spyOn(document, 'styleSheets', 'get').mockReturnValue([
      {
        href: `${origin}/assets/index.css`,
        cssRules: [fakeFontRule],
      } as unknown as CSSStyleSheet,
    ] as unknown as StyleSheetList);

    let fetchCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      fetchCalls += 1;
      if (fetchCalls === 1) {
        return new Response('Service Unavailable', { status: 503 });
      }
      return new Response(new Uint8Array([0x77, 0x4f, 0x46, 0x32]).buffer, { status: 200 });
    });

    const createdImages: HTMLImageElement[] = [];
    const capturedSrcs: string[] = [];
    const OrigImage = window.Image;
    class MockImage {
      constructor() {
        const img = new OrigImage();
        const origSrcDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
        Object.defineProperty(img, 'src', {
          configurable: true,
          get() {
            return origSrcDesc?.get ? origSrcDesc.get.call(img) : '';
          },
          set(val: string) {
            capturedSrcs.push(val);
            origSrcDesc?.set?.call(img, val);
          },
        });
        createdImages.push(img);
        return img;
      }
    }
    window.Image = MockImage as unknown as typeof Image;

    const root = document.createElement('div');
    Object.defineProperty(root, 'getBoundingClientRect', {
      value: () => ({ x: 0, y: 0, left: 0, top: 0, right: 320, bottom: 180, width: 320, height: 180, toJSON: () => ({}) }),
    });
    document.body.appendChild(root);

    try {
      // 第一次：字体 503 失败 + SVG Image 超时 → 不缓存空字体，且超时清理 img.onload/onerror 并置空 src
      const p1 = captureElementToPng(root, 'Test1');
      await vi.advanceTimersByTimeAsync(4100);
      await p1;
      expect(fetchCalls).toBe(1);
      expect(createdImages[0]?.onload).toBeNull();
      expect(createdImages[0]?.onerror).toBeNull();
      expect(capturedSrcs[capturedSrcs.length - 1]).toBe('');

      // 第二次：由于上次失败未污染缓存，自动重试 fetch 并成功内联字体，且 CDATA 内 ]]> 被安全拆分转义
      const p2 = captureElementToPng(root, 'Test2');
      await vi.advanceTimersByTimeAsync(4100);
      await p2;
      expect(fetchCalls).toBe(2);
      const secondSvgDataUrl = capturedSrcs.find((s) => s.startsWith('data:image/svg+xml') && s.includes('woff2'));
      expect(secondSvgDataUrl).toBeDefined();
      const decodedSvg = decodeURIComponent(secondSvgDataUrl!.split(',')[1]);
      expect(decodedSvg).toContain(']]]]><![CDATA[>');
    } finally {
      window.Image = OrigImage;
      root.remove();
    }
  });
});
