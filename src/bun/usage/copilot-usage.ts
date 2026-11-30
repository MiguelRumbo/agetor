import path from "node:path";
import type { Harness, HarnessQuota, QuotaMeter } from "../../shared/types.ts";
import { copilotHome } from "../copilot-home.ts";
import { readAccountFileText } from "../no-follow.ts";
import { readLinuxKeyringSecret } from "./linux-keyring.ts";

/**
 * GitHub Copilot usage provider (docs/architecture/harness-copilot.md,
 * "Usage"). Resolves the account's GitHub token following Copilot CLI's own
 * precedence — environment tokens (`COPILOT_GITHUB_TOKEN` > `GH_TOKEN` >
 * `GITHUB_TOKEN`, skipping classic `ghp_` PATs), `$COPILOT_HOME/config.json`
 * `authTokens`, and on Linux the Secret Service keyring (`service="copilot-cli"`,
 * keyed `<host>:<login>` from that harness's `config.json`) — then asks
 * GitHub's undocumented `copilot_internal/user` endpoint for `quota_snapshots`.
 *
 * Only metered quotas become meters: on paid plans `chat` and `completions`
 * report `unlimited: true` and are skipped, so the usual result is a single
 * "Premium requests" meter. Never throws.
 */

const FETCH_TIMEOUT_MS = 10_000;
const CONFIG_MAX_BYTES = 1024 * 1024;
const GITHUB_HOST = "https://github.com";
const ENV_TOKEN_KEYS = ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] as const;

/** Copilot writes `config.json` as JSONC with a `//` comment header. */
function parseJsonc(text: string): unknown {
  return JSON.parse(
    text
      .split("\n")
      .filter((l) => !l.trimStart().startsWith("//"))
      .join("\n"),
  );
}

function nonBlank(v: string | null | undefined): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length > 0 ? t : null;
}

/** Copilot CLI accepts OAuth and fine-grained tokens via env, but rejects classic `ghp_` PATs. */
function usableEnvToken(v: string | undefined): string | null {
  const t = nonBlank(v);
  if (!t || t.startsWith("ghp_")) return null;
  return t;
}

/** Read env-supplied Copilot token for `harness`, isolating pinned accounts from ambient `processEnv`. */
function readCopilotEnvToken(
  harness: Harness,
  processEnv: Record<string, string | undefined> = process.env,
): string | null {
  const hEnv = harness.env ?? {};
  for (const key of ENV_TOKEN_KEYS) {
    if (Object.prototype.hasOwnProperty.call(hEnv, key)) {
      const tok = usableEnvToken(hEnv[key]);
      if (tok) return tok;
    }
  }
  const pinned = Boolean(nonBlank(harness.home) || nonBlank(hEnv.COPILOT_HOME));
  if (pinned) return null;
  for (const key of ENV_TOKEN_KEYS) {
    if (Object.prototype.hasOwnProperty.call(hEnv, key)) continue;
    const tok = usableEnvToken(processEnv[key]);
    if (tok) return tok;
  }
  return null;
}

interface ParsedCopilotConfig {
  fileToken: string | null;
  githubLogins: string[];
}

function readCopilotConfig(harness: Harness): ParsedCopilotConfig {
  try {
    const file = path.join(copilotHome({ harnessHome: harness.home, harnessEnv: harness.env }), "config.json");
    // COPILOT_HOME is agent-writable: no-follow read (no-follow.ts).
    const cfg = parseJsonc(readAccountFileText(file, CONFIG_MAX_BYTES)) as Record<string, unknown>;
    const last = cfg?.lastLoggedInUser as { host?: unknown; login?: unknown } | undefined;
    const host = typeof last?.host === "string" ? last.host : GITHUB_HOST;
    if (host !== GITHUB_HOST) return { fileToken: null, githubLogins: [] };

    const logins: string[] = [];
    const lastLogin = nonBlank(typeof last?.login === "string" ? last.login : null);
    if (lastLogin) logins.push(lastLogin);
    if (Array.isArray(cfg?.loggedInUsers)) {
      for (const entry of cfg.loggedInUsers) {
        const u = entry as { host?: unknown; login?: unknown } | null;
        const uHost = typeof u?.host === "string" ? u.host : GITHUB_HOST;
        const uLogin = nonBlank(typeof u?.login === "string" ? u.login : null);
        if (uHost === GITHUB_HOST && uLogin && !logins.includes(uLogin)) logins.push(uLogin);
      }
    }

    const tokens = cfg?.authTokens as Record<string, { token?: unknown }> | undefined;
    let fileToken: string | null = null;
    if (tokens && typeof tokens === "object") {
      const keys = Object.keys(tokens).filter((k) => k.startsWith(`${host}:`));
      const key =
        (lastLogin && keys.find((k) => k === `${host}:${lastLogin}`)) ??
        (lastLogin && keys.find((k) => k.startsWith(`${host}:${lastLogin}:`))) ??
        keys[0];
      const raw = key ? tokens[key]?.token : null;
      if (typeof raw === "string" && raw) fileToken = raw;
    }

    return { fileToken, githubLogins: logins };
  } catch {
    return { fileToken: null, githubLogins: [] };
  }
}

