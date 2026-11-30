import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import summary from "../fixtures/antigravity-quota/summary.json" with { type: "json" };
import { harnessQuotaLooksExhausted, harnessQuotaResetAt, HARNESS_QUOTA_STALE_MS } from "../../shared/harness-limits.ts";
import type { Harness, HarnessQuota } from "../../shared/types.ts";
import {
  antigravityTokenPath,
  fetchAntigravityQuota,
  parseAntigravityQuotaSummary,
  readAntigravityToken,
  resolveAntigravityToken,
} from "./antigravity-usage.ts";
import { fetchCopilotQuota, parseCopilotUsage, readCopilotToken, resolveCopilotToken } from "./copilot-usage.ts";
import { __setLinuxKeyringReaderForTest } from "./linux-keyring.ts";

afterEach(() => {
  __setLinuxKeyringReaderForTest(null);
});

function harness(kind: Harness["kind"], home: string | null, env: Record<string, string> = {}): Harness {
  return { id: `${kind}-t`, kind, label: kind, isBuiltin: false, home, bin: null, env, enabled: true } as Harness;
}

describe("parseCopilotUsage", () => {
  test("premium meter with used/total and the monthly reset; unlimited snapshots skipped", () => {
    const meters = parseCopilotUsage({
      copilot_plan: "individual",
      quota_reset_date: "2026-12-01",
      quota_snapshots: {
        chat: { unlimited: true, percent_remaining: 100 },
        completions: { unlimited: true, percent_remaining: 100 },
        premium_interactions: { unlimited: false, percent_remaining: 88.1, quota_remaining: 176.3, entitlement: 200 },
      },
    });
    expect(meters).toEqual([
      {
        id: "premium_interactions",
        label: "Premium requests · 24/200",
        usedPercent: 12,
        resetsAtMs: Date.parse("2026-12-01T00:00:00Z"),
      },
    ]);
  });

  test("garbage in → no meters", () => {
    expect(parseCopilotUsage(null)).toEqual([]);
    expect(parseCopilotUsage({ quota_snapshots: { x: { percent_remaining: "a" } } })).toEqual([]);
  });
});

describe("readCopilotToken", () => {
  test("picks the last logged-in github.com account from JSONC config.json", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "agetor-copilot-"));
    writeFileSync(
      path.join(dir, "config.json"),
      `// managed automatically\n{"lastLoggedInUser":{"host":"https://github.com","login":"b"},` +
        `"authTokens":{"https://github.com:a":{"token":"ta"},"https://github.com:b:github":{"token":"tb2"},"https://github.com:b":{"token":"tb"}}}`,
    );
    expect(readCopilotToken(harness("copilot", dir))).toBe("tb");
  });

  test("missing file or GHE host → null, and the provider says unavailable", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "agetor-copilot-"));
    expect(readCopilotToken(harness("copilot", dir))).toBeNull();
    writeFileSync(
      path.join(dir, "config.json"),
      `{"lastLoggedInUser":{"host":"https://ghe.example","login":"a"},"authTokens":{"https://ghe.example:a":{"token":"t"}}}`,
    );
    expect(readCopilotToken(harness("copilot", dir))).toBeNull();
    const q = await fetchCopilotQuota(harness("copilot", dir));
    expect(q.status).toBe("unavailable");
  });

  test("honors COPILOT_GITHUB_TOKEN > GH_TOKEN > GITHUB_TOKEN, skips classic ghp_, and isolates pinned accounts", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "agetor-copilot-"));
    writeFileSync(
      path.join(dir, "config.json"),
      `{"lastLoggedInUser":{"host":"https://github.com","login":"a"},"authTokens":{"https://github.com:a":{"token":"from-file"}}}`,
    );
    expect(
      readCopilotToken(
        harness("copilot", dir, {
          COPILOT_GITHUB_TOKEN: "gho_top",
          GH_TOKEN: "gho_mid",
          GITHUB_TOKEN: "gho_low",
        }),
      ),
    ).toBe("gho_top");
    expect(
      readCopilotToken(
        harness("copilot", dir, {
          GH_TOKEN: "ghp_classic_rejected",
          GITHUB_TOKEN: "github_pat_fine",
        }),
      ),
    ).toBe("github_pat_fine");
    // Pinned account (home !== null) ignores ambient processEnv tokens; built-in (home === null) inherits them.
    expect(readCopilotToken(harness("copilot", dir), { GH_TOKEN: "gho_ambient" })).toBe("from-file");
    expect(readCopilotToken(harness("copilot", null), { GH_TOKEN: "gho_ambient" })).toBe("gho_ambient");
  });

  test("falls back to Linux keyring scoped to the config.json github.com login when authTokens is absent", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "agetor-copilot-"));
    writeFileSync(
      path.join(dir, "config.json"),
      `{"lastLoggedInUser":{"host":"https://github.com","login":"alice"},"loggedInUsers":[{"host":"https://github.com","login":"alice"}]}`,
    );
    const seen: Array<[string, string]> = [];
    __setLinuxKeyringReaderForTest(async (service, username) => {
      seen.push([service, username]);
      if (service === "copilot-cli" && username === "https://github.com:alice:github") return "gho_keyring_twin";
      return null;
    });
    expect(await resolveCopilotToken(harness("copilot", dir))).toBe("gho_keyring_twin");
    expect(seen).toEqual([
      ["copilot-cli", "https://github.com:alice"],
      ["copilot-cli", "https://github.com:alice:github"],
    ]);

    // Unconfigured alias directory has no login in config.json → never queries the keyring.
    seen.length = 0;
    const emptyDir = mkdtempSync(path.join(tmpdir(), "agetor-copilot-empty-"));
    expect(await resolveCopilotToken(harness("copilot", emptyDir))).toBeNull();
    expect(seen).toEqual([]);
  });
});

