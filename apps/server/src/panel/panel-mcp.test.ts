import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMcpToolSelection } from "../mcp/mcp-tool-selection.js";
import { openMcpCatalog, type McpDefinition } from "../mcp/mcp-catalog.js";
import { openMcpCredentials } from "../mcp/mcp-credentials.js";
import { hashPassword } from "./panel-auth.js";
import { readPanelConfig } from "./panel-config.js";
import { createPanel } from "./panel.js";
import type { createMcpDiscovery } from "../mcp/mcp-discovery.js";
import type { McpCatalogList } from "./panel-contracts.js";

const draft = {
  label: "Workspace docs",
  endpoint: "https://docs.example.test/mcp",
  enabled: true,
  tools: [{ name: "search", access: "read", inputSchema: { type: "object" } }],
};

it("authenticates catalog management and keeps bearer credentials out of all panel responses", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nimbot-mcp-panel-"));
  const agentExists = (id: string) => ["a", "b"].includes(id);
  const catalog = openMcpCatalog(join(dir, "server.sqlite"), agentExists);
  try {
    const credentials = await openMcpCredentials(catalog, join(dir, "secrets"));
    const config = readPanelConfig({
      PANEL_PASSWORD_HASH: await hashPassword("test-password"),
    });
    const discover = vi.fn<ReturnType<typeof createMcpDiscovery>>(async () => ({
      status: "connected",
      tools: [],
    }));
    const panel = createPanel(config, {
      mcp: {
        catalog,
        credentials,
        agentExists,
        discover,
      },
    });
    const login = await panel.request("/api/login", {
      method: "POST",
      headers: { Origin: config.origin },
      body: new URLSearchParams({ password: "test-password" }),
    });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const get = (url: string) =>
      panel.request(url, { headers: { Cookie: cookie } });
    const post = (url: string, body: object, origin = config.origin) =>
      panel.request(url, {
        method: "POST",
        headers: {
          Cookie: cookie,
          Origin: origin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });

    expect((await panel.request("/api/mcp")).status).toBe(401);
    const examplePath = "/api/mcp/examples/context7/discover";
    expect(
      (
        await panel.request(examplePath, {
          method: "POST",
          headers: { Origin: config.origin },
        })
      ).status,
    ).toBe(401);
    expect(
      (await post(examplePath, {}, "https://foreign.example")).status,
    ).toBe(403);
    expect((await post("/api/mcp/examples/missing/discover", {})).status).toBe(
      404,
    );
    expect(discover).not.toHaveBeenCalled();
    const { definitions, examples } = (await (
      await get("/api/mcp")
    ).json()) as McpCatalogList;
    expect(definitions).toEqual([]);
    expect(examples).toHaveLength(24);
    expect(new Set(examples.map(({ id }) => id)).size).toBe(examples.length);
    expect(new Set(examples.map(({ endpoint }) => endpoint)).size).toBe(
      examples.length,
    );
    expect(examples).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "context7",
          endpoint: "https://mcp.context7.com/mcp",
        }),
        expect.objectContaining({
          id: "deepwiki",
          endpoint: "https://mcp.deepwiki.com/mcp",
        }),
        expect.objectContaining({
          id: "hugging-face",
          endpoint: "https://huggingface.co/mcp",
        }),
        expect.objectContaining({
          id: "github",
          endpoint: "https://api.githubcopilot.com/mcp/",
          requiresBearerCredential: true,
        }),
        expect.objectContaining({
          id: "openai-docs",
          endpoint: "https://developers.openai.com/mcp",
        }),
      ]),
    );
    const githubDiscovery = await post("/api/mcp/examples/github/discover", {});
    expect(githubDiscovery.status).toBe(200);
    expect(await githubDiscovery.json()).toMatchObject({
      status: "unauthorized",
    });
    expect(discover).not.toHaveBeenCalled();

    const exampleDiscovery = await post(examplePath, {
      endpoint: "https://ignored.example.test/mcp",
      agentId: "a",
    });
    expect(exampleDiscovery.status).toBe(200);
    expect(await exampleDiscovery.json()).toEqual({
      status: "connected",
      tools: [],
    });
    expect(discover).toHaveBeenCalledExactlyOnceWith(
      "https://mcp.context7.com/mcp",
      undefined,
      expect.any(AbortSignal),
    );
    expect(catalog.list()).toEqual([]);
    expect(await (await get("/api/agents/a/mcp")).json()).toEqual({
      definitions: [],
    });
    discover.mockClear();
    expect(
      (await post("/api/mcp", draft, "https://foreign.example")).status,
    ).toBe(403);
    expect(
      (await post("/api/mcp", { ...draft, endpoint: "http://example.test" }))
        .status,
    ).toBe(400);
    expect((await get("/api/agents/missing/mcp")).status).toBe(404);
    const created = await post("/api/mcp", draft);
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as McpDefinition;
    let { revision } = catalog.get(id)!;
    const path = `/api/mcp/${id}`;
    const discoveryPath = `${path}/discover`;
    const agentPath = `/api/agents/a/mcp/${id}`;
    expect(await (await get(path)).json()).toEqual({
      ...draft,
      id,
      revision,
      credentialStatus: "none",
    });
    const invalidSchema = await post(path, {
      ...draft,
      revision,
      tools: [
        {
          name: "search",
          access: "read",
          inputSchema: {
            type: "object",
            properties: {
              query: { $ref: "https://unapproved.example.test/private-schema" },
            },
          },
        },
      ],
    });
    expect(invalidSchema.status).toBe(400);
    expect(await invalidSchema.text()).not.toContain("private-schema");
    expect(await (await get(path)).json()).toEqual({
      ...draft,
      id,
      revision,
      credentialStatus: "none",
    });
    const token = "example-mcp-credential";
    const stored = await post(`${path}/credential`, { token, revision });
    expect(await stored.json()).toEqual({
      definition: {
        ...draft,
        id,
        revision: revision + 1,
        credentialStatus: "saved",
      },
      cleanupPending: false,
    });
    expect(await credentials.read(id, revision + 1)).toBe(token);
    expect((await post(discoveryPath, { revision })).status).toBe(409);
    expect(discover).not.toHaveBeenCalled();
    expect(
      await (await post(discoveryPath, { revision: revision + 1 })).json(),
    ).toMatchObject({
      definition: { id, revision: revision + 2, toolSetup: "ready" },
      discovery: { status: "connected", tools: [] },
      activation: { status: "connected", added: 0 },
    });
    revision++;
    expect(discover).toHaveBeenCalledExactlyOnceWith(
      draft.endpoint,
      token,
      expect.any(AbortSignal),
      expect.any(Function),
      undefined,
      id,
      expect.objectContaining({ attemptId: expect.any(String) }),
    );
    for (const url of [
      "/api/mcp",
      path,
      "/api/agents/a/mcp",
      "/api/agents/b/mcp",
    ]) {
      const body = await (await get(url)).text();
      expect(body).not.toContain(token);
      expect(body).not.toContain(catalog.credentialBinding(id)!.reference!);
    }
    expect(await (await get("/api/agents/b/mcp")).json()).toMatchObject({
      definitions: [{ id, accessEnabled: true, credentialStatus: "saved" }],
    });
    expect(
      (await post(`${agentPath}/access`, { revision, enabled: false })).status,
    ).toBe(409);
    expect(
      (
        await post(`${agentPath}/access`, {
          revision: revision + 1,
          enabled: false,
        })
      ).status,
    ).toBe(200);
    expect(await (await get("/api/agents/a/mcp")).json()).toMatchObject({
      definitions: [{ id, accessEnabled: false, credentialStatus: "saved" }],
    });
    expect(await credentials.read(id, revision + 1)).toBe(token);
    expect(
      (
        await post(`${path}/credential`, {
          token: null,
          revision: revision + 1,
        })
      ).status,
    ).toBe(200);
    expect(await credentials.read(id, revision + 2)).toBeUndefined();
    expect(
      (
        await post(`${path}/credential`, {
          token: "example-replacement",
          revision: revision + 2,
        })
      ).status,
    ).toBe(200);
    expect(
      (await post(path, { ...draft, revision: revision + 2 })).status,
    ).toBe(409);
    expect(
      (
        await post(path, {
          ...draft,
          revision: revision + 3,
          endpoint: "https://new.example.test/mcp",
        })
      ).status,
    ).toBe(200);
    expect(catalog.accessScope("a", id)).toBeUndefined();
    expect(await credentials.read(id, revision + 4)).toBeUndefined();
    expect(
      await (await post(discoveryPath, { revision: revision + 4 })).json(),
    ).toMatchObject({
      discovery: { status: "unauthorized" },
      activation: { status: "unauthorized" },
    });
    expect(discover).toHaveBeenCalledTimes(1);
    const current = catalog.get(id)!;
    expect(catalog.blockTool(id, current.revision, "search")).toBe(true);
    const blocked = catalog.get(id)!;
    expect(await (await get(path)).json()).toEqual(blocked);
    for (const url of ["/api/mcp", "/api/agents/b/mcp"]) {
      const listing = (await (await get(url)).json()) as {
        definitions: McpDefinition[];
      };
      expect(listing.definitions[0]!.blockedTools).toEqual(["search"]);
    }
    expect(
      (await post(path, { ...current, reviewedTools: ["search"] })).status,
    ).toBe(409);
    expect(
      (
        await post(path, {
          ...blocked,
          label: "Renamed again",
          blockedTools: [],
        })
      ).status,
    ).toBe(200);
    expect(catalog.get(id)!.blockedTools).toEqual(["search"]);
    expect(
      (await post(path, { ...catalog.get(id), reviewedTools: ["search"] }))
        .status,
    ).toBe(200);
    expect(catalog.get(id)!.blockedTools).toBeUndefined();

    discover.mockResolvedValueOnce({ status: "timeout" });
    const pending = await post("/api/mcp", {
      ...draft,
      label: "Pending",
      tools: [],
    });
    expect(pending.status).toBe(201);
    const pendingDefinition = await pending.json();
    expect(pendingDefinition).toMatchObject({
      toolSetup: "pending",
      tools: [],
      activation: { status: "timeout" },
    });
    const pendingPath = `/api/mcp/${pendingDefinition.id}`;
    const discoverTools = [
      { name: "lookup", inputSchema: { type: "object" } },
      {
        name: "unsupported",
        inputSchema: { type: "object", unknownKeyword: true },
      },
    ];
    discover.mockResolvedValueOnce({
      status: "connected",
      tools: discoverTools,
    });
    const retry = await post(`${pendingPath}/activate-tools`, {
      revision: pendingDefinition.revision,
    });
    expect(await retry.json()).toMatchObject({
      definition: {
        toolSetup: "ready",
        tools: [{ name: "lookup", access: "write" }],
      },
      activation: { status: "connected", added: 1, omitted: ["unsupported"] },
    });

    const reconnected = await post(`${path}/credential`, {
      revision: catalog.get(id)!.revision,
      token: "example-new-endpoint-token",
    });
    expect(reconnected.status).toBe(200);
    const alreadyConfigured = catalog.get(id)!;
    const result = await post(`${path}/activate-tools`, {
      revision: alreadyConfigured.revision,
    });
    expect(result.status).toBe(200);
    expect(catalog.get(id)).toMatchObject({
      toolSetup: "ready",
      tools: draft.tools,
    });

    const protectedDefinition = await (
      await post("/api/mcp", {
        ...draft,
        label: "GitHub",
        endpoint: "https://api.githubcopilot.com/mcp/",
        tools: [],
      })
    ).json();
    expect(protectedDefinition.credentialStatus).toBe("required");
    const protectedPath = `/api/mcp/${protectedDefinition.id}`;
    let signalEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      signalEntered = resolve;
    });
    let finishDiscovery!: (
      result: Awaited<ReturnType<typeof discover>>,
    ) => void;
    const discovery = new Promise<Awaited<ReturnType<typeof discover>>>(
      (resolve) => {
        finishDiscovery = resolve;
      },
    );
    discover.mockImplementationOnce(async () => {
      signalEntered();
      return discovery;
    });
    const staleRequest = post(`${protectedPath}/credential`, {
      token: "stale-github-token",
      revision: protectedDefinition.revision,
    });
    await entered;
    discover.mockResolvedValueOnce({
      status: "connected",
      tools: discoverTools.slice(0, 1),
    });
    const winning = await post(`${protectedPath}/credential`, {
      token: "current-github-token",
      revision: protectedDefinition.revision + 1,
    });
    expect(await winning.json()).toMatchObject({ activation: { added: 1 } });
    finishDiscovery({
      status: "connected",
      tools: [{ name: "stale_tool", inputSchema: { type: "object" } }],
    });
    expect(await (await staleRequest).json()).not.toHaveProperty("activation");
    expect(catalog.get(protectedDefinition.id)?.tools).toMatchObject([
      { name: "lookup" },
    ]);

    const github = catalog.get(protectedDefinition.id)!;
    const ref = catalog.credentialBinding(github.id)!.reference!;
    expect(
      (await post(`${protectedPath}/delete`, { revision: github.revision - 1 }))
        .status,
    ).toBe(409);
    expect(
      (
        await post(
          `${protectedPath}/delete`,
          { revision: github.revision },
          "https://foreign.example",
        )
      ).status,
    ).toBe(403);
    expect((await get(protectedPath)).status).toBe(200);
    const deleted = await post(`${protectedPath}/delete`, {
      revision: github.revision,
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ cleanupPending: false });
    await expect(stat(join(dir, "secrets", ref))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect((await get(protectedPath)).status).toBe(404);
    expect((await get(path)).status).toBe(200);
    const afterDelete = await (await get("/api/agents/a/mcp")).json();
    expect(
      afterDelete.definitions.map(
        (integration: McpDefinition) => integration.id,
      ),
    ).not.toContain(github.id);
  } finally {
    catalog.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it("loads private local variables only in authenticated edit details and fails closed on unreadable secrets", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nimbot-mcp-edit-"));
  const catalog = openMcpCatalog(join(dir, "server.sqlite"), () => true);
  try {
    const credentials = await openMcpCredentials(catalog, join(dir, "secrets"));
    const config = readPanelConfig({
      PANEL_PASSWORD_HASH: await hashPassword("test-password"),
    });
    const discover = vi.fn<ReturnType<typeof createMcpDiscovery>>(async () => ({
      status: "connected",
      tools: [],
    }));
    const panel = createPanel(config, {
      mcp: {
        catalog,
        credentials,
        agentExists: () => true,
        discover,
      },
    });
    const login = await panel.request("/api/login", {
      method: "POST",
      headers: { Origin: config.origin },
      body: new URLSearchParams({ password: "test-password" }),
    });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const get = (url: string) =>
      panel.request(url, { headers: { Cookie: cookie } });
    const post = (url: string, body: object) =>
      panel.request(url, {
        method: "POST",
        headers: {
          Cookie: cookie,
          Origin: config.origin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    const settings = {
      ...draft,
      endpoint: "",
      local: { launcher: "uvx", args: ["fixture"] },
    };
    const environment = { MCP_KEY: "private-edit-fixture", EMPTY: "" };
    const created = await post("/api/mcp", { ...settings, environment });
    expect(created.status).toBe(201);
    expect(await created.text()).not.toContain(environment.MCP_KEY);
    const definition = catalog.list()[0]!;
    const path = `/api/mcp/${definition.id}`;
    expect((await panel.request(path)).status).toBe(401);
    const detail = await get(path);
    expect(detail.headers.get("cache-control")).toBe("no-store");
    expect(await detail.json()).toEqual({ ...definition, environment });
    for (const url of ["/api/mcp", "/api/agents/a/mcp"]) {
      const response = await get(url);
      const body = await response.text();
      expect(body).not.toContain(environment.MCP_KEY);
      expect(body).not.toContain("MCP_KEY");
    }
    const rename = await post(path, {
      ...settings,
      label: "Renamed",
      revision: definition.revision,
    });
    expect(rename.status).toBe(200);
    expect(await rename.text()).not.toContain(environment.MCP_KEY);
    expect(await (await get(path)).json()).toMatchObject({ environment });
    const publicEnvironment = { HYPERLIQUID_NETWORK: "testnet" };
    expect(
      (
        await post(path, {
          ...settings,
          publicEnvironment,
          revision: catalog.get(definition.id)!.revision,
        })
      ).status,
    ).toBe(200);
    expect(await (await get(path)).json()).toMatchObject({
      environment,
      publicEnvironment,
    });
    expect(
      (
        await post(`${path}/discover`, {
          revision: catalog.get(definition.id)!.revision,
        })
      ).status,
    ).toBe(200);
    expect(discover.mock.lastCall?.[4]).toMatchObject({
      environment,
      publicEnvironment,
    });
    // Omitted private variables must still participate in duplicate validation.
    const beforeInvalid = catalog.get(definition.id)!;
    expect(
      (
        await post(path, {
          ...settings,
          publicEnvironment: { MCP_KEY: "public" },
          revision: beforeInvalid.revision,
        })
      ).status,
    ).toBe(400);
    expect(catalog.get(definition.id)!.revision).toBe(beforeInvalid.revision);
    // Likewise when only the private group changes.
    expect(
      (
        await post(path, {
          ...settings,
          environment: publicEnvironment,
          revision: beforeInvalid.revision,
        })
      ).status,
    ).toBe(400);
    expect(
      (await post("/api/mcp", { ...draft, publicEnvironment })).status,
    ).toBe(400);
    const movedPrivate = { ...environment, ...publicEnvironment };
    expect(
      (
        await post(path, {
          ...settings,
          publicEnvironment: null,
          environment: movedPrivate,
          revision: beforeInvalid.revision,
        })
      ).status,
    ).toBe(200);
    expect(await (await get(path)).json()).toMatchObject({
      environment: movedPrivate,
      publicEnvironment: {},
    });
    const replacement = {
      RENAMED_KEY: "replacement",
      EMPTY: "",
      ADDED: "added",
    };
    expect(
      (
        await post(path, {
          ...settings,
          environment: replacement,
          revision: catalog.get(definition.id)!.revision,
        })
      ).status,
    ).toBe(200);
    expect(await (await get(path)).json()).toMatchObject({
      environment: replacement,
    });
    expect(
      (
        await post(path, {
          ...settings,
          environment: null,
          revision: catalog.get(definition.id)!.revision,
        })
      ).status,
    ).toBe(200);
    expect(await (await get(path)).json()).toMatchObject({
      environment: {},
      credentialStatus: "none",
    });
    await post(path, {
      ...settings,
      environment,
      revision: catalog.get(definition.id)!.revision,
    });
    const reference = catalog.credentialBinding(definition.id)!.reference!;
    const filename = join(dir, "secrets", reference);
    await writeFile(filename, "invalid JSON");
    const invalid = await get(path);
    expect(invalid.status).toBe(503);
    expect(await invalid.text()).not.toContain("invalid JSON");
    await rm(filename);
    const missing = await get(path);
    expect(missing.status).toBe(503);
    expect(missing.headers.get("cache-control")).toBe("no-store");
    expect(await missing.text()).not.toContain(reference);
    // A concurrent edit must never return stale secrets as current settings.
    vi.spyOn(credentials, "readEnvironment").mockImplementationOnce(
      async () => {
        catalog.update(
          definition.id,
          catalog.get(definition.id)!.revision,
          settings,
        );
        return environment;
      },
    );
    expect((await get(path)).status).toBe(409);
    const noVariables = catalog.create(settings);
    expect(
      await (await get(`/api/mcp/${noVariables.id}`)).json(),
    ).toMatchObject({ environment: {} });
  } finally {
    catalog.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it.each(["https", "uvx"] as const)(
  "persists %s tools on connection tests and preserves disabled tools and review blocks",
  async (transport) => {
    const dir = await mkdtemp(join(tmpdir(), "nimbot-mcp-auto-enable-"));
    const catalog = openMcpCatalog(join(dir, "server.sqlite"), () => true);
    try {
      const credentials = await openMcpCredentials(
        catalog,
        join(dir, "secrets"),
      );
      const config = readPanelConfig({
        PANEL_PASSWORD_HASH: await hashPassword("test-password"),
      });
      const discover = vi
        .fn<ReturnType<typeof createMcpDiscovery>>()
        .mockResolvedValue({ status: "timeout" });
      const panel = createPanel(config, {
        mcp: { catalog, credentials, agentExists: () => true, discover },
      });
      const login = await panel.request("/api/login", {
        method: "POST",
        headers: { Origin: config.origin },
        body: new URLSearchParams({ password: "test-password" }),
      });
      const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
      const post = (url: string, body: object) =>
        panel.request(url, {
          method: "POST",
          headers: {
            Cookie: cookie,
            Origin: config.origin,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        });
      const settings = {
        label: "Generic MCP",
        endpoint: transport === "https" ? draft.endpoint : "",
        enabled: true,
        tools: [],
        ...(transport === "uvx"
          ? { local: { launcher: "uvx", args: ["generic-mcp"] } }
          : {}),
      };
      const created = await post("/api/mcp", settings);
      const initial = (await created.json()) as McpDefinition;
      expect(initial).toMatchObject({ toolSetup: "pending", tools: [] });
      const path = `/api/mcp/${initial.id}`;
      const test = () =>
        post(`${path}/discover`, {
          revision: catalog.get(initial.id)!.revision,
        });
      const lookup = { name: "lookup", inputSchema: { type: "object" } };
      discover.mockResolvedValue({ status: "connected", tools: [lookup] });
      const connected = await test();
      expect(connected.status).toBe(200);
      expect(await connected.json()).toMatchObject({
        definition: {
          toolSetup: "ready",
          tools: [{ ...lookup, access: "write" }],
        },
        discovery: { status: "connected", tools: [lookup] },
        activation: { status: "connected", added: 1 },
      });
      const saved = catalog.get(initial.id)!;
      expect(createMcpToolSelection(catalog).available("agent")).toHaveLength(
        1,
      );
      expect(
        await (
          await panel.request(path, { headers: { Cookie: cookie } })
        ).json(),
      ).toMatchObject({ tools: saved.tools });
      expect((await test()).status).toBe(200);
      expect(catalog.get(initial.id)!.revision).toBe(saved.revision);
      await post(path, {
        ...saved,
        tools: saved.tools.map((tool) => ({ ...tool, enabled: false })),
      });
      const second = { name: "second_tool", inputSchema: { type: "object" } };
      discover.mockResolvedValue({
        status: "connected",
        tools: [
          lookup,
          second,
          {
            name: "unsupported",
            inputSchema: { type: "object", unknownKeyword: true },
          },
        ],
      });
      expect(await (await test()).json()).toMatchObject({
        activation: { added: 1, omitted: ["unsupported"] },
      });
      expect(catalog.get(initial.id)!.tools).toEqual([
        { ...lookup, access: "write", enabled: false },
        { ...second, access: "write" },
      ]);
      expect(
        createMcpToolSelection(catalog)
          .available("agent")
          .map((entry) => entry.tool.name),
      ).toEqual(["second_tool"]);
      const changed = {
        ...second,
        inputSchema: {
          type: "object",
          properties: { query: { type: "string" } },
        },
      };
      discover.mockResolvedValue({
        status: "connected",
        tools: [lookup, changed],
      });
      await test();
      expect(catalog.get(initial.id)!.blockedTools).toEqual(["second_tool"]);
      expect(createMcpToolSelection(catalog).available("agent")).toHaveLength(
        0,
      );
      await test();
      expect(catalog.get(initial.id)!.blockedTools).toEqual(["second_tool"]);
      const beforeFailure = catalog.get(initial.id)!;
      discover.mockResolvedValueOnce({ status: "timeout" });
      expect(await (await test()).json()).toMatchObject({
        discovery: { status: "timeout" },
        activation: { status: "timeout" },
        definition: beforeFailure,
      });
      expect(catalog.get(initial.id)).toEqual(beforeFailure);
      discover.mockImplementationOnce(async () => {
        catalog.update(initial.id, beforeFailure.revision, {
          ...beforeFailure,
          label: "Concurrent edit",
        });
        return { status: "connected", tools: [lookup, changed] };
      });
      expect((await test()).status).toBe(409);
      expect(catalog.get(initial.id)!.label).toBe("Concurrent edit");
    } finally {
      catalog.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it("authenticates retained MCP history, scopes detail reads, and validates filters and cursors", async () => {
  const { openMcpAttemptStore } = await import("../mcp/mcp-attempt-store.js");
  const { createMcpAttempt } = await import("../mcp/mcp-diagnostics.js");
  const dir = await mkdtemp(join(tmpdir(), "nimbot-panel-history-"));
  const path = join(dir, "server.sqlite");
  const history = openMcpAttemptStore(path);
  const catalog = openMcpCatalog(path, () => true);
  try {
    const credentials = await openMcpCredentials(catalog, join(dir, "secrets"));
    const definition = catalog.create(draft);
    const foreign = catalog.create({ ...draft, label: "Foreign" });
    const config = readPanelConfig({
      PANEL_PASSWORD_HASH: await hashPassword("test-password"),
    });
    const app = createPanel(config, {
      mcp: {
        catalog,
        credentials,
        history,
        agentExists: () => true,
        discover: async () => ({ status: "connected", tools: [] }),
      },
    });
    const attempt = createMcpAttempt({
      store: history,
      integrationId: definition.id,
      revision: definition.revision,
      agentId: "deleted-agent",
      transport: "https",
      secrets: ["private-key"],
    });
    attempt.stage = "initialize";
    attempt.fail("unavailable", new Error("private-key failed"));
    const base = `/api/mcp/${definition.id}/attempts`;
    expect((await app.request(base)).status).toBe(401);
    expect((await app.request(`${base}/${attempt.attemptId}`)).status).toBe(
      401,
    );
    const login = await app.request("/api/login", {
      method: "POST",
      headers: { Origin: config.origin },
      body: new URLSearchParams({ password: "test-password" }),
    });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const get = (url: string) =>
      app.request(url, { headers: { Cookie: cookie } });
    expect((await get(`${base}?result=unknown`)).status).toBe(400);
    expect((await get(`${base}?cursor=invalid`)).status).toBe(400);
    expect((await get(`${base}?attemptId=invalid`)).status).toBe(400);
    expect((await get(`${base}?extra=invalid`)).status).toBe(400);
    const listed = await get(
      `${base}?result=failed&agentId=deleted-agent&attemptId=${attempt.attemptId}`,
    );
    expect(listed.headers.get("cache-control")).toBe("no-store");
    expect(await listed.json()).toMatchObject({
      items: [{ attemptId: attempt.attemptId, result: "failed" }],
      agents: ["deleted-agent"],
    });
    expect(
      await (await get(`${base}/${attempt.attemptId}`)).json(),
    ).toMatchObject({ diagnostic: { message: "[redacted] failed" } });
    expect(
      (await get(`/api/mcp/${foreign.id}/attempts/${attempt.attemptId}`))
        .status,
    ).toBe(404);
    expect(await (await get(`${base}?result=succeeded`)).json()).toMatchObject({
      items: [],
    });
    catalog.remove(definition.id, definition.revision);
    expect((await get(`${base}/${attempt.attemptId}`)).status).toBe(200);
    expect((await get(base)).status).toBe(200);
  } finally {
    history.close();
    catalog.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it("lets the owner enable individual MCP tools for a global listening agent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nimbot-mcp-panel-global-"));
  const agentExists = (id: string) => ["shop", "personal"].includes(id);
  const catalog = openMcpCatalog(
    join(dir, "server.sqlite"),
    agentExists,
    (id) => id === "shop",
  );
  try {
    const config = readPanelConfig({
      PANEL_PASSWORD_HASH: await hashPassword("test-password"),
    });
    const panel = createPanel(config, {
      mcp: {
        catalog,
        credentials: await openMcpCredentials(catalog, join(dir, "secrets")),
        agentExists,
        discover: vi.fn(),
      },
    });
    const login = await panel.request("/api/login", {
      method: "POST",
      headers: { Origin: config.origin },
      body: new URLSearchParams({ password: "test-password" }),
    });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const get = async (url: string) =>
      (await panel.request(url, { headers: { Cookie: cookie } })).json();
    const post = (url: string, body: object) =>
      panel.request(url, {
        method: "POST",
        headers: {
          Cookie: cookie,
          Origin: config.origin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    const { id, revision } = catalog.create(draft);
    expect(await get("/api/agents/shop/mcp")).toMatchObject({
      definitions: [
        { id, tools: [{ name: "search", access: "read" }], grantedTools: [] },
      ],
    });
    const personal = (await get("/api/agents/personal/mcp")) as {
      definitions: object[];
    };
    expect(personal.definitions[0]).not.toHaveProperty("grantedTools");
    const tools = `/api/agents/shop/mcp/${id}/tools`;
    const enabled = await post(tools, {
      revision,
      tool: "search",
      enabled: true,
    });
    expect(enabled.status).toBe(200);
    expect(await enabled.json()).toEqual({ grantedTools: ["search"] });
    expect(
      (await post(tools, { revision, tool: "missing", enabled: true })).status,
    ).toBe(409);
    expect(
      (
        await post(`/api/agents/personal/mcp/${id}/tools`, {
          revision,
          tool: "search",
          enabled: true,
        })
      ).status,
    ).toBe(409);
  } finally {
    catalog.close();
    await rm(dir, { recursive: true, force: true });
  }
});
