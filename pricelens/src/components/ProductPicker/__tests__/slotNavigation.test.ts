// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { normalizeSlotOffset, slotCapacity } from '../slotNavigation';
import { useSlotNavigation } from '../useSlotNavigation';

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
});
