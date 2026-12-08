import { expect, it, vi } from "vitest";
import {
  createWhatsAppNotifications,
  WHATSAPP_WINDOW_MS,
  whatsAppWindowOpen,
} from "./whatsapp-notifications.js";

const target = {
  phoneNumberId: "106540352242922",
  ownerId: "5491155550100",
  credentials: { accessToken: "EAAGtoken000000000", appSecret: "s" },
  isCurrent: () => true,
};
const task = {
  agentId: "a",
  origin: {
    platform: "whatsapp" as const,
    phoneNumberId: target.phoneNumberId,
    ownerId: target.ownerId,
  },
};
type Graph = (url: string, init?: RequestInit) => Promise<Response>;
const now = 10 * WHATSAPP_WINDOW_MS;
let counter = 0;
const ok = () =>
  new Response(JSON.stringify({ messages: [{ id: `wamid.out${++counter}` }] }));
const graphError = (status: number, code: number) =>
  new Response(JSON.stringify({ error: { code, message: "secret detail" } }), {
    status,
  });

function fixture(
  request: ReturnType<typeof vi.fn<Graph>>,
  lastInbound: number | null = now - 1000,
  clock = () => now,
) {
  return createWhatsAppNotifications(
    async () => target,
    () => lastInbound,
    request as unknown as typeof fetch,
    clock,
  );
}
const bodies = (request: ReturnType<typeof vi.fn<Graph>>) =>
  request.mock.calls.map(([, init]) =>
    JSON.parse(String((init as RequestInit).body)),
  );

it("tracks the 24-hour window from the owner's last message", () => {
  expect(whatsAppWindowOpen(now - 1000, now)).toBe(true);
  expect(whatsAppWindowOpen(now - WHATSAPP_WINDOW_MS, now)).toBe(false);
  expect(whatsAppWindowOpen(null, now)).toBe(false);
  expect(whatsAppWindowOpen(now + 1000, now)).toBe(false);
});

it("sends formatted replies in parts of at most 4096 characters to the bound owner", async () => {
  const request = vi.fn<Graph>(async () => ok());
  const notifications = fixture(request);
  const text = "**Title**\n" + "word ".repeat(2000);
  const result = await notifications.sendTask(task, text);
  expect(result).toMatchObject({ status: "delivered", sentParts: 3 });
  const sent = bodies(request);
  expect(sent).toHaveLength(3);
  for (const body of sent) {
    expect(body).toMatchObject({
      messaging_product: "whatsapp",
      to: target.ownerId,
      type: "text",
    });
    expect(body.text.body.length).toBeLessThanOrEqual(4096);
  }
  expect(sent[0].text.body.startsWith("*Title*\n")).toBe(true);
  expect(request.mock.calls[0]![0]).toBe(
    "https://graph.facebook.com/v23.0/106540352242922/messages",
  );
  expect((request.mock.calls[0]![1] as RequestInit).headers).toMatchObject({
    Authorization: "Bearer EAAGtoken000000000",
  });
});

it("does not send when the window is closed and never retries error 131047", async () => {
  const closed = vi.fn<Graph>(async () => ok());
  expect(
    await fixture(closed, now - WHATSAPP_WINDOW_MS).sendTask(task, "late"),
  ).toEqual({ status: "failed", sentParts: 0, reason: "window_closed" });
  expect(closed).not.toHaveBeenCalled();

  const request = vi.fn<Graph>(async () => graphError(400, 131047));
  const notifications = fixture(request);
  expect(await notifications.sendTask(task, "hello")).toEqual({
    status: "failed",
    sentParts: 0,
    reason: "window_closed",
  });
  expect(request).toHaveBeenCalledTimes(1);
  expect(await notifications.windowOpen("a")).toBe(true);
});

it("backs off every request for the number after a rate limit", async () => {
  let clock = now;
  let calls = 0;
  const request = vi.fn<Graph>(async () =>
    ++calls === 1
      ? new Response("{}", { status: 429, headers: { "Retry-After": "30" } })
      : ok(),
  );
  const notifications = fixture(request, now - 1000, () => clock);
  expect(await notifications.sendTask(task, "one")).toMatchObject({
    status: "failed",
    reason: "rate_limited",
  });
  expect(await notifications.sendTask(task, "two")).toMatchObject({
    reason: "rate_limited",
  });
  expect(request).toHaveBeenCalledTimes(1);
  clock += 31_000;
  expect(await notifications.sendTask(task, "three")).toMatchObject({
    status: "delivered",
  });
  const limited = vi.fn<Graph>(async () => graphError(400, 130429));
  expect(await fixture(limited).sendTask(task, "x")).toMatchObject({
    reason: "rate_limited",
  });
});

it("deduplicates sends with the same key and refuses another owner's task", async () => {
  const request = vi.fn<Graph>(async () => ok());
  const notifications = fixture(request);
  const [first, second] = await Promise.all([
    notifications.sendTask(task, "reply", undefined, "task:1"),
    notifications.sendTask(task, "reply", undefined, "task:1"),
  ]);
  expect(first).toBe(second);
  expect(request).toHaveBeenCalledTimes(1);
  expect(
    await notifications.sendTask(
      { ...task, origin: { ...task.origin, ownerId: "5491100000000" } },
      "x",
    ),
  ).toMatchObject({ status: "failed", reason: "unavailable" });
  expect(request).toHaveBeenCalledTimes(1);
});

