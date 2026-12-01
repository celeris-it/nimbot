import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { prepareStateSchema } from "../../../../scripts/state-schema.mjs";
import { openGitCredentials } from "../git/git-credentials.js";
import * as gitEnvironment from "../git/git-environment.js";
import { createMcpLocalRuntime } from "./mcp-local.js";

const fixture = `
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  let result;
  if (method === "initialize") {
    result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "git-fixture", version: "1" } };
  } else {
    const git = spawnSync("git", ["credential", "fill"], {
      input: "protocol=https\\nhost=github.com\\n\\n",
      encoding: "utf8",
    });
    result = { content: [{ type: "text", text: JSON.stringify({
      credential: git.stdout, status: git.status, environment: process.env,
    }) }] };
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
}
`;

it.each(["npx", "pnpm", "uvx"] as const)(
  "uses current shared HTTPS Git credentials inside a running %s integration",
  async (launcher) => {
    const dir = await mkdtemp(join(tmpdir(), "nimbot-mcp-git 'quoted'-"));
    const bin = join(dir, "bin");
    await mkdir(bin);
    await writeFile(join(bin, "fixture.mjs"), fixture);
    await writeFile(
      join(bin, launcher),
      '#!/bin/sh\nexec node "$(dirname "$0")/fixture.mjs" "$@"\n',
      { mode: 0o700 },
    );
    const helper = join(dir, "git-helper.mjs");
    const entrypoint = join(dir, "mcp-stdio.mjs");
    for (const [name, target] of [
      ["git-credential-helper", helper],
      ["mcp-stdio", entrypoint],
    ]) {
      await writeFile(
        target!,
        stripTypeScriptTypes(
          await readFile(
            fileURLToPath(
              new URL(`../../../agent-host/src/${name}.ts`, import.meta.url),
            ),
            "utf8",
          ),
        ),
      );
    }
    const environmentForGit = gitEnvironment.gitCredentialEnvironment;
    const configure = vi
      .spyOn(gitEnvironment, "gitCredentialEnvironment")
      .mockImplementation((state) => environmentForGit(state, helper));
    const database = join(dir, "server.sqlite");
    prepareStateSchema(database, "server-process");
    const credentials = openGitCredentials(database, join(dir, "git-secrets"));
    const runtime = createMcpLocalRuntime(
      dir,
      [bin, process.env.PATH].join(delimiter),
      entrypoint,
    );
    vi.stubEnv("NIMBOT_TEST_SERVER_SECRET", "server-only-secret");
    const connection = runtime.connect(
      {
        id: "12345678-1234-1234-1234-123456789012",
        launcher,
        args: ["fixture"],
      },
      {
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_COUNT: "0",
        GIT_CONFIG_KEY_0: "unused.override",
        GIT_CONFIG_VALUE_0: "unused",
        GIT_TERMINAL_PROMPT: "1",
      },
      { timeoutMs: 10_000, persistent: true, allowed: () => true },
    );
    try {
      await connection.initialize();
      async function query() {
        const result = await connection.client.callTool({ name: "check" });
        const content = result.content as { text: string }[];
        return JSON.parse(content[0]!.text) as {
          credential: string;
          status: number;
          environment: Record<string, string>;
        };
      }
      expect(await query()).toMatchObject({ status: 128, credential: "" });
      let saved = credentials.create({
        host: "github.com",
        username: "fixture-user",
        token: "fixture-git-token",
        enabled: true,
      });
      const first = await query();
      expect(first.status).toBe(0);
      expect(first.credential).toContain("username=fixture-user\n");
      expect(first.credential).toContain("password=fixture-git-token\n");
      expect(first.environment.GIT_TERMINAL_PROMPT).toBe("0");
      expect(first.environment.GIT_CONFIG_KEY_0).toBe("credential.helper");
      expect(JSON.stringify(first.environment)).not.toContain(
        "fixture-git-token",
      );
      expect(first.environment).not.toHaveProperty("NIMBOT_TEST_SERVER_SECRET");
      expect(first.environment.HOME).toBe(
        join(
          dir,
          "mcp-runtime",
          "integrations",
          "12345678-1234-1234-1234-123456789012",
          "home",
        ),
      );
      saved = credentials.update(saved.id, {
        revision: saved.revision,
        token: "replacement-git-token",
      })!;
      expect((await query()).credential).toContain(
        "password=replacement-git-token\n",
      );
      credentials.update(saved.id, {
        revision: saved.revision,
        enabled: false,
      });
      expect(await query()).toMatchObject({ status: 128, credential: "" });
      expect(JSON.stringify(connection.diagnostic)).not.toMatch(
        /fixture-git-token|replacement-git-token|server-only-secret/,
      );
    } finally {
      await runtime.close();
      credentials.close();
      configure.mockRestore();
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
