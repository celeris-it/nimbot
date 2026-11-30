import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Client } from "@modelcontextprotocol/client";
import type { McpCatalog, McpDefinition } from "./mcp-catalog.js";
import type { McpCredentials } from "./mcp-credentials.js";
import type { McpLocalRuntime, McpLocalTarget } from "./mcp-local.js";
import { mergeMcpEnvironment } from "./mcp-environment.js";
import { createMcpAttempt, type McpDiagnostic } from "./mcp-diagnostics.js";
import type { McpAttemptStore } from "./mcp-attempt-store.js";
import { log } from "../logger.js";

export interface McpRuntimeStatus {
  state: "disabled" | "starting" | "ready" | "retrying" | "failed";
  retryAt?: number;
  diagnostic?: McpDiagnostic;
}
type Connection = ReturnType<McpLocalRuntime["connect"]>;
interface Session {
  definition: McpDefinition;
  generation: string;
  reference?: string | null;
  required?: boolean;
  state: McpRuntimeStatus;
  controller: AbortController;
  connection?: Connection;
  environment?: Record<string, string>;
  ready: Promise<void>;
  retries: number;
  retryTimer?: ReturnType<typeof setTimeout>;
  stableTimer?: ReturnType<typeof setTimeout>;
  closing?: Promise<void>;
}