it("falls back to plain text when Meta rejects the formatted message", async () => {
  let calls = 0;
  const request = vi.fn<Graph>(async () =>
    ++calls === 1 ? graphError(400, 100) : ok(),
  );
  const result = await fixture(request).sendTask(task, "**bold** _it_");
  expect(result).toMatchObject({ status: "delivered", sentParts: 1 });
  expect(bodies(request).map((body) => body.text.body)).toEqual([
    "*bold* _it_",
    "bold it",
  ]);
});

it("sends approval reply buttons and uploads files as documents", async () => {
  const request = vi.fn<Graph>(async (url: string) =>
    url.endsWith("/media")
      ? new Response(JSON.stringify({ id: "998877" }))
      : ok(),
  );
  const notifications = fixture(request);
  const id = await notifications.sendApproval(task, "Approve?", [
    { id: "ap:abcdefghijkl:y", title: "Approve", allow: true },
    { id: "ap:abcdefghijkl:n", title: "Deny", allow: false },
  ]);
  expect(id).toMatch(/^wamid\.out/);
  expect(bodies(request)[0]).toMatchObject({
    type: "interactive",
    interactive: {
      type: "button",
      body: { text: "Approve?" },
      action: {
        buttons: [
          {
            type: "reply",
            reply: { id: "ap:abcdefghijkl:y", title: "Approve" },
          },
          { type: "reply", reply: { id: "ap:abcdefghijkl:n", title: "Deny" } },
        ],
      },
    },
  });
  await expect(
    notifications.sendApproval(task, "x", [
      { id: "bad", title: "Approve", allow: true },
      { id: "ap:abcdefghijkl:n", title: "Deny", allow: false },
    ]),
  ).rejects.toThrow("Invalid WhatsApp approval");
  const file = await notifications.sendFile(
    task,
    { bytes: Buffer.from("data"), name: "report.txt" },
    () => true,
  );
  expect(file).toMatchObject({ status: "delivered", sentParts: 1 });
  expect(request.mock.calls[1]![0]).toBe(
    "https://graph.facebook.com/v23.0/106540352242922/media",
  );
  expect(
    JSON.parse(String((request.mock.calls[2]![1] as RequestInit).body)),
  ).toMatchObject({
    type: "document",
    document: { id: "998877", filename: "report.txt" },
  });
  const closed = vi.fn<Graph>(async () => ok());
  await expect(
    fixture(closed, null).sendApproval(task, "Approve?", [
      { id: "ap:abcdefghijkl:y", title: "Approve", allow: true },
      { id: "ap:abcdefghijkl:n", title: "Deny", allow: false },
    ]),
  ).rejects.toThrow("could not be confirmed");
  expect(closed).not.toHaveBeenCalled();
});

it("delivers durable notifications to the saved owner only within the window", async () => {
  const { createNotifications } =
    await import("../notifications/notifications.js");
  const { createDurableNotifications } =
    await import("../notifications/durable-notifications.js");
  const { openNotificationStore } =
    await import("../notifications/notification-store.js");
  const store = openNotificationStore(":memory:");
  try {
    let last: number | null = now - 1000;
    const request = vi.fn<Graph>(async () => ok());
    const adapter = createWhatsAppNotifications(
      async () => target,
      () => last,
      request as unknown as typeof fetch,
      () => now,
    );
    const durable = createDurableNotifications(
      store,
      createNotifications({ whatsapp: adapter }),
    );
    expect(await durable.send("a", "first", "whatsapp", "Hello")).toMatchObject(
      { status: "delivered" },
    );
    expect(JSON.parse(String(request.mock.calls[0]![1]!.body)).to).toBe(
      target.ownerId,
    );
    last = null;
    expect(await durable.send("a", "second", "whatsapp", "Hello")).toEqual({
      status: "failed",
      sentParts: 0,
      reason: "window_closed",
    });
    expect(store.get("a", "second")).toMatchObject({
      status: "failed",
      reason: "window_closed",
    });
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    store.close();
  }
});

it("answers a contact in its own chat within the contact's window and never with buttons", async () => {
  const contact = "5491166660200";
  const contactTask = {
    ...task,
    contactId: "contact-0123456789abcdef01234567",
    origin: { ...task.origin, ownerId: contact },
  };
  let contactSeen: number | null = now - 1000;
  const request = vi.fn<Graph>(async () => ok());
  const notifications = createWhatsAppNotifications(
    async () => target,
    () => null,
    request as unknown as typeof fetch,
    () => now,
    (agentId, contactId) =>
      agentId === "a" && contactId === contactTask.contactId
        ? contactSeen
        : undefined,
  );
  expect(await notifications.sendTask(contactTask, "hi")).toMatchObject({
    status: "delivered",
  });
  expect(bodies(request)[0].to).toBe(contact);
  await expect(
    notifications.sendApproval(contactTask, "Allow?", [
      { id: "ap:abcdefghijkl:y", title: "Yes", allow: true },
      { id: "ap:abcdefghijkl:n", title: "No", allow: false },
    ]),
  ).rejects.toThrow();
  expect(
    await notifications.sendTask(
      {
        ...contactTask,
        origin: { ...contactTask.origin, ownerId: target.ownerId },
      },
      "x",
    ),
  ).toMatchObject({ status: "failed", reason: "unavailable" });
  contactSeen = now - WHATSAPP_WINDOW_MS;
  expect(await notifications.sendTask(contactTask, "late")).toMatchObject({
    status: "failed",
    reason: "window_closed",
  });
  expect(request).toHaveBeenCalledTimes(1);
});
