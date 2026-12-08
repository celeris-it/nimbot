import { createTelegramAttachments } from "./telegram-attachments.js";
import { log } from "../logger.js";
import { GrammyError } from "grammy";
import type { openAgentRegistry } from "../agents/agent-registry.js";
import type { openBotSecrets } from "./bot-secret.js";
import type { AgentHostConfig } from "../host/agent-host.js";
import { openChatBinding } from "./chat-binding.js";
import { createAgentAccess } from "../agents/agent-access.js";
import { createBot } from "./bot.js";
import { createHostApprovals, createHostTasks } from "../host/host-tasks.js";
import { createBotTasks } from "../tasks/bot-tasks.js";
import type { TaskStore } from "../tasks/task-queue.js";
import type { ScheduleStore } from "../schedules/schedule-store.js";
import { getHostStatus } from "../host/agent-host.js";
import { withAgentInstructions } from "../agents/agent-instructions.js";
import { DEFAULT_RETRY_DELAYS_MS, retryTransient } from "../retry.js";
import { createTelegramNotifications } from "./telegram-notifications.js";
import { syncTelegramAvatar } from "./telegram-avatar.js";
import type { ContactStore } from "../contacts/contact-store.js";
import type { TelegramContacts } from "./bot.js";

export interface RegisteredBotState {
  status:
    "not_started" | "connecting" | "polling" | "blocked" | "failed" | "stopped";
  failure?:
    | "setup_incomplete"
    | "credentials_unavailable"
    | "identity_mismatch"
    | "invalid_token"
    | "telegram_unavailable";
}
interface Connection {
  state: RegisteredBotState;
  controller: AbortController;
  bot?: ReturnType<typeof createBot>;
  tasks?: ReturnType<typeof createBotTasks>;
  done?: Promise<void>;
  finished: boolean;
}

