// ============================================================
// 图例工具入口（LegendTools）：2026-12-02 Eason「删除这个提示」——入口旁不再出
// 「折线较多（N 条）」。折线再多也只给入口本身；搜索 / 隔离 / 隐藏功能照旧。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Series } from '../../../dataModel/types';
import LegendTools from '../LegendTools';

afterEach(cleanup);

const seriesOf = (n: number): Series[] =>
  Array.from({ length: n }, (_, i) => ({
    key: `s-${i}`,
    isOwn: i === 0,
    brand: ['HUAWEI', 'APPLE', 'SAMSUNG', 'XIAOMI'][i % 4],
    label: `产品 ${i} 12+256GB`,
    skuIds: ['sku'],
    color: '#1677ff',
    points: [],
    platform: null,
    channelBadge: null,
  }));

describe('LegendTools：入口旁不挂提示', () => {
  it('折线 14 条（超过原提示阈值 12）：入口旁没有「折线较多」、没有说明文字，入口自己还在', () => {
    render(<LegendTools series={seriesOf(14)} hiddenKeys={new Set()} onSetHidden={() => {}} onHover={() => {}} />);
    const root = screen.getByTestId('legend-tools');
    expect(screen.queryByText(/折线较多/)).toBeNull();
    expect(root.querySelector('[role="note"]')).toBeNull();
    const entry = screen.getByRole('button', { name: '图例' });
    expect(root.contains(entry)).toBe(true);
    // 入口旁只有入口自己（弹层关着不渲染）
    expect(root.children.length).toBe(1);
  });

  it('提示删了功能不减：打开后清单仍列全部 14 条，可搜索', async () => {
    render(<LegendTools series={seriesOf(14)} hiddenKeys={new Set()} onSetHidden={() => {}} onHover={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: '图例' }));
    await waitFor(() => expect(screen.getAllByTestId('legend-row').length).toBe(14));
    expect(screen.queryByText(/折线较多/)).toBeNull();
  });
});
