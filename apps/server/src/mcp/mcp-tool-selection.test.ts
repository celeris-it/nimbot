import { afterEach, expect, it } from "vitest";
import { openMcpCatalog } from "./mcp-catalog.js";
import { createMcpToolSelection } from "./mcp-tool-selection.js";
import { createTaskCapabilities } from "../tasks/task-capabilities.js";
import { openTaskStore } from "../tasks/task-queue.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});
const settings = {
  label: "Documents",
  endpoint: "https://documents.example.test/mcp",
  enabled: true,
  tools: [
    {
      name: "search",
      access: "read",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
        additionalProperties: false,
      },
    },
  ],
};

it("maps long, mixed-case and dotted remote names to distinct Host-compatible names", () => {
  const f = fixture();
  const names = ["Search.Docs", "search.docs", "Search.Docs" + "x".repeat(117)];
  f.catalog.update(f.definition.id, 1, {
    ...settings,
    tools: names.map((name) => ({ ...settings.tools[0], name })),
  });
  const descriptors = f.selection.descriptors("a");
  expect(descriptors).toHaveLength(3);
  expect(new Set(descriptors.map(({ name }) => name)).size).toBe(3);
  for (const descriptor of descriptors)
    expect(descriptor.name).toMatch(/^mcp_[a-z0-9_-]{1,60}$/);
  expect(
    descriptors.map(
      (descriptor) => f.selection.resolve("a", descriptor.operation)!.tool.name,
    ),
  ).toEqual(names);
});

function fixture() {
  const agents = new Set(["a", "b"]);
  const catalog = openMcpCatalog(":memory:", (id) => agents.has(id));
  cleanups.push(() => catalog.close());
  const definition = catalog.create(settings);
  const selection = createMcpToolSelection(catalog);
  const setAccess = (agentId: string, enabled: boolean) =>
    catalog.setAccess(
      agentId,
      definition.id,
      catalog.get(definition.id)!.revision,
      enabled,
    );
  return { agents, catalog, definition, selection, setAccess };
}

it("selects only enabled pinned tools with independent per-agent authority", () => {
  const f = fixture();
  const [a] = f.selection.descriptors("a");
  const [b] = f.selection.descriptors("b");
  expect(a!.inputSchema).toEqual(settings.tools[0]!.inputSchema);
  expect(a!.name).toBe(b!.name);
  expect(a!.operation).not.toBe(b!.operation);
  expect(f.selection.resolve("b", a!.operation)).toBeUndefined();
  expect(f.selection.resolve("a", "mcp.invented")).toBeUndefined();
  expect(f.selection.resolve("a", a!.operation)).toMatchObject({
    definitionId: f.definition.id,
    revision: 1,
    endpoint: settings.endpoint,
    tool: settings.tools[0],
  });
  const metadata = JSON.stringify(a);
  expect(Object.keys(a!).sort()).toEqual(["inputSchema", "name", "operation"]);
  expect(metadata).not.toContain(settings.endpoint);
  expect(metadata).not.toContain(f.catalog.accessScope("a", f.definition.id));
  f.setAccess("a", false);
  expect(f.selection.resolve("a", a!.operation)).toBeUndefined();
  expect(f.selection.resolve("b", b!.operation)).toBeDefined();
  f.setAccess("a", true);
  expect(f.selection.descriptors("a")).toHaveLength(1);
  expect(f.selection.resolve("a", a!.operation)).toBeUndefined();
  f.agents.delete("b");
  expect(f.selection.descriptors("b")).toEqual([]);
});

