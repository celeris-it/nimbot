import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { expect, it, vi } from "vitest";
import { createLogger } from "../logger.js";
import { openMcpCatalog } from "./mcp-catalog.js";
import { openMcpCredentials } from "./mcp-credentials.js";
import { createMcpDiscovery } from "./mcp-discovery.js";
import { createMcpExecution } from "./mcp-execution.js";
import { createMcpLocalRuntime } from "./mcp-local.js";
import { createMcpToolSelection } from "./mcp-tool-selection.js";

const hostSource = fileURLToPath(
  new URL("../../../agent-host/src/mcp-stdio.ts", import.meta.url),
);

async function hostEntrypoint(directory: string) {
  const path = join(directory, "mcp-stdio.mjs");
  await writeFile(
    path,
    stripTypeScriptTypes(await readFile(hostSource, "utf8")),
  );
  return path;
}

const fixture = `
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const result = method === "initialize"
    ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: {name:"fixture",version:"1"} }
    : method === "tools/list"
      ? { tools: [{ name: "check", inputSchema: { type: "object", properties: { expectedNetwork: {type:"string", enum:["mainnet", "testnet"]} } } }]  }
      : { content: [{ type:"text", text: JSON.stringify({args, key: process.env.MCP_KEY, network: process.env.HYPERLIQUID_NETWORK, hasServerSecret: Boolean(process.env.NIMBOT_TEST_SECRET), ...(process.env.npm_config_store_dir ? {cache: process.env.npm_config_cache_dir, store: process.env.npm_config_store_dir} : {})}) }] };
  process.stdout.write(JSON.stringify({ jsonrpc:"2.0", id, result }) + "\\n");
}
`;

