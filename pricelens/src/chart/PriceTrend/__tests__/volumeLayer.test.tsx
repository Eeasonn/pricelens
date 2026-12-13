// ============================================================
// 第196轮整改5（Eason 领导要求）：量层测试。
// Chart：量层开启 = 价格绘图区下方量带（柱|面积两模式）+ 右侧量轴三档刻度
// （vMax / vMax/2 / 0，随量层缩放）；柱视觉常量与量价页 VolumeBars 同源
// （柱宽 0.62×列宽、rx=1、α0.18/悬停 0.38）；量层关闭 = 不渲染。
// ChartToolbar：大促档期左侧「量」开关（默认关）+ 开启后同组 柱|面积 Segmented。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { waitForGeom } from './chartTestUtils';
import { lastSetOption } from './echartsStub';
import { buildVolumeMarks, VOL_MARK_H, volumeBarHeightOf } from '../chartModel';
import Chart from '../Chart';
import ChartToolbar from '../ChartToolbar';
import { niceCeil } from '../../../dataModel/volume';
import { volumeBandMaxOf } from '../rangeRuler';
import type { Series } from '../../../dataModel/types';

vi.mock('echarts/core', async () => await import('./echartsStub'));
vi.mock('echarts/charts', () => ({ LineChart: class {}, ScatterChart: class {} }));
vi.mock('echarts/components', () => ({ GridComponent: class {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: class {} }));

class ResizeObserverStub {
  cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
  }
  observe(el: Element): void {
    setTimeout(() => this.cb([{ target: el, contentRect: { width: 900 } } as ResizeObserverEntry], this as unknown as ResizeObserver), 0);
  }
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
}

const OWN = 'OWN__12GB';
const series: Series[] = [
  {
    key: OWN,
    isOwn: true,
    brand: 'HUAWEI',
    label: 'HUAWEI Mate 70 12GB',
    skuIds: ['sku-1'],
    color: '#c7000b',
    points: [1000, 990, 980, 970, 960].map((p, i) => ({
      bucketId: `2026${20 + i}`,
      xLabel: '05-06',
      anchorDate: '2026-05-06',
      rrp: p + 100,
      price: p,
      missing: false,
      offer: null,
      url: '',
      shopName: null,
    })),
    platform: null,
    channelBadge: null,
  },
];

const baseProps = {
  series,
  granularity: 'week' as const,
  currency: 'usd' as const,
  priceTypes: { discounted: true, rrp: false },
  gridLeft: 60,
  gridTop: 36,
  showXLabels: true,
  tipMode: 'wow' as const,
  // 2026-11-28 起 Chart 缺省线形 = 平滑（线体由 SVG 层绘制、ECharts 主线透明）；
  // 本文件的 svg 计数与「喂给 ECharts 的线体 opacity」断言都是阶梯线形口径，显式固定
  lineShape: 'step' as const,
};

const VOLUMES: (number | null)[] = [5200, 4800, null, 6100, 3900];


beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe('第196轮整改5：量层（价格绘图区下方 + 右轴）', () => {
  it('柱模式：非空销量逐桶出柱（rx=1），null 桶不出柱', async () => {
    const { container } = render(<Chart {...baseProps} volumeOn volumes={VOLUMES} volumeHeight={120} volumeColor="#c7000b" /> as ReactElement);
    await waitForGeom(container);
    const rects = container.querySelectorAll('svg rect');
    // 非 null 销量 = 4 桶 → 4 柱；null 桶不出柱
    expect(rects.length).toBe(VOLUMES.filter((v) => v != null).length);
    // VolumeBars 同款视觉常量：rx = 1
    for (const r of rects) expect(r.getAttribute('rx')).toBe('1');
    // 柱宽 = 0.62 × 列宽（列宽 = plotWidth/n，量层开启时 gridRight = 56）
    const colW = (900 - 60 - 56) / 5;
    expect(Number(rects[0].getAttribute('width'))).toBeCloseTo(0.62 * colW, 5);
  });

  it('右轴三档刻度随量层缩放（vMax=volumeBandMaxOf(max) 细档取整、vMax/2、0），仅量层开启出现', async () => {
    // 2026-11-06 Eason 拍板「收紧」：量带上限改细档取整（原 niceCeil 会把 4,582 取到 10,000）
    const vMax = volumeBandMaxOf(Math.max(...VOLUMES.filter((v): v is number => v != null)));
    const { container } = render(<Chart {...baseProps} volumeOn volumes={VOLUMES} volumeHeight={120} /> as ReactElement);
    await waitForGeom(container);
    expect(screen.getByText(vMax.toLocaleString('en-US'))).toBeTruthy();
    expect(screen.getByText(Math.round(vMax / 2).toLocaleString('en-US'))).toBeTruthy();
    expect(screen.getByText('0')).toBeTruthy();
    // 右轴线存在（量轴 hairline）
    const wrapper = container.firstElementChild as HTMLElement;
    const axisLines = Array.from(wrapper.querySelectorAll('div[style]')).filter((d) => (d as HTMLElement).style.height === '120px' && (d as HTMLElement).style.width === '1px');
    expect(axisLines.length).toBeGreaterThanOrEqual(1);
    // 关闭量层 = 刻度全消失
    cleanup();
    const { container: c2 } = render(<Chart {...baseProps} volumes={VOLUMES} /> as ReactElement);
    await waitForGeom(c2);
    expect(screen.queryByText(vMax.toLocaleString('en-US'))).toBeNull();
  });

  it('面积模式：平滑曲线 + 纵向渐变填充（无描边线），不出柱 rect', async () => {
    const { container } = render(<Chart {...baseProps} volumeOn volumeMode="area" volumes={VOLUMES} volumeHeight={120} /> as ReactElement);
    await waitForGeom(container);
    expect(container.querySelectorAll('svg rect').length).toBe(0);
    const path = container.querySelector('svg path');
    expect(path).toBeTruthy();
    // 无边界描边线：stroke = none
    expect(path!.getAttribute('stroke')).toBe('none');
    // 渐变填充（2026-11-05 Eason：从下往上渐变色）= url(#id)，且 defs 里有两档 stop
    const fill = path!.getAttribute('fill') ?? '';
    expect(fill).toMatch(/^url\(#.+\)$/);
    const gradId = fill.slice(5, -1);
    const grad = container.querySelector(`linearGradient[id="${gradId}"]`);
    expect(grad).toBeTruthy();
    const stops = grad!.querySelectorAll('stop');
    expect(stops.length).toBe(2);
    // 2026-11-05 复检五件套①：再淡 50%（0.34/0.04 → 0.17/0.02）
    expect(stops[0].getAttribute('stop-color')).toMatch(/, 0\.17\)$/);
    expect(stops[1].getAttribute('stop-color')).toMatch(/, 0\.02\)$/);
    // 路径语法良构（含平滑 C 段）：按命令收敛坐标数（M/L=2、C=6、Z=0）
    // ——旧实现拼出「M x y volBase L …」奇数序列，M 吞掉后续 x 当配对值整条画出界
    const d = path!.getAttribute('d') ?? '';
    expect(d).not.toBe('');
    expect(d).toContain('C'); // 平滑（2026-11-05 Eason）
    const arity: Record<string, number> = { M: 2, L: 2, C: 6, Z: 0 };
    const segs = d.match(/[MLCZ][^MLCZ]*/g) ?? [];
    expect(segs.length).toBeGreaterThan(0);
    for (const seg of segs) {
      const cmd = seg[0];
      const nums = seg.slice(1).trim().split(/[\s,]+/).filter(Boolean).map(Number);
      expect(nums.length).toBe(arity[cmd]);
      expect(nums.every((n) => Number.isFinite(n))).toBe(true);
    }
    // 起点落基线、闭合回基线（面积底边完整）
    expect(d.trim().startsWith('M')).toBe(true);
    expect(d.trim().endsWith('Z')).toBe(true);
  });

  it('量层开启时 canvas 网格让出量带（grid.bottom 增大）→ 时间标签下移，量带无分界线', async () => {
    // x 轴线隐藏由 buildOption bottomExtra 承担；此处验证 DOM 侧量带区域无分界横线：
    // 量带区间内（plotBottom ~ plotBottom+volBandH）不存在横贯线元素
    const { container } = render(<Chart {...baseProps} volumeOn volumes={VOLUMES} volumeHeight={120} /> as ReactElement);
    await waitForGeom(container);
    const wrapper = container.firstElementChild as HTMLElement;
    // 量带 = plotTop + plotHeight 起；全图层中不应有 height=1 的横线落在量带内
    const hrules = Array.from(wrapper.querySelectorAll('div[style]')).filter((d) => {
      const st = (d as HTMLElement).style;
      return st.height === '1px' && Number(st.width.replace('px', '')) > 100;
    });
    for (const d of hrules) {
      const top = Number((d as HTMLElement).style.top.replace('px', ''));
      // 绘图区内横向虚线（悬停十字等）不在量带（> 460）内
      expect(top).toBeLessThan(36 + 448);
    }
  });
});

