import type { WorkspaceFile } from "../telegram/telegram-attachments.js";
import type { NotificationResult } from "../notifications/notifications.js";
import type {
  WhatsAppDestination,
  WhatsAppQueuedTask,
} from "../tasks/task-queue.js";
import type { WhatsAppTarget } from "./whatsapp-configuration.js";
import {
  GRAPH_API,
  isWhatsAppId,
  isWhatsAppMessageId,
} from "./whatsapp-identity.js";
import {
  formatWhatsAppMarkdown,
  plainWhatsAppText,
  splitWhatsAppText,
} from "./whatsapp-markdown.js";

/** Free-form messages are allowed only this long after the owner's last message. */
export const WHATSAPP_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Meta: "Re-engagement message", sent outside the customer service window. */
const WINDOW_CLOSED = 131047;
/** Throughput, pair and application rate limits. */
const RATE_LIMITED = new Set([4, 80007, 130429, 131056]);

export interface WhatsAppButton {
  id: string;
  title: string;
  allow: boolean;
}

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};

export function whatsAppWindowOpen(
  lastInboundAt: number | null | undefined,
  now: number,
) {
  return (
    typeof lastInboundAt === "number" &&
    lastInboundAt <= now &&
    now - lastInboundAt < WHATSAPP_WINDOW_MS
  );
}

type Content =
  | { kind: "text"; text: string }
  | { kind: "buttons"; text: string; buttons: WhatsAppButton[] }
  | { kind: "file"; file: WorkspaceFile }
  | { kind: "typing"; messageId: string };

/**
 * Graph API delivery to the bound owner only. Credentials stay in this
 * module's requests and never appear in results or logs. Nothing is sent
 * outside the 24-hour window, and a closed window is never retried.
 */