/**
 * Synchronous token lookup from env vars and `$COPILOT_HOME/config.json`
 * (`authTokens`, keyed `<host>:<login>` plus a `<host>:<login>:github` twin;
 * only github.com accounts are supported). Returns null when neither source
 * holds a usable token (e.g. keyring storage, GHE host, not logged in).
 */
export function readCopilotToken(
  harness: Harness,
  processEnv: Record<string, string | undefined> = process.env,
): string | null {
  return readCopilotEnvToken(harness, processEnv) ?? readCopilotConfig(harness).fileToken;
}

/**
 * Full async token resolution for `fetchCopilotQuota`: checks env vars and
 * `config.json` first, then on Linux falls back to the Secret Service keyring
 * (`service="copilot-cli"`) scoped strictly to the `github.com` login(s)
 * recorded in THIS harness's own `config.json` so an unauthenticated alias
 * never leaks another account's quota.
 */
export async function resolveCopilotToken(
  harness: Harness,
  processEnv: Record<string, string | undefined> = process.env,
): Promise<string | null> {
  const envToken = readCopilotEnvToken(harness, processEnv);
  if (envToken) return envToken;
  const { fileToken, githubLogins } = readCopilotConfig(harness);
  if (fileToken) return fileToken;
  for (const login of githubLogins) {
    const direct = await readLinuxKeyringSecret("copilot-cli", `${GITHUB_HOST}:${login}`);
    if (direct) return direct.trim() || null;
    const twin = await readLinuxKeyringSecret("copilot-cli", `${GITHUB_HOST}:${login}:github`);
    if (twin) return twin.trim() || null;
  }
  return null;
}

/** `YYYY-MM-DD` (the account's monthly reset day) → epoch ms at UTC midnight. */
function parseResetDate(v: unknown): number | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const ms = Date.parse(`${v}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

const SNAPSHOT_LABELS: Record<string, string> = {
  premium_interactions: "Premium requests",
  chat: "Chat",
  completions: "Completions",
};

/** Map a `copilot_internal/user` body to meters (metered snapshots only). */
export function parseCopilotUsage(body: unknown): QuotaMeter[] {
  if (!body || typeof body !== "object") return [];
  const b = body as Record<string, unknown>;
  const snaps = b.quota_snapshots;
  if (!snaps || typeof snaps !== "object") return [];
  const resetsAtMs = parseResetDate(b.quota_reset_date);
  const meters: QuotaMeter[] = [];
  for (const [id, raw] of Object.entries(snaps as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object") continue;
    const s = raw as Record<string, unknown>;
    if (s.unlimited === true) continue;
    const pct = s.percent_remaining;
    if (typeof pct !== "number" || !Number.isFinite(pct)) continue;
    const used = Math.min(100, Math.max(0, Math.round(100 - pct)));
    let label = SNAPSHOT_LABELS[id] ?? id;
    const entitlement = s.entitlement;
    const remaining = s.quota_remaining ?? s.remaining;
    if (typeof entitlement === "number" && entitlement > 0 && typeof remaining === "number") {
      label += ` · ${Math.round(entitlement - remaining)}/${entitlement}`;
    }
    meters.push({ id, label, usedPercent: used, resetsAtMs });
  }
  return meters;
}

export async function fetchCopilotQuota(harness: Harness): Promise<HarnessQuota> {
  const fetchedAtMs = Date.now();
  const base = { harnessId: harness.id, kind: harness.kind, source: "api" as const, fetchedAtMs };
  const token = await resolveCopilotToken(harness);
  if (!token) {
    return {
      ...base,
      planType: null,
      status: "unavailable",
      meters: [],
      reason: "No Copilot login found (run `copilot` and /login)",
    };
  }
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch("https://api.github.com/copilot_internal/user", {
      headers: { authorization: `token ${token}`, accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ...base, planType: null, status: "error", meters: [], reason: `GitHub answered HTTP ${res.status}` };
    }
    const body: unknown = await res.json().catch(() => null);
    const meters = parseCopilotUsage(body);
    const plan = (body as Record<string, unknown> | null)?.copilot_plan;
    return {
      ...base,
      planType: typeof plan === "string" ? plan : null,
      status: meters.length > 0 ? "ok" : "unavailable",
      meters,
      reason: meters.length > 0 ? null : "This Copilot plan reports no metered quota",
    };
  } catch (err) {
    const reason = controller.signal.aborted ? "GitHub request timed out" : err instanceof Error ? err.message : String(err);
    return { ...base, planType: null, status: "error", meters: [], reason };
  } finally {
    clearTimeout(timeoutId);
  }
}
