// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { normalizeSlotOffset, slotCapacity } from '../slotNavigation';
import { slotTrackFlush, useSlotNavigation } from '../useSlotNavigation';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    disconnect(): void {}
  });
});

describe('A2 图位滚动', () => {
  it('只按轨道可用宽度与最小可读宽度计算 1–3 张，不沿用上一帧卡宽', () => {
    expect(slotCapacity({ availableWidth: 1000, gap: 12 })).toBe(3);
    expect(slotCapacity({ availableWidth: 620, gap: 12 })).toBe(2);
    expect(slotCapacity({ availableWidth: 330, gap: 12 })).toBe(1);
    expect(slotCapacity({ availableWidth: 1000, gap: 12, minSlideWidth: 450 })).toBe(2);
  });

  it('任意宽度都能到达最后一个图位，并在边界停住', () => {
    expect(normalizeSlotOffset(0, 4, 1)).toBe(0);
    expect(normalizeSlotOffset(1, 4, 1)).toBe(1);
    expect(normalizeSlotOffset(4, 4, 1)).toBe(3);
    expect(normalizeSlotOffset(-1, 4, 3)).toBe(0);
    expect(normalizeSlotOffset(2, 2, 2)).toBe(0);
  });

  it('产品组轨道桌面最多两张，窄屏才降为一张', () => {
    expect(slotCapacity({ availableWidth: 1000, gap: 10, maxCapacity: 2 })).toBe(2);
    expect(slotCapacity({ availableWidth: 620, gap: 10, maxCapacity: 2 })).toBe(2);
    expect(slotCapacity({ availableWidth: 330, gap: 10, maxCapacity: 2 })).toBe(1);
  });

  it('回到第一页时扣除轨道内边距，实际 scrollLeft 精确为零', async () => {
    function Harness(): ReturnType<typeof createElement> {
      const navigation = useSlotNavigation(2, undefined, { sync: false, maxCapacity: 2 });
      const setTrack = (track: HTMLDivElement | null): void => {
        if (!track) return;
        Object.defineProperty(track, 'offsetLeft', { configurable: true, value: 100 });
        Object.defineProperty(track.firstElementChild, 'offsetLeft', { configurable: true, value: 112 });
        Object.defineProperty(track.lastElementChild, 'offsetLeft', { configurable: true, value: 412 });
        Object.defineProperty(track, 'scrollTo', { configurable: true, value: ({ left = 0 }: ScrollToOptions): void => { track.scrollLeft = left; } });
        navigation.setTrackRef(track);
      };
      return createElement('div', null,
        createElement('button', { type: 'button', onClick: () => navigation.go(0) }, '第一页'),
        createElement('div', { ref: setTrack, 'data-testid': 'scroll-track', style: { paddingLeft: 12 } },
          createElement('div', null, 'A'), createElement('div', null, 'B')));
    }
    render(createElement(Harness));
    const track = screen.getByTestId('scroll-track') as HTMLDivElement;
    track.scrollLeft = 300;
    fireEvent.click(screen.getByRole('button', { name: '第一页' }));
    await waitFor(() => expect(track.scrollLeft).toBe(0));
  });

  /** 三张卡片 = 滚动容器的直接子元素，各距轨道左缘 0 / 660 / 1320（jsdom 没有布局，手工给 offsetLeft） */
  function ThreeSlides(): ReturnType<typeof createElement> {
    const navigation = useSlotNavigation(3, undefined, { sync: false, maxCapacity: 2 }); // 一屏两张：可翻到第 2 张
    const setTrack = (track: HTMLDivElement | null): void => {
      if (!track) return;
      Object.defineProperty(track, 'offsetLeft', { configurable: true, value: 100 });
      Array.from(track.children).forEach((slide, i) => Object.defineProperty(slide, 'offsetLeft', { configurable: true, value: 100 + i * 660 }));
      Object.defineProperty(track, 'scrollTo', { configurable: true, value: ({ left = 0 }: ScrollToOptions): void => { track.scrollLeft = left; } });
      navigation.setTrackRef(track);
    };
    return createElement('div', null,
      createElement('button', { type: 'button', onClick: () => navigation.go(1) }, '到第二张'),
      createElement('div', { ref: setTrack, 'data-testid': 'three-slides' },
        createElement('div', null, 'A'), createElement('div', null, 'B'), createElement('div', null, 'C')));
  }

  it('翻页 › 真的滚到目标卡片：目标 = 滚动容器的直接子元素（卡片外多包一层就找不到卡片，只改范围文字不滚）', async () => {
    render(createElement(ThreeSlides));
    const track = screen.getByTestId('three-slides') as HTMLDivElement;
    expect(slotTrackFlush(track)).toBe(true); // 停在第 1 张贴左缘
    fireEvent.click(screen.getByRole('button', { name: '到第二张' }));
    await waitFor(() => expect(track.scrollLeft).toBe(660));
    expect(slotTrackFlush(track)).toBe(true);
    // 对照：同样的卡片外面多包一层 → 钩子找不到第 2 张，轨道不滚（分图 12-01～12-02 的老 bug 就是这个结构）
    function Wrapped(): ReturnType<typeof createElement> {
      const navigation = useSlotNavigation(3, undefined, { sync: false });
      const setTrack = (track: HTMLDivElement | null): void => {
        if (!track) return;
        const calls: number[] = [];
        Object.defineProperty(track, 'scrollTo', { configurable: true, value: ({ left = 0 }: ScrollToOptions): void => { calls.push(left); } });
        (track as HTMLDivElement & { __calls: number[] }).__calls = calls;
        navigation.setTrackRef(track);
      };
      return createElement('div', null,
        createElement('button', { type: 'button', onClick: () => navigation.go(1) }, '到第二张'),
        createElement('div', { ref: setTrack, 'data-testid': 'wrapped-slides' },
          createElement('div', null, createElement('div', null, 'A'), createElement('div', null, 'B'), createElement('div', null, 'C'))));
    }
    cleanup();
    render(createElement(Wrapped));
    const wrapped = screen.getByTestId('wrapped-slides') as HTMLDivElement & { __calls: number[] };
    fireEvent.click(screen.getByRole('button', { name: '到第二张' }));
    expect(wrapped.__calls).toEqual([]);
    expect(wrapped.children.length).toBe(1); // 外面那层包装 = 轨道的唯一孩子，卡片成了孙子
  });

  it('slotTrackFlush：只有恰好停在「某一张左缘 = 轨道内容左缘」才算停稳；滚动途中 / 两张之间 = false', () => {
    render(createElement(ThreeSlides));
    const track = screen.getByTestId('three-slides') as HTMLDivElement;
    for (const left of [0, 660, 1320, 660.6]) {
      track.scrollLeft = left;
      expect(slotTrackFlush(track)).toBe(true);
    }
    for (const left of [1.2, 300, 658, 661.2, 900, 1500]) { // 658 / 661.2 离第 2 张左缘 2px / 1.2px，超出 1px 容差
      track.scrollLeft = left;
      expect(slotTrackFlush(track)).toBe(false);
    }
  });
});
