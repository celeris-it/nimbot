import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, mkdir, open, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { TaskStore, ChatFile } from "../tasks/task-queue.js";
import type { AgentHostConfig } from "../host/agent-host.js";
import {
  attachmentName,
  ATTACHMENT_LIMIT,
} from "../telegram/telegram-attachments.js";

export const CHAT_FILE_COUNT = 5;
export const CHAT_FILE_TOTAL = 25 * 1024 * 1024;
const uuid = z.uuid();
const hostFiles = z
  .array(
    z.strictObject({
      name: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,119}$/),
      size: z.number().int().min(0).max(ATTACHMENT_LIMIT),
    }),
  )
  .min(1)
  .max(CHAT_FILE_COUNT)
  .refine(
    (files) =>
      new Set(files.map((file) => file.name)).size === files.length &&
      files.reduce((n, file) => n + file.size, 0) <= CHAT_FILE_TOTAL,
  );
export class ChatFileError extends Error {
  constructor(
    readonly code:
      "chat_files_invalid" | "chat_file_too_large" | "chat_file_missing",
  ) {
    super(code);
  }
}

export function createWebChatFiles(store: TaskStore, stateDir: string) {
  // Lives in the agent data directory, so backup and explicit data deletion include it.
  function folder(agentId: string) {
    if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(agentId))
      throw new ChatFileError("chat_files_invalid");
    return join(stateDir, "agents", agentId, "chat-files");
  }
  async function write(
    agentId: string,
    id: string,
    body: ReadableStream<Uint8Array>,
    signal?: AbortSignal,
    expected?: number,
  ) {
    uuid.parse(id);
    const directory = folder(agentId);
    await mkdir(directory, { recursive: true });
    const temp = join(directory, `${id}.part`);
    const reader = body.getReader();
    const cancel = () => {
      void reader.cancel().catch(() => {});
    };
    signal?.addEventListener("abort", cancel, { once: true });
    let size = 0;
    try {
      const file = await open(temp, "wx", 0o600);
      try {
        for (;;) {
          signal?.throwIfAborted();
          const { value, done } = await reader.read();
          signal?.throwIfAborted();
          if (done) break;
          size += value.length;
          if (size > ATTACHMENT_LIMIT)
            throw new ChatFileError("chat_file_too_large");
          await file.writeFile(value);
        }
        if (expected !== undefined && size !== expected)
          throw new ChatFileError("chat_files_invalid");
        await file.sync();
      } finally {
        await file.close();
      }
      signal?.throwIfAborted();
      await link(temp, join(directory, id));
      return size;
    } finally {
      signal?.removeEventListener("abort", cancel);
      cancel();
      await unlink(temp).catch(() => {});
    }
  }
  async function bytes(file: ChatFile) {
    const handle = await open(
      join(folder(file.agentId), uuid.parse(file.id)),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await handle.stat();
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.size !== file.size ||
        stat.size > ATTACHMENT_LIMIT
      )
        throw new ChatFileError("chat_file_missing");
      const data = Buffer.alloc(file.size + 1);
      let length = 0;
      while (length < data.length) {
        const { bytesRead } = await handle.read(
          data,
          length,
          data.length - length,
          length,
        );
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length !== file.size) throw new ChatFileError("chat_file_missing");
      return data.subarray(0, length);
    } finally {
      await handle.close();
    }
  }
  const collecting = new Map<string, Promise<void>>();
  const service = {
    async upload(
      agentId: string,
      name: string,
      body: ReadableStream<Uint8Array>,
      signal?: AbortSignal,
      expected?: number,
    ) {
      await service.cleanup();
      const id = randomUUID();
      const size = await write(agentId, id, body, signal, expected);
      try {
        store.addChatFile({
          id,
          agentId,
          direction: "input",
          name: attachmentName(name),
          size,
        });
      } catch (error) {
        await unlink(join(folder(agentId), id)).catch(() => {});
        throw error;
      }
      return { id, name: attachmentName(name), size };
    },
    async download(agentId: string, id: string) {
      const file = store.getChatFile(agentId, id);
      const task = file?.taskId ? store.getTask(file.taskId) : undefined;
      if (
        !file ||
        !task ||
        task.agentId !== agentId ||
        (file.direction === "output" && task.status !== "completed")
      )
        throw new ChatFileError("chat_file_missing");
      try {
        return { ...file, bytes: await bytes(file) };
      } catch {
        throw new ChatFileError("chat_file_missing");
      }
    },
    list(agentId: string, taskId: string) {
      return store
        .chatFiles(agentId, taskId)
        .map(({ id, name, size, direction }) => ({
          id,
          name,
          size,
          direction,
          url: `/api/agents/${encodeURIComponent(agentId)}/chat/files/${id}`,
        }));
    },
    async cleanup(now = Date.now()) {
      for (const file of store.expiredChatFiles(now - 86_400_000)) {
        // Recheck the association immediately before unlinking; no await in between.
        if (store.getChatFile(file.agentId, file.id)?.taskId !== null) continue;
        store.removeChatUpload(file.id);
        await unlink(join(folder(file.agentId), file.id)).catch(() => {});
      }
    },
    forHost(
      agentId: string,
      host: AgentHostConfig,
      request: typeof fetch = fetch,
    ) {
      async function call(path: string, options: RequestInit = {}) {
        const response = await request(`${host.url}${path}`, {
          ...options,
          headers: {
            ...options.headers,
            Authorization: `Bearer ${host.token}`,
          },
          signal: options.signal ?? AbortSignal.timeout(60_000),
          redirect: "error",
        });
        if (!response.ok) {
          void response.body?.cancel().catch(() => {});
          throw new Error("Agent Host attachment unavailable");
        }
        return response;
      }
      async function collect(taskId: string) {
        const task = store.getTask(taskId);
        const hostId = store.getHostTaskId(agentId, taskId);
        if (
          !task ||
          task.agentId !== agentId ||
          task.origin.platform !== "web" ||
          task.scheduleId ||
          task.status !== "completed" ||
          !hostId
        )
          return;
        const base = `/tasks/${hostId}/attachments`;
        const existing = store
          .chatFiles(agentId, taskId)
          .filter((file) => file.direction === "output");
        if (!existing.length) {
          const response = await call(base);
          const files = hostFiles.parse(await response.json());
          const saved: {
            id: string;
            agentId: string;
            taskId: string;
            name: string;
            size: number;
          }[] = [];
          try {
            for (const file of files) {
              const id = randomUUID();
              const result = await call(
                `${base}/${encodeURIComponent(file.name)}`,
              );
              if (!result.body) throw new Error("Missing attachment body");
              await write(agentId, id, result.body, undefined, file.size);
              saved.push({ id, agentId, taskId, ...file });
            }
            store.commitChatOutputs(saved);
          } catch (error) {
            await Promise.all(
              saved.map((file) =>
                unlink(join(folder(agentId), file.id)).catch(() => {}),
              ),
            );
            throw error;
          }
        }
        await call(base, { method: "DELETE" });
        store.acknowledgeWebExports(taskId);
      }
      function receive(taskId: string) {
        const current = collecting.get(taskId);
        if (current) return current;
        const pending = collect(taskId).finally(() =>
          collecting.delete(taskId),
        );
        collecting.set(taskId, pending);
        return pending;
      }
      return {
        async saveInputs(
          taskId: string,
          signal: AbortSignal,
          canTransfer: () => boolean,
        ) {
          const names = new Set<string>();
          const paths: string[] = [];
          for (const file of store
            .chatFiles(agentId, taskId)
            .filter((file) => file.direction === "input")) {
            let name = file.name;
            for (let suffix = 2; names.has(name); suffix++) {
              const dot = file.name.lastIndexOf(".");
              const ext = dot > 0 ? file.name.slice(dot).slice(-20) : "";
              const stem = dot > 0 ? file.name.slice(0, dot) : file.name;
              name = `${stem.slice(0, 90)}_${suffix}${ext}`;
            }
            names.add(name);
            signal.throwIfAborted();
            if (!canTransfer()) throw new Error("Chat unavailable");
            await call(`/attachments/${taskId}/${encodeURIComponent(name)}`, {
              method: "PUT",
              headers: {
                "Content-Type": "application/octet-stream",
                "X-Attachment-Size": String(file.size),
                "X-Attachment-Idempotent": "true",
              },
              body: await bytes(file),
              signal,
            });
            paths.push(`attachments/${taskId}/${name}`);
          }
          signal.throwIfAborted();
          if (!canTransfer()) throw new Error("Chat unavailable");
          return paths;
        },
        receive,
        async recover() {
          for (const id of store.pendingWebExports(agentId))
            await receive(id).catch(() => {});
        },
      };
    },
    // Remove abandoned partial uploads after a process restart, without touching live uploads.
    async cleanupPartials(agentId: string, before: number) {
      for (const entry of await readdir(folder(agentId)).catch(() => [])) {
        if (!/^[a-f0-9-]{36}\.part$/.test(entry)) continue;
        const handle = await open(
          join(folder(agentId), entry),
          constants.O_RDONLY | constants.O_NOFOLLOW,
        ).catch(() => undefined);
        if (!handle) continue;
        try {
          if ((await handle.stat()).mtimeMs < before)
            await unlink(join(folder(agentId), entry));
        } finally {
          await handle.close();
        }
      }
    },
  };
  return service;
}
