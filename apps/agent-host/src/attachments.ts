import { constants } from "node:fs";
import {
  link,
  mkdir,
  open,
  unlink,
  readdir,
  type FileHandle,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { BridgeTool } from "./tool-bridge.js";

export const ATTACHMENT_LIMIT = 10 * 1024 * 1024;
export const ATTACHMENT_OPERATION = "workspace.attach_file";
export const attachmentTaskId =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const filename = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,119}$/;

function directory(handle: FileHandle) {
  // Pin each directory in the Linux container while opening its children.
  return `/proc/self/fd/${handle.fd}`;
}

export function createAttachments(
  workspace: string,
  stateDirectory = workspace,
) {
  let selecting: Promise<unknown> = Promise.resolve();
  type Snapshot = {
    hostTaskId: string;
    name: string;
    bytes?: Buffer;
    timer: NodeJS.Timeout;
  };
  let snapshot: Snapshot | undefined;
  function discard(hostTaskId: string) {
    void acknowledge(hostTaskId).catch(() => {});
    if (snapshot?.hostTaskId !== hostTaskId) return;
    clearTimeout(snapshot.timer);
    snapshot = undefined;
  }

  async function within<T>(
    folder: "attachments" | "exports" | "web-exports",
    taskId: string,
    create: boolean,
    work: (path: string) => Promise<T>,
  ) {
    if (!attachmentTaskId.test(taskId)) throw new Error("Invalid task ID");
    const flags =
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
    const root = await open(
      folder === "web-exports" ? stateDirectory : workspace,
      flags,
    );
    try {
      const basePath = directory(root) + "/" + folder;
      if (create) await mkdir(basePath, { recursive: true });
      const base = await open(basePath, flags);
      try {
        const taskPath = directory(base) + "/" + taskId;
        if (create) await mkdir(taskPath, { recursive: true });
        const task = await open(taskPath, flags);
        try {
          return await work(directory(task));
        } finally {
          await task.close();
        }
      } finally {
        await base.close();
      }
    } finally {
      await root.close();
    }
  }

  async function list(
    hostTaskId: string,
  ): Promise<{ name: string; size: number }[]> {
    try {
      return await within("web-exports", hostTaskId, false, async (path) => {
        const files: { name: string; size: number }[] = [];
        for (const name of await readdir(path)) {
          if (!filename.test(name)) continue;
          const handle = await open(
            path + "/" + name,
            constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
          );
          try {
            const stat = await handle.stat();
            if (
              !stat.isFile() ||
              stat.nlink !== 1 ||
              stat.size > ATTACHMENT_LIMIT
            )
              throw new Error("Invalid attachment snapshot");
            files.push({ name, size: stat.size });
          } finally {
            await handle.close();
          }
        }
        if (
          files.length > 5 ||
          files.reduce((sum, file) => sum + file.size, 0) > 25 * 1024 * 1024
        )
          throw new Error("Attachment limits exceeded");
        return files.sort((a, b) => a.name.localeCompare(b.name));
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }
  async function read(hostTaskId: string, name: string) {
    if (!filename.test(name)) throw new Error("Invalid attachment name");
    const files = await list(hostTaskId);
    const metadata = files.find((file) => file.name === name);
    if (!metadata) return undefined;
    return within("web-exports", hostTaskId, false, async (path) => {
      const file = await open(
        path + "/" + name,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.nlink !== 1 || stat.size !== metadata.size)
          throw new Error("Invalid attachment snapshot");
        const bytes = Buffer.alloc(metadata.size + 1);
        let length = 0;
        while (length < bytes.length) {
          const { bytesRead } = await file.read(
            bytes,
            length,
            bytes.length - length,
            length,
          );
          if (!bytesRead) break;
          length += bytesRead;
        }
        if (length !== metadata.size)
          throw new Error("Attachment snapshot changed");
        return { name, bytes: bytes.subarray(0, length) };
      } finally {
        await file.close();
      }
    });
  }
  async function acknowledge(hostTaskId: string) {
    const files = await list(hostTaskId);
    if (!files.length) return;
    await within("web-exports", hostTaskId, false, async (path) => {
      for (const file of files)
        await unlink(path + "/" + file.name).catch((error) => {
          if (error.code !== "ENOENT") throw error;
        });
    });
  }

  const tool: BridgeTool = {
    operation: ATTACHMENT_OPERATION,
    name: "attach_file",
    description:
      "When the owner explicitly asks for files, select a file from this task's exports directory to return to the same chat after successful completion. Web tasks allow up to 5 files (10 MiB each, 25 MiB total); call once per file. Other chats allow one file.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", pattern: filename.source } },
      required: ["name"],
      additionalProperties: false,
    },
    async invoke(args, { context, signal }) {
      const { name } = args;
      if (
        typeof name !== "string" ||
        !filename.test(name) ||
        Object.keys(args).length !== 1
      )
        throw new Error("Invalid file name");
      const multiple = context.attachmentMode === "multiple";
      const files = multiple ? await list(context.hostTaskId) : [];
      const previous = files.find((file) => file.name === name);
      if (previous) return { staged: name, size: previous.size };
      if (files.length >= 5) throw new Error("At most 5 files may be selected");
      const bytes = await within(
        "exports",
        context.identity.serverTaskId,
        false,
        async (path) => {
          const file = await open(
            path + "/" + name,
            constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
          );
          try {
            const stat = await file.stat();
            if (
              !stat.isFile() ||
              stat.nlink !== 1 ||
              stat.size > ATTACHMENT_LIMIT
            )
              throw new Error("Invalid export file");
            const buffer = Buffer.alloc(stat.size + 1);
            let length = 0;
            while (length < buffer.length) {
              signal.throwIfAborted();
              const { bytesRead } = await file.read(
                buffer,
                length,
                buffer.length - length,
                length,
              );
              if (!bytesRead) break;
              length += bytesRead;
            }
            if (length !== stat.size)
              throw new Error("Export file changed while reading");
            return buffer.subarray(0, length);
          } finally {
            await file.close();
          }
        },
      );
      signal.throwIfAborted();
      if (multiple) {
        if (
          files.reduce((sum, file) => sum + file.size, bytes.length) >
          25 * 1024 * 1024
        )
          throw new Error("Selected files exceed 25 MiB");
        await within("web-exports", context.hostTaskId, true, async (path) => {
          const temporary = path + "/." + randomUUID() + ".part";
          try {
            const file = await open(temporary, "wx", 0o600);
            try {
              await file.writeFile(bytes);
              await file.sync();
            } finally {
              await file.close();
            }
            signal.throwIfAborted();
            await link(temporary, path + "/" + name);
          } finally {
            await unlink(temporary).catch(() => {});
          }
        });
        return { staged: name, size: bytes.length };
      }
      if (snapshot?.hostTaskId === context.hostTaskId)
        throw new Error("A document has already been selected");
      if (snapshot) discard(snapshot.hostTaskId);
      const timer = setTimeout(() => {
        if (snapshot?.hostTaskId === context.hostTaskId)
          snapshot.bytes = undefined;
      }, 600_000);
      timer.unref();
      snapshot = { hostTaskId: context.hostTaskId, name, bytes, timer };
      return { staged: name, size: bytes.length };
    },
  };

  const select = tool.invoke;
  tool.invoke = (args, context) => {
    const pending = selecting.then(() => select(args, context));
    selecting = pending.catch(() => {});
    return pending;
  };
  return {
    tool,
    list,
    read,
    acknowledge,
    discard,
    has: async (hostTaskId: string) =>
      snapshot?.hostTaskId === hostTaskId ||
      (await list(hostTaskId)).length > 0,
    consume(hostTaskId: string) {
      if (snapshot?.hostTaskId !== hostTaskId) return undefined;
      const { name, bytes } = snapshot;
      discard(hostTaskId);
      return bytes ? { name, bytes } : undefined;
    },
    async importFile(
      taskId: string,
      name: string,
      body: ReadableStream<Uint8Array>,
      expected: number,
      signal: AbortSignal,
      idempotent = false,
    ) {
      if (
        !filename.test(name) ||
        !Number.isSafeInteger(expected) ||
        expected < 0 ||
        expected > ATTACHMENT_LIMIT
      )
        throw new Error("Invalid attachment metadata");
      await within("attachments", taskId, true, async (path) => {
        const temp = path + "/" + randomUUID() + ".part";
        const reader = body.getReader();
        const cancel = () => {
          void reader.cancel().catch(() => {});
        };
        signal.addEventListener("abort", cancel, { once: true });
        try {
          const file = await open(temp, "wx", 0o600);
          try {
            let length = 0;
            while (true) {
              signal.throwIfAborted();
              const { value, done } = await reader.read();
              if (done) break;
              length += value.length;
              if (length > expected) throw new Error("Attachment too large");
              await file.writeFile(value);
            }
            if (length !== expected) throw new Error("Incomplete attachment");
            await file.sync();
          } finally {
            await file.close();
          }
          signal.throwIfAborted();
          await link(temp, path + "/" + name).catch(async (error) => {
            if (!idempotent || error.code !== "EEXIST") throw error;
            const existing = await open(
              path + "/" + name,
              constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
            );
            const incoming = await open(
              temp,
              constants.O_RDONLY | constants.O_NOFOLLOW,
            );
            try {
              const stat = await existing.stat();
              if (!stat.isFile() || stat.nlink !== 1 || stat.size !== expected)
                throw error;
              const left = Buffer.alloc(expected + 1);
              let length = 0;
              while (length < left.length) {
                const { bytesRead } = await existing.read(
                  left,
                  length,
                  left.length - length,
                  length,
                );
                if (!bytesRead) break;
                length += bytesRead;
              }
              if (
                length !== expected ||
                !left.subarray(0, length).equals(await incoming.readFile())
              )
                throw error;
            } finally {
              await existing.close();
              await incoming.close();
            }
          });
        } finally {
          signal.removeEventListener("abort", cancel);
          cancel();
          await unlink(temp).catch(() => {});
        }
      });
    },
  };
}
