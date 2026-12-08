// Config `notify`: a sound, a notification banner, or both, when something
// needs you or finishes. macOS only (afplay, osascript); elsewhere it does
// nothing. Off unless configured. Never a reason for real work to fail.
import type { ActivityEvent, EventKind } from "./events";
import type { RepoContext } from "./repo";

/** Events worth interrupting for: work that finished, and work that stopped. */
export const NOTIFY_KINDS: ReadonlySet<EventKind> = new Set([
  "fixer-done",
  "verified",
  "failed",
  "blocked",
  "checks-failed",
  "review-verdict",
  "merged",
  "merge-failed",
  "find-finished",
  "problem",
]);

const BAD: ReadonlySet<EventKind> = new Set(["failed", "blocked", "checks-failed", "merge-failed", "problem"]);

/** A review that does not clear the merge sounds like what it is. */
const isBad = (event: Pick<ActivityEvent, "kind" | "text">): boolean =>
  BAD.has(event.kind) || (event.kind === "review-verdict" && !/^\s*(MERGE|READY)\b/i.test(event.text));

const SOUND = { good: "/System/Library/Sounds/Glass.aiff", bad: "/System/Library/Sounds/Basso.aiff" };

/** AppleScript string literal: backslashes and quotes escaped, one line. */
const quoted = (text: string): string => `"${text.replace(/[\\"]/g, "\\$&").replace(/\s+/g, " ")}"`;

/** The commands that tell the user about `event`; none when it is not worth it, or not on macOS. */
export const notifyCommands = (
  mode: RepoContext["config"]["notify"],
  slug: string,
  event: Pick<ActivityEvent, "kind" | "issue" | "pr" | "text">,
  platform: string = process.platform,
): string[][] => {
  if (!mode || platform !== "darwin" || !NOTIFY_KINDS.has(event.kind)) return [];
  const commands: string[][] = [];
  if (mode !== "banner") commands.push(["afplay", isBad(event) ? SOUND.bad : SOUND.good]);
  if (mode !== "sound") {
    const where = event.issue ? `#${event.issue}` : event.pr ? `PR #${event.pr}` : slug;
    const body = `${where} ${event.kind}${event.text ? `: ${event.text}` : ""}`.slice(0, 200);
    commands.push([
      "osascript",
      "-e",
      `display notification ${quoted(body)} with title ${quoted(`issue-runner · ${slug}`)}`,
    ]);
  }
  return commands;
};

export const notify = (repo: RepoContext, event: Pick<ActivityEvent, "kind" | "issue" | "pr" | "text">): void => {
  for (const cmd of notifyCommands(repo.config?.notify, repo.slug, event)) {
    try {
      Bun.spawn(cmd, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
    } catch {
      // no afplay or osascript here
    }
  }
};
