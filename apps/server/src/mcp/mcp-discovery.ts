import { mergeMcpEnvironment } from "./mcp-environment.js";
import { createMcpAttempt, type McpDiagnostic } from "./mcp-diagnostics.js";
import type { Logger } from "../logger.js";
import { SdkError, SdkErrorCode } from "@modelcontextprotocol/client";
import {
  createMcpConnection,
  type McpConnectionFailure,
} from "./mcp-connection.js";

import {
  McpLocalError,
  type McpLocalFailure,
  type McpLocalRuntime,
  type McpLocalTarget,
} from "./mcp-local.js";

export interface McpDiscoveredTool {
  name: string;
  inputSchema: Record<string, unknown>;
}

export type McpDiscoveryResult =
  | { status: "connected"; tools: McpDiscoveredTool[]; omitted?: string[] }
  | {
      diagnostic?: McpDiagnostic;
      status:
        | "timeout"
        | "unavailable"
        | "pagination_limit"
        | McpConnectionFailure
        | McpLocalFailure;
    };

export type McpActivationResult =
  | { status: "connected"; added: number; omitted: string[] }
  | Exclude<McpDiscoveryResult, { status: "connected" }>
  | { status: "catalog_limit"; diagnostic?: McpDiagnostic };

const MAX_SCHEMA_BYTES = 16 * 1024;

/** Short-lived administrator discovery. Only protocol negotiation and listing are performed. */
export function createMcpDiscovery(
  request: typeof fetch = fetch,
  timeoutMs = 8000,
  runtime?: McpLocalRuntime,
  logger?: Logger,
  store?: import("./mcp-attempt-store.js").McpAttemptStore,
) {
  return async function discover(
    endpoint: string,
    credential?: string,
    signal?: AbortSignal,
    allowed: () => boolean = () => true,
    local?: {
      target: McpLocalTarget;
      environment: Record<string, string>;
      publicEnvironment?: Record<string, string> | null;
    },
    integrationId?: string,
    existingAttempt?: ReturnType<typeof createMcpAttempt>,
  ): Promise<McpDiscoveryResult> {
    const attempt =
      existingAttempt ??
      createMcpAttempt({
        store,
        integrationId: local?.target.id ?? integrationId,
        transport: local?.target.launcher ?? "https",
        secrets: [
          endpoint,
          credential,
          ...Object.values(local?.environment ?? {}),
          ...(local?.target.args ?? []),
        ],
        logger,
      });
    attempt.addSecrets([
      endpoint,
      credential,
      ...Object.values(local?.environment ?? {}),
      ...(local?.target.args ?? []),
    ]);
    let connection:
      | ReturnType<typeof createMcpConnection>
      | ReturnType<McpLocalRuntime["connect"]>
      | undefined;
    try {
      attempt.stage = local ? "launch" : "initialize";
      if (local && !runtime) throw new Error("Local MCP runtime unavailable");
      connection = local
        ? runtime!.connect(
            local.target,
            mergeMcpEnvironment(local.publicEnvironment, local.environment),
            {
              signal,
              allowed,
              timeoutMs,
            },
          )
        : createMcpConnection({
            endpoint,
            credential,
            signal,
            allowed,
            request,
            timeoutMs,
          });
      attempt.stage = "initialize";
      const { client, signal: lifetime } = connection;
      if ("initialize" in connection) await connection.initialize();
      else
        await client.connect(connection.transport, {
          signal: lifetime,
          timeout: timeoutMs,
        });
      attempt.stage = "list_tools";
      const { tools } = await client.listTools(undefined, {
        signal: lifetime,
        timeout: timeoutMs,
        cacheMode: "bypass",
      });
      const rejectedText = [
        local ? undefined : new URL(endpoint).href,
        credential,
        ...Object.values(local?.environment ?? {}),
      ]
        .filter((value): value is string => !!value)
        .map((value) => JSON.stringify(value).slice(1, -1));
      const counts = new Map<string, number>();
      for (const { name } of tools)
        counts.set(name, (counts.get(name) ?? 0) + 1);
      const omitted = new Set<string>();
      const reportOmission = (name: string) => {
        omitted.add(
          /^[A-Za-z0-9_.-]{1,128}$/.test(name) &&
            !rejectedText.some((value) => name.includes(value))
            ? name
            : "(unavailable)",
        );
      };
      const discovered: McpDiscoveredTool[] = [];
      for (const { name, inputSchema } of tools) {
        if (
          !/^[A-Za-z0-9_.-]{1,128}$/.test(name) ||
          counts.get(name) !== 1 ||
          !inputSchema ||
          typeof inputSchema !== "object" ||
          Array.isArray(inputSchema) ||
          !("type" in inputSchema) ||
          inputSchema.type !== "object"
        ) {
          reportOmission(name);
          continue;
        }
        const encoded = JSON.stringify({ name, inputSchema });
        if (
          Buffer.byteLength(encoded) > MAX_SCHEMA_BYTES ||
          rejectedText.some((value) => encoded.includes(value))
        ) {
          reportOmission(name);
          continue;
        }
        discovered.push({ name, inputSchema });
      }
      attempt.observe(connection.diagnostic);
      if (!existingAttempt) attempt.succeed();
      return {
        status: "connected",
        tools: discovered,
        ...(omitted.size ? { omitted: [...omitted] } : {}),
      };
    } catch (error) {
      let status: Exclude<
        McpDiscoveryResult,
        { status: "connected" }
      >["status"] =
        connection?.failure === "response_too_large"
          ? ("response_too_large" as const)
          : connection?.timedOut
            ? "timeout"
            : (connection?.failure ??
              (error instanceof McpLocalError ? error.status : undefined) ??
              (error instanceof SdkError &&
              error.code === SdkErrorCode.ListPaginationExceeded
                ? "pagination_limit"
                : "unavailable"));
      const cancelled = signal?.aborted || !allowed();
      const remoteDiagnostic =
        connection && !("initialize" in connection)
          ? connection.diagnostic
          : undefined;
      // Close first so the Host can report stderr and exit metadata on timeout
      // or protocol failure. Snapshot status before close aborts the transport.
      await connection?.close();
      if (connection?.failure === "response_too_large")
        status = "response_too_large";
      return {
        status,
        ...{
          diagnostic: attempt.fail(
            status,
            error,
            remoteDiagnostic ?? connection?.diagnostic,
            cancelled ? "cancelled" : "failed",
          ),
        },
      };
    } finally {
      await connection?.close();
    }
  };
}
