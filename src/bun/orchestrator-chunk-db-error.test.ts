import { test, expect, afterAll, spyOn } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { rmTestDataDir } from "./test-data-dir.ts";

// Top-level: capture AGETOR_DATA_DIR before db.ts is imported below.
const dataDir = mkdtempSync(path.join(tmpdir(), "agetor-chunk-db-error-"));
process.env.AGETOR_DATA_DIR = dataDir;

const { db, dataDir: dbDir, tasks, runs, SQLITE_BUSY_TIMEOUT_MS } = await import("./db.ts");
const orch = await import("./orchestrator.ts");

afterAll(() => rmTestDataDir(dataDir));

function makeRun(): { taskId: string; runId: string } {
  const now = Date.now();
  const taskId = randomUUID();
  tasks.insert({
    id: taskId, title: "t", prompt: "p", column: "running", agent: "codex",
    workdir: "/tmp", isolation: "none", taskType: "task", branch: null,
    branchSource: "created", worktreePath: null, baseRef: null, prUrl: null,
    mode: null, model: null, effort: null, speed: "off", maxMode: false,
    opencodeServer: "shared", references: [], backlog: [], plans: [], draft: null,
    runId: null, hasOpenableRun: false, pendingInteractionCount: 0,
    openTerminalCount: 0, archivedAt: null, createdAt: now, updatedAt: now,
  });
  const runId = randomUUID();
  runs.insert({
    id: runId, taskId, agent: "codex", status: "running", startedAt: now,
    endedAt: null, exitCode: null, tmuxSession: null, claudeSessionId: null,
    codexSessionId: null, cursorSessionId: null, geminiSessionId: null, fxSessionId: null,
  });
  return { taskId, runId };
}

// The chunk handler runs inside agent-log watchers (`fs.watch` callbacks). A
// database error that escaped it (SQLITE_BUSY once the busy timeout ran out)
// was an uncaught exception there and killed the core with every live run.
test("a database error while saving a chunk is logged, not thrown", async () => {
  const { taskId, runId } = makeRun();
  const handler = orch.__makeChunkHandlerForTest(runId, taskId, "codex", null);

  const holdMs = 600;
  const holder = Bun.spawn(
    [
      process.execPath,
      "-e",
      `const { Database } = require("bun:sqlite");
       const d = new Database(${JSON.stringify(path.join(dbDir, "agetor.sqlite"))});
       d.exec("BEGIN IMMEDIATE");
       console.log("locked");
       Bun.sleepSync(${holdMs});
       d.exec("ROLLBACK");
       d.close();`,
    ],
    { stdout: "pipe", stderr: "inherit" },
  );
  const { value } = await holder.stdout.getReader().read();
  expect(new TextDecoder().decode(value)).toContain("locked");

  // Short timeout so the write gives up while the other process holds the lock.
  db.exec("PRAGMA busy_timeout = 50");
  // Since the upstream sync the chunk is saved asynchronously and a failure is
  // logged by `queueRunChunkWork` (console.warn), never thrown to the watcher.
  const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(() => handler("stdout", "lost line")).not.toThrow();
    const logged = () => warnSpy.mock.calls.some((c) => String(c[0]).includes(runId));
    for (let i = 0; i < 200 && !logged(); i++) await Bun.sleep(10);
    expect(logged()).toBe(true);
  } finally {
    warnSpy.mockRestore();
    db.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
  }
  expect(await holder.exited).toBe(0);

  // Once the lock is gone the same handler records the next chunk.
  handler("stdout", "next line");
  const read = () => db
    .query<{ data: string }, [string]>("SELECT data FROM run_events WHERE run_id = ?")
    .all(runId);
  for (let i = 0; i < 200 && read().length === 0; i++) await Bun.sleep(10);
  const rows = db
    .query<{ data: string }, [string]>("SELECT data FROM run_events WHERE run_id = ?")
    .all(runId);
  expect(rows.map((r) => r.data)).toEqual(["next line"]);
});
