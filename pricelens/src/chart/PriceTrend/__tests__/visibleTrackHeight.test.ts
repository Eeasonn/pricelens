// ============================================================
// 分图停留位置可视卡片识别、容器高度自适应与多面板 Y 轴密度回归测试（2026-12-11）
// ============================================================
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { Series } from '../../../dataModel/types';
import { computeYAxis } from '../helpers';
import { measureVisibleTrackHeight, pickVisibleTrackKeys } from '../useVisibleTrackHeight';

function makeTrack(
  viewportW: number,
  cards: readonly { left: number; width: number; height: number }[],
): HTMLDivElement {
  const track = document.createElement('div');
  Object.defineProperty(track, 'clientWidth', { value: viewportW, configurable: true });
  track.getBoundingClientRect = () =>
    ({ left: 0, right: viewportW, top: 0, bottom: 500, width: viewportW, height: 500, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  for (const c of cards) {
    const child = document.createElement('div');
    Object.defineProperty(child, 'offsetHeight', { value: c.height, configurable: true });
    child.getBoundingClientRect = () =>
      ({ left: c.left, right: c.left + c.width, top: 0, bottom: c.height, width: c.width, height: c.height, x: c.left, y: 0, toJSON: () => ({}) }) as DOMRect;
    track.appendChild(child);
  }
  return track;
}

const makeSeries = (key: string, prices: number[]): Series => ({
  key,
  isOwn: false,
  brand: 'HUAWEI',
  label: key,
  skuIds: [key],
  color: '#c7000b',
  points: prices.map((price, idx) => ({
    bucketId: `2026${String(41 + idx).padStart(2, '0')}`,
    xLabel: `2026W${String(41 + idx).padStart(2, '0')}`,
    anchorDate: `2026-10-${String(7 + idx * 7).padStart(2, '0')}`,
    price,
    rrp: null,
    discount: null,
    missing: false,
    offer: null,
    url: '',
    shopName: '',
  })),
});

describe('pickVisibleTrackKeys & measureVisibleTrackHeight（停留位置高度自适应）', () => {
  const keys = ['g1', 'g2', 'g3', 'g4'];

  it('屏外卡片更高时，轨道高度严格收紧到当前停留页可见卡片的最大高度，底部不留空白', () => {
    // 视口 1200px 容纳前 3 卡（各 390px 宽，高 360/390/370px）；第 4 卡在屏外（left=1212，高 720px）
    const track = makeTrack(1200, [
      { left: 0, width: 392, height: 360 },
      { left: 404, width: 392, height: 390 },
      { left: 808, width: 392, height: 370 },
      { left: 1212, width: 392, height: 720 },
    ]);
    const visible = pickVisibleTrackKeys(track, keys, 0, 3);
    expect(visible).toEqual(['g1', 'g2', 'g3']);
    expect(measureVisibleTrackHeight(track, keys, visible, 11, 6)).toBe(390 + 11 + 6);
  });

  it('滚到高卡停下后立即扩展至高卡高度，不裁切底部卡片', () => {
    // 滚过第 1 卡后停在第 2~4 卡（g1 在屏外左侧，g4 高 720px 在视口内）
    const track = makeTrack(1200, [
      { left: -404, width: 392, height: 360 },
      { left: 0, width: 392, height: 390 },
      { left: 404, width: 392, height: 370 },
      { left: 808, width: 392, height: 720 },
    ]);
    const visible = pickVisibleTrackKeys(track, keys, 1, 3);
    expect(visible).toEqual(['g2', 'g3', 'g4']);
    expect(measureVisibleTrackHeight(track, keys, visible, 11, 6)).toBe(720 + 11 + 6);
  });

  it('全部卡片都在一屏内时返回 undefined（走自然高度，不额外限高）', () => {
    const shortKeys = ['g1', 'g2', 'g3'];
    const track = makeTrack(1200, [
      { left: 0, width: 392, height: 360 },
      { left: 404, width: 392, height: 420 },
      { left: 808, width: 392, height: 380 },
    ]);
    const visible = pickVisibleTrackKeys(track, shortKeys, 0, 3);
    expect(visible).toEqual(shortKeys);
    expect(measureVisibleTrackHeight(track, shortKeys, visible, 11, 6)).toBeUndefined();
  });

  it('jsdom 无几何宽度时回落 [fallbackOffset, fallbackOffset + capacity)', () => {
    const emptyTrack = document.createElement('div');
    expect(pickVisibleTrackKeys(emptyTrack, keys, 1, 3)).toEqual(['g2', 'g3', 'g4']);
  });
});

describe('computeYAxis seriesGroups（并排多图共享 Y 轴按单图最大密度计算高度）', () => {
  it('3 张并排图各含 3 条线时，按单图 3 条而非合计 9 条算段高，避免把图无谓拔高', () => {
    const p1 = [makeSeries('a1', [220, 230]), makeSeries('a2', [240, 250]), makeSeries('a3', [260, 270])];
    const p2 = [makeSeries('b1', [215, 225]), makeSeries('b2', [235, 245]), makeSeries('b3', [255, 265])];
    const p3 = [makeSeries('c1', [210, 220]), makeSeries('c2', [245, 255]), makeSeries('c3', [275, 285])];
    const union = [...p1, ...p2, ...p3];

    const grouped = computeYAxis({
      series: union,
      seriesGroups: [p1, p2, p3],
      priceTypes: { discounted: true, rrp: false },
      sliderScale: 1,
      allowBreak: false,
    });
    const ungrouped = computeYAxis({
      series: union,
      priceTypes: { discounted: true, rrp: false },
      sliderScale: 1,
      allowBreak: false,
    });

    expect(grouped.plotHeight).toBeLessThan(ungrouped.plotHeight);
    expect(grouped.plotHeight).toBeLessThanOrEqual(320);
  });
});
