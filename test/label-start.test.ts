import { describe, expect, test } from "bun:test";
import { planLabelStarts } from "../src/label-start";

const labelled = (...numbers: number[]) => numbers.map((number) => ({ number, labels: ["ai-agent"] }));

describe("label-triggered start", () => {
  test("a labelled issue that is not tracked is started with fix", () => {
    expect(planLabelStarts(labelled(5), new Set(), [])).toEqual({ start: [{ number: 5, skill: "fix" }], handled: [5] });
  });

  test("a label can name the skill", () => {
    const got = planLabelStarts([{ number: 5, labels: ["ai-agent", "bug", "plan-first"] }], new Set(), [], {
      "plan-first": "investigate",
    });
    expect(got.start).toEqual([{ number: 5, skill: "investigate" }]);
  });

  test("started once per labelling: not again while the label stays on", () => {
    expect(planLabelStarts(labelled(5), new Set([5]), [5]).start).toEqual([]);
    // Discarded (no longer tracked) but still labelled: left alone.
    expect(planLabelStarts(labelled(5), new Set(), [5]).start).toEqual([]);
  });

  test("an issue you started by hand is not restarted after you discard it", () => {
    const first = planLabelStarts(labelled(5), new Set([5]), []);
    expect(first.start).toEqual([]);
    expect(planLabelStarts(labelled(5), new Set(), first.handled).start).toEqual([]);
  });

  test("a label named like a built-in property is not a skill mapping", () => {
    const got = planLabelStarts([{ number: 5, labels: ["ai-agent", "constructor", "toString"] }], new Set(), [], {});
    expect(got.start).toEqual([{ number: 5, skill: "fix" }]);
  });

  test("an issue whose start failed is not handled, so the next pass starts it", () => {
    // The caller drops failed numbers from `handled` and does not count them as started.
    const first = planLabelStarts(labelled(5), new Set(), []);
    const handled = first.handled.filter((n) => n !== 5);
    expect(planLabelStarts(labelled(5), new Set(), handled).start).toEqual([{ number: 5, skill: "fix" }]);
  });

  test("taking the label off and putting it on again starts it again", () => {
    const off = planLabelStarts([], new Set(), [5]);
    expect(off.handled).toEqual([]);
    expect(planLabelStarts(labelled(5), new Set(), off.handled).start).toEqual([{ number: 5, skill: "fix" }]);
  });
});
