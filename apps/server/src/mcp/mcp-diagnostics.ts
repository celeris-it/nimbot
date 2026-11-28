import { randomUUID } from "node:crypto";
import { SdkError } from "@modelcontextprotocol/client";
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
}
export interface McpDiagnostic {
  attemptId: string;
  stage: McpStage;
  elapsedMs: number;
  message: string;
  detail?: string;
  truncated?: boolean;
  exitCode?: number;
  signal?: string;
  errorCode?: string | number;
  httpStatus?: number;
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

/** One diagnostic per failed attempt. Raw protocol messages and HTTP bodies are never inspected. */
export function createMcpAttempt(options: {
  integrationId?: string;
  transport: "https" | "npx" | "pnpm" | "uvx";
  secrets: (string | undefined)[];
  agentId?: string;
  toolName?: string;
  logger?: Logger;
}) {
  const started = Date.now();
  const attemptId = randomUUID();
  const logger = options.logger ?? log;
  return {
    stage: "credentials" as McpStage,
    fail(
      status: string,
      error?: unknown,
      process: McpProcessDiagnostic = {},
    ): McpDiagnostic {
      const sanitize = mcpDiagnosticSanitizer(options.secrets);
      // A retained raw tail may begin midway through a secret. Drop a full
      // overlap before sanitizing, including escaped forms and tool inputs.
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
      const safe = sanitize(raw ?? "");
      const bytes = Buffer.from(safe);
      const tail = bytes
        .subarray(-MAX_DETAIL_BYTES)
        .toString("utf8")
        .replace(/^\uFFFD+/, "");
      const code =
        process.code ??
        (error instanceof SdkError
          ? error.code
          : error instanceof Error
            ? ((error as NodeJS.ErrnoException).code ??
              (error.cause as NodeJS.ErrnoException | undefined)?.code)
            : undefined);
      const diagnostic: McpDiagnostic = {
        attemptId,
        stage: this.stage,
        elapsedMs: Date.now() - started,
        message: `MCP ${this.stage} failed (${status}).`,
        ...(tail ? { detail: tail } : {}),
        ...(process.stderrTruncated || bytes.length > MAX_DETAIL_BYTES
          ? { truncated: true }
          : {}),
        ...(process.exitCode === undefined
          ? {}
          : { exitCode: process.exitCode }),
        ...(process.signal ? { signal: sanitize(process.signal) } : {}),
        ...(typeof code === "number"
          ? { errorCode: code }
          : typeof code === "string" && /^[A-Z_0-9]{1,64}$/.test(code)
            ? { errorCode: sanitize(code) }
            : {}),
        ...(process.httpStatus === undefined
          ? {}
          : { httpStatus: process.httpStatus }),
      };
      const fields = {
        attemptId,
        integrationId: options.integrationId,
        transport: options.transport,
        agentId: options.agentId,
        toolName: options.toolName ? sanitize(options.toolName) : undefined,
        stage: diagnostic.stage,
        elapsedMs: diagnostic.elapsedMs,
        status,
        exitCode: diagnostic.exitCode,
        signal: diagnostic.signal,
        errorCode: diagnostic.errorCode,
        httpStatus: diagnostic.httpStatus,
        truncated: diagnostic.truncated,
      };
      logger.warn("mcp.failed", fields);
      if (diagnostic.detail) {
        const parts = diagnostic.detail.match(/[\s\S]{1,500}/gu) ?? [];
        parts.forEach((detail, index) =>
          logger.warn("mcp.diagnostic", {
            attemptId,
            integrationId: options.integrationId,
            part: index + 1,
            parts: parts.length,
            detail,
          }),
        );
      }
      return diagnostic;
    },
  };
}
