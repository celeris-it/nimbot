import { ChatFileError } from "./web-chat-files.js";
import { ATTACHMENT_LIMIT } from "../telegram/telegram-attachments.js";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { panelError } from "../panel/panel-errors.js";
import type { createWebChat } from "./web-chat.js";

const message = z
  .strictObject({
    text: z.string().max(16_000),
    requestId: z.string().uuid(),
    files: z.array(z.uuid()).max(5).default([]),
  })
  .refine((value) => !!value.text.trim() || !!value.files.length);
const cursor = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .refine(Number.isSafeInteger)
  .optional();

export function createChatPanel(
  chat: ReturnType<typeof createWebChat>,
  exists: (id: string) => boolean,
  /** Whether the signed-in account may see the agent; route guards cover agent paths. */
  visible: (c: Context, id: string) => boolean = () => true,
) {
  const app = new Hono();
  app.get("/chat/updates", (c) => {
    const parsed = cursor.safeParse(c.req.query("since"));
    if (!parsed.success) return c.json(panelError("invalid_chat_cursor"), 400);
    const updates = chat.updates(parsed.data);
    return c.json({
      ...updates,
      replies: updates.replies.filter(
        (reply) => exists(reply.agentId) && visible(c, reply.agentId),
      ),
    });
  });
  app.post("/agents/:id/chat/files", async (c) => {
    const id = c.req.param("id");
    if (!exists(id)) return c.json(panelError("agent_not_found"), 404);
    if (!chat.available(id)) return c.json(panelError("chat_unavailable"), 503);
    const encoded = c.req.header("X-Attachment-Name");
    const declared = c.req.header("Content-Length");
    if (
      declared &&
      (!/^\d+$/.test(declared) || Number(declared) > ATTACHMENT_LIMIT)
    )
      return c.json(panelError("chat_file_too_large"), 413);
    if (!encoded || encoded.length > 2048)
      return c.json(panelError("chat_files_invalid"), 400);
    try {
      const file = await chat.files.upload(
        id,
        decodeURIComponent(encoded),
        c.req.raw.body ??
          new ReadableStream({ start: (controller) => controller.close() }),
        AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(60_000)]),
        declared === undefined ? undefined : Number(declared),
      );
      return c.json(file, 201);
    } catch (error) {
      if (error instanceof ChatFileError)
        return c.json(
          panelError(error.code),
          error.code === "chat_file_too_large" ? 413 : 400,
        );
      return c.json(panelError("chat_files_invalid"), 400);
    }
  });
  app.get("/agents/:id/chat/files/:fileId", async (c) => {
    const id = c.req.param("id");
    if (!exists(id)) return c.json(panelError("agent_not_found"), 404);
    try {
      const file = await chat.files.download(id, c.req.param("fileId"));
      return c.body(new Uint8Array(file.bytes), 200, {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(file.size),
        "Content-Disposition": `attachment; filename="${file.name}"`,
        "X-Content-Type-Options": "nosniff",
      });
    } catch {
      return c.json(panelError("chat_file_missing"), 404);
    }
  });
  app.get("/agents/:id/chat", (c) => {
    const id = c.req.param("id");
    if (!exists(id)) return c.json(panelError("agent_not_found"), 404);
    const parsed = cursor.safeParse(c.req.query("before"));
    if (!parsed.success) return c.json(panelError("invalid_chat_cursor"), 400);
    return c.json(chat.list(id, parsed.data));
  });
  app.post("/agents/:id/chat", async (c) => {
    const id = c.req.param("id");
    if (!exists(id)) return c.json(panelError("agent_not_found"), 404);
    const parsed = message.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json(panelError("invalid_chat_message"), 400);
    if (!chat.available(id)) return c.json(panelError("chat_unavailable"), 503);
    try {
      return c.json(
        await chat.submit(
          id,
          parsed.data.text,
          parsed.data.requestId,
          parsed.data.files,
        ),
        202,
      );
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "Invalid chat attachments"
      )
        return c.json(panelError("chat_files_invalid"), 400);
      if (
        error instanceof Error &&
        error.message === "Web message request conflict"
      )
        return c.json(panelError("chat_request_conflict"), 409);
      return c.json(panelError("chat_unavailable"), 503);
    }
  });
  app.post("/agents/:id/chat/approvals/:approvalId", async (c) => {
    const id = c.req.param("id");
    if (!exists(id)) return c.json(panelError("agent_not_found"), 404);
    const parsed = z
      .strictObject({ allow: z.boolean() })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json(panelError("invalid_chat_decision"), 400);
    if (!chat.available(id)) return c.json(panelError("chat_unavailable"), 503);
    const accepted = await chat
      .answer(id, c.req.param("approvalId"), parsed.data.allow)
      .catch(() => false);
    return accepted
      ? c.json({ accepted: true })
      : c.json(panelError("chat_approval_expired"), 409);
  });
  return app;
}
