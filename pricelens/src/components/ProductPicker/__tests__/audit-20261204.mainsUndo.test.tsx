// ============================================================
// 2026-12-04 审计修复 D-19 / D-30 · 选品撤销。
// D-19：8 秒有效期只在撤销条挂载时计时——删一组后 8 秒内进编辑态或关掉浮窗，撤销条目永远留在
//       模块级 store 里：之后无论过多久，回到列表态都会「复活」，⌘Z 也把选品整体回滚到旧快照；
//       期间别的入口改过选品时，点撤销 = 旧快照整体覆盖；跨国 / 跨产业后旧口径的选品被写回。
//       修法：TTL 计时移进 store；撤销前比对「当前选品」与「本次写入刚落地时的选品」及口径。
// D-30：撤销条目还在时，浮窗搜索框 / 模板名输入框里按 ⌘Z 撤销打字，文字没撤销、选品被回滚。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersState, MainProduct } from '../../../state/filtersTypes';
import { UNDO_TTL_MS, clearMainsUndo, getMainsUndo, recordMainsChange, undoMains } from '../mainsUndoStore';
import ProductPickerFlyout from '../ProductPickerModal';
import { SlotUiProvider } from '../slotUi';

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard');
  sessionStorage.clear();
  try {
    localStorage.clear();
  } catch {
    /* ignore */
  }
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const SCOPE = { countryCode: 'RU', industry: 'phone' as const };
const card = (id: string, modelId: string, comp?: string): MainProduct => ({
  id,
  main: { modelId, romram: '12+256 GB', skuIds: [] },
  compares: comp ? [{ modelId: comp, romram: '12+256 GB', skuIds: [] }] : [],
});
const PREV = [card('a', 'm-a'), card('b', 'm-b')];
const NEXT = [card('a', 'm-a')];

describe('D-19 · 撤销条目的 8 秒有效期（store 层，没有任何组件挂载）', () => {
  it('recordMainsChange 之后不挂撤销条：8 秒到期条目自清；clearMainsUndo 清掉计时器', () => {
    vi.useFakeTimers();
    recordMainsChange('已删除产品组 M-b', PREV, NEXT, SCOPE);
    expect(getMainsUndo()?.label).toBe('已删除产品组 M-b');
    vi.advanceTimersByTime(UNDO_TTL_MS - 1);
    expect(getMainsUndo()).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(getMainsUndo()).toBeNull();

    recordMainsChange('再记一条', PREV, NEXT, SCOPE);
    clearMainsUndo();
    vi.advanceTimersByTime(UNDO_TTL_MS * 2);
    expect(getMainsUndo()).toBeNull();
  });

  it('undoMains：选品与口径都没变 → 返回写入前的选品并清掉条目', () => {
    recordMainsChange('已删除产品组 M-b', PREV, NEXT, SCOPE);
    // 结构相同、引用不同也算没变（持久化 / 快照恢复会克隆数组）
    const clone: MainProduct[] = JSON.parse(JSON.stringify(NEXT)) as MainProduct[];
    expect(undoMains(clone, SCOPE)).toEqual(PREV);
    expect(getMainsUndo()).toBeNull();
  });

  it('undoMains：期间别的入口改过选品（不经撤销登记的 setMains）→ 不回滚、条目作废', () => {
    recordMainsChange('已删除产品组 M-b', PREV, NEXT, SCOPE);
    const touched = [card('a', 'm-a', 'm-x')]; // 别处给 a 加了一条对比
    expect(undoMains(touched, SCOPE)).toBeNull();
    expect(getMainsUndo()).toBeNull();
  });

  it('undoMains：国家 / 产业变了 → 旧口径的选品不写回', () => {
    recordMainsChange('已删除产品组 M-b', PREV, NEXT, SCOPE);
    expect(undoMains(NEXT, { countryCode: 'MX', industry: 'phone' })).toBeNull();
    expect(getMainsUndo()).toBeNull();
    recordMainsChange('已删除产品组 M-b', PREV, NEXT, SCOPE);
    expect(undoMains(NEXT, { countryCode: 'RU', industry: 'tablet' as never })).toBeNull();
  });
});

let latest: FiltersState | null = null;
function Probe(): null {
  latest = useFilters().state;
  return null;
}

const mountFlyout = (open = true) => {
  const onOpenChange = vi.fn();
  const utils = render(
    <FiltersProvider>
      <SlotUiProvider>
        <Probe />
        <ProductPickerFlyout open={open} onOpenChange={onOpenChange}>
          <button type="button">产业与产品</button>
        </ProductPickerFlyout>
      </SlotUiProvider>
    </FiltersProvider>,
  );
  return { ...utils, onOpenChange };
};

