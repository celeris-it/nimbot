import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/client";
import { expect, it, vi } from "vitest";
import { createMcpPanel } from "./mcp-panel.js";
import { openMcpCatalog } from "./mcp-catalog.js";
import { openMcpCredentials } from "./mcp-credentials.js";
import { createMcpSessions } from "./mcp-sessions.js";
import { createMcpDiscovery } from "./mcp-discovery.js";
import type { McpLocalRuntime } from "./mcp-local.js";

it("publishes readiness and reconciles enabled state, private settings and deletion through the panel", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nimbot-mcp-session-panel-"));
  const catalog = openMcpCatalog(":memory:", () => true);
  const credentials = await openMcpCredentials(catalog, dir);
  const closes: ReturnType<typeof vi.fn>[] = [];
  const connect = vi.fn<McpLocalRuntime["connect"]>(
    (_target, _environment, options) => {
      const client = new Client({ name: "fixture", version: "1" });
      vi.spyOn(client, "listTools").mockResolvedValue({
        tools: [{ name: "check", inputSchema: { type: "object" } }],
      });
      const close = vi.fn(async () => {});
      closes.push(close);
      return {
        client,
        signal: options.signal!,
        diagnostic: {},
        timedOut: false,
        failure: undefined,
        initialize: async () => {},
        close,
      };
    },
  );
  const sessions = createMcpSessions(
    { connect, close: async () => {} },
    catalog,
    credentials,
  );
  const app = createMcpPanel({
    catalog,
    credentials,
    sessions,
    agentExists: () => true,
    discover: createMcpDiscovery(fetch, undefined, sessions),
  });
  const post = async (path: string, body: unknown) =>
    app.request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const settings = {
    label: "Fixture",
    enabled: true,
    endpoint: "",
    local: { launcher: "pnpm", args: ["fixture"] },
    publicEnvironment: { NETWORK: "testnet" },
    environment: { KEY: "fixture-private-value" },
    tools: [{ name: "check", access: "read", inputSchema: { type: "object" } }],
  };
  try {
    const created = await post("/mcp", settings);
    expect(created.status).toBe(201);
    let definition = await created.json();
    await vi.waitFor(() =>
      expect(sessions.status(definition.id).state).toBe("ready"),
    );
    const listing = await (await app.request("/mcp")).json();
    expect(listing.definitions[0].runtime.state).toBe("ready");
    expect(JSON.stringify(listing)).not.toContain("fixture-private-value");
    expect(connect.mock.calls[0]![1]).toEqual({
      NETWORK: "testnet",
      KEY: "fixture-private-value",
    });
    const test = await post(`/mcp/${definition.id}/discover`, {
      revision: definition.revision,
    });
    expect(test.status).toBe(200);
    definition = (await test.json()).definition;
    expect(connect).toHaveBeenCalledTimes(1);
    let response = await post(`/mcp/${definition.id}`, {
      ...settings,
      environment: { KEY: "replacement-private-value" },
      revision: definition.revision,
    });
    definition = (await response.json()).definition;
    expect(closes[0]).toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(sessions.status(definition.id).state).toBe("ready"),
    );
    expect(connect).toHaveBeenCalledTimes(2);
    response = await post(`/mcp/${definition.id}`, {
      ...settings,
      environment: undefined,
      enabled: false,
      revision: definition.revision,
    });
    definition = (await response.json()).definition;
    expect(definition.runtime.state).toBe("disabled");
    expect(closes[1]).toHaveBeenCalled();
    response = await post(`/mcp/${definition.id}`, {
      ...settings,
      environment: undefined,
      revision: definition.revision,
    });
    definition = (await response.json()).definition;
    await vi.waitFor(() =>
      expect(sessions.status(definition.id).state).toBe("ready"),
    );
    expect(connect).toHaveBeenCalledTimes(3);
    expect(
      (
        await post(`/mcp/${definition.id}/delete`, {
          revision: definition.revision,
        })
      ).status,
    ).toBe(200);
    expect(closes[2]).toHaveBeenCalled();
    expect(sessions.status(definition.id).state).toBe("disabled");
  } finally {
    await sessions.close();
    catalog.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it("redacts private variables in persistent startup diagnostics", async () => {
  const catalog = openMcpCatalog(":memory:", () => true);
  const definition = catalog.create(
    {
      label: "Failure",
      enabled: true,
      endpoint: "",
      local: { launcher: "pnpm", args: ["fixture"] },
      tools: [],
    },
    false,
    false,
    "fixture-reference",
  );
  const connect = vi.fn<McpLocalRuntime["connect"]>(() => {
    throw new Error("failed with fixture-private-value");
  });
  const sessions = createMcpSessions(
    { connect, close: async () => {} },
    catalog,
    { readEnvironment: async () => ({ KEY: "fixture-private-value" }) },
  );
  try {
    await sessions.reconcile();
    await vi.waitFor(() =>
      expect(sessions.status(definition.id).state).toBe("retrying"),
    );
    expect(sessions.status(definition.id).diagnostic?.message).toContain(
      "[redacted]",
    );
    expect(JSON.stringify(sessions.status(definition.id))).not.toContain(
      "fixture-private-value",
    );
  } finally {
    await sessions.close();
    catalog.close();
  }
});
