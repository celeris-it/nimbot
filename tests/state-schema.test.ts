import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { prepareStateSchema } from "../scripts/state-schema.mjs";
import { openAgentRegistry } from "../apps/server/src/agents/agent-registry.js";

const temporary: string[] = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true });
});
type Kind = Parameters<typeof prepareStateSchema>[1];

function fixture(kind: Kind, sql = "") {
  const dir = mkdtempSync(join(tmpdir(), "nimbot-schema-"));
  temporary.push(dir);
  const path = join(dir, `${kind}.sqlite`);
  if (sql) {
    const db = new DatabaseSync(path);
    db.exec(sql);
    db.close();
  }
  return path;
}

function legacy(kind: Kind) {
  return readFileSync(
    new URL(`../scripts/state-schema/${kind}-v1.sql`, import.meta.url),
    "utf8",
  );
}

function read(path: string, sql: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare(sql).get();
  } finally {
    db.close();
  }
}

it.each([
  [
    "server",
    "INSERT INTO agents (id, name, owner_id) VALUES ('a', 'saved', 1)",
    "SELECT name AS data FROM agents",
  ],
  [
    "tasks",
    "INSERT INTO tasks (id, prompt, status) VALUES ('t', 'saved', 'completed')",
    "SELECT prompt AS data FROM tasks",
  ],
  [
    "memory",
    "INSERT INTO memories (id,title,content,tags,created_at,updated_at) VALUES ('m','saved','body','[]',1,1)",
    "SELECT title AS data FROM memories",
  ],
] as const)(
  "versions existing %s without losing rows and initializes fresh state",
  (kind, insert, select) => {
    const database = fixture(kind, `${legacy(kind)}\n${insert}`);
    const fresh = fixture(kind);
    expect(read(database, "PRAGMA user_version")).toEqual({ user_version: 0 });
    for (const path of [database, fresh]) {
      prepareStateSchema(path, kind);
      prepareStateSchema(path, kind);
      expect(read(path, "PRAGMA user_version")).toEqual({
        user_version: kind === "server" ? 3 : kind === "tasks" ? 3 : 1,
      });
    }
    expect(read(database, select)).toEqual({ data: "saved" });
  },
);

it("rejects unknown and future schemas", () => {
  const unknown = fixture("server", "CREATE TABLE agents (id TEXT)");
  expect(() => prepareStateSchema(unknown, "server")).toThrow(
    /server.sqlite: Schema differs/,
  );
  expect(read(unknown, "PRAGMA user_version")).toEqual({ user_version: 0 });
  const future = fixture("tasks", "PRAGMA user_version = 999");
  expect(() => prepareStateSchema(future, "tasks")).toThrow(
    /tasks.sqlite: Unsupported schema version 999/,
  );
});

it("migrates subprocess state with saved Telegram and Discord connections to optional ownership", () => {
  const path = fixture(
    "server-process",
    `${legacy("server-process")}
    PRAGMA application_id = 0x4e494d50;
    PRAGMA user_version = 1;
    INSERT INTO agents (id, name, owner_id, bot_id, bot_username, credential_ref)
      VALUES ('a', 'Agent', 42, 123, 'test_bot', 'telegram-ref');
    INSERT INTO agent_processes (agent_id, desired_state) VALUES ('a', 'running');
    INSERT INTO agent_host_credentials (agent_id, credential_ref) VALUES ('a', 'host-ref');
    INSERT INTO chat_bindings (agent_id, bot_id, owner_id, chat_id) VALUES ('a', 123, 42, 42);
    INSERT INTO agent_discord_connections (agent_id, bot_id, bot_username, owner_id, credential_ref)
      VALUES ('a', '456', 'discord_bot', '789', 'discord-ref');
    INSERT INTO tasks (id, agent_id, bot_id, chat_id, prompt, status, created_at, updated_at)
      VALUES ('t', 'a', 123, 42, 'saved', 'queued', 1, 1);
    INSERT INTO schedules (id, agent_id, name, prompt, cadence_kind, timezone, enabled, created_at, updated_at, webhook_token, delivery_channel)
      VALUES ('s', 'a', 'Saved', 'Prompt', 'webhook', 'UTC', 1, 1, 1, 'saved-token', 'discord');
    `,
  );
  prepareStateSchema(path, "server-process");
  prepareStateSchema(path, "server-process");
  expect(read(path, "PRAGMA user_version")).toEqual({ user_version: 26 });
  expect(read(path, "PRAGMA foreign_key_check")).toBeUndefined();
  expect(
    read(path, "SELECT owner_id, bot_id, credential_ref FROM agents"),
  ).toEqual({
    owner_id: 42,
    bot_id: 123,
    credential_ref: "telegram-ref",
  });
  expect(read(path, "SELECT desired_state FROM agent_processes")).toEqual({
    desired_state: "running",
  });
  expect(
    read(path, "SELECT credential_ref FROM agent_host_credentials"),
  ).toEqual({ credential_ref: "host-ref" });
  expect(read(path, "SELECT chat_id FROM chat_bindings")).toEqual({
    chat_id: 42,
  });
  expect(
    read(path, "SELECT credential_ref FROM agent_discord_connections"),
  ).toEqual({ credential_ref: "discord-ref" });
  expect(read(path, "SELECT status FROM tasks")).toEqual({ status: "queued" });
  expect(read(path, "SELECT delivery_channel FROM schedules")).toEqual({
    delivery_channel: "discord",
  });
  const db = new DatabaseSync(path);
  try {
    db.exec("INSERT INTO agents (id, name) VALUES ('b', 'Unlinked')");
    expect(
      db.prepare("SELECT owner_id FROM agents WHERE id = 'b'").get(),
    ).toEqual({ owner_id: null });
  } finally {
    db.close();
  }
});

