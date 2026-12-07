import type { MutableRefObject } from "react";
import { useCallback } from "react";
import { useSyncedState } from "./use-synced-state";

export type ListNavState = {
  cursor: number;
  offset: number;
  selected: ReadonlySet<number>;
};

type ListNavAction =
  | { type: "move"; to: number | "up" | "down" | "pageUp" | "pageDown" | "end"; count: number; height: number }
  | { type: "scroll"; delta: number; count: number; height: number }
  | { type: "toggleCurrent"; ids: number[]; height: number }
  | { type: "toggleAll"; ids: number[] }
  | { type: "clear" }
  | { type: "reset" };

const clampInto = (state: ListNavState, next: number, count: number, height: number): ListNavState => {
  const cursor = Math.max(0, Math.min(count - 1, next));
  let offset = state.offset;
  if (cursor < offset) offset = cursor;
  else if (cursor >= offset + height) offset = cursor - height + 1;
  return { ...state, cursor, offset };
};

export const reducer = (state: ListNavState, action: ListNavAction): ListNavState => {
  switch (action.type) {
    case "move": {
      const { to, count, height } = action;
      const target =
        to === "up"
          ? state.cursor - 1
          : to === "down"
            ? state.cursor + 1
            : to === "pageUp"
              ? state.cursor - height
              : to === "pageDown"
                ? state.cursor + height
                : to === "end"
                  ? count - 1
                  : to;
      return clampInto(state, target, count, action.height);
    }
    case "scroll": {
      // Moves only the viewport: the hovered item stays put even off-screen,
      // and the next cursor move scrolls back to it (clampInto).
      const { delta, count, height } = action;
      const offset = Math.max(0, Math.min(Math.max(0, count - height), state.offset + delta));
      return { ...state, offset };
    }
    case "toggleCurrent": {
      const id = action.ids[state.cursor];
      if (id === undefined) return state;
      const selected = new Set(state.selected);
      if (selected.has(id)) selected.delete(id);
      else selected.add(id);
      return clampInto({ ...state, selected }, state.cursor + 1, action.ids.length, action.height);
    }
    case "toggleAll": {
      const allOn = action.ids.length > 0 && action.ids.every((id) => state.selected.has(id));
      const selected = new Set(state.selected);
      for (const id of action.ids) {
        if (allOn) selected.delete(id);
        else selected.add(id);
      }
      return { ...state, selected };
    }
    case "clear":
      return { ...state, selected: new Set() };
    case "reset":
      return { ...state, cursor: 0, offset: 0 };
  }
};

/** List state plus a ref that is current even mid-chunk (see use-synced-state). */
export const useListNav = (): [ListNavState, (action: ListNavAction) => void, MutableRefObject<ListNavState>] => {
  const [nav, setNav, navRef] = useSyncedState<ListNavState>({ cursor: 0, offset: 0, selected: new Set<number>() });
  const dispatch = useCallback((action: ListNavAction) => setNav((prev) => reducer(prev, action)), [setNav]);
  return [nav, dispatch, navRef];
};
