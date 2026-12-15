import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { it, expect, vi } from "vitest";
import {
  createLocalProviders,
  localForm,
} from "../apps/server/src/providers/local-providers.js";
import {
  createOpenCodeReadApi,
  openCodeCredentialRevision,
} from "../apps/agent-host/src/opencode-api.js";
import { createOpenCodeModels } from "../apps/agent-host/src/opencode-models.js";
import { spawnOpenCode } from "../apps/agent-host/src/acp-client.js";
import { stopEngine } from "../apps/agent-host/src/stop-engine.js";

it.skipIf(process.env.NIMBOT_TEST_NATIVE_OPENCODE !== "1")(
  "routes a streamed chat through the saved local endpoint with real OpenCode",
  async ({ onTestFinished }) => {
    const dir = mkdtempSync(join(realpathSync(tmpdir()), "nimbot-local-"));
    const calls: string[] = [];
    const server = createServer(async (req, res) => {
      if (req.headers.authorization !== "Bearer fixture") {
        res.writeHead(401).end();
        return;
      }
      if (req.url === "/v1/models") {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ data: [{ id: "local-demo" }] }));
        return;
      }
      if (req.url !== "/v1/chat/completions") {
        res.writeHead(404).end();
        return;
      }
      let body = "";
      for await (const part of req) body += part;
      calls.push(JSON.parse(body).model);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      for (const choice of [
        {
          delta: { role: "assistant", content: "local reply" },
          finish_reason: null,
        },
        { delta: {}, finish_reason: "stop" },
      ]) {
        res.write(
          "data: " +
            JSON.stringify({
              id: "chatcmpl-demo",
              object: "chat.completion.chunk",
              created: 1740000000,
              model: "local-demo",
              choices: [{ index: 0, ...choice }],
            }) +
            "\n\n",
        );
      }
      res.end("data: [DONE]\n\n");
    });
    const api = createOpenCodeReadApi(dir);
    onTestFinished(async () => {
      await api.close();
      server.close();
      server.closeAllConnections();
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing port");
    for (const name of [
      "HOME",
      "XDG_DATA_HOME",
      "XDG_CONFIG_HOME",
      "XDG_CACHE_HOME",
      "XDG_STATE_HOME",
      "NIMBOT_SHARED_ENGINE_DIR",
    ])
      vi.stubEnv(name, dir);
    vi.stubEnv("OPENCODE_CONFIG_CONTENT", "{}");
    const local = createLocalProviders(dir, () => {});
    await local.connect(
      "local",
      localForm.parse({
        url: "http://127.0.0.1:" + address.port + "/v1",
        key: "fixture",
      }),
      true,
    );
    const models = createOpenCodeModels(
      api.request,
      openCodeCredentialRevision,
    );
    const target = { providerId: "local", modelId: "local-demo" };
    expect(await models.list()).toContainEqual(expect.objectContaining(target));
    expect((await models.check(target, true)).admission?.model).toEqual(target);
    const updates: unknown[] = [];
    const engine = spawnOpenCode(dir, {
      onUpdate: (_, update) => updates.push(update),
    });
    onTestFinished(() => stopEngine(engine.process));
    await engine.client.initialize();
    const session = await engine.client.newSession(dir);
    await engine.client.setModel(session, target.providerId, target.modelId);
    await engine.client.prompt(session, "Say hello");
    expect(calls).toContain(target.modelId);
    expect(JSON.stringify(updates)).toContain("local reply");
    local.remove("local");
    expect((await models.check(target, true)).state).toBe("model_unavailable");
  },
  45000,
);
