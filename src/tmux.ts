import { exec, execOrThrow, shellQuote } from "./exec";

export const windowName = (issue: number): string => `issue-${issue}`;
export const verifierWindowName = (issue: number): string => `verify-${issue}`;

export const listWindows = async (session: string): Promise<Set<string>> => {
  const result = await exec(["tmux", "list-windows", "-t", `=${session}`, "-F", "#{window_name}"]);
  return new Set(result.code === 0 ? result.stdout.split("\n").filter(Boolean) : []);
};

/**
 * A tmux target for one window. Both parts are exact (`=`): without it tmux
 * falls back to a prefix match, and `issue-1` would mean `issue-12` whenever
 * `issue-1` itself has no window.
 */
export const windowTarget = (session: string, name: string): string => `=${session}:=${name}`;

/**
 * What a window runs. tmux hands this one string to a shell, so the script's
 * path is quoted: unquoted, a space anywhere in it (the runner home is in it)
 * made zsh run the part before the space, and the window closed at once.
 */
export const windowCommand = (script: string): string => `/bin/zsh ${shellQuote(script)}`;

/** Opens a detached window running `script`, creating the session on first use. */
export const openWindow = async (session: string, name: string, cwd: string, script: string): Promise<void> => {
  const hasSession = (await exec(["tmux", "has-session", "-t", `=${session}`])).code === 0;
  const command = windowCommand(script);
  if (hasSession) {
    await execOrThrow(["tmux", "new-window", "-d", "-t", `=${session}:`, "-n", name, "-c", cwd, command]);
  } else {
    await execOrThrow([
      "tmux",
      "new-session",
      "-d",
      "-s",
      session,
      "-n",
      name,
      "-c",
      cwd,
      "-x",
      "200",
      "-y",
      "50",
      command,
    ]);
  }
};

export const killWindow = async (session: string, name: string): Promise<void> => {
  await exec(["tmux", "kill-window", "-t", windowTarget(session, name)]);
};

/**
 * The tmux command that types `line` into a window as it was written. The
 * `--` ends tmux's own options: without it a line that starts with `-`
 * ("- also update the changelog") is read as a flag and nothing is typed.
 */
export const typeLineCommand = (target: string, line: string): string[] => [
  "tmux",
  "send-keys",
  "-t",
  target,
  "-l",
  "--",
  line.replace(/\s*\n\s*/g, " "),
];

/** Types one line into a window (a Claude prompt waiting for input) and submits it. */
export const sendLine = async (session: string, name: string, line: string): Promise<void> => {
  const target = windowTarget(session, name);
  await execOrThrow(typeLineCommand(target, line));
  await Bun.sleep(300);
  await execOrThrow(["tmux", "send-keys", "-t", target, "Enter"]);
};

/** `clients`: terminals attached to the window right now (its size is theirs then). */
export type PaneCapture = { width: number; height: number; clients: number; lines: string[] };

const SIZE_MARK = "@@ir-size@@";

/** `display -p` size line + `capture-pane` output → the window size and its screen lines. */
export const parseCapture = (stdout: string): PaneCapture | null => {
  const newline = stdout.indexOf("\n");
  const head = newline < 0 ? stdout : stdout.slice(0, newline);
  const match = head.match(new RegExp(`^${SIZE_MARK}(\\d+)x(\\d+) (\\d+)$`));
  if (!match) return null;
  const body = newline < 0 ? "" : stdout.slice(newline + 1);
  const lines = body.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return { width: Number(match[1]), height: Number(match[2]), clients: Number(match[3]), lines };
};

/**
 * One window's screen with its colours, plus the window's size, in one tmux
 * call. `scrollBack` > 0 looks that many lines up into the history.
 */
export const capturePane = async (session: string, name: string, scrollBack = 0): Promise<PaneCapture | null> => {
  const target = windowTarget(session, name);
  // From `scrollBack` lines up to the bottom; the caller shows the first screenful.
  const range = scrollBack > 0 ? ["-S", String(-scrollBack)] : [];
  const result = await exec([
    "tmux",
    "display-message",
    "-p",
    "-t",
    target,
    `${SIZE_MARK}#{window_width}x#{window_height} #{window_active_clients}`,
    ";",
    "capture-pane",
    "-p",
    "-e",
    "-t",
    target,
    ...range,
  ]);
  return result.code === 0 ? parseCapture(result.stdout) : null;
};

/** Pins a window to a size (tmux then keeps it there: `window-size` becomes manual). */
export const resizeWindow = async (session: string, name: string, width: number, height: number): Promise<void> => {
  await exec(["tmux", "resize-window", "-t", windowTarget(session, name), "-x", String(width), "-y", String(height)]);
};

/** Undoes `resizeWindow`: the window follows the size of whoever attaches again. */
export const releaseWindowSize = async (session: string, name: string): Promise<void> => {
  await exec(["tmux", "set-option", "-w", "-u", "-t", windowTarget(session, name), "window-size"]);
};
