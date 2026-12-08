import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { CONTACT_RATE_LIMITS, openContactStore } from "./contact-store.js";
import { openTaskStore } from "../tasks/task-queue.js";
import { openAgentRegistry } from "../agents/agent-registry.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture(overBudget?: Parameters<typeof openContactStore>[2]) {
  const dir = await mkdtemp(join(tmpdir(), "nimbot-contacts-"));
  const path = join(dir, "server.sqlite");
  const registry = openAgentRegistry(path);
  registry.createPending({ id: "shop", name: "Shop", globalListening: true });
  const tasks = openTaskStore(path);
  vi.useFakeTimers({ toFake: ["Date"] });
  const clock = {
    set at(value: number) {
      vi.setSystemTime(value);
    },
    get at() {
      return Date.now();
    },
  };
  clock.at = 1_000_000;
  const contacts = openContactStore(path, Date.now, overBudget);
  cleanups.push(async () => {
    contacts.close();
    tasks.close();
    registry.close();
    await rm(dir, { recursive: true, force: true });
  });
  const admit = (userId = "42", displayName = "Ana") =>
    contacts.admit({
      agentId: "shop",
      channel: "telegram",
      platformUserId: userId,
      displayName,
    });
  const send = (contactId: string, updateId: number) => {
    tasks.enqueue({
      agentId: "shop",
      botId: 1,
      chatId: 42,
      prompt: "hello",
      updateId,
      contactId,
    });
  };
  return { contacts, tasks, clock, admit, send };
}

it("records each contact once with a random key and keeps the latest name", async () => {
  const f = await fixture();
  const first = f.admit();
  if (first.status !== "accepted") throw new Error("not accepted");
  expect(first.contact.id).toMatch(/^contact-[a-f0-9]{24}$/);
  expect(first.contact.id).not.toContain("42");
  f.clock.at += 5;
  const again = f.admit("42", "Ana María");
  expect(again).toMatchObject({
    status: "accepted",
    contact: {
      id: first.contact.id,
      displayName: "Ana María",
      firstSeenAt: 1_000_000,
      lastSeenAt: 1_000_005,
    },
  });
  f.clock.at += 5;
  const other = f.admit("43");
  expect(other.status === "accepted" && other.contact.id).not.toBe(
    first.contact.id,
  );
  expect(
    f.contacts.list("shop").map(({ platformUserId }) => platformUserId),
  ).toEqual(["43", "42"]);
  expect(f.contacts.list("other")).toEqual([]);
});

it("ignores blocked contacts until they are unblocked", async () => {
  const f = await fixture();
  const first = f.admit();
  if (first.status !== "accepted") throw new Error("not accepted");
  const id = first.contact.id;
  expect(f.contacts.isActive("shop", id, "telegram", "42")).toBe(true);
  expect(f.contacts.isActive("shop", id, "discord", "42")).toBe(false);
  expect(f.contacts.setBlocked("shop", id, true)).toBe(true);
  expect(f.admit()).toEqual({ status: "blocked" });
  expect(f.contacts.isActive("shop", id, "telegram", "42")).toBe(false);
  expect(f.contacts.setBlocked("other", id, false)).toBe(false);
  f.contacts.setBlocked("shop", id, false);
  expect(f.admit().status).toBe("accepted");
});

it("limits each contact's messages per minute and per day", async () => {
  const f = await fixture();
  const first = f.admit();
  if (first.status !== "accepted") throw new Error("not accepted");
  let update = 0;
  for (let i = 0; i < CONTACT_RATE_LIMITS.perMinute; i++)
    f.send(first.contact.id, update++);
  expect(f.admit().status).toBe("rate_limited");
  expect(f.admit("43").status).toBe("accepted");
  f.clock.at += 60_001;
  expect(f.admit().status).toBe("accepted");
  for (
    let i = CONTACT_RATE_LIMITS.perMinute;
    i < CONTACT_RATE_LIMITS.perDay;
    i++
  )
    f.send(first.contact.id, update++);
  f.clock.at += 60_001;
  expect(f.admit().status).toBe("rate_limited");
  f.clock.at += 86_400_000;
  expect(f.admit().status).toBe("accepted");
});

