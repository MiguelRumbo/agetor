import { coreSpawn } from "../core-spawn.ts";

/**
 * Non-interactive Linux Secret Service (`org.freedesktop.secrets`) reader for
 * the usage poller (`docs/architecture/harness-copilot.md`,
 * `docs/architecture/harness-antigravity.md`).
 *
 * On desktop Linux with GNOME Keyring or KWallet, both `copilot` (`copilot-cli`
 * via keytar/libsecret) and `agy` (`gemini`/`antigravity` via
 * `zalando/go-keyring`) store their OAuth tokens in the session keyring
 * instead of writing plaintext credential files on disk.
 *
 * Design invariants (matching `readKeychainClaudeToken` in `creds.ts`):
 *  - Never prompts or blocks on a locked keyring: the primary D-Bus query
 *    inspects only `unlocked` items from `SearchItems` and never calls
 *    `Unlock`. Every child spawn is bounded by `KEYRING_SPAWN_TIMEOUT_MS`.
 *  - Distinguishes a clean lookup miss (exit 0, empty stdout — cooldown NOT
 *    armed so logging in a moment later is picked up immediately) from a
 *    broken/unreachable session bus or timeout (arms `KEYRING_COOLDOWN_MS` so
 *    periodic sweeps do not respawn a failing helper).
 *  - Falls back to `secret-tool lookup` only when `python3` lacks PyGObject
 *    (`gi.repository.Gio`, exit 2); `secret-tool` is optional on Ubuntu/GNOME
 *    desktops where `python3-gi` ships preinstalled while `libsecret-tools`
 *    does not.
 *  - Never throws and never logs secret payloads.
 */

const KEYRING_SPAWN_TIMEOUT_MS = 3000;
const KEYRING_COOLDOWN_MS = 5 * 60 * 1000;

const GIO_SECRET_LOOKUP_PY = `
import sys
try:
    from gi.repository import Gio, GLib
except Exception:
    sys.exit(2)
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
unlocked, _ = bus.call_sync(
    "org.freedesktop.secrets", "/org/freedesktop/secrets",
    "org.freedesktop.Secret.Service", "SearchItems",
    GLib.Variant("(a{ss})", ({"service": sys.argv[1], "username": sys.argv[2]},)),
    GLib.VariantType("(aoao)"), Gio.DBusCallFlags.NONE, 2000, None,
).unpack()
if not unlocked:
    sys.exit(0)
_, sess = bus.call_sync(
    "org.freedesktop.secrets", "/org/freedesktop/secrets",
    "org.freedesktop.Secret.Service", "OpenSession",
    GLib.Variant("(sv)", ("plain", GLib.Variant("s", ""))),
    GLib.VariantType("(vo)"), Gio.DBusCallFlags.NONE, 2000, None,
).unpack()
try:
    secrets, = bus.call_sync(
        "org.freedesktop.secrets", "/org/freedesktop/secrets",
        "org.freedesktop.Secret.Service", "GetSecrets",
        GLib.Variant("(aoo)", ([unlocked[0]], sess)),
        GLib.VariantType("(a{o(oayays)})"), Gio.DBusCallFlags.NONE, 2000, None,
    ).unpack()
    entry = secrets.get(unlocked[0])
    if entry:
        sys.stdout.buffer.write(bytes(entry[2]))
finally:
    try:
        bus.call_sync(
            "org.freedesktop.secrets", sess,
            "org.freedesktop.Secret.Session", "Close",
            None, None, Gio.DBusCallFlags.NONE, 1000, None,
        )
    except Exception:
        pass
`.trim();

export type LinuxKeyringReader = (service: string, username: string) => Promise<string | null>;

export interface LinuxKeyringLookupOptions {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
}

let keyringCooldownUntilMs: number | null = null;
let readerOverride: LinuxKeyringReader | null = null;

/** Test-only: substitute a fake keyring reader (pass null to restore). */
export function __setLinuxKeyringReaderForTest(fn: LinuxKeyringReader | null): void {
  readerOverride = fn;
}

/** Test-only: clear the failure cooldown. */
export function __resetLinuxKeyringCooldownForTest(): void {
  keyringCooldownUntilMs = null;
}

async function runBoundedLookup(
  argv: string[],
  env: Record<string, string | undefined>,
): Promise<{ code: number; stdout: string; timedOut: boolean } | null> {
  try {
    const proc = coreSpawn(argv, {
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    }) as Bun.Subprocess<"ignore", "pipe", "ignore">;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill();
      } catch {
        // already exited
      }
    }, KEYRING_SPAWN_TIMEOUT_MS);
    let stdout = "";
    let code = -1;
    try {
      [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    } finally {
      clearTimeout(timer);
    }
    return { code, stdout, timedOut };
  } catch {
    return null;
  }
}

/**
 * Look up an unlocked generic secret in the Linux D-Bus Secret Service by its
 * `service` and `username` attributes. Resolves to `null` off Linux, without a
 * session bus, on a missing/locked item, or on any error.
 */
export async function readLinuxKeyringSecret(
  service: string,
  username: string,
  opts: LinuxKeyringLookupOptions = {},
): Promise<string | null> {
  if (readerOverride) return readerOverride(service, username);

  const platform = opts.platform ?? process.platform;
  if (platform !== "linux") return null;

  const env = opts.env ?? process.env;
  if (!env.DBUS_SESSION_BUS_ADDRESS && !env.XDG_RUNTIME_DIR) return null;

  const now = Date.now();
  if (keyringCooldownUntilMs !== null && now < keyringCooldownUntilMs) {
    return null;
  }

  const gioRes = await runBoundedLookup(["python3", "-c", GIO_SECRET_LOOKUP_PY, service, username], env);
  if (gioRes && !gioRes.timedOut && gioRes.code === 0) {
    return gioRes.stdout.length > 0 ? gioRes.stdout : null;
  }

  // Exit 2 (PyGObject missing) or python3 absent (null): try `secret-tool` if installed.
  if (gioRes === null || (!gioRes.timedOut && gioRes.code === 2)) {
    const fallback = await runBoundedLookup(
      ["secret-tool", "lookup", "service", service, "username", username],
      env,
    );
    if (fallback && !fallback.timedOut && fallback.code === 0) {
      const trimmed = fallback.stdout.replace(/\r?\n$/, "");
      return trimmed.length > 0 ? trimmed : null;
    }
    // `secret-tool lookup` exits 1 when an item is simply absent AND when the
    // bus fails; if python3 wasn't usable and secret-tool isn't installed at
    // all (`fallback === null`), arm the cooldown so we don't probe every tick.
    if (fallback !== null && !fallback.timedOut) {
      return null;
    }
  }

  keyringCooldownUntilMs = now + KEYRING_COOLDOWN_MS;
  return null;
}
