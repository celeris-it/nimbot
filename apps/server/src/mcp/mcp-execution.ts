import { createMcpAttempt } from "./mcp-diagnostics.js";
import type { Logger } from "../logger.js";
import type { McpLocalRuntime } from "./mcp-local.js";
import type { McpCatalog } from "./mcp-catalog.js";
import { SdkError, SdkErrorCode } from "@modelcontextprotocol/client";
import type { McpCredentials } from "./mcp-credentials.js";
import { createMcpConnection } from "./mcp-connection.js";
import { createMcpToolSelection } from "./mcp-tool-selection.js";
import type { ToolOutcome } from "../tasks/tool-dispatch.js";

function canonical(value: unknown, depth = 0): unknown {
  if (depth > 32) throw new Error("MCP schema is too deep.");
  if (Array.isArray(value))
    return value.map((item) => canonical(item, depth + 1));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [
          key,
          canonical((value as Record<string, unknown>)[key], depth + 1),
        ]),
    );
  return value;
}

function redact(value: unknown, secrets: string[], depth = 0): unknown {
  if (depth > 30) throw new Error("MCP result is too deep.");
  if (typeof value === "string")
    return secrets.reduce(
      (text, secret) => text.replaceAll(secret, "[redacted]"),
      value,
    );
  if (Array.isArray(value))
    return value.map((item) => redact(item, secrets, depth + 1));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        redact(key, secrets, depth + 1) as string,
        redact(item, secrets, depth + 1),
      ]),
    );
  return value;
}

function inputStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(inputStrings);
  if (value && typeof value === "object")
    return Object.values(value).flatMap(inputStrings);
  return [];
}

/**
 * Server-only remote execution. The caller authorizes the task and records the
 * invocation intent before entering this service.
 */
