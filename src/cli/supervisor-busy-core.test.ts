import { test, expect, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ensureCore } from "./daemon/supervisor.ts";
import { writeCoreCreds } from "../bun/core-creds.ts";

// A core whose event loop is blocked for a few seconds still owns the port and
// its pid is alive; only its HTTP probe (800 ms) times out. `ensureCore` used to
// read that as "no core" and spawn a second one on the same database, the
// source of the "database is locked" crashes. A stand-in core on a random port
// answers slowly to model it.

let stub: ReturnType<typeof Bun.serve> | null = null;
let dir: string | null = null;

afterEach(() => {
  void stub?.stop(true);
  stub = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

/** Stand-in core: answers `/health` and `/info` only after `slowForMs`. */
function startSlowCore(slowForMs: number): { port: number } {
  const readyAt = Date.now() + slowForMs;
  stub = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const wait = readyAt - Date.now();
      if (wait > 0) await Bun.sleep(wait);
      const { pathname } = new URL(req.url);
      if (pathname === "/health") return Response.json({ app: "agetor" });
      if (pathname === "/info") return Response.json({ version: "0.0.0-stub" });
      return new Response("not found", { status: 404 });
    },
  });
  dir = mkdtempSync(path.join(tmpdir(), "agetor-busy-core-"));
  writeCoreCreds(
    {
      port: stub.port!,
      token: "stub-token",
      pid: process.pid,
      kind: "cli-daemon",
      version: "0.0.0-stub",
      startedAt: Date.now(),
    },
    dir,
  );
  return { port: stub.port! };
}

test("a slow but live core is waited for, not reported missing", async () => {
  const { port } = startSlowCore(2_000);
  const core = await ensureCore({ dataDir: dir!, noDaemon: true, busyCoreWaitMs: 10_000 });
  expect(core.port).toBe(port);
  expect(core.pid).toBe(process.pid);
}, 20_000);

test("a core that stays unresponsive fails instead of spawning a second core", async () => {
  startSlowCore(60_000);
  await expect(ensureCore({ dataDir: dir!, busyCoreWaitMs: 1_500 })).rejects.toThrow(
    /not responding/,
  );
}, 20_000);
