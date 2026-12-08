import { createHmac, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { log } from "../logger.js";
import type { WhatsAppButtonReply } from "./whatsapp-approvals.js";
import { whatsAppAttachmentInput } from "./whatsapp-attachments.js";
import { isWhatsAppMessageId } from "./whatsapp-identity.js";
import type {
  WhatsAppIdentity,
  WhatsAppInboundMessage,
} from "./whatsapp-inbox.js";

/** Meta batches at most a few hundred small updates per delivery. */
export const WHATSAPP_WEBHOOK_LIMIT = 512 * 1024;

export interface WhatsAppWebhookConnection extends WhatsAppIdentity {
  displayNumber: string;
  verifyToken: string;
  appSecret: string;
}

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function same(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** `X-Hub-Signature-256` is an HMAC-SHA256 of the exact raw body with the App Secret. */
export function verifyWhatsAppSignature(
  body: Uint8Array,
  header: string | undefined,
  appSecret: string,
) {
  const match = /^sha256=([a-f0-9]{64})$/i.exec(header ?? "");
  if (!match || !appSecret) return false;
  const expected = createHmac("sha256", appSecret).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(match[1]!, "hex"));
}

/**
 * Reads owner messages and button replies for one connection. Everything else
 * is ignored: other senders, the agent's own number, other phone numbers,
 * status updates, and coexistence echoes (`smb_message_echoes`).
 */
export function parseWhatsAppWebhook(
  payload: unknown,
  connection: Pick<
    WhatsAppWebhookConnection,
    "phoneNumberId" | "ownerId" | "displayNumber"
  >,
  now: number,
) {
  const messages: WhatsAppInboundMessage[] = [];
  const replies: WhatsAppButtonReply[] = [];
  const body = record(payload);
  if (body.object !== "whatsapp_business_account") return { messages, replies };
  for (const entry of list(body.entry))
    for (const change of list(record(entry).changes)) {
      const { field, value } = record(change);
      if (field !== "messages") continue;
      const data = record(value);
      if (record(data.metadata).phone_number_id !== connection.phoneNumberId)
        continue;
      for (const item of list(data.messages)) {
        const message = record(item);
        // Loop prevention: never treat the agent's own number as the owner.
        if (
          message.from === connection.displayNumber ||
          message.from !== connection.ownerId ||
          !isWhatsAppMessageId(message.id)
        )
          continue;
        const seconds = Number(message.timestamp);
        const sentAt =
          Number.isSafeInteger(seconds) && seconds > 0
            ? Math.min(seconds * 1000, now)
            : now;
        if (message.type === "interactive") {
          const interactive = record(message.interactive);
          const button = record(interactive.button_reply);
          const context = record(message.context).id;
          if (
            interactive.type === "button_reply" &&
            typeof button.id === "string" &&
            isWhatsAppMessageId(context)
          )
            replies.push({
              phoneNumberId: connection.phoneNumberId,
              ownerId: connection.ownerId,
              messageId: context,
              buttonId: button.id,
            });
          continue;
        }
        let content: string;
        let attachment: WhatsAppInboundMessage["attachment"];
        if (message.type === "text") {
          const text = record(message.text).body;
          if (typeof text !== "string") continue;
          content = text;
          attachment = whatsAppAttachmentInput(message).input;
        } else {
          const media = whatsAppAttachmentInput(message);
          if (!media.input?.document && !media.input?.error) continue;
          content = media.caption;
          attachment = media.input;
        }
        if (content.length > 4096 || (!content.trim() && !attachment)) continue;
        messages.push({
          id: message.id,
          content,
          sentAt,
          ...(attachment ? { attachment } : {}),
        });
      }
    }
  return { messages, replies };
}

/** Public routes outside panel authentication, authenticated per agent by Meta's signature. */
export function createWhatsAppWebhook(deps: {
  connection(agentId: string): Promise<WhatsAppWebhookConnection | undefined>;
  accept(
    agentId: string,
    identity: WhatsAppIdentity,
    message: WhatsAppInboundMessage,
  ): { duplicate: boolean };
  received(agentId: string): unknown;
  answer(agentId: string, reply: WhatsAppButtonReply): Promise<unknown>;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const app = new Hono();
  // Button replies are not tasks; remember recent ones so redeliveries are ignored.
  const answered = new Set<string>();
  const lookup = async (agentId: string) =>
    /^[a-z0-9][a-z0-9-]{0,47}$/.test(agentId)
      ? await deps.connection(agentId).catch(() => undefined)
      : undefined;
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.get("/webhook/:agentId", async (c) => {
    const connection = await lookup(c.req.param("agentId"));
    const challenge = c.req.query("hub.challenge") ?? "";
    if (
      !connection ||
      c.req.query("hub.mode") !== "subscribe" ||
      !same(c.req.query("hub.verify_token") ?? "", connection.verifyToken) ||
      !/^[A-Za-z0-9_-]{1,256}$/.test(challenge)
    )
      return c.text("Forbidden", 403);
    return c.text(challenge, 200);
  });
  app.post(
    "/webhook/:agentId",
    bodyLimit({
      maxSize: WHATSAPP_WEBHOOK_LIMIT,
      onError: (c) => c.text("Payload too large", 413),
    }),
    async (c) => {
      const agentId = c.req.param("agentId");
      const connection = await lookup(agentId);
      if (!connection) return c.text("Not found", 404);
      const body = new Uint8Array(await c.req.arrayBuffer());
      if (
        !verifyWhatsAppSignature(
          body,
          c.req.header("X-Hub-Signature-256"),
          connection.appSecret,
        )
      )
        return c.text("Invalid signature", 401);
      let payload: unknown;
      try {
        payload = JSON.parse(Buffer.from(body).toString("utf8"));
      } catch {
        return c.text("Invalid payload", 400);
      }
      const { messages, replies } = parseWhatsAppWebhook(
        payload,
        connection,
        now(),
      );
      let fresh = 0;
      for (const message of messages) {
        try {
          // Persist before acknowledging; Meta retries anything not acknowledged.
          if (!deps.accept(agentId, connection, message).duplicate) fresh++;
        } catch (error) {
          if (
            error instanceof Error &&
            /^(?:Invalid WhatsApp message|WhatsApp connection is no longer current|WhatsApp message identity)/.test(
              error.message,
            )
          )
            continue;
          log.error("whatsapp.webhook_persist_failed", { agentId });
          return c.text("Retry later", 500);
        }
      }
      if (fresh) log.info("whatsapp.messages_received", { agentId, fresh });
      if (messages.length) void Promise.resolve(deps.received(agentId));
      for (const reply of replies) {
        const key = `${agentId}:${reply.messageId}:${reply.buttonId}`;
        if (answered.has(key)) continue;
        answered.add(key);
        if (answered.size > 1000)
          answered.delete(answered.values().next().value!);
        void deps.answer(agentId, reply).catch(() => {});
      }
      return c.text("OK", 200);
    },
  );
  return app;
}
