import type { GlobalAgentSettings } from "./panel-contracts.js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { readdir } from "node:fs/promises";
import { openAgentRegistry } from "../agents/agent-registry.js";
import { hashPassword } from "./panel-auth.js";
import { createPanel, type PanelDeps } from "./panel.js";

/**
 * Older tests pass the panel's dependencies positionally. The slots for the
 * removed single-agent status, settings, token, and container controls are ignored.
 */
function createPanelPositional(
  config: Parameters<typeof createPanel>[0],
  _getStatus?: unknown,
  now?: () => number,
  _settings?: unknown,
  _saveBotToken?: unknown,
  _container?: unknown,
  _provisionAgent?: unknown,
  _removeResources?: unknown,
  _containerAction?: unknown,
  registerAgent?: PanelDeps["registerAgent"],
  getAgentSetup?: PanelDeps["getAgentSetup"],
  agentSettings?: PanelDeps["agentSettings"],
  listAgentIds?: PanelDeps["listAgentIds"],
  deleteAgent?: PanelDeps["deleteAgent"],
) {
  return createPanel(
    config,
    {
      registerAgent,
      getAgentSetup,
      agentSettings,
      listAgentIds,
      deleteAgent,
    },
    now,
  );
}
import { readPanelConfig } from "./panel-config.js";

