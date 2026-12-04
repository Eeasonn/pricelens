// ============================================================
// 2026-12-04 审计修复 D-18 · Esc 分层把「已隐藏的 Modal 根节点」当成在场弹层。
// 现象：点开页头「数据口径说明」再关掉之后，打开「产业与产品」浮窗按 Esc 关不掉；编辑态回不到列表；
// 推荐浮框、换色 chip、看板配置 chip、图表工具浮层按 Esc 也都不关，刷新才恢复。
// 根因：antdEscLayerOpen / innerLayerOpen 用裸选择器 .ant-modal-root 判定「Modal 在场」，而 antd Modal
// 关闭后（rc-dialog Portal autoDestroy=false）.ant-modal-root 仍留在文档里，只是 .ant-modal-wrap 被置
// display: none。审计的结论只读了源码；这里用真实 <DataHelpModal> 在 jsdom 里复现同一幕。
// jsdom 不会自己结束 CSS 过渡：关闭后手动派发 transitionend，等同浏览器里退场动画收尾后的 DOM。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import DataHelpModal from '../DataHelpModal';
import { innerLayerOpen, useTopEscClose } from '../ProductPicker/pickerBits';
import ProductPickerFlyout from '../ProductPicker/ProductPickerModal';
import { SlotUiProvider } from '../ProductPicker/slotUi';
import { FiltersProvider } from '../../state/FiltersContext';

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: false, media: query, onchange: null,
      addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    })),
  });
});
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
  document.body.focus();
});

/** 打开再关闭「数据口径说明」，停在浏览器里退场动画收尾后的状态：
 *  .ant-modal-root 仍在文档里、.ant-modal-wrap 为 display: none */
const openAndCloseHelp = async (): Promise<void> => {
  const { rerender } = render(<DataHelpModal open onClose={() => undefined} />);
  expect(innerLayerOpen()).toBe(true); // 弹窗开着 = 在场弹层
  rerender(<DataHelpModal open={false} onClose={() => undefined} />);
  await waitFor(() => {
    const modal = document.querySelector('.ant-modal');
    if (!modal?.className.includes('-leave-active')) throw new Error('退场动画未开始');
  });
  fireEvent.transitionEnd(document.querySelector('.ant-modal-mask') as HTMLElement);
  fireEvent.transitionEnd(document.querySelector('.ant-modal') as HTMLElement);
  await waitFor(() => {
    const wrap = document.querySelector('.ant-modal-wrap') as HTMLElement | null;
    if (!wrap || wrap.style.display !== 'none') throw new Error('弹窗尚未隐藏');
  });
};

/** 最小浮层：trigger 打开；useTopEscClose 在 document 捕获阶段响应 Esc */
function Layer({ children }: { children: (close: () => void) => React.ReactElement }): React.ReactElement {
  const [open, setOpen] = useState(false);
  useTopEscClose(open, () => setOpen(false));
  return (
    <div>
      <button type="button" data-testid="trigger" onClick={() => setOpen(true)}>触发</button>
      {open && children(() => setOpen(false))}
    </div>
  );
}

describe('D-18 · 隐藏的 Modal 不算在场弹层', () => {
  it('前提复现：口径说明关闭后 .ant-modal-root 仍留在文档里（wrap 已 display: none）', async () => {
    await openAndCloseHelp();
    expect(document.querySelector('.ant-modal-root')).toBeTruthy();
    expect((document.querySelector('.ant-modal-wrap') as HTMLElement).style.display).toBe('none');
  });

  it('innerLayerOpen：弹窗开着为真，关闭后为假（修复后）', async () => {
    await openAndCloseHelp();
    expect(innerLayerOpen()).toBe(false);
  });

  it('useTopEscClose：文档里有隐藏的 Modal 根节点时，Esc 照常关本层并归还焦点', async () => {
    await openAndCloseHelp();
    render(
      <Layer>
        {() => <button type="button" data-testid="inside">弹层内按钮</button>}
      </Layer>,
    );
    const trigger = screen.getByTestId('trigger');
    trigger.focus();
    fireEvent.click(trigger);
    (screen.getByTestId('inside') as HTMLElement).focus();

    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });

    expect(screen.queryByTestId('inside')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('真实选品浮窗：开关过口径说明后，Esc 仍能关掉「产业与产品」浮窗', async () => {
    await openAndCloseHelp();
    const onOpenChange = vi.fn();
    render(
      <FiltersProvider>
        <SlotUiProvider>
          <ProductPickerFlyout open onOpenChange={onOpenChange}>
            <button type="button">产业与产品</button>
          </ProductPickerFlyout>
        </SlotUiProvider>
      </FiltersProvider>,
    );
    await screen.findByTestId('product-picker-dropdown');

    fireEvent.keyDown(document.body, { key: 'Escape' });

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('退场动画进行中（弹窗还没隐掉）仍算在场：Esc 不落到外层', async () => {
    const { rerender } = render(<DataHelpModal open onClose={() => undefined} />);
    rerender(<DataHelpModal open={false} onClose={() => undefined} />);
    await waitFor(() => {
      const modal = document.querySelector('.ant-modal');
      if (!modal?.className.includes('-leave-active')) throw new Error('退场动画未开始');
    });
    // 不派发 transitionend = 动画还在播：此时 Modal 仍算在场弹层
    expect(innerLayerOpen()).toBe(true);
  });
});
