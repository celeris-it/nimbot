import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { prepareStateSchema } from "../scripts/state-schema.mjs";
import { gitCredential } from "../apps/agent-host/src/git-credential-helper.js";
import {
  GitCredentialConflict,
  gitCreate,
  gitHost,
  openGitCredentials,
} from "../apps/server/src/git/git-credentials.js";
import {
  createArchive,
  validateArchive,
} from "../apps/server/src/backups/archive.js";
import { createPanel } from "../apps/server/src/panel/panel.js";
import { hashPassword } from "../apps/server/src/panel/panel-auth.js";
import { readPanelConfig } from "../apps/server/src/panel/panel-config.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});
function setup() {
  const directory = mkdtempSync(join(tmpdir(), "nimbot-git-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "server.sqlite");
  prepareStateSchema(path, "server-process");
  const secrets = join(directory, "git-secrets");
  const store = openGitCredentials(path, secrets);
  cleanups.push(() => store.close());
  return { directory, path, secrets, store };
}
const input = (host = "github.com", token = "test-token") =>
  gitCreate.parse({ host, username: "test-user", token });
const query = (host: string) => `protocol=https\nhost=${host}\n\n`;

it("selects credentials by exact HTTPS authority and observes replacements, disable and removal", () => {
  const { directory, store } = setup();
  let github = store.create(input());
  store.create(input("gitlab.com", "gitlab-token"));
  store.create(input("git.example.com:8443", "port-token"));
  expect(gitCredential(directory, query("GITHUB.COM"))).toContain(
    "password=test-token\n",
  );
  expect(gitCredential(directory, query("gitlab.com"))).toContain(
    "password=gitlab-token\n",
  );
  expect(gitCredential(directory, query("git.example.com:8443"))).toContain(
    "password=port-token\n",
  );
  expect(gitCredential(directory, query("git.example.com"))).toBe("");
  expect(gitCredential(directory, query("github.com.evil.test"))).toBe("");
  expect(gitCredential(directory, "protocol=http\nhost=github.com\n\n")).toBe(
    "",
  );
  expect(
    gitCredential(
      directory,
      "protocol=https\nhost=github.com\nusername=other\n\n",
    ),
  ).toBe("");
  github = store.update(github.id, {
    revision: github.revision,
    token: "replacement",
  })!;
  expect(gitCredential(directory, query("github.com"))).toContain(
    "password=replacement\n",
  );
  github = store.update(github.id, {
    revision: github.revision,
    username: "new-user",
  })!;
  expect(gitCredential(directory, query("github.com"))).toBe(
    "username=new-user\npassword=replacement\n\n",
  );
  github = store.update(github.id, {
    revision: github.revision,
    enabled: false,
  })!;
  expect(gitCredential(directory, query("github.com"))).toBe("");
  github = store.update(github.id, {
    revision: github.revision,
    enabled: true,
  })!;
  store.remove(github.id, github.revision);
  expect(gitCredential(directory, query("github.com"))).toBe("");
});

it("keeps secrets in private files and metadata free of token values, and cleans interrupted writes", () => {
  const { store, secrets, path } = setup();
  const created = store.create(input());
  expect(JSON.stringify(store.list())).not.toContain("test-token");
  expect(statSync(secrets).mode & 0o777).toBe(0o700);
  const name = readdirSync(secrets)[0]!;
  expect(statSync(join(secrets, name)).mode & 0o777).toBe(0o600);
  expect(readFileSync(join(secrets, name), "utf8")).toBe("test-token");
  const db = new DatabaseSync(path, { readOnly: true });
  expect(
    JSON.stringify(db.prepare("SELECT * FROM git_credentials").all()),
  ).not.toContain("test-token");
  db.close();
  const orphan = "git-00000000-0000-0000-0000-000000000000";
  writeFileSync(join(secrets, orphan), "unfinished", { mode: 0o600 });
  const reopened = openGitCredentials(path, secrets);
  expect(reopened.list()).toEqual([created]);
  reopened.close();
  expect(readdirSync(secrets)).toEqual([name]);
  store.update(created.id, { revision: created.revision, token: "new-token" });
  expect(readdirSync(secrets)).toHaveLength(1);
  expect(readdirSync(secrets)).not.toContain(name);
});

it("rejects duplicates and stale edits without changing state or losing secrets", () => {
  const { store, secrets } = setup();
  const credential = store.create(input());
  expect(() => store.create(input("github.com", "other"))).toThrow(
    GitCredentialConflict,
  );
  const updated = store.update(credential.id, { revision: 1, enabled: false });
  expect(() =>
    store.update(credential.id, { revision: 1, token: "stale" }),
  ).toThrow(GitCredentialConflict);
  expect(() => store.remove(credential.id, 1)).toThrow(GitCredentialConflict);
  expect(store.list()).toEqual([updated]);
  expect(readdirSync(secrets)).toHaveLength(1);
});

it.each([
  "https://github.com",
  "github.com/path",
  "user@github.com",
  "github.com?x",
  "github.com#x",
  "github.com:99999",
  "github.com\n",
  "../secrets",
  "github.com\\path",
])("validates server input %s", (host) => {
  // Outer whitespace is normalized, matching the other configuration forms.
  expect(gitHost.safeParse(host).success).toBe(host === "github.com\n");
});

it("authenticates panel changes, enforces Origin and revision, and never returns a token", async () => {
  const { store } = setup();
  const config = readPanelConfig({
    PANEL_PASSWORD_HASH: await hashPassword("test-password"),
  });
  const panel = createPanel(config, { gitCredentials: store });
  expect((await panel.request("/api/git-credentials")).status).toBe(401);
  const login = await panel.request("/api/login", {
    method: "POST",
    headers: { Origin: config.origin },
    body: new URLSearchParams({ password: "test-password" }),
  });
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const call = (
    path: string,
    method = "GET",
    body?: object,
    origin = config.origin,
  ) =>
    panel.request(path, {
      method,
      headers: {
        Cookie: cookie,
        Origin: origin,
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  expect(
    (await call("/api/git-credentials", "POST", input(), "https://other.test"))
      .status,
  ).toBe(403);
  const response = await call("/api/git-credentials", "POST", input());
  expect(response.status).toBe(201);
  const credential = await response.json();
  expect(JSON.stringify(credential)).not.toContain("test-token");
  expect((await call("/api/git-credentials")).status).toBe(200);
  expect(
    (
      await call(`/api/git-credentials/${credential.id}`, "PATCH", {
        revision: 1,
        host: "other.test",
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await call(`/api/git-credentials/${credential.id}`, "PATCH", {
        revision: 1,
        username: "new-user",
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await call(`/api/git-credentials/${credential.id}`, "DELETE", {
        revision: 1,
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await call(`/api/git-credentials/${credential.id}`, "DELETE", {
        revision: 2,
      })
    ).status,
  ).toBe(200);
});

it("restores usable Git credentials and private permissions from a backup", async () => {
  const { directory, store } = setup();
  store.create(input());
  const target = mkdtempSync(join(tmpdir(), "nimbot-git-backup-"));
  cleanups.push(() => rmSync(target, { recursive: true, force: true }));
  const archive = join(target, "backup.tar.gz");
  const restored = join(target, "restored");
  await createArchive(directory, archive, "git-test-build", 4 * 1024 * 1024);
  await validateArchive(archive, restored, "git-test-build", 4 * 1024 * 1024);
  expect(gitCredential(join(restored, "data"), query("github.com"))).toContain(
    "password=test-token\n",
  );
  const secrets = join(restored, "data", "git-secrets");
  expect(statSync(secrets).mode & 0o777).toBe(0o700);
  expect(statSync(join(secrets, readdirSync(secrets)[0]!)).mode & 0o777).toBe(
    0o600,
  );
});