it("invalidates old operations on edits, disable/re-enable and credential replacement", () => {
  const f = fixture();
  let revision = 1;
  const oldOperations: string[] = [];
  for (const update of [
    { ...settings, tools: [{ ...settings.tools[0], access: "write" }] },
    {
      ...settings,
      tools: [{ ...settings.tools[0], inputSchema: { type: "object" } }],
    },
    { ...settings, enabled: false },
    settings,
  ]) {
    oldOperations.push(...f.selection.descriptors("a").map((d) => d.operation));
    f.catalog.update(f.definition.id, revision++, update);
    for (const operation of oldOperations)
      expect(f.selection.resolve("a", operation)).toBeUndefined();
  }
  const [before] = f.selection.descriptors("a");
  const [otherAgent] = f.selection.descriptors("b");
  const beforeCredentialRevision = revision;
  expect(
    f.catalog.replaceCredential(
      f.definition.id,
      revision++,
      "server-private-reference",
    ),
  ).toBe(true);
  expect(f.selection.resolve("a", before!.operation)).toBeUndefined();
  expect(f.selection.resolve("b", otherAgent!.operation)).toBeUndefined();
  expect(JSON.stringify(f.selection.descriptors("a"))).not.toContain(
    "server-private-reference",
  );
  const withCredential = f.selection.descriptors("a")[0]!;
  expect(f.catalog.replaceCredential(f.definition.id, revision++, null)).toBe(
    true,
  );
  // Returning to no credential must not resurrect the earlier credential-free lease.
  expect(f.selection.resolve("a", before!.operation)).toBeUndefined();
  expect(f.selection.resolve("a", withCredential.operation)).toBeUndefined();
  expect(
    f.catalog.replaceCredential(
      f.definition.id,
      beforeCredentialRevision,
      null,
    ),
  ).toBe(false);
  f.catalog.update(f.definition.id, revision, {
    ...settings,
    endpoint: "https://replacement.example.test/mcp",
  });
  expect(f.selection.descriptors("a")).toHaveLength(1);
  expect(f.selection.resolve("a", withCredential.operation)).toBeUndefined();
});

it("bounds tool count and total metadata, preserving room for local operations", () => {
  const f = fixture();
  f.catalog.update(f.definition.id, 1, {
    ...settings,
    tools: Array.from({ length: 32 }, (_, i) => ({
      ...settings.tools[0],
      name: `search_${i}`,
    })),
  });
  expect(f.selection.descriptors("a")).toHaveLength(23);
  f.catalog.update(f.definition.id, 2, {
    ...settings,
    tools: [
      {
        ...settings.tools[0],
        name: "large",
        inputSchema: { type: "object", description: "x".repeat(16_100) },
      },
      ...settings.tools,
    ],
  });
  const descriptors = f.selection.descriptors("a");
  expect(Buffer.byteLength(JSON.stringify(descriptors))).toBeLessThanOrEqual(
    16_384,
  );
  expect(descriptors).toHaveLength(1);
  descriptors[0]!.inputSchema.type = "array";
  expect(f.selection.descriptors("a")[0]!.inputSchema.type).toBe("object");
});

it("validates arguments only against currently granted pinned schemas", () => {
  const f = fixture();
  const operation = f.selection.descriptors("a")[0]!.operation;
  const args = { query: "hello" };
  expect(f.selection.validate("a", operation, args)).toBe(args);
  expect(f.selection.validate("a", operation, { query: 1 })).toBeUndefined();
  expect(f.selection.validate("a", operation, {})).toBeUndefined();
  expect(
    f.selection.validate("a", operation, {
      ...args,
      endpoint: settings.endpoint,
    }),
  ).toBeUndefined();
  expect(f.selection.validate("b", operation, args)).toBeUndefined();
  f.catalog.update(f.definition.id, 1, {
    ...settings,
    tools: [
      {
        ...settings.tools[0],
        inputSchema: {
          type: "object",
          properties: { count: { type: "integer" } },
          required: ["count"],
          additionalProperties: false,
        },
      },
    ],
  });
  expect(f.selection.validate("a", operation, args)).toBeUndefined();
  const changed = f.selection.descriptors("a")[0]!.operation;
  expect(f.selection.validate("a", changed, args)).toBeUndefined();
  expect(f.selection.validate("a", changed, { count: 1 })).toEqual({
    count: 1,
  });
  f.setAccess("a", false);
  expect(f.selection.validate("a", changed, { count: 1 })).toBeUndefined();
});