it("rolls back the failed step and safely retries an ordered migration", () => {
  const database = fixture("server", legacy("server"));
  const first = (db: DatabaseSync) =>
    db.exec("ALTER TABLE agents ADD COLUMN custom TEXT");
  const failing = (db: DatabaseSync) =>
    db.exec("CREATE TABLE extra (id TEXT); SELECT * FROM absent");
  const last = (db: DatabaseSync) => db.exec("CREATE TABLE extra (id TEXT)");
  expect(() =>
    prepareStateSchema(database, "server", {
      existing: true,
      definition: { version: 3, migrations: { 2: first, 3: failing } },
    }),
  ).toThrow(/no such table: absent/);
  expect(read(database, "PRAGMA user_version")).toEqual({ user_version: 2 });
  expect(
    read(database, "SELECT name FROM sqlite_schema WHERE name = 'extra'"),
  ).toBeUndefined();
  prepareStateSchema(database, "server", {
    existing: true,
    definition: { version: 3, migrations: { 2: first, 3: last } },
  });
  expect(read(database, "PRAGMA user_version")).toEqual({ user_version: 3 });
});

it.each([0, 1])(
  "upgrades populated server schema %i with task references and history",
  (version) => {
    const path = fixture(
      "server",
      `${legacy("server")}
    PRAGMA user_version = ${version};
    INSERT INTO agents (id, name, owner_id) VALUES ('a', 'Agent', 42);
    INSERT INTO tasks (seq, id, agent_id, bot_id, chat_id, prompt, status, created_at, updated_at)
      VALUES (10, 't', 'a', 1, 42, 'queued', 'queued', 1, 1),
             (20, 'deleted', 'a', 1, 42, 'old', 'completed', 1, 1);
    DELETE FROM tasks WHERE id = 'deleted';
    INSERT INTO schedules (id, agent_id, name, prompt, cadence_kind, timezone, enabled, created_at, updated_at, webhook_token)
      VALUES ('s', 'a', 'Saved', 'Prompt', 'webhook', 'UTC', 1, 1, 1, 'saved-token');
    INSERT INTO schedule_runs (id, schedule_id, agent_id, scheduled_for, outcome, task_id, created_at)
      VALUES ('r', 's', 'a', 1, 'enqueued', 't', 1);
  `,
    );
    prepareStateSchema(path, "server", { existing: true });
    expect(
      read(path, "SELECT delivery_channel, webhook_token FROM schedules"),
    ).toEqual({
      delivery_channel: "telegram",
      webhook_token: "saved-token",
    });
    expect(read(path, "SELECT seq, id, status FROM tasks")).toEqual({
      seq: 10,
      id: "t",
      status: "queued",
    });
    expect(read(path, "SELECT task_id FROM schedule_runs")).toEqual({
      task_id: "t",
    });
    expect(
      read(path, "SELECT seq FROM sqlite_sequence WHERE name = 'tasks'"),
    ).toEqual({ seq: 20 });
    expect(read(path, "PRAGMA foreign_key_check")).toBeUndefined();
  },
);

it("upgrades subprocess v2 schedules and run history to the fresh v3 schema", () => {
  const kind = "server-process";
  const v2 = readFileSync(
    new URL("../scripts/state-schema/server-process-v2.sql", import.meta.url),
    "utf8",
  );
  const migrated = fixture(
    kind,
    `
    ${legacy(kind)}
    ${v2}
    PRAGMA application_id = 0x4e494d50;
    PRAGMA user_version = 2;
    INSERT INTO schedules (id, agent_id, name, prompt, cadence_kind, local_time,
      timezone, enabled, next_run_at, created_at, updated_at, delivery_channel)
      VALUES ('s', 'a', 'Saved', 'Prompt', 'daily', '09:00',
        'UTC', 1, 200, 1, 2, 'discord');
    INSERT INTO schedule_runs (id, schedule_id, agent_id, scheduled_for, outcome, created_at)
      VALUES ('r', 's', 'a', 100, 'missed', 110);
  `,
  );
  const fresh = fixture(kind);
  const schedule = read(migrated, "SELECT * FROM schedules");
  const run = read(migrated, "SELECT * FROM schedule_runs");
  for (const path of [migrated, fresh]) {
    prepareStateSchema(path, kind);
    expect(read(path, "PRAGMA user_version")).toEqual({ user_version: 26 });
    expect(read(path, "PRAGMA foreign_key_check")).toBeUndefined();
  }
  expect(read(migrated, "SELECT * FROM schedules")).toEqual({
    ...schedule,
    cron_expression: null,
  });
  expect(read(migrated, "SELECT * FROM schedule_runs")).toEqual(run);
  const ddl =
    "SELECT group_concat(sql, '\\n') AS ddl FROM (SELECT sql FROM sqlite_schema ORDER BY name)";
  expect(read(migrated, ddl)).toEqual(read(fresh, ddl));
});

it("migrates version 3 task history without changing execution identity or inferring delivery", () => {
  const kind = "server-process";
  const migration = (version: number) =>
    readFileSync(
      new URL(
        `../scripts/state-schema/server-process-v${version}.sql`,
        import.meta.url,
      ),
      "utf8",
    );
  const path = fixture(
    kind,
    `
    ${legacy(kind)}
    ${migration(2)}
    ${migration(3)}
    PRAGMA application_id = 0x4e494d50;
    PRAGMA user_version = 3;
    INSERT INTO tasks (id, agent_id, bot_id, chat_id, prompt, status, created_at,
      updated_at, host_task_id) VALUES ('t', 'a', 123, 42, 'saved', 'completed', 1, 2, 'host-t');
  `,
  );
  const previous = read(path, "SELECT * FROM tasks");
  prepareStateSchema(path, kind);
  expect(read(path, "PRAGMA user_version")).toEqual({ user_version: 26 });
  expect(read(path, "SELECT * FROM tasks")).toEqual({
    ...previous,
    execution_mode: "build",
    web_request_id: null,
    whatsapp_phone_number_id: null,
    whatsapp_owner_id: null,
    whatsapp_message_id: null,
    whatsapp_attachment: null,
    contact_id: null,
  });
  expect(read(path, "SELECT * FROM task_execution_details")).toBeUndefined();
  expect(read(path, "PRAGMA foreign_key_check")).toBeUndefined();
});

