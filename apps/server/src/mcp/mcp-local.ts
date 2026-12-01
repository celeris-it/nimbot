import { accessSync, constants, mkdirSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { McpProcessDiagnostic } from "./mcp-diagnostics.js";
import { log } from "../logger.js";
import { gitCredentialEnvironment } from "../git/git-environment.js";
import type { McpLocalCommand } from "./mcp-catalog.js";

export interface McpLocalTarget extends McpLocalCommand {
  id: string;
}

export type McpLocalFailure = "launcher_missing" | "startup_failed";
export class McpLocalError extends Error {
  constructor(readonly status: McpLocalFailure) {
    super(status);
  }
}

export function createMcpLocalRuntime(
  stateDir: string,
  path: string,
  entrypoint: string,
) {
  const shutdown = new AbortController();
  const connections = new Set<() => Promise<void>>();
  const root = resolve(stateDir, "mcp-runtime");
  return {
    async close() {
      shutdown.abort();
      await Promise.all([...connections].map((close) => close()));
    },
    connect(
      target: McpLocalTarget,
      environment: Record<string, string>,
      options: {
        timeoutMs: number;
        persistent?: boolean;
        readyOnly?: boolean;
        onClose?(): void;
        signal?: AbortSignal;
        allowed(): boolean;
      },
    ) {
      shutdown.signal.throwIfAborted();
      if (!/^[a-f0-9-]{36}$/.test(target.id))
        throw new Error("Invalid MCP integration ID");
      if (
        !path
          .split(delimiter)
          .filter(Boolean)
          .some((directory) => {
            try {
              accessSync(resolve(directory, target.launcher), constants.X_OK);
              return true;
            } catch {
              return false;
            }
          })
      )
        throw new McpLocalError("launcher_missing");
      const cwd = join(root, "integrations", target.id);
      const home = join(cwd, "home");
      const directories = {
        HOME: home,
        XDG_CONFIG_HOME: join(home, ".config"),
        XDG_DATA_HOME: join(home, ".local", "share"),
        npm_config_cache: join(root, "npm-cache"),
        ...(target.launcher === "pnpm"
          ? {
              npm_config_cache_dir: join(root, "pnpm-cache"),
              npm_config_store_dir: join(root, "pnpm-store"),
            }
          : {}),
        UV_CACHE_DIR: join(root, "uv-cache"),
        UV_PYTHON_INSTALL_DIR: join(root, "python"),
        TMPDIR: join(cwd, "tmp"),
      };
      for (const directory of Object.values(directories))
        mkdirSync(directory, { recursive: true, mode: 0o700 });

      const lifetime = new AbortController();
      const signal = AbortSignal.any([
        shutdown.signal,
        lifetime.signal,
        ...(options.signal ? [options.signal] : []),
      ]);
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [entrypoint, target.launcher, ...target.args],
        env: {
          NIMBOT_MCP_ENV: JSON.stringify({
            ...environment,
            ...gitCredentialEnvironment(stateDir),
            ...directories,
            PATH: path,
            ...(target.launcher === "npx"
              ? { npm_config_yes: "true", npm_config_loglevel: "info" }
              : {}),
          }),
        },
        cwd,
        stderr: "pipe",
        maxBufferSize: 256 * 1024,
      });
      let processDiagnostic: McpProcessDiagnostic = {};
      let diagnosticBuffer = "";
      const diagnosticDecoder = new StringDecoder("utf8");
      transport.stderr?.on("data", (chunk: Buffer) => {
        diagnosticBuffer += diagnosticDecoder.write(chunk);
        let newline: number;
        while ((newline = diagnosticBuffer.indexOf("\n")) >= 0) {
          const line = diagnosticBuffer.slice(0, newline);
          diagnosticBuffer = diagnosticBuffer.slice(newline + 1);
          try {
            const value = JSON.parse(line) as Record<string, unknown>;
            if (value.type !== "mcp_diagnostic") continue;
            if (value.event === "spawn")
              log.info("mcp.process_spawned", {
                integrationId: target.id,
                pid: typeof value.pid === "number" ? value.pid : undefined,
                wrapperPid: transport.pid ?? undefined,
              });
            processDiagnostic = {
              stderr:
                typeof value.stderr === "string"
                  ? value.stderr.slice(-32768)
                  : undefined,
              stderrTruncated: value.stderrTruncated === true,
              oversized: value.oversized === true,
              exitCode:
                typeof value.exitCode === "number" ? value.exitCode : undefined,
              signal:
                typeof value.signal === "string"
                  ? value.signal.slice(0, 32)
                  : undefined,
              code:
                typeof value.code === "string"
                  ? value.code.slice(0, 64)
                  : undefined,
            };
          } catch {
            /* Discard non-protocol Host diagnostics. */
          }
        }
        if (diagnosticBuffer.length > 256 * 1024) diagnosticBuffer = "";
      });
      const client = new Client(
        { name: "Nimbot", version: "1" },
        {
          enforceStrictCapabilities: true,
          listMaxPages: 4,
          versionNegotiation: { mode: "legacy" },
        },
      );
      client.onclose = () => {
        if (options.persistent) lifetime.abort(new Error("MCP process exited"));
        options.onClose?.();
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      let timedOut = false;
      let ready = false;
      const expire = () => {
        timedOut = true;
        lifetime.abort();
      };
      let closingTransport: Promise<void> | undefined;
      const closeTransport = () =>
        (closingTransport ??= transport.close().catch(() => {}));
      const abort = () => {
        void closeTransport();
      };
      const close = () =>
        (closing ??= (async () => {
          signal.removeEventListener("abort", abort);
          clearTimeout(timer);
          await closeTransport();
          await client.close().catch(() => {});
          connections.delete(close);
        })());
      let closing: Promise<void> | undefined;
      signal.addEventListener("abort", abort, { once: true });
      connections.add(close);

      return {
        client,
        signal,
        get diagnostic() {
          return processDiagnostic;
        },
        get timedOut() {
          return timedOut;
        },
        get failure() {
          if (processDiagnostic.oversized) return "response_too_large" as const;
          return !ready && !timedOut && !signal.aborted
            ? ("startup_failed" as const)
            : undefined;
        },
        async initialize() {
          signal.throwIfAborted();
          if (!options.allowed()) throw new Error("MCP connection is stale");
          // Cold Git installs may download dependencies and run prepare scripts
          // before the MCP server can respond to initialization.
          const startupMs = 300_000;
          timer = setTimeout(expire, startupMs);
          const startedAt = Date.now();
          log.info("mcp.handshake_started", { integrationId: target.id });
          await client.connect(transport, { signal, timeout: startupMs });
          log.info("mcp.handshake_finished", {
            integrationId: target.id,
            durationMs: Date.now() - startedAt,
          });
          ready = true;
          clearTimeout(timer);
          signal.throwIfAborted();
          if (!options.allowed()) throw new Error("MCP connection is stale");
          if (!options.persistent)
            timer = setTimeout(expire, options.timeoutMs);
        },
        close,
      };
    },
  };
}

export type McpLocalRuntime = ReturnType<typeof createMcpLocalRuntime>;