it("fits catalog tools alongside all memory and peer operations in one capability", () => {
  const f = fixture();
  f.catalog.update(f.definition.id, 1, {
    ...settings,
    tools: Array.from({ length: 32 }, (_, index) => ({
      ...settings.tools[0],
      name: `tool_${index}`,
    })),
  });
  const store = openTaskStore(":memory:");
  cleanups.push(() => store.close());
  const task = store.enqueue({
    agentId: "a",
    botId: 1,
    chatId: 2,
    prompt: "Use tools",
  });
  store.claimNextTask("a");
  const local = [
    "memory.create",
    "memory.search",
    "memory.update",
    "memory.delete",
    "agent.list",
    "agent.note.send",
    "agent.note.read",
    "agent.delegate",
    "agent.delegation.status",
  ];
  const capabilities = createTaskCapabilities({
    store,
    policy: {
      canExecute: () => true,
      allowedOperations: () => local,
      remoteTools: (task) => f.selection.descriptors(task.agentId),
    },
  });
  cleanups.push(() => capabilities.close());
  const lease = capabilities.issue(
    "a",
    task.id,
    new AbortController().signal,
    10_000,
  )!;
  expect(lease.operations).toHaveLength(32);
  expect(lease.operations).toEqual(expect.arrayContaining(local));
  expect(lease.remoteTools).toHaveLength(23);
});

it("revokes a live task capability when its pinned catalog revision changes", () => {
  const f = fixture();
  const store = openTaskStore(":memory:");
  cleanups.push(() => store.close());
  const task = store.enqueue({
    agentId: "a",
    botId: 1,
    chatId: 2,
    prompt: "Search",
  });
  store.claimNextTask("a");
  const hostTaskId = "a0000000-0000-4000-8000-000000000001";
  store.bindHostTask("a", task.id, hostTaskId);
  const capabilities = createTaskCapabilities({
    store,
    policy: {
      canExecute: () => true,
      allowedOperations: () => [],
      remoteTools: (task) => f.selection.descriptors(task.agentId),
    },
  });
  cleanups.push(() => capabilities.close());
  const lease = capabilities.issue(
    "a",
    task.id,
    new AbortController().signal,
    10_000,
  )!;
  const call = {
    agentId: "a",
    serverTaskId: task.id,
    hostTaskId,
    token: lease.token,
    operation: lease.operations[0]!,
  };
  expect(capabilities.verify(call)).toBeDefined();
  expect(f.catalog.blockTool(f.definition.id, 1, "search")).toBe(true);
  expect(f.selection.descriptors("a")).toEqual([]);
  expect(capabilities.verify(call)).toBeUndefined();
  f.catalog.update(f.definition.id, 2, {
    ...settings,
    reviewedTools: ["search"],
  });
  expect(f.selection.descriptors("a")).toHaveLength(1);
  expect(capabilities.verify(call)).toBeUndefined();
});

it("exposes no MCP tools to a global listening agent until the owner enables each one", () => {
  const catalog = openMcpCatalog(
    ":memory:",
    (id) => id === "shop" || id === "personal",
    (id) => id === "shop",
  );
  cleanups.push(() => catalog.close());
  const definition = catalog.create({
    ...settings,
    tools: [
      settings.tools[0],
      { ...settings.tools[0], name: "delete", access: "write" },
    ],
  });
  const selection = createMcpToolSelection(catalog);
  const names = (agentId: string) =>
    selection.available(agentId).map(({ tool }) => tool.name);
  expect(names("shop")).toEqual([]);
  expect(names("personal")).toEqual(["search", "delete"]);
  expect(catalog.toolGrants("personal", definition.id)).toBeUndefined();

  expect(
    catalog.setToolGrant(
      "shop",
      definition.id,
      definition.revision,
      "search",
      true,
    ),
  ).toBe(true);
  expect(names("shop")).toEqual(["search"]);
  expect(
    catalog.setToolGrant(
      "shop",
      definition.id,
      definition.revision,
      "absent",
      true,
    ),
  ).toBe(false);
  expect(
    catalog.setToolGrant(
      "shop",
      definition.id,
      definition.revision + 1,
      "delete",
      true,
    ),
  ).toBe(false);
  expect(
    catalog.setToolGrant(
      "personal",
      definition.id,
      definition.revision,
      "search",
      true,
    ),
  ).toBe(false);

  catalog.setToolGrant(
    "shop",
    definition.id,
    definition.revision,
    "search",
    false,
  );
  expect(names("shop")).toEqual([]);
  catalog.setToolGrant(
    "shop",
    definition.id,
    definition.revision,
    "delete",
    true,
  );
  catalog.removeAgentAccess("shop");
  expect(names("shop")).toEqual([]);
});