it("retires the memory switch in fresh and upgraded Server state while preserving saved notes", () => {
  const kind = "server-process";
  const version4 = [2, 3, 4]
    .map((version) =>
      readFileSync(
        new URL(
          `../scripts/state-schema/server-process-v${version}.sql`,
          import.meta.url,
        ),
        "utf8",
      ),
    )
    .join("\n");
  const existing = fixture(
    kind,
    `
    ${legacy(kind)}
    ${version4}
    PRAGMA application_id = 0x4e494d50;
    PRAGMA user_version = 4;
    INSERT INTO agents (id, name) VALUES ('a', 'Off'), ('b', 'Unset');
    INSERT INTO agent_memory_access (agent_id, enabled) VALUES ('a', 0);
    `,
  );
  const memory = fixture(
    "memory",
    `
    ${legacy("memory")}
    PRAGMA user_version = 1;
    INSERT INTO memories (id, title, content, tags, created_at, updated_at)
      VALUES ('m', 'Saved note', 'Details', '[]', 1, 1);
    `,
  );

  for (const path of [existing, fixture(kind)]) {
    prepareStateSchema(path, kind);
    prepareStateSchema(path, kind);
    expect(read(path, "PRAGMA user_version")).toEqual({ user_version: 26 });
    expect(
      read(
        path,
        "SELECT name FROM sqlite_schema WHERE name = 'agent_memory_access'",
      ),
    ).toBeUndefined();
    expect(read(path, "PRAGMA foreign_key_check")).toBeUndefined();
  }
  expect(read(existing, "SELECT name FROM agents WHERE id = 'a'")).toEqual({
    name: "Off",
  });
  expect(read(existing, "SELECT name FROM agents WHERE id = 'b'")).toEqual({
    name: "Unset",
  });
  prepareStateSchema(memory, "memory");
  expect(read(memory, "SELECT title, content FROM memories")).toEqual({
    title: "Saved note",
    content: "Details",
  });
});

it("adds an empty rule list to fresh and upgraded Server state while preserving instructions", () => {
  const kind = "server-process";
  const oldSchema = [1, 2, 3, 4, 5]
    .map((number) =>
      readFileSync(
        new URL(
          `../scripts/state-schema/server-process-v${number}.sql`,
          import.meta.url,
        ),
        "utf8",
      ),
    )
    .join("\n");
  const existing = fixture(
    kind,
    `${oldSchema}
    PRAGMA application_id = 0x4e494d50;
    PRAGMA user_version = 5;
    INSERT INTO agents (id, name, instructions) VALUES ('a', 'Agent A', 'Be brief');
  `,
  );
  for (const path of [existing, fixture(kind)]) {
    const registry = openAgentRegistry(path);
    try {
      if (path !== existing)
        registry.createPending({
          id: "a",
          name: "Agent A",
          instructions: "Be brief",
        });
      expect(read(path, "PRAGMA user_version")).toEqual({ user_version: 26 });
      expect(read(path, "PRAGMA foreign_key_check")).toBeUndefined();
      expect(registry.get("a")?.instructions).toBe("Be brief");
      expect(registry.rules.list(null)).toEqual([]);
      expect(registry.rules.list("a")).toEqual([]);
      const rule = registry.rules.save("a", { markdown: "Cite sources" });
      expect(registry.rules.list("a")).toEqual([rule]);
      expect(registry.taskInstructions("a")).toEqual({
        sharedRules: "",
        instructions: "Be brief",
        agentRules: "Cite sources",
        reference: "",
      });
    } finally {
      registry.close();
    }
  }
});

it("preserves MCP tools and review blocks while requiring a new shared credential after upgrade", () => {
  const version6 = [1, 2, 3, 4, 5, 6]
    .map((version) =>
      readFileSync(
        new URL(
          `../scripts/state-schema/server-process-v${version}.sql`,
          import.meta.url,
        ),
        "utf8",
      ),
    )
    .join("\n");
  const path = fixture(
    "server-process",
    `${version6}
    PRAGMA application_id = 0x4e494d50;
    PRAGMA user_version = 6;
    INSERT INTO mcp_definitions (id, label, endpoint, enabled, tools_json)
    VALUES ('github', 'GitHub', 'https://api.githubcopilot.com/mcp/', 1,
      '[{"name":"search","access":"read","inputSchema":{"type":"object"}}]'),
      ('docs', 'Docs', 'https://docs.example.test/mcp', 1, '[]');
    INSERT INTO mcp_tool_blocks (definition_id, tool_name) VALUES ('github', 'search');
    INSERT INTO mcp_grants (agent_id, definition_id, scope, secret_ref)
    VALUES ('a', 'github', 'scope-a', 'ref-a'), ('b', 'github', 'scope-b', 'ref-b'), ('a', 'docs', 'scope-docs', NULL);
  `,
  );
  prepareStateSchema(path, "server-process");
  prepareStateSchema(path, "server-process");
  expect(
    read(
      path,
      "SELECT tool_setup, tools_json, secret_ref, credential_required FROM mcp_definitions WHERE id = 'github'",
    ),
  ).toEqual({
    tool_setup: "manual",
    tools_json:
      '[{"name":"search","access":"read","inputSchema":{"type":"object"}}]',
    secret_ref: null,
    credential_required: 1,
  });
  expect(read(path, "SELECT tool_name FROM mcp_tool_blocks")).toEqual({
    tool_name: "search",
  });
  expect(
    read(
      path,
      "SELECT secret_ref, credential_required FROM mcp_definitions WHERE id = 'docs'",
    ),
  ).toEqual({
    secret_ref: null,
    credential_required: 0,
  });
  expect(
    read(
      path,
      "SELECT group_concat(ref) AS refs FROM (SELECT ref FROM mcp_retired_secrets ORDER BY ref)",
    ),
  ).toEqual({ refs: "ref-a,ref-b" });
  expect(read(path, "SELECT count(*) AS count FROM mcp_agent_access")).toEqual({
    count: 0,
  });
});

