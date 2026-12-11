import { afterEach, expect, test } from "bun:test";
import { __testing, antigravityTurnUsage, noteAntigravityTurnUsage } from "./antigravity-turn-usage.ts";

afterEach(() => __testing.reset());

test("sums each reply's counters for its run and reads without consuming", () => {
  noteAntigravityTurnUsage("r1", { inputTokens: 10, cachedReadTokens: 5, outputTokens: 3, thoughtTokens: 1, totalTokens: 18 });
  noteAntigravityTurnUsage("r1", { inputTokens: 2, cachedWriteTokens: 4, outputTokens: 1, totalTokens: 7 });
  const want = { input: 12, cacheWrite: 4, cacheRead: 5, output: 4, reasoning: 1, total: 25 };
  expect(antigravityTurnUsage("r1")).toEqual(want);
  expect(antigravityTurnUsage("r1")).toEqual(want);
  expect(antigravityTurnUsage("r2")).toBeNull();
});

test("a reply with no usable counters adds nothing", () => {
  noteAntigravityTurnUsage("r1", undefined);
  noteAntigravityTurnUsage("r1", [1, 2]);
  noteAntigravityTurnUsage("r1", { inputTokens: -1, outputTokens: "3", totalTokens: 1.5 });
  expect(antigravityTurnUsage("r1")).toBeNull();
});
