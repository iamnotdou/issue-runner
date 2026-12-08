// What a session window runs: the launch script, wherever the runner home is.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { windowCommand } from "../src/tmux";

describe("a window's command", () => {
  test("quotes the script's path", () => {
    expect(windowCommand("/home/me/.issue-runner/run.zsh")).toBe("/bin/zsh '/home/me/.issue-runner/run.zsh'");
    expect(windowCommand("/Users/it's me/run.zsh")).toBe("/bin/zsh '/Users/it'\\''s me/run.zsh'");
  });

  test("a shell runs the script when its path has a space, as tmux would", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "ir-open-")), "my home");
    mkdirSync(dir);
    const script = join(dir, "run.zsh");
    writeFileSync(script, `#!/bin/zsh\ntouch ${JSON.stringify(join(dir, "ran"))}\n`);
    // tmux passes the window's command to a shell (its `default-shell`); any POSIX shell splits it the same way.
    const r = Bun.spawnSync(["/bin/sh", "-c", windowCommand(script)], { stdout: "ignore", stderr: "ignore" });
    expect(r.exitCode).toBe(0);
    expect(existsSync(join(dir, "ran"))).toBe(true);
  });
});