describe("Antigravity quota windows", () => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  const quota = (gemini: number, thirdParty: number): HarnessQuota => {
    const body = structuredClone(summary);
    for (const group of body.groups) {
      for (const bucket of group.buckets) {
        bucket.remainingFraction = bucket.bucketId.startsWith("gemini") ? gemini : thirdParty;
      }
    }
    return {
      harnessId: "agy", kind: "antigravity", status: "ok", source: "api", planType: null,
      reason: null, fetchedAtMs: now, meters: parseAntigravityQuotaSummary(body),
    };
  };
  const blocked = (snapshot: HarnessQuota, model: string, at = now) =>
    harnessQuotaLooksExhausted(snapshot, at, HARNESS_QUOTA_STALE_MS, model);

  test("equal windows keep four distinct meters and the provider model names", () => {
    const meters = quota(1, 1).meters;
    expect(meters.map((meter) => meter.id)).toEqual(["gemini-weekly", "gemini-5h", "3p-weekly", "3p-5h"]);
    expect(meters[0]).toMatchObject({ scope: "Gemini", scopeModels: "Gemini 3.8 Flash", usedPercent: 0 });
    expect(meters[2]).toMatchObject({ scope: "Claude / GPT-OSS", scopeModels: "Claude Sonnet 4.6, Claude Opus 4.6, GPT-OSS 120B" });
  });

  test("an exhausted pool blocks only its models and uses its latest exhausted reset", () => {
    const geminiFull = quota(0, 1);
    expect(blocked(geminiFull, "gemini-3.8-flash-high")).toBe(true);
    expect(blocked(geminiFull, "claude-sonnet-4-6")).toBe(false);
    expect(blocked(quota(1, 0), "gemini-3.8-flash-high")).toBe(false);
    expect(blocked(quota(1, 0), "claude-opus-4-6")).toBe(true);
    expect(blocked(quota(1, 0), "gpt-oss-120b-medium")).toBe(true);
    expect(blocked(geminiFull, "unknown-model")).toBe(false);
    expect(harnessQuotaResetAt(geminiFull, now, HARNESS_QUOTA_STALE_MS, "gemini-3.8-flash-high"))
      .toBe(Date.parse("2026-01-08T00:00:00Z"));
  });

  test("a full window without a reset does not promise availability at another window's reset", () => {
    const snapshot = quota(0, 1);
    snapshot.meters[1]!.resetsAtMs = null;
    expect(blocked(snapshot, "gemini-3.8-flash-high")).toBe(true);
    expect(harnessQuotaResetAt(snapshot, now, HARNESS_QUOTA_STALE_MS, "gemini-3.8-flash-high")).toBeNull();
  });

  test("headroom, stale snapshots and unreported windows stay out of the block decision", () => {
    expect(blocked(quota(0.001, 1), "gemini-3.8-flash-high")).toBe(false);
    expect(blocked(quota(0, 1), "gemini-3.8-flash-high", now + HARNESS_QUOTA_STALE_MS + 1)).toBe(false);
    const partial = { ...quota(0, 1), meters: quota(0, 1).meters.filter((meter) => meter.scope !== "Gemini") };
    expect(blocked(partial, "gemini-3.8-flash-high")).toBe(false);
    expect(parseAntigravityQuotaSummary(null)).toEqual([]);
    expect(parseAntigravityQuotaSummary({ groups: [{ buckets: [
      { bucketId: "gemini-5h", remainingFraction: -1 },
      { bucketId: "other-weekly", remainingFraction: 0 },
    ] }] })).toEqual([]);
  });
});

