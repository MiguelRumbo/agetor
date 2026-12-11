/**
 * Token counts of Antigravity turns, by run (docs/architecture/run-usage.md).
 *
 * Fork (MiguelRumbo): `agy acp` answers each turn's `session/prompt` with a
 * `usage` object (`inputTokens`, `cachedReadTokens`, `cachedWriteTokens`,
 * `outputTokens`, `thoughtTokens`, `totalTokens`; every reply in
 * docs/plans/antigravity-acp-compliance-spike/results carries it). The driver
 * notes it here and `usage-telemetry.ts` reads it when the run settles. ACP
 * writes no log to disk, so this is memory only: a run that settles after a
 * core restart records null counters, as a missing log did before.
 *
 * Reads never consume: a run is collected more than once (a pause, then its
 * end), and each collection replaces the run's rows. The oldest runs are
 * dropped past `MAX_RUNS`.
 */

export type AntigravityTurnUsage = {
  input: number | null;
  cacheWrite: number | null;
  cacheRead: number | null;
  output: number | null;
  reasoning: number | null;
  total: number | null;
};

const MAX_RUNS = 500;
const byRun = new Map<string, AntigravityTurnUsage>();

const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

/** Add one `session/prompt` reply's `usage` to its run. Anything that is not a
 *  well-formed counter is ignored, and a reply with none adds nothing. */
export function noteAntigravityTurnUsage(runId: string, usage: unknown): void {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return;
  const u = usage as Record<string, unknown>;
  const sample: AntigravityTurnUsage = {
    input: count(u.inputTokens),
    cacheWrite: count(u.cachedWriteTokens),
    cacheRead: count(u.cachedReadTokens),
    output: count(u.outputTokens),
    reasoning: count(u.thoughtTokens),
    total: count(u.totalTokens),
  };
  if (Object.values(sample).every((v) => v === null)) return;
  const previous = byRun.get(runId);
  if (previous) {
    for (const key of Object.keys(sample) as (keyof AntigravityTurnUsage)[]) {
      const a = previous[key];
      const b = sample[key];
      sample[key] = a === null ? b : b === null ? a : a + b;
    }
    byRun.delete(runId); // re-insert: most recent last
  }
  byRun.set(runId, sample);
  while (byRun.size > MAX_RUNS) byRun.delete(byRun.keys().next().value!);
}

/** The counts noted for a run so far, or `null` when none were. */
export function antigravityTurnUsage(runId: string): AntigravityTurnUsage | null {
  const u = byRun.get(runId);
  return u ? { ...u } : null;
}

export const __testing = {
  reset(): void {
    byRun.clear();
  },
};