describe('D-19 · 真实选品浮窗：过期撤销条不再复活', () => {
  it('删组后进编辑态、超过 8 秒再回列表：撤销条不出现，⌘Z 不回滚', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mountFlyout();
    await screen.findByTestId('group-card-list');
    const before = latest!.mains.length;
    expect(before).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getAllByTestId('group-delete')[0]);
    await screen.findByTestId('mains-undo');
    const afterDelete = before - 1;
    expect(screen.getAllByTestId('group-card')).toHaveLength(afterDelete);
    expect(latest!.mains.length).toBe(before);

    // 8 秒内点「添加产品组」进入编辑态——撤销条随之卸载
    fireEvent.click(screen.getAllByRole('button', { name: '添加产品组' })[0]);
    await screen.findByTestId('picker-title');
    expect(screen.queryByTestId('mains-undo')).toBeNull();

    vi.advanceTimersByTime(UNDO_TTL_MS + 500);

    fireEvent.click(screen.getByTestId('picker-back'));
    await screen.findByTestId('group-card-list');
    expect(screen.queryByTestId('mains-undo')).toBeNull(); // 修复前：撤销条「复活」
    fireEvent.keyDown(document.body, { key: 'z', metaKey: true });
    expect(screen.getAllByTestId('group-card')).toHaveLength(afterDelete); // 修复前：选品被整体回滚
    fireEvent.click(screen.getByTestId('picker-list-apply'));
    await waitFor(() => expect(latest!.mains.length).toBe(afterDelete));
  });

  it('删组后关掉浮窗、超过 8 秒再打开：撤销条不出现', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { rerender } = mountFlyout();
    await screen.findByTestId('group-card-list');
    const before = latest!.mains.length;
    fireEvent.click(screen.getAllByTestId('group-delete')[0]);
    await screen.findByTestId('mains-undo');

    rerender(
      <FiltersProvider>
        <SlotUiProvider>
          <Probe />
          <ProductPickerFlyout open={false} onOpenChange={() => undefined}>
            <button type="button">产业与产品</button>
          </ProductPickerFlyout>
        </SlotUiProvider>
      </FiltersProvider>,
    );
    // 退场动画 140ms 后卸载（shouldAdvanceTime：假时钟按真实时间自动前进）
    await waitFor(() => expect(screen.queryByTestId('product-picker-dropdown')).toBeNull());

    vi.advanceTimersByTime(UNDO_TTL_MS + 500);

    rerender(
      <FiltersProvider>
        <SlotUiProvider>
          <Probe />
          <ProductPickerFlyout open onOpenChange={() => undefined}>
            <button type="button">产业与产品</button>
          </ProductPickerFlyout>
        </SlotUiProvider>
      </FiltersProvider>,
    );
    await screen.findByTestId('group-card-list');
    expect(screen.queryByTestId('mains-undo')).toBeNull(); // 修复前：撤销条「复活」
    expect(latest!.mains.length).toBe(before - 1);
  });

  it('8 秒内照常可撤销：回到列表点「撤销」恢复被删的组，点「应用」才写入', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');
    const before = latest!.mains.length;
    fireEvent.click(screen.getAllByTestId('group-delete')[0]);
    await screen.findByTestId('mains-undo');
    expect(screen.getAllByTestId('group-card')).toHaveLength(before - 1);
    expect(latest!.mains.length).toBe(before);
    fireEvent.click(screen.getByRole('button', { name: '撤销' }));
    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(before));
    fireEvent.click(screen.getByTestId('picker-list-apply'));
    await waitFor(() => expect(latest!.mains.length).toBe(before));
  });
});

describe('D-30 · ⌘Z 在文本输入控件里归输入框', () => {
  it('撤销条目还在时，搜索框里按 ⌘Z：选品不被回滚、事件不被拦截', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');
    const before = latest!.mains.length;
    fireEvent.click(screen.getAllByTestId('group-delete')[0]);
    await screen.findByTestId('mains-undo');
    const afterDelete = before - 1;
    expect(screen.getAllByTestId('group-card')).toHaveLength(afterDelete);

    fireEvent.click(screen.getAllByRole('button', { name: '添加产品组' })[0]);
    await screen.findByTestId('picker-title');
    const search = screen.getByLabelText('搜索型号');
    fireEvent.change(search, { target: { value: 'pu' } });
    search.focus();

    const evt = new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true });
    search.dispatchEvent(evt);

    expect(evt.defaultPrevented).toBe(false); // 修复前：被 preventDefault 吃掉
    fireEvent.click(screen.getByTestId('picker-back'));
    await screen.findByTestId('group-card-list');
    expect(screen.getAllByTestId('group-card')).toHaveLength(afterDelete); // 修复前：选品被回滚到删组之前
    expect(latest!.mains.length).toBe(before);
  });

  it('焦点不在输入控件里时 ⌘Z 仍撤销选品', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');
    const before = latest!.mains.length;
    fireEvent.click(screen.getAllByTestId('group-delete')[0]);
    await screen.findByTestId('mains-undo');
    expect(screen.getAllByTestId('group-card')).toHaveLength(before - 1);
    fireEvent.click(screen.getAllByRole('button', { name: '添加产品组' })[0]);
    await screen.findByTestId('picker-title');
    (document.body as HTMLElement).focus();

    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });

    await waitFor(() => expect(getMainsUndo()).toBeNull());
    fireEvent.click(screen.getByTestId('picker-back'));
    await screen.findByTestId('group-card-list');
    expect(screen.getAllByTestId('group-card')).toHaveLength(before);
  });
});
