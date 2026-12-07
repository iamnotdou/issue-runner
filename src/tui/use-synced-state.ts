import type { MutableRefObject } from "react";
import { useCallback, useRef, useState } from "react";

/**
 * State whose latest value is readable immediately through `ref`. Ink hands
 * key presses to the handler from the previous render, so a key that lands
 * right after a mode change must read the mode from the ref, not the closure.
 */
export const useSyncedState = <T>(initial: T): [T, (next: T | ((prev: T) => T)) => void, MutableRefObject<T>] => {
  const [value, setValue] = useState<T>(initial);
  const ref = useRef<T>(initial);
  const set = useCallback((next: T | ((prev: T) => T)): void => {
    const resolved = typeof next === "function" ? (next as (prev: T) => T)(ref.current) : next;
    ref.current = resolved;
    setValue(resolved);
  }, []);
  return [value, set, ref];
};