it("preserves version 8 HTTPS catalog state while adding local MCP settings", () => {
  const scripts = [
    ...[1, 2, 3, 4, 5, 6].map((version) => `server-process-v${version}.sql`),
    "mcp-tool-setup.sql",
    "mcp-shared-credentials.sql",
  ].map((file) =>
    readFileSync(
      new URL(`../scripts/state-schema/${file}`, import.meta.url),
      "utf8",
    ),
  );
  const path = fixture(
    "server-process",
    `
    ${scripts.join("\n")}
    PRAGMA application_id = 0x4e494d50;
    PRAGMA user_version = 8;
    INSERT INTO mcp_definitions (id, label, endpoint, enabled, tools_json, secret_ref)
    VALUES ('docs', 'Docs', 'https://docs.example.test/mcp', 1,
      '[{"name":"read","access":"read","inputSchema":{"type":"object"}}]', 'shared-credential');
    INSERT INTO mcp_agent_access (agent_id, definition_id, enabled, scope)
    VALUES ('agent', 'docs', 0, 'scope');
    INSERT INTO mcp_tool_blocks (definition_id, tool_name) VALUES ('docs', 'read');
  `,
  );
  prepareStateSchema(path, "server-process");
  expect(read(path, "PRAGMA user_version")).toEqual({ user_version: 26 });
  expect(
    read(
      path,
      "SELECT endpoint, secret_ref, local_json, tools_json FROM mcp_definitions",
    ),
  ).toEqual({
    endpoint: "https://docs.example.test/mcp",
    secret_ref: "shared-credential",
    local_json: null,
    tools_json:
      '[{"name":"read","access":"read","inputSchema":{"type":"object"}}]',
  });
  expect(read(path, "SELECT enabled, scope FROM mcp_agent_access")).toEqual({
    enabled: 0,
    scope: "scope",
  });
  expect(read(path, "SELECT tool_name FROM mcp_tool_blocks")).toEqual({
    tool_name: "read",
  });
});

it("migrates the previous subprocess schema while retaining existing installation state", () => {
  const path = fixture("server-process");
  prepareStateSchema(path, "server-process");
  const db = new DatabaseSync(path);
  db.exec(
    "ALTER TABLE mcp_definitions DROP COLUMN public_environment_json; DROP TABLE mcp_attempts; ALTER TABLE tool_invocations DROP COLUMN mcp_diagnostic_json; DROP TABLE git_credentials; ALTER TABLE agents DROP COLUMN global_listening; ALTER TABLE agents DROP COLUMN reference_text; ALTER TABLE agents DROP COLUMN contact_token_budget; ALTER TABLE agents DROP COLUMN contacts_token_budget; ALTER TABLE agents DROP COLUMN contact_retention_days; DROP INDEX agents_created_by_invocation; DROP INDEX agents_owner_user; ALTER TABLE agents DROP COLUMN owner_user_id; ALTER TABLE agents DROP COLUMN can_create_agents; ALTER TABLE agents DROP COLUMN created_by_agent_id; ALTER TABLE agents DROP COLUMN created_by_task_id; ALTER TABLE agents DROP COLUMN created_by_invocation_id; DROP TABLE contact_messages; ALTER TABLE contacts DROP COLUMN handoff_at; ALTER TABLE contacts DROP COLUMN handoff_reason; ALTER TABLE tasks DROP COLUMN contact_id; ALTER TABLE whatsapp_incoming_messages DROP COLUMN contact_id; PRAGMA user_version = 9;",
  );
  db.close();
  prepareStateSchema(path, "server-process");
  expect(read(path, "PRAGMA user_version")).toEqual({ user_version: 26 });
  expect(read(path, "SELECT count(*) AS count FROM git_credentials")).toEqual({
    count: 0,
  });
});

it("migrates version 10 to MCP history while preserving Git credentials and invocation outcomes", () => {
  const path = fixture("server-process");
  prepareStateSchema(path, "server-process");
  const db = new DatabaseSync(path);
  db.exec(`ALTER TABLE mcp_definitions DROP COLUMN public_environment_json; DROP TABLE mcp_attempts;
    ALTER TABLE tool_invocations DROP COLUMN mcp_diagnostic_json;
    INSERT INTO git_credentials (id, host, username, secret_ref) VALUES ('git', 'example.test', 'user', 'saved-ref');
    INSERT INTO tool_invocations (task_id, invocation_id, operation, arguments_json, result_json, created_at) VALUES ('task', 'invocation', 'write', '{}', '{"ok":true,"result":"saved"}', 1);
    ALTER TABLE agents DROP COLUMN global_listening; ALTER TABLE agents DROP COLUMN reference_text; ALTER TABLE agents DROP COLUMN contact_token_budget; ALTER TABLE agents DROP COLUMN contacts_token_budget; ALTER TABLE agents DROP COLUMN contact_retention_days; DROP INDEX agents_created_by_invocation; DROP INDEX agents_owner_user; ALTER TABLE agents DROP COLUMN owner_user_id; ALTER TABLE agents DROP COLUMN can_create_agents; ALTER TABLE agents DROP COLUMN created_by_agent_id; ALTER TABLE agents DROP COLUMN created_by_task_id; ALTER TABLE agents DROP COLUMN created_by_invocation_id; DROP TABLE contact_messages; ALTER TABLE contacts DROP COLUMN handoff_at; ALTER TABLE contacts DROP COLUMN handoff_reason; ALTER TABLE tasks DROP COLUMN contact_id; ALTER TABLE whatsapp_incoming_messages DROP COLUMN contact_id; PRAGMA user_version = 10;`);
  db.close();
  prepareStateSchema(path, "server-process");
  expect(read(path, "PRAGMA user_version")).toEqual({ user_version: 26 });
  expect(read(path, "SELECT secret_ref FROM git_credentials")).toEqual({
    secret_ref: "saved-ref",
  });
  expect(
    read(path, "SELECT result_json, mcp_diagnostic_json FROM tool_invocations"),
  ).toEqual({
    result_json: '{"ok":true,"result":"saved"}',
    mcp_diagnostic_json: null,
  });
  expect(read(path, "SELECT count(*) AS count FROM mcp_attempts")).toEqual({
    count: 0,
  });
});