/** Server-side bot connections: one long-polling loop per registered agent, isolated from the others. */
export function createRegisteredBots(
  registry: ReturnType<typeof openAgentRegistry>,
  config: {
    statePath: string;
    taskStore: TaskStore;
    schedules?: Pick<ScheduleStore, "listByAgent">;
    allowsWork?: (id: string) => boolean;
    runtimeReady: (id: string) => boolean;
    loadAvatar?: (id: string) => Promise<Buffer | undefined>;
    /** Upper bound for waiting on one task; omit for the default. */
    taskWaitMs?: number;
    /** Shared agent runner owned outside the Telegram polling lifecycle. */
    tasks?: (agentId: string) => Promise<ReturnType<typeof createBotTasks>>;
    /** Present when global listening agents may answer anyone. */
    contacts?: Pick<ContactStore, "admit" | "isActive" | "recordMessage">;
  },
  secrets: Pick<Awaited<ReturnType<typeof openBotSecrets>>, "read">,
  hosts: { read(id: string): Promise<AgentHostConfig> },
  request: typeof fetch = fetch,
  makeBot: typeof createBot = createBot,
  retryDelaysMs: readonly number[] = DEFAULT_RETRY_DELAYS_MS,
) {
  let closed = false;
  const connections = new Map<string, Connection>();
  async function run(id: string, connection: Connection) {
    let binding: ReturnType<typeof openChatBinding> | undefined;
    let credentialsLoaded = false;
    let stage = "credentials";
    let errorCode: number | undefined;
    let failureKind: string | undefined;
    try {
      const agent = registry.get(id);
      const ownerId = agent?.ownerId;
      if (
        !agent ||
        ownerId == null ||
        !agent.botId ||
        !agent.botUsername ||
        !agent.credentialRef ||
        !config.runtimeReady(id)
      ) {
        connection.state = { status: "blocked", failure: "setup_incomplete" };
        return;
      }
      const token = await secrets.read(agent.credentialRef);
      if (!/^\d+:[A-Za-z0-9_-]+$/.test(token))
        throw new Error("Invalid saved bot credential");
      const host = await hosts.read(id);
      credentialsLoaded = true;
      if (connection.controller.signal.aborted) return;
      binding = openChatBinding(config.statePath, { ...agent, ownerId });
      const access = createAgentAccess(
        registry,
        id,
        () => config.runtimeReady(id),
        config.contacts,
      );
      const tasks = config.tasks
        ? await config.tasks(id)
        : createBotTasks({
            store: config.taskStore,
            agentId: id,
            ownerId: () => registry.get(id)?.ownerId ?? ownerId,
            run: withAgentInstructions(
              createHostTasks(host, request, undefined, config.taskWaitMs),
              () => registry.taskInstructions(id),
            ),
            attachments: createTelegramAttachments(host, request),
            decide: createHostApprovals(host, request),
            access,
          });
      connection.tasks = tasks;
      const contactStore = config.contacts;
      const admitContact = (user: { id: number; name: string }) =>
        contactStore!.admit({
          agentId: id,
          channel: "telegram",
          platformUserId: String(user.id),
          displayName: user.name,
        });
      const contacts: TelegramContacts | undefined =
        agent.globalListening && contactStore
          ? {
              admit: (user) => admitContact(user).status,
              submit(botId, chatId, userId, name, prompt, updateId) {
                const admission = admitContact({ id: userId, name });
                if (admission.status === "handed_off")
                  // A person answers from the panel; keep the message for them.
                  contactStore!.recordMessage(
                    admission.contact,
                    "in",
                    prompt,
                    `tg:${updateId}`,
                  );
                if (admission.status !== "accepted") return admission.status;
                return tasks.submit(
                  botId,
                  chatId,
                  prompt,
                  updateId,
                  undefined,
                  admission.contact.id,
                );
              },
            }
          : undefined;
      const bot = makeBot(
        {
          telegramBotToken: token,
          contacts,
          schedules: config.schedules
            ? () => config.schedules!.listByAgent(id)
            : undefined,
          answerSchedule: tasks.answerSchedule,
          agent: {
            id,
            ownerId,
            get name() {
              return registry.get(id)?.name ?? agent.name;
            },
          },
        },
        () => {},
        tasks.submit,
        binding,
        () => getHostStatus(host, request),
        {
          ...access,
          canExecute: (...args) =>
            (config.allowsWork?.(id) ?? true) && access.canExecute(...args),
        },
        tasks.control,
        tasks.approvals,
      );
      connection.bot = bot;
      // Avoid init's automatic retries: one bounded identity check, without starting polling.
      // grammY's Node declarations use a legacy AbortSignal shim. Its client only
      // uses aborted/addEventListener, which the native Node signal implements.
      stage = "identity_check";
      const info = await retryTransient(
        () =>
          bot.api.getMe(
            AbortSignal.any([
              connection.controller.signal,
              AbortSignal.timeout(5000),
            ]) as unknown as Parameters<typeof bot.api.getMe>[0],
          ),
        connection.controller.signal,
        retryDelaysMs,
      );
      if (connection.controller.signal.aborted) return;
      if (
        !info.is_bot ||
        info.id !== agent.botId ||
        !info.username ||
        !access.canActivate(info.id, ownerId)
      ) {
        connection.state = { status: "failed", failure: "identity_mismatch" };
        return;
      }
      registry.bindBot(id, info.id, info.username);
      bot.botInfo = info;
      tasks.attach(bot);
      stage = "polling";
      await bot.start({
        allowed_updates: ["message", "callback_query"],
        onStart: async () => {
          if (connection.controller.signal.aborted) {
            await bot.stop();
            return;
          }
          connection.state = { status: "polling" };
          log.info("bot.polling", { agentId: id });
          tasks.resume();
          const loadAvatar = config.loadAvatar;
          if (loadAvatar) {
            const isCurrent = () =>
              !connection.controller.signal.aborted &&
              !connection.finished &&
              registry.get(id)?.credentialRef === agent.credentialRef;
            void syncTelegramAvatar(
              bot.api,
              info.id,
              () => loadAvatar(id),
              isCurrent,
              connection.controller.signal,
            ).catch(() => {
              if (isCurrent())
                log.warn("telegram.avatar_sync_failed", { agentId: id });
            });
          }
        },
      });
      if (!connection.controller.signal.aborted)
        connection.state = {
          status: "failed",
          failure: "telegram_unavailable",
        };
    } catch (error) {
      if (error instanceof GrammyError) {
        errorCode = error.error_code;
        failureKind =
          errorCode === 409 ? "polling_conflict" : "telegram_rejected";
      } else failureKind = "connection_error";
      if (!connection.controller.signal.aborted)
        connection.state = {
          status: "failed",
          failure: !credentialsLoaded
            ? "credentials_unavailable"
            : error instanceof GrammyError && error.error_code === 401
              ? "invalid_token"
              : "telegram_unavailable",
        };
    } finally {
      if (
        connection.state.status === "failed" ||
        connection.state.status === "blocked"
      )
        log.error("bot.connection_failed", {
          agentId: id,
          reason: connection.state.failure,
          stage,
          errorCode,
          failureKind,
        });
      if (!config.tasks) connection.tasks?.close();
      try {
        binding?.close();
      } catch {
        connection.state = {
          status: "failed",
          failure: "telegram_unavailable",
        };
      }
      if (connection.controller.signal.aborted)
        connection.state = { status: "stopped" };
      connection.finished = true;
    }
  }
  async function stop(id: string) {
    const connection = connections.get(id);
    if (!connection) return;
    connection.controller.abort();
    try {
      if (connection.bot?.isRunning()) await connection.bot.stop();
    } finally {
      await connection.done;
    }
  }
  /** The owner's chat, or a global listening contact's private chat when `contactChat` is set. */
  function notificationTarget(id: string, contactChat?: number) {
    const connection = connections.get(id);
    const agent = registry.get(id);
    const bot = connection?.bot;
    const chat = contactChat ?? registry.getOwnerChat(id);
    if (
      closed ||
      !agent ||
      !bot ||
      connection?.state.status !== "polling" ||
      !agent.credentialRef ||
      bot.botInfo.id !== agent.botId ||
      chat == null ||
      (contactChat === undefined
        ? chat !== agent.ownerId
        : !agent.globalListening ||
          !Number.isSafeInteger(contactChat) ||
          contactChat <= 0 ||
          contactChat === agent.ownerId)
    )
      return undefined;
    return {
      async send(text: string) {
        const current = registry.get(id);
        if (
          closed ||
          connection.controller.signal.aborted ||
          connection.state.status !== "polling" ||
          connections.get(id) !== connection ||
          current?.ownerId !== agent.ownerId ||
          current?.botId !== agent.botId ||
          current?.credentialRef !== agent.credentialRef ||
          (contactChat === undefined && registry.getOwnerChat(id) !== chat)
        )
          return false;
        await bot.api.sendMessage(
          chat,
          text,
          {},
          AbortSignal.any([
            connection.controller.signal,
            AbortSignal.timeout(10000),
          ]) as unknown as Parameters<typeof bot.api.sendMessage>[3],
        );
        return true;
      },
    };
  }
  return {
    notifications: createTelegramNotifications((id) => notificationTarget(id)),
    /** A person's reply to a global listening contact, sent from the panel. */
    sendToContact: (agentId: string, chatId: number, text: string) =>
      createTelegramNotifications((id) => notificationTarget(id, chatId)).send(
        agentId,
        text,
      ),
    canNotify: (id: string) => !!notificationTarget(id),
    start(id: string) {
      if (closed || connections.get(id)?.finished === false) return;
      const connection: Connection = {
        state: { status: "connecting" },
        controller: new AbortController(),
        finished: false,
      };
      connections.set(id, connection);
      connection.done = run(id, connection);
    },
    /** Re-applies the saved avatar over the bot's current profile photo. */
    async refreshAvatar(id: string) {
      const connection = connections.get(id);
      const loadAvatar = config.loadAvatar;
      const agent = registry.get(id);
      if (
        !loadAvatar ||
        !agent ||
        !connection?.bot ||
        connection.state.status !== "polling" ||
        connection.bot.botInfo.id !== agent.botId
      )
        throw new Error("Telegram connection is not ready");
      const bytes = await loadAvatar(id);
      if (!bytes) throw new Error("Avatar unavailable");
      await syncTelegramAvatar(
        connection.bot.api,
        agent.botId,
        async () => bytes,
        () =>
          !connection.controller.signal.aborted &&
          registry.get(id)?.credentialRef === agent.credentialRef,
        connection.controller.signal,
        true,
      );
    },
    getState(id: string): RegisteredBotState {
      return { ...(connections.get(id)?.state ?? { status: "not_started" }) };
    },
    stop,
    async close() {
      closed = true;
      const results = await Promise.allSettled(
        [...connections.keys()].map(stop),
      );
      if (results.some((result) => result.status === "rejected"))
        throw new Error("Could not stop all registered bot connections");
    },
  };
}
