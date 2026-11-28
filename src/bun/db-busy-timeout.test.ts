import { test, expect, afterAll } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { rmTestDataDir } from "./test-data-dir.ts";

// Top-level: capture AGETOR_DATA_DIR before db.ts is imported below.
const dataDir = mkdtempSync(path.join(tmpdir(), "agetor-busy-timeout-"));
process.env.AGETOR_DATA_DIR = dataDir;

const { db, dataDir: dbDir, SQLITE_BUSY_TIMEOUT_MS } = await import("./db.ts");

afterAll(() => rmTestDataDir(dataDir));

test("the core connection waits on a locked database instead of failing at once", () => {
  const row = db.query<{ timeout: number }, []>("PRAGMA busy_timeout").get();
  expect(row?.timeout).toBe(SQLITE_BUSY_TIMEOUT_MS);
  expect(SQLITE_BUSY_TIMEOUT_MS).toBeGreaterThan(0);
});

// A second process (another core, a CLI-spawned daemon, an external script)
// holding the write lock for a moment used to make the core's next write throw
// SQLITE_BUSY ("database is locked") immediately, and that throw from an agent
// log watcher crashed the core. With the busy timeout the write waits for the
// lock and lands.
test("a write survives another process holding the write lock briefly", async () => {
  const holdMs = 400;
  const file = path.join(dbDir, "agetor.sqlite");
  db.run("CREATE TABLE IF NOT EXISTS busy_probe (x INTEGER)");
  const holder = Bun.spawn(
    [
      process.execPath,
      "-e",
      `const { Database } = require("bun:sqlite");
       const d = new Database(${JSON.stringify(file)});
       d.exec("BEGIN IMMEDIATE");
       d.run("INSERT INTO busy_probe (x) VALUES (1)");
       console.log("locked");
       Bun.sleepSync(${holdMs});
       d.exec("COMMIT");
       d.close();`,
    ],
    { stdout: "pipe", stderr: "inherit" },
  );
  const reader = holder.stdout.getReader();
  const { value } = await reader.read();
  expect(new TextDecoder().decode(value)).toContain("locked");

  const started = performance.now();
  db.run("INSERT INTO busy_probe (x) VALUES (2)");
  const waited = performance.now() - started;

  expect(await holder.exited).toBe(0);
  expect(waited).toBeGreaterThan(holdMs / 4);
  const rows = db.query<{ x: number }, []>("SELECT x FROM busy_probe ORDER BY x").all();
  expect(rows.map((r) => r.x)).toEqual([1, 2]);
});
