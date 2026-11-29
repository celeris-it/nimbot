import { randomUUID } from "node:crypto";
import {
  SdkError,
  SdkHttpError,
  ProtocolError,
} from "@modelcontextprotocol/client";
import type { McpAttemptStore, McpAttemptResult } from "./mcp-attempt-store.js";
import { log, redact, type Logger } from "../logger.js";

export type McpStage =
  "credentials" | "launch" | "initialize" | "list_tools" | "call_tool";
export interface McpProcessDiagnostic {
  stderr?: string;
  stderrTruncated?: boolean;
  oversized?: boolean;
  exitCode?: number;
  signal?: string;
  code?: string;
  httpStatus?: number;
  requests?: number;
  retryAfter?: string;
}
export interface McpDiagnostic {
  attemptId: string;
  stage: McpStage;
  elapsedMs: number;
  message: string;
  category?: "transport" | "json_rpc" | "tool" | "local" | "configuration";
  detail?: string;
  truncated?: boolean;
  exitCode?: number;
  signal?: string;
  errorCode?: string | number;
  httpStatus?: number;
  requests?: number;
  retryAfter?: string;
}

const MAX_DETAIL_BYTES = 4096;
const controls = (text: string) =>
  text
    // Strip terminal escapes and non-printing controls, preserving lines and tabs.
    // eslint-disable-next-line no-control-regex -- Terminal output contains ANSI controls.
    .replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))/g, "")
    // eslint-disable-next-line no-control-regex -- Preserve only printable text, tabs and newlines.
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");

function encoded(value: string) {
  try {
    return encodeURIComponent(value);
  } catch {
    return "";
  }
}

export function mcpDiagnosticSanitizer(values: (string | undefined)[]) {
  const secrets = [
    ...new Set(
      values
        .filter((value): value is string => !!value)
        .flatMap((value) => [
          value,
          controls(value),
          JSON.stringify(value).slice(1, -1),
          encoded(value),
        ]),
    ),
  ]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  return (text: string) => {
    const replace = (input: string) =>
      secrets.reduce(
        (out, secret) => out.replaceAll(secret, "[redacted]"),
        input,
      );
    return redact(replace(controls(replace(text)))).replace(
      /\b0x[a-f0-9]{64}\b/gi,
      "[redacted]",
    );
  };
}

/** A small, stderr-free diagnostic that can cross the Host boundary. */
export type McpToolDiagnostic = Pick<
  McpDiagnostic,
  | "attemptId"
  | "stage"
  | "message"
  | "errorCode"
  | "httpStatus"
  | "exitCode"
  | "signal"
  | "category"
  | "requests"
  | "retryAfter"
>;
export function modelDiagnostic(value: McpDiagnostic): McpToolDiagnostic {
  const {
    attemptId,
    stage,
    message,
    errorCode,
    httpStatus,
    exitCode,
    signal,
    category,
    requests,
    retryAfter,
  } = value;
  const summary: McpToolDiagnostic = {
    attemptId,
    stage,
    message: byteText(message, 512),
    ...(errorCode === undefined ? {} : { errorCode }),
    ...(httpStatus === undefined ? {} : { httpStatus }),
    ...(exitCode === undefined ? {} : { exitCode }),
    ...(signal ? { signal } : {}),
    ...(category ? { category } : {}),
    ...(requests === undefined ? {} : { requests }),
    ...(retryAfter ? { retryAfter } : {}),
  };
  while (Buffer.byteLength(JSON.stringify(summary)) > 1024)
    summary.message = byteText(
      summary.message,
      Math.floor(Buffer.byteLength(summary.message) * 0.9),
    );
  return summary;
}
function byteText(text: string, limit: number) {
  return Buffer.from(text)
    .subarray(0, limit)
    .toString("utf8")
    .replace(/\uFFFD+$/, "");
}

