import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import {
  openMcpAttemptStore,
  type McpAttemptEntry,
} from "./mcp-attempt-store.js";
import { createMcpAttempt } from "./mcp-diagnostics.js";
import { createLogger } from "../logger.js";

const closes: (() => void)[] = [];
afterEach(() => {
  for (const close of closes.splice(0).reverse()) close();
});
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "mcp-history-"));
  closes.push(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "server.sqlite");
}
function record(
  startedAt: number,
  integrationId = "integration",
  agentId = "agent",
): McpAttemptEntry {
  return {
    attemptId: randomUUID(),
    integrationId,
    agentId,
    transport: "https",
    operation: "call_tool",
    startedAt,
    stage: "initialize",
    result: "pending",
  };
}
it("persists stages, finalizes once, and recovers unfinished attempts across restart", () => {
  const path = fixture();
  let now = 1000;
  let store = openMcpAttemptStore(path, () => now);
  const completed = record(now);
  const pending = record(now);
  store.begin(completed);
  store.begin(pending);
  store.stage(pending.attemptId, "call_tool");
  const diagnostic = {
    attemptId: completed.attemptId,
    stage: completed.stage,
    elapsedMs: 4,
    message: "Completed",
  };
  store.finish(completed.attemptId, "succeeded", diagnostic);
  store.finish(completed.attemptId, "failed", diagnostic);
  store.close();
  now = 1100;
  store = openMcpAttemptStore(path, () => now);
  closes.push(() => store.close());
  expect(store.get("integration", completed.attemptId)?.result).toBe(
    "succeeded",
  );
  expect(store.get("integration", pending.attemptId)).toMatchObject({
    result: "interrupted",
    stage: "call_tool",
    elapsedMs: 100,
  });
  expect(store.get("foreign", pending.attemptId)).toBeUndefined();
});
it("paginates equal timestamps without duplicates and binds cursors to filters", () => {
  const store = openMcpAttemptStore(":memory:", () => 1000);
  closes.push(() => store.close());
  for (let i = 0; i < 65; i++) store.begin(record(1000));
  store.begin(record(1000, "foreign"));
  const first = store.list("integration", {});
  expect(first.items).toHaveLength(50);
  store.begin(record(1000));
  const second = store.list("integration", { cursor: first.nextCursor });
  expect(second.items).toHaveLength(15);
  expect(
    new Set([...first.items, ...second.items].map((row) => row.attemptId)).size,
  ).toBe(65);
  expect(() => store.list("foreign", { cursor: first.nextCursor })).toThrow();
  expect(() =>
    store.list("integration", { result: "failed", cursor: first.nextCursor }),
  ).toThrow();
  expect(store.list("integration", { agentId: "missing" }).items).toEqual([]);
  expect(
    store.list("integration", { attemptId: second.items[0]!.attemptId }).items,
  ).toHaveLength(1);
});
it("enforces global count and age on registration and startup without resurrecting evicted rows", () => {
  const path = fixture();
  let now = 1000;
  let store = openMcpAttemptStore(path, () => now);
  const oldest = record(0);
  store.begin(oldest);
  for (let i = 1; i <= 5000; i++)
    store.begin(record(i, i % 2 ? "integration" : "other"));
  expect(store.get("integration", oldest.attemptId)).toBeUndefined();
  store.finish(oldest.attemptId, "failed", {
    attemptId: oldest.attemptId,
    stage: "initialize",
    elapsedMs: 0,
    message: "gone",
  });
  expect(store.get("integration", oldest.attemptId)).toBeUndefined();
  now = 7 * 86400000 + 6000;
  expect(store.list("integration", {}).items).toEqual([]);
  store.close();
  store = openMcpAttemptStore(path, () => now);
  closes.push(() => store.close());
  expect(store.list("other", {}).items).toEqual([]);
  store.begin(record(now));
  expect(store.list("integration", {}).items).toHaveLength(1);
});
it("stores bounded sanitized diagnostics independently of silent logging", () => {
  const store = openMcpAttemptStore(":memory:");
  closes.push(() => store.close());
  const lines: string[] = [];
  const attempt = createMcpAttempt({
    store,
    integrationId: "integration",
    transport: "uvx",
    secrets: ["secret-value", "argument-value"],
    logger: createLogger((_level, line) => lines.push(line)),
  });
  attempt.stage = "call_tool";
  const diagnostic = attempt.fail("tool_error", "Tool call failed", {
    stderr: "secret-value argument-value\x1b[31m" + "é".repeat(8000),
  });
  expect(Buffer.byteLength(JSON.stringify(diagnostic))).toBeLessThanOrEqual(
    4096,
  );
  expect(diagnostic.message).toContain("provided no further details");
  expect(diagnostic.truncated).toBe(true);
  expect(store.get("integration", attempt.attemptId)?.diagnostic).toEqual(
    diagnostic,
  );
  expect(JSON.stringify(diagnostic) + lines.join("")).not.toMatch(
    /secret-value|argument-value|\\u001b/,
  );
  expect(lines.join("")).toContain(attempt.attemptId);
});
