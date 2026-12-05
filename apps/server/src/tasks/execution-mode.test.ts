import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createWebChat } from "../chat/web-chat.js";
import { createBotTasks } from "./bot-tasks.js";
import { modeCommand, modeConfirmations } from "./execution-mode.js";
import { openTaskStore } from "./task-queue.js";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "nimbot-mode-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "server.sqlite");
  const store = openTaskStore(path);
  cleanup.push(() => store.close());
  return { dir, path, store };
}
const origin = {
  platform: "discord" as const,
  botId: "123",
  ownerId: "234",
  channelId: "345",
  messageId: "456",
};

it("recognizes exact commands and preserves multiline instructions", () => {
  expect(
    modeCommand(" /plan@nimbot_test_bot\nInvestigate\nthen explain "),
  ).toEqual({ mode: "plan", prompt: "Investigate\nthen explain" });
  expect(modeCommand("/build")).toEqual({ mode: "build", prompt: "" });
  for (const text of [
    "/planner",
    "/builder",
    "explain /plan",
    "/Plan",
    "/plan/code",
  ])
    expect(modeCommand(text)).toBeUndefined();
});

it("shares modes across channels, preserves queued snapshots and deduplicates before changing state", () => {
  const { store, path } = fixture();
  const old = store.enqueueWeb("a", "old task", randomUUID());
  const command = {
    agentId: "a",
    botId: 1,
    chatId: 2,
    prompt: "/plan",
    updateId: 1,
  };
  const control = store.enqueue(command);
  expect(control.confirmation).toBe(modeConfirmations.plan);
  expect(store.getTask(control.id)?.status).toBe("completed");
  const discord = store.enqueueDiscord({
    agentId: "a",
    origin,
    prompt: "investigate",
  });
  expect(store.getTask(discord.id)?.executionMode).toBe("plan");
  expect(store.getTask(old.id)?.executionMode).toBe("build");
  const requestId = randomUUID();
  store.enqueueWeb("a", "/build", requestId);
  expect(store.enqueue(command).duplicate).toBe(true);
  expect(store.enqueueWeb("a", "/build", requestId).duplicate).toBe(true);
  const reopened = openTaskStore(path);
  cleanup.push(() => reopened.close());
  const next = reopened.enqueueWeb("a", "execute", randomUUID());
  expect(reopened.getTask(next.id)?.executionMode).toBe("build");
  expect(reopened.claimNextTask("a")?.id).toBe(old.id);
  const other = reopened.enqueueWeb("b", "independent", randomUUID());
  expect(reopened.getTask(other.id)?.executionMode).toBe("build");
  const discordControl = reopened.enqueueDiscord({
    agentId: "a",
    origin: { ...origin, messageId: "457" },
    prompt: "/plan",
  });
  reopened.enqueueWeb("a", "/build", randomUUID());
  expect(
    reopened.enqueueDiscord({
      agentId: "a",
      origin: { ...origin, messageId: "457" },
      prompt: "/plan",
    }).duplicate,
  ).toBe(true);
  expect(reopened.getTask(discordControl.id)?.status).toBe("completed");
  const afterReplay = reopened.enqueueWeb("a", "still build", randomUUID());
  expect(reopened.getTask(afterReplay.id)?.executionMode).toBe("build");
});

it("keeps attached mode commands queued and rolls mode changes back if admission fails", () => {
  const { store } = fixture();
  const fileId = randomUUID();
  store.addChatFile({
    id: fileId,
    agentId: "a",
    direction: "input",
    name: "notes.txt",
    size: 10,
  });
  const task = store.enqueueWeb("a", "/plan", randomUUID(), [fileId]);
  expect(task).not.toHaveProperty("confirmation");
  expect(store.getTask(task.id)).toMatchObject({
    status: "queued",
    executionMode: "plan",
  });
  expect(() =>
    store.enqueueWeb("a", "/build", randomUUID(), [randomUUID()]),
  ).toThrow("Invalid chat attachments");
  const next = store.enqueueWeb("a", "investigate", randomUUID());
  expect(store.getTask(next.id)?.executionMode).toBe("plan");
  const telegram = store.enqueue({
    agentId: "a",
    botId: 1,
    chatId: 2,
    prompt: "/build",
    telegramDocument: {
      messageId: 1,
      fileId: "file",
      name: "notes.txt",
      size: 10,
      saveOnly: false,
    },
  });
  expect(store.getTask(telegram.id)).toMatchObject({
    status: "queued",
    executionMode: "build",
  });
  const discord = store.enqueueDiscord({
    agentId: "a",
    origin,
    prompt: "/plan",
    discordAttachment: { replyMessageId: "789" },
  });
  expect(store.getTask(discord.id)).toMatchObject({
    status: "queued",
    executionMode: "plan",
  });
});

it("handles web control messages without the Host and records localizable confirmations", async () => {
  const { store, dir } = fixture();
  const run = vi.fn(async () => "done");
  const service = createBotTasks({
    store,
    agentId: "a",
    ownerId: () => 1,
    webAvailable: () => true,
    run,
  });
  cleanup.push(() => service.close());
  const chat = createWebChat(
    store,
    dir,
    {
      get: async () => service,
      webApprovalList: () => [],
      answerWebApproval: async () => false,
    },
    () => true,
  );
  const saved = await chat.submit("a", "/plan", randomUUID());
  await service.idle();
  expect(run).not.toHaveBeenCalled();
  expect(chat.list("a").exchanges).toContainEqual(
    expect.objectContaining({
      id: saved.id,
      status: "completed",
      modeChange: "plan",
      response: { text: modeConfirmations.plan, partial: false },
    }),
  );
});

it("passes the command body and captured mode to the Host while retaining application tools", async () => {
  const { store } = fixture();
  const observed: { prompt: string; execution: unknown }[] = [];
  const service = createBotTasks({
    store,
    agentId: "a",
    ownerId: () => 1,
    webAvailable: () => true,
    toolPolicy: {
      canExecute: () => true,
      allowedOperations: () => ["fixture.write"],
    },
    async run(prompt, _progress, _signal, _approval, execution) {
      observed.push({ prompt, execution });
      return "done";
    },
  });
  cleanup.push(() => service.close());
  service.submitWeb(" /plan\nInvestigate\nthen explain", randomUUID());
  service.submitWeb("/build implement the plan", randomUUID());
  await service.idle();
  expect(observed).toEqual([
    {
      prompt: "Investigate\nthen explain",
      execution: expect.objectContaining({
        executionMode: "plan",
        tools: expect.objectContaining({ operations: ["fixture.write"] }),
      }),
    },
    {
      prompt: "implement the plan",
      execution: expect.objectContaining({ executionMode: "build" }),
    },
  ]);
});

it("confirms Discord mode changes without the Host and suppresses duplicate confirmations", async () => {
  const { store } = fixture();
  const sendText = vi.fn(async () => ({
    status: "delivered" as const,
    sentParts: 1,
  }));
  const run = vi.fn(async () => "done");
  const service = createBotTasks({
    store,
    agentId: "a",
    ownerId: () => 1,
    run,
    discord: {
      admit: () => true,
      sendText,
      sendTyping: async () => {},
      deliver: async () => {},
      sendApproval: async () => "1",
    },
  });
  cleanup.push(() => service.close());
  service.submitDiscord(origin, "/plan");
  service.submitDiscord(origin, "/plan");
  await service.idle();
  expect(run).not.toHaveBeenCalled();
  expect(sendText).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ agentId: "a", origin }),
    modeConfirmations.plan,
    expect.any(Function),
  );
});
