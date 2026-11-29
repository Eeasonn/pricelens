// ============================================================
// 2026-11-29 审计修复 P2-24 · useTopEscClose 的让位契约（hook 层）：
// - 带 data-esc-self 标记的控件自己响应 Esc（如还原草稿再失焦）→ 本层让位：不拦事件、
//   不抢焦点、不关层。否则输入框自己的分支不执行，焦点又被还给触发器 → 输入框失焦提交草稿。
// - 没标记的输入控件（图例搜索 / 选品搜索框，自己不处理 Esc）→ 照常由本层关闭。
//   不能按「目标是输入框」一律让位——那会把第一百九十轮修掉的 Esc 死区带回来
//   （打开图例搜索浮层即聚焦搜索框，Esc 就谁都不关）。
// - 非输入处 Esc：既有行为不变（关层 + 焦点归还触发器）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { useTopEscClose } from '../pickerBits';

afterEach(() => {
  cleanup();
  document.body.focus();
});

/** 最小浮层：trigger 打开；children 渲染在文档里（同 DOM 树，便于断言） */
function Layer(props: { children: (close: () => void) => React.ReactElement }): React.ReactElement {
  const [open, setOpen] = useState(false);
  useTopEscClose(open, () => setOpen(false));
  return (
    <div>
      <button type="button" data-testid="trigger" onClick={() => setOpen(true)}>
        触发
      </button>
      {open && props.children(() => setOpen(false))}
    </div>
  );
}

describe('useTopEscClose · 自管 Esc 的控件（data-esc-self）', () => {
  it('带标记的输入框：自己的 Esc 分支执行（还原草稿 + 失焦），本层不关、不抢焦点', () => {
    function DraftInput(): React.ReactElement {
      const [draft, setDraft] = useState('100');
      return (
        <input
          data-testid="self-input"
          data-esc-self
          aria-label="自管输入框"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            setDraft('100');
            e.currentTarget.blur();
          }}
        />
      );
    }
    render(
      <Layer>
        {(close) => (
          <div data-testid="panel">
            <DraftInput />
            <button type="button" onClick={close}>
              关
            </button>
          </div>
        )}
      </Layer>,
    );
    const trigger = screen.getByTestId('trigger');
    trigger.focus();
    fireEvent.click(trigger);
    const input = screen.getByLabelText('自管输入框') as HTMLInputElement;
    input.focus();
    fireEvent.change(input, { target: { value: '250' } });

    fireEvent.keyDown(input, { key: 'Escape' });

    expect(input.value).toBe('100');
    expect(screen.getByTestId('panel')).toBeTruthy(); // 本层没关
    expect(document.activeElement).not.toBe(trigger); // 焦点没被抢走还给触发器（输入框自己失焦 → body）
  });

  it('带标记的输入框还原后，在非输入处再按 Esc：本层关闭、焦点归还触发器', () => {
    const onSelfEsc = vi.fn();
    function DraftInput(): React.ReactElement {
      const ref = useRef<HTMLInputElement>(null);
      return (
        <input
          ref={ref}
          data-testid="self-input"
          data-esc-self
          aria-label="自管输入框"
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            onSelfEsc();
            e.currentTarget.blur();
          }}
        />
      );
    }
    render(
      <Layer>
        {() => <DraftInput />}
      </Layer>,
    );
    const trigger = screen.getByTestId('trigger');
    trigger.focus();
    fireEvent.click(trigger);
    const input = screen.getByLabelText('自管输入框');
    (input as HTMLInputElement).focus();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onSelfEsc).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('自管输入框')).toBeTruthy();

    fireEvent.keyDown(document.body, { key: 'Escape' });

    expect(onSelfEsc).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText('自管输入框')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe('useTopEscClose · 未标记的输入控件照常由本层关闭（搜索框不死区）', () => {
  it('普通输入框（自己不处理 Esc）里按 Esc：本层关闭、焦点归还触发器', () => {
    render(
      <Layer>
        {() => <input data-testid="search" aria-label="搜索" autoFocus />}
      </Layer>,
    );
    const trigger = screen.getByTestId('trigger');
    trigger.focus();
    fireEvent.click(trigger);
    const search = screen.getByLabelText('搜索');
    expect(document.activeElement).toBe(search);

    fireEvent.keyDown(search, { key: 'Escape', code: 'Escape' });

    expect(screen.queryByLabelText('搜索')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('标记打在祖先上也算（复合控件：外层容器声明自管，内部任一输入框命中）', () => {
    render(
      <Layer>
        {() => (
          <div data-esc-self>
            <input data-testid="inner" aria-label="内层输入" />
          </div>
        )}
      </Layer>,
    );
    fireEvent.click(screen.getByTestId('trigger'));
    fireEvent.keyDown(screen.getByLabelText('内层输入'), { key: 'Escape' });
    expect(screen.getByLabelText('内层输入')).toBeTruthy();
  });
});

describe('useTopEscClose · 非输入处 Esc：既有行为不变', () => {
  it('焦点在弹层内按钮上按 Esc：关闭并归还焦点', () => {
    render(
      <Layer>
        {() => <button type="button" data-testid="inside">弹层内按钮</button>}
      </Layer>,
    );
    const trigger = screen.getByTestId('trigger');
    trigger.focus();
    fireEvent.click(trigger);
    const inside = screen.getByTestId('inside');
    inside.focus();

    fireEvent.keyDown(inside, { key: 'Escape' });

    expect(screen.queryByTestId('inside')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
