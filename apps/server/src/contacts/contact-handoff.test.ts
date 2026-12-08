import { expect, it, vi } from "vitest";
import { createHandoffTool } from "./contact-handoff.js";
import type { Contact } from "./contact-store.js";
import type { RoutedTask } from "../tasks/task-queue.js";

const contact: Contact = {
  id: "contact-1",
  agentId: "shop",
  channel: "telegram",
  platformUserId: "42",
  displayName: "Ana",
  firstSeenAt: 1,
  lastSeenAt: 2,
  blockedAt: null,
  handoffAt: null,
  handoffReason: null,
};
const task = (contactId?: string) =>
  ({ agentId: "shop", ...(contactId ? { contactId } : {}) }) as RoutedTask;
const context = { invocationId: "i", signal: new AbortController().signal };

it("pauses a contact once, tells the owner, and refuses other tasks", async () => {
  let paused: number | null = null;
  const notifyOwner = vi.fn(async () => {});
  const tool = createHandoffTool({
    contacts: {
      get: (agentId, id) =>
        agentId === "shop" && id === contact.id
          ? { ...contact, handoffAt: paused }
          : undefined,
      requestHuman: () => {
        if (paused !== null) return false;
        paused = 10;
        return true;
      },
    },
    notifyOwner,
  });
  expect(tool.validate({ reason: "x".repeat(501) })).toBeUndefined();
  expect(tool.validate({ reason: "Refund", other: 1 })).toBeUndefined();
  expect(tool.validate({})).toEqual({ reason: "" });
  expect(tool.authorize!(task(), {})).toBe(false);
  expect(tool.authorize!(task("contact-2"), {})).toBe(false);
  expect(tool.authorize!(task(contact.id), {})).toBe(true);
  const args = tool.validate({ reason: " Wants a refund " })!;
  expect(await tool.execute(task(contact.id), args, context)).toMatchObject({
    status: "requested",
  });
  await tool.execute(task(contact.id), args, context);
  expect(notifyOwner).toHaveBeenCalledTimes(1);
  expect(notifyOwner).toHaveBeenCalledWith(
    "shop",
    { id: contact.id, name: "Ana", handoffAt: 10 },
    "Wants a refund",
  );
});