it("migrates version 11 preserving MCP tools, access and private bindings", () => {
  const path = fixture("server-process");
  prepareStateSchema(path, "server-process");
  const db = new DatabaseSync(path);
  db.exec(`ALTER TABLE mcp_definitions DROP COLUMN public_environment_json;
    INSERT INTO mcp_definitions (id,label,endpoint,local_json,enabled,tools_json,secret_ref) VALUES ('mcp','Saved','','{"launcher":"pnpm","args":["example"]}',1,'[]','private-ref');
    INSERT INTO mcp_agent_access (agent_id,definition_id,enabled,scope) VALUES ('agent','mcp',0,'saved-scope');
    ALTER TABLE agents DROP COLUMN global_listening; ALTER TABLE agents DROP COLUMN reference_text; ALTER TABLE agents DROP COLUMN contact_token_budget; ALTER TABLE agents DROP COLUMN contacts_token_budget; ALTER TABLE agents DROP COLUMN contact_retention_days; DROP INDEX agents_created_by_invocation; DROP INDEX agents_owner_user; ALTER TABLE agents DROP COLUMN owner_user_id; ALTER TABLE agents DROP COLUMN can_create_agents; ALTER TABLE agents DROP COLUMN created_by_agent_id; ALTER TABLE agents DROP COLUMN created_by_task_id; ALTER TABLE agents DROP COLUMN created_by_invocation_id; DROP TABLE contact_messages; ALTER TABLE contacts DROP COLUMN handoff_at; ALTER TABLE contacts DROP COLUMN handoff_reason; ALTER TABLE tasks DROP COLUMN contact_id; ALTER TABLE whatsapp_incoming_messages DROP COLUMN contact_id; PRAGMA user_version = 11;`);
  db.close();
  prepareStateSchema(path, "server-process");
  prepareStateSchema(path, "server-process");
  expect(
    read(
      path,
      "SELECT public_environment_json, secret_ref, tools_json FROM mcp_definitions",
    ),
  ).toEqual({
    public_environment_json: "{}",
    secret_ref: "private-ref",
    tools_json: "[]",
  });
  expect(read(path, "SELECT enabled,scope FROM mcp_agent_access")).toEqual({
    enabled: 0,
    scope: "saved-scope",
  });
  expect(read(path, "PRAGMA user_version")).toEqual({ user_version: 26 });
});

it("upgrades version 12 to web chat without losing referenced tasks, indexes or sequence allocation", () => {
  const sql = [
    legacy("server-process"),
    ...[
      "server-process-v2",
      "server-process-v3",
      "server-process-v4",
      "server-process-v5",
      "server-process-v6",
      "mcp-tool-setup",
      "mcp-shared-credentials",
      "mcp-local",
      "git-credentials",
      "mcp-attempts",
    ].map((name) =>
      readFileSync(
        new URL(`../scripts/state-schema/${name}.sql`, import.meta.url),
        "utf8",
      ),
    ),
    "ALTER TABLE tool_invocations ADD COLUMN mcp_diagnostic_json TEXT;",
    readFileSync(
      new URL(
        "../scripts/state-schema/mcp-public-environment.sql",
        import.meta.url,
      ),
      "utf8",
    ),
    `PRAGMA application_id = 0x4e494d50; PRAGMA user_version = 12;
    INSERT INTO tasks(id,agent_id,bot_id,chat_id,prompt,status,created_at,updated_at) VALUES ('saved','a',1,2,'Retained message','completed',1,2);
    INSERT INTO task_execution_details(task_id,response_text,delivery) VALUES ('saved','Retained reply','delivered');
    UPDATE sqlite_sequence SET seq = 1000 WHERE name = 'tasks';`,
  ].join("\n");
  const path = fixture("server-process", sql);
  prepareStateSchema(path, "server-process");
  prepareStateSchema(path, "server-process");
  expect(read(path, "PRAGMA user_version")).toEqual({ user_version: 26 });
  expect(read(path, "PRAGMA foreign_key_check")).toBeUndefined();
  expect(read(path, "SELECT prompt, web_request_id FROM tasks")).toEqual({
    prompt: "Retained message",
    web_request_id: null,
  });
  expect(
    read(
      path,
      "SELECT task_id, response_text, delivery FROM task_execution_details",
    ),
  ).toEqual({
    task_id: "saved",
    response_text: "Retained reply",
    delivery: "delivered",
  });
  const db = new DatabaseSync(path);
  try {
    db.exec(
      `INSERT INTO tasks(id,agent_id,platform,web_request_id,prompt,status,created_at,updated_at) VALUES ('web','a','web','request','Web message','queued',3,3)`,
    );
    expect(db.prepare("SELECT seq FROM tasks WHERE id = 'web'").get()).toEqual({
      seq: 1001,
    });
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'tasks_usage'",
        )
        .get(),
    ).toBeTruthy();
    expect(() =>
      db.exec(
        `INSERT INTO tasks(id,agent_id,platform,web_request_id,prompt,status,created_at,updated_at) VALUES ('duplicate','a','web','request','duplicate','queued',3,3)`,
      ),
    ).toThrow();
    expect(() =>
      db.exec(
        `INSERT INTO tasks(id,agent_id,platform,prompt,status,created_at,updated_at) VALUES ('invalid','a','web','invalid','queued',3,3)`,
      ),
    ).toThrow();
  } finally {
    db.close();
  }
});

