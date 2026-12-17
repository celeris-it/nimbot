import { afterEach, expect, it } from "vitest";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  BOOTSTRAP_USERNAME,
  createPanelAuthentication,
  environmentPasswordHash,
} from "./panel-authentication.js";
import { hashPassword, verifyPassword } from "./panel-auth.js";
import { readPanelConfig } from "./panel-config.js";
import { createPanel, type PanelSessions } from "./panel.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "nimbot-auth-"));
  directories.push(dir);
  const auth = createPanelAuthentication(dir);
  await auth.reload();
  let clock = 0;
  const config = readPanelConfig({});
  const sessions: PanelSessions = new Map();
  const app = createPanel(
    config,
    { authentication: auth },
    () => clock,
    sessions,
  );
  const recovery = createPanel(
    config,
    { authentication: auth },
    () => clock,
    sessions,
  );
  const tokenPath = join(dir, "panel-auth", "setup-token");
  const usersPath = join(dir, "panel-auth", "users.json");
  const token = await readFile(tokenPath, "utf8");
  const username = "owner";
  const password = "new administrator password";
  function setup(
    fields: Record<string, string> = {},
    target = app,
    origin = config.origin,
  ) {
    return target.request("/api/auth/setup", {
      method: "POST",
      headers: { Origin: origin },
      body: new URLSearchParams({
        token,
        username,
        password,
        confirmation: password,
        ...fields,
      }),
    });
  }
  const login = (value = password, target = app, name = username) =>
    target.request("/api/login", {
      method: "POST",
      headers: { Origin: config.origin },
      body: new URLSearchParams({ username: name, password: value }),
    });
  return {
    dir,
    auth,
    config,
    app,
    recovery,
    sessions,
    token,
    tokenPath,
    usersPath,
    username,
    password,
    setup,
    login,
    advance: (ms = 15 * 60_000) => {
      clock += ms;
    },
    now: () => clock,
  };
}

const cookieOf = (response: Response) =>
  response.headers.get("set-cookie")!.split(";")[0]!;

it("creates the first administrator once, persists only a private hash and signs in", async () => {
  const f = await fixture();
  expect(await (await f.app.request("/api/auth/status")).json()).toEqual({
    setupRequired: true,
  });
  expect((await f.app.request("/api/status")).status).toBe(401);
  expect((await f.login()).status).toBe(409);
  const response = await f.setup();
  expect(response.status).toBe(200);
  const cookie = response.headers.get("set-cookie")!;
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("SameSite=Strict");
  const session = await f.app.request("/api/session", {
    headers: { Cookie: cookie.split(";")[0]! },
  });
  expect(session.status).toBe(200);
  expect(await session.json()).toMatchObject({
    user: { username: f.username, role: "admin" },
    capabilities: { users: true },
  });
  const saved = await readFile(f.usersPath, "utf8");
  expect(saved).not.toContain(f.password);
  const [admin] = JSON.parse(saved).users;
  expect(await verifyPassword(f.password, admin.passwordHash)).toBe(true);
  expect((await stat(f.usersPath)).mode & 0o777).toBe(0o600);
  expect((await stat(join(f.dir, "panel-auth"))).mode & 0o777).toBe(0o700);
  await expect(readFile(f.tokenPath)).rejects.toMatchObject({ code: "ENOENT" });
  expect((await f.setup()).status).toBe(409);
  expect((await f.login()).status).toBe(200);
  expect((await f.login(f.password, f.app, "OWNER")).status).toBe(200);
  expect((await f.login("wrong")).status).toBe(401);
  expect((await f.login(f.password, f.app, "someone")).status).toBe(401);
  const restarted = createPanelAuthentication(f.dir);
  await restarted.reload();
  expect(restarted.pending).toBe(false);
  expect(await restarted.verify(f.username, f.password)).toMatchObject({
    role: "admin",
  });
});

it("shares activation and authentication with the recovery panel", async () => {
  const f = await fixture();
  expect((await f.setup({}, f.recovery)).status).toBe(200);
  expect((await f.setup()).status).toBe(409);
  expect((await f.login()).status).toBe(200);
  expect((await f.login(f.password, f.recovery)).status).toBe(200);
});