describe("antigravity token", () => {
  function plant(home: string, token: object) {
    const p = antigravityTokenPath(harness("antigravity", home));
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify(token));
  }

  test("HOME resolution: env HOME, then harness.home", () => {
    expect(antigravityTokenPath(harness("antigravity", "/h"))).toBe("/h/.gemini/antigravity-cli/antigravity-oauth-token");
    expect(antigravityTokenPath(harness("antigravity", "/h", { HOME: "/e" }))).toBe(
      "/e/.gemini/antigravity-cli/antigravity-oauth-token",
    );
  });

  test("reads the Go nanosecond expiry", () => {
    const home = mkdtempSync(path.join(tmpdir(), "agetor-agy-"));
    plant(home, { token: { access_token: "x", expiry: "2026-11-15T14:26:45.19185088-06:00" } });
    expect(readAntigravityToken(harness("antigravity", home))).toEqual({
      accessToken: "x",
      expiresAtMs: Date.parse("2026-11-15T20:26:45.191Z"),
    });
  });

  test("an expired token is unavailable without touching the network", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "agetor-agy-"));
    plant(home, { token: { access_token: "x", expiry: "2020-01-01T00:00:00Z" } });
    const q = await fetchAntigravityQuota(harness("antigravity", home));
    expect(q.status).toBe("unavailable");
    expect(q.reason).toContain("run agy");
  });

  test("no token file → unavailable", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "agetor-agy-"));
    expect(readAntigravityToken(harness("antigravity", home))).toBeNull();
    expect((await fetchAntigravityQuota(harness("antigravity", home))).status).toBe("unavailable");
  });

  test("falls back to Linux keyring (gemini/antigravity) including go-keyring-base64 for the main account only", async () => {
    const emptyDefaultHome = mkdtempSync(path.join(tmpdir(), "agetor-agy-main-"));
    const payload = JSON.stringify({
      token: { access_token: "ya29.keyring", expiry: "2099-01-01T00:00:00.123456789Z" },
    });
    const seen: Array<[string, string]> = [];
    __setLinuxKeyringReaderForTest(async (service, username) => {
      seen.push([service, username]);
      if (service === "gemini" && username === "antigravity") {
        return `go-keyring-base64:${Buffer.from(payload, "utf8").toString("base64")}`;
      }
      return null;
    });

    expect(await resolveAntigravityToken(harness("antigravity", null), emptyDefaultHome)).toEqual({
      accessToken: "ya29.keyring",
      expiresAtMs: Date.parse("2099-01-01T00:00:00.123Z"),
    });
    expect(seen).toEqual([["gemini", "antigravity"]]);

    // REGRESSION (cross-account leak): an alias with a pinned HOME must NEVER fall back to the shared keyring.
    seen.length = 0;
    const aliasHome = mkdtempSync(path.join(tmpdir(), "agetor-agy-alias-"));
    expect(await resolveAntigravityToken(harness("antigravity", aliasHome), emptyDefaultHome)).toBeNull();
    expect(await resolveAntigravityToken(harness("antigravity", null, { HOME: aliasHome }), emptyDefaultHome)).toBeNull();
    expect(seen).toEqual([]);
  });
});
