import { createHmac } from "node:crypto";
import { expect, it, vi } from "vitest";
import { openAgentRegistry } from "../agents/agent-registry.js";
import { openWhatsAppInbox } from "./whatsapp-inbox.js";
import {
  createWhatsAppWebhook,
  verifyWhatsAppSignature,
  WHATSAPP_WEBHOOK_LIMIT,
} from "./whatsapp-webhook.js";

const secret = "0123456789abcdef0123456789abcdef";
const connection = {
  phoneNumberId: "106540352242922",
  displayNumber: "15550001111",
  ownerId: "5491155550100",
  credentialRef: `file:whatsapp-${"a".repeat(36)}`,
  verifyToken: "v".repeat(43),
};
const sign = (body: string, key = secret) =>
  `sha256=${createHmac("sha256", key).update(body).digest("hex")}`;

function delivery(
  messages: Record<string, unknown>[],
  options: {
    field?: string;
    phoneNumberId?: string;
    statuses?: unknown[];
  } = {},
) {
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "waba",
        changes: [
          {
            field: options.field ?? "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "15550001111",
                phone_number_id:
                  options.phoneNumberId ?? connection.phoneNumberId,
              },
              messages,
              ...(options.statuses ? { statuses: options.statuses } : {}),
            },
          },
        ],
      },
    ],
  });
}
const text = (id: string, body: string, from = connection.ownerId) => ({
  from,
  id,
  timestamp: "1700000000",
  type: "text",
  text: { body },
});

function fixture(now = 1_700_000_100_000) {
  const registry = openAgentRegistry(":memory:");
  registry.createPending({ id: "a", name: "A" });
  registry.setWhatsAppConnection("a", connection, null);
  // The inbox shares the registry's database in production; use a file-less twin here.
  const accepted: unknown[] = [];
  const inbox = {
    accept: vi.fn(
      (
        agentId: string,
        identity: Parameters<ReturnType<typeof openWhatsAppInbox>["accept"]>[1],
        message: Parameters<ReturnType<typeof openWhatsAppInbox>["accept"]>[2],
      ) => {
        if (agentId !== "a" || identity.ownerId !== connection.ownerId)
          throw new Error("WhatsApp connection is no longer current");
        const duplicate = accepted.some(
          (saved) => (saved as { id: string }).id === message.id,
        );
        if (!duplicate) accepted.push(message);
        return { duplicate };
      },
    ),
  };
  const received = vi.fn();
  const answer = vi.fn(async () => "ok");
  const app = createWhatsAppWebhook({
    connection: async (id) =>
      id === "a"
        ? { ...registry.getWhatsAppConnection("a")!, appSecret: secret }
        : undefined,
    accept: inbox.accept,
    received,
    answer,
    now: () => now,
  });
  const post = (body: string, signature: string | undefined = sign(body)) =>
    app.request("/webhook/a", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(signature ? { "X-Hub-Signature-256": signature } : {}),
      },
      body,
    });
  return { registry, inbox, accepted, received, answer, app, post };
}

it("verifies Meta signatures over the raw body", () => {
  const body = Buffer.from('{"a":1}');
  expect(verifyWhatsAppSignature(body, sign('{"a":1}'), secret)).toBe(true);
  expect(verifyWhatsAppSignature(body, sign('{"a": 1}'), secret)).toBe(false);
  expect(verifyWhatsAppSignature(body, sign('{"a":1}', "other"), secret)).toBe(
    false,
  );
  expect(verifyWhatsAppSignature(body, undefined, secret)).toBe(false);
  expect(verifyWhatsAppSignature(body, "sha256=zz", secret)).toBe(false);
  expect(verifyWhatsAppSignature(body, sign('{"a":1}'), "")).toBe(false);
});

it("answers the subscription handshake only with the agent's verify token", async () => {
  const { app, registry } = fixture();
  try {
    const query = (token: string, mode = "subscribe", agent = "a") =>
      app.request(
        `/webhook/${agent}?hub.mode=${mode}&hub.verify_token=${token}&hub.challenge=1158201444`,
      );
    const ok = await query(connection.verifyToken);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("1158201444");
    expect((await query("wrong")).status).toBe(403);
    expect((await query(connection.verifyToken, "unsubscribe")).status).toBe(
      403,
    );
    expect((await query(connection.verifyToken, "subscribe", "b")).status).toBe(
      403,
    );
  } finally {
    registry.close();
  }
});

