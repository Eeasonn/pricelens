// ============================================================
// 页面本地视图态跨页保留（P1-5「打开即上次分析状态」）：页面切换会重挂载
// （App 按 page key 重挂），全局筛选之外的本页视图态（槽位/同步/查看窗口/
// 分图合并等）此前切页即丢——本 hook 以 sessionStorage 按键存取（键前缀
// LPL3.view.*，JSON 序列化），语义与 useState 完全一致（函数式更新同款）。
// 会话口径：sessionStorage = 页签级，会话内跨页保留；页签关闭即弃，不引入
// 新的 localStorage 键。读写失败（隐私模式/受限环境/坏 JSON）静默兜底。
// ============================================================
import { useCallback, useEffect, useRef, useState } from 'react';

/** 会话视图态键前缀（与 localStorage 登记表 LPL3.* 同族、独立命名空间） */
export const VIEW_STATE_PREFIX = 'LPL3.view.';

const viewStateListeners = new Map<string, Set<() => void>>();

/** 订阅同页跨组件视图态变更（如 ⚙ 设置切「缺周沿用」→ 同页 TrendTables 实时联动） */
export function subscribePageViewState(key: string, fn: () => void): () => void {
  let set = viewStateListeners.get(key);
  if (!set) {
    set = new Set();
    viewStateListeners.set(key, set);
  }
  set.add(fn);
  return () => {
    set?.delete(fn);
    if (set && set.size === 0) viewStateListeners.delete(key);
  };
}

function notifyPageViewState(key: string): void {
  const set = viewStateListeners.get(key);
  if (!set || set.size === 0) return;
  for (const fn of [...set]) fn();
}

/** 基本形状校验：读到的值须与 initializer 产出的默认值结构同类——
 *  数组对数组、普通对象对普通对象、基本类型对同类型；默认值为 null 的可空
 *  状态（如查看窗口）按对象口径放行（数组/对象），杜绝换版后的错型值进图 */
function shapeMatches(defaultValue: unknown, value: unknown, validate?: (v: unknown) => boolean): boolean {
  if (value === null) return validate ? validate(null) : defaultValue === null;
  if (value === undefined) return false;
  if (Array.isArray(defaultValue)) return Array.isArray(value);
  if (defaultValue === null) return typeof value === 'object';
  if (typeof defaultValue === 'object') return typeof value === 'object' && !Array.isArray(value);
  return typeof value === typeof defaultValue;
}

/** Tuple 校验辅助：windowIds 等 [string, string] 可空键使用，拒绝 {} 等伪数组对象 */
export const isStringPair = (v: unknown): v is [string, string] =>
  Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'string';

/** 读：无值/坏 JSON/结构不符 → initializer 兜底（全部静默，不抛错） */
export function readPageViewState<T>(key: string, initializer: () => T, validate?: (v: unknown) => v is T): T {
  const fallback = initializer();
  try {
    if (typeof sessionStorage === 'undefined') return fallback;
    const raw = sessionStorage.getItem(VIEW_STATE_PREFIX + key);
    if (raw == null) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!shapeMatches(fallback, parsed, validate)) return fallback;
    if (validate && !validate(parsed)) return fallback;
    return parsed as T;
  } catch {
    return fallback;
  }
}

/** 写：JSON 序列化落 sessionStorage（value === undefined 时移除该键）并通知同页所有同键订阅者；失败静默 */
export function writePageViewState<T>(key: string, value: T): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      if (value === undefined) {
        sessionStorage.removeItem(VIEW_STATE_PREFIX + key);
      } else {
        sessionStorage.setItem(VIEW_STATE_PREFIX + key, JSON.stringify(value));
      }
    }
  } catch {
    /* 静默兜底 */
  }
  notifyPageViewState(key);
}

/** setState 取值语义：函数式更新传当前值，否则直接取值 */
export function nextState<T>(prev: T, v: T | ((p: T) => T)): T {
  return typeof v === 'function' ? (v as (p: T) => T)(prev) : v;
}

/** 页面视图态（会话内跨页保留 + 同页跨组件实时联动）：签名与 useState 完全一致；
 *  每次写入同步落 sessionStorage 并广播给同键订阅者。瞬态（悬停/拖动中）不要用本 hook。 */
export default function usePageViewState<T>(
  key: string,
  initializer: () => T,
  validate?: (v: unknown) => v is T,
): [T, (v: T | ((p: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => readPageViewState(key, initializer, validate));
  const valueRef = useRef(value);
  valueRef.current = value;
  const initRef = useRef(initializer);
  initRef.current = initializer;
  const validateRef = useRef(validate);
  validateRef.current = validate;
  const selfWritingRef = useRef(false);

  useEffect(() => {
    const sync = () => {
      if (selfWritingRef.current) return;
      const fresh = readPageViewState(key, initRef.current, validateRef.current);
      if (Object.is(valueRef.current, fresh)) return;
      try {
        if (JSON.stringify(valueRef.current) === JSON.stringify(fresh)) return;
      } catch {
        /* 不可序列化时直接更新 */
      }
      valueRef.current = fresh;
      setValue(fresh);
    };
    sync();
    return subscribePageViewState(key, sync);
  }, [key]);

  const set = useCallback(
    (v: T | ((p: T) => T)) => {
      const next = nextState(valueRef.current, v);
      valueRef.current = next;
      setValue(next);
      selfWritingRef.current = true;
      try {
        writePageViewState(key, next);
      } finally {
        selfWritingRef.current = false;
      }
    },
    [key],
  );
  return [value, set];
}