it.each<Record<string, string>>([
  { token: "" },
  { token: "x".repeat(64) },
  { token: "a".repeat(64) },
  { password: "short", confirmation: "short" },
  { confirmation: "different" },
  { password: "x".repeat(257), confirmation: "x".repeat(257) },
  { username: "ab" },
  { username: "has space" },
])("rejects invalid setup fields without saving: %j", async (fields) => {
  const f = await fixture();
  expect([400, 403]).toContain((await f.setup(fields)).status);
  await expect(readFile(f.usersPath)).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect((await f.setup()).status).toBe(200);
});

it("enforces origin, body size, rate limits across both panels and reset time", async () => {
  const f = await fixture();
  expect((await f.setup({}, f.app, "https://foreign.test")).status).toBe(403);
  expect((await f.setup({ password: "x".repeat(5000) })).status).toBe(413);
  for (let i = 0; i < 5; i++)
    expect(
      (await f.setup({ token: "bad" }, i % 2 ? f.app : f.recovery)).status,
    ).toBe(403);
  const limited = await f.setup();
  expect(limited.status).toBe(429);
  expect(limited.headers.get("retry-after")).toBe("900");
  f.advance();
  expect((await f.setup()).status).toBe(200);
});

it("limits failed sign-ins per username without blocking other accounts", async () => {
  const f = await fixture();
  await f.setup();
  for (let i = 0; i < 5; i++)
    expect((await f.login("wrong", f.app, "intruder")).status).toBe(401);
  expect((await f.login("wrong", f.app, "intruder")).status).toBe(429);
  expect((await f.login()).status).toBe(200);
});

