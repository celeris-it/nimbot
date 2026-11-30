import { afterEach, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { openMcpCatalog } from "./mcp-catalog.js";
import { createMcpSessions } from "./mcp-sessions.js";
import type { McpLocalRuntime } from "./mcp-local.js";
import { createMcpExecution } from "./mcp-execution.js";
import { createMcpToolSelection } from "./mcp-tool-selection.js";
import { createMcpDiscovery } from "./mcp-discovery.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.useRealTimers();
});
const settings = {
  label: "Fixture",
  enabled: true,
  endpoint: "",
  local: { launcher: "pnpm" as const, args: ["fixture@1"] },
  tools: [
    { name: "check", access: "read", inputSchema: { type: "object" as const } },
  ],
};
function fixture(
  initialize: (signal: AbortSignal) => Promise<void> = async () => {},
) {
  const catalog = openMcpCatalog(":memory:", () => true);
  const definition = catalog.create(settings);
  const connections: {
    close: ReturnType<typeof vi.fn>;
    die(): void;
    list: ReturnType<typeof vi.fn>;
    call: ReturnType<typeof vi.fn>;
  }[] = [];
  const connect = vi.fn<McpLocalRuntime["connect"]>(
    (_target, _environment, options) => {
      const client = new Client({ name: "fixture", version: "1" });
      const list = vi
        .spyOn(client, "listTools")
        .mockResolvedValue({ tools: settings.tools });
      const call = vi
        .spyOn(client, "callTool")
        .mockResolvedValue({ content: [{ type: "text", text: "ok" }] });
      let closed = false;
      const close = vi.fn(async () => {
        if (!closed) {
          closed = true;
          options.onClose?.();
        }
      });
      connections.push({ close, die: () => options.onClose?.(), list, call });
      return {
        client,
        signal: options.signal!,
        diagnostic: {},
        timedOut: false,
        failure: undefined,
        initialize: () => initialize(options.signal!),
        close,
      };
    },
  );
  const runtime = { connect, close: vi.fn(async () => {}) };
  const credentials = {
    read: vi.fn(async () => undefined),
    readEnvironment: vi.fn(async () => undefined),
  };
  const sessions = createMcpSessions(runtime, catalog, credentials);
  const target = { ...settings.local, id: definition.id };
  const borrow = (readyOnly = false, signal = new AbortController().signal) =>
    sessions.connect(
      target,
      {},
      { timeoutMs: 30_000, readyOnly, signal, allowed: () => true },
    );
  const ready = async () => {
    await sessions.reconcile();
    const lease = borrow();
    await lease.initialize();
    await lease.close();
  };
  cleanups.push(async () => {
    await sessions.close();
    catalog.close();
  });
  return {
    catalog,
    definition,
    runtime,
    sessions,
    credentials,
    connections,
    borrow,
    ready,
  };
}

it("reuses one initialized process for discovery and consecutive tool calls", async () => {
  const f = fixture();
  await f.ready();
  const discovery = createMcpDiscovery(fetch, undefined, f.sessions);
  expect(
    await discovery("", undefined, undefined, undefined, {
      target: { ...settings.local, id: f.definition.id },
      environment: {},
    }),
  ).toMatchObject({ status: "connected" });
  const execute = createMcpExecution({
    catalog: f.catalog,
    credentials: f.credentials,
    localRuntime: f.sessions,
  });
  const operation = createMcpToolSelection(f.catalog).descriptors("agent")[0]!
    .operation;
  for (let i = 0; i < 2; i++) {
    expect(
      await execute(
        "agent",
        operation,
        {},
        { signal: new AbortController().signal, allowed: () => true },
      ),
    ).toMatchObject({ ok: true });
  }
  expect(f.runtime.connect).toHaveBeenCalledTimes(1);
  expect(f.connections[0]!.call).toHaveBeenCalledTimes(2);
  expect(f.connections[0]!.close).not.toHaveBeenCalled();
});

it("prepares a 140-second startup once and cancellation of a waiting test does not stop it", async () => {
  vi.useFakeTimers();
  const f = fixture(
    (signal) =>
      new Promise((resolve, reject) => {
        setTimeout(resolve, 140_000);
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      }),
  );
  await Promise.all([f.sessions.reconcile(), f.sessions.reconcile()]);
  expect(() => f.borrow(true)).toThrow("starting");
  const execute = createMcpExecution({
    catalog: f.catalog,
    credentials: f.credentials,
    localRuntime: f.sessions,
  });
  const operation = createMcpToolSelection(f.catalog).descriptors("agent")[0]!
    .operation;
  expect(
    await execute(
      "agent",
      operation,
      {},
      { signal: new AbortController().signal, allowed: () => true },
    ),
  ).toMatchObject({
    ok: false,
    error: "unavailable",
    mcpDiagnostic: { message: expect.stringContaining("starting") },
  });

  const cancelled = new AbortController();
  const a = f.borrow(false, cancelled.signal);
  const b = f.borrow();
  const rejected = expect(a.initialize()).rejects.toThrow();
  const pending = b.initialize();
  cancelled.abort();
  await rejected;
  await a.close();
  await vi.advanceTimersByTimeAsync(140_000);
  await pending;
  expect(f.sessions.status(f.definition.id).state).toBe("ready");
  expect(f.runtime.connect).toHaveBeenCalledTimes(1);
  expect(f.connections[0]!.close).not.toHaveBeenCalled();
  await b.close();
});

