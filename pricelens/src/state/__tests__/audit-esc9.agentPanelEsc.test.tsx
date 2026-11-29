// ============================================================
// 2026-11-29 审计待核 9：Agent 面板开着时，页面任意位置按 Esc 都会关掉面板——
// AgentContext 的 window keydown 不看事件目标：在输入框里按 Esc 取消输入法 / 清空草稿、
// 在下拉或弹层里按 Esc 关那一层，都会连带把整个 Agent 面板关掉。
// 契约：事件目标是 INPUT / TEXTAREA / SELECT / contentEditable，或事件已被别的层处理过
//（defaultPrevented）时不关面板；在页面空白处按 Esc 仍关。
// ============================================================
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

vi.mock('../../components/AlertCenter', () => ({ useAlerts: () => [] }));

import { AgentProvider, useAgent } from '../AgentContext';
import { FiltersProvider } from '../FiltersContext';
import { PageProvider } from '../PageContext';

let openAgentPanel: () => void;
function Probe() {
  const { open, openAgent } = useAgent();
  openAgentPanel = () => openAgent('dock');
  return (
    <div>
      <div data-testid="open-state">{open ? 'open' : 'closed'}</div>
      <input data-testid="plain-input" aria-label="普通输入框" />
      <div data-testid="editable" contentEditable role="textbox" aria-label="可编辑区" />
      <button type="button" data-testid="blank">页面空白处</button>
    </div>
  );
}
const wrapper = ({ children }: { children: ReactNode }) => (
  <PageProvider><FiltersProvider><AgentProvider>{children}</AgentProvider></FiltersProvider></PageProvider>
);

const state = (): string => screen.getByTestId('open-state').textContent ?? '';

beforeEach(() => {
  if (!window.localStorage) {
    const values = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', { configurable: true, value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, String(value)); },
      removeItem: (key: string) => { values.delete(key); },
      clear: () => values.clear(), key: () => null, get length() { return values.size; },
    } });
  }
  window.history.replaceState(null, '', '/?p=dashboard');
  window.localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
});

describe('待核 9 · Esc 与 Agent 面板', () => {
  it('在普通输入框里按 Esc：面板不关（输入框自己处理）', () => {
    render(<Probe />, { wrapper });
    act(() => openAgentPanel());
    expect(state()).toBe('open');
    fireEvent.keyDown(screen.getByTestId('plain-input'), { key: 'Escape', code: 'Escape', keyCode: 27 });
    expect(state()).toBe('open');
  });

  it('在 contentEditable 里按 Esc：面板不关', () => {
    render(<Probe />, { wrapper });
    act(() => openAgentPanel());
    fireEvent.keyDown(screen.getByTestId('editable'), { key: 'Escape', code: 'Escape', keyCode: 27 });
    expect(state()).toBe('open');
  });

  it('事件已被别的层处理（defaultPrevented）：面板不关', () => {
    render(<Probe />, { wrapper });
    act(() => openAgentPanel());
    // 真实地把事件标成「已处理」：模拟更内层的下拉 / 弹层在冒泡途中调了 preventDefault
    const el = screen.getByTestId('blank');
    el.addEventListener('keydown', (e) => e.preventDefault(), { once: true });
    fireEvent.keyDown(el, { key: 'Escape', code: 'Escape', keyCode: 27, cancelable: true });
    expect(state()).toBe('open');
  });

  it('在页面空白处 / 按钮上按 Esc：面板照常关闭（既有行为不变）', () => {
    render(<Probe />, { wrapper });
    act(() => openAgentPanel());
    expect(state()).toBe('open');
    fireEvent.keyDown(screen.getByTestId('blank'), { key: 'Escape', code: 'Escape', keyCode: 27 });
    expect(state()).toBe('closed');
  });

  it('在 body 上按 Esc（无明确目标）：面板关闭', () => {
    render(<Probe />, { wrapper });
    act(() => openAgentPanel());
    fireEvent.keyDown(document.body, { key: 'Escape', code: 'Escape', keyCode: 27 });
    expect(state()).toBe('closed');
  });
});