it.each(
  (["npx", "pnpm", "uvx"] as const).flatMap((launcher) =>
    ["mainnet", "testnet"].map((network) => ({ launcher, network })),
  ),
)(
  "discovers and executes $launcher catalog tools with public $network configuration through the local Host process",
  async ({ launcher, network }) => {
    const dir = await mkdtemp(join(tmpdir(), "nimbot-mcp-local-"));
    const bin = join(dir, "bin");
    await mkdir(bin);
    await writeFile(join(bin, "fixture.mjs"), fixture);
    await writeFile(
      join(bin, launcher),
      '#!/bin/sh\nexec node "$(dirname "$0")/fixture.mjs" "$@"\n',
      { mode: 0o700 },
    );
    const catalog = openMcpCatalog(":memory:", (id) => id === "agent");
    const credentials = await openMcpCredentials(catalog, join(dir, "secrets"));
    const runtime = createMcpLocalRuntime(
      dir,
      [bin, process.env.PATH].join(delimiter),
      await hostEntrypoint(dir),
    );
    const args = ["--from", "git+https://example.test/package", "with spaces"];
    const environment = { MCP_KEY: "fixture-private-value" };
    const publicEnvironment = { HYPERLIQUID_NETWORK: network };
    const local = { launcher, args };
    const settings = {
      local,
      publicEnvironment,
      endpoint: "",
      label: "Fixture",
      enabled: true,
      tools: [],
    };
    vi.stubEnv("NIMBOT_TEST_SECRET", "server-only-fixture");
    try {
      const definition = await credentials.withEnvironment(
        environment,
        (reference) => catalog.create(settings, true, false, reference),
      );
      expect(JSON.stringify(definition)).not.toContain(environment.MCP_KEY);
      expect(
        await credentials.readEnvironment(definition.id, definition.revision),
      ).toEqual(environment);
      // Private network values collide with enum literals; explicitly public values must not.
      const privateDiscovery = await createMcpDiscovery(
        fetch,
        undefined,
        runtime,
      )("", undefined, undefined, undefined, {
        target: { ...local, id: definition.id },
        environment: { ...environment, ...publicEnvironment },
      });
      expect(privateDiscovery).toEqual({
        status: "connected",
        tools: [],
        omitted: ["check"],
      });
      const discovery = await createMcpDiscovery(fetch, undefined, runtime)(
        "",
        undefined,
        undefined,
        undefined,
        {
          target: { ...local, id: definition.id },
          environment,
          publicEnvironment,
        },
      );
      expect(discovery.status, JSON.stringify(discovery)).toBe("connected");
      if (discovery.status !== "connected") throw new Error(discovery.status);
      const active = catalog.activate(definition, discovery.tools)!.definition;
      expect(active.tools[0]?.access).toBe("write");
      const operation =
        createMcpToolSelection(catalog).descriptors("agent")[0]!.operation;
      const execute = createMcpExecution({
        catalog,
        credentials,
        localRuntime: runtime,
      });
      const context = {
        signal: new AbortController().signal,
        allowed: () => true,
      };
      const outcome = await execute("agent", operation, {}, context);
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error(outcome.error);
      expect(outcome.result).toMatchObject({
        content: [
          {
            type: "text",
            text: JSON.stringify({
              args: launcher === "pnpm" ? ["dlx", ...args] : args,
              key: "[redacted]",
              network,
              hasServerSecret: false,
              ...(launcher === "pnpm"
                ? {
                    cache: join(dir, "mcp-runtime", "pnpm-cache"),
                    store: join(dir, "mcp-runtime", "pnpm-store"),
                  }
                : {}),
            }),
          },
        ],
      });
      expect(
        catalog.setAccess("agent", active.id, active.revision, false),
      ).toBe(true);
      expect(await execute("agent", operation, {}, context)).toEqual({
        ok: false,
        error: "denied",
      });
      const changed = await credentials.withEnvironment(null, (reference) =>
        catalog.update(
          active.id,
          active.revision,
          {
            ...settings,
            local: { ...local, args: ["new"] },
          },
          reference,
        ),
      );
      expect(changed).toMatchObject({
        tools: [],
        toolSetup: "pending",
        credentialStatus: "none",
      });
      expect(catalog.accessScope("agent", active.id)).toBeUndefined();
      expect(
        await credentials.readEnvironment(active.id, active.revision),
      ).toBeUndefined();
      expect((await credentials.cleanup()).cleanupPending).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      runtime.close();
      catalog.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it.each(["npx", "pnpm", "uvx"] as const)(
  "reports a missing %s launcher without starting a process",
  async (launcher) => {
    const runtime = createMcpLocalRuntime(tmpdir(), "/nonexistent", hostSource);
    const result = await createMcpDiscovery(fetch, undefined, runtime)(
      "",
      undefined,
      undefined,
      undefined,
      {
        target: {
          launcher,
          args: ["fixture"],
          id: "00000000-0000-0000-0000-000000000000",
        },
        environment: {},
      },
    );
    expect(result).toMatchObject({
      status: "launcher_missing",
      diagnostic: { stage: "launch" },
    });
    runtime.close();
  },
);

it.each(["ready", "stalled"])(
  "allows cold package startup and bounds a %s initialization separately from tool requests",
  async (mode) => {
    const dir = await mkdtemp(join(tmpdir(), "nimbot-mcp-startup-"));
    await writeFile(join(dir, "npx"), "", { mode: 0o700 });
    const runtime = createMcpLocalRuntime(dir, dir, "unused");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const connect = vi.spyOn(Client.prototype, "connect").mockImplementation(
      async (_transport, options) =>
        new Promise<void>((resolve, reject) => {
          options?.signal?.addEventListener(
            "abort",
            () => reject(options.signal?.reason),
            { once: true },
          );
          if (mode === "ready") setTimeout(resolve, 100_000);
        }),
    );
    try {
      const connection = runtime.connect(
        {
          id: "12345678-1234-1234-1234-123456789012",
          launcher: "npx",
          args: ["fixture"],
        },
        {},
        { timeoutMs: 120, allowed: () => true },
      );
      const initialization = connection.initialize();
      const outcome =
        mode === "ready"
          ? expect(initialization).resolves.toBeUndefined()
          : expect(initialization).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(99_999);
      expect(connection.signal.aborted).toBe(false);
      if (mode === "ready") {
        await vi.advanceTimersByTimeAsync(1);
        await outcome;
        expect(connection.timedOut).toBe(false);
        await vi.advanceTimersByTimeAsync(120);
      } else {
        await vi.advanceTimersByTimeAsync(200_000);
        expect(connection.signal.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await outcome;
      }
      expect(connection.timedOut).toBe(true);
      expect(connection.signal.aborted).toBe(true);
    } finally {
      await runtime.close();
      connect.mockRestore();
      vi.useRealTimers();
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it("includes npm installation progress in failed connection diagnostics", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nimbot-mcp-npm-progress-"));
  await writeFile(
    join(dir, "npx"),
    '#!/bin/sh\nif [ "$npm_config_loglevel" = "info" ]; then echo "npm http fetch GET package-install-progress" >&2; fi\nexit 1\n',
    { mode: 0o700 },
  );
  const runtime = createMcpLocalRuntime(
    dir,
    [dir, process.env.PATH].join(delimiter),
    await hostEntrypoint(dir),
  );
  try {
    const result = await createMcpDiscovery(fetch, undefined, runtime)(
      "",
      undefined,
      undefined,
      undefined,
      {
        target: {
          id: "12345678-1234-1234-1234-123456789012",
          launcher: "npx",
          args: ["fixture"],
        },
        environment: {},
      },
    );
    expect(result).toMatchObject({
      status: "startup_failed",
      diagnostic: {
        detail: expect.stringContaining("package-install-progress"),
      },
    });
  } finally {
    await runtime.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it.each(["uvx", "pnpm"] as const)(
  "stops a local %s MCP process group on cancellation",
  async (launcher) => {
    const dir = await mkdtemp(join(tmpdir(), "nimbot-mcp-cancel-"));
    const bin = join(dir, "bin");
    const ready = join(dir, "ready");
    await mkdir(bin);
    await writeFile(
      join(bin, launcher),
      '#!/bin/sh\nprintf "%s" "$$" > "$READY_FILE"\ntrap "" TERM\nwhile true; do sleep 1; done\n',
      { mode: 0o700 },
    );
    const runtime = createMcpLocalRuntime(
      dir,
      [bin, process.env.PATH].join(delimiter),
      await hostEntrypoint(dir),
    );
    const controller = new AbortController();
    const discovery = createMcpDiscovery(fetch, undefined, runtime)(
      "",
      undefined,
      controller.signal,
      undefined,
      {
        target: {
          id: "00000000-0000-0000-0000-000000000000",
          launcher,
          args: ["example"],
        },
        environment: { READY_FILE: ready },
      },
    );
    try {
      const pid = await vi.waitFor(async () => {
        const value = Number(await readFile(ready, "utf8"));
        expect(value).toBeGreaterThan(0);
        return value;
      });
      controller.abort();
      await discovery;
      await vi.waitFor(() => {
        expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
      });
    } finally {
      controller.abort();
      runtime.close();
      await discovery;
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it("closes local transports and rejects new connections during maintenance", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nimbot-mcp-close-"));
  const runtime = createMcpLocalRuntime(dir, process.env.PATH ?? "", "unused");
  try {
    await runtime.close();
    expect(() =>
      runtime.connect(
        {
          id: "12345678-1234-1234-1234-123456789012",
          launcher: "npx",
          args: [],
        },
        {},
        { timeoutMs: 1000, allowed: () => true },
      ),
    ).toThrow();
  } finally {
    await runtime.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it("waits for an active local tool process to exit before closing the runtime", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nimbot-mcp-drain-"));
  const bin = join(dir, "bin");
  await mkdir(bin);
  const pidFile = join(dir, "tool.pid");
  await writeFile(
    join(bin, "fixture.mjs"),
    `import {writeFileSync} from "node:fs";\nwriteFileSync(process.env.PID_FILE, String(process.pid));\n${fixture}`,
  );
  await writeFile(
    join(bin, "npx"),
    '#!/bin/sh\nexec node "$(dirname "$0")/fixture.mjs"\n',
    { mode: 0o700 },
  );
  const runtime = createMcpLocalRuntime(
    dir,
    [bin, process.env.PATH].join(delimiter),
    await hostEntrypoint(dir),
  );
  try {
    const connection = runtime.connect(
      {
        id: "12345678-1234-1234-1234-123456789012",
        launcher: "npx",
        args: [],
      },
      { PID_FILE: pidFile },
      { timeoutMs: 1000, allowed: () => true },
    );
    await connection.initialize();
    const pid = Number(await readFile(pidFile, "utf8"));
    expect(Number.isInteger(pid)).toBe(true);
    await runtime.close();
    expect(connection.signal.aborted).toBe(true);
    expect(() => process.kill(pid, 0)).toThrow();
  } finally {
    await runtime.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it.each(
  (["uvx", "pnpm"] as const).flatMap((launcher) =>
    ["exit", "timeout", "protocol", "oversized"].map(
      (mode) => [launcher, mode] as const,
    ),
  ),
)(
  "reports bounded, redacted local %s %s diagnostics without logging successful stderr",
  async (launcher, mode) => {
    const dir = await mkdtemp(join(tmpdir(), "nimbot-mcp-diagnostic-"));
    const bin = join(dir, "bin");
    await mkdir(bin);
    const secret = "fragmented-private-value";
    await writeFile(
      join(bin, launcher),
      '#!/bin/sh\nexec node "$(dirname "$0")/fixture.mjs"\n',
      { mode: 0o700 },
    );
    const body =
      mode === "exit"
        ? `
      process.stderr.write('Traceback (most recent call last):\\n');
      process.stderr.write(process.env.MCP_KEY.slice(0, 10));
      setTimeout(() => { process.stderr.write(process.env.MCP_KEY.slice(10) + '\\nValueError: missing configuration\\n'); process.exitCode = 7; }, 10);
    `
        : `
      import { createInterface } from 'node:readline';
      for await (const line of createInterface({input: process.stdin})) {
        const {id, method, params} = JSON.parse(line);
        if (id === undefined) continue;
        if (method === 'initialize') {
          process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result:{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}}) + '\\n');
        } else {
          process.stderr.write('x'.repeat(40000) + '\\n' + process.env.MCP_KEY + '\\nFinal diagnostic line\\n');
          ${mode === "protocol" ? "process.stdout.write('invalid json\\n');" : mode === "oversized" ? "process.stdout.write('x'.repeat(257 * 1024));" : ""}
        }
      }
    `;
    await writeFile(join(bin, "fixture.mjs"), body);
    const lines: string[] = [];
    const runtime = createMcpLocalRuntime(
      dir,
      [bin, process.env.PATH].join(delimiter),
      await hostEntrypoint(dir),
    );
    try {
      const result = await createMcpDiscovery(
        fetch,
        120,
        runtime,
        createLogger((_level, line) => lines.push(line)),
      )("", undefined, undefined, undefined, {
        target: {
          launcher,
          args: ["fixture"],
          id: "12345678-1234-1234-1234-123456789012",
        },
        environment: { MCP_KEY: secret },
      });
      expect(result.status, JSON.stringify(result)).not.toBe("connected");
      if (result.status === "connected")
        throw new Error("Unexpected connection");
      expect(result.diagnostic?.stage).toBe(
        mode === "exit" ? "initialize" : "list_tools",
      );
      expect(result.diagnostic?.detail).toContain(
        mode === "exit"
          ? "ValueError: missing configuration"
          : "Final diagnostic line",
      );
      if (mode === "exit") expect(result.diagnostic?.exitCode).toBe(7);
      if (mode === "timeout") expect(result.status).toBe("timeout");
      if (mode === "oversized")
        expect(result.status).toBe("response_too_large");
      expect(JSON.stringify(result) + lines.join("")).not.toContain(secret);
      expect(
        lines
          .map((line) => JSON.parse(line))
          .filter((line) => line.event === "mcp.failed"),
      ).toHaveLength(1);
    } finally {
      await runtime.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
