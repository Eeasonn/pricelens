import { beforeEach } from 'vitest';
import { startAuthSession } from '../auth/session';
import { clearMainsUndo } from '../components/ProductPicker/mainsUndoStore';

// jsdom does not implement layout observers or element scrolling. Real viewport
// anchoring is verified in Chromium; component tests still exercise the runtime.
// Install after each test module has had a chance to supply its own layout-aware
// observer (chart geometry suites do so at module scope).
beforeEach(() => {
  if (typeof window === 'undefined') return;
  // 登录门（2026-11-28）：应用级测试默认视为已登录。渲染 <App /> 的套件会在各自的
  // beforeEach 里清空 / 替换 sessionStorage，所以这里走 startAuthSession()——它同时写
  // 存储与内存副本，内存副本不随清空丢失。登录门自身的用例在 beforeEach 里先
  // clearAuthSession() 再断言未登录态。
  startAuthSession();
  clearMainsUndo(); // 选品撤销条是模块级单例：每个用例从「无可撤销」开始
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class implements ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  }
  if (!HTMLElement.prototype.scrollTo) {
    HTMLElement.prototype.scrollTo = function (options: ScrollToOptions | number = {}, y?: number) {
      this.scrollTop = typeof options === 'number' ? y ?? 0 : options.top ?? this.scrollTop;
      this.scrollLeft = typeof options === 'number' ? options : options.left ?? this.scrollLeft;
    };
  }
});