it("migrates version 13 web messages and schedules without losing results, notices, webhook secrets or sequence", () => {
  const names = [
    "server-process-v2",
    "server-process-v3",
    "server-process-v4",
    "server-process-v5",
    "server-process-v6",
    "mcp-tool-setup",
    "mcp-shared-credentials",
    "mcp-local",
    "git-credentials",
    "mcp-attempts",
  ];
  const load = (name: string) =>
    readFileSync(
      new URL(`../scripts/state-schema/${name}.sql`, import.meta.url),
      "utf8",
    );
  const path = fixture(
    "server-process",
    [
      legacy("server-process"),
      ...names.map(load),
      "ALTER TABLE tool_invocations ADD COLUMN mcp_diagnostic_json TEXT;",
      load("mcp-public-environment"),
      load("server-process-v13"),
      load("web-chat"),
      `PRAGMA application_id = 0x4e494d50; PRAGMA user_version = 13;
    INSERT INTO tasks(id,agent_id,platform,web_request_id,prompt,status,created_at,updated_at) VALUES ('web','a','web','saved-request','Saved web message','completed',1,2);
    INSERT INTO task_execution_details(task_id,response_text,delivery) VALUES ('web','Saved web reply','delivered');
    INSERT INTO task_chat_notices(id,task_id,text,created_at) VALUES ('notice','web','Saved notice',2);
    INSERT INTO schedules(id,agent_id,name,prompt,cadence_kind,timezone,delivery_channel,webhook_token,enabled,created_at,updated_at) VALUES ('hook','a','Hook','Saved prompt','webhook','UTC','discord','private-token',1,1,1);
    INSERT INTO tasks(id,agent_id,platform,discord_bot_id,discord_owner_id,discord_channel_id,prompt,status,created_at,updated_at,schedule_id,schedule_name,scheduled_for,schedule_trigger) VALUES ('scheduled','a','discord','11','22','33','Saved scheduled prompt','queued',2,2,'hook','Hook',2,'webhook');
    INSERT INTO schedule_runs(id,schedule_id,agent_id,scheduled_for,outcome,task_id,created_at) VALUES ('run','hook','a',2,'enqueued','scheduled',2);
    UPDATE sqlite_sequence SET seq = 1000 WHERE name = 'tasks';`,
    ].join("\n"),
  );
  prepareStateSchema(path, "server-process");
  prepareStateSchema(path, "server-process");
  expect(read(path, "PRAGMA user_version")).toEqual({ user_version: 26 });
  expect(read(path, "PRAGMA foreign_key_check")).toBeUndefined();
  expect(read(path, "PRAGMA integrity_check")).toEqual({
    integrity_check: "ok",
  });
  expect(
    read(path, "SELECT web_request_id,prompt FROM tasks WHERE id='web'"),
  ).toEqual({ web_request_id: "saved-request", prompt: "Saved web message" });
  expect(
    read(
      path,
      "SELECT response_text FROM task_execution_details WHERE task_id='web'",
    ),
  ).toEqual({ response_text: "Saved web reply" });
  expect(
    read(path, "SELECT text FROM task_chat_notices WHERE task_id='web'"),
  ).toEqual({ text: "Saved notice" });
  expect(
    read(
      path,
      "SELECT delivery_channel,webhook_token FROM schedules WHERE id='hook'",
    ),
  ).toEqual({ delivery_channel: "discord", webhook_token: "private-token" });
  expect(
    read(path, "SELECT task_id FROM schedule_runs WHERE id='run'"),
  ).toEqual({ task_id: "scheduled" });
  const db = new DatabaseSync(path);
  try {
    db.exec("UPDATE schedules SET delivery_channel='web' WHERE id='hook'");
    db.exec(
      "INSERT INTO tasks(id,agent_id,platform,prompt,status,created_at,updated_at,schedule_id,scheduled_for) VALUES ('new','a','web','Scheduled web prompt','queued',3,3,'hook',3)",
    );
    expect(db.prepare("SELECT seq FROM tasks WHERE id='new'").get()).toEqual({
      seq: 1001,
    });
    expect(() =>
      db.exec(
        "INSERT INTO tasks(id,agent_id,platform,web_request_id,prompt,status,created_at,updated_at) VALUES ('duplicate','a','web','saved-request','Duplicate','queued',3,3)",
      ),
    ).toThrow();
    expect(() =>
      db.exec(
        "INSERT INTO tasks(id,agent_id,platform,prompt,status,created_at,updated_at) VALUES ('invalid','a','web','Missing request','queued',3,3)",
      ),
    ).toThrow();
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='index' AND name IN ('tasks_usage','tasks_chat','tasks_web_request','tasks_schedule_occurrence','schedules_due','schedules_agent')",
        )
        .all(),
    ).toHaveLength(6);
  } finally {
    db.close();
  }
});

it("upgrades web chat files from version 14 transactionally while preserving messages and results", () => {
  const path = fixture("server-process");
  prepareStateSchema(path, "server-process");
  const db = new DatabaseSync(path);
  try {
    db.exec(`DROP TABLE web_chat_exports; DROP TABLE web_chat_files; DROP TABLE agent_execution_modes; ALTER TABLE tasks DROP COLUMN execution_mode; ALTER TABLE agents DROP COLUMN global_listening; ALTER TABLE agents DROP COLUMN reference_text; ALTER TABLE agents DROP COLUMN contact_token_budget; ALTER TABLE agents DROP COLUMN contacts_token_budget; ALTER TABLE agents DROP COLUMN contact_retention_days; DROP INDEX agents_created_by_invocation; DROP INDEX agents_owner_user; ALTER TABLE agents DROP COLUMN owner_user_id; ALTER TABLE agents DROP COLUMN can_create_agents; ALTER TABLE agents DROP COLUMN created_by_agent_id; ALTER TABLE agents DROP COLUMN created_by_task_id; ALTER TABLE agents DROP COLUMN created_by_invocation_id; DROP TABLE contact_messages; ALTER TABLE contacts DROP COLUMN handoff_at; ALTER TABLE contacts DROP COLUMN handoff_reason; ALTER TABLE tasks DROP COLUMN contact_id; ALTER TABLE whatsapp_incoming_messages DROP COLUMN contact_id; PRAGMA user_version = 14;
      INSERT INTO tasks(id,agent_id,platform,web_request_id,prompt,status,created_at,updated_at) VALUES ('saved-web','a','web','saved-request','Saved message','completed',1,2);
      INSERT INTO task_execution_details(task_id,response_text,delivery) VALUES ('saved-web','Saved result','delivered');`);
  } finally {
    db.close();
  }
  prepareStateSchema(path, "server-process");
  prepareStateSchema(path, "server-process");
  expect(read(path, "PRAGMA user_version")).toEqual({ user_version: 26 });
  expect(read(path, "SELECT prompt FROM tasks WHERE id='saved-web'")).toEqual({
    prompt: "Saved message",
  });
  expect(
    read(
      path,
      "SELECT response_text FROM task_execution_details WHERE task_id='saved-web'",
    ),
  ).toEqual({ response_text: "Saved result" });
  expect(read(path, "SELECT count(*) AS count FROM web_chat_files")).toEqual({
    count: 0,
  });
  expect(read(path, "PRAGMA foreign_key_check")).toBeUndefined();
});