it("allows only one concurrent activation", async () => {
  const f = await fixture();
  const responses = await Promise.all([f.setup(), f.setup({}, f.recovery)]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
});

it("rotates unfinished activation tokens on reload", async () => {
  const f = await fixture();
  await f.auth.reload();
  const token = await readFile(f.tokenPath, "utf8");
  expect(token).not.toBe(f.token);
  expect((await f.setup()).status).toBe(403);
  expect((await f.setup({ token })).status).toBe(200);
});

it("fails closed on invalid, empty or public saved state", async () => {
  const f = await fixture();
  for (const value of ["", "invalid", '{"version":1,"users":[{}]}']) {
    await writeFile(f.usersPath, value, { mode: 0o600 });
    await expect(f.auth.reload()).rejects.toThrow(
      "saved panel users file is invalid",
    );
    expect(f.auth.ready).toBe(false);
    expect((await f.app.request("/api/auth/status")).status).toBe(503);
    expect((await f.login()).status).toBe(503);
  }
  await rm(f.usersPath);
  await writeFile(join(f.dir, "panel-auth", "password-hash"), "invalid-hash", {
    mode: 0o600,
  });
  await expect(f.auth.reload()).rejects.toThrow(
    "saved panel password hash is invalid",
  );
  await writeFile(
    join(f.dir, "panel-auth", "password-hash"),
    await hashPassword(f.password),
  );
  await chmod(join(f.dir, "panel-auth", "password-hash"), 0o644);
  await expect(f.auth.reload()).rejects.toThrow("private regular files");
});

it("retains pending setup and permits retry after a failed atomic publication", async () => {
  const f = await fixture();
  // An unexpected existing destination must never be overwritten.
  await mkdir(f.usersPath);
  expect((await f.setup()).status).toBe(503);
  expect(f.auth.pending).toBe(true);
  expect(await readFile(f.tokenPath, "utf8")).toBe(f.token);
  await rm(f.usersPath, { recursive: true });
  expect((await f.setup()).status).toBe(200);
});

it("seeds the first administrator from a legacy password or the environment", async () => {
  const f = await fixture();
  await writeFile(
    join(f.dir, "panel-auth", "password-hash"),
    await hashPassword("legacy-password"),
    { mode: 0o600 },
  );
  await f.auth.reload();
  expect(f.auth.pending).toBe(false);
  expect(
    (await f.login("legacy-password", f.recovery, BOOTSTRAP_USERNAME)).status,
  ).toBe(200);
  await expect(readFile(f.tokenPath)).rejects.toMatchObject({ code: "ENOENT" });

  const other = await mkdtemp(join(tmpdir(), "nimbot-auth-env-"));
  directories.push(other);
  const environment = createPanelAuthentication(
    other,
    await hashPassword("environment-password"),
  );
  await environment.reload();
  expect(
    await environment.verify(BOOTSTRAP_USERNAME, "environment-password"),
  ).toMatchObject({ role: "admin" });
  // The environment only seeds an installation without accounts.
  const later = createPanelAuthentication(
    other,
    await hashPassword("changed-environment"),
  );
  await later.reload();
  expect(await later.verify(BOOTSTRAP_USERNAME, "changed-environment")).toBe(
    undefined,
  );
  expect(
    await later.verify(BOOTSTRAP_USERNAME, "environment-password"),
  ).toMatchObject({ role: "admin" });
});

it("resolves environment credentials with hash priority and validates them", async () => {
  const hash = await hashPassword("hashed-password");
  expect(
    await environmentPasswordHash({
      PANEL_PASSWORD_HASH: hash,
      PANEL_PASSWORD: "short",
    }),
  ).toBe(hash);
  expect(
    await verifyPassword(
      "plaintext-password",
      await environmentPasswordHash({ PANEL_PASSWORD: "plaintext-password" }),
    ),
  ).toBe(true);
  expect(
    await environmentPasswordHash({
      PANEL_PASSWORD_HASH: "",
      PANEL_PASSWORD: "",
    }),
  ).toBe("");
  await expect(
    environmentPasswordHash({
      PANEL_PASSWORD_HASH: "bad",
      PANEL_PASSWORD: "valid-password",
    }),
  ).rejects.toThrow("PANEL_PASSWORD_HASH");
  await expect(
    environmentPasswordHash({ PANEL_PASSWORD: "short" }),
  ).rejects.toThrow("PANEL_PASSWORD");
});

it("uses secure session cookies for HTTPS activation", async () => {
  const f = await fixture();
  const origin = "https://panel.test";
  const app = createPanel({ ...f.config, origin }, { authentication: f.auth });
  const response = await f.setup({}, app, origin);
  expect(response.status).toBe(200);
  expect(response.headers.get("set-cookie")).toContain("Secure");
});

async function withAdmin() {
  const f = await fixture();
  const admin = cookieOf(await f.setup());
  const call = (path: string, cookie: string, body?: Record<string, string>) =>
    f.app.request(path, {
      method: body ? "POST" : "GET",
      headers: { Cookie: cookie, Origin: f.config.origin },
      body: body && new URLSearchParams(body),
    });
  async function invite(role = "member") {
    const created = await call("/api/invitations", admin, { role });
    expect(created.status).toBe(201);
    const { link, id } = (await created.json()) as { link: string; id: string };
    expect(link.startsWith(`${f.config.origin}/invite#token=`)).toBe(true);
    return { id, token: link.split("#token=")[1]! };
  }
  const accept = (
    token: string,
    username: string,
    password = "member password",
  ) =>
    f.app.request("/api/invitations/accept", {
      method: "POST",
      headers: { Origin: f.config.origin },
      body: new URLSearchParams({
        token,
        username,
        password,
        confirmation: password,
      }),
    });
  return { ...f, admin, call, invite, accept };
}

it("invites members with single-use links that expire or can be revoked", async () => {
  const f = await withAdmin();
  const { token } = await f.invite();
  expect(
    await (
      await f.app.request(`/api/invitations/status?token=${token}`)
    ).json(),
  ).toEqual({ role: "member" });
  const accepted = await f.accept(token, "member");
  expect(accepted.status).toBe(201);
  const member = cookieOf(accepted);
  expect(await (await f.call("/api/session", member)).json()).toMatchObject({
    user: { username: "member", role: "member" },
    capabilities: { createAgent: false },
  });
  expect((await f.accept(token, "another")).status).toBe(403);
  expect(
    (await f.app.request(`/api/invitations/status?token=${token}`)).status,
  ).toBe(404);

  const taken = await f.invite();
  expect((await f.accept(taken.token, "MEMBER")).status).toBe(409);

  const revoked = await f.invite();
  expect(
    (await f.call(`/api/invitations/${revoked.id}/revoke`, f.admin, {})).status,
  ).toBe(200);
  expect((await f.accept(revoked.token, "revoked")).status).toBe(403);

  const expired = await f.invite();
  f.advance(8 * 24 * 60 * 60 * 1000);
  expect((await f.accept(expired.token, "expired")).status).toBe(403);
  const admin = cookieOf(await f.login());
  const list = (await (await f.call("/api/users", admin)).json()) as {
    users: { username: string }[];
    invitations: { status: string }[];
  };
  expect(list.users.map((user) => user.username)).toEqual(["owner", "member"]);
  // The unused invitation expired along with the last one.
  expect(list.invitations.map((entry) => entry.status).sort()).toEqual([
    "expired",
    "expired",
    "revoked",
    "used",
  ]);
});

it("keeps administration away from members", async () => {
  const f = await withAdmin();
  const member = cookieOf(await f.accept((await f.invite()).token, "member"));
  for (const path of [
    "/api/users",
    "/api/providers",
    "/api/mcp",
    "/api/git-credentials",
    "/api/backups",
    "/api/settings/schedules",
  ])
    expect((await f.call(path, member)).status).toBe(403);
  // Shared rules and skills are read-only for members.
  for (const path of ["/api/rules", "/api/skills/example/remove"])
    expect((await f.call(path, member, {})).status).toBe(403);
  expect(
    (await f.call("/api/invitations", member, { role: "admin" })).status,
  ).toBe(403);
  const page = await f.app.request("/users", { headers: { Cookie: member } });
  expect(page.status).toBe(303);
});

it("ends sessions when an account is disabled or its password changes", async () => {
  const f = await withAdmin();
  const accepted = await f.accept((await f.invite()).token, "member");
  const member = cookieOf(accepted);
  const { users } = (await (await f.call("/api/users", f.admin)).json()) as {
    users: { id: string; username: string }[];
  };
  const memberId = users.find((user) => user.username === "member")!.id;
  const adminId = users.find((user) => user.username === "owner")!.id;

  // Role changes apply to existing sessions immediately.
  expect(
    (await f.call(`/api/users/${memberId}`, f.admin, { role: "admin" })).status,
  ).toBe(200);
  expect((await f.call("/api/users", member)).status).toBe(200);
  expect(
    (await f.call(`/api/users/${memberId}`, f.admin, { role: "member" }))
      .status,
  ).toBe(200);
  expect((await f.call("/api/users", member)).status).toBe(403);

  expect(
    (await f.call(`/api/users/${adminId}`, f.admin, { role: "member" })).status,
  ).toBe(409);
  expect(
    (await f.call(`/api/users/${adminId}`, f.admin, { disabled: "true" }))
      .status,
  ).toBe(409);

  const changed = await f.call("/api/account/password", member, {
    currentPassword: "member password",
    password: "changed password",
    confirmation: "changed password",
  });
  expect(changed.status).toBe(200);
  const renewed = cookieOf(changed);
  expect((await f.call("/api/session", member)).status).toBe(401);
  expect((await f.call("/api/session", renewed)).status).toBe(200);
  expect(
    (
      await f.call("/api/account/password", renewed, {
        currentPassword: "wrong password",
        password: "another password",
        confirmation: "another password",
      })
    ).status,
  ).toBe(403);

  expect(
    (await f.call(`/api/users/${memberId}`, f.admin, { disabled: "true" }))
      .status,
  ).toBe(200);
  expect((await f.call("/api/session", renewed)).status).toBe(401);
  expect((await f.login("changed password", f.app, "member")).status).toBe(401);
  expect(
    (await f.call(`/api/users/${memberId}`, f.admin, { disabled: "false" }))
      .status,
  ).toBe(200);
  expect(
    (
      await f.call(`/api/users/${memberId}/password`, f.admin, {
        password: "reset password",
        confirmation: "reset password",
      })
    ).status,
  ).toBe(200);
  expect((await f.login("reset password", f.app, "member")).status).toBe(200);
});

it("shows members only the agents they own", async () => {
  const f = await fixture();
  const admin = cookieOf(await f.setup());
  const owners = new Map<string, string | null>();
  const app = createPanel(
    f.config,
    {
      authentication: f.auth,
      listAgentIds: () => [...owners.keys()],
      getAgentSetup: (id) =>
        owners.has(id)
          ? { name: id, botUsername: null, provisioning: "ready" }
          : undefined,
      agentOwnership: {
        get: (id) =>
          owners.has(id)
            ? ({
                id,
                name: id,
                ownerUserId: owners.get(id) ?? null,
                globalListening: false,
                canCreateAgents: false,
                createdByAgentId: null,
              } as never)
            : undefined,
        setOwnerUser: (id, userId) => {
          owners.set(id, userId);
        },
        setCanCreateAgents: () => {},
      },
      registerAgent: async (input) => {
        const agentId = `agent-${owners.size}`;
        owners.set(agentId, input.ownerUserId ?? null);
        return { agentId, provisioning: "ready" };
      },
      deleteAgent: async (id) => {
        owners.delete(id);
      },
    },
    f.now,
    f.sessions,
  );
  const call = (path: string, cookie: string, body?: Record<string, string>) =>
    app.request(path, {
      method: body ? "POST" : "GET",
      headers: { Cookie: cookie, Origin: f.config.origin },
      body: body && new URLSearchParams(body),
    });
  const invitation = (await (
    await call("/api/invitations", admin, { role: "member" })
  ).json()) as { link: string };
  const member = cookieOf(
    await app.request("/api/invitations/accept", {
      method: "POST",
      headers: { Origin: f.config.origin },
      body: new URLSearchParams({
        token: invitation.link.split("#token=")[1]!,
        username: "member",
        password: "member password",
        confirmation: "member password",
      }),
    }),
  );
  owners.set("legacy", null);
  expect(
    (await call("/api/agents", admin, { name: "Admin agent" })).status,
  ).toBe(201);
  expect(
    (await call("/api/agents", member, { name: "Member agent" })).status,
  ).toBe(201);
  const ids = async (cookie: string) =>
    (
      (await (await call("/api/status", cookie)).json()) as {
        agents: { id: string }[];
      }
    ).agents.map((agent) => agent.id);
  expect(await ids(admin)).toEqual(["legacy", "agent-1", "agent-2"]);
  expect(await ids(member)).toEqual(["agent-2"]);
  expect((await call("/api/agents/agent-2", member)).status).toBe(200);
  for (const id of ["agent-1", "legacy"]) {
    expect((await call(`/api/agents/${id}`, member)).status).toBe(404);
    expect(
      (await call(`/api/agents/${id}/delete`, member, { confirm: id })).status,
    ).toBe(404);
    expect(
      (
        await app.request(`/agents/${id}/settings`, {
          headers: { Cookie: member },
        })
      ).status,
    ).toBe(404);
  }
  expect(owners.has("agent-1")).toBe(true);
  const memberId = (
    (await (await call("/api/session", member)).json()) as {
      user: { id: string };
    }
  ).user.id;
  // Members can't hand agents to other accounts; administrators can.
  expect(
    (
      await call("/api/agents", member, {
        name: "Elsewhere",
        ownerUserId: "00000000-0000-4000-8000-000000000001",
      })
    ).status,
  ).toBe(403);
  expect(
    (await call("/api/agents/agent-1/owner", member, { ownerUserId: memberId }))
      .status,
  ).toBe(404);
  expect(
    (await call("/api/agents/legacy/owner", admin, { ownerUserId: memberId }))
      .status,
  ).toBe(200);
  expect(await ids(member)).toEqual(["legacy", "agent-2"]);
  expect(
    (
      await call("/api/agents/legacy/owner", admin, {
        ownerUserId: "00000000-0000-4000-8000-000000000001",
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await call("/api/agents/agent-2/permissions", member, {
        canCreateAgents: "true",
      })
    ).status,
  ).toBe(403);
});