/** Cancellation of a borrower must never own the shared session's lifetime. */
async function waitFor<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  let abort = () => {};
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      }),
    ]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export function createMcpSessions(
  runtime: McpLocalRuntime,
  catalog: McpCatalog,
  credentials: Pick<McpCredentials, "readEnvironment">,
  history?: McpAttemptStore,
) {
  const sessions = new Map<string, Session>();
  let stopped = false;
  // Serialize configuration reads/replacements, never the lengthy handshake.
  let reconciling = Promise.resolve();
  const current = (session: Session) =>
    !stopped &&
    sessions.get(session.definition.id) === session &&
    !session.controller.signal.aborted;
  const stop = (session: Session) =>
    (session.closing ??= (async () => {
      clearTimeout(session.retryTimer);
      clearTimeout(session.stableTimer);
      session.controller.abort(new Error("MCP session stopped"));
      await session.connection?.close();
      await session.ready.catch(() => {});
    })());

  function start(session: Session) {
    session.connection = undefined;
    session.environment = undefined;
    session.state = { state: "starting", diagnostic: session.state.diagnostic };
    session.generation = randomUUID();
    session.ready = (async () => {
      const definition = session.definition;
      const attempt = createMcpAttempt({
        integrationId: definition.id,
        revision: definition.revision,
        operation: "startup",
        transport: definition.local!.launcher,
        secrets: [...definition.local!.args],
        store: history,
      });
      const generation = session.generation;
      const startedAt = Date.now();
      log.info("mcp.session_starting", {
        integrationId: definition.id,
        generation,
      });
      try {
        const binding = catalog.credentialBinding(definition.id);
        if (!binding || binding.required)
          throw new Error("MCP credentials unavailable");
        const environment = binding.reference
          ? await credentials.readEnvironment(
              definition.id,
              definition.revision,
            )
          : undefined;
        attempt.addSecrets(Object.values(environment ?? {}));
        if (binding.reference && !environment)
          throw new Error("MCP credentials unavailable");
        if (!current(session)) throw new Error("MCP session stopped");
        session.environment = mergeMcpEnvironment(
          definition.publicEnvironment,
          environment,
        );
        attempt.stage = "launch";
        const connection = runtime.connect(
          { ...definition.local!, id: definition.id },
          session.environment,
          {
            timeoutMs: 8000,
            persistent: true,
            signal: session.controller.signal,
            allowed: () => current(session),
            onClose: () => {
              if (current(session) && session.state.state === "ready") {
                const diagnostic = createMcpAttempt({
                  integrationId: definition.id,
                  revision: session.definition.revision,
                  operation: "process_exit",
                  transport: definition.local!.launcher,
                  secrets: [
                    ...definition.local!.args,
                    ...Object.values(environment ?? {}),
                  ],
                  store: history,
                }).fail(
                  "process_exit",
                  new Error("MCP process exited"),
                  connection.diagnostic,
                );
                recover(session, diagnostic);
              }
            },
          },
        );
        session.connection = connection;
        attempt.stage = "initialize";
        await connection.initialize();
        attempt.stage = "list_tools";
        const listingStarted = Date.now();
        const listing = await connection.client.listTools(undefined, {
          signal: connection.signal,
          timeout: 8000,
          cacheMode: "bypass",
        });
        if (Buffer.byteLength(JSON.stringify(listing)) > 256 * 1024)
          throw new Error("MCP listing exceeds its size limit");
        if (!current(session)) throw new Error("MCP session stopped");
        attempt.succeed();
        session.state = { state: "ready" };
        log.info("mcp.session_ready", {
          integrationId: definition.id,
          generation,
          durationMs: Date.now() - startedAt,
          listingMs: Date.now() - listingStarted,
        });
        session.stableTimer = setTimeout(() => {
          session.retries = 0;
        }, 60_000);
        session.stableTimer.unref();
      } catch (error) {
        await session.connection?.close();
        const diagnostic = attempt.fail(
          "startup_failed",
          error,
          session.connection?.diagnostic,
          current(session) ? "failed" : "cancelled",
        );
        if (current(session)) recover(session, diagnostic);
        throw error;
      }
    })();
    void session.ready.catch(() => {});
  }

  function recover(session: Session, diagnostic: McpDiagnostic) {
    clearTimeout(session.stableTimer);
    const delay = [1000, 5000, 15_000][session.retries++];
    session.state = {
      state: delay === undefined ? "failed" : "retrying",
      diagnostic,
      ...(delay === undefined ? {} : { retryAt: Date.now() + delay }),
    };
    log.warn("mcp.session_failed", {
      integrationId: session.definition.id,
      generation: session.generation,
      retryAt: session.state.retryAt,
      state: session.state.state,
    });
    if (delay === undefined) return;
    const failedGeneration = session.generation;
    session.retryTimer = setTimeout(() => {
      void (async () => {
        await session.connection?.close();
        if (
          current(session) &&
          session.generation === failedGeneration &&
          session.state.state === "retrying"
        )
          start(session);
      })();
    }, delay);
    session.retryTimer.unref();
  }

  async function reconcileDefinitions() {
    if (stopped) return;
    const definitions = catalog.list().filter((d) => d.local && d.enabled);
    const wanted = new Set(definitions.map((d) => d.id));
    for (const [id, session] of sessions) {
      if (!wanted.has(id)) {
        await stop(session);
        sessions.delete(id);
      }
    }
    for (const definition of definitions) {
      if (stopped) return;
      const previous = sessions.get(definition.id);
      // Secret references change whenever private values are saved. Revisions alone
      // also change for discovery, labels and grants and do not identify a process.
      const binding = catalog.credentialBinding(definition.id);
      if (
        previous &&
        isDeepStrictEqual(previous.definition.local, definition.local) &&
        isDeepStrictEqual(
          previous.definition.publicEnvironment,
          definition.publicEnvironment,
        ) &&
        previous.reference === binding?.reference &&
        previous.required === binding?.required
      ) {
        previous.definition = definition;
        continue;
      }
      if (previous) await stop(previous);
      if (stopped) return;
      const session: Session = {
        definition,
        generation: "",
        state: { state: "starting" },
        reference: binding?.reference,
        required: binding?.required,
        controller: new AbortController(),
        ready: Promise.resolve(),
        retries: 0,
      };
      sessions.set(definition.id, session);
      start(session);
    }
  }
  const reconcile = () => {
    const result = reconciling.then(reconcileDefinitions);
    reconciling = result.catch(() => {});
    return result;
  };

  return {
    reconcile,
    status(id: string): McpRuntimeStatus {
      return sessions.get(id)?.state ?? { state: "disabled" };
    },
    retry(id: string) {
      const result = reconciling.then(async () => {
        await reconcileDefinitions();
        const session = sessions.get(id);
        if (!session || !["failed", "retrying"].includes(session.state.state))
          return;
        clearTimeout(session.retryTimer);
        session.state = {
          state: "starting",
          diagnostic: session.state.diagnostic,
        };
        await session.connection?.close();
        if (!current(session)) return;
        session.retries = 0;
        start(session);
      });
      reconciling = result.catch(() => {});
      return result;
    },
    connect(
      target: McpLocalTarget,
      environment: Record<string, string>,
      options: Parameters<McpLocalRuntime["connect"]>[2],
    ): Connection {
      const session = sessions.get(target.id);
      // An explicit administrator test of a disabled definition remains temporary.
      if (
        !stopped &&
        !session &&
        !options.readyOnly &&
        catalog.get(target.id)?.enabled === false
      )
        return runtime.connect(target, environment, options);
      if (stopped || !session)
        throw new Error("MCP integration is not running");
      if (options.readyOnly && session.state.state !== "ready")
        throw new Error(
          `MCP integration is ${session.state.state}; try again when ready`,
        );
      if (
        !isDeepStrictEqual(session.definition.local, {
          launcher: target.launcher,
          args: target.args,
        })
      )
        throw new Error("MCP configuration changed");
      const controller = new AbortController();
      const signal = AbortSignal.any([
        ...(session.connection ? [session.connection.signal] : []),
        controller.signal,
        session.controller.signal,
        ...(options.signal ? [options.signal] : []),
      ]);
      let timer: ReturnType<typeof setTimeout> | undefined;
      let timedOut = false;
      let oversized = false;
      let used = 0;
      let connection: Connection | undefined;
      let generation = session.generation;
      let released = false;
      const client = new Proxy({} as Client, {
        get(_target, property) {
          if (!connection) throw new Error("MCP session is not ready");
          const value: unknown = Reflect.get(connection.client, property);
          if (property === "listTools" || property === "callTool")
            return async (...args: unknown[]) => {
              signal.throwIfAborted();
              if (!options.allowed()) throw new Error("MCP request is stale");
              const startedAt = Date.now();
              try {
                const result: unknown = await Reflect.apply(
                  value as (...args: unknown[]) => unknown,
                  connection!.client,
                  args,
                );
                used += Buffer.byteLength(JSON.stringify(result) ?? "");
                if (used > 256 * 1024) {
                  oversized = true;
                  controller.abort(
                    new Error("MCP response exceeds its size limit"),
                  );
                  throw new Error("MCP response exceeds its size limit");
                }
                return result;
              } finally {
                log.info("mcp.request_finished", {
                  integrationId: target.id,
                  generation,
                  operation:
                    property === "callTool" ? "call_tool" : "list_tools",
                  durationMs: Date.now() - startedAt,
                  aborted: signal.aborted,
                });
              }
            };
          return typeof value === "function"
            ? value.bind(connection.client)
            : value;
        },
      });
      return {
        client,
        signal,
        get diagnostic() {
          return connection?.diagnostic ?? {};
        },
        get timedOut() {
          return timedOut;
        },
        get failure() {
          return oversized ? "response_too_large" : connection?.failure;
        },
        async initialize() {
          await waitFor(session.ready, signal);
          if (released || !options.allowed() || session.state.state !== "ready")
            throw new Error("MCP session unavailable");
          if (!isDeepStrictEqual(session.environment, environment))
            throw new Error("MCP configuration changed");
          connection = session.connection!;
          generation = session.generation;
          timer = setTimeout(() => {
            timedOut = true;
            controller.abort(new Error("MCP request timed out"));
          }, options.timeoutMs);
        },
        async close() {
          released = true;
          clearTimeout(timer);
          controller.abort(new Error("MCP request released"));
        },
      };
    },
    async close() {
      stopped = true;
      await reconciling;
      await Promise.all([...sessions.values()].map(stop));
      sessions.clear();
      await runtime.close();
    },
  };
}
export type McpSessions = ReturnType<typeof createMcpSessions>;
