import { expect, it } from "vitest";
import { createLogger } from "../logger.js";
import { createMcpAttempt, mcpDiagnosticSanitizer } from "./mcp-diagnostics.js";

it("redacts configured, escaped and encoded values before removing controls and truncating", () => {
  const value = 'private-"key\\value';
  const sanitize = mcpDiagnosticSanitizer([
    value,
    "split-secret",
    "https://mcp.test/private?key=abc",
  ]);
  const input = [
    value,
    JSON.stringify(value).slice(1, -1),
    encodeURIComponent(value),
    "split-\x1b[31msecret",
    "https://mcp.test/private?key=abc",
    `0x${"a".repeat(64)}`,
  ].join("\n");
  expect(sanitize(input)).toBe(Array(6).fill("[redacted]").join("\n"));
});

it("bounds diagnostics and correlates log parts with sanitized error messages", () => {
  const entries: Record<string, unknown>[] = [];
  const attempt = createMcpAttempt({
    integrationId: "integration",
    transport: "uvx",
    secrets: ["private-value"],
    logger: createLogger((_level, line) => entries.push(JSON.parse(line))),
  });
  attempt.stage = "initialize";
  const diagnostic = attempt.fail(
    "startup_failed",
    new Error("never-log-protocol-content"),
    {
      stderr:
        "x".repeat(6000) +
        "\nprivate-value\nValueError: required variable missing",
      exitCode: 1,
    },
  );
  expect(diagnostic).toMatchObject({
    stage: "initialize",
    exitCode: 1,
    truncated: true,
  });
  expect(Buffer.byteLength(diagnostic.detail!)).toBeLessThanOrEqual(4096);
  expect(diagnostic.detail).toContain("[redacted]");
  expect(diagnostic.detail).toContain("ValueError: required variable missing");
  expect(entries.find((entry) => entry.event === "mcp.failed")).toMatchObject({
    event: "mcp.failed",
    attemptId: diagnostic.attemptId,
    integrationId: "integration",
  });
  const parts = entries.filter((entry) => entry.event === "mcp.diagnostic");
  expect(parts.length).toBeLessThanOrEqual(9);
  expect(
    parts.every(
      (part) =>
        part.attemptId === diagnostic.attemptId &&
        String(part.detail).length <= 500,
    ),
  ).toBe(true);
  expect(JSON.parse(parts.map((part) => part.detail).join(""))).toEqual(
    diagnostic,
  );
  expect(Buffer.byteLength(JSON.stringify(diagnostic))).toBeLessThanOrEqual(
    4096,
  );
  expect(JSON.stringify({ diagnostic, entries })).not.toMatch(/private-value/);
});

it("drops the unsafe leading overlap of a raw tail before exposing a diagnostic", () => {
  const secret = "a".repeat(4000);
  const attempt = createMcpAttempt({
    transport: "uvx",
    secrets: [secret],
    logger: createLogger(() => {}),
  });
  const diagnostic = attempt.fail("startup_failed", undefined, {
    stderr: secret.slice(3000) + "x".repeat(28000) + "\nuseful error",
    stderrTruncated: true,
  });
  expect(diagnostic.detail).not.toContain("a");
  expect(diagnostic.detail).toContain("useful error");
  expect(diagnostic.truncated).toBe(true);
});

it("keeps attempt IDs and secret sets independent", () => {
  const logs: string[] = [];
  const logger = createLogger((_level, line) => logs.push(line));
  const a = createMcpAttempt({
    integrationId: "a",
    transport: "https",
    secrets: ["secret-a"],
    logger,
  });
  const b = createMcpAttempt({
    integrationId: "b",
    transport: "https",
    secrets: ["secret-b"],
    logger,
  });
  const first = a.fail("unavailable", undefined, {
    stderr: "secret-a",
    httpStatus: 500,
  });
  const second = b.fail("unauthorized", undefined, {
    stderr: "secret-b",
    httpStatus: 401,
  });
  expect(first.attemptId).not.toBe(second.attemptId);
  expect(first.httpStatus).toBe(500);
  expect(second.httpStatus).toBe(401);
  expect(logs.join("")).not.toMatch(/secret-a|secret-b/);
});

it("bounds the serialized model summary even when messages need JSON escaping", () => {
  const attempt = createMcpAttempt({ transport: "https", secrets: [] });
  attempt.stage = "initialize";
  attempt.fail("unavailable", new Error('"\\\n'.repeat(1000)), {
    code: "ERROR",
    httpStatus: 429,
    requests: 12,
    retryAfter: "Sun, 06 Nov 1994 08:49:37 GMT",
  });
  expect(
    Buffer.byteLength(JSON.stringify(attempt.summary)),
  ).toBeLessThanOrEqual(1024);
  expect(attempt.summary).not.toHaveProperty("detail");
});

it("keeps Unicode diagnostic log parts intact across the logger's UTF-16 field limit", () => {
  const entries: Record<string, unknown>[] = [];
  const attempt = createMcpAttempt({
    transport: "uvx",
    secrets: [],
    logger: createLogger((_level, line) => entries.push(JSON.parse(line))),
  });
  const diagnostic = attempt.fail("unavailable", new Error("Process failed"), {
    stderr: "🙂".repeat(2000),
  });
  const json = entries
    .filter((entry) => entry.event === "mcp.diagnostic")
    .map((entry) => entry.detail)
    .join("");
  expect(JSON.parse(json)).toEqual(diagnostic);
});
