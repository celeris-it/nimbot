import { mcpAttemptsSchema } from "../../../../scripts/state-schema.mjs";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { McpDiagnostic, McpStage } from "./mcp-diagnostics.js";

export const attemptResults = [
  "pending",
  "succeeded",
  "failed",
  "cancelled",
  "interrupted",
] as const;
export type McpAttemptResult = (typeof attemptResults)[number];
export interface McpAttemptEntry {
  attemptId: string;
  integrationId?: string;
  revision?: number;
  transport: string;
  operation: string;
  toolName?: string;
  agentId?: string;
  taskId?: string;
  invocationId?: string;
  startedAt: number;
  elapsedMs?: number;
  stage: McpStage;
  result: McpAttemptResult;
  diagnostic?: McpDiagnostic;
}
export const attemptFilters = z.strictObject({
  result: z.enum(attemptResults).optional(),
  agentId: z.string().min(1).max(128).optional(),
  attemptId: z.uuid().optional(),
  cursor: z.string().min(1).max(2048).optional(),
});
const position = z.tuple([z.number().int().nonnegative(), z.uuid()]);
const cursorSchema = z.strictObject({
  definitionId: z.string(),
  filter: z.string(),
  top: position,
  last: position,
  snapshot: z.number().int().nonnegative(),
});
export class McpHistoryCursorError extends Error {}
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const LIMIT = 5000;
function entry(row: Record<string, unknown>): McpAttemptEntry {
  return {
    attemptId: String(row.attempt_id),
    transport: String(row.transport),
    operation: String(row.operation),
    startedAt: Number(row.started_at),
    stage: row.stage as McpStage,
    result: row.result as McpAttemptResult,
    ...Object.fromEntries(
      [
        ["integrationId", row.integration_id],
        ["revision", row.revision],
        ["toolName", row.tool_name],
        ["agentId", row.agent_id],
        ["taskId", row.task_id],
        ["invocationId", row.invocation_id],
        ["elapsedMs", row.elapsed_ms],
      ].filter(([, value]) => value !== null),
    ),
    ...(typeof row.diagnostic_json === "string"
      ? { diagnostic: JSON.parse(row.diagnostic_json) as McpDiagnostic }
      : {}),
  };
}
export interface McpAttemptPage {
  items: Omit<McpAttemptEntry, "diagnostic">[];
  agents: string[];
  nextCursor?: string;
}
/** Open once, before accepting work. History has no cascading references to live configuration. */
export function openMcpAttemptStore(path: string, now = Date.now) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec(mcpAttemptsSchema);
  const prune = () => {
    db.prepare("DELETE FROM mcp_attempts WHERE started_at < ?").run(
      now() - RETENTION_MS,
    );
    db.exec(
      `DELETE FROM mcp_attempts WHERE attempt_id IN (SELECT attempt_id FROM mcp_attempts ORDER BY started_at DESC, attempt_id DESC LIMIT -1 OFFSET ${LIMIT})`,
    );
  };
  try {
    db.exec("BEGIN IMMEDIATE");
    const rows = db
      .prepare("SELECT * FROM mcp_attempts WHERE result = 'pending'")
      .all();
    for (const row of rows) {
      const diagnostic: McpDiagnostic = {
        attemptId: String(row.attempt_id),
        stage: row.stage as McpStage,
        elapsedMs: Math.max(0, now() - Number(row.started_at)),
        message: "MCP attempt interrupted by server restart.",
      };
      db.prepare(
        "UPDATE mcp_attempts SET result = 'interrupted', elapsed_ms = ?, diagnostic_json = ? WHERE attempt_id = ?",
      ).run(
        diagnostic.elapsedMs,
        JSON.stringify(diagnostic),
        diagnostic.attemptId,
      );
    }
    prune();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    db.close();
    throw error;
  }
  return {
    begin(value: McpAttemptEntry) {
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare(
          `INSERT INTO mcp_attempts (attempt_id, integration_id, revision, transport, operation, tool_name, agent_id, task_id, invocation_id, started_at, stage, result) VALUES (?,?,?,?,?,?,?,?,?,?,?,'pending')`,
        ).run(
          value.attemptId,
          value.integrationId ?? null,
          value.revision ?? null,
          value.transport,
          value.operation,
          value.toolName ?? null,
          value.agentId ?? null,
          value.taskId ?? null,
          value.invocationId ?? null,
          value.startedAt,
          value.stage,
        );
        prune();
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    stage(attemptId: string, stage: McpStage) {
      db.prepare(
        "UPDATE mcp_attempts SET stage = ? WHERE attempt_id = ? AND result = 'pending'",
      ).run(stage, attemptId);
    },
    finish(
      attemptId: string,
      result: Exclude<McpAttemptResult, "pending">,
      diagnostic: McpDiagnostic,
    ) {
      db.prepare(
        "UPDATE mcp_attempts SET result = ?, stage = ?, elapsed_ms = ?, diagnostic_json = ? WHERE attempt_id = ? AND result = 'pending'",
      ).run(
        result,
        diagnostic.stage,
        diagnostic.elapsedMs,
        JSON.stringify(diagnostic),
        attemptId,
      );
    },
    get(definitionId: string, attemptId: string) {
      const row = db
        .prepare(
          "SELECT * FROM mcp_attempts WHERE integration_id = ? AND attempt_id = ? AND started_at >= ?",
        )
        .get(definitionId, attemptId, now() - RETENTION_MS);
      return row ? entry(row) : undefined;
    },
    list(
      definitionId: string,
      input: z.infer<typeof attemptFilters>,
    ): McpAttemptPage {
      const { cursor, ...filters } = attemptFilters.parse(input);
      const filter = JSON.stringify([
        filters.result ?? null,
        filters.agentId ?? null,
        filters.attemptId ?? null,
      ]);
      let decoded: z.infer<typeof cursorSchema> | undefined;
      if (cursor) {
        try {
          decoded = cursorSchema.parse(
            JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
          );
          if (
            decoded.definitionId !== definitionId ||
            decoded.filter !== filter
          )
            throw new Error();
        } catch {
          throw new McpHistoryCursorError("Invalid MCP history cursor.");
        }
      }
      const snapshot =
        decoded?.snapshot ??
        Number(
          db
            .prepare(
              "SELECT coalesce(max(rowid), 0) AS snapshot FROM mcp_attempts",
            )
            .get()!.snapshot,
        );
      const where = ["integration_id = ?", "started_at >= ?", "rowid <= ?"];
      const args: (string | number)[] = [
        definitionId,
        now() - RETENTION_MS,
        snapshot,
      ];
      for (const [column, value] of [
        ["result", filters.result],
        ["agent_id", filters.agentId],
        ["attempt_id", filters.attemptId],
      ]) {
        if (value) {
          where.push(`${column} = ?`);
          args.push(value);
        }
      }
      if (decoded) {
        where.push(
          "(started_at, attempt_id) <= (?, ?)",
          "(started_at, attempt_id) < (?, ?)",
        );
        args.push(...decoded.top, ...decoded.last);
      }
      const rows = db
        .prepare(
          `SELECT * FROM mcp_attempts WHERE ${where.join(" AND ")} ORDER BY started_at DESC, attempt_id DESC LIMIT 51`,
        )
        .all(...args);
      const values = rows.slice(0, 50).map(entry);
      const top =
        decoded?.top ??
        (values[0] ? [values[0].startedAt, values[0].attemptId] : undefined);
      const last = values.at(-1);
      return {
        items: values.map((value) => {
          const summary = { ...value };
          delete summary.diagnostic;
          return summary;
        }),
        agents: db
          .prepare(
            "SELECT DISTINCT agent_id FROM mcp_attempts WHERE integration_id = ? AND started_at >= ? AND agent_id IS NOT NULL ORDER BY agent_id",
          )
          .all(definitionId, now() - RETENTION_MS)
          .map((row) => String(row.agent_id)),
        ...(rows.length > 50 && top && last
          ? {
              nextCursor: Buffer.from(
                JSON.stringify({
                  definitionId,
                  filter,
                  snapshot,
                  top,
                  last: [last.startedAt, last.attemptId],
                }),
              ).toString("base64url"),
            }
          : {}),
      };
    },
    close() {
      db.close();
    },
  };
}
export type McpAttemptStore = ReturnType<typeof openMcpAttemptStore>;
