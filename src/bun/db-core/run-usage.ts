import type { Database } from "bun:sqlite";
import type { Run, RunUsage, TaskUsageSummary, UsageGroup, UsageQuery, UsageReport } from "../../shared/types.ts";

// Fork (MiguelRumbo): native token telemetry (`run_usage`, migrations
// 900_run_usage / 901_retain_run_usage). Written in the fork's `db.ts` before
// upstream split the store into `db-core/` factories; moved here unchanged so
// the same queries run on the main-thread connection (`db.ts`) and on the
// worker's (`db-async.ts`). See docs/sync-upstream-pendientes.md.

// Codex includes cached input in input and reasoning in output.
const usageSums = `
  SUM(input) AS input, SUM(cache_write) AS cacheWrite, SUM(cache_read) AS cacheRead,
  SUM(output) AS output, SUM(reasoning) AS reasoning,
  SUM(COALESCE(provider_total, CASE WHEN input IS NULL AND cache_write IS NULL AND cache_read IS NULL
        AND output IS NULL AND reasoning IS NULL THEN NULL ELSE
      COALESCE(input, 0) + COALESCE(output, 0) + COALESCE(cache_write, 0)
      + CASE WHEN kind = 'codex' THEN 0 ELSE COALESCE(cache_read, 0) + COALESCE(reasoning, 0) END
      END)) AS total`;

const usageColumns = `ru.id, ru.run_id AS runId, ru.task_id AS taskId, ru.harness, ru.model,
  ru.effort, ru.input, ru.cache_write AS cacheWrite, ru.cache_read AS cacheRead, ru.output,
  ru.reasoning, ru.subagent_persona AS subagentPersona, ru.created_at AS createdAt`;

