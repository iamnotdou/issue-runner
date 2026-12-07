export type ExecResult = { code: number; stdout: string; stderr: string };

/** Runs a command without blocking the event loop (keeps the dashboard responsive). */
export const exec = async (cmd: string[], cwd?: string): Promise<ExecResult> => {
  const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout: stdout.trim(), stderr: stderr.trim() };
};

export const execOrThrow = async (cmd: string[], cwd?: string): Promise<string> => {
  const result = await exec(cmd, cwd);
  if (result.code !== 0) throw new Error(`${cmd.slice(0, 3).join(" ")} failed: ${result.stderr || result.stdout}`);
  return result.stdout;
};

/** Single-quotes a value for a POSIX shell script. */
export const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;
