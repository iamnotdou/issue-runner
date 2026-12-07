import { useEffect, useRef, useState } from "react";
import { capturePane, resizeWindow } from "../tmux";

const POLL_MS = 400;

export type PanePreviewParams = {
  session: string;
  /** The tmux window to show; null shows nothing and stops polling. */
  window: string | null;
  width: number;
  height: number;
  /** Lines up into the window's history (0 = the live screen). */
  scrollBack: number;
};

export type PanePreviewReturnType = {
  /** One screenful, top to bottom, with tmux's colour codes kept. */
  lines: string[];
  /** False until the first capture lands, and when the window is gone. */
  ready: boolean;
  /** The last capture found no such window. */
  missing: boolean;
};

/**
 * A read-only view of one tmux window, re-captured a few times a second.
 * The window is pinned to the preview's size so Claude Code draws for it
 * (attaching releases that again: see `releaseWindowSize`).
 */
export const usePanePreview = ({
  session,
  window,
  width,
  height,
  scrollBack,
}: PanePreviewParams): PanePreviewReturnType => {
  const [lines, setLines] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [missing, setMissing] = useState(false);
  const last = useRef("");

  useEffect(() => {
    setLines([]);
    setReady(false);
    setMissing(false);
    last.current = "";
    if (!window || width < 10 || height < 2) return;
    let alive = true;
    let running = false;
    const tick = async (): Promise<void> => {
      if (running) return;
      running = true;
      try {
        const shot = await capturePane(session, window, scrollBack);
        if (!alive) return;
        if (!shot) {
          setReady(false);
          setMissing(true);
          return;
        }
        setMissing(false);
        if (shot.clients === 0 && (shot.width !== width || shot.height !== height)) {
          // New, or someone attached and resized it since: pin it to the preview again.
          // Never while a terminal is attached to it — that would squeeze their view.
          await resizeWindow(session, window, width, height);
        }
        const screen = shot.lines.slice(0, height);
        const key = screen.join("\n");
        if (key !== last.current) {
          last.current = key;
          setLines(screen);
        }
        setReady(true);
      } finally {
        running = false;
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [session, window, width, height, scrollBack]);

  return { lines, ready, missing };
};