describe('⋯ 菜单分组（2026-12-01 C1-2/3）：「量」与多平台对比收进 ⋯；分 图层 / 标注 / 视图 三组，每项图标 + 悬停说明', () => {
  const toolbarBase = {
    mode: 'actions' as const,
    currency: 'usd' as const,
    onPromoBandsOn: vi.fn(),
    onOffersOn: vi.fn(),
  };
  const moreButton = (): HTMLElement => screen.getByRole('button', { name: '更多显示选项' });

  beforeEach(() => {
    toolbarBase.onPromoBandsOn.mockClear();
    toolbarBase.onOffersOn.mockClear();
  });

  it('主屏不再有「量」组框；⋯ 打开后三组按序、常用项在组首位；量默认关，点击开启回调 true', () => {
    const onVolumeOn = vi.fn();
    const onOpenPlatformCompare = vi.fn();
    render(
      <ChartToolbar
        {...toolbarBase}
        volumeOn={false}
        onVolumeOn={onVolumeOn}
        marginOn={false}
        onMarginOn={vi.fn()}
        carryGapOn={false}
        onCarryGapOn={vi.fn()}
        labelMode="compact"
        onLabelMode={vi.fn()}
        onChangeThreshold={vi.fn()}
        changeThreshold={null}
        onOpenPlatformCompare={onOpenPlatformCompare}
      /> as ReactElement,
    );
    for (const text of ['量', '大促档期', '促销权益', '销毛率', '多平台对比 →']) {
      expect(screen.queryByText(text)).toBeNull();
    }
    // 2026-12-09 Eason：缺周沿用已外置主屏
    expect(screen.getByTestId('carry-gap-toggle')).toBeTruthy();
    const moreTitle = moreButton().getAttribute('title')!;
    expect(moreTitle.startsWith('量 / 大促档期')).toBe(true);
    expect(moreTitle).not.toContain('缺周沿用');
    expect(moreTitle).toContain('多平台对比');
    // 销毛率 1.0 默认关（marginOn={false}）= 默认态无蓝点
    expect(moreButton().querySelector('i[aria-hidden]')).toBeNull();
    fireEvent.click(moreButton());
    const groups = screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'));
    expect(groups).toEqual(['图层', '标注', '视图']);
    const layer = screen.getByRole('group', { name: '图层' });
    expect(layer.querySelector('label')!.textContent).toBe('量'); // 常用项在组首位
    expect(layer.textContent).not.toContain('缺周沿用');
    expect(screen.getByRole('group', { name: '视图' }).textContent).toContain('多平台对比 →');
    // 第十轮精简：去掉装饰图标、定宽 224（不再为每项塞 svg 图标列）
    expect(screen.getByTestId('chart-more-menu').style.width).toBe('224px');
    expect(layer.querySelectorAll('.lpl-more-item svg').length).toBe(0);
    fireEvent.click(screen.getByText('量'));
    expect(onVolumeOn).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByText('大促档期'));
    expect(toolbarBase.onPromoBandsOn).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByText('多平台对比 →'));
    expect(onOpenPlatformCompare).toHaveBeenCalled();
  });

  it('量开启 = 离开默认值 → ⋯ 蓝点；量层形态「柱|面积」切换已退役', () => {
    render(<ChartToolbar {...toolbarBase} volumeOn onVolumeOn={vi.fn()} volumeMode="bar" onVolumeMode={vi.fn()} /> as ReactElement);
    expect(moreButton().querySelector('i[aria-hidden]')).toBeTruthy();
    fireEvent.click(moreButton());
    expect(screen.getByText('量')).toBeTruthy();
    expect(screen.queryByText('面积')).toBeNull();
  });

  it('只传大促档期/促销权益回调 → ⋯ 只有「图层」组两项；默认态无蓝点', () => {
    render(<ChartToolbar {...toolbarBase} /> as ReactElement);
    expect(moreButton().getAttribute('title')).toBe('大促档期 / 促销权益');
    expect(moreButton().querySelector('i[aria-hidden]')).toBeNull();
    fireEvent.click(moreButton());
    expect(screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual(['图层']);
    fireEvent.click(screen.getByText('促销权益'));
    expect(toolbarBase.onOffersOn).toHaveBeenCalledWith(true);
  });

  it('大促档期 / 促销权益 / 销毛率 任一开启 → ⋯ 按钮蓝点；外置缺周沿用开启仅自身激活，不触发 ⋯ 蓝点', () => {
    render(<ChartToolbar {...toolbarBase} promoBandsOn /> as ReactElement);
    expect(moreButton().querySelector('i[aria-hidden]')).toBeTruthy();
    cleanup();
    render(<ChartToolbar {...toolbarBase} offersOn /> as ReactElement);
    expect(moreButton().querySelector('i[aria-hidden]')).toBeTruthy();
    cleanup();
    render(<ChartToolbar {...toolbarBase} carryGapOn onCarryGapOn={vi.fn()} /> as ReactElement);
    expect(screen.getByTestId('carry-gap-toggle').getAttribute('aria-pressed')).toBe('true');
    expect(moreButton().querySelector('i[aria-hidden]')).toBeNull();
    cleanup();
    render(<ChartToolbar {...toolbarBase} marginOn onMarginOn={vi.fn()} /> as ReactElement);
    expect(moreButton().querySelector('i[aria-hidden]')).toBeTruthy();
  });

  it('只传量回调 → ⋯ 按钮出现，里面只有「量」', () => {
    render(<ChartToolbar mode="actions" volumeOn={false} onVolumeOn={vi.fn()} /> as ReactElement);
    expect(screen.queryByText('量')).toBeNull();
    fireEvent.click(moreButton());
    expect(screen.getByText('量')).toBeTruthy();
  });
});


