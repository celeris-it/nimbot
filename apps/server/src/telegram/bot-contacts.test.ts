import { expect, it } from "vitest";
import { createBot, type TelegramContacts } from "./bot.js";
import { createBotTasks } from "../tasks/bot-tasks.js";
import { openTaskStore } from "../tasks/task-queue.js";
import type { BotAccess } from "../agents/agent-access.js";
import type { HostTaskExecution } from "../host/host-tasks.js";

const OWNER = 42;

function setup() {
  const store = openTaskStore(":memory:");
  const blocked = new Set<number>();
  const limited = new Set<number>();
  const overBudget = new Set<number>();
  const handedOff = new Set<number>();
  const contactIds = new Map<number, string>();
  const access: BotAccess = {
    canActivate: () => true,
    canExecute: (_bot, _owner, chatId) => chatId === OWNER,
    canServeContact: (_bot, chatId, contactId) =>
      !blocked.has(chatId) && contactIds.get(chatId) === contactId,
  };
  const executions: { prompt: string; execution?: HostTaskExecution }[] = [];
  const tasks = createBotTasks({
    store,
    agentId: "shop",
    ownerId: () => OWNER,
    run: async (prompt, _progress, _signal, _approval, execution) => {
      executions.push({ prompt, execution });
      return `answer to ${prompt}`;
    },
    access,
  });
  const admit = (user: { id: number }) =>
    blocked.has(user.id)
      ? "blocked"
      : limited.has(user.id)
        ? "rate_limited"
        : overBudget.has(user.id)
          ? "over_budget"
          : handedOff.has(user.id)
            ? "handed_off"
            : "accepted";
  const contacts: TelegramContacts = {
    admit,
    submit(botId, chatId, userId, _name, prompt, updateId) {
      const status = admit({ id: userId });
      if (status !== "accepted") return status;
      if (!contactIds.has(userId)) contactIds.set(userId, `contact-${userId}`);
      return tasks.submit(
        botId,
        chatId,
        prompt,
        updateId,
        undefined,
        contactIds.get(userId),
      );
    },
  };
  const bot = createBot(
    {
      telegramBotToken: "123:fake_test_token",
      agent: { id: "shop", name: "Shop", ownerId: OWNER },
      contacts,
    },
    () => {},
    tasks.submit,
    undefined,
    async () => "ready",
    access,
    tasks.control,
    tasks.approvals,
  );
  bot.botInfo = {
    id: 123,
    is_bot: true,
    first_name: "Shop",
    username: "shop_bot",
    can_join_groups: false,
    can_read_all_group_messages: false,
    supports_inline_queries: false,
    can_connect_to_business: false,
    has_main_web_app: false,
    has_topics_enabled: false,
    allows_users_to_create_topics: false,
    can_manage_bots: false,
    supports_join_request_queries: false,
  };
  tasks.attach(bot);
  const sent: { chatId: number; text: string }[] = [];
  bot.api.config.use(async (_prev, method, payload) => {
    if (method === "sendMessage" && "text" in payload && "chat_id" in payload)
      sent.push({
        chatId: Number(payload.chat_id),
        text: String(payload.text),
      });
    return {
      ok: true,
      result: {
        message_id: 1,
        date: 0,
        chat: { id: 1, type: "private", first_name: "x" },
        text: "",
      },
    } as Awaited<ReturnType<typeof _prev>>;
  });
  let update = 0;
  const send = (
    text: string,
    userId: number,
    chat: "private" | "group" = "private",
  ) =>
    bot.handleUpdate({
      update_id: ++update,
      message: {
        message_id: update,
        date: 0,
        from: { id: userId, is_bot: false, first_name: `User ${userId}` },
        chat:
          chat === "private"
            ? { id: userId, type: "private", first_name: `User ${userId}` }
            : { id: -100, type: "group", title: "Group" },
        text,
        ...(text.startsWith("/")
          ? {
              entities: [
                { type: "bot_command", offset: 0, length: text.length },
              ],
            }
          : {}),
      },
    });
  return {
    send,
    sent,
    executions,
    blocked,
    limited,
    overBudget,
    handedOff,
    idle: () => tasks.idle(),
    close: () => {
      void tasks.close?.();
      store.close();
    },
  };
}

it("answers each contact in its own chat and conversation, and the owner as before", async () => {
  const f = setup();
  await f.send("hi from ana", 7);
  await f.idle();
  await f.send("hi from bo", 8);
  await f.idle();
  await f.send("owner question", OWNER);
  await f.idle();
  expect(
    f.executions.map(({ prompt, execution }) => [
      prompt,
      execution?.contactKey,
    ]),
  ).toEqual([
    ["hi from ana", "contact-7"],
    ["hi from bo", "contact-8"],
    ["owner question", undefined],
  ]);
  expect(f.sent).toEqual(
    expect.arrayContaining([
      { chatId: 7, text: "answer to hi from ana" },
      { chatId: 8, text: "answer to hi from bo" },
      { chatId: OWNER, text: "answer to owner question" },
    ]),
  );
});

it("ignores groups and blocked contacts, refuses commands and non-text, and slows down floods", async () => {
  const f = setup();
  await f.send("group message", 7, "group");
  f.blocked.add(9);
  await f.send("blocked message", 9);
  await f.send("/plan take over", 7);
  await f.send("/start", 7);
  f.overBudget.add(8);
  await f.send("expensive", 8);
  f.handedOff.add(6);
  await f.send("is a person there?", 6);
  f.limited.add(7);
  await f.send("too many", 7);
  await f.idle();
  expect(f.executions).toEqual([]);
  expect(f.sent.map(({ chatId }) => chatId)).not.toContain(9);
  expect(f.sent.map(({ chatId }) => chatId)).not.toContain(6);
  expect(f.sent.map(({ text }) => text)).toEqual([
    "Command not available. Send a text message.",
    "Shop: send a message to start.",
    "I cannot answer more messages today. Please try again tomorrow.",
    "You are sending messages too quickly. Wait a moment and try again.",
  ]);
});