const password = "local-test-password";
let passwordHash: string;
beforeAll(async () => {
  passwordHash = await hashPassword(password);
});
function setup(deps: PanelDeps = {}) {
  let clock = 1000;
  const config = readPanelConfig({ PANEL_PASSWORD_HASH: passwordHash });
  const app = createPanel(config, deps, () => clock);
  const post = (path: string, body = "", cookie = "", origin = config.origin) =>
    app.request(path, {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: cookie,
      },
      body,
    });
  const login = async () => {
    const response = await post(
      "/login",
      new URLSearchParams({ password }).toString(),
    );
    return {
      response,
      cookie: response.headers.get("set-cookie")!.split(";")[0]!,
    };
  };
  return {
    app,
    post,
    login,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("panel access", () => {
  it("lists option availability without reading agent hosts or returning instructions", async () => {
    const hostStatus = vi.fn();
    const { app, login } = setup({
      listAgentIds: () => ["editable", "read-only", "deleted"],
      getAgentSetup: (id) =>
        id === "deleted"
          ? undefined
          : { name: id, botUsername: null, provisioning: "ready" },
      agentSettings: {
        get: (id) =>
          id === "editable"
            ? { name: id, instructions: "private instructions" }
            : undefined,
        save: vi.fn(),
        hostStatus,
      },
    });
    const { cookie } = await login();
    const response = await app.request("/api/status", {
      headers: { Cookie: cookie },
    });
    expect(await response.json()).toEqual({
      agents: [
        {
          id: "editable",
          name: "editable",
          botUsername: null,
          provisioning: "ready",
          optionCapabilities: { edit: true, discord: false },
        },
        {
          id: "read-only",
          name: "read-only",
          botUsername: null,
          provisioning: "ready",
          optionCapabilities: {
            edit: false,
            discord: false,
          },
        },
      ],
    });
    expect(hostStatus).not.toHaveBeenCalled();
  });

  it("does not expose a route to switch an agent's memory off", async () => {
    const { post, login } = setup({
      getAgentSetup: (id) => ({
        name: id,
        botUsername: null,
        provisioning: "ready",
      }),
    });
    const { cookie } = await login();
    const response = await post(
      "/api/agents/agent/memory-access",
      "enabled=false",
      cookie,
    );
    expect(response.status).toBe(404);
  });

  it("protects the page and API while serving the login and local assets", async () => {
    const { app } = setup();
    expect((await app.request("/")).headers.get("location")).toBe("/login");
    expect((await app.request("/api/status")).status).toBe(401);
    expect((await app.request("/login")).status).toBe(200);
    const html = await (await app.request("/login")).text();
    const asset = html.match(/src="([^"]+\.js)"/)![1]!;
    expect((await app.request(asset)).status).toBe(200);
    const files = await readdir(
      new URL("../../../panel/dist/assets/", import.meta.url),
    );
    const chunks = files.filter((file) => file.endsWith(".js"));
    expect(chunks.some((file) => file.startsWith("purify.es-"))).toBe(true);
    for (const file of chunks) {
      const response = await app.request(`/assets/${file}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe(
        "text/javascript; charset=utf-8",
      );
    }
    expect((await app.request("/assets/missing.js")).status).toBe(404);
  });
  it("logs in with an opaque HttpOnly cookie and exposes only public status", async () => {
    const { app, login } = setup();
    const { response, cookie } = await login();
    expect(response.status).toBe(303);
    expect(response.headers.get("set-cookie")).toContain("HttpOnly");
    expect(response.headers.get("set-cookie")).toContain("SameSite=Strict");
    const page = await app.request("/", { headers: { Cookie: cookie } });
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("referrer-policy")).toBe("same-origin");
    expect(page.headers.get("content-security-policy")).toContain(
      "form-action 'self'",
    );
    const text = await page.text();
    expect(text).toContain('id="app"');
    expect(text).not.toContain(passwordHash);
    expect(text).not.toContain(password);
    expect(
      await (
        await app.request("/api/status", { headers: { Cookie: cookie } })
      ).json(),
    ).toEqual({ agents: [] });
  });
  it("rejects wrong passwords and forged cookies", async () => {
    const { app, post } = setup();
    expect((await post("/login", "password=wrong")).status).toBe(401);
    expect(
      (
        await app.request("/api/status", {
          headers: { Cookie: "nimbot_session=forged" },
        })
      ).status,
    ).toBe(401);
  });
  it("expires sessions and invalidates them on logout", async () => {
    const { app, login, post, advance } = setup();
    const first = await login();
    advance(8 * 60 * 60 * 1000 + 1);
    expect(
      (await app.request("/api/status", { headers: { Cookie: first.cookie } }))
        .status,
    ).toBe(401);
    const second = await login();
    expect((await post("/logout", "", second.cookie)).status).toBe(303);
    expect(
      (await app.request("/api/status", { headers: { Cookie: second.cookie } }))
        .status,
    ).toBe(401);
  });
  it("rejects cross-origin and missing-origin login and logout, including JSON", async () => {
    const { app, post, login } = setup();
    expect(
      (await post("/login", "password=wrong", "", "https://other.example"))
        .status,
    ).toBe(403);
    expect((await app.request("/login", { method: "POST" })).status).toBe(403);
    const { cookie } = await login();
    expect(
      (
        await app.request("/logout", {
          method: "POST",
          headers: {
            Cookie: cookie,
            Origin: "https://other.example",
            "Content-Type": "application/json",
          },
          body: "{}",
        })
      ).status,
    ).toBe(403);
    expect(
      (await app.request("/api/status", { headers: { Cookie: cookie } }))
        .status,
    ).toBe(200);
  });
  it("limits login attempts and permits a retry after the window", async () => {
    const { post, advance } = setup();
    for (let i = 0; i < 5; i++)
      expect((await post("/login", "password=wrong")).status).toBe(401);
    const blocked = await post("/login", "password=wrong");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBeTruthy();
    advance(15 * 60 * 1000);
    expect((await post("/login", "password=wrong")).status).toBe(401);
  });
  it("does not count successful logins towards the limit", async () => {
    const { post, login } = setup();
    for (let i = 0; i < 4; i++)
      expect((await post("/login", "password=wrong")).status).toBe(401);
    for (let i = 0; i < 6; i++)
      expect((await login()).response.status).toBe(303);
  });
  it("uses Secure cookies on HTTPS", async () => {
    const app = createPanelPositional(
      readPanelConfig({
        PANEL_PASSWORD_HASH: passwordHash,
        PANEL_URL: "https://nimbot.example",
      }),
      () => ({ telegram: "connecting" }),
    );
    const res = await app.request("/login", {
      method: "POST",
      headers: {
        Origin: "https://nimbot.example",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ password }).toString(),
    });
    expect(res.headers.get("set-cookie")).toContain("Secure");
  });
  it("rejects oversized bodies", async () => {
    expect(
      (await setup().post("/login", "password=" + "x".repeat(5000))).status,
    ).toBe(413);
  });
  it.each([
    "http://public.example",
    "https://user:pass@example.org",
    "https://example.org/path",
  ])("rejects unsafe panel origin %s", (url) => {
    expect(() =>
      readPanelConfig({ PANEL_PASSWORD_HASH: passwordHash, PANEL_URL: url }),
    ).toThrow();
  });
  it("names PANEL_URL when it is not a URL", () => {
    expect(() =>
      readPanelConfig({ PANEL_PASSWORD_HASH: passwordHash, PANEL_URL: "nope" }),
    ).toThrow("PANEL_URL");
  });
  it("uses loopback defaults for blank settings", () => {
    expect(
      readPanelConfig({
        PANEL_PASSWORD_HASH: passwordHash,
        PANEL_URL: "",
        PANEL_HOST: " ",
        PANEL_PORT: "",
      }),
    ).toMatchObject({
      origin: "http://localhost:3000",
      hostname: "127.0.0.1",
      port: 3000,
    });
  });
  it("requires a properly encoded password hash", () => {
    expect(() => readPanelConfig({ PANEL_PASSWORD_HASH: "plaintext" })).toThrow(
      "PANEL_PASSWORD_HASH",
    );
  });
});

it("authenticates agent registration and validates owner fields without echoing tokens", async () => {
  const config = readPanelConfig({ PANEL_PASSWORD_HASH: passwordHash });
  const calls: unknown[] = [];
  const app = createPanelPositional(
    config,
    () => ({ telegram: "connected" }),
    Date.now,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    async (input) => {
      calls.push(input);
      if (input.token === "invalid") throw new Error("private-token-details");
      return { agentId: "agent-test", provisioning: "ready" };
    },
  );
  const post = (
    path: string,
    body: string,
    cookie = "",
    origin = config.origin,
  ) =>
    app.request(path, {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
    });
  const body = "name=Dev&ownerId=42&token=123%3Asecret";
  expect((await post("/api/agents", body)).status).toBe(401);
  const login = await post(
    "/login",
    new URLSearchParams({ password }).toString(),
  );
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  expect(
    (await post("/api/agents", body, cookie, "https://other.example")).status,
  ).toBe(403);
  expect((await post("/api/agents", body + "&ownerId=43", cookie)).status).toBe(
    400,
  );
  expect(
    (await post("/api/agents", "name=Dev&ownerId=1e2&token=secret", cookie))
      .status,
  ).toBe(400);
  expect(
    (await post("/api/agents", "name=Dev&ownerId=42", cookie)).status,
  ).toBe(400);
  expect(
    (await post("/api/agents", "name=Dev&token=123%3Asecret", cookie)).status,
  ).toBe(400);
  expect(calls).toEqual([]);
  const response = await post("/api/agents", body, cookie);
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({
    agentId: "agent-test",
    provisioning: "ready",
  });
  expect(calls).toEqual([
    {
      name: "Dev",
      ownerId: 42,
      token: "123:secret",
      instructions: "",
      globalListening: false,
    },
  ]);
  expect((await post("/api/agents", "name=Discord", cookie)).status).toBe(201);
  expect(calls.at(-1)).toEqual({
    name: "Discord",
    instructions: "",
    globalListening: false,
  });
  expect(
    (await post("/api/agents", "name=Shop&globalListening=true", cookie))
      .status,
  ).toBe(201);
  expect(calls.at(-1)).toMatchObject({ globalListening: true });
  expect(
    (await post("/api/agents", "name=Shop&globalListening=yes", cookie)).status,
  ).toBe(400);
  const failed = await post(
    "/api/agents",
    "name=Dev&ownerId=42&token=invalid",
    cookie,
  );
  expect(failed.status).toBe(400);
  expect(await failed.text()).not.toContain("private-token-details");
});

function apiSetup(overrides: PanelDeps = {}) {
  const records = new Map<
    string,
    { name: string; instructions: string; global?: GlobalAgentSettings }
  >([
    ["dev", { name: "Developer", instructions: "Be brief" }],
    ["other", { name: "Other", instructions: "Other instructions" }],
  ]);
  const calls: unknown[] = [];
  const settings: NonNullable<PanelDeps["agentSettings"]> = {
    get: (id) => records.get(id),
    save: (id, name, instructions, global) => {
      records.set(id, {
        name,
        instructions,
        ...(global === undefined ? {} : { global }),
      });
    },
    saveToken: async (id, token) => {
      if (token !== "valid-secret") throw new Error("private-token-details");
      calls.push([id, token]);
    },
    hostStatus: async () => "unavailable",
  };
  const app = createPanel(
    readPanelConfig({ PANEL_PASSWORD_HASH: passwordHash }),
    {
      listAgentIds: () => [...records.keys()],
      getAgentSetup: (id) =>
        records.has(id)
          ? {
              name: records.get(id)!.name,
              botUsername: "developer_bot",
              provisioning: "pending",
              process: { state: "stopped", desiredState: "stopped" },
              setupAccess: { bot: "linked", owner: "pending" },
            }
          : undefined,
      agentSettings: settings,
      processAction: async (id, action) => {
        calls.push([id, action]);
      },
      deleteAgent: async (id, deleteData) => {
        calls.push([id, deleteData]);
        records.delete(id);
      },
      ...overrides,
    },
  );
  const post = (
    path: string,
    fields: Record<string, string> = {},
    cookie = "",
    origin = "http://localhost:3000",
  ) =>
    app.request(path, {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(fields),
    });
  const login = async () =>
    (await post("/api/login", { password })).headers
      .get("set-cookie")!
      .split(";")[0]!;
  const get = (path: string, cookie: string) =>
    app.request(path, { headers: { Cookie: cookie } });
  return { app, post, login, get, calls, records };
}

it("returns an actionable code alongside the existing sign-in error", async () => {
  const { get, login, post } = apiSetup();
  const response = await post("/api/login", { password: "incorrect" });
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({
    error: "Incorrect username or password. Try again.",
    code: "incorrect_password",
  });
  expect((await get("/settings", "")).headers.get("location")).toBe("/login");
  expect((await get("/settings", await login())).status).not.toBe(404);
});

it("serves agent avatars only to authenticated panel requests", async () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]);
  const loadAvatar = vi.fn(async (id: string) =>
    id === "dev" ? jpeg : undefined,
  );
  const { get, login } = apiSetup({ loadAvatar });
  expect((await get("/api/agents/dev/avatar", "")).status).toBe(401);
  const cookie = await login();
  expect((await get("/api/agents/missing/avatar", cookie)).status).toBe(404);
  expect(loadAvatar).not.toHaveBeenCalled();
  const avatar = await get("/api/agents/dev/avatar", cookie);
  expect(avatar.status).toBe(200);
  expect(avatar.headers.get("content-type")).toBe("image/jpeg");
  expect(Buffer.from(await avatar.arrayBuffer())).toEqual(jpeg);
  expect((await get("/api/agents/other/avatar", cookie)).status).toBe(503);
});

it("refreshes agent avatars only for authenticated requests and reports failures", async () => {
  const refreshAvatar = vi
    .fn<(id: string) => Promise<void>>()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("telegram down"));
  const { post, login } = apiSetup({ refreshAvatar });
  expect((await post("/api/agents/dev/avatar/sync", {})).status).toBe(401);
  const cookie = await login();
  expect(
    (await post("/api/agents/missing/avatar/sync", {}, cookie)).status,
  ).toBe(404);
  expect(refreshAvatar).not.toHaveBeenCalled();
  const ok = await post("/api/agents/dev/avatar/sync", {}, cookie);
  expect(ok.status).toBe(200);
  expect(refreshAvatar).toHaveBeenCalledWith("dev");
  expect((await post("/api/agents/dev/avatar/sync", {}, cookie)).status).toBe(
    502,
  );
});

it("validates and protects first-time Telegram linking", async () => {
  const connectTelegram = vi.fn(
    async (_id: string, _ownerId: number, token: string) => {
      if (token === "invalid") throw new Error("private-token-details");
    },
  );
  const f = apiSetup({
    connectTelegram,
    getAgentSetup: (id) =>
      id === "dev"
        ? {
            name: "Developer",
            botUsername: null,
            provisioning: "ready",
            setupAccess: { bot: "unlinked", owner: "pending" },
          }
        : undefined,
  });
  const path = "/api/agents/dev/telegram";
  const fields = { ownerId: "42", token: "123:secret" };
  expect((await f.post(path, fields)).status).toBe(401);
  const cookie = await f.login();
  expect(
    (await f.post(path, fields, cookie, "https://other.example")).status,
  ).toBe(403);
  expect((await f.post(path, { token: "123:secret" }, cookie)).status).toBe(
    400,
  );
  expect(
    (await f.post("/api/agents/missing/telegram", fields, cookie)).status,
  ).toBe(404);
  expect(connectTelegram).not.toHaveBeenCalled();
  const rejected = await f.post(path, { ...fields, token: "invalid" }, cookie);
  expect(rejected.status).toBe(400);
  expect(await rejected.text()).not.toContain("private-token-details");
  const saved = await f.post(path, fields, cookie);
  expect(await saved.json()).toEqual({ saved: true });
  expect(connectTelegram).toHaveBeenLastCalledWith("dev", 42, "123:secret");
});

it("authenticates JSON session endpoints with the same cookie and invalidates logout", async () => {
  const { app, post, login, get } = apiSetup();
  expect((await app.request("/api/session")).status).toBe(401);
  expect((await post("/api/login", { password: "wrong" })).status).toBe(401);
  const cookie = await login();
  expect(await (await get("/api/session", cookie)).json()).toEqual({
    authenticated: true,
    user: {
      id: "00000000-0000-4000-8000-000000000000",
      username: "admin",
      role: "admin",
    },
    deploymentMode: "docker",
    capabilities: { createAgent: false },
  });
  expect(
    (await post("/api/logout", {}, cookie, "http://attacker.example")).status,
  ).toBe(403);
  expect(await (await post("/api/logout", {}, cookie)).json()).toEqual({
    authenticated: false,
  });
  expect((await get("/api/session", cookie)).status).toBe(401);
});

it.each(["native", "docker"] as const)(
  "routes confirmed %s process actions without exposing legacy container controls or raw errors",
  async (deploymentMode) => {
    const actions: string[] = [];
    const f = apiSetup({
      deploymentMode,
      getAgentSetup: (id) =>
        id === "dev"
          ? {
              name: "Developer",
              botUsername: "developer_bot",
              provisioning: "ready",
              process: { state: "running", desiredState: "running" },
            }
          : undefined,
      processAction: async (_id, action) => {
        if (action === "start") throw new Error("private-secret-details");
        actions.push(action);
      },
    });
    expect(
      (
        await f.post("/api/agents/dev/process", {
          action: "stop",
          confirm: "dev",
        })
      ).status,
    ).toBe(401);
    const cookie = await f.login();
    expect(
      (await (await f.get("/api/session", cookie)).json()).deploymentMode,
    ).toBe(deploymentMode);
    const details = await (await f.get("/api/agents/dev", cookie)).json();
    expect(details.capabilities.process).toEqual({
      start: false,
      stop: true,
      restart: true,
    });
    expect(details.capabilities).not.toHaveProperty("container");
    expect(details.containerState).toBeUndefined();
    expect(details.stopObservation).toBeUndefined();
    expect(
      (
        await f.post(
          "/api/agents/dev/container",
          { action: "stop", confirm: "dev" },
          cookie,
        )
      ).status,
    ).toBe(404);
    for (const action of ["stop", "restart"]) {
      expect(
        (await f.post("/api/agents/dev/process", { action }, cookie)).status,
      ).toBe(400);
      expect(
        (
          await f.post(
            "/api/agents/dev/process",
            { action, confirm: "other" },
            cookie,
          )
        ).status,
      ).toBe(400);
      expect(
        (
          await f.post(
            "/api/agents/dev/process",
            { action, confirm: "dev" },
            cookie,
            "http://attacker.example",
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await f.post(
            "/api/agents/dev/process",
            { action, confirm: "dev" },
            cookie,
          )
        ).status,
      ).toBe(200);
    }
    expect(actions).toEqual(["stop", "restart"]);
    const failed = await f.post(
      "/api/agents/dev/process",
      { action: "start" },
      cookie,
    );
    expect(failed.status).toBe(409);
    expect(await failed.text()).not.toContain("private-secret-details");
    expect(
      (await f.post("/api/agents/other/process", { action: "start" }, cookie))
        .status,
    ).toBe(404);
    expect((await f.get("/agents/dev/process/restart", cookie)).status).toBe(
      200,
    );
    expect((await f.get("/agents/dev/container/stop", cookie)).status).toBe(
      404,
    );
  },
);

it.each(["starting", "stopping", "stopped", "failed"] as const)(
  "reports native %s lifecycle capabilities",
  async (state) => {
    const f = apiSetup({
      deploymentMode: "native",
      processAction: async () => {},
      getAgentSetup: () => ({
        name: "Developer",
        botUsername: "developer_bot",
        provisioning: "pending",
        process: { state, desiredState: "stopped" },
      }),
    });
    const data = await (await f.get("/api/agents/dev", await f.login())).json();
    expect(data.capabilities.process).toEqual({
      start: ["stopped", "failed"].includes(state),
      stop: false,
      restart: false,
    });
  },
);

it("returns browser-safe detail and capabilities without task identifiers or credentials", async () => {
  const { get, login } = apiSetup();
  const cookie = await login();
  const response = await get("/api/agents/dev", cookie);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = await response.json();
  expect(body).toMatchObject({
    id: "dev",
    settings: { name: "Developer", instructions: "Be brief" },
    hostState: "unavailable",
    setupAccess: { bot: "linked", owner: "pending" },
    capabilities: {
      edit: true,
      replaceToken: true,
      process: { start: true, stop: false, restart: false },
      delete: true,
    },
  });
  expect(JSON.stringify(body)).not.toMatch(
    /private-|credential|"token":|password/i,
  );
  expect((await get("/api/agents/missing", cookie)).status).toBe(404);
});

it("edits only the selected agent, rejects malformed fields and hides service errors", async () => {
  const { post, login, records, get } = apiSetup();
  const cookie = await login();
  for (const values of <Record<string, string>[]>[
    { name: "", instructions: "" },
    { name: "a".repeat(129), instructions: "" },
    { name: "Dev", instructions: "x".repeat(4001) },
    { name: "Dev", instructions: "", referenceText: "x".repeat(32_001) },
    {
      name: "Dev",
      instructions: "",
      referenceText: "",
      contactTokenBudget: "0",
    },
    {
      name: "Dev",
      instructions: "",
      referenceText: "",
      contactsTokenBudget: "x",
    },
    {
      name: "Dev",
      instructions: "",
      referenceText: "",
      contactRetentionDays: "0",
    },
  ]) {
    expect(
      (await post("/api/agents/dev/settings", values, cookie)).status,
    ).toBe(400);
  }
  expect(
    (
      await post(
        "/api/agents/dev/settings",
        { name: "Edited", instructions: "New instructions" },
        cookie,
      )
    ).status,
  ).toBe(200);
  expect(records.get("dev")).toEqual({
    name: "Edited",
    instructions: "New instructions",
  });
  await post(
    "/api/agents/dev/settings",
    {
      name: "Edited",
      instructions: "",
      referenceText: "Open 9 to 18.",
      contactTokenBudget: "50000",
      contactsTokenBudget: "",
      contactRetentionDays: "30",
    },
    cookie,
  );
  expect(records.get("dev")!.global).toEqual({
    referenceText: "Open 9 to 18.",
    contactTokenBudget: 50_000,
    contactsTokenBudget: null,
    contactRetentionDays: 30,
  });
  expect(records.get("other")!.name).toBe("Other");
  expect(
    (
      await post(
        "/api/agents/missing/settings",
        { name: "X", instructions: "" },
        cookie,
      )
    ).status,
  ).toBe(404);
  expect((await get("/api/agents/dev", cookie)).status).toBe(200);
  const failed = apiSetup({
    agentSettings: {
      get: () => ({ name: "Dev", instructions: "" }),
      save: () => {
        throw new Error("private-error");
      },
    },
  });
  const response = await failed.post(
    "/api/agents/dev/settings",
    { name: "X", instructions: "" },
    await failed.login(),
  );
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain("private-error");
});

it("passes a replacement token only to the selected agent's verification service", async () => {
  const { post, login, calls } = apiSetup();
  const cookie = await login();
  for (const token of ["", "x".repeat(257), "wrong-secret"]) {
    const response = await post("/api/agents/dev/token", { token }, cookie);
    expect(response.status).toBe(400);
    expect(await response.text()).not.toMatch(
      /wrong-secret|private-token-details/,
    );
  }
  const response = await post(
    "/api/agents/dev/token",
    { token: "valid-secret" },
    cookie,
  );
  expect(await response.json()).toEqual({ saved: true });
  expect(calls).toEqual([["dev", "valid-secret"]]);
});

it("rejects duplicate form fields, foreign origins and unauthenticated new API calls", async () => {
  const { app, post, login } = apiSetup();
  const cookie = await login();
  for (const suffix of ["settings", "token"]) {
    expect((await post(`/api/agents/dev/${suffix}`, {})).status).toBe(401);
    expect(
      (
        await post(
          `/api/agents/dev/${suffix}`,
          {},
          cookie,
          "http://attacker.example",
        )
      ).status,
    ).toBe(403);
  }
  const response = await app.request("/api/agents/dev/settings", {
    method: "POST",
    headers: {
      Cookie: cookie,
      Origin: "http://localhost:3000",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "name=One&name=Two&instructions=",
  });
  expect(response.status).toBe(400);
});

it("serves known deep links with a strict production CSP and returns 404 for unknown routes", async () => {
  const { get, login } = apiSetup();
  const cookie = await login();
  for (const path of [
    "/",
    "/agents/dev/setup",
    "/agents/dev/channels",
    "/agents/dev/telegram",
    "/agents/dev/discord",
    "/agents/dev/whatsapp",
    "/agents/dev/access",
    "/agents/dev/settings",
    "/agents/dev/token",
    "/agents/dev/process/stop",
    "/agents/dev/delete",
  ]) {
    const response = await get(path, cookie);
    expect(response.status, path).toBe(200);
    expect(await response.text()).toContain('id="app"');
    const csp = response.headers.get("content-security-policy")!;
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toMatch(/(?:^|;\s*)img-src 'self' data:(?:;|$)/);
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval/);
  }
  for (const path of [
    "/unknown",
    "/api/unknown",
    "/assets/missing.js",
    "/agents/dev/unknown",
    "/agent/settings",
    "/settings/telegram",
    "/agents/missing/setup",
    "/agents/missing/access",
  ])
    expect((await get(path, cookie)).status, path).toBe(404);
});

it("retains traditional POST adapters, defaults deletion to retention and requires confirmation", async () => {
  const { post, login, calls } = apiSetup();
  const cookie = await login();
  expect(
    (
      await post(
        "/agents/dev/settings",
        { name: "Edited", instructions: "Hello" },
        cookie,
      )
    ).headers.get("location"),
  ).toBe("/agents/dev/settings?saved=1");
  expect((await post("/agents/dev/delete", {}, cookie)).status).toBe(400);
  expect(
    (await post("/agents/dev/delete", { confirm: "dev" }, cookie)).status,
  ).toBe(303);
  expect(calls).toEqual([["dev", false]]);
  expect(
    (
      await post(
        "/api/agents/other/delete",
        { confirm: "other", deleteData: "true" },
        cookie,
      )
    ).status,
  ).toBe(200);
  expect(calls.at(-1)).toEqual(["other", true]);
});

it("serves the bundled variable font with its MIME type and same-origin font policy", async () => {
  const { app } = setup();
  const entry = await app.request("/login");
  expect(entry.headers.get("content-security-policy")).toContain(
    "font-src 'self'",
  );
  const html = await entry.text();
  const stylesheet = html.match(/href="([^"]+\.css)"/)![1]!;
  const css = await (await app.request(stylesheet)).text();
  const font = css.match(/url\((?:"|')?([^\s)"']+\.woff2)(?:"|')?\)/)![1]!;
  const fontPath = new URL(font, `http://localhost:3000${stylesheet}`).pathname;
  const response = await app.request(fontPath);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("font/woff2");
  expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(1000);
  expect((await app.request("/assets/missing.woff2")).status).toBe(404);
});

it("removes legacy container, provisioning, resource and recovery routes in both deployment modes", async () => {
  for (const deploymentMode of ["native", "docker"] as const) {
    const f = apiSetup({ deploymentMode });
    const cookie = await f.login();
    for (const suffix of [
      "container",
      "provision",
      "provision/cancel",
      "resources/remove",
      "recover",
    ]) {
      expect(
        (
          await f.post(
            `/api/agents/dev/${suffix}`,
            { action: "start", confirm: "dev" },
            cookie,
          )
        ).status,
        suffix,
      ).toBe(404);
    }
    for (const path of ["/agents/dev/container", "/agents/dev/setup/cancel"]) {
      expect(
        (await f.post(path, { confirm: "dev" }, cookie)).status,
        path,
      ).toBe(404);
    }
    expect((await f.get("/agents/dev/container/stop", cookie)).status).toBe(
      404,
    );
    const detail = await (await f.get("/api/agents/dev", cookie)).json();
    expect(detail).not.toHaveProperty("recovery");
    expect(detail).not.toHaveProperty("containerState");
    expect(detail).not.toHaveProperty("stopObservation");
    expect(detail.capabilities).not.toHaveProperty("cancel");
    expect(detail.capabilities).not.toHaveProperty("retry");
    expect(
      await (await f.get("/api/status", cookie)).json(),
    ).not.toHaveProperty("resources");
  }
});

it("authenticates rule edits, isolates scopes, and validates each list", async () => {
  const registry = openAgentRegistry(":memory:");
  try {
    for (const id of ["a", "b"]) registry.createPending({ id, name: id });
    const { app, login, post } = setup({
      rules: registry.rules,
      getAgentSetup: (id) =>
        registry.get(id)
          ? { name: id, botUsername: null, provisioning: "ready" }
          : undefined,
    });
    const shared = "/api/rules";
    const own = "/api/agents/a/rules";
    const other = "/api/agents/b/rules";
    const form = (markdown: string) =>
      new URLSearchParams({ markdown }).toString();
    expect((await app.request(shared)).status).toBe(401);
    expect((await post(shared, form("Default"))).status).toBe(401);
    const { cookie } = await login();
    const get = (path: string) =>
      app.request(path, { headers: { Cookie: cookie } });
    const save = (path: string, markdown: string) =>
      post(path, form(markdown), cookie);

    const defaults = await (await save(shared, "**Default**")).json();
    const longest = "字".repeat(4000);
    const first = await (await save(own, longest)).json();
    const second = await (await save(own, longest)).json();
    const third = await (await save(own, longest)).json();
    expect(await (await get(own)).json()).toEqual({
      rules: [first, second, third],
      sharedRules: [defaults],
    });
    expect(await (await get(other)).json()).toEqual({
      rules: [],
      sharedRules: [defaults],
    });

    expect((await save(other + "/" + first.id, "No")).status).toBe(404);
    expect(
      (await post(shared + "/" + first.id + "/remove", "", cookie)).status,
    ).toBe(404);
    expect((await save(own, " \n")).status).toBe(400);
    expect((await save(own, longest + "字")).status).toBe(400);
    expect((await post(own, "markdown=One&markdown=Two", cookie)).status).toBe(
      400,
    );
    const overflow = await save(own, longest);
    expect(overflow.status).toBe(400);
    expect(await overflow.json()).toMatchObject({
      code: "agent_rule_scope_limit",
    });
    expect(registry.rules.list("a")).toEqual([first, second, third]);

    const secondEdit = await (
      await save(own + "/" + second.id, "  ## Markdown\n")
    ).json();
    expect(secondEdit).toEqual({
      id: second.id,
      markdown: "  ## Markdown\n",
    });
    expect(registry.rules.list("a")).toEqual([first, secondEdit, third]);
    expect(
      (await post(own + "/" + first.id + "/remove", "", cookie)).status,
    ).toBe(200);
    expect(registry.rules.list("a")).toEqual([secondEdit, third]);
    expect((await get("/api/agents/deleted/rules")).status).toBe(404);
    expect((await save("/api/agents/deleted/rules", "Text")).status).toBe(404);
  } finally {
    registry.close();
  }
});

describe("contacts", () => {
  it("lists a global listening agent's contacts and blocks or unblocks them", async () => {
    const contact = {
      id: "contact-1",
      agentId: "shop",
      channel: "telegram" as const,
      platformUserId: "7",
      displayName: "Ana",
      firstSeenAt: 1,
      lastSeenAt: 2,
      blockedAt: null,
      handoffAt: null,
      handoffReason: null,
      tokens: { today: 10, month: 30 },
    };
    const setBlocked = vi.fn(
      (agentId: string, contactId: string) =>
        agentId === "shop" && contactId === contact.id,
    );
    const { app, post, login } = setup({
      getAgentSetup: (id) =>
        id === "shop"
          ? { name: id, botUsername: null, provisioning: "ready" }
          : undefined,
      contacts: {
        list: (agentId) => (agentId === "shop" ? [contact] : []),
        setBlocked,
        conversation: (agentId, contactId) =>
          agentId === "shop" && contactId === contact.id
            ? [
                {
                  id: "t1",
                  status: "completed",
                  createdAt: 3,
                  prompt: "Hours?",
                  response: "9 to 18.",
                },
              ]
            : undefined,
        deleteConversation: async (agentId, contactId) =>
          contactId === contact.id
            ? "deleted"
            : contactId === "busy"
              ? "busy"
              : contactId === "down"
                ? "unavailable"
                : "not_found",
        resumeAgent: (agentId, contactId) => contactId === contact.id,
        handoffMessages: () => [
          { id: "m1", direction: "in", content: "Hello?", createdAt: 4 },
        ],
        reply: async (_agentId, contactId, text) =>
          contactId !== contact.id
            ? "not_found"
            : text === "late"
              ? "window_closed"
              : text === "down"
                ? "unavailable"
                : "sent",
      },
    });
    const { cookie } = await login();
    for (const [text, status] of [
      ["Hi, I am Bea.", 200],
      ["late", 409],
      ["down", 503],
      ["   ", 400],
    ] as const)
      expect(
        (
          await post(
            "/api/agents/shop/contacts/contact-1/reply",
            `text=${encodeURIComponent(text)}`,
            cookie,
          )
        ).status,
      ).toBe(status);
    expect(
      (await post("/api/agents/shop/contacts/other/reply", "text=x", cookie))
        .status,
    ).toBe(404);
    expect(
      (await post("/api/agents/shop/contacts/contact-1/resume", "", cookie))
        .status,
    ).toBe(200);
    expect(
      (await post("/api/agents/shop/contacts/other/resume", "", cookie)).status,
    ).toBe(404);
    for (const [id, status] of [
      ["contact-1", 200],
      ["busy", 409],
      ["down", 503],
      ["other", 404],
    ] as const)
      expect(
        (await post(`/api/agents/shop/contacts/${id}/delete`, "", cookie))
          .status,
      ).toBe(status);
    const list = await app.request("/api/agents/shop/contacts", {
      headers: { Cookie: cookie },
    });
    expect(await list.json()).toEqual({ contacts: [contact] });
    const messages = await app.request(
      "/api/agents/shop/contacts/contact-1/messages",
      { headers: { Cookie: cookie } },
    );
    expect(await messages.json()).toMatchObject({
      messages: [{ prompt: "Hours?", response: "9 to 18." }],
      handoff: [{ direction: "in", content: "Hello?" }],
    });
    expect(
      (
        await app.request("/api/agents/shop/contacts/other/messages", {
          headers: { Cookie: cookie },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await app.request("/api/agents/missing/contacts", {
          headers: { Cookie: cookie },
        })
      ).status,
    ).toBe(404);
    const blocked = await post(
      "/api/agents/shop/contacts/contact-1/block",
      "blocked=true",
      cookie,
    );
    expect(await blocked.json()).toEqual({ blocked: true });
    expect(setBlocked).toHaveBeenLastCalledWith("shop", "contact-1", true);
    expect(
      (
        await post(
          "/api/agents/shop/contacts/contact-1/block",
          "blocked=maybe",
          cookie,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await post(
          "/api/agents/shop/contacts/other/block",
          "blocked=false",
          cookie,
        )
      ).status,
    ).toBe(404);
    expect(
      (await post("/api/agents/shop/contacts/contact-1/block", "blocked=true"))
        .status,
    ).toBe(401);
  });
});
