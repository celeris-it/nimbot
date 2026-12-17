import { createWebChatFiles } from "./chat/web-chat-files.js";
import { createWebChat } from "./chat/web-chat.js";
import { openSkills } from "./skills/skills.js";
import { createMcpSessions } from "./mcp/mcp-sessions.js";
import { openMcpAttemptStore } from "./mcp/mcp-attempt-store.js";
import { openGitCredentials } from "./git/git-credentials.js";
import { fileURLToPath } from "node:url";
import { readServerMode } from "./server-mode.js";
import { createProcessAgents } from "./processes/process-agents.js";
import { openAgentProcessStore } from "./processes/agent-process-store.js";
import { openProcessHostCredentials } from "./processes/process-host-credentials.js";
import { prepareStateSchema } from "../../../scripts/state-schema.mjs";
import { createDiscordAttachments } from "./discord/discord-attachments.js";
import { formatScheduleList } from "./schedules/chat-schedules.js";
import { taskOutcomeText } from "./telegram/bot.js";
import { createTelegramAttachments } from "./telegram/telegram-attachments.js";
import { createAgentTaskServices } from "./tasks/agent-task-services.js";
import {
  createHostTasks,
  createHostApprovals,
  createHostCancellation,
} from "./host/host-tasks.js";
import { withAgentInstructions } from "./agents/agent-instructions.js";
import { createSharedProviders } from "./providers/shared-providers.js";
import { prepareSharedEngine } from "./providers/shared-engine-state.js";
import {
  createAgentUsage,
  createHostUsage,
  openAgentUsage,
} from "./providers/agent-usage.js";
import { createHostMemories } from "./memory/host-memories.js";
import { createHostContacts } from "./contacts/host-contacts.js";
import {
  createHandoffTool,
  REQUEST_HUMAN_OPERATION,
} from "./contacts/contact-handoff.js";
import { openApprovalStore } from "./approvals/approval-store.js";
import { openAgentGrants } from "./peers/agent-grants.js";
import { openAgentNotes } from "./peers/agent-notes.js";
import { createPeerTools } from "./peers/peer-tools.js";
import { createDelegationExecution } from "./delegation/delegation-execution.js";
import { openApprovalRules } from "./approvals/approval-rules.js";
import { memoryOperationsForTask } from "./memory/memory-operations.js";
import type {
  ChatTask,
  DiscordConversation,
  DiscordDestination,
  DiscordQueuedTask,
  WhatsAppConversation,
  WhatsAppDestination,
  WhatsAppQueuedTask,
  RoutedTask,
} from "./tasks/task-queue.js";
import { openDiscordInbox } from "./discord/discord-inbox.js";
import { createRegisteredDiscord } from "./discord/registered-discord.js";
import { openOperationalAlertStore } from "./notifications/operational-alert-store.js";
import { createOperationalAlerts } from "./notifications/operational-alerts.js";
import { openNotificationStore } from "./notifications/notification-store.js";
import { createDurableNotifications } from "./notifications/durable-notifications.js";
import {
  createNotifications,
  type NotificationResult,
} from "./notifications/notifications.js";
import { createDiscordNotifications } from "./discord/discord-notifications.js";
import { log } from "./logger.js";
import { createRegisteredBots } from "./telegram/registered-bots.js";
import {
  CONTACT_NOTICES,
  openContactStore,
  type ContactStore,
} from "./contacts/contact-store.js";
import { createAgentAccess } from "./agents/agent-access.js";
import { createAgentAvatars } from "./agents/agent-avatars.js";
import {
  createExecutionHistory,
  notificationDelivery,
} from "./tasks/execution-history.js";
import {
  GLOBAL_LISTENING_CONCURRENCY,
  openTaskStore,
} from "./tasks/task-queue.js";
import { openScheduleStore } from "./schedules/schedule-store.js";
import {
  createScheduleAdmission,
  createScheduleSkipNotifier,
  createScheduler,
} from "./schedules/scheduler.js";
import { openBotSecrets } from "./telegram/bot-secret.js";
import { openDiscordSecrets } from "./discord/discord-secret.js";
import { openWhatsAppSecrets } from "./whatsapp/whatsapp-secret.js";
import { openWhatsAppInbox } from "./whatsapp/whatsapp-inbox.js";
import { createWhatsAppConfiguration } from "./whatsapp/whatsapp-configuration.js";
import { createWhatsAppNotifications } from "./whatsapp/whatsapp-notifications.js";
import { createWhatsAppAttachments } from "./whatsapp/whatsapp-attachments.js";
import { createRegisteredWhatsApp } from "./whatsapp/registered-whatsapp.js";
import { createWhatsAppWebhook } from "./whatsapp/whatsapp-webhook.js";
import { openMcpCatalog } from "./mcp/mcp-catalog.js";
import { openMcpCredentials } from "./mcp/mcp-credentials.js";
import { createMcpDiscovery } from "./mcp/mcp-discovery.js";
import { createMcpLocalRuntime } from "./mcp/mcp-local.js";
import { createMcpExecution } from "./mcp/mcp-execution.js";
import { createMcpTools } from "./mcp/mcp-tools.js";
import { createDiscordConfiguration } from "./discord/discord-configuration.js";
import { createBotTokenUpdate } from "./telegram/bot-token-update.js";
import { createTelegramLink } from "./telegram/agent-registration.js";
import { openAgentRegistry } from "./agents/agent-registry.js";
import { createAgentCreationTools } from "./agents/agent-creation-tools.js";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { getHostStatus } from "./host/agent-host.js";
import { serve } from "@hono/node-server";
import { createPanel, type PanelSessions } from "./panel/panel.js";
import {
  createPanelAuthentication,
  environmentPasswordHash,
} from "./panel/panel-authentication.js";
import { readPanelConfig, type PanelConfig } from "./panel/panel-config.js";
import { createBackups, readBackupMaxBytes } from "./backups/service.js";
import { readTaskTimeoutSeconds, taskWaitMs } from "./tasks/task-timeout.js";