/** One lifecycle for preparation, connection and execution. Never retain raw errors. */
export function createMcpAttempt(options: {
  integrationId?: string;
  revision?: number;
  operation?: string;
  transport: "https" | "npx" | "pnpm" | "uvx";
  secrets: (string | undefined)[];
  agentId?: string;
  toolName?: string;
  taskId?: string;
  invocationId?: string;
  store?: McpAttemptStore;
  publish?(diagnostic: McpToolDiagnostic): void;
  logger?: Logger;
}) {
  const started = Date.now();
  const attemptId = randomUUID();
  const logger = options.logger ?? log;
  let stage: McpStage = "credentials";
  let final: McpDiagnostic | undefined;
  let observed: McpProcessDiagnostic = {};
  const fields = {
    attemptId,
    integrationId: options.integrationId,
    revision: options.revision,
    transport: options.transport,
    operation: options.operation ?? "discover",
    toolName: options.toolName
      ? mcpDiagnosticSanitizer(options.secrets)(options.toolName)
      : undefined,
    agentId: options.agentId,
    taskId: options.taskId,
    invocationId: options.invocationId,
  };
  options.store?.begin({
    ...fields,
    startedAt: started,
    stage,
    result: "pending",
  });
  const publish = (value: McpDiagnostic) =>
    options.publish?.(modelDiagnostic(value));
  publish({
    attemptId,
    stage,
    elapsedMs: 0,
    message: "MCP connection is being prepared.",
  });
  logger.info("mcp.started", fields);
  function finish(
    result: Exclude<McpAttemptResult, "pending">,
    diagnostic: McpDiagnostic,
  ) {
    if (final) return final;
    final = diagnostic;
    try {
      options.store?.finish(attemptId, result, diagnostic);
    } catch {
      logger.warn("mcp.history_update_failed", fields);
    }
    publish(diagnostic);
    const summary = {
      ...fields,
      toolName: options.toolName
        ? mcpDiagnosticSanitizer(options.secrets)(options.toolName)
        : undefined,
      result,
      stage,
      elapsedMs: diagnostic.elapsedMs,
      errorCode: diagnostic.errorCode,
      httpStatus: diagnostic.httpStatus,
      requests: diagnostic.requests,
      retryAfter: diagnostic.retryAfter,
      exitCode: diagnostic.exitCode,
      signal: diagnostic.signal,
      truncated: diagnostic.truncated,
      category: diagnostic.category,
    };
    if (result === "failed" || result === "interrupted")
      logger.warn("mcp.failed", summary);
    else logger.info("mcp.finished", summary);
    // Use numbered parts so the logger's per-field bound does not lose detail.
    for (const [index, detail] of (
      JSON.stringify(diagnostic).match(/[\s\S]{1,500}/g) ?? []
    ).entries()) {
      if (result !== "succeeded" && result !== "cancelled")
        logger.warn("mcp.diagnostic", { attemptId, part: index + 1, detail });
    }
    return diagnostic;
  }
  return {
    attemptId,
    get stage() {
      return stage;
    },
    set stage(value: McpStage) {
      if (final) return;
      stage = value;
      options.store?.stage(attemptId, value);
      publish({
        attemptId,
        stage,
        elapsedMs: Date.now() - started,
        message: `MCP ${stage} in progress.`,
      });
    },
    get diagnostic() {
      return final;
    },
    get summary() {
      return modelDiagnostic(
        final ?? {
          attemptId,
          stage,
          elapsedMs: Date.now() - started,
          message: `MCP ${stage} did not complete; the outcome may be uncertain.`,
        },
      );
    },
    addSecrets(values: (string | undefined)[]) {
      options.secrets.push(...values);
    },
    observe(process: McpProcessDiagnostic) {
      observed = { ...process };
    },
    succeed(process: McpProcessDiagnostic = observed) {
      return finish("succeeded", {
        attemptId,
        stage,
        elapsedMs: Date.now() - started,
        message: "MCP operation completed.",
        ...(process.httpStatus === undefined
          ? {}
          : { httpStatus: process.httpStatus }),
        ...(process.requests === undefined
          ? {}
          : { requests: process.requests }),
      });
    },
    fail(
      status: string,
      error?: unknown,
      process: McpProcessDiagnostic = {},
      result: Exclude<McpAttemptResult, "pending" | "succeeded"> = "failed",
    ): McpDiagnostic {
      if (final) return final;
      const sanitize = mcpDiagnosticSanitizer(options.secrets);
      const overlap = Math.max(
        8192,
        ...options.secrets.map((value) =>
          value
            ? Math.max(
                value.length,
                JSON.stringify(value).length,
                encoded(value).length,
              )
            : 0,
        ),
      );
      const raw = process.stderrTruncated
        ? process.stderr?.slice(overlap)
        : process.stderr;
      const code =
        process.code ??
        (error instanceof SdkError || error instanceof ProtocolError
          ? error.code
          : error instanceof Error
            ? ((error as NodeJS.ErrnoException).code ??
              (error.cause as NodeJS.ErrnoException | undefined)?.code)
            : undefined);
      let message = sanitize(
        stage === "credentials"
          ? `MCP credentials ${result} (${status}).`
          : error instanceof SdkHttpError
            ? `MCP endpoint returned HTTP ${error.data.status}.`
            : error instanceof Error
              ? error.message
              : typeof error === "string"
                ? error
                : `MCP ${stage} ${result} (${status}).`,
      );
      if (status === "response_too_large")
        message = "The MCP response exceeds Nimbot's size limit. " + message;
      if (/(?:^|: )Tool call failed[.]?$/.test(message.trim()))
        message += ". The MCP endpoint provided no further details.";
      if (result === "interrupted")
        message =
          byteText(message, 384) +
          " The operation outcome is uncertain; do not retry automatically.";
      const diagnostic: McpDiagnostic = {
        attemptId,
        stage,
        elapsedMs: Date.now() - started,
        message: byteText(message, 512),
        category:
          status === "tool_error"
            ? "tool"
            : error instanceof ProtocolError
              ? "json_rpc"
              : stage === "credentials"
                ? "configuration"
                : process.exitCode !== undefined || stage === "launch"
                  ? "local"
                  : "transport",
        ...(process.exitCode === undefined
          ? {}
          : { exitCode: process.exitCode }),
        ...(process.signal
          ? { signal: byteText(sanitize(process.signal), 64) }
          : {}),
        ...(typeof code === "number" && Number.isFinite(code)
          ? { errorCode: code }
          : typeof code === "string" && /^[A-Z_0-9]{1,64}$/.test(code)
            ? { errorCode: sanitize(code) }
            : {}),
        ...(process.httpStatus === undefined
          ? {}
          : { httpStatus: process.httpStatus }),
        ...(process.requests === undefined
          ? {}
          : { requests: process.requests }),
        ...(process.retryAfter ? { retryAfter: process.retryAfter } : {}),
      };
      const safe = sanitize(raw ?? "");
      let detail = Buffer.from(safe)
        .subarray(-MAX_DETAIL_BYTES)
        .toString("utf8")
        .replace(/^\uFFFD+/, "");
      if (detail) diagnostic.detail = detail;
      if (
        process.stderrTruncated ||
        Buffer.byteLength(safe) > MAX_DETAIL_BYTES ||
        Buffer.byteLength(message) > 512
      )
        diagnostic.truncated = true;
      // Measure JSON, including escaping and metadata, rather than only stderr.
      while (
        Buffer.byteLength(JSON.stringify(diagnostic)) > MAX_DETAIL_BYTES &&
        detail
      ) {
        diagnostic.truncated = true;
        detail = [...detail]
          .slice(Math.max(1, Math.ceil(detail.length / 10)))
          .join("");
        if (detail) diagnostic.detail = detail;
        else delete diagnostic.detail;
      }
      return finish(result, diagnostic);
    },
  };
}