it("isolates timed-out and cancelled calls from other callers and the session", async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.ready();
  const cancelled = new AbortController();
  const a = f.borrow(false, cancelled.signal),
    b = f.borrow();
  await Promise.all([a.initialize(), b.initialize()]);
  f.connections[0]!.call.mockImplementation(
    async (_args, options) =>
      new Promise((resolve, reject) => {
        options.signal.addEventListener(
          "abort",
          () => reject(options.signal.reason),
          { once: true },
        );
        setTimeout(() => resolve({ content: [] }), 100);
      }),
  );
  const failed = expect(
    a.client.callTool({ name: "check" }, { signal: a.signal }),
  ).rejects.toThrow();
  const succeeded = b.client.callTool({ name: "check" }, { signal: b.signal });
  cancelled.abort();
  await failed;
  await a.close();
  await vi.advanceTimersByTimeAsync(100);
  expect(await succeeded).toEqual({ content: [] });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(b.timedOut).toBe(true);
  expect(f.sessions.status(f.definition.id).state).toBe("ready");
  expect(f.connections[0]!.close).not.toHaveBeenCalled();
  await b.close();
});

it("keeps a process for catalog-only edits and replaces it for environment or command changes", async () => {
  const f = fixture();
  await f.ready();
  let definition = f.catalog.update(f.definition.id, f.definition.revision, {
    ...settings,
    label: "Renamed",
  })!;
  await f.sessions.reconcile();
  expect(f.runtime.connect).toHaveBeenCalledTimes(1);
  definition = f.catalog.update(definition.id, definition.revision, {
    ...settings,
    publicEnvironment: { NETWORK: "testnet" },
  })!;
  await f.sessions.reconcile();
  await vi.waitFor(() =>
    expect(f.sessions.status(definition.id).state).toBe("ready"),
  );
  expect(f.connections[0]!.close).toHaveBeenCalledTimes(1);
  expect(f.runtime.connect).toHaveBeenCalledTimes(2);
  definition = f.catalog.update(definition.id, definition.revision, {
    ...settings,
    local: { ...settings.local, args: ["fixture@2"] },
  })!;
  await f.sessions.reconcile();
  expect(f.runtime.connect).toHaveBeenCalledTimes(3);
  f.catalog.update(definition.id, definition.revision, {
    ...settings,
    enabled: false,
  });
  await f.sessions.reconcile();
  expect(f.sessions.status(definition.id).state).toBe("disabled");
  expect(f.connections[2]!.close).toHaveBeenCalled();
});

it("bounds recovery to three retries and allows a manual retry without concurrent duplicate starts", async () => {
  vi.useFakeTimers();
  let fail = true;
  const f = fixture(async () => {
    if (fail) throw new Error("fixture startup failed");
  });
  await f.sessions.reconcile();
  await vi.advanceTimersByTimeAsync(0);
  for (const delay of [1000, 5000, 15000])
    await vi.advanceTimersByTimeAsync(delay);
  expect(f.sessions.status(f.definition.id).state).toBe("failed");
  expect(f.runtime.connect).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(100_000);
  expect(f.runtime.connect).toHaveBeenCalledTimes(4);
  fail = false;
  await Promise.all([
    f.sessions.retry(f.definition.id),
    f.sessions.retry(f.definition.id),
  ]);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.sessions.status(f.definition.id).state).toBe("ready");
  expect(f.runtime.connect).toHaveBeenCalledTimes(5);
});

it("restarts a dead process without replaying a tool invocation and resets recovery after stable uptime", async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.ready();
  f.connections[0]!.die();
  expect(f.sessions.status(f.definition.id).state).toBe("retrying");
  await vi.advanceTimersByTimeAsync(1000);
  expect(f.runtime.connect).toHaveBeenCalledTimes(2);
  expect(f.connections[1]!.call).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(60_000);
  f.connections[1]!.die();
  expect(f.sessions.status(f.definition.id).retryAt).toBe(Date.now() + 1000);
});

it("enforces an aggregate budget per invocation without closing a healthy shared process", async () => {
  const f = fixture();
  await f.ready();
  f.connections[0]!.call.mockResolvedValue({
    content: [{ type: "text", text: "x".repeat(150_000) }],
  });
  const a = f.borrow();
  await a.initialize();
  await a.client.callTool({ name: "check" }, { signal: a.signal });
  await expect(
    a.client.callTool({ name: "check" }, { signal: a.signal }),
  ).rejects.toThrow("size limit");
  expect(a.failure).toBe("response_too_large");
  await a.close();
  const b = f.borrow();
  await b.initialize();
  await b.client.callTool({ name: "check" }, { signal: b.signal });
  expect(f.connections[0]!.close).not.toHaveBeenCalled();
  await b.close();
});

it("closes pending startup during shutdown and never schedules another restart", async () => {
  vi.useFakeTimers();
  const f = fixture(
    (signal) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      ),
  );
  await f.sessions.reconcile();
  await f.sessions.close();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(f.runtime.connect).toHaveBeenCalledTimes(1);
  expect(f.connections[0]!.close).toHaveBeenCalled();
  expect(() => f.borrow()).toThrow("not running");
});