async function openRuntime(
  panelConfig: PanelConfig,
  serverMode: ReturnType<typeof readServerMode>,
  backups: ReturnType<typeof createBackups>,
  sessions: PanelSessions,
  authentication: ReturnType<typeof createPanelAuthentication>,
) {
  let processStore: ReturnType<typeof openAgentProcessStore> | undefined;
  let processCredentials:
    Awaited<ReturnType<typeof openProcessHostCredentials>> | undefined;
  const taskTimeoutSeconds = readTaskTimeoutSeconds(process.env);
  const stateDir = serverMode.stateDirectory;
  let statePath;
  let taskStore;
  let usageStore!: ReturnType<typeof openAgentUsage>;
  let scheduleStore;
  let approvalStore;
  let approvalRules;
  let agentGrants;
  let agentNotes;
  let notificationStore;
  let operationalAlertStore;
  let discordInbox!: ReturnType<typeof openDiscordInbox>;
  let whatsappInbox!: ReturnType<typeof openWhatsAppInbox>;
  let contactStore!: ContactStore;
  let registry!: ReturnType<typeof openAgentRegistry>;
  let botSecrets;
  let discordSecrets;
  let whatsappSecrets;
  let gitCredentials;
  let skills: Awaited<ReturnType<typeof openSkills>> | undefined;
  let mcpCatalog;
  let mcpHistory;
  let mcpCredentials;
  let sharedEngine: Awaited<ReturnType<typeof prepareSharedEngine>>;
  try {
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    statePath = resolve(stateDir, "server.sqlite");
    prepareStateSchema(statePath, "server-process");
    registry = openAgentRegistry(statePath);
    {
      // Agents from before panel accounts, or from a restored backup, join the first administrator.
      const admin = authentication.oldestAdmin();
      if (admin) registry.adoptUnownedAgents(admin);
    }
    skills = await openSkills(stateDir, (id) => !!registry.get(id));
    sharedEngine = await prepareSharedEngine(stateDir, registry.listIds());
    {
      processStore = openAgentProcessStore(statePath);
      processCredentials = await openProcessHostCredentials(
        resolve(stateDir, "host-secrets"),
        processStore,
      );
    }
    gitCredentials = openGitCredentials(
      statePath,
      resolve(stateDir, "git-secrets"),
    );
    mcpHistory = openMcpAttemptStore(statePath);
    mcpCatalog = openMcpCatalog(
      statePath,
      (id) => !!registry.get(id),
      (id) => registry.get(id)?.globalListening === true,
    );
    mcpCredentials = await openMcpCredentials(
      mcpCatalog,
      resolve(stateDir, "mcp-secrets"),
    );
    if ((await mcpCredentials.cleanup()).cleanupPending)
      log.warn("mcp.credential_cleanup_pending");
    botSecrets = await openBotSecrets(resolve(stateDir, "bot-secrets"));
    discordSecrets = await openDiscordSecrets(
      resolve(stateDir, "discord-secrets"),
    );
    discordInbox = openDiscordInbox(statePath);
    whatsappSecrets = await openWhatsAppSecrets(
      resolve(stateDir, "whatsapp-secrets"),
    );
    whatsappInbox = openWhatsAppInbox(statePath);
    notificationStore = openNotificationStore(statePath);
    operationalAlertStore = openOperationalAlertStore(statePath);
    taskStore = openTaskStore(statePath);
    // Budgets count today's tokens in UTC, like the panel's usage overview.
    contactStore = openContactStore(statePath, Date.now, (contact) => {
      const agent = registry.get(contact.agentId);
      const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
      const exhausted = (budget: number | null, contactId: string | null) =>
        budget !== null &&
        usageStore.contactTokens(contact.agentId, contactId, today) >= budget;
      return (
        !!agent &&
        (exhausted(agent.contactTokenBudget, contact.id) ||
          exhausted(agent.contactsTokenBudget, null))
      );
    });
    usageStore = openAgentUsage(statePath);
    scheduleStore = openScheduleStore(statePath);
    approvalStore = openApprovalStore(statePath);
    // No operation is verified read-only yet, so persistent allow rules are unavailable.
    approvalRules = openApprovalRules(statePath, () => false);
    agentGrants = openAgentGrants(statePath, {
      exists: (id) => !!registry.get(id),
      telegramOwner: (id) => registry.get(id)?.ownerId ?? undefined,
      discordOwner: (id) => registry.getDiscordConnection(id)?.ownerId,
      whatsappOwner: (id) => registry.getWhatsAppConnection(id)?.ownerId,
    });
    agentNotes = openAgentNotes(statePath);
    // A task left running by the previous process cannot be proven finished.
    const interruptedTasks = taskStore.markRunningInterrupted();
    log.info("server.task_recovery_finished", { interruptedTasks });
    // Grants that no longer qualify (changed owner, removed agent) do not survive a restart.
    agentGrants.prune();
  } catch (error) {
    await skills?.close();
    gitCredentials?.close();
    mcpCatalog?.close();
    mcpHistory?.close();
    agentNotes?.close();
    agentGrants?.close();
    approvalRules?.close();
    approvalStore?.close();
    scheduleStore?.close();
    taskStore?.close();
    contactStore?.close();
    usageStore?.close();
    discordInbox?.close();
    whatsappInbox?.close();
    operationalAlertStore?.close();
    notificationStore?.close();
    registry?.close();
    processStore?.close();
    log.error("server.state_init_failed", {
      hint:
        error instanceof Error &&
        /^server(?:-process)?\.sqlite:/.test(error.message)
          ? error.message
          : "Check SERVER_STATE_DIR, writable storage and compatibility with the pinned OpenCode version.",
    });
    throw error;
  }
  const webChatFiles = createWebChatFiles(taskStore, stateDir);
  const fileRecoveryBefore = Date.now();
  let storesClosed = false;
  const closeStores = () => {
    if (storesClosed) return;
    storesClosed = true;
    gitCredentials.close();
    mcpCatalog.close();
    mcpHistory.close();
    agentNotes.close();
    agentGrants.close();
    approvalRules.close();
    approvalStore.close();
    scheduleStore.close();
    discordInbox.close();
    whatsappInbox.close();
    operationalAlertStore.close();
    notificationStore.close();
    taskStore.close();
    contactStore.close();
    usageStore.close();
    registry.close();
    processStore?.close();
  };
  let stopping = false;
  let closeRuntime: (() => Promise<void>) | undefined;
  try {
    const hosts = { read: (id: string) => processAgents!.readHost(id) };
    const hostContacts = createHostContacts((id) => hosts.read(id));
    /** Tells the owner on the first connected channel that a contact asked for a person. */
    async function notifyHandoff(
      agentId: string,
      contact: { id: string; name: string; handoffAt: number },
      reason: string,
    ) {
      const agent = registry.get(agentId);
      const channel =
        agent?.credentialRef && agent.ownerId
          ? "telegram"
          : registry.getDiscordConnection(agentId)
            ? "discord"
            : registry.getWhatsAppConnection(agentId)
              ? "whatsapp"
              : undefined;
      if (!agent || !channel) return;
      await notifications.send(
        agentId,
        `handoff-${contact.id}-${contact.handoffAt}`,
        channel,
        `${contact.name} asked ${agent.name} for a person${reason ? `: ${reason.slice(0, 300)}` : "."} The agent stopped answering them. Reply and resume it from Contacts in the panel.`,
      );
    }
    const handoffTool = createHandoffTool({
      contacts: contactStore,
      notifyOwner: notifyHandoff,
    });
    /** The Host goes first: a failure there leaves the Server's copy to retry. */
    async function deleteContactConversation(
      agentId: string,
      contactId: string,
    ) {
      if (!contactStore.get(agentId, contactId)) return "not_found" as const;
      if (contactStore.isAnswering(agentId, contactId)) return "busy" as const;
      const forgotten = await hostContacts.forget(agentId, contactId);
      if (forgotten !== "deleted") return forgotten;
      return contactStore.deleteConversation(agentId, contactId)
        ? ("deleted" as const)
        : ("busy" as const);
    }
    const runtimeReady = (id: string) => processAgents?.ready(id) ?? false;
    const agentAccess = (id: string) =>
      createAgentAccess(registry, id, () => runtimeReady(id), contactStore);
    const allowsWork = runtimeReady;
    async function inspectHost(id: string) {
      try {
        return await getHostStatus(await hosts!.read(id));
      } catch {
        return "unavailable" as const;
      }
    }
    const discord = createDiscordConfiguration(registry, discordSecrets);
    const linkTelegram = createTelegramLink(registry, botSecrets);
    const discordDelivery = createDiscordNotifications(discord.resolve);
    function linkedDiscord(id: string): DiscordConversation | undefined {
      const connection = registry.getDiscordConnection(id);
      const channelId = discordInbox.getBinding(id);
      if (!connection || !channelId) return undefined;
      return {
        platform: "discord",
        botId: connection.botId,
        ownerId: connection.ownerId,
        channelId,
      };
    }
    function matchesDiscord(task: DiscordDestination) {
      const current = linkedDiscord(task.agentId);
      return (
        current?.botId === task.origin.botId &&
        current.ownerId === task.origin.ownerId &&
        current.channelId === task.origin.channelId
      );
    }
    /** A global listening contact's DM with the agent's current Discord bot. */
    function servesDiscordContact(task: DiscordDestination) {
      return (
        task.contactId !== undefined &&
        registry.get(task.agentId)?.globalListening === true &&
        registry.getDiscordConnection(task.agentId)?.botId ===
          task.origin.botId &&
        contactStore.isActive(
          task.agentId,
          task.contactId,
          "discord",
          task.origin.ownerId,
        )
      );
    }
    function discordAdmit(task: DiscordDestination) {
      return (
        runtimeReady(task.agentId) &&
        (task.contactId === undefined
          ? matchesDiscord(task)
          : servesDiscordContact(task)) &&
        !!registry.getHostCredentialRef(task.agentId)
      );
    }
    const whatsapp = createWhatsAppConfiguration(registry, whatsappSecrets);
    const whatsappDelivery = createWhatsAppNotifications(
      whatsapp.resolve,
      (id) => registry.getWhatsAppConnection(id)?.lastInboundAt,
      fetch,
      Date.now,
      (agentId, contactId) => contactStore.get(agentId, contactId)?.lastSeenAt,
    );
    function linkedWhatsApp(id: string): WhatsAppConversation | undefined {
      const connection = registry.getWhatsAppConnection(id);
      if (!connection) return undefined;
      return {
        platform: "whatsapp",
        phoneNumberId: connection.phoneNumberId,
        ownerId: connection.ownerId,
      };
    }
    function matchesWhatsApp(task: WhatsAppDestination) {
      const current = linkedWhatsApp(task.agentId);
      return (
        current?.phoneNumberId === task.origin.phoneNumberId &&
        current.ownerId === task.origin.ownerId
      );
    }
    /** A global listening contact's chat with the agent's current number. */
    function servesWhatsAppContact(task: WhatsAppDestination) {
      const connection = registry.getWhatsAppConnection(task.agentId);
      return (
        task.contactId !== undefined &&
        registry.get(task.agentId)?.globalListening === true &&
        connection?.phoneNumberId === task.origin.phoneNumberId &&
        connection.ownerId !== task.origin.ownerId &&
        contactStore.isActive(
          task.agentId,
          task.contactId,
          "whatsapp",
          task.origin.ownerId,
        )
      );
    }
    function whatsappAdmit(task: WhatsAppDestination) {
      return (
        runtimeReady(task.agentId) &&
        (task.contactId === undefined
          ? matchesWhatsApp(task)
          : servesWhatsAppContact(task)) &&
        !!registry.getHostCredentialRef(task.agentId)
      );
    }
    async function sendDiscordTask(task: DiscordDestination, text: string) {
      if (!discordAdmit(task)) return "not_sent" as const;
      return notificationDelivery(
        await discordDelivery.sendTask(task, text, () => discordAdmit(task)),
      );
    }
    const executablePath = process.env.PATH || "/usr/local/bin:/usr/bin:/bin";
    const localRuntime = createMcpSessions(
      createMcpLocalRuntime(
        stateDir,
        executablePath,
        fileURLToPath(
          new URL("../../agent-host/dist/mcp-stdio.js", import.meta.url),
        ),
      ),
      mcpCatalog,
      mcpCredentials,
      mcpHistory,
    );
    const executeMcp = createMcpExecution({
      history: mcpHistory,
      localRuntime,
      catalog: mcpCatalog,
      credentials: mcpCredentials,
    });
    const usage = createAgentUsage(
      usageStore,
      createHostUsage(async (id) => {
        if (!hosts) throw new Error("Agent Host unavailable");
        return hosts.read(id);
      }),
    );
    const taskServices = createAgentTaskServices(
      async (id, { wake }) => {
        if (!hosts || !registry.get(id))
          throw new Error("Agent is unavailable");
        const host = await hosts!.read(id);
        const canReach = (task: RoutedTask) =>
          task.origin.platform === "delegated"
            ? false
            : task.origin.platform === "web"
              ? !!registry.get(task.agentId) && runtimeReady(task.agentId)
              : task.origin.platform === "discord"
                ? discordAdmit(task as DiscordQueuedTask)
                : task.origin.platform === "whatsapp"
                  ? whatsappAdmit(task as WhatsAppQueuedTask)
                  : task.contactId !== undefined
                    ? agentAccess(task.agentId).canServeContact(
                        task.origin.botId,
                        task.origin.chatId,
                        task.contactId,
                      )
                    : agentAccess(task.agentId).canExecute(
                        task.origin.botId,
                        registry.get(task.agentId)?.ownerId ?? 0,
                        task.origin.chatId,
                      );
        const peerTools = createPeerTools({
          agentId: id,
          grants: agentGrants,
          notes: agentNotes,
          tasks: taskStore,
          name: (agentId) => registry.get(agentId)?.name,
          canReach,
        });
        const agentCreationTools = createAgentCreationTools({
          agentId: id,
          registry,
          tasks: taskStore,
          canReach,
          create: (input) => processAgents!.registerDelegated(input),
          checkModel: (model) =>
            usage
              .checkModel(id, model)
              .catch(() => "model_unavailable" as const),
          setModel: (agentId, model) => usage.saveCheckedModel(agentId, model),
        });
        const mcpTools = createMcpTools({
          agentId: id,
          catalog: mcpCatalog,
          tasks: taskStore,
          rules: approvalRules,
          canReach,
          execute: executeMcp,
        });
        const canHandoff = (parent: ChatTask, target: string) =>
          canReach(parent) &&
          agentGrants.allows(
            parent.agentId,
            target,
            "delegate",
            parent.origin.platform,
          );
        const delegatedExecution = createDelegationExecution({
          agentId: id,
          tasks: taskStore,
          ready: () => {
            const agent = registry.get(id);
            const chatId = registry.getOwnerChat(id);
            return (
              !!agent &&
              agent.ownerId !== null &&
              agent.botId !== null &&
              chatId !== undefined &&
              agentAccess(id).canExecute(agent.botId, agent.ownerId, chatId)
            );
          },
          canReach,
          allowed: canHandoff,
        });
        return {
          agentId: id,
          concurrency: () =>
            registry.get(id)?.globalListening
              ? GLOBAL_LISTENING_CONCURRENCY
              : 1,
          canClaim: () => allowsWork(id),
          webAvailable: () => !!registry.get(id) && runtimeReady(id),
          prepareModel: () => usage.prepare(id),
          recordUsage: (taskId, hostId, reading) =>
            usage.record(id, taskId, hostId, reading),
          store: taskStore,
          ownerId: () => registry.get(id)?.ownerId ?? 0,
          schedules: { store: scheduleStore },
          onScheduleOutcome: async (scheduleId: string) =>
            await operationalAlerts?.scheduleOutcome(id, scheduleId),
          approvals: { store: approvalStore, rules: approvalRules },
          notificationStore,
          approvalReach: canReach,
          approvalRoute: (task) =>
            task.origin.platform === "delegated"
              ? delegatedExecution.parent(task)
              : task,
          toolPolicy: {
            canExecute: (task) => task.agentId === id && canReach(task),
            allowedOperations: (task) => [
              ...memoryOperationsForTask(task),
              ...peerTools.operations(task),
              ...agentCreationTools.operations(task),
              ...mcpTools.operations(task),
              ...(task.contactId === undefined
                ? []
                : [REQUEST_HUMAN_OPERATION]),
            ],
            globalListening: () => registry.get(id)?.globalListening === true,
            onIssue: mcpTools.snapshot,
          },
          toolHandlers: (guard) => [
            ...peerTools.handlers(guard),
            ...agentCreationTools.handlers(guard),
            handoffTool,
          ],
          resolveToolHandler: mcpTools.resolveCatalog,
          delegation: {
            canHandoff,
            canExecute: delegatedExecution.canExecute,
            wake,
          },
          run: withAgentInstructions(
            createHostTasks(
              host,
              fetch,
              undefined,
              taskWaitMs(taskTimeoutSeconds),
            ),
            () => registry.taskInstructions(id),
          ),
          attachments: createTelegramAttachments(host),
          webFiles: webChatFiles.forHost(id, host),
          decide: createHostApprovals(host),
          access: agentAccess(id),
          discord: {
            admit: discordAdmit,
            attachments: createDiscordAttachments(host, discord.resolve),
            sendFile: discordDelivery.sendFile,
            sendText: discordDelivery.sendTask,
            sendTyping: discordDelivery.sendTyping,
            deliver: (task, outcome) =>
              sendDiscordTask(
                task,
                !outcome.ok &&
                  outcome.kind === "attachment_unavailable" &&
                  task.discordAttachment?.error === "multiple"
                  ? "Send one document at a time."
                  : !outcome.ok &&
                      outcome.kind === "attachment_unavailable" &&
                      task.discordAttachment?.error === "too_large"
                    ? "Documents must be 10 MiB or smaller."
                    : taskOutcomeText(outcome, task.scheduleName),
              ),
            sendApproval: discordDelivery.sendApproval,
            sendDelegation: (task, text, canSend) =>
              discordDelivery.sendTask(task, text, canSend),
          },
          whatsapp: {
            admit: whatsappAdmit,
            attachments: createWhatsAppAttachments(host, whatsapp.resolve),
            sendFile: whatsappDelivery.sendFile,
            sendText: whatsappDelivery.sendTask,
            sendTyping: whatsappDelivery.sendTyping,
            // A closed 24-hour window is recorded as not delivered; the reply stays in the panel.
            deliver: async (task, outcome) => {
              if (!whatsappAdmit(task)) return "not_sent";
              return notificationDelivery(
                await whatsappDelivery.sendTask(
                  task,
                  !outcome.ok &&
                    outcome.kind === "attachment_unavailable" &&
                    task.whatsappAttachment?.error === "too_large"
                    ? "Documents must be 10 MiB or smaller."
                    : taskOutcomeText(outcome, task.scheduleName),
                  () => whatsappAdmit(task),
                  `task:${task.id}:${outcome.ok ? (outcome.output === undefined ? "done" : "output") : outcome.kind}`,
                ),
              );
            },
            sendApproval: whatsappDelivery.sendApproval,
          },
        };
      },
      {
        store: taskStore,
        cancelHostTask: async (id, serverTaskId) => {
          const hostTaskId = taskStore.getHostTaskId(id, serverTaskId);
          if (!hostTaskId || !hosts) return;
          const host = await hosts!.read(id);
          const task = taskStore.getTask(serverTaskId);
          if (
            task?.agentId !== id ||
            task.status !== "running" ||
            task.origin.platform !== "delegated" ||
            !taskStore.getDelegation(
              task.origin.sourceAgentId,
              task.origin.delegationId,
            )?.cancellationRequested
          )
            return;
          await createHostCancellation(host)(hostTaskId);
        },
        targetStatus: (id) => {
          if (!registry.get(id)) return "deleted";
          if (!allowsWork(id)) return "paused";
          return "ready";
        },
      },
    );
    const avatars = createAgentAvatars(stateDir, (id) => !!registry.get(id));
    const registeredBots = hosts
      ? createRegisteredBots(
          registry,
          {
            statePath,
            taskStore,
            schedules: scheduleStore,
            tasks: (id) => taskServices.get(id),
            contacts: contactStore,
            taskWaitMs: taskWaitMs(taskTimeoutSeconds),
            allowsWork,
            runtimeReady,
            loadAvatar: avatars.get,
          },
          botSecrets,
          hosts,
        )
      : undefined;
    const requireAgent = (id: string) => {
      const agent = registry.get(id);
      if (!agent) throw new Error("Agent not found");
      return agent;
    };
    const registeredDiscord = createRegisteredDiscord(
      registry,
      discordSecrets,
      discordInbox,
      undefined,
      hosts
        ? {
            get: (id) => taskServices.get(id),
            inbox: discordInbox,
            contacts: contactStore,
            replyToContact: (agentId, contactId, origin, text) => {
              const task = { agentId, contactId, origin };
              return discordDelivery.sendTask(task, text, () =>
                servesDiscordContact(task),
              );
            },
            async listSchedules(agentId, origin) {
              const agent = registry.get(agentId);
              if (!agent) return;
              const task = { agentId, origin };
              await discordDelivery.sendTask(
                task,
                formatScheduleList(
                  scheduleStore.listByAgent(agentId),
                  agent.name,
                  "Ask in this chat to create a schedule. Manage schedules in this agent's panel.",
                ),
                () => matchesDiscord(task),
              );
            },
          }
        : undefined,
      avatars.get,
    );
    const registeredWhatsApp = createRegisteredWhatsApp({
      inbox: whatsappInbox,
      get: (id) => taskServices.get(id),
      async listSchedules(agentId, origin) {
        const agent = registry.get(agentId);
        if (!agent) return;
        const task = { agentId, origin };
        await whatsappDelivery.sendTask(
          task,
          formatScheduleList(
            scheduleStore.listByAgent(agentId),
            agent.name,
            "Ask in this chat to create a schedule. Manage schedules in this agent's panel.",
          ),
          () => matchesWhatsApp(task),
        );
      },
      replyToContact: (agentId, contactId, origin, text) => {
        const task = { agentId, contactId, origin };
        return whatsappDelivery.sendTask(task, text, () =>
          servesWhatsAppContact(task),
        );
      },
    });
    const whatsappWebhook = createWhatsAppWebhook({
      async connection(id) {
        const connection = registry.getWhatsAppConnection(id);
        if (!connection) return undefined;
        const { appSecret } = await whatsappSecrets.read(
          connection.credentialRef,
        );
        return {
          ...connection,
          appSecret,
          globalListening: registry.get(id)?.globalListening === true,
        };
      },
      accept: (id, identity, message) =>
        whatsappInbox.accept(id, identity, message),
      acceptContact(id, connection, message) {
        const admission = contactStore.admit({
          agentId: id,
          channel: "whatsapp",
          platformUserId: message.from,
          displayName: message.name,
        });
        if (admission.status === "blocked") return { duplicate: true };
        if (admission.status === "handed_off") {
          // A person answers from the panel; keep the message for them.
          contactStore.recordMessage(
            admission.contact,
            "in",
            message.content,
            `wa:${message.id}`,
          );
          return { duplicate: true };
        }
        if (admission.status !== "accepted") {
          const task = {
            agentId: id,
            contactId: admission.contact.id,
            origin: {
              platform: "whatsapp" as const,
              phoneNumberId: connection.phoneNumberId,
              ownerId: message.from,
            },
          };
          void whatsappDelivery
            .sendTask(
              task,
              CONTACT_NOTICES[admission.status],
              () => servesWhatsAppContact(task),
              `${admission.status}:${message.id}`,
            )
            .catch(() => {});
          return { duplicate: true };
        }
        return whatsappInbox.acceptContact(
          id,
          connection,
          message,
          admission.contact.id,
        );
      },
      received: (id) => registeredWhatsApp.received(id),
      answer: (id, reply) => registeredWhatsApp.answer(id, reply),
    });
    const processAgents: ReturnType<typeof createProcessAgents> =
      createProcessAgents({
        registry,
        store: processStore!,
        credentials: processCredentials!,
        botSecrets,
        schedules: scheduleStore,
        dataDirectory: stateDir,
        hostEntrypoint: fileURLToPath(
          new URL("../../agent-host/dist/serve.js", import.meta.url),
        ),
        executablePath,
        sharedEngineDirectory: sharedEngine.directory,
        purgeEngineSessions: sharedEngine.purge,
        taskTimeoutSeconds,
        playwrightBrowsersPath: process.env.PLAYWRIGHT_BROWSERS_PATH,
        beforeStop: async (id) => {
          await registeredBots?.stop(id);
          registeredDiscord.stop(id);
          registeredWhatsApp.stop(id);
          taskServices.stop(id);
        },
        afterStart: async (id) => {
          if (agentAccess(id).getSetup().bot === "linked")
            registeredBots?.start(id);
          void registeredDiscord.start(id);
          void registeredWhatsApp.start(id);
          await taskServices.wake([id]);
        },
        onUnexpectedExit: (id) => {
          taskServices.stop(id);
          log.warn("server.agent_host_exited", { agentId: id });
        },
        removeMcpAgentAccess: (id) => mcpCatalog.removeAgentAccess(id),
      });
    const notifications = createDurableNotifications(
      notificationStore,
      createNotifications({
        discord: discordDelivery,
        whatsapp: whatsappDelivery,
        ...(registeredBots ? { telegram: registeredBots.notifications } : {}),
      }),
    );
    const providers = createSharedProviders({
      directory: sharedEngine.directory,
      executablePath,
      conflicts: sharedEngine.conflicts,
      changed() {
        const ids = registry.listIds();
        for (const id of ids) usage.invalidate(id);
        void taskServices.wake(ids).catch(() => {});
        void operationalAlerts?.tick().catch(() => {});
      },
    });
    const operationalAlerts = registeredBots
      ? createOperationalAlerts({
          registry,
          tasks: taskStore,
          schedules: scheduleStore,
          store: operationalAlertStore,
          notifications,
          outbox: notificationStore,
          canNotify: registeredBots.canNotify,
          checkProviders: providers.checks,
          process: processAgents,
        })
      : undefined;
    const scheduler = createScheduler({
      store: scheduleStore,
      admit: hosts
        ? createScheduleAdmission(
            registry,
            hosts,
            undefined,
            allowsWork,
            (id) => {
              const origin = linkedDiscord(id);
              return origin && discordAdmit({ agentId: id, origin })
                ? origin
                : undefined;
            },
            (id) => {
              const origin = linkedWhatsApp(id);
              return origin && whatsappAdmit({ agentId: id, origin })
                ? origin
                : undefined;
            },
          )
        : async () => undefined,
      isOverlapping: taskStore.isScheduleOverlapping,
      kick: async (id) => {
        (await taskServices.get(id)).resume();
      },
      notifySkip: createScheduleSkipNotifier(
        notifications,
        {
          origin: linkedDiscord,
          send(agentId, origin, text) {
            const task = { agentId, origin };
            return discordDelivery.sendTask(task, text, () =>
              matchesDiscord(task),
            );
          },
        },
        {
          origin: linkedWhatsApp,
          send(agentId, origin, text) {
            const task = { agentId, origin };
            return whatsappDelivery.sendTask(task, text, () =>
              matchesWhatsApp(task),
            );
          },
        },
      ),
    });
    const panel = createPanel(
      panelConfig,
      {
        authentication,
        backups,
        gitCredentials,
        deploymentMode: serverMode.mode,
        rules: registry.rules,
        contacts: {
          list(agentId) {
            const date = new Date();
            const today = usageStore.tokensByContact(
              agentId,
              Date.UTC(
                date.getUTCFullYear(),
                date.getUTCMonth(),
                date.getUTCDate(),
              ),
            );
            const month = usageStore.tokensByContact(
              agentId,
              Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1),
            );
            return contactStore.list(agentId).map((contact) => ({
              ...contact,
              tokens: {
                today: today.get(contact.id) ?? 0,
                month: month.get(contact.id) ?? 0,
              },
            }));
          },
          setBlocked: contactStore.setBlocked,
          conversation: (agentId, contactId) =>
            contactStore.get(agentId, contactId)
              ? taskStore.contactConversation(agentId, contactId)
              : undefined,
          deleteConversation: deleteContactConversation,
          resumeAgent: (agentId, contactId) =>
            contactStore.resumeAgent(agentId, contactId),
          handoffMessages: (agentId, contactId) =>
            contactStore.handoffMessages(agentId, contactId),
          /** A person's reply from the panel, sent like the agent's answers. */
          async reply(agentId, contactId, text) {
            const contact = contactStore.get(agentId, contactId);
            if (!contact || contact.blockedAt !== null) return "not_found";
            let result: NotificationResult;
            if (contact.channel === "telegram") {
              if (!registeredBots) return "unavailable";
              result = await registeredBots.sendToContact(
                agentId,
                Number(contact.platformUserId),
                text,
              );
            } else if (contact.channel === "discord") {
              const connection = registry.getDiscordConnection(agentId);
              const channelId = taskStore.contactDiscordChannel(
                agentId,
                contactId,
              );
              if (!connection || !channelId) return "unavailable";
              const task = {
                agentId,
                contactId,
                origin: {
                  platform: "discord" as const,
                  botId: connection.botId,
                  ownerId: contact.platformUserId,
                  channelId,
                },
              };
              result = await discordDelivery.sendTask(task, text, () =>
                servesDiscordContact(task),
              );
            } else {
              const connection = registry.getWhatsAppConnection(agentId);
              if (!connection) return "unavailable";
              const task = {
                agentId,
                contactId,
                origin: {
                  platform: "whatsapp" as const,
                  phoneNumberId: connection.phoneNumberId,
                  ownerId: contact.platformUserId,
                },
              };
              result = await whatsappDelivery.sendTask(task, text, () =>
                servesWhatsAppContact(task),
              );
            }
            if (result.status !== "delivered")
              return result.reason === "window_closed"
                ? "window_closed"
                : "unavailable";
            contactStore.recordMessage(contact, "out", text);
            return "sent";
          },
        },
        skills,
        loadAvatar: avatars.get,
        async refreshAvatar(id) {
          const jobs: Promise<void>[] = [];
          if (registry.get(id)?.credentialRef && registeredBots)
            jobs.push(registeredBots.refreshAvatar(id));
          if (registry.getDiscordConnection(id))
            jobs.push(registeredDiscord.refreshAvatar(id));
          if (!jobs.length) throw new Error("No connected bots");
          const results = await Promise.allSettled(jobs);
          if (results.some((result) => result.status === "rejected"))
            throw new Error("Avatar update failed");
        },
        processAction: async (id, action) => {
          await processAgents![action](id);
        },
        mcp: {
          sessions: localRuntime,
          history: mcpHistory,
          catalog: mcpCatalog,
          credentials: mcpCredentials,
          agentExists: (id) => !!registry.get(id),
          discover: createMcpDiscovery(
            fetch,
            undefined,
            localRuntime,
            undefined,
            mcpHistory,
          ),
        },
        schedules: {
          store: scheduleStore,
          runNow: scheduler.runNow,
          ownerLinked: (id) => registry.getOwnerChat(id) !== undefined,
          discordOwnerLinked: (id) => !!linkedDiscord(id),
          whatsappLinked: (id) => !!linkedWhatsApp(id),
        },
        providers,
        chat: createWebChat(
          taskStore,
          stateDir,
          taskServices,
          (id) => !!registry.get(id) && runtimeReady(id),
        ),
        executions: createExecutionHistory(taskStore, stateDir, (ids) =>
          usageStore.costs(ids),
        ),
        usage: { ...usage, wake: (id) => taskServices.wake([id]) },
        approvals: { rules: approvalRules, history: approvalStore },
        delegations: {
          store: taskStore,
          cancel: (sourceId, id) => taskServices.cancelDelegation(sourceId, id),
        },
        peers: {
          grants: agentGrants,
          candidates: (id) => {
            const owner = registry.get(id)?.ownerId;
            if (owner == null) return [];
            return registry
              .listIds()
              .filter((other) => other !== id)
              .flatMap((other) => {
                const agent = registry.get(other);
                return agent && agent.ownerId === owner
                  ? [{ id: other, name: agent.name }]
                  : [];
              });
          },
        },
        memories: hosts
          ? createHostMemories((id) => hosts!.read(id))
          : undefined,
        discord: {
          status: (id) => ({
            state: registeredDiscord.getState(id),
            ownerLinked: discordInbox.getBinding(id) !== undefined,
          }),
          get: (id) => {
            const connection = registry.getDiscordConnection(id);
            return connection
              ? {
                  botId: connection.botId,
                  botUsername: connection.botUsername,
                  ownerId: connection.ownerId,
                }
              : undefined;
          },
          configure: async (id, ownerId, token) => {
            const result = await discord.configure(id, ownerId, token);
            await registeredDiscord.start(id);
            return result;
          },
          remove: async (id) => {
            const result = await discord.remove(id);
            registeredDiscord.stop(id);
            return result;
          },
          test: (id, requestId) =>
            notifications.send(
              id,
              requestId,
              "discord",
              "Nimbot Discord notification test.",
            ),
        },
        registerAgent: processAgents.register,
        agentOwnership: registry,
        connectTelegram: async (id, ownerId, token) => {
          await linkTelegram(id, ownerId, token);
          if (runtimeReady(id)) registeredBots?.start(id);
        },
        getAgentSetup: (id) => {
          const agent = registry.get(id);
          return agent
            ? {
                name: agent.name,
                botUsername: agent.botUsername,
                provisioning: processAgents!.setupStatus(id),
                botConnection: registeredBots?.getState(id),
                setupAccess: agentAccess(id).getSetup(),
                process: {
                  state: processAgents!.status(id),
                  desiredState: processStore!.getDesiredState(id),
                },
              }
            : undefined;
        },
        agentSettings: {
          get: (id) => {
            const agent = registry.get(id);
            return agent
              ? {
                  name: agent.name,
                  instructions: agent.instructions,
                  globalListening: agent.globalListening,
                  ...(agent.globalListening
                    ? {
                        global: {
                          referenceText: agent.referenceText,
                          contactTokenBudget: agent.contactTokenBudget,
                          contactsTokenBudget: agent.contactsTokenBudget,
                          contactRetentionDays: agent.contactRetentionDays,
                        },
                      }
                    : {}),
                }
              : undefined;
          },
          hostStatus: inspectHost,
          saveToken: async (id, token) => {
            requireAgent(id);
            await createBotTokenUpdate(id, registry, botSecrets)(token);
          },
          save: (id, name, instructions, global) => {
            const agent = requireAgent(id);
            registry.updateSettings(
              id,
              name,
              instructions,
              agent.globalListening ? global : undefined,
            );
          },
        },
        listAgentIds: () => registry.listIds(),
        whatsapp: {
          status: (id) => {
            const lastInboundAt =
              registry.getWhatsAppConnection(id)?.lastInboundAt ?? null;
            return {
              state: registeredWhatsApp.getState(id),
              lastInboundAt,
              windowOpen: whatsappDelivery.windowOpen(id),
            };
          },
          get: (id) => {
            const connection = registry.getWhatsAppConnection(id);
            return connection
              ? {
                  phoneNumberId: connection.phoneNumberId,
                  displayNumber: connection.displayNumber,
                  ownerId: connection.ownerId,
                  verifyToken: connection.verifyToken,
                }
              : undefined;
          },
          configure: async (id, settings) => {
            const result = await whatsapp.configure(id, settings);
            if (runtimeReady(id)) await registeredWhatsApp.start(id);
            return result;
          },
          remove: (id) => whatsapp.remove(id),
          test: (id, requestId) =>
            notifications.send(
              id,
              requestId,
              "whatsapp",
              "Nimbot WhatsApp notification test.",
            ),
        },
        whatsappWebhook,
        deleteAgent: async (id, deleteData) => {
          requireAgent(id);
          if (deleteData)
            await avatars.withPurge(id, () => processAgents.remove(id, true));
          else await processAgents.remove(id);
          operationalAlerts?.removeAgent(id);
          if ((await mcpCredentials.cleanup()).cleanupPending)
            log.warn("mcp.credential_cleanup_pending");
          await taskServices.wake([id]);
        },
      },
      Date.now,
      sessions,
    );
    let recoveringUsage = false;
    const background = new Set<Promise<unknown>>();
    function track(work: Promise<unknown>) {
      background.add(work);
      void work.finally(() => background.delete(work)).catch(() => {});
    }
    const refreshQueues = () => {
      if (stopping) return;
      track(taskServices.wake(usageStore.queuedAgents()).catch(() => {}));
      track(webChatFiles.cleanup().catch(() => {}));
      for (const id of taskStore.pendingWebExportAgents()) {
        if (registry.get(id) && runtimeReady(id))
          track(
            taskServices
              .get(id)
              .then((service) => service.recoverWebFiles())
              .catch(() => {}),
          );
      }
      if (recoveringUsage) return;
      recoveringUsage = true;
      track(
        usage
          .recover()
          .catch(() => {})
          .finally(() => {
            recoveringUsage = false;
          }),
      );
    };
    let usageTimer: ReturnType<typeof setInterval> | undefined;
    let retentionTimer: ReturnType<typeof setInterval> | undefined;
    let sweepingRetention = false;
    /** Deletes conversations idle longer than each global agent's retention. */
    const sweepContactRetention = () => {
      if (sweepingRetention || stopping) return;
      sweepingRetention = true;
      track(
        (async () => {
          for (const id of registry.listIds()) {
            const days = registry.get(id)?.contactRetentionDays;
            if (!days) continue;
            for (const contactId of contactStore.staleConversations(
              id,
              Date.now() - days * 86_400_000,
            ))
              // Busy or unreachable conversations are retried on the next sweep.
              if (
                stopping ||
                (await deleteContactConversation(id, contactId)) ===
                  "unavailable"
              )
                break;
          }
        })()
          .catch(() => log.warn("contacts.retention_failed"))
          .finally(() => {
            sweepingRetention = false;
          }),
      );
    };
    let closing: Promise<void> | undefined;
    closeRuntime = () => {
      if (closing) return closing;
      stopping = true;
      clearInterval(usageTimer);
      clearInterval(retentionTimer);
      // Stop admission before terminating Hosts. Their outstanding requests must
      // settle while stores are still open.
      const tasksStopped = taskServices.close();
      closing = (async () => {
        const results = await Promise.allSettled([
          skills?.close(),
          scheduler.close(),
          registeredDiscord.close(),
          registeredWhatsApp.close(),
          registeredBots?.close(),
          operationalAlerts?.close(),
          localRuntime.close(),
          processAgents.close(),
          providers.close(),
          tasksStopped,
        ]);
        while (background.size) await Promise.allSettled([...background]);
        if (results.some((result) => result.status === "rejected"))
          throw new Error("Could not stop every runtime service.");
        closeStores();
      })();
      return closing;
    };
    let started: Promise<void> | undefined;
    const start = () =>
      (started ??= (async () => {
        if (stopping) throw new Error("Runtime is closing.");
        await webChatFiles.cleanup();
        for (const id of registry.listIds())
          await webChatFiles
            .cleanupPartials(id, fileRecoveryBefore)
            .catch(() => {});
        await localRuntime.reconcile();
        const restored = await processAgents.restore();
        for (const result of restored)
          if (result.status === "rejected")
            log.warn("server.agent_host_restore_failed");
        if (stopping) return;
        track(
          taskServices.resumeDelegations(taskStore).catch(() => {
            log.warn("server.delegation_resume_failed");
          }),
        );
        track(
          taskServices.resumeDelegationResults(taskStore).catch(() => {
            log.warn("server.delegation_result_resume_failed");
          }),
        );
        track(taskServices.wake(taskStore.queuedWebAgents()));
        track(scheduler.start());
        operationalAlerts?.start();
        usageTimer = setInterval(refreshQueues, 30_000);
        usageTimer.unref();
        refreshQueues();
        retentionTimer = setInterval(sweepContactRetention, 3_600_000);
        retentionTimer.unref();
        sweepContactRetention();
      })());
    return { panel, close: closeRuntime, start };
  } catch (error) {
    if (closeRuntime) await closeRuntime();
    else {
      await skills?.close();
      closeStores();
    }
    throw error;
  }
}

