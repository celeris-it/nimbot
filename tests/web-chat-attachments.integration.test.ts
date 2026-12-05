import { setTimeout as delay } from "node:timers/promises";
import type { Engine } from "../apps/agent-host/src/engine.js";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import {
  createAttachments,
  ATTACHMENT_OPERATION,
} from "../apps/agent-host/src/attachments.js";
import { createHostApi } from "../apps/agent-host/src/http.js";
import { openTaskStore as openHostStore } from "../apps/agent-host/src/task-store.js";
import { createTaskRunner } from "../apps/agent-host/src/tasks.js";
import { createHostTasks } from "../apps/server/src/host/host-tasks.js";
import { createBotTasks } from "../apps/server/src/tasks/bot-tasks.js";
import { openTaskStore } from "../apps/server/src/tasks/task-queue.js";
import { createWebChatFiles } from "../apps/server/src/chat/web-chat-files.js";

// Host attachment traversal uses pinned Linux /proc file descriptors, as in production.
it.runIf(process.platform === "linux")(
  "round-trips multiple web attachments through the real Host API without a bot",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "nimbot-web-attachments-"));
    const workspace = join(dir, "workspace");
    await mkdir(workspace);
    const store = openTaskStore(join(dir, "server.sqlite"));
    const hostStore = await openHostStore(
      pathToFileURL(join(dir, "tasks.sqlite")).href,
    );
    const host = { url: "http://host", token: "a".repeat(64) };
    const attachments = createAttachments(workspace, dir);
    const run = vi.fn<Engine["run"]>(
      async (_prompt, onText, _progress, _approval, context) => {
        if (!context?.identity || !context.tools)
          throw new Error("Missing task context");
        expect(context.attachmentMode).toBe("multiple");
        expect(
          await readFile(
            join(
              workspace,
              "attachments",
              context.identity.serverTaskId,
              "one.txt",
            ),
            "utf8",
          ),
        ).toBe("one");
        expect(
          await readFile(
            join(
              workspace,
              "attachments",
              context.identity.serverTaskId,
              "two.txt",
            ),
            "utf8",
          ),
        ).toBe("two");
        const exports = join(
          workspace,
          "exports",
          context.identity.serverTaskId,
        );
        await mkdir(exports, { recursive: true });
        for (const name of ["result.txt", "second.part"]) {
          await writeFile(join(exports, name), name);
          const invocation = {
            context: {
              ...context,
              identity: context.identity,
              tools: context.tools,
            },
            signal: new AbortController().signal,
            invocationId: randomUUID(),
          };
          await attachments.tool.invoke({ name }, invocation);
          await attachments.tool.invoke({ name }, invocation);
          // The returned snapshot survives changes to the agent's export file.
          await writeFile(join(exports, name), "changed");
        }
        onText("Both files are ready.");
        return "end_turn";
      },
    );
    const runner = createTaskRunner(
      hostStore,
      { run, async stop() {} },
      5000,
      undefined,
      undefined,
      attachments.discard,
    );
    const api = createHostApi(
      { ...host, workspace },
      runner,
      undefined,
      undefined,
      attachments,
    );
    const request: typeof fetch = (url, options) =>
      Promise.resolve(api.request(new Request(String(url), options)));
    const files = createWebChatFiles(store, dir);
    const service = createBotTasks({
      store,
      agentId: "a",
      ownerId: () => 0,
      webAvailable: () => true,
      webFiles: files.forHost("a", host, request),
      run: createHostTasks(host, request, () => delay(1), 5000),
    });
    try {
      const first = await files.upload(
        "a",
        "one.txt",
        new Response("one").body!,
      );
      const second = await files.upload(
        "a",
        "two.txt",
        new Response("two").body!,
      );
      const saved = service.submitWeb("Return two files", randomUUID(), [
        first.id,
        second.id,
      ]);
      await service.idle();
      expect(store.getTask(saved.id)?.status).toBe("completed");
      expect(run).toHaveBeenCalledOnce();
      const output = files
        .list("a", saved.id)
        .filter((file) => file.direction === "output");
      expect(output.map((file) => file.name)).toEqual([
        "result.txt",
        "second.part",
      ]);
      expect((await files.download("a", output[0]!.id)).bytes.toString()).toBe(
        "result.txt",
      );
      expect(store.pendingWebExports("a")).toEqual([]);
      expect(
        await attachments.list(store.getHostTaskId("a", saved.id)!),
      ).toEqual([]);
    } finally {
      await service.close();
      await runner.close();
      await hostStore.close();
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it.runIf(process.platform === "linux")(
  "retains selected web snapshots across Host restarts and enforces batch limits",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "nimbot-web-snapshot-"));
    try {
      const attachments = createAttachments(dir);
      const serverTaskId = randomUUID();
      const hostTaskId = randomUUID();
      const exports = join(dir, "exports", serverTaskId);
      await mkdir(exports, { recursive: true });
      const context = {
        hostTaskId,
        attachmentMode: "multiple" as const,
        identity: { agentId: "a", serverTaskId },
        tools: {
          token: "a".repeat(64),
          operations: [ATTACHMENT_OPERATION],
          expiresAt: Date.now() + 60_000,
        },
      };
      for (let i = 0; i < 6; i++)
        await writeFile(join(exports, `${i}.txt`), "data");
      const invocation = {
        context,
        invocationId: randomUUID(),
        signal: new AbortController().signal,
      };
      for (let i = 0; i < 5; i++)
        await attachments.tool.invoke({ name: `${i}.txt` }, invocation);
      await expect(
        attachments.tool.invoke({ name: "5.txt" }, invocation),
      ).rejects.toThrow("5 files");
      const reopened = createAttachments(dir);
      expect(await reopened.has(hostTaskId)).toBe(true);
      expect(await reopened.list(hostTaskId)).toHaveLength(5);
      expect((await reopened.read(hostTaskId, "0.txt"))?.bytes.toString()).toBe(
        "data",
      );
      await reopened.acknowledge(hostTaskId);
      await reopened.acknowledge(hostTaskId);
      expect(await reopened.has(hostTaskId)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
