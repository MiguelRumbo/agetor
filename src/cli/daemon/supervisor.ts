import { openSync, closeSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AgetorClient, discoverCore, type CoreInfo } from "../api-client.ts";
import {
  isPidAlive,
  portAcceptsConnections,
  readCoreCreds,
  resolveDataDir,
} from "../../bun/core-creds.ts";

/**
 * Owns the lifecycle of the shared Agetor "core" from the CLI's side. The core
 * is whoever owns the API port — the desktop app, or a headless cli-daemon the
 * CLI spawns when the app is closed. The daemon shares the same
 * `$AGETOR_DATA_DIR` state, so tasks created from the CLI also appear in the app.
 */
export interface EnsureOptions {
  dataDir?: string;
  /** Override the port a freshly-spawned daemon should bind (default 4317). */
  port?: number;
  /** Fail instead of auto-spawning a daemon when nothing is running. */
  noDaemon?: boolean;
  /** How long to wait for a live-but-unresponsive core (default `BUSY_CORE_WAIT_MS`). */
  busyCoreWaitMs?: number;
}

/** A core whose event loop is blocked (a long sync query, a big log read)
 *  misses the 800 ms probe while its pid is alive and its port still listens.
 *  Spawning a second core then put two writers on one database and crashed the
 *  owner with "database is locked", so the CLI waits this long for it instead. */
export const BUSY_CORE_WAIT_MS = 30_000;

/** Return a live core, spawning a headless daemon if none is running. */
export async function ensureCore(opts: EnsureOptions = {}): Promise<CoreInfo> {
  const existing = await discoverCore(opts.dataDir);
  if (existing) return existing;
  const creds = readCoreCreds(opts.dataDir);
  // pid alive AND port listening: a busy core, not a dead one (the port check
  // also rules out a recycled pid).
  if (creds && isPidAlive(creds.pid) && (await portAcceptsConnections(creds.port))) {
    const waitMs = opts.busyCoreWaitMs ?? BUSY_CORE_WAIT_MS;
    const core = await waitForCore(opts.dataDir, waitMs);
    if (core) return core;
    throw new Error(
      `The Agetor core (pid ${creds.pid}) is running but not responding after ${waitMs / 1000}s; not starting a second one. Check its log or restart it.`,
    );
  }
  if (opts.noDaemon) {
    throw new Error(
      "No Agetor core is running. Open the app, run `agetor daemon start`, or drop --no-daemon.",
    );
  }
  return spawnDaemon(opts);
}

/** Spawn a detached headless daemon and wait until it's serving. */
export async function spawnDaemon(opts: EnsureOptions = {}): Promise<CoreInfo> {
  const dataDir = opts.dataDir ?? resolveDataDir();
  mkdirSync(dataDir, { recursive: true });
  // Redirect the daemon's stdout/stderr into the same log it writes lifecycle
  // lines to, so a crash on boot leaves a trace the user can read.
  const logFd = openSync(path.join(dataDir, "daemon.log"), "a");

  // The compiled standalone CLI lives outside the app bundle and may borrow the
  // installed app's helpers (when present); a source checkout running from
  // `src/` must not inherit the release app's TCC identity, so it stays on its
  // own dev helpers.
  const headless = path.resolve(
    fileURLToPath(new URL("../../bun/headless.ts", import.meta.url)),
  );
  const sourceRun = existsSync(headless);
  const env: Record<string, string> = { ...process.env, AGETOR_DATA_DIR: dataDir };
  if (!sourceRun) {
    env.AGETOR_DISCLAIM_USE_INSTALLED_APP = "1";
    env.AGETOR_GIT_HELPER_USE_INSTALLED_APP = "1";
  }
  if (opts.port) env.AGETOR_API_PORT = String(opts.port);

  const proc = Bun.spawn(daemonCommand(headless, sourceRun), {
    env,
    stdin: "ignore",
    stdout: logFd,
    stderr: logFd,
  });
  // The child dup'd the log fd; release the parent's copy so the CLI doesn't
  // hold a redundant descriptor for the rest of this invocation.
  closeSync(logFd);
  // Detach: the daemon must outlive this CLI invocation.
  proc.unref();

  const core = await waitForCore(opts.dataDir, 15_000);
  if (!core) {
    throw new Error(
      `Agetor daemon did not come up within 15s — see ${path.join(dataDir, "daemon.log")}`,
    );
  }
  return core;
}

/**
 * How to launch the daemon. In a source checkout we run `bun …/headless.ts`; in
 * the compiled standalone binary the `headless.ts` file isn't on disk, so we
 * re-exec ourselves with the hidden `__daemon` subcommand (the binary carries
 * the server stack and boots it lazily — see `src/cli/index.ts`).
 */
function daemonCommand(headless: string, sourceRun: boolean): string[] {
  if (sourceRun) return [process.execPath, headless];
  return [process.execPath, "__daemon"];
}

export async function waitForCore(
  dataDir: string | undefined,
  timeoutMs: number,
): Promise<CoreInfo | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const core = await discoverCore(dataDir);
    if (core) return core;
    await Bun.sleep(150);
  }
  return null;
}

/**
 * Ask a running core to shut down (`POST /daemon/shutdown`, no body = "stop")
 * and report which core it was. `launchedBy` is set when that core is the
 * login-item (background) one, so the caller can say it starts again at next
 * login instead of implying it is gone for good. `stopped` is false when
 * nothing was running.
 */
export async function stopCore(
  dataDir?: string,
): Promise<{ stopped: boolean; launchedBy?: CoreInfo["launchedBy"] }> {
  const core = await discoverCore(dataDir);
  if (!core) return { stopped: false };
  try {
    await new AgetorClient(core).shutdownCore();
  } catch {
    /* the core drops the connection as it exits — expected */
  }
  return { stopped: true, launchedBy: core.launchedBy };
}

/** Ask a running core to shut down. Returns false if nothing was running. */
export async function stopDaemon(dataDir?: string): Promise<boolean> {
  return (await stopCore(dataDir)).stopped;
}
