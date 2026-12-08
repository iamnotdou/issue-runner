import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { costOf, findTranscript, parseTranscript, priceFor, sessionUsage, shortTokens, shortUsd } from "../src/usage";

const line = (id: string, model: string, usage: Record<string, unknown>): string =>
  JSON.stringify({ type: "assistant", message: { id, model, usage } });

describe("transcript usage", () => {
  test("a message written as several lines is counted once, with its last usage", () => {
    const text = [
      line("m1", "claude-opus-5-5", { input_tokens: 10, output_tokens: 1 }),
      line("m1", "claude-opus-5-5", { input_tokens: 10, output_tokens: 50 }),
      line("m2", "claude-opus-5-5", { input_tokens: 5, output_tokens: 5, cache_read_input_tokens: 100 }),
      JSON.stringify({ type: "user", message: { content: 'mentions "usage"' } }),
      '{"type":"assistant","message":{"usage":{"input_tok', // cut off mid-write
    ].join("\n");
    expect(parseTranscript(text).byModel["claude-opus-5-5"]).toEqual({
      input: 15,
      output: 55,
      cacheRead: 100,
      cacheWrite5m: 0,
      cacheWrite1h: 0,
    });
  });

  test("cache writes are split by how long they are kept", () => {
    const u = parseTranscript(
      [
        line("a", "m", {
          cache_creation_input_tokens: 300,
          cache_creation: { ephemeral_1h_input_tokens: 200, ephemeral_5m_input_tokens: 100 },
        }),
        line("b", "m", { cache_creation_input_tokens: 40 }),
      ].join("\n"),
    ).byModel.m;
    expect(u?.cacheWrite1h).toBe(200);
    expect(u?.cacheWrite5m).toBe(140);
  });

  test("prices match the longest model prefix; cache prices default from input", () => {
    expect(
      priceFor("claude-opus-5-5-20260101", {
        "claude-opus-5": { input: 5, output: 25 },
        "claude-opus-5-5": { input: 4, output: 20 },
      })?.input,
    ).toBe(4);
    const cost = costOf({
      byModel: {
        "claude-sonnet-4-6": {
          input: 1_000_000,
          output: 1_000_000,
          cacheRead: 1_000_000,
          cacheWrite5m: 1_000_000,
          cacheWrite1h: 1_000_000,
        },
      },
    });
    // 3 + 15 + 0.3 + 3.75 + 6
    expect(cost.usd).toBeCloseTo(28.05, 5);
    expect(cost.unpriced).toEqual([]);
  });

  test("a listed cache-read price wins over the default; config overrides the table", () => {
    const usage = {
      byModel: { "claude-fable-5-2": { input: 0, output: 0, cacheRead: 1_000_000, cacheWrite5m: 0, cacheWrite1h: 0 } },
    };
    expect(costOf(usage).usd).toBeCloseTo(0.2, 5);
    expect(costOf(usage, { "claude-fable-5-2": { input: 1, output: 1 } }).usd).toBeCloseTo(0.1, 5);
  });

  test("a model without a price is named, not guessed", () => {
    const cost = costOf({
      byModel: { "some-other-model": { input: 10, output: 10, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 } },
    });
    expect(cost.usd).toBe(0);
    expect(cost.unpriced).toEqual(["some-other-model"]);
    expect(cost.tokens.input).toBe(10);
  });

  test("finds a session's transcript in whichever project folder holds it", () => {
    const dir = mkdtempSync(join(tmpdir(), "ir-usage-"));
    mkdirSync(join(dir, "-some-worktree"));
    writeFileSync(join(dir, "-some-worktree", "abc.jsonl"), `${line("m", "claude-haiku-5-5", { input_tokens: 7 })}\n`);
    expect(findTranscript("abc", dir)).toBe(join(dir, "-some-worktree", "abc.jsonl"));
    expect(findTranscript("nope", dir)).toBeNull();
    expect(sessionUsage("abc", dir)?.byModel["claude-haiku-5-5"]?.input).toBe(7);
    expect(sessionUsage("nope", dir)).toBeNull();
  });

  test("a growing transcript is read from where the last read stopped, a half-written line included", () => {
    const dir = mkdtempSync(join(tmpdir(), "ir-usage-"));
    mkdirSync(join(dir, "p"));
    const file = join(dir, "p", "grow.jsonl");
    const whole = line("m2", "claude-haiku-5-5", { input_tokens: 5 });
    writeFileSync(file, `${line("m1", "claude-haiku-5-5", { input_tokens: 7 })}\n${whole.slice(0, 30)}`);
    expect(sessionUsage("grow", dir)?.byModel["claude-haiku-5-5"]?.input).toBe(7);
    appendFileSync(file, `${whole.slice(30)}\n${line("m1", "claude-haiku-5-5", { input_tokens: 9 })}\n`);
    // m2 completed, and m1's later line replaces its earlier usage.
    expect(sessionUsage("grow", dir)?.byModel["claude-haiku-5-5"]?.input).toBe(14);
  });

  test("a session without a transcript is not searched for again right away", () => {
    const dir = mkdtempSync(join(tmpdir(), "ir-usage-"));
    mkdirSync(join(dir, "p"));
    expect(findTranscript("late", dir, 1_000)).toBeNull();
    writeFileSync(join(dir, "p", "late.jsonl"), "");
    expect(findTranscript("late", dir, 2_000)).toBeNull();
    expect(findTranscript("late", dir, 60_000)).toBe(join(dir, "p", "late.jsonl"));
  });

  test("short forms", () => {
    expect(shortTokens(950)).toBe("950");
    expect(shortTokens(12_340)).toBe("12.3k");
    expect(shortTokens(456_000)).toBe("456k");
    expect(shortTokens(3_400_000)).toBe("3.4M");
    expect(shortUsd(1.234)).toBe("$1.23");
    expect(shortUsd(120.5)).toBe("$121");
  });
});