export function makeRunUsage(conn: Database) {
  /** Mark a task as changed in upstream's revision log (migration 093), so the
   *  board's delta poll and the `tasks-changed` push carry the new usage
   *  summary: a `run_usage` write touches no row the 093 triggers watch. */
  function bumpTaskRev(taskId: string): void {
    conn.run(`UPDATE task_rev_meta SET rev = rev + 1 WHERE id = 1`);
    conn.run(
      `INSERT INTO task_revs (task_id, rev, deleted)
         VALUES (?, (SELECT rev FROM task_rev_meta WHERE id = 1), 0)
         ON CONFLICT(task_id) DO UPDATE SET rev = excluded.rev, deleted = excluded.deleted`,
      [taskId],
    );
  }

  const runUsage = {
    context(runId: string) {
      return conn.query<{ kind: string; model: string | null; effort: string | null }, [string]>(
        `SELECT COALESCE(r.usage_kind, h.kind, r.agent) AS kind,
           CASE WHEN r.usage_kind IS NULL THEN t.model ELSE r.usage_model END AS model,
           CASE WHEN r.usage_kind IS NULL THEN t.effort ELSE r.usage_effort END AS effort
         FROM runs r JOIN tasks t ON t.id = r.task_id LEFT JOIN harnesses h ON h.id = r.agent
         WHERE r.id = ?`,
      ).get(runId);
    },

    replace(run: Run, items: (Omit<RunUsage, "id" | "runId" | "taskId" | "harness" | "createdAt"> & { providerTotal?: number })[], now: number): RunUsage[] {
      return conn.transaction(() => {
        const attribution = conn.query<{
          kind: string; pipeline_parent_id: string | null; pipeline_id: string | null;
          pipeline_name: string | null; profile_id: string | null; profile_name: string | null;
        }, [string]>(
          `SELECT COALESCE(r.usage_kind, h.kind, r.agent) AS kind, t.pipeline_parent_id,
             COALESCE(parent.pipeline_id, t.pipeline_id) AS pipeline_id,
             COALESCE(json_extract(parent.pipeline_run, '$.pipelineName'), p.name,
               parent.pipeline_id, t.pipeline_id) AS pipeline_name,
             COALESCE(r.usage_profile_id, CASE WHEN r.usage_kind IS NULL THEN t.agent_profile_id END) AS profile_id,
             COALESCE(r.usage_profile_name,
               CASE WHEN r.usage_kind IS NULL THEN json_extract(t.agent_profile, '$.name') END) AS profile_name
           FROM runs r JOIN tasks t ON t.id = r.task_id
           LEFT JOIN tasks parent ON parent.id = t.pipeline_parent_id
           LEFT JOIN pipelines p ON p.id = COALESCE(parent.pipeline_id, t.pipeline_id)
           LEFT JOIN harnesses h ON h.id = r.agent
           WHERE r.id = ?`,
        ).get(run.id);
        if (!attribution) return [];
        conn.run("DELETE FROM run_usage WHERE run_id = ?", [run.id]);
        const rows = items.map(({ providerTotal, ...item }) => {
          const profileId = item.subagentPersona === null
            ? attribution.profile_id
            : conn.query<{ id: string }, [string]>("SELECT id FROM agent_profiles WHERE name_key = ?")
              .get(item.subagentPersona.trim().toLowerCase())?.id ?? null;
          const result = conn.run(
            `INSERT INTO run_usage (run_id, task_id, harness, model, effort, input, cache_write,
               cache_read, output, reasoning, provider_total, subagent_persona, created_at, kind,
               pipeline_parent_id, pipeline_id, pipeline_name, profile_id, profile_name)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [run.id, run.taskId, run.agent, item.model, item.effort, item.input, item.cacheWrite,
              item.cacheRead, item.output, item.reasoning, providerTotal ?? null, item.subagentPersona, now,
              attribution.kind, attribution.pipeline_parent_id, attribution.pipeline_id,
              attribution.pipeline_name, profileId, item.subagentPersona ?? attribution.profile_name],
          );
          return { ...item, id: Number(result.lastInsertRowid), runId: run.id, taskId: run.taskId,
            harness: run.agent, createdAt: now };
        });
        bumpTaskRev(run.taskId);
        if (attribution.pipeline_parent_id) bumpTaskRev(attribution.pipeline_parent_id);
        return rows;
      })();
    },

    listForRun(runId: string): RunUsage[] {
      return conn.query<RunUsage, [string]>(
        `SELECT ${usageColumns} FROM run_usage ru WHERE run_id = ? ORDER BY id`,
      ).all(runId);
    },

    summaryForRun(runId: string): TaskUsageSummary | null {
      return conn.query<TaskUsageSummary, [string]>(
        `SELECT ${usageSums} FROM run_usage WHERE run_id = ? HAVING COUNT(*) > 0`,
      ).get(runId);
    },

    summariesForTasks(ids: string[]): Map<string, TaskUsageSummary> {
      const result = new Map<string, TaskUsageSummary>();
      for (let i = 0; i < ids.length; i += 200) {
        const batch = ids.slice(i, i + 200);
        const rows = conn.query<TaskUsageSummary & { taskId: string }, [string]>(
          `WITH requested AS (SELECT value AS id FROM json_each(?))
           SELECT taskId, ${usageSums} FROM (
             SELECT q.id AS taskId, ru.* FROM requested q JOIN run_usage ru ON ru.task_id = q.id
             UNION ALL
             SELECT q.id AS taskId, ru.* FROM requested q JOIN run_usage ru ON ru.pipeline_parent_id = q.id
           ) GROUP BY taskId`,
        ).all(JSON.stringify(batch));
        for (const { taskId, ...summary } of rows) result.set(taskId, summary);
      }
      return result;
    },

    queryUsage(opts: UsageQuery): UsageReport {
      const conditions: string[] = [];
      const params: (string | number)[] = [];
      if (opts.since !== undefined) {
        conditions.push("created_at >= ?");
        params.push(opts.since);
      }
      if (opts.pipeline) {
        conditions.push("(pipeline_id = ? OR lower(pipeline_name) = lower(?))");
        params.push(opts.pipeline, opts.pipeline);
      }
      if (opts.profile) {
        conditions.push("(profile_id = ? OR lower(profile_name) = lower(?))");
        params.push(opts.profile, opts.profile);
      }
      const source = `WITH filtered AS (
        SELECT * FROM run_usage ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
      )`;
      const total = conn.query<TaskUsageSummary, (string | number)[]>(
        `${source} SELECT ${usageSums} FROM filtered`,
      ).get(...params)!;
      if (!opts.by) {
        const items = conn.query<RunUsage, (string | number)[]>(
          `${source} SELECT ${usageColumns} FROM filtered ru ORDER BY ru.created_at DESC, ru.id DESC`,
        ).all(...params);
        return { total, items };
      }
      const column = { pipeline: "pipeline_name", profile: "profile_name", harness: "harness", model: "model" }[opts.by];
      const groups = conn.query<UsageGroup, (string | number)[]>(
        `${source} SELECT ${column} AS key, COUNT(*) AS count, ${usageSums}
         FROM filtered GROUP BY ${column} ORDER BY total DESC, key`,
      ).all(...params);
      return { total, groups };
    },
  };
  return runUsage;
}

export type RunUsageStore = ReturnType<typeof makeRunUsage>;