it("rejects unsigned, invalid, oversized and unknown deliveries without persisting", async () => {
  const { post, app, inbox, registry } = fixture();
  try {
    const body = delivery([text("wamid.1", "hello")]);
    expect((await post(body, null as unknown as undefined)).status).toBe(401);
    expect((await post(body, sign(body, "wrong"))).status).toBe(401);
    expect((await post(body, sign(body + " "))).status).toBe(401);
    const large = " ".repeat(WHATSAPP_WEBHOOK_LIMIT + 1);
    expect((await post(large)).status).toBe(413);
    expect(
      (
        await app.request("/webhook/b", {
          method: "POST",
          body,
          headers: { "X-Hub-Signature-256": sign(body) },
        })
      ).status,
    ).toBe(404);
    expect((await post("not json")).status).toBe(400);
    expect(inbox.accept).not.toHaveBeenCalled();
  } finally {
    registry.close();
  }
});

it("accepts only the bound owner and ignores its own number, echoes, statuses and other numbers", async () => {
  const { post, accepted, received, registry } = fixture();
  try {
    const response = await post(
      delivery([
        text("wamid.owner", "hello"),
        text("wamid.self", "loop", connection.displayNumber),
        text("wamid.stranger", "hi", "5491100000000"),
        { from: connection.ownerId, id: "wamid.reaction", type: "reaction" },
      ]),
    );
    expect(response.status).toBe(200);
    await post(
      delivery([{ ...text("wamid.echo", "echo"), to: connection.ownerId }], {
        field: "smb_message_echoes",
      }),
    );
    await post(
      delivery([text("wamid.other", "hello")], { phoneNumberId: "999999" }),
    );
    await post(
      delivery([], {
        statuses: [{ id: "wamid.x", status: "delivered", recipient_id: "1" }],
      }),
    );
    expect(accepted).toEqual([
      {
        id: "wamid.owner",
        content: "hello",
        sentAt: 1_700_000_000_000,
      },
    ]);
    expect(received).toHaveBeenCalledTimes(1);
  } finally {
    registry.close();
  }
});

it("persists before acknowledging and deduplicates redeliveries by message ID", async () => {
  const { post, inbox, accepted, registry } = fixture();
  try {
    const body = delivery([text("wamid.1", "hello")]);
    expect((await post(body)).status).toBe(200);
    expect((await post(body)).status).toBe(200);
    expect(accepted).toHaveLength(1);
    inbox.accept.mockImplementationOnce(() => {
      throw new Error("database is locked");
    });
    const failed = await post(delivery([text("wamid.2", "later")]));
    expect(failed.status).toBe(500);
    expect(accepted).toHaveLength(1);
    expect((await post(delivery([text("wamid.2", "later")]))).status).toBe(200);
    expect(accepted).toHaveLength(2);
  } finally {
    registry.close();
  }
});

it("routes owner button replies once and reads media captions", async () => {
  const { post, answer, accepted, registry } = fixture();
  try {
    const reply = {
      from: connection.ownerId,
      id: "wamid.reply",
      type: "interactive",
      context: { id: "wamid.approval" },
      interactive: {
        type: "button_reply",
        button_reply: { id: "ap:abcdefghijkl:y", title: "Approve" },
      },
    };
    await post(delivery([reply]));
    await post(delivery([reply]));
    expect(answer).toHaveBeenCalledExactlyOnceWith("a", {
      phoneNumberId: connection.phoneNumberId,
      ownerId: connection.ownerId,
      messageId: "wamid.approval",
      buttonId: "ap:abcdefghijkl:y",
    });
    await post(
      delivery([
        {
          from: connection.ownerId,
          id: "wamid.doc",
          type: "document",
          document: {
            id: "123456",
            filename: "../report.pdf",
            mime_type: "application/pdf",
            caption: "summarize",
          },
        },
      ]),
    );
    expect(accepted).toContainEqual({
      id: "wamid.doc",
      content: "summarize",
      sentAt: 1_700_000_100_000,
      attachment: {
        document: {
          mediaId: "123456",
          name: "report.pdf",
          mimeType: "application/pdf",
        },
      },
    });
  } finally {
    registry.close();
  }
});