it("upgrades version 15 Server tasks to Build without losing history and persists agent modes", () => {
  const path = fixture("server-process");
  prepareStateSchema(path, "server-process");
  const db = new DatabaseSync(path);
  try {
    db.exec(`ALTER TABLE tasks DROP COLUMN execution_mode;
      DROP TABLE agent_execution_modes;
      ALTER TABLE agents DROP COLUMN global_listening; ALTER TABLE agents DROP COLUMN reference_text; ALTER TABLE agents DROP COLUMN contact_token_budget; ALTER TABLE agents DROP COLUMN contacts_token_budget; ALTER TABLE agents DROP COLUMN contact_retention_days; DROP INDEX agents_created_by_invocation; DROP INDEX agents_owner_user; ALTER TABLE agents DROP COLUMN owner_user_id; ALTER TABLE agents DROP COLUMN can_create_agents; ALTER TABLE agents DROP COLUMN created_by_agent_id; ALTER TABLE agents DROP COLUMN created_by_task_id; ALTER TABLE agents DROP COLUMN created_by_invocation_id; DROP TABLE contact_messages; ALTER TABLE contacts DROP COLUMN handoff_at; ALTER TABLE contacts DROP COLUMN handoff_reason; ALTER TABLE tasks DROP COLUMN contact_id; ALTER TABLE whatsapp_incoming_messages DROP COLUMN contact_id;
      PRAGMA user_version = 15;
      INSERT INTO tasks(id,agent_id,platform,web_request_id,prompt,status,created_at,updated_at)
      VALUES ('old','a','web','request','Retained task','queued',1,1);`);
  } finally {
    db.close();
  }
  prepareStateSchema(path, "server-process");
  expect(
    read(path, "SELECT prompt, execution_mode FROM tasks WHERE id = 'old'"),
  ).toEqual({ prompt: "Retained task", execution_mode: "build" });
  const updated = new DatabaseSync(path);
  updated
    .prepare(
      "INSERT INTO agent_execution_modes(agent_id,mode) VALUES ('a','plan')",
    )
    .run();
  updated.close();
  prepareStateSchema(path, "server-process");
  expect(
    read(path, "SELECT mode FROM agent_execution_modes WHERE agent_id = 'a'"),
  ).toEqual({ mode: "plan" });
});

it("upgrades version 1 Host tasks transactionally and keeps the saved execution identity", () => {
  const path = fixture(
    "tasks",
    `${legacy("tasks")}
    PRAGMA user_version = 1;
    INSERT INTO tasks(id,prompt,agent_id,server_task_id,status,output) VALUES ('old','Retained task','a','server-task','completed','Retained answer');`,
  );
  prepareStateSchema(path, "tasks");
  prepareStateSchema(path, "tasks");
  expect(
    read(
      path,
      "SELECT prompt, agent_id, server_task_id, output, execution_mode FROM tasks",
    ),
  ).toEqual({
    prompt: "Retained task",
    agent_id: "a",
    server_task_id: "server-task",
    output: "Retained answer",
    execution_mode: "build",
  });
  expect(read(path, "SELECT contact_key FROM tasks")).toEqual({
    contact_key: null,
  });
  expect(read(path, "PRAGMA user_version")).toEqual({ user_version: 3 });
});

it("upgrades version 16 to WhatsApp channels while preserving tasks, schedules, notifications and sequence", () => {
  const load = (name: string) =>
    readFileSync(
      new URL(`../scripts/state-schema/${name}.sql`, import.meta.url),
      "utf8",
    );
  const path = fixture(
    "server-process",
    [
      legacy("server-process"),
      ...[
        "server-process-v2",
        "server-process-v3",
        "server-process-v4",
        "server-process-v5",
        "server-process-v6",
        "mcp-tool-setup",
        "mcp-shared-credentials",
        "mcp-local",
        "git-credentials",
        "mcp-attempts",
      ].map(load),
      "ALTER TABLE tool_invocations ADD COLUMN mcp_diagnostic_json TEXT;",
      load("mcp-public-environment"),
      load("server-process-v13"),
      load("server-process-v14"),
      load("web-chat"),
      load("web-chat-files"),
      load("execution-mode"),
      `PRAGMA application_id = 0x4e494d50; PRAGMA user_version = 16;
      INSERT INTO agents(id,name) VALUES ('a','Saved');
      INSERT INTO tasks(id,agent_id,platform,discord_bot_id,discord_owner_id,discord_channel_id,discord_message_id,prompt,status,created_at,updated_at,execution_mode)
        VALUES ('discord','a','discord','11','22','33','44','Saved prompt','completed',1,2,'plan');
      INSERT INTO task_execution_details(task_id,response_text,delivery) VALUES ('discord','Saved reply','delivered');
      INSERT INTO schedules(id,agent_id,name,prompt,cadence_kind,timezone,delivery_channel,webhook_token,enabled,created_at,updated_at)
        VALUES ('hook','a','Hook','Saved schedule','webhook','UTC','discord','private-token',1,1,1);
      INSERT INTO schedule_runs(id,schedule_id,agent_id,scheduled_for,outcome,task_id,created_at) VALUES ('run','hook','a',2,'enqueued','discord',2);
      INSERT INTO notifications(agent_id,request_id,channel,text_hash,status,created_at,updated_at) VALUES ('a','n','discord','h','delivered',1,1);
      UPDATE sqlite_sequence SET seq = 500 WHERE name = 'tasks';`,
    ].join("\n"),
  );
  expect(() => read(path, "SELECT whatsapp_owner_id FROM tasks")).toThrow();
  prepareStateSchema(path, "server-process");
  prepareStateSchema(path, "server-process");
  expect(read(path, "PRAGMA user_version")).toEqual({ user_version: 26 });
  expect(read(path, "PRAGMA foreign_key_check")).toBeUndefined();
  expect(read(path, "PRAGMA integrity_check")).toEqual({
    integrity_check: "ok",
  });
  expect(
    read(path, "SELECT prompt, execution_mode FROM tasks WHERE id='discord'"),
  ).toEqual({ prompt: "Saved prompt", execution_mode: "plan" });
  expect(
    read(path, "SELECT response_text FROM task_execution_details"),
  ).toEqual({ response_text: "Saved reply" });
  expect(
    read(path, "SELECT delivery_channel, webhook_token FROM schedules"),
  ).toEqual({ delivery_channel: "discord", webhook_token: "private-token" });
  expect(read(path, "SELECT task_id FROM schedule_runs")).toEqual({
    task_id: "discord",
  });
  expect(read(path, "SELECT channel FROM notifications")).toEqual({
    channel: "discord",
  });
  const upgraded = new DatabaseSync(path);
  try {
    upgraded.exec(`UPDATE schedules SET delivery_channel='whatsapp';
      INSERT INTO notifications(agent_id,request_id,channel,text_hash,status,created_at,updated_at) VALUES ('a','w','whatsapp','h','sending',1,1);
      INSERT INTO agent_whatsapp_connections(agent_id,phone_number_id,display_number,owner_id,credential_ref,verify_token) VALUES ('a','106540352242922','15550001111','5491155550100','file:whatsapp-x','token');
      INSERT INTO tasks(id,agent_id,platform,whatsapp_phone_number_id,whatsapp_owner_id,whatsapp_message_id,prompt,status,created_at,updated_at)
        VALUES ('wa','a','whatsapp','106540352242922','5491155550100','wamid.1','Hello','queued',3,3);`);
    expect(
      upgraded.prepare("SELECT seq FROM tasks WHERE id='wa'").get(),
    ).toEqual({ seq: 501 });
    expect(() =>
      upgraded.exec(
        "INSERT INTO tasks(id,agent_id,platform,whatsapp_phone_number_id,whatsapp_owner_id,whatsapp_message_id,prompt,status,created_at,updated_at) VALUES ('dup','a','whatsapp','106540352242922','5491155550100','wamid.1','Hello','queued',3,3)",
      ),
    ).toThrow();
    expect(() =>
      upgraded.exec(
        "INSERT INTO tasks(id,agent_id,platform,whatsapp_phone_number_id,prompt,status,created_at,updated_at) VALUES ('bad','a','whatsapp','1','Missing owner','queued',3,3)",
      ),
    ).toThrow();
    expect(() =>
      upgraded.exec(
        "INSERT INTO tasks(id,agent_id,platform,web_request_id,whatsapp_owner_id,prompt,status,created_at,updated_at) VALUES ('mixed','a','web','r','5491155550100','Mixed','queued',3,3)",
      ),
    ).toThrow();
    expect(
      upgraded
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='index' AND name IN ('tasks_chat','tasks_web_request','tasks_whatsapp_message','tasks_usage','schedules_due','schedules_agent')",
        )
        .all(),
    ).toHaveLength(6);
  } finally {
    upgraded.close();
  }
});

