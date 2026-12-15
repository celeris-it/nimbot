import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { it, expect, vi } from "vitest";
import {
  openCodeEnvironment,
  openCodeCredentialRevision,
} from "./opencode-api.js";
import { createOpenCodeModels } from "./opencode-models.js";

it("merges local providers with permissions and retires disconnected models", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "local-engine-"));
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
  vi.stubEnv("NIMBOT_SHARED_ENGINE_DIR", dir);
  vi.stubEnv("OPENCODE_CONFIG_CONTENT", '{"permissions":[{"effect":"deny"}]}');
  const entry = {
    url: "http://localhost:11434/v1",
    key: "token",
    models: ["demo"],
  };
  function update(connected: boolean) {
    writeFileSync(
      join(dir, "local-providers.json"),
      JSON.stringify({
        revision: randomUUID(),
        connections: { ollama: connected ? entry : null, local: entry },
      }),
    );
  }
  update(true);
  const revision = openCodeCredentialRevision();
  expect(
    JSON.parse(openCodeEnvironment().OPENCODE_CONFIG_CONTENT!),
  ).toMatchObject({
    permissions: [{ effect: "deny" }],
    providers: {
      ollama: { settings: { baseURL: entry.url, apiKey: entry.key } },
      local: { models: { demo: { name: "demo" } } },
    },
  });
  const models = createOpenCodeModels(async (path) => ({
    data:
      path === "/api/model"
        ? [
            {
              id: "demo",
              name: "Demo",
              providerID: "ollama",
              enabled: true,
              capabilities: { tools: true, input: ["text"] },
            },
            { id: "cloud", name: "Cloud", providerID: "openai", enabled: true },
          ]
        : [],
  }));
  expect(await models.list()).toMatchObject([
    { localCapabilities: { tools: true, vision: false } },
    { providerId: "openai" },
  ]);
  const selected = { providerId: "ollama", modelId: "demo" };
  expect(await models.hasCost(selected)).toBe(false);
  update(false);
  expect(openCodeCredentialRevision()).not.toBe(revision);
  expect(await models.list()).toMatchObject([{ providerId: "openai" }]);
  expect((await models.check(selected, true)).state).toBe("model_unavailable");
});