async function main() {
  let panelConfig: PanelConfig;
  let serverMode: ReturnType<typeof readServerMode>;
  let buildId: string;
  let maxBytes: number;
  try {
    panelConfig = readPanelConfig(process.env);
    serverMode = readServerMode(process.env, panelConfig);
    readTaskTimeoutSeconds(process.env);
    maxBytes = readBackupMaxBytes(process.env);
    buildId = (
      await readFile(new URL("../../build-id", import.meta.url), "utf8")
    ).trim();
    if (!/^[a-f0-9]{64}$/.test(buildId))
      throw new Error("Build identity is invalid. Run pnpm build.");
  } catch (error) {
    log.error("server.config_invalid", {
      message:
        error instanceof Error
          ? error.message
          : "Invalid server configuration.",
    });
    process.exitCode = 1;
    return;
  }
  const authentication = createPanelAuthentication(
    serverMode.stateDirectory,
    await environmentPasswordHash(process.env),
  );
  async function reloadAuthentication() {
    try {
      await authentication.reload();
    } catch (error) {
      log.error("server.authentication_invalid", {
        message:
          error instanceof Error
            ? error.message
            : "Cannot read panel authentication state.",
      });
      throw error;
    }
  }
  const sessions: PanelSessions = new Map();
  let runtime: Awaited<ReturnType<typeof openRuntime>> | undefined;
  const requests = new Set<Promise<void>>();
  let terminating = false;
  const backups = createBackups({
    stateDir: serverMode.stateDirectory,
    buildId,
    maxBytes,
    async pause() {
      while (requests.size) await Promise.all([...requests]);
      await runtime?.close();
      runtime = undefined;
    },
    async resume() {
      if (terminating) throw new Error("Server is shutting down.");
      if (runtime) throw new Error("Previous runtime has not stopped.");
      await reloadAuthentication();
      runtime = await openRuntime(
        panelConfig,
        serverMode,
        backups,
        sessions,
        authentication,
      );
    },
    async activateRuntime() {
      if (terminating || !runtime) throw new Error("Runtime is unavailable.");
      await runtime.start();
    },
    invalidateSessions: () => sessions.clear(),
  });
  const fallback = createPanel(
    panelConfig,
    {
      deploymentMode: serverMode.mode,
      authentication,
      backups,
    },
    Date.now,
    sessions,
  );
  let startup = Promise.resolve();
  const server = serve({
    hostname: panelConfig.hostname,
    port: panelConfig.port,
    async fetch(request) {
      const panel = runtime && !backups.maintenance ? runtime.panel : fallback;
      // Backup control requests must remain available while business requests
      // finish. Tracking begins synchronously before dispatch to the runtime.
      if (
        panel === fallback ||
        /^\/(?:api\/backups(?:\/|$)|assets\/|login$|setup$|api\/auth(?:\/|$)|api\/(?:login|logout|session)$)/.test(
          new URL(request.url).pathname,
        )
      )
        return panel.fetch(request);
      let done!: () => void;
      const completed = new Promise<void>((resolve) => {
        done = resolve;
      });
      requests.add(completed);
      try {
        return await panel.fetch(request);
      } finally {
        requests.delete(completed);
        done();
      }
    },
  });
  const stop = () => {
    if (terminating) return;
    terminating = true;
    server.close();
    if ("closeIdleConnections" in server) server.closeIdleConnections();
    void (async () => {
      await startup;
      await backups.settled();
      while (requests.size) await Promise.all([...requests]);
      await runtime?.close();
    })().catch(() => {
      log.error("server.runtime_stop_failed");
      process.exitCode = 1;
    });
  };
  server.on("error", () => {
    log.error("server.panel_start_failed", {
      hint: "Check PANEL_HOST and PANEL_PORT.",
    });
    stop();
    process.exitCode = 1;
  });
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  log.info("server.panel_listening", { origin: panelConfig.origin });
  startup = (async () => {
    try {
      await backups.initialize();
      if (terminating) return;
      await reloadAuthentication();
      runtime = await openRuntime(
        panelConfig,
        serverMode,
        backups,
        sessions,
        authentication,
      );
      if (!terminating) await runtime.start();
      if (!terminating) backups.activate();
    } catch {
      backups.failMaintenance();
      try {
        await runtime?.close();
        runtime = undefined;
      } catch {
        log.error("server.runtime_stop_failed");
      }
      log.error("server.runtime_start_failed", {
        hint: "Check persisted state, panel-auth permissions and password hash, and backup recovery before starting work.",
      });
    }
  })();
  await startup;
}

await main();