it("upgrades version 17 agents to personal agents without changing saved settings", () => {
  const path = fixture("server-process");
  prepareStateSchema(path, "server-process");
  const db = new DatabaseSync(path);
  try {
    db.exec(`ALTER TABLE agents DROP COLUMN global_listening; ALTER TABLE agents DROP COLUMN reference_text; ALTER TABLE agents DROP COLUMN contact_token_budget; ALTER TABLE agents DROP COLUMN contacts_token_budget; ALTER TABLE agents DROP COLUMN contact_retention_days; DROP INDEX agents_created_by_invocation; DROP INDEX agents_owner_user; ALTER TABLE agents DROP COLUMN owner_user_id; ALTER TABLE agents DROP COLUMN can_create_agents; ALTER TABLE agents DROP COLUMN created_by_agent_id; ALTER TABLE agents DROP COLUMN created_by_task_id; ALTER TABLE agents DROP COLUMN created_by_invocation_id; DROP TABLE contact_messages; ALTER TABLE contacts DROP COLUMN handoff_at; ALTER TABLE contacts DROP COLUMN handoff_reason; ALTER TABLE tasks DROP COLUMN contact_id; ALTER TABLE whatsapp_incoming_messages DROP COLUMN contact_id; PRAGMA user_version = 17;
      INSERT INTO agents (id, name, owner_id, instructions) VALUES ('saved', 'Saved', 42, 'Kept');`);
  } finally {
    db.close();
  }
  prepareStateSchema(path, "server-process");
  expect(read(path, "PRAGMA user_version")).toEqual({ user_version: 26 });
  expect(
    read(path, "SELECT owner_id, instructions, global_listening FROM agents"),
  ).toEqual({ owner_id: 42, instructions: "Kept", global_listening: 0 });
});

it("upgrades version 25 agents to panel ownership without changing saved settings", () => {
  const path = fixture("server-process");
  prepareStateSchema(path, "server-process");
  const db = new DatabaseSync(path);
  try {
    db.exec(`DROP INDEX agents_created_by_invocation; DROP INDEX agents_owner_user; ALTER TABLE agents DROP COLUMN owner_user_id; ALTER TABLE agents DROP COLUMN can_create_agents; ALTER TABLE agents DROP COLUMN created_by_agent_id; ALTER TABLE agents DROP COLUMN created_by_task_id; ALTER TABLE agents DROP COLUMN created_by_invocation_id; PRAGMA user_version = 25;
      INSERT INTO agents (id, name, owner_id, instructions, global_listening) VALUES ('saved', 'Saved', 42, 'Kept', 1);`);
  } finally {
    db.close();
  }
  prepareStateSchema(path, "server-process");
  expect(read(path, "PRAGMA user_version")).toEqual({ user_version: 26 });
  expect(
    read(
      path,
      "SELECT owner_id, instructions, global_listening, owner_user_id, can_create_agents, created_by_agent_id FROM agents",
    ),
  ).toEqual({
    owner_id: 42,
    instructions: "Kept",
    global_listening: 1,
    owner_user_id: null,
    can_create_agents: 0,
    created_by_agent_id: null,
  });
  const upgraded = new DatabaseSync(path);
  try {
    upgraded.exec(
      "INSERT INTO agents (id, name, instructions, created_by_task_id, created_by_invocation_id) VALUES ('child', 'Child', '', 't', 'i')",
    );
    // One tool invocation creates at most one agent.
    expect(() =>
      upgraded.exec(
        "INSERT INTO agents (id, name, instructions, created_by_task_id, created_by_invocation_id) VALUES ('again', 'Again', '', 't', 'i')",
      ),
    ).toThrow();
  } finally {
    upgraded.close();
  }
});