export function createMcpExecution(config: {
  catalog: McpCatalog;
  credentials: Pick<McpCredentials, "read"> &
    Partial<Pick<McpCredentials, "readEnvironment">>;
  localRuntime?: McpLocalRuntime;
  request?: typeof fetch;
  timeoutMs?: number;
  logger?: Logger;
}) {
  const selection = createMcpToolSelection(config.catalog);
  const timeoutMs = config.timeoutMs ?? 30_000;
  return async function execute(
    agentId: string,
    operation: string,
    input: unknown,
    context: { signal: AbortSignal; allowed(): boolean },
  ): Promise<ToolOutcome> {
    let connection:
      | ReturnType<typeof createMcpConnection>
      | ReturnType<McpLocalRuntime["connect"]>
      | undefined;
    let uncertain = false;
    let attempt: ReturnType<typeof createMcpAttempt> | undefined;
    const secrets: (string | undefined)[] = [];
    const allowed = () => {
      try {
        return (
          !context.signal.aborted &&
          context.allowed() &&
          !!selection.resolve(agentId, operation)
        );
      } catch {
        return false;
      }
    };
    try {
      if (context.signal.aborted) return { ok: false, error: "cancelled" };
      const selected = selection.resolve(agentId, operation);
      if (!selected || !allowed()) return { ok: false, error: "denied" };
      secrets.push(selected.endpoint, ...(selected.local?.args ?? []));
      attempt = createMcpAttempt({
        integrationId: selected.definitionId,
        transport: selected.local?.launcher ?? "https",
        agentId,
        toolName: selected.tool.name,
        secrets,
        logger: config.logger,
      });
      const args = selection.validate(agentId, operation, input);
      if (!args) return { ok: false, error: "failed" };
      // Snapshot before asynchronous credential reads and negotiation.
      const argumentsSnapshot = JSON.parse(JSON.stringify(args)) as Record<
        string,
        unknown
      >;
      secrets.push(
        JSON.stringify(argumentsSnapshot),
        ...inputStrings(argumentsSnapshot),
      );
      const binding = config.catalog.credentialBinding(selected.definitionId);
      if (
        !binding ||
        binding.revision !== selected.revision ||
        binding.required
      )
        return { ok: false, error: "denied" };
      const local = selected.local;
      const environment =
        local && binding.reference
          ? await config.credentials.readEnvironment?.(
              selected.definitionId,
              selected.revision,
            )
          : undefined;
      const credential =
        !local && binding.reference
          ? await config.credentials.read(
              selected.definitionId,
              selected.revision,
            )
          : undefined;
      secrets.push(credential, ...Object.values(environment ?? {}));
      if (binding.reference && !credential && !environment) {
        attempt.fail("credential_missing");
        return { ok: false, error: "unavailable" };
      }
      if (!allowed()) return { ok: false, error: "denied" };
      if (local && !config.localRuntime) {
        attempt.stage = "launch";
        attempt.fail("runtime_unavailable");
        return { ok: false, error: "unavailable" };
      }
      attempt.stage = local ? "launch" : "initialize";
      connection = local
        ? config.localRuntime!.connect(
            { ...local, id: selected.definitionId },
            environment ?? {},
            { signal: context.signal, allowed, timeoutMs },
          )
        : createMcpConnection({
            endpoint: selected.endpoint,
            credential,
            signal: context.signal,
            allowed,
            request: config.request ?? fetch,
            timeoutMs,
          });
      attempt.stage = "initialize";
      const { client, signal } = connection;
      if ("initialize" in connection) await connection.initialize();
      else
        await client.connect(connection.transport, {
          signal,
          timeout: timeoutMs,
        });
      attempt.stage = "list_tools";
      let listed: Awaited<ReturnType<typeof client.listTools>>;
      try {
        listed = await client.listTools(undefined, {
          signal,
          timeout: timeoutMs,
          cacheMode: "bypass",
        });
      } catch (error) {
        if (
          error instanceof SdkError &&
          error.code === SdkErrorCode.InvalidResult &&
          allowed()
        ) {
          attempt.fail("invalid_tool_listing", error, connection.diagnostic);
          config.catalog.blockTool(
            selected.definitionId,
            selected.revision,
            selected.tool.name,
          );
          return { ok: false, error: "denied" };
        }
        throw error;
      }
      const matches = listed.tools.filter(
        (tool) => tool.name === selected.tool.name,
      );
      if (!allowed()) return { ok: false, error: "denied" };
      let sameSchema = false;
      try {
        sameSchema =
          matches.length === 1 &&
          JSON.stringify(canonical(matches[0]!.inputSchema)) ===
            JSON.stringify(canonical(selected.tool.inputSchema));
      } catch {
        // An unusable live schema also needs administrator review.
      }
      if (!sameSchema) {
        attempt.fail("schema_changed", undefined, connection.diagnostic);
        config.catalog.blockTool(
          selected.definitionId,
          selected.revision,
          selected.tool.name,
        );
        return { ok: false, error: "denied" };
      }
      signal.throwIfAborted();
      // Explicit pinned metadata avoids SDK cache-driven schema/header changes and
      // its corrective tool-call retry. Never attach remote output schemas or hints.
      attempt.stage = "call_tool";
      uncertain = selected.tool.access === "write";
      const result = await client.callTool(
        { name: selected.tool.name, arguments: argumentsSnapshot },
        {
          signal,
          timeout: timeoutMs,
          toolDefinition: {
            name: selected.tool.name,
            inputSchema: { ...selected.tool.inputSchema, type: "object" },
          },
        },
      );
      if (!allowed())
        return { ok: false, error: uncertain ? "interrupted" : "denied" };
      if (result.isError) {
        const remoteDiagnostic = !("initialize" in connection)
          ? connection.diagnostic
          : undefined;
        await connection.close();
        attempt.fail(
          "tool_error",
          undefined,
          remoteDiagnostic ?? connection.diagnostic,
        );
      }
      const safe = redact(
        {
          content: result.content,
          ...(result.structuredContent === undefined
            ? {}
            : { structuredContent: result.structuredContent }),
          ...(result.isError === undefined ? {} : { isError: result.isError }),
        },
        [
          credential,
          selected.endpoint,
          ...Object.values(environment ?? {}),
        ].filter((value): value is string => !!value),
      );
      return { ok: true, result: safe };
    } catch (error) {
      let failure = connection?.failure;
      const timedOut = connection?.timedOut;
      const cancelled = context.signal.aborted || !allowed();
      const remoteDiagnostic =
        connection && !("initialize" in connection)
          ? connection.diagnostic
          : undefined;
      await connection?.close();
      if (connection?.failure === "response_too_large")
        failure = "response_too_large";
      if (!cancelled)
        attempt?.fail(
          failure ?? (timedOut ? "timeout" : "unavailable"),
          error,
          remoteDiagnostic ?? connection?.diagnostic,
        );
      if (failure === "response_too_large")
        return { ok: false, error: "response_too_large" };
      return {
        ok: false,
        error: uncertain
          ? "interrupted"
          : context.signal.aborted
            ? "cancelled"
            : timedOut
              ? "timeout"
              : "unavailable",
      };
    } finally {
      await connection?.close();
    }
  };
}
