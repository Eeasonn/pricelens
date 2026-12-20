import { useCallback, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';

interface GuardKeyboardEvent {
  key: string;
  nativeEvent?: { isComposing?: boolean; keyCode?: number; stopPropagation?: () => void };
  preventDefault: () => void;
  stopPropagation: () => void;
}

export function isImeKeyboardEvent(event: GuardKeyboardEvent): boolean {
  return Boolean(event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229);
}

export function consumeImeKeyboardEvent(event: GuardKeyboardEvent): boolean {
  if (!isImeKeyboardEvent(event)) return false;
  event.preventDefault();
  event.stopPropagation();
  event.nativeEvent?.stopPropagation?.();
  return true;
}

export function useInlineEditGuard() {
  const stateRef = useRef({ active: false, pending: false, epoch: 0 });

  const start = useCallback((): void => {
    const state = stateRef.current;
    state.epoch += 1;
    state.active = true;
    state.pending = false;
  }, []);

  const cancel = useCallback((): void => {
    const state = stateRef.current;
    state.epoch += 1;
    state.active = false;
    state.pending = false;
  }, []);

  const submit = useCallback((commit: () => void | Promise<void>): boolean => {
    const state = stateRef.current;
    if (!state.active || state.pending) return false;
    state.pending = true;
    const epoch = state.epoch;
    let result: void | Promise<void>;
    try {
      result = commit();
    } catch (error) {
      if (stateRef.current.epoch === epoch) stateRef.current.pending = false;
      throw error;
    }
    if (result && typeof result.then === 'function') {
      void result.then(
        () => {
          if (stateRef.current.epoch === epoch) stateRef.current.pending = false;
        },
        () => {
          if (stateRef.current.epoch === epoch) stateRef.current.pending = false;
        },
      );
    } else {
      state.active = false;
      state.pending = false;
    }
    return true;
  }, []);

  const handleKeyDown = useCallback(
    <T extends HTMLElement>(
      event: ReactKeyboardEvent<T>,
      handlers: { submit: () => void | Promise<void>; cancel?: () => void; busy?: boolean },
    ): void => {
      if (event.key === 'Escape') {
        if (handlers.busy) return;
        event.preventDefault();
        event.stopPropagation();
        cancel();
        handlers.cancel?.();
        return;
      }
      if (event.key !== 'Enter') return;
      if (consumeImeKeyboardEvent(event)) return;
      event.preventDefault();
      if (handlers.busy) return;
      submit(handlers.submit);
    },
    [cancel, submit],
  );

  const handleBlur = useCallback(
    (commit: () => void | Promise<void>): void => {
      submit(commit);
    },
    [submit],
  );

  return { start, cancel, submit, handleKeyDown, handleBlur };
}
