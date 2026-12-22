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
  window.history.replaceState(null, '', '/?p=dashboard&i=phone');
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

describe('2026-12-11 选品浮窗已移除通用撤销：删除不弹底栏撤销条，⌘Z 不再回滚选品也不抢输入框', () => {
  it('删组后不出现 mains-undo 撤销条，按 ⌘Z 不回滚选品，点「应用」才写入全局', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');
    const before = latest!.mains.length;
    expect(before).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getAllByTestId('group-delete')[0]);
    const afterDelete = before - 1;
    expect(screen.getAllByTestId('group-card')).toHaveLength(afterDelete);
    expect(screen.queryByTestId('mains-undo')).toBeNull();
    expect(latest!.mains.length).toBe(before);

    fireEvent.keyDown(document.body, { key: 'z', metaKey: true });
    expect(screen.getAllByTestId('group-card')).toHaveLength(afterDelete);

    fireEvent.click(screen.getByTestId('picker-list-apply'));
    await waitFor(() => expect(latest!.mains.length).toBe(afterDelete));
  });

  it('搜索框里按 ⌘Z：事件不被拦截，选品不被回滚', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');
    const before = latest!.mains.length;
    fireEvent.click(screen.getAllByTestId('group-delete')[0]);
    const afterDelete = before - 1;

    fireEvent.click(screen.getAllByRole('button', { name: '添加产品组' })[0]);
    await screen.findByTestId('picker-title');
    const search = screen.getByLabelText('搜索型号');
    fireEvent.change(search, { target: { value: 'pu' } });
    search.focus();

    const evt = new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true });
    search.dispatchEvent(evt);

    expect(evt.defaultPrevented).toBe(false);
    fireEvent.click(screen.getByTestId('picker-back'));
    await screen.findByTestId('group-card-list');
    expect(screen.getAllByTestId('group-card')).toHaveLength(afterDelete);
    expect(latest!.mains.length).toBe(before);
  });
});
