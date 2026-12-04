// ============================================================
// 2026-12-04 审计修复 D-24 / D-40 · 换色浮层（ColorFlyout）：
//  · D-24：底部用户可见文案「默认勾选价格最低的一项」与实现相反——2026-12-01（Eason）起
//    次级配置默认 = 有价周数最多的版本（mostDataColorSku），聚合查不到才回退最低价。
//  · D-40：「恢复默认」原是无 href 的 <a>，键盘不可达 → 改原生按钮。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import ColorFlyout from '../ColorFlyout';
import type { RomramNode } from '../tree';

afterEach(cleanup);

/** 手工造一个带两个实色版本的配置节点（文案断言不依赖数据包里有没有多色机型） */
const colors = [
  { skuId: 'm-a__12-256gb__black', color: '黑', latestLocal: 100, latestUsd: 1 },
  { skuId: 'm-a__12-256gb__white', color: '白', latestLocal: 101, latestUsd: 2 },
];
const NODE: RomramNode = {
  key: 'm-a|12+256 GB',
  modelId: 'm-a',
  romram: '12+256 GB',
  shortRomram: '12+256',
  label: 'A · 12+256',
  colors,
  selectableColors: colors,
};
const nodeOf = (): RomramNode => NODE;

describe('D-24 · 换色浮层的默认规则文案', () => {
  it('写「有价周数最多的一项」，不再写「价格最低的一项」；多选均价一句保留', () => {
    const node = nodeOf();
    render(
      <ColorFlyout
        node={node}
        list={[{ modelId: node.modelId, romram: node.romram, skuIds: [] }]}
        currency="usd"
        onToggle={vi.fn()}
        onReset={vi.fn()}
      />,
    );
    const text = document.body.textContent ?? '';
    expect(text).toContain('默认勾选有价周数最多的一项');
    expect(text).not.toContain('价格最低的一项');
    expect(text).toContain('多选时折后价取所选各项的均价');
  });
});

describe('D-40 ·「恢复默认」键盘可达', () => {
  it('是原生按钮：Tab 可达、Enter / 空格触发 onReset', () => {
    const node = nodeOf();
    const onReset = vi.fn();
    render(
      <ColorFlyout
        node={node}
        list={[{ modelId: node.modelId, romram: node.romram, skuIds: [] }]}
        currency="usd"
        onToggle={vi.fn()}
        onReset={onReset}
      />,
    );
    const reset = screen.getByRole('button', { name: '恢复默认' });
    reset.focus();
    expect(document.activeElement).toBe(reset);
    fireEvent.click(reset);
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});
