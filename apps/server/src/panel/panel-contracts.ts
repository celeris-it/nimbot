import type { Contact } from "../contacts/contact-store.js";
import type { PanelDeps } from "./panel.js";
import type {
  Schedule,
  ScheduleRun,
  SCHEDULE_LIMITS,
} from "../schedules/schedule-store.js";
import type { ScheduleCadence } from "../schedules/schedule-time.js";
export type { Schedule, ScheduleRun } from "../schedules/schedule-store.js";
export type { ScheduleRunNowResult } from "../schedules/scheduler.js";
export type {
  ProviderSettings,
  DeviceLogin,
} from "../providers/provider-contracts.js";
export type {
  ExecutionDetail,
  ExecutionEntry,
  ExecutionPage,
} from "../tasks/execution-history.js";
export type { DelegationHistoryEntry } from "../tasks/task-queue.js";
export type DelegationHistory = ReturnType<
  import("../tasks/task-queue.js").TaskStore["listDelegations"]
>;
export type {
  McpAttemptEntry,
  McpAttemptPage,
} from "../mcp/mcp-attempt-store.js";
export type { McpDiagnostic } from "../mcp/mcp-diagnostics.js";
export type { McpDefinition } from "../mcp/mcp-catalog.js";
export type McpDefinitionDetail =
  import("../mcp/mcp-catalog.js").McpDefinition & {
    environment?: Record<string, string>;
    runtime?: import("../mcp/mcp-sessions.js").McpRuntimeStatus;
  };
export type {
  McpActivationResult,
  McpDiscoveryResult,
} from "../mcp/mcp-discovery.js";
export interface McpConnectionTestResult {
  definition: McpDefinitionDetail;
  discovery: import("../mcp/mcp-discovery.js").McpDiscoveryResult;
  activation: import("../mcp/mcp-discovery.js").McpActivationResult;
}
export type { McpExample } from "../mcp/mcp-examples.js";
export type McpDefinitionSummary = Pick<
  import("../mcp/mcp-catalog.js").McpDefinition,
  | "id"
  | "label"
  | "enabled"
  | "revision"
  | "blockedTools"
  | "toolSetup"
  | "credentialStatus"
> & { runtime?: import("../mcp/mcp-sessions.js").McpRuntimeStatus };
export interface McpCatalogList {
  definitions: McpDefinitionSummary[];
  examples: readonly import("../mcp/mcp-examples.js").McpExample[];
}
export interface McpAgentDefinition extends McpDefinitionSummary {
  accessEnabled: boolean;
  /** Present only for global listening agents, which use tools the owner enables one by one. */
  tools?: { name: string; access: "read" | "write" }[];
  grantedTools?: string[];
}

export interface ScheduleSettings {
  deliveryChannel: Schedule["deliveryChannel"];
  name: string;
  prompt: string;
  timeZone: string;
  cadence:
    | Exclude<ScheduleCadence, { kind: "interval" }>
    | { kind: "interval"; minutes: number };
}
export interface ScheduleList {
  schedules: (Schedule & {
    lastRun: ScheduleRun | null;
    recentRuns: ScheduleRun[];
  })[];
  limits: typeof SCHEDULE_LIMITS;
  ownerLinked: boolean;
  discordOwnerLinked: boolean;
  whatsappLinked: boolean;
  defaultTimeZone: string;
}

export interface ScheduleDefaults {
  timeZone: string;
}

/** Browser-safe metadata. These imports are erased; no server runtime is bundled. */
export type AgentSummary = NonNullable<
  ReturnType<NonNullable<PanelDeps["getAgentSetup"]>>
> & { id: string };
export interface PanelAuthStatus {
  setupRequired: boolean;
}

export type { GitCredential } from "../git/git-credentials.js";

export type {
  PanelRole,
  PanelUserSummary,
  PanelInvitationSummary,
  PanelInvitationStatus,
} from "./panel-authentication.js";

export interface PanelSessionUser {
  id: string;
  username: string;
  role: import("./panel-authentication.js").PanelRole;
}

export interface PanelUsers {
  users: import("./panel-authentication.js").PanelUserSummary[];
  invitations: import("./panel-authentication.js").PanelInvitationSummary[];
}

export interface PanelInvitationCreated {
  id: string;
  /** Shown once; only a digest of its token is saved. */
  link: string;
  expiresAt: number;
}

