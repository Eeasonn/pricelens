import type { ReactNode } from 'react';
import type { ModalFunc } from 'antd/es/modal/confirm';
import type { ModalFuncProps } from 'antd/es/modal/interface';
import { color, space } from '../theme/tokens';

export const confirmCancelDefaults = {
  autoFocusButton: 'cancel',
  focusTriggerAfterClose: true,
  cancelText: '取消',
} as const satisfies Partial<ModalFuncProps>;

interface ConfirmActionOptions {
  title: string;
  object: string;
  count?: number;
  unit?: string;
  impact: ReactNode;
  okText: string;
  danger?: boolean;
  restoreFocus?: HTMLElement | null;
  fallbackFocus?: HTMLElement | null;
}

interface ConfirmModalApi {
  confirm: ModalFunc;
}

export function confirmAction(modal: ConfirmModalApi, options: ConfirmActionOptions): Promise<boolean> {
  const trigger = options.restoreFocus === undefined
    ? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    : options.restoreFocus;
  return new Promise((resolve) => {
    let settled = false;
    const settle = (confirmed: boolean): void => {
      if (settled) return;
      settled = true;
      resolve(confirmed);
      window.setTimeout(() => {
        const canFocus = (element: HTMLElement | null): boolean =>
          Boolean(element?.isConnected && !element.hasAttribute('disabled') && !element.classList.contains('ant-btn-loading'));
        const target = canFocus(trigger) ? trigger : options.fallbackFocus;
        if (canFocus(target ?? null)) target?.focus();
      }, 0);
    };
    modal.confirm({
      ...confirmCancelDefaults,
      focusTriggerAfterClose: false,
      title: options.title,
      content: (
        <div style={{ display: 'flex', flexDirection: 'column', gap: space.xs, fontSize: 12 }}>
          <span style={{ color: color.ink, fontWeight: 500 }}>
            {options.object}
            {options.count != null ? ` · ${options.count.toLocaleString('en-US')} ${options.unit ?? '项'}` : ''}
          </span>
          <span style={{ color: color.body }}>{options.impact}</span>
        </div>
      ),
      okText: options.okText,
      okButtonProps: { danger: options.danger ?? true },
      onOk: () => settle(true),
      onCancel: () => settle(false),
    });
  });
}