export function createWhatsAppNotifications(
  resolve: (agentId: string) => Promise<WhatsAppTarget | undefined>,
  lastInbound: (agentId: string) => number | null | undefined,
  request: typeof fetch = fetch,
  now: () => number = Date.now,
  /** When a global listening contact last wrote; each contact has its own window. */
  contactInbound: (
    agentId: string,
    contactId: string,
  ) => number | null | undefined = () => undefined,
) {
  const cooldowns = new Map<string, number>();
  const queues = new Map<string, Promise<void>>();
  /** Send-side deduplication: a repeated key observes the first attempt. */
  const sent = new Map<string, Promise<NotificationResult>>();

  async function deliver(
    inboundAt: () => number | null | undefined,
    target: WhatsAppTarget,
    content: Content,
    canSend?: () => boolean,
  ): Promise<NotificationResult & { messageId?: string }> {
    let sentParts = 0;
    let sending = false;
    const fail = (
      reason: "unavailable" | "rejected" | "rate_limited" | "window_closed",
      uncertain = false,
    ): NotificationResult => ({
      status: uncertain ? "uncertain" : "failed",
      sentParts,
      reason,
    });
    function available() {
      if (canSend && !canSend()) return fail("unavailable");
      if (!target.isCurrent()) return fail("unavailable");
      if (!whatsAppWindowOpen(inboundAt(), now())) return fail("window_closed");
      if ((cooldowns.get(target.phoneNumberId) ?? 0) > now())
        return fail("rate_limited");
      cooldowns.delete(target.phoneNumberId);
      return undefined;
    }
    async function post(path: string, body: unknown) {
      const response = await request(`${GRAPH_API}${path}`, {
        method: "POST",
        redirect: "error",
        headers: {
          Authorization: `Bearer ${target.credentials.accessToken}`,
          ...(body instanceof FormData
            ? {}
            : { "Content-Type": "application/json" }),
        },
        body: body instanceof FormData ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
      const data = record(await response.json().catch(() => undefined));
      const code = Number(record(data.error).code);
      if (response.status === 429 || RATE_LIMITED.has(code)) {
        const retry = Number(response.headers.get("retry-after"));
        // Back off every request for this number, including concurrent callers.
        cooldowns.set(
          target.phoneNumberId,
          Math.max(
            cooldowns.get(target.phoneNumberId) ?? 0,
            now() + (Number.isFinite(retry) && retry > 0 ? retry : 60) * 1000,
          ),
        );
      }
      return { response, data, code };
    }
    function rejection(status: number, code: number) {
      if (code === WINDOW_CLOSED) return fail("window_closed");
      if (status === 429 || RATE_LIMITED.has(code)) return fail("rate_limited");
      return fail(
        status === 401 || status === 403 ? "rejected" : "unavailable",
        sending && status >= 500,
      );
    }
    const message = (body: Record<string, unknown>) => ({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: target.ownerId,
      ...body,
    });
    async function send(body: Record<string, unknown>) {
      const unavailable = available();
      if (unavailable) return { error: unavailable };
      sending = true;
      const result = await post(`/${target.phoneNumberId}/messages`, body);
      if (!result.response.ok)
        return {
          error: rejection(result.response.status, result.code),
          status: result.response.status,
          code: result.code,
        };
      const id = record(
        Array.isArray(result.data.messages) ? result.data.messages[0] : {},
      ).id;
      if (!isWhatsAppMessageId(id)) return { error: fail("unavailable", true) };
      sending = false;
      sentParts++;
      return { id };
    }
    try {
      if (content.kind === "typing") {
        const unavailable = available();
        if (unavailable) return unavailable;
        await post(`/${target.phoneNumberId}/messages`, {
          messaging_product: "whatsapp",
          status: "read",
          message_id: content.messageId,
          typing_indicator: { type: "text" },
        });
        return { status: "delivered", sentParts: 0 };
      }
      if (content.kind === "file") {
        const unavailable = available();
        if (unavailable) return unavailable;
        const form = new FormData();
        form.set("messaging_product", "whatsapp");
        form.set("type", "application/octet-stream");
        form.set(
          "file",
          new Blob([Uint8Array.from(content.file.bytes)], {
            type: "application/octet-stream",
          }),
          content.file.name,
        );
        const upload = await post(`/${target.phoneNumberId}/media`, form);
        const mediaId = upload.data.id;
        if (!upload.response.ok)
          return rejection(upload.response.status, upload.code);
        if (typeof mediaId !== "string" || !/^\d{1,32}$/.test(mediaId))
          return fail("unavailable");
        const result = await send(
          message({
            type: "document",
            document: { id: mediaId, filename: content.file.name },
          }),
        );
        if (result.error) return result.error;
        return { status: "delivered", sentParts, messageId: result.id };
      }
      if (content.kind === "buttons") {
        const result = await send(
          message({
            type: "interactive",
            interactive: {
              type: "button",
              body: { text: content.text },
              action: {
                buttons: content.buttons.map((button) => ({
                  type: "reply",
                  reply: { id: button.id, title: button.title },
                })),
              },
            },
          }),
        );
        if (result.error) return result.error;
        return { status: "delivered", sentParts, messageId: result.id };
      }
      const formatted = splitWhatsAppText(formatWhatsAppMarkdown(content.text));
      let parts = formatted;
      let messageId: string | undefined;
      for (let index = 0; index < parts.length; index++) {
        const body = (text: string) =>
          message({ type: "text", text: { preview_url: false, body: text } });
        let result = await send(body(parts[index]!));
        // Plain-text fallback when Meta rejects the formatted first part.
        if (
          result.error &&
          index === 0 &&
          result.status === 400 &&
          result.code !== WINDOW_CLOSED &&
          !RATE_LIMITED.has(result.code ?? 0)
        ) {
          parts = splitWhatsAppText(plainWhatsAppText(content.text));
          result = await send(body(parts[0]!));
        }
        if (result.error) return result.error;
        messageId = result.id;
      }
      return { status: "delivered", sentParts, messageId };
    } catch {
      return fail("unavailable", sending);
    }
  }

  async function send(
    agentId: string,
    content: Content,
    options: {
      task?: WhatsAppDestination;
      canSend?: () => boolean;
      key?: string;
    } = {},
  ): Promise<NotificationResult & { messageId?: string }> {
    if (
      (content.kind === "text" || content.kind === "buttons") &&
      !content.text.trim()
    )
      return { status: "failed", sentParts: 0, reason: "invalid_text" };
    let target: WhatsAppTarget | undefined;
    try {
      target = await resolve(agentId);
    } catch {
      return { status: "failed", sentParts: 0, reason: "unavailable" };
    }
    if (!target)
      return { status: "failed", sentParts: 0, reason: "not_configured" };
    const contactId = options.task?.contactId;
    if (
      !isWhatsAppId(target.phoneNumberId) ||
      !isWhatsAppId(target.ownerId) ||
      (options.task &&
        (target.phoneNumberId !== options.task.origin.phoneNumberId ||
          (contactId === undefined &&
            target.ownerId !== options.task.origin.ownerId))) ||
      // A contact gets answers in its own chat and never approval buttons.
      (contactId !== undefined &&
        (content.kind === "buttons" ||
          !isWhatsAppId(options.task!.origin.ownerId) ||
          options.task!.origin.ownerId === target.ownerId))
    )
      return { status: "failed", sentParts: 0, reason: "unavailable" };
    const resolved =
      contactId === undefined
        ? target
        : { ...target, ownerId: options.task!.origin.ownerId };
    const inboundAt = () =>
      contactId === undefined
        ? lastInbound(agentId)
        : contactInbound(agentId, contactId);
    // Serialize a number's requests so concurrent callers also honor its cooldown.
    const previous = queues.get(resolved.phoneNumberId) ?? Promise.resolve();
    const result = previous.then(() =>
      deliver(inboundAt, resolved, content, options.canSend),
    );
    const done = result.then(() => {});
    queues.set(resolved.phoneNumberId, done);
    try {
      return await result;
    } finally {
      if (queues.get(resolved.phoneNumberId) === done)
        queues.delete(resolved.phoneNumberId);
    }
  }

  function once(
    key: string | undefined,
    run: () => Promise<NotificationResult>,
  ): Promise<NotificationResult> {
    if (!key) return run();
    const existing = sent.get(key);
    if (existing) return existing;
    const attempt = run();
    sent.set(key, attempt);
    // Bound memory; keys only need to outlive a delivery retry.
    if (sent.size > 1000) sent.delete(sent.keys().next().value!);
    return attempt;
  }

  return {
    /** Notification adapter: the destination is always the saved owner. */
    send: (agentId: string, text: string) =>
      send(agentId, { kind: "text", text }),
    windowOpen: (agentId: string) =>
      whatsAppWindowOpen(lastInbound(agentId), now()),
    sendTask(
      task: WhatsAppDestination,
      text: string,
      canSend?: () => boolean,
      key?: string,
    ) {
      return once(key && `${task.agentId}:${key}`, () =>
        send(
          task.agentId,
          { kind: "text", text },
          { task, ...(canSend ? { canSend } : {}) },
        ),
      );
    },
    sendFile(
      task: WhatsAppDestination,
      file: WorkspaceFile,
      canSend: () => boolean,
    ) {
      return send(task.agentId, { kind: "file", file }, { task, canSend });
    },
    /** Best effort: shows "typing…" on the owner's message until the reply. */
    async sendTyping(task: WhatsAppQueuedTask, canSend: () => boolean) {
      const messageId = task.origin.messageId;
      if (!isWhatsAppMessageId(messageId)) return;
      await send(
        task.agentId,
        { kind: "typing", messageId },
        { task, canSend },
      );
    },
    /** Reply buttons; returns the message ID that a button reply quotes. */
    async sendApproval(
      task: WhatsAppDestination,
      text: string,
      buttons: WhatsAppButton[],
    ) {
      if (
        text.length > 1024 ||
        buttons.length !== 2 ||
        buttons.some(
          (button) =>
            !button.title ||
            button.title.length > 20 ||
            !/^(?:ap|wa):[A-Za-z0-9_-]{12}:[yn]$/.test(button.id),
        )
      )
        throw new Error("Invalid WhatsApp approval");
      const result = await send(
        task.agentId,
        { kind: "buttons", text, buttons },
        { task },
      );
      if (result.status !== "delivered" || !result.messageId)
        throw new Error("WhatsApp approval delivery could not be confirmed");
      return result.messageId;
    },
  };
}