export interface PanelSession {
  authenticated: true;
  user: PanelSessionUser;
  deploymentMode: "native" | "docker";
  capabilities: {
    /** Manage panel accounts and invitations. */
    users?: boolean;
    /** Edit the MCP catalog; `mcp` alone allows per-agent access. */
    mcpCatalog?: boolean;
    /** Edit rules and skills shared by every agent. */
    sharedLibraries?: boolean;
    providers?: boolean;
    createAgent: boolean;
    mcp?: boolean;
    gitCredentials?: boolean;
    scheduleSettings?: boolean;
    rules?: boolean;
    skills?: boolean;
    executions?: boolean;
    chat?: boolean;
    backups?: boolean;
  };
}
export interface DiscordConversationStatus {
  state: "connecting" | "ready" | "reconnecting" | "failed" | "stopped";
  ownerLinked: boolean;
}
export interface WhatsAppConnectionStatus {
  state: "connected" | "stopped";
  /** Last owner message, in milliseconds; WhatsApp replies only within 24 hours of it. */
  lastInboundAt: number | null;
  windowOpen: boolean;
}
export interface WhatsAppPanelDetail {
  connection: {
    phoneNumberId: string;
    displayNumber: string;
    ownerId: string;
    verifyToken: string;
  } | null;
  status?: WhatsAppConnectionStatus;
  /** The URL to enter as the callback in Meta's webhook settings. */
  webhookUrl: string;
  /** Meta delivers only to a public HTTPS URL; loopback HTTP cannot work. */
  publicHttps: boolean;
}
/** A contact with its token usage; days and months start in UTC. */
export type PanelContact = Contact & {
  tokens: { today: number; month: number };
};

/** One contact message and the agent's answer, if any. */
export interface ContactMessage {
  id: string;
  status:
    "queued" | "running" | "completed" | "failed" | "interrupted" | "cancelled";
  createdAt: number;
  prompt: string;
  response: string | null;
}

/** A message between a contact and a person while the agent is paused. */
export interface HandoffMessage {
  id: string;
  direction: "in" | "out";
  content: string;
  createdAt: number;
}

/** Settings that only a global listening agent has; a null budget is unlimited. */
export interface GlobalAgentSettings {
  referenceText: string;
  contactTokenBudget: number | null;
  contactsTokenBudget: number | null;
  /** Days without messages after which a conversation is deleted; null keeps it. */
  contactRetentionDays: number | null;
}

export interface AgentDetail extends AgentSummary {
  whatsapp?: WhatsAppPanelDetail;
  discord?: {
    conversation?: DiscordConversationStatus;
    connection: { botId: string; botUsername: string; ownerId: string } | null;
  };
  settings?: {
    name: string;
    instructions: string;
    globalListening?: boolean;
    global?: GlobalAgentSettings;
  };
  hostState?: "ready" | "busy" | "unavailable";
  /** Panel account that manages the agent; null until an administrator assigns one. */
  owner?: { userId: string; username: string | null } | null;
  /** The agent whose tool call created this agent. */
  createdBy?: { id: string; name: string | null } | null;
  canCreateAgents?: boolean;
  capabilities: {
    edit: boolean;
    /** Administrators can reassign the owner and change agent permissions. */
    manageOwner?: boolean;
    managePermissions?: boolean;
    connectTelegram?: boolean;
    replaceToken: boolean;
    process?: { start: boolean; stop: boolean; restart: boolean };
    delete: boolean;
  };
}
export interface AgentDirectoryEntry extends AgentSummary {
  discord?: {
    connection: { botUsername: string } | null;
    conversation?: DiscordConversationStatus;
  };
  whatsapp?: { connection: { displayNumber: string } | null };
  optionCapabilities: {
    edit: boolean;
    discord: boolean;
  };
}
export interface PanelStatus {
  agents: AgentDirectoryEntry[];
}

export interface BackupOperation {
  id: string;
  kind: "export" | "restore" | "validate";
  phase: string;
  status: "running" | "ready" | "completed" | "failed";
  error?: string;
}

export interface BackupStatus {
  operation?: BackupOperation;
  download?: { id: string; createdAt: string };
  restore?: {
    id: string;
    manifest: { createdAt: string; buildId: string; totalBytes?: number };
  };
  maintenance: boolean;
  maxBytes: number;
}

export type { ChatExchange, ChatPage, ChatUpdates } from "../chat/web-chat.js";
