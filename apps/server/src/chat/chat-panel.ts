import { Hono } from "hono";
import { z } from "zod";
import { panelError } from "../panel/panel-errors.js";
import type { createWebChat } from "./web-chat.js";

const message = z.strictObject({
  text: z
    .string()
    .min(1)
    .max(16_000)
    .refine((value) => !!value.trim()),
  requestId: z.string().uuid(),
});
const cursor = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .refine(Number.isSafeInteger)
  .optional();

export function createChatPanel(
  chat: ReturnType<typeof createWebChat>,
  exists: (id: string) => boolean,
) {
  const app = new Hono();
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
        await chat.submit(id, parsed.data.text, parsed.data.requestId),
        202,
      );
    } catch (error) {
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