it("saves owner messages in the inbox and opens the 24-hour window in one transaction", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "whatsapp-inbox-"));
  const path = join(dir, "state.sqlite");
  const registry = openAgentRegistry(path);
  const inbox = openWhatsAppInbox(path, () => 5_000);
  try {
    registry.createPending({ id: "a", name: "A" });
    registry.setWhatsAppConnection("a", connection, null);
    const message = { id: "wamid.1", content: "hello", sentAt: 4_000 };
    expect(inbox.accept("a", connection, message).duplicate).toBe(false);
    expect(inbox.accept("a", connection, message).duplicate).toBe(true);
    expect(() =>
      inbox.accept("a", connection, { ...message, content: "changed" }),
    ).toThrow("conflicts");
    expect(registry.getWhatsAppConnection("a")!.lastInboundAt).toBe(4_000);
    inbox.accept("a", connection, {
      id: "wamid.2",
      content: "x",
      sentAt: 9_999,
    });
    expect(registry.getWhatsAppConnection("a")!.lastInboundAt).toBe(5_000);
    expect(() =>
      inbox.accept(
        "a",
        { ...connection, credentialRef: `file:whatsapp-${"b".repeat(36)}` },
        { id: "wamid.3", content: "stale", sentAt: 1 },
      ),
    ).toThrow("no longer current");
    const pending = inbox.pending("a");
    expect(pending.map((m) => m.messageId)).toEqual(["wamid.1", "wamid.2"]);
    inbox.markHandled(pending[0]!.id);
    expect(inbox.pending("a").map((m) => m.messageId)).toEqual(["wamid.2"]);
    registry.removeWhatsAppConnection("a", connection.credentialRef);
    expect(inbox.pending("a")).toEqual([]);
  } finally {
    inbox.close();
    registry.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it("serves the webhook from the panel without a session or Origin header", async () => {
  const { createPanel } = await import("../panel/panel.js");
  const { hashPassword } = await import("../panel/panel-auth.js");
  const { readPanelConfig } = await import("../panel/panel-config.js");
  const { app: webhook, registry, accepted } = fixture();
  try {
    const panel = createPanel(
      readPanelConfig({
        PANEL_PASSWORD_HASH: await hashPassword("test-password"),
      }),
      { whatsappWebhook: webhook },
    );
    const handshake = await panel.request(
      `/whatsapp/webhook/a?hub.mode=subscribe&hub.verify_token=${connection.verifyToken}&hub.challenge=42`,
    );
    expect(handshake.status).toBe(200);
    expect(await handshake.text()).toBe("42");
    const body = delivery([text("wamid.panel", "hello")]);
    const response = await panel.request("/whatsapp/webhook/a", {
      method: "POST",
      headers: { "X-Hub-Signature-256": sign(body) },
      body,
    });
    expect(response.status).toBe(200);
    expect(accepted).toHaveLength(1);
    expect((await panel.request("/api/agents", { method: "GET" })).status).toBe(
      401,
    );
  } finally {
    registry.close();
  }
});

it("reads text from other senders only for global listening agents", async () => {
  const { parseWhatsAppWebhook } = await import("./whatsapp-webhook.js");
  const stranger = "5491166660200";
  const payload = JSON.parse(
    delivery([
      text("wamid.s1", "hola", stranger),
      { ...text("wamid.s2", "", stranger), type: "image", image: {} },
      text("wamid.s3", "echo", connection.displayNumber),
      text("wamid.o1", "owner"),
    ]),
  );
  payload.entry[0].changes[0].value.contacts = [
    { wa_id: stranger, profile: { name: "Ana" } },
  ];
  const personal = parseWhatsAppWebhook(payload, connection, 1_700_000_100_000);
  expect(personal.contactMessages).toEqual([]);
  expect(personal.messages.map((m) => m.id)).toEqual(["wamid.o1"]);
  const global = parseWhatsAppWebhook(
    payload,
    { ...connection, globalListening: true },
    1_700_000_100_000,
  );
  expect(global.contactMessages).toEqual([
    {
      id: "wamid.s1",
      content: "hola",
      sentAt: 1_700_000_000_000,
      from: stranger,
      name: "Ana",
    },
  ]);
  expect(global.messages.map((m) => m.id)).toEqual(["wamid.o1"]);
});

it("saves contact messages for global agents only and admits them with their contact", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "whatsapp-inbox-"));
  const path = join(dir, "state.sqlite");
  const registry = openAgentRegistry(path);
  const inbox = openWhatsAppInbox(path, () => 5_000);
  const contactId = "contact-0123456789abcdef01234567";
  const message = {
    id: "wamid.c1",
    content: "hola",
    sentAt: 4_000,
    from: "5491166660200",
  };
  try {
    registry.createPending({ id: "p", name: "P" });
    registry.setWhatsAppConnection("p", connection, null);
    expect(() =>
      inbox.acceptContact("p", connection, message, contactId),
    ).toThrow("no longer current");
    registry.removeWhatsAppConnection("p", connection.credentialRef);
    registry.createPending({ id: "a", name: "A", globalListening: true });
    registry.setWhatsAppConnection("a", connection, null);
    expect(() =>
      inbox.acceptContact(
        "a",
        connection,
        { ...message, from: connection.ownerId },
        contactId,
      ),
    ).toThrow("no longer current");
    expect(
      inbox.acceptContact("a", connection, message, contactId).duplicate,
    ).toBe(false);
    expect(
      inbox.acceptContact("a", connection, message, contactId).duplicate,
    ).toBe(true);
    expect(registry.getWhatsAppConnection("a")!.lastInboundAt).toBeNull();
    expect(inbox.pending("a")).toEqual([
      expect.objectContaining({
        messageId: "wamid.c1",
        ownerId: message.from,
        contactId,
      }),
    ]);
  } finally {
    inbox.close();
    registry.close();
    await rm(dir, { recursive: true, force: true });
  }
});
