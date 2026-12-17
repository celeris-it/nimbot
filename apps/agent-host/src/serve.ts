import { prepareStateSchema } from "../../../scripts/state-schema.mjs";
import { createAttachments } from "./attachments.js";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { mkdir, rm } from "node:fs/promises";
import { openTaskStore } from "./task-store.js";
import { createTaskRunner } from "./tasks.js";
import { createOpenCodeEngine, createSessionFile } from "./opencode-engine.js";
import { serve } from "@hono/node-server";
import { createHostApi, readHostConfig } from "./http.js";
import { log } from "./logger.js";
import { readTaskTimeoutMs } from "./task-timeout.js";
import {
  createOpenCodeReadApi,
  deleteOpenCodeSession,
  openCodeCredentialRevision,
} from "./opencode-api.js";
import { createOpenCodeModels } from "./opencode-models.js";
import { createOpenCodeChatGptQuota } from "./opencode-chatgpt-quota.js";
import { createOpenCodeUsage } from "./opencode-usage.js";
import { openMemoryStore } from "./memory-store.js";
import { createMcpCatalogToolDefinitions } from "./mcp-catalog-tools.js";
import { createMemoryTools } from "./memory-tools.js";
import { createPeerToolDefinitions } from "./peer-tools.js";
import { createAgentCreationToolDefinitions } from "./agent-creation-tools.js";
import { createScheduleToolDefinitions } from "./schedule-tools.js";
import { createContactToolDefinitions } from "./contact-tools.js";
import { readListenConfig } from "./listen-config.js";

try {
  const config = readHostConfig(process.env);
  const listener = readListenConfig(process.env);
  const stateDir =
    process.env.AGENT_STATE_DIR || "/home/node/.local/share/nimbot";
  await mkdir(stateDir, { recursive: true });
  const tasksPath = resolve(stateDir, "tasks.sqlite");
  const memoryPath = resolve(stateDir, "memory.sqlite");
  prepareStateSchema(tasksPath, "tasks");
  prepareStateSchema(memoryPath, "memory");
  const store = await openTaskStore(pathToFileURL(tasksPath).href);
  const memory = openMemoryStore(memoryPath);
  const attachments = createAttachments(config.workspace, stateDir);
  const openCode = createOpenCodeReadApi(config.workspace);
  const contactSessionPath = (contactKey: string) =>
    resolve(stateDir, "contact-sessions", `${contactKey}.json`);
  /** Deletes a contact's tasks, then its OpenCode session; false while it has an active task. */
  async function forgetContact(contactKey: string) {
    if (!(await store.deleteContact(contactKey))) return false;
    const path = contactSessionPath(contactKey);
    const sessionId = await createSessionFile(path).read();
    if (sessionId) await deleteOpenCodeSession(openCode.request, sessionId);
    await rm(path, { force: true });
    return true;
  }
  const usage = createOpenCodeUsage(openCode.request);
  for (const { id, baseline } of await store.unfinishedUsage())
    await store.recordUsage(id, await usage.finish(baseline, true));
  const models = createOpenCodeModels(
    openCode.request,
    openCodeCredentialRevision,
    createOpenCodeChatGptQuota(process.env.NIMBOT_SHARED_ENGINE_DIR),
  );
  const runner = createTaskRunner(
    store,
    createOpenCodeEngine(
      config.workspace,
      createSessionFile(resolve(stateDir, "engine-session.json")),
      undefined,
      [
        ...createMemoryTools(memory),
        ...createMcpCatalogToolDefinitions(),
        ...createPeerToolDefinitions(),
        ...createAgentCreationToolDefinitions(),
        ...createScheduleToolDefinitions(),
        ...createContactToolDefinitions(),
        attachments.tool,
      ],
      { usage, hasCost: models.hasCost },
      (contactKey) => createSessionFile(contactSessionPath(contactKey)),
    ),
    readTaskTimeoutMs(process.env),
    undefined,
    undefined,
    attachments.discard,
  );
  const app = createHostApi(
    config,
    runner,
    undefined,
    memory,
    attachments,
    models,
    forgetContact,
  );
  const server = serve({ fetch: app.fetch, ...listener });
  server.once("listening", () => {
    const address = server.address();
    if (address && typeof address !== "string") {
      log.info("host.listening", {
        hostname: listener.hostname,
        port: address.port,
      });
      process.send?.({ type: "host.ready", port: address.port }, () => {});
    }
  });
  server.on("error", () => {
    log.error("host.http_start_failed");
    process.exitCode = 1;
    void stop();
  });
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    server.close();
    if ("closeIdleConnections" in server) server.closeIdleConnections();
    try {
      try {
        await runner.close();
      } finally {
        await openCode.close();
        memory.close();
      }
    } catch {
      log.error("host.shutdown_finalize_failed");
      process.exitCode = 1;
    } finally {
      store.close();
      if (process.connected) process.disconnect?.();
    }
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  // The IPC channel belongs to the Server, not to engine or model code.
  if (process.send) {
    process.once("disconnect", () => void stop());
    if (!process.connected) void stop();
  }
} catch (error) {
  log.error("host.init_failed", {
    hint:
      error instanceof Error && /^(tasks|memory)\.sqlite:/.test(error.message)
        ? error.message
        : "Check AGENT_HOST_TOKEN, AGENT_HOST_BIND_ADDRESS, AGENT_HOST_PORT, TASK_TIMEOUT_SECONDS and writable state storage.",
  });
  process.exitCode = 1;
}