// ---------------- 2026-11-05 复检五件套 ----------------
describe('量层五件套（归属药丸 / 悬停小卡 / 三点标注 / 联动高亮）', () => {
  const COMP = 'COMP__12GB';
  const mkPts = (prices: number[]) =>
    prices.map((p, i) => ({
      bucketId: `2026${20 + i}`,
      xLabel: `06-0${i + 1}`,
      anchorDate: '2026-06-01',
      rrp: p + 100,
      price: p,
      missing: false,
      offer: null,
      url: '',
      shopName: null,
    }));
  const twoSeries: Series[] = [
    { ...series[0], points: mkPts([1000, 990, 980, 970, 960]) },
    { ...series[0], key: COMP, isOwn: false, brand: 'APPLE', label: 'APPLE iPhone 17 128GB', color: '#1d1d1f', points: mkPts([1100, 1080, 1060, 1040, 1020]) },
  ];
  const OWNER = { key: OWN, brand: 'HUAWEI', text: 'Mate 70 12' };
  const GRID_LEFT = 200;
  const ZONE_W = 188;
  const BAND_H = 120;
  const DISTINCT: (number | null)[] = [5200, 3000, null, 6100, 4000]; // 最高 idx3 / 最低 idx1 / 最新 idx4
  const props = {
    ...baseProps,
    series: twoSeries,
    gridLeft: GRID_LEFT,
    nameZoneWidth: ZONE_W,
    volumeOn: true,
    volumes: DISTINCT,
    volumeHeight: BAND_H,
    volumeColor: '#c7000b',
    volumeOwner: OWNER,
  };
  const plotWidth = 900 - GRID_LEFT - 56;
  const colX = (i: number): number => GRID_LEFT + (plotWidth / 5) * (i + 0.5);
  const layerOf = (c: HTMLElement): HTMLElement => c.querySelector('[data-testid="volume-hover-layer"]') as HTMLElement;
  const px = (v: string): number => Number(v.replace('px', ''));
  /** 喂给 ECharts 的各系列折线 opacity（按 color 区分我司/对比；仅看主价线 z=12） */
  const lineOpacity = (lineColor: string): number | undefined => {
    const opt = lastSetOption() as { series: { z?: number; lineStyle?: { color?: string; opacity?: number } }[] };
    return opt.series.find((x) => x.z === 12 && x.lineStyle?.color === lineColor)?.lineStyle?.opacity;
  };

  it('②归属药丸：量带左缘（绘图区外、名称带同列）显示主品名；无量数据 / 关量层不渲染', async () => {
    const { container } = render(<Chart {...props} /> as ReactElement);
    await waitForGeom(container);
    const pill = screen.getByLabelText('销量归属：Mate 70 12');
    expect(pill.textContent).toContain('Mate 70 12');
    const layer = layerOf(container);
    expect(px(pill.style.left)).toBe(GRID_LEFT - ZONE_W + 4); // 与名称带药丸同一 x
    // 量带内垂直居中（定位锚 = 量带中线，不依赖药丸高）
    expect(px(pill.style.top)).toBe(px(layer.style.top) + BAND_H / 2);
    expect(pill.style.transform).toBe('translateY(-50%)');
    // 圆角与名称带药丸一致；内边距 = V4 收紧口径 3px 9px（2026-11-17，与名称带 3px 8px 有意区分）
    const namePill = screen.getByRole('button', { name: 'Mate 70 12' });
    expect(pill.style.padding).toBe('3px 9px');
    expect(pill.style.borderRadius).toBe(namePill.style.borderRadius);
    expect(pill.style.gap).toBe(namePill.style.gap);
    // 名称行 span（2026-11-17 起归属药丸支持两行：行1 = 色点+名称、行2 = 型号纯文字）
    const text = pill.querySelector('[data-testid="volume-owner-name"]') as HTMLElement;
    const nameText = namePill.querySelector('[data-testid="name-pill-text"]') as HTMLElement;
    expect(text.textContent).toBe('Mate 70 12');
    expect(text.style.fontSize).toBe('11px');
    expect(text.style.fontSize).toBe(nameText.style.fontSize);
    expect(text.style.lineHeight).toBe(nameText.style.lineHeight);
    expect(text.style.whiteSpace).toBe('nowrap');
    expect(pill.style.maxWidth).toBe('');
    // 2026-11-28 代际返修②：名称药丸文本在药丸盒 maxWidth 内截断（共享 NAME_PILL_TEXT
    // 样式常量）——归属药丸同语言，全名留 title/悬停卡
    expect(text.style.textOverflow).toBe('ellipsis');
    expect(text.style.overflow).toBe('hidden');
    cleanup();
    const { container: c2 } = render(<Chart {...props} volumes={[null, null, null, null, null]} /> as ReactElement);
    await waitForGeom(c2);
    expect(screen.queryByLabelText(/销量归属/)).toBeNull();
    expect(layerOf(c2)).toBeNull();
    cleanup();
    const { container: c3 } = render(<Chart {...props} volumeOn={false} /> as ReactElement);
    await waitForGeom(c3);
    expect(screen.queryByLabelText(/销量归属/)).toBeNull();
  });

  it('③悬停量带：捕获层只占量带；出单行「销量 N 台」（无日期、无产品行）+ 该桶竖线；离开恢复', async () => {
    const { container } = render(<Chart {...props} /> as ReactElement);
    await waitForGeom(container);
    const layer = layerOf(container);
    // 只占量带：高度 = 量带高，顶 = 价格绘图区底缘（36 + plotHeight），不覆盖价格区
    expect(px(layer.style.height)).toBe(BAND_H);
    expect(px(layer.style.top)).toBeGreaterThan(baseProps.gridTop);
    expect(screen.queryByTestId('volume-hover-card')).toBeNull();
    fireEvent.mouseMove(layer, { clientX: colX(3), clientY: px(layer.style.top) + 10 });
    const card = screen.getByTestId('volume-hover-card');
    expect(card.textContent).toBe('销量 6,100 台');
    expect(px(card.style.height)).toBe(30); // 与销毛卡同高（单行语言）
    const rule = screen.getByTestId('volume-hover-rule');
    expect(px(rule.style.height)).toBe(BAND_H);
    expect(Math.abs(px(rule.style.left) - colX(3))).toBeLessThanOrEqual(1);
    // 缺量桶：明说无值，不造 0
    fireEvent.mouseMove(layer, { clientX: colX(2), clientY: px(layer.style.top) + 10 });
    expect(screen.getByTestId('volume-hover-card').textContent).toBe('销量 —');
    fireEvent.mouseLeave(layer);
    expect(screen.queryByTestId('volume-hover-card')).toBeNull();
    expect(screen.queryByTestId('volume-hover-rule')).toBeNull();
  });

  it('③悬停价格区不触发量值小卡（不劫持价格悬停）；价格浮层照常', async () => {
    const { container } = render(<Chart {...props} /> as ReactElement);
    await waitForGeom(container);
    fireEvent.mouseMove(container.firstElementChild as Element, { clientX: colX(1), clientY: 120 });
    expect(screen.queryByTestId('volume-hover-card')).toBeNull();
    expect(screen.getByText('周环比')).toBeTruthy();
    expect(lineOpacity('#1d1d1f')).toBeUndefined(); // 价格区悬停不触发量带联动降淡
  });

  it('④常驻标注（≤8 柱全标）：柱|面积两模式都标，随量开关出现/消失，无量数据不标', async () => {
    for (const mode of ['bar', 'area'] as const) {
      const { container } = render(<Chart {...props} volumeMode={mode} /> as ReactElement);
      await waitForGeom(container);
      // 2026-11-10 审计修：4 根有效柱 ≤ 8 → 全部标注（不再是 5 柱只标 3 根的「渲染遗漏」观感）；
      // 2026-11-18 审计 P2-13：文案改 en-US 逗号千分位（与量轴刻度/悬停量卡同源；
      // fmtInt 的空格千分位是价格侧惯例，同图混排退役）
      expect(screen.getByTestId('volume-mark-max').textContent).toBe('6,100');
      expect(screen.getByTestId('volume-mark-min').textContent).toBe('3,000');
      expect(screen.getByTestId('volume-mark-latest').textContent).toBe('4,000');
      expect(screen.getByTestId('volume-mark-idx-0').textContent).toBe('5,200'); // 普通柱也带数
      // 去框：纯数字文本（品牌色 / 10px / 等宽数字），无底色无边框
      for (const kind of ['max', 'min', 'latest']) {
        const mark = screen.getByTestId(`volume-mark-${kind}`);
        expect(mark.style.fontSize).toBe('10px');
        expect(mark.style.fontVariantNumeric).toBe('tabular-nums');
        expect(mark.style.color).toBe('rgb(199, 0, 11)');
        expect(mark.style.background).toBe('');
        expect(mark.style.border).toBe('');
        expect(mark.style.borderRadius).toBe('');
      }
      cleanup();
    }
    const { container: off } = render(<Chart {...props} volumeOn={false} /> as ReactElement);
    await waitForGeom(off);
    expect(screen.queryByTestId('volume-mark-max')).toBeNull();
    cleanup();
    const { container: empty } = render(<Chart {...props} volumes={[null, null, null, null, null]} /> as ReactElement);
    await waitForGeom(empty);
    expect(screen.queryByTestId('volume-mark-max')).toBeNull();
  });

  it('④标注位置与避让（buildVolumeMarks）：≤8 柱全标、最高在上/最低在下/最新看来向，同桶只一枚，不出带不越右缘不互压', () => {
    const base = { vMax: niceCeil(6100), plotLeft: 100, plotWidth: 500, n: 5, bandTop: 400, bandH: 120 };
    const marks = buildVolumeMarks({ ...base, values: DISTINCT });
    const of = (k: string) => marks.find((m) => m.kind === k)!;
    const pointY = (v: number): number => base.bandTop + base.bandH - volumeBarHeightOf(v, base.vMax, base.bandH);
    expect(marks.length).toBe(4); // 4 根有效柱 ≤ 8 → 全标（2026-11-10 审计修：规则统一）
    expect(of('max').y + VOL_MARK_H).toBeLessThanOrEqual(pointY(6100));
    expect(of('min').y).toBeGreaterThanOrEqual(pointY(3000));
    expect(of('latest').y).toBeGreaterThanOrEqual(pointY(4000)); // 4000 < 前值 6100 → 回落标下方
    // 普通柱贴自己柱顶上方（plain = 非极值桶，全标模式新增；此处 idx0=5200 非三点极值）
    expect(of('plain').idx).toBe(0);
    expect(of('plain').y + VOL_MARK_H).toBeLessThanOrEqual(pointY(5200));
    // 来向反过来：最新较前值上升 → 标上方
    const rising = buildVolumeMarks({ ...base, values: [5200, 3000, 3500, 4000, 4500] }).find((m) => m.idx === 4)!;
    expect(rising.kind).toBe('latest');
    expect(rising.y + VOL_MARK_H).toBeLessThanOrEqual(pointY(4500));
    // 同桶身兼最低+最新 → 只一枚（该桶保留最低位）；全标下其余柱照标
    const merged = buildVolumeMarks({ ...base, values: [5200, 4800, null, 6100, 3900] });
    expect(merged.map((m) => m.text)).toEqual(['5,200', '4,800', '6,100', '3,900']); // 2026-11-18 P2-13：en-US 逗号千分位
    // 只一个有值桶 → 一枚；全空 → 不标
    expect(buildVolumeMarks({ ...base, values: [null, 2000, null, null, null] }).length).toBe(1);
    expect(buildVolumeMarks({ ...base, values: [null, null, null, null, null] })).toEqual([]);
    // >8 柱回落三点规则（极值 + 最新，窄窗口不堆数字）——规则一致执行的另一半
    const nine = [5200, 3000, 3500, 4000, 4500, 4300, 4600, 4100, 4400];
    const many = buildVolumeMarks({ ...base, n: 9, values: nine });
    expect(many.length).toBe(3);
    expect(many.map((m) => m.kind).sort()).toEqual(['latest', 'max', 'min']);
    // 全标 + 相邻近值（列宽 ≥ 标签宽的真实面板）：盒互不相交、不出带、不越右缘
    const tight = { ...base, plotWidth: 500, n: 5, bandH: 120 };
    const crowded = buildVolumeMarks({ ...tight, values: [6000, 6100, 5900, 6050, 5950] });
    expect(crowded.length).toBe(5);
    for (const m of crowded) {
      expect(m.y).toBeGreaterThanOrEqual(tight.bandTop);
      expect(m.y + m.h).toBeLessThanOrEqual(tight.bandTop + tight.bandH);
      expect(m.x + m.w).toBeLessThanOrEqual(tight.plotLeft + tight.plotWidth);
      expect(m.x).toBeGreaterThanOrEqual(tight.plotLeft);
    }
    for (const a of crowded) {
      for (const b of crowded) {
        if (a.idx >= b.idx) continue;
        const xHit = a.x < b.x + b.w && b.x < a.x + a.w;
        const yHit = a.y < b.y + b.h && b.y < a.y + a.h;
        expect(xHit && yHit).toBe(false);
      }
    }
  });

  it('④b窄图 + 最矮量带：销量标注不出带、不互压——放不下的不画，不再各自钳回带底叠成一团（2026-12-04 审计 A-14）', () => {
    const boxesApart = (marks: ReturnType<typeof buildVolumeMarks>): void => {
      for (const a of marks) {
        for (const b of marks) {
          if (a.idx >= b.idx) continue;
          const xHit = a.x < b.x + b.w && b.x < a.x + a.w;
          const yHit = a.y < b.y + b.h && b.y < a.y + a.h;
          expect(xHit && yHit, `${a.text} 与 ${b.text} 应不相交`).toBe(false);
        }
      }
    };
    const values = [2000, 2100, 1900, 2050, 1950];
    // 量带下限 40px + 每列 24px（标签 33px，相邻必然横向搭上）+ 相近的矮柱：各自贴柱顶的自然位
    // 上下都差几像素、放不下——改按行距贴行错开，五枚全留住
    const tiny = { vMax: niceCeil(6100), plotLeft: 100, plotWidth: 120, n: 5, bandTop: 400, bandH: 40 };
    const squeezed = buildVolumeMarks({ ...tiny, values });
    expect(squeezed.map((m) => m.text)).toEqual(['2,000', '2,100', '1,900', '2,050', '1,950']);
    for (const m of squeezed) {
      expect(m.y).toBeGreaterThanOrEqual(tiny.bandTop);
      expect(m.y + m.h).toBeLessThanOrEqual(tiny.bandTop + tiny.bandH);
    }
    boxesApart(squeezed);
    // 真放不下（每列 12px，五枚横向全搭在一起，带里只有两行）：宁缺毋叠，最高那枚一定在
    const hopeless = buildVolumeMarks({ ...tiny, plotWidth: 60, values });
    expect(hopeless.length).toBeLessThan(values.length);
    expect(hopeless.some((m) => m.kind === 'max')).toBe(true);
    for (const m of hopeless) {
      expect(m.y).toBeGreaterThanOrEqual(tiny.bandTop);
      expect(m.y + m.h).toBeLessThanOrEqual(tiny.bandTop + tiny.bandH);
    }
    boxesApart(hopeless);
    // 带高回到常规（80px）：自然位就放得下，位置不变（不需要贴行）
    const roomy = buildVolumeMarks({ ...tiny, bandH: 80, values });
    expect(roomy.length).toBe(values.length);
    boxesApart(roomy);
  });

  it('⑤悬停量带：只留主品线，对比品线在 ECharts option 里真实降淡；离开恢复', async () => {
    const { container } = render(<Chart {...props} /> as ReactElement);
    await waitForGeom(container);
    expect(lineOpacity('#1d1d1f')).toBeUndefined();
    const layer = layerOf(container);
    fireEvent.mouseMove(layer, { clientX: colX(1), clientY: px(layer.style.top) + 10 });
    expect(lineOpacity('#1d1d1f')).toBe(0.15);
    expect(lineOpacity('#c7000b')).toBeUndefined();
    // 名称引线只属于悬停名称药丸：量带联动不从名称带拉长线横穿绘图区
    expect(container.querySelectorAll('svg line').length).toBe(0);
    fireEvent.mouseLeave(layer);
    expect(lineOpacity('#1d1d1f')).toBeUndefined();
  });

  it('②⑤悬停药丸同通道：高亮主品线但不出量值小卡；键盘聚焦等价', async () => {
    const { container } = render(<Chart {...props} /> as ReactElement);
    await waitForGeom(container);
    const pill = screen.getByLabelText('销量归属：Mate 70 12');
    fireEvent.mouseEnter(pill);
    expect(lineOpacity('#1d1d1f')).toBe(0.15);
    expect(screen.queryByTestId('volume-hover-card')).toBeNull();
    fireEvent.mouseLeave(pill);
    expect(lineOpacity('#1d1d1f')).toBeUndefined();
    fireEvent.focus(pill);
    expect(lineOpacity('#1d1d1f')).toBe(0.15);
    fireEvent.blur(pill);
    expect(lineOpacity('#1d1d1f')).toBeUndefined();
  });

  it('⑤悬停中关闭量层：捕获层卸载不触发 mouseleave，高亮自愈，不残留降淡', async () => {
    const { container, rerender } = render(<Chart {...props} /> as ReactElement);
    await waitForGeom(container);
    const layer = layerOf(container);
    fireEvent.mouseMove(layer, { clientX: colX(1), clientY: px(layer.style.top) + 10 });
    expect(lineOpacity('#1d1d1f')).toBe(0.15);
    rerender(<Chart {...props} volumeOn={false} /> as ReactElement);
    expect(lineOpacity('#1d1d1f')).toBeUndefined();
    expect(screen.queryByTestId('volume-hover-card')).toBeNull();
  });

  it('悬停量带时不在价格区与量带交界画横虚线（「中间无分界线」）', async () => {
    const onY = vi.fn();
    const { container } = render(<Chart {...props} onCrosshairYMove={onY} /> as ReactElement);
    await waitForGeom(container);
    const layer = layerOf(container);
    fireEvent.mouseMove(layer, { clientX: colX(1), clientY: px(layer.style.top) + 10 });
    expect(onY).toHaveBeenLastCalledWith(null);
    // 回到价格区：纵向位置照常上报（价格悬停逻辑未受影响）
    fireEvent.mouseMove(container.firstElementChild as Element, { clientX: colX(1), clientY: 120 });
    expect(onY).toHaveBeenLastCalledWith(120);
  });

  const cardEls = (container: HTMLElement) => {
    const zIndexed = (el: Element): HTMLElement => el.closest('div[style*="z-index"]') as HTMLElement;
    return {
      main: zIndexed(screen.getByText('周环比')), // 2026-11-17 覆盖修复后 = 定位 wrapper（left/top/transform 锚）
      margin: screen.getByText('销毛率').closest('div[style*="bottom"]') as HTMLElement, // bottom 锚的迷你卡（wrapper 子元素）
      volume: container.querySelector('[data-testid="volume-hover-card"]') as HTMLElement,
    };
  };
  const margins = DISTINCT.map(() => ({ bucketId: '2026-06', monthId: '2026-06', unitRevenue: 900, unitCost: 600, unitMargin: 300, marginRate: 0.32, simulated: true as const }));

  it('三卡同侧：主卡在右 = 销毛卡左缘与主卡左缘对齐一线，销量卡居中锚列（translateX(-50%)）', async () => {
    const { container } = render(<Chart {...props} margins={margins} /> as ReactElement);
    await waitForGeom(container);
    const layer = layerOf(container);
    // 悬停绘图区中部（+10 落图顶带把悬停清空）
    fireEvent.mouseMove(layer, { clientX: colX(1), clientY: px(layer.style.top) + 120 });
    const { main, margin, volume } = cardEls(container);
    expect(px(main.style.left)).toBeCloseTo(colX(1), 5); // 左缘 = 十字竖线（2026-11-17 去 16px 偏移）
    // 2026-11-17 M2 统一锚定：销量卡恒居中锚列（left = 列中心 x0 = 主卡 left，卡宽自适应）
    expect(px(volume.style.left)).toBe(px(main.style.left));
    // 2026-11-17 覆盖修复：迷你卡 = wrapper 子元素、bottom: calc(100% + 8px) 精确叠
    // 主卡正上方 8px（旧 translateY(calc(-100% - 8px)) 按迷你卡自身高度上移，落进
    // 主卡矩形内被盖住）；右侧放置 = 左缘对齐
    expect(margin.style.bottom).toBe('calc(100% + 8px)');
    expect(margin.style.left).toBe('0px');
    expect(margin.parentElement).toBe(main);
    expect(main.style.transform).toBe('translateY(-100%)');
    // 2026-11-18 Eason「销量卡也要左侧或右侧对齐」：主卡在场 = 贴线边对齐
    //（side right = 卡左缘贴 edgeX，无 transform；独立路径仍居中锚列）
    expect(volume.style.transform).toBe('');
  });

  it('三卡同翻：主卡翻到左侧 = 销毛卡一起翻；销量卡跟翻（右缘贴 edgeX）；垂直位置不变', async () => {
    const { container } = render(<Chart {...props} margins={margins} /> as ReactElement);
    await waitForGeom(container);
    const layer = layerOf(container);
    // 悬停绘图区中部（+10 会落图顶带把悬停清空，主卡走贴顶回落、transform 不挂）
    fireEvent.mouseMove(layer, { clientX: colX(4), clientY: px(layer.style.top) + 120 });
    const { main, margin, volume } = cardEls(container);
    // 2026-11-17 transform 锚定：left 恒 = 十字交点 x0（translate(-100%,-100%) 完成
    // 左翻定位——视觉右缘 = style.left = 触发线），绝不再减 mainW/钳图左缘
    expect(px(main.style.left)).toBeCloseTo(colX(4), 5);
    // 2026-11-17 M2：销量卡居中锚列（left = 同一列中心，不再随主卡翻侧/贴边）
    expect(px(volume.style.left)).toBe(px(main.style.left));
    // 2026-11-17 覆盖修复：迷你卡同 wrapper（翻转一体跟随）+ 叠放锚不变；左翻 =
    // 贴线边（右缘）对齐
    expect(margin.parentElement).toBe(main);
    expect(margin.style.bottom).toBe('calc(100% + 8px)');
    expect(margin.style.right).toBe('0px');
    expect(main.style.transform).toBe('translate(-100%, -100%)');
    expect(volume.style.transform).toBe('translateX(-100%)');
    // 垂直：销量卡贴量带顶（销毛卡叠放锚已由 bottom 断言覆盖）
    expect(px(volume.style.top)).toBe(px(layer.style.top) + 4);
  });

  it('该列无价（主卡不在场）：销量卡同一居中锚列路径（translateX(-50%)），照常显示', async () => {
    const gap = twoSeries.map((s) => ({ ...s, points: s.points.map((pt, i) => (i === 1 ? { ...pt, price: null, rrp: null, missing: true } : pt)) }));
    const { container } = render(<Chart {...props} series={gap} /> as ReactElement);
    await waitForGeom(container);
    const layer = layerOf(container);
    fireEvent.mouseMove(layer, { clientX: colX(1), clientY: px(layer.style.top) + 10 });
    expect(screen.queryByText('周环比')).toBeNull();
    const card = screen.getByTestId('volume-hover-card');
    expect(card.textContent).toBe('销量 3,000 台');
    // 2026-11-17 M2：独立路径同主卡在场路径——left = 列中心 + translateX(-50%) 居中
    //（旧 tipGroupPlacement 估算宽 130 翻侧在多候选 ~220px 时判错右溢，已退役）
    expect(px(card.style.left)).toBeCloseTo(colX(1), 5);
    expect(card.style.transform).toBe('translateX(-50%)');
    expect(px(card.style.top)).toBe(px(layer.style.top) + 4);
  });

  it('2026-11-18 两 BUG 修复：主卡 portal 到 document.body + fixed（任何位置不被图容器/页卡裁剪），分图同款 transform 锚定（十字线右上角展开）', async () => {
    // tipPanelClamp 已退役（分图/量价分离面板旧「估算+钳制」左下角路径删除）：
    // portal(document.body) + position:fixed 绕开 .price-trend-split-scroll /
    // .lpl-card-scroll / section 的 overflow 裁剪——高处卡片完整浮在整页之上
    const { container } = render(<Chart {...props} margins={margins} /> as ReactElement);
    await waitForGeom(container);
    const layer = layerOf(container);
    // 悬停最右列量带：指针在量带内 hoverY=null → 锚绘图区底缘；mousemove 冒泡主卡同列在场
    fireEvent.mouseMove(layer, { clientX: colX(4), clientY: px(layer.style.top) + 120 });
    const { main, margin, volume } = cardEls(container);
    // portal 化：定位 wrapper 挂在 document.body（不在 render container 内），
    // position:fixed + zIndex 240 高于右侧 F2 水银柱（220）且低于弹窗（1000+）；jsdom 下 rect 全 0 → 视口坐标 = 图内坐标
    expect(main.parentElement).toBe(document.body);
    expect(main.style.position).toBe('fixed');
    expect(main.style.zIndex).toBe('240');
    // 统一 transform 锚定（与合并模式一致，右缘放不下 → translate(-100%,-100%) 左翻，
    // 底边钉十字线 = 右上/左上展开，绝无「顶边贴锚点下垂」的左下角形态）
    expect(px(main.style.left)).toBeCloseTo(colX(4), 5);
    expect(main.style.transform).toBe('translate(-100%, -100%)');
    // 销毛迷你卡：仍是 wrapper 子元素、bottom 锚叠主卡正上方（portal 内一体跟随）
    expect(margin.parentElement).toBe(main);
    expect(margin.style.bottom).toBe('calc(100% + 8px)');
    expect(margin.style.right).toBe('0px');
    // 销量卡：不 portal（贴量带顶、图内不出界）；跟随主卡左翻（右缘贴 edgeX）
    expect(volume.style.transform).toBe('translateX(-100%)');
    expect(px(volume.style.top)).toBe(px(layer.style.top) + 4);
  });
});