it("refuses a contact over its token budget after the block and rate checks", async () => {
  const exhausted = new Set<string>();
  const f = await fixture((contact) => exhausted.has(contact.platformUserId));
  expect(f.admit().status).toBe("accepted");
  exhausted.add("42");
  const refused = f.admit();
  expect(refused).toMatchObject({ status: "over_budget" });
  expect(f.admit("43").status).toBe("accepted");
  const id = (refused as { contact: { id: string } }).contact.id;
  for (let i = 0; i < CONTACT_RATE_LIMITS.perMinute; i++) f.send(id, 900 + i);
  expect(f.admit().status).toBe("rate_limited");
  f.contacts.setBlocked("shop", id, true);
  expect(f.admit().status).toBe("blocked");
});

it("lists a contact's messages with the agent's answers, oldest first", async () => {
  const f = await fixture();
  const admission = f.admit();
  const other = f.admit("43");
  if (admission.status !== "accepted" || other.status !== "accepted")
    throw new Error("not admitted");
  f.send(admission.contact.id, 1);
  f.send(other.contact.id, 2);
  f.send(admission.contact.id, 3);
  const first = f.tasks.claimNext("shop")!;
  f.tasks.finish(first.id, "completed", { ok: true, output: "Hi Ana" }, true);
  const conversation = f.tasks.contactConversation(
    "shop",
    admission.contact.id,
  );
  expect(
    conversation.map(({ status, response }) => [status, response]),
  ).toEqual([
    ["completed", "Hi Ana"],
    ["queued", null],
  ]);
  expect(
    f.tasks.contactConversation("shop", admission.contact.id, 1),
  ).toHaveLength(1);
});

it("deletes a finished conversation but keeps the contact and its block", async () => {
  const f = await fixture();
  const admission = f.admit();
  const other = f.admit("43");
  if (admission.status !== "accepted" || other.status !== "accepted")
    throw new Error("not admitted");
  const id = admission.contact.id;
  f.send(id, 1);
  f.send(other.contact.id, 2);
  expect(f.contacts.isAnswering("shop", id)).toBe(true);
  expect(f.contacts.deleteConversation("shop", id)).toBe(false);
  const task = f.tasks.claimNext("shop")!;
  f.tasks.finish(task.id, "completed", { ok: true, output: "Hi" }, true);
  f.contacts.setBlocked("shop", id, true);
  expect(f.contacts.deleteConversation("shop", id)).toBe(true);
  expect(f.tasks.contactConversation("shop", id)).toEqual([]);
  expect(f.tasks.contactConversation("shop", other.contact.id)).toHaveLength(1);
  expect(f.contacts.get("shop", id)?.blockedAt).not.toBeNull();
});

it("finds conversations without messages since a time", async () => {
  const f = await fixture();
  const old = f.admit();
  const recent = f.admit("43");
  f.admit("44");
  if (old.status !== "accepted" || recent.status !== "accepted")
    throw new Error("not admitted");
  f.send(old.contact.id, 1);
  f.clock.at = 5_000_000;
  f.send(recent.contact.id, 2);
  expect(f.contacts.staleConversations("shop", 2_000_000)).toEqual([
    old.contact.id,
  ]);
  expect(f.contacts.staleConversations("other", 9_000_000)).toEqual([]);
});

it("keeps messages for a person while the agent is paused for a contact", async () => {
  const f = await fixture();
  const admission = f.admit();
  if (admission.status !== "accepted") throw new Error("not admitted");
  const id = admission.contact.id;
  expect(f.contacts.requestHuman("shop", id, "Refund")).toBe(true);
  expect(f.contacts.requestHuman("shop", id, "Again")).toBe(false);
  expect(f.contacts.get("shop", id)).toMatchObject({ handoffReason: "Refund" });
  const paused = f.admit();
  expect(paused.status).toBe("handed_off");
  f.contacts.recordMessage(admission.contact, "in", "Hello?", "tg:1");
  f.contacts.recordMessage(admission.contact, "in", "Hello?", "tg:1");
  f.contacts.recordMessage(admission.contact, "out", "Hi, I am Bea.");
  expect(
    f.contacts.handoffMessages("shop", id).map((m) => [m.direction, m.content]),
  ).toEqual([
    ["in", "Hello?"],
    ["out", "Hi, I am Bea."],
  ]);
  f.contacts.setBlocked("shop", id, true);
  expect(f.admit().status).toBe("blocked");
  f.contacts.setBlocked("shop", id, false);
  expect(f.contacts.resumeAgent("shop", id)).toBe(true);
  expect(f.admit().status).toBe("accepted");
  expect(f.contacts.deleteConversation("shop", id)).toBe(true);
  expect(f.contacts.handoffMessages("shop", id)).toEqual([]);
});
