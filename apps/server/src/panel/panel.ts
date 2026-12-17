import {
  localId,
  localForm,
  type createLocalProviders,
} from "../providers/local-providers.js";
import type { ContactStore } from "../contacts/contact-store.js";
import { createChatPanel } from "../chat/chat-panel.js";
import type { createWebChat } from "../chat/web-chat.js";
import { createSkillsPanel } from "../skills/skills-panel.js";
import { createGitPanel } from "../git/git-panel.js";
import type { GitCredentials } from "../git/git-credentials.js";
import { describePanelError, panelError } from "./panel-errors.js";
import { HostProviderError } from "../providers/host-providers.js";
import type { createAgentUsage } from "../providers/agent-usage.js";
import { modelSelection } from "../providers/usage-contracts.js";
import { z } from "zod";
import { HostMemoryError } from "../memory/host-memories.js";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { verifyPassword } from "./panel-auth.js";
import {
  STATIC_ADMIN,
  type PanelAuthentication,
  type PanelIdentity,
} from "./panel-authentication.js";
import type { HostStatus } from "../host/agent-host.js";
import type { PanelConfig } from "./panel-config.js";
import type {
  PanelAuthStatus,
  AgentDetail,
  GlobalAgentSettings,
  PanelContact,
  ContactMessage,
  HandoffMessage,
  PanelSession,
  PanelStatus,
  PanelUsers,
  PanelInvitationCreated,
  ScheduleList,
} from "./panel-contracts.js";
import {
  SCHEDULE_LIMITS,
  WebhookRateLimitError,
  type WebhookInvocation,
  ScheduleValidationError,
  type Schedule,
  type ScheduleInput,
  type ScheduleStore,
} from "../schedules/schedule-store.js";
import { validateCadence } from "../schedules/schedule-time.js";
import type { ScheduleRunNowResult } from "../schedules/scheduler.js";
import { isProviderId } from "../providers/provider-contracts.js";
import { parseForm, validated } from "./validate.js";
import {
  setupPasswordForm,
  loginForm,
  acceptInvitationForm,
  invitationForm,
  userChangeForm,
  passwordResetForm,
  passwordChangeForm,
  agentOwnerForm,
  agentPermissionsForm,
  approvalRuleForm,
  confirmForm,
  processForm,
  deleteAgentForm,
  delegationParams,
  discordConfigureForm,
  discordTestForm,
  whatsappConfigureForm,
  loginAttemptParams,
  peerGrantForm,
  scheduleForm,
  providerKeyForm,
  registerAgentForm,
  contactBlockForm,
  contactReplyForm,
  settingsForm,
  ruleForm,
  tokenForm,
  telegramConfigureForm,
} from "./panel-schemas.js";
import { createMcpPanel, type McpPanelDeps } from "../mcp/mcp-panel.js";
import { agentRules, RuleLimitError } from "../agents/agent-rules.js";
import { DiscordBotAlreadyAssigned } from "../agents/agent-registry.js";
import { InvalidDiscordBotToken } from "../discord/discord-identity.js";
import { WhatsAppNumberAlreadyAssigned } from "../agents/agent-registry.js";
import { InvalidWhatsAppCredentials } from "../whatsapp/whatsapp-identity.js";
import {
  WhatsAppOwnerIsAgentNumber,
  type WhatsAppSettings,
} from "../whatsapp/whatsapp-configuration.js";
import { BackupError, type createBackups } from "../backups/service.js";
import { Readable } from "node:stream";

export interface RegisteredAgentSettings {
  get(id: string):
    | {
        name: string;
        instructions: string;
        globalListening?: boolean;
        global?: GlobalAgentSettings;
      }
    | undefined;
  /** Global settings are kept when omitted and saved only for global listening agents. */
  save(
    id: string,
    name: string,
    instructions: string,
    global?: GlobalAgentSettings,
  ): void;
  saveToken?(id: string, token: string): Promise<void>;
  hostStatus?(id: string): Promise<HostStatus>;
}
/** A signed-in browser session. The epoch must match the account's current epoch. */
export interface PanelSessionRecord {
  userId: string;
  epoch: number;
  expires: number;
}
export type PanelSessions = Map<string, PanelSessionRecord>;
type PanelEnv = { Variables: { user: PanelIdentity } };

export interface PanelDeps {
  chat?: ReturnType<typeof createWebChat>;
  /** Panel ownership and permissions of agents. Members only reach agents they own. */
  agentOwnership?: Pick<
    ReturnType<typeof import("../agents/agent-registry.js").openAgentRegistry>,
    "get" | "setOwnerUser" | "setCanCreateAgents"
  >;
  authentication?: PanelAuthentication;
  backups?: ReturnType<typeof createBackups>;
  executions?: ReturnType<
    typeof import("../tasks/execution-history.js").createExecutionHistory
  >;
  deploymentMode?: "native" | "docker";
  processAction?: (
    id: string,
    action: "start" | "stop" | "restart",
  ) => Promise<void>;
  mcp?: McpPanelDeps;
  gitCredentials?: GitCredentials;
  schedules?: {
    store: Pick<
      ScheduleStore,
      | "webhookToken"
      | "authenticateWebhook"
      | "webhookLimited"
      | "rotateWebhookToken"
      | "get"
      | "create"
      | "update"
      | "setEnabled"
      | "remove"
      | "listByAgent"
      | "recentRuns"
      | "getDefaultTimeZone"
      | "setDefaultTimeZone"
    >;
    runNow(
      schedule: Schedule,
      webhook?: WebhookInvocation,
    ): Promise<ScheduleRunNowResult>;
    ownerLinked(agentId: string): boolean;
    discordOwnerLinked?(agentId: string): boolean;
    whatsappLinked?(agentId: string): boolean;
  };
  providers?: Omit<
    ReturnType<
      typeof import("../providers/shared-providers.js").createSharedProviders
    >,
    "checks" | "close" | "local"
  > & { local?: ReturnType<typeof createLocalProviders> };
  usage?: ReturnType<typeof createAgentUsage> & {
    wake(id: string): Promise<void>;
  };
  peers?: {
    grants: Pick<
      import("../peers/agent-grants.js").AgentGrants,
      "grant" | "revoke" | "list"
    >;
    /** Other agents with the same configured owner, for the target picker. */
    candidates(id: string): { id: string; name: string }[];
  };
  approvals?: {
    rules: Pick<
      import("../approvals/approval-rules.js").ApprovalRules,
      "create" | "revoke" | "list"
    >;
    history: Pick<
      import("../approvals/approval-store.js").ApprovalStore,
      "listByAgent"
    >;
  };
  delegations?: {
    store: Pick<
      import("../tasks/task-queue.js").TaskStore,
      "listDelegations" | "getDelegation"
    >;
    cancel(sourceAgentId: string, id: string): Promise<boolean>;
  };
  /** People who wrote to a global listening agent. */
  contacts?: Pick<ContactStore, "setBlocked"> & {
    list(agentId: string): PanelContact[];
    /** Undefined when the contact does not belong to the agent. */
    conversation(
      agentId: string,
      contactId: string,
    ): ContactMessage[] | undefined;
    deleteConversation(
      agentId: string,
      contactId: string,
    ): Promise<"deleted" | "busy" | "unavailable" | "not_found">;
    resumeAgent(agentId: string, contactId: string): boolean;
    handoffMessages(agentId: string, contactId: string): HandoffMessage[];
    reply(
      agentId: string,
      contactId: string,
      text: string,
    ): Promise<"sent" | "not_found" | "unavailable" | "window_closed">;
  };
  memories?: ReturnType<
    typeof import("../memory/host-memories.js").createHostMemories
  >;
  discord?: {
    status?(
      id: string,
    ): import("./panel-contracts.js").DiscordConversationStatus;
    get(
      id: string,
    ): { botId: string; botUsername: string; ownerId: string } | undefined;
    configure(
      id: string,
      ownerId: string,
      token: string,
    ): Promise<{ cleanupPending: boolean }>;
    remove(id: string): Promise<{ cleanupPending: boolean }>;
    test?(
      id: string,
      requestId: string,
    ): Promise<
      import("../notifications/notification-store.js").NotificationRecord
    >;
  };
  registerAgent?: (
    input: import("../telegram/agent-registration.js").AgentRegistrationInput,
  ) => Promise<{ agentId: string; provisioning: string }>;
  connectTelegram?: (
    id: string,
    ownerId: number,
    token: string,
  ) => Promise<void>;
  getAgentSetup?: (id: string) =>
    | {
        name: string;
        botUsername: string | null;
        provisioning: string;
        botConnection?: import("../telegram/registered-bots.js").RegisteredBotState;
        setupAccess?: import("../agents/agent-access.js").AgentSetupAccess;
        process?: {
          state: import("../processes/agent-process-manager.js").ProcessStatus;
          desiredState?: "running" | "stopped";
        };
      }
    | undefined;
  agentSettings?: RegisteredAgentSettings;
  rules?: ReturnType<typeof agentRules>;
  skills?: import("../skills/skills.js").Skills;
  listAgentIds?: () => string[];
  loadAvatar?: (id: string) => Promise<Buffer | undefined>;
  /** Re-applies the saved avatar to the agent's connected bots, replacing their current photos. */
  refreshAvatar?: (id: string) => Promise<void>;
  deleteAgent?: (agentId: string, deleteData: boolean) => Promise<void>;
  whatsapp?: {
    status(id: string): import("./panel-contracts.js").WhatsAppConnectionStatus;
    get(id: string):
      | {
          phoneNumberId: string;
          displayNumber: string;
          ownerId: string;
          verifyToken: string;
        }
      | undefined;
    configure(
      id: string,
      settings: WhatsAppSettings,
    ): Promise<{ cleanupPending: boolean }>;
    remove(id: string): Promise<{ cleanupPending: boolean }>;
    test?(
      id: string,
      requestId: string,
    ): Promise<
      import("../notifications/notification-store.js").NotificationRecord
    >;
  };
  /** Public Meta webhook routes, authenticated by signature rather than panel sessions. */
  whatsappWebhook?: Hono;
}

const ttl = 8 * 60 * 60 * 1000;
const cookieName = "nimbot_session";
const SESSIONS_PER_USER = 10;
const MAX_SESSIONS = 200;
const LOGIN_ATTEMPTS_PER_NAME = 5;
const LOGIN_ATTEMPTS_TOTAL = 50;
/** Installation-wide settings that only administrators manage. */
const ADMIN_API =
  /^\/api\/(?:providers|mcp|git-credentials|backups|users|invitations)(?:\/|$)|^\/api\/settings\/schedules$/;
/** Shared rules and skills reach every agent; members may read them but not change them. */
const SHARED_LIBRARY_API = /^\/api\/(?:rules|skills)(?:\/|$)/;
const ADMIN_PAGES =
  /^\/(?:providers|mcp|git-credentials|rules|skills|users)(?:\/|$)/;
const panelDist = new URL("../../../panel/dist/", import.meta.url);

export function createPanel(
  config: PanelConfig,
  deps: PanelDeps = {},
  now = Date.now,
  sessions: PanelSessions = new Map(),
) {
  const {
    registerAgent,
    getAgentSetup,
    agentSettings,
    listAgentIds,
    deleteAgent,
  } = deps;
  const app = new Hono<PanelEnv>();
  let attempts = 0;
  let windowEnd = 0;
  const nameAttempts = new Map<string, number>();
  const secure = config.origin.startsWith("https:");
  const authentication = deps.authentication;
  app.use(
    "*",
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'none'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        imgSrc: ["'self'", "data:"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
      },
      strictTransportSecurity: secure,
      referrerPolicy: "same-origin",
    }),
  );
  app.use("*", async (c, next) => {
    if (
      deps.backups?.maintenance &&
      ![
        "/login",
        "/api/login",
        "/api/auth/status",
        "/api/logout",
        "/logout",
        "/api/session",
        "/settings",
      ].includes(c.req.path) &&
      !c.req.path.startsWith("/api/backups") &&
      !c.req.path.startsWith("/assets/")
    ) {
      c.header("Retry-After", "5");
      return c.json({ error: "Nimbot is in maintenance mode." }, 503);
    }
    await next();
  });
  // This exact POST route authenticates independently of panel cookies and Origin.
  app.post(
    "/hooks/schedules/:scheduleId",
    async (c, next) => {
      c.header("Cache-Control", "no-store");
      const id = c.req.param("scheduleId");
      const token =
        c.req.header("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/i)?.[1] ??
        "";
      if (!deps.schedules?.store.authenticateWebhook(id, token))
        return c.json({ error: "Invalid webhook credentials." }, 401);
      await next();
    },
    bodyLimit({
      maxSize: 16384,
      onError: (c) => c.json({ error: "Webhook payload exceeds 16 KiB." }, 413),
    }),
    async (c) => {
      const schedules = deps.schedules!;
      const id = c.req.param("scheduleId");
      const schedule = schedules.store.get(id);
      if (!schedule || !getAgentSetup?.(schedule.agentId))
        return c.json({ error: "Schedule not found." }, 404);
      if (!schedule.enabled)
        return c.json({ error: "Schedule is paused." }, 409);
      const body = await c.req.text();
      let payload = "";
      if (body) {
        if (
          c.req.header("Content-Type")?.split(";")[0]?.trim().toLowerCase() !==
          "application/json"
        )
          return c.json(
            { error: "Use application/json for webhook payloads." },
            415,
          );
        try {
          payload = JSON.stringify(JSON.parse(body));
        } catch {
          return c.json({ error: "Webhook payload must be valid JSON." }, 400);
        }
      }
      const limited = (error: string) => {
        c.header("Retry-After", "60");
        return c.json({ error }, 429);
      };
      // Reject before admission so limited requests never contact the Host.
      if (schedules.store.webhookLimited(id))
        return limited("Too many webhook requests. Try again in one minute.");
      try {
        const token = c.req.header("Authorization")!.slice(7);
        const { outcome } = await schedules.runNow(schedule, {
          token,
          payload,
        });
        // Run and task identifiers stay inside the panel.
        if (outcome === "enqueued") return c.json({ outcome }, 202);
        if (outcome === "unavailable")
          return c.json(
            { outcome, error: "Scheduled execution is unavailable." },
            503,
          );
        return c.json(
          {
            outcome,
            error:
              outcome === "changed"
                ? "Schedule changed during the request. Try again."
                : "Not run: the agent is unavailable or its owner chat is not linked.",
          },
          409,
        );
      } catch (error) {
        if (!(error instanceof WebhookRateLimitError)) throw error;
        return limited(error.message);
      }
    },
  );
  if (deps.whatsappWebhook) app.route("/whatsapp", deps.whatsappWebhook);
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (
      !["GET", "HEAD"].includes(c.req.method) &&
      c.req.header("Origin") !== config.origin
    )
      return c.json(panelError("origin_not_allowed"), 403);
    await next();
  });
  app.use("*", (c, next) => {
    // Uploads count bytes while streaming to disk. bodyLimit buffers chunked bodies.
    if (
      (c.req.path === "/api/backups/upload" && c.req.method === "POST") ||
      (c.req.method === "POST" &&
        /^\/api\/agents\/[^/]+\/chat\/files$/.test(c.req.path)) ||
      (deps.skills &&
        /^\/api\/(?:agents\/[^/]+\/)?skills(?:\/|$)/.test(c.req.path))
    )
      return next();
    return bodyLimit({
      maxSize: /^\/api\/mcp\/[^/]+$/.test(c.req.path) ? 1024 * 1024 : 65536,
      onError: (c) => c.json(panelError("request_too_large"), 413),
    })(c, next);
  });
  const entry = async (c: Context) => {
    try {
      return c.html(await readFile(new URL("index.html", panelDist), "utf8"));
    } catch {
      return c.text(
        "Panel assets are unavailable. Run pnpm build before starting the server.",
        503,
      );
    }
  };
  app.get("/assets/:file", async (c) => {
    const file = c.req.param("file");
    if (!/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*\.(js|css|woff2)$/.test(file))
      return c.notFound();
    try {
      const data = await readFile(new URL(`assets/${file}`, panelDist));
      return c.body(data, 200, {
        "Content-Type":
          extname(file) === ".js"
            ? "text/javascript; charset=utf-8"
            : extname(file) === ".woff2"
              ? "font/woff2"
              : "text/css; charset=utf-8",
      });
    } catch {
      return c.notFound();
    }
  });
  app.get("/login", (c) =>
    authentication && !authentication.ready
      ? c.json(panelError("authentication_unavailable"), 503)
      : entry(c),
  );
  app.get("/setup", entry);
  app.get("/invite", (c) =>
    authentication && !authentication.ready
      ? c.json(panelError("authentication_unavailable"), 503)
      : entry(c),
  );
  app.get("/api/auth/status", (c) => {
    if (authentication && !authentication.ready)
      return c.json(panelError("authentication_unavailable"), 503);
    return c.json({
      setupRequired: authentication?.pending ?? false,
    } satisfies PanelAuthStatus);
  });
  const createSession = (c: Context, user: PanelIdentity) => {
    for (const [id, session] of sessions)
      if (session.expires <= now()) sessions.delete(id);
    const own = [...sessions].filter(
      ([, session]) => session.userId === user.id,
    );
    if (own.length >= SESSIONS_PER_USER) sessions.delete(own[0]![0]);
    if (sessions.size >= MAX_SESSIONS)
      sessions.delete(sessions.keys().next().value!);
    const id = randomBytes(32).toString("hex");
    sessions.set(id, {
      userId: user.id,
      epoch: user.epoch,
      expires: now() + ttl,
    });
    setCookie(c, cookieName, id, {
      httpOnly: true,
      secure,
      sameSite: "Strict",
      path: "/",
      maxAge: ttl / 1000,
    });
  };
  app.post(
    "/api/auth/setup",
    bodyLimit({
      maxSize: 4096,
      onError: (c) => c.json(panelError("request_too_large"), 413),
    }),
    async (c) => {
      if (!authentication || !authentication.ready)
        return c.json(panelError("authentication_unavailable"), 503);
      if (!authentication.pending)
        return c.json(panelError("setup_complete"), 409);
      const retry = authentication.setupRetryAfter(now());
      if (retry) {
        c.header("Retry-After", String(retry));
        return c.json(panelError("login_rate_limited"), 429);
      }
      const parsed = await parseForm(c, setupPasswordForm, "invalid_account");
      if (parsed.response) return parsed.response;
      const { token, username, password } = parsed.data;
      try {
        const result = await authentication.setup(token, username, password);
        if (result === "complete")
          return c.json(panelError("setup_complete"), 409);
        if (result === "invalid_token")
          return c.json(panelError("invalid_setup_token"), 403);
        sessions.clear();
        createSession(c, result);
        return c.json({ authenticated: true });
      } catch {
        return c.json(panelError("setup_save_failed"), 503);
      }
    },
  );
  const signIn = async (c: Context) => {
    const api = c.req.path.startsWith("/api/");
    if (authentication && !authentication.ready)
      return c.json(panelError("authentication_unavailable"), 503);
    if (authentication?.pending)
      return c.json(panelError("setup_required"), 409);
    if (now() >= windowEnd) {
      attempts = 0;
      nameAttempts.clear();
      windowEnd = now() + 15 * 60 * 1000;
    }
    const body = loginForm.safeParse(await c.req.parseBody({ all: true }));
    const username = body.success ? (body.data.username ?? "").trim() : "";
    const key = username.toLowerCase();
    const named = nameAttempts.get(key) ?? 0;
    if (attempts >= LOGIN_ATTEMPTS_TOTAL || named >= LOGIN_ATTEMPTS_PER_NAME) {
      c.header("Retry-After", String(Math.ceil((windowEnd - now()) / 1000)));
      return c.json(panelError("login_rate_limited"), 429);
    }
    attempts++;
    if (nameAttempts.size >= 1000) nameAttempts.clear();
    nameAttempts.set(key, named + 1);
    let user: PanelIdentity | undefined;
    if (body.success)
      user = authentication
        ? await authentication.verify(username, body.data.password)
        : (await verifyPassword(body.data.password, config.passwordHash))
          ? STATIC_ADMIN
          : undefined;
    if (!user) return c.json(panelError("incorrect_password"), 401);
    // Only failures count toward the limits.
    attempts--;
    nameAttempts.delete(key);
    createSession(c, user);
    return api ? c.json({ authenticated: true }) : c.redirect("/", 303);
  };
  const identity = (id: string) =>
    authentication
      ? authentication.identity(id)
      : id === STATIC_ADMIN.id
        ? STATIC_ADMIN
        : undefined;
  // Invitation links work without a session; the token is the credential.
  app.get("/api/invitations/status", (c) => {
    if (!authentication?.ready)
      return c.json(panelError("authentication_unavailable"), 503);
    const role = authentication.invitationRole(
      c.req.query("token") ?? "",
      now(),
    );
    return role
      ? c.json({ role })
      : c.json(panelError("invalid_invitation"), 404);
  });
  app.post(
    "/api/invitations/accept",
    bodyLimit({
      maxSize: 4096,
      onError: (c) => c.json(panelError("request_too_large"), 413),
    }),
    async (c) => {
      if (!authentication?.ready || authentication.pending)
        return c.json(panelError("authentication_unavailable"), 503);
      const retry = authentication.setupRetryAfter(now());
      if (retry) {
        c.header("Retry-After", String(retry));
        return c.json(panelError("login_rate_limited"), 429);
      }
      const parsed = await parseForm(
        c,
        acceptInvitationForm,
        "invalid_account",
      );
      if (parsed.response) return parsed.response;
      const { token, username, password } = parsed.data;
      try {
        const result = await authentication.acceptInvitation(
          token,
          username,
          password,
          now(),
        );
        if (result === "invalid_invitation")
          return c.json(panelError("invalid_invitation"), 403);
        if (result === "username_taken")
          return c.json(panelError("username_taken"), 409);
        if (result === "user_limit")
          return c.json(panelError("user_limit"), 409);
        createSession(c, result);
        return c.json({ authenticated: true }, 201);
      } catch {
        return c.json(panelError("users_save_failed"), 503);
      }
    },
  );
  for (const path of ["/login", "/api/login"])
    app.post(
      path,
      bodyLimit({
        maxSize: 4096,
        onError: (c) => c.json(panelError("request_too_large"), 413),
      }),
      signIn,
    );
  app.use("*", async (c, next) => {
    if (authentication && (!authentication.ready || authentication.pending))
      return c.req.path.startsWith("/api/")
        ? c.json(panelError("unauthorized"), 401)
        : c.redirect("/setup", 303);
    const id = getCookie(c, cookieName);
    const session = id ? sessions.get(id) : undefined;
    const user = session && identity(session.userId);
    if (
      !session ||
      session.expires <= now() ||
      !user ||
      user.epoch !== session.epoch
    ) {
      if (id) sessions.delete(id);
      return c.req.path.startsWith("/api/")
        ? c.json(panelError("unauthorized"), 401)
        : c.redirect("/login", 303);
    }
    c.set("user", user);
    if (user.role !== "admin") {
      if (
        ADMIN_API.test(c.req.path) ||
        (!["GET", "HEAD"].includes(c.req.method) &&
          SHARED_LIBRARY_API.test(c.req.path))
      )
        return c.json(panelError("admin_required"), 403);
      if (c.req.method === "GET" && ADMIN_PAGES.test(c.req.path))
        return c.redirect("/", 303);
    }
    await next();
  });
  const isAdmin = (c: Context<PanelEnv>) => c.get("user").role === "admin";
  /** Administrators reach every agent; members only the agents they own. */
  const canAccessAgent = (c: Context<PanelEnv>, id: string) => {
    if (isAdmin(c)) return true;
    const owner = deps.agentOwnership?.get(id)?.ownerUserId;
    return !!owner && owner === c.get("user").id;
  };
  for (const path of ["/api/agents/:id", "/api/agents/:id/*"])
    app.use(path, async (c, next) => {
      if (!canAccessAgent(c, c.req.param("id")!))
        return c.json(panelError("agent_not_found"), 404);
      await next();
    });
  app.use("/agents/:id/*", async (c, next) => {
    const id = c.req.param("id")!;
    if (id !== "new" && !canAccessAgent(c, id)) return c.notFound();
    await next();
  });
  const endUserSessions = (userId: string, keep?: string) => {
    for (const [id, session] of sessions)
      if (session.userId === userId && id !== keep) sessions.delete(id);
  };
  const activeUser = (userId: string) => !!identity(userId);
  app.get("/api/session", (c) => {
    const { id, username, role } = c.get("user");
    const admin = role === "admin";
    return c.json({
      authenticated: true,
      user: { id, username, role },
      deploymentMode: deps.deploymentMode ?? "docker",
      capabilities: {
        createAgent: !!registerAgent,
        ...(admin && authentication ? { users: true } : {}),
        ...(admin && deps.providers ? { providers: true } : {}),
        ...(deps.mcp ? { mcp: true } : {}),
        ...(admin && deps.mcp ? { mcpCatalog: true } : {}),
        ...(admin && (deps.rules || deps.skills)
          ? { sharedLibraries: true }
          : {}),
        ...(admin && deps.gitCredentials ? { gitCredentials: true } : {}),
        ...(admin && deps.schedules ? { scheduleSettings: true } : {}),
        ...(deps.rules ? { rules: true } : {}),
        ...(deps.skills ? { skills: true } : {}),
        ...(deps.executions ? { executions: true } : {}),
        ...(deps.chat ? { chat: true } : {}),
        ...(admin && deps.backups ? { backups: true } : {}),
      },
    } satisfies PanelSession);
  });
  const signOut = (c: Context) => {
    sessions.delete(getCookie(c, cookieName)!);
    deleteCookie(c, cookieName, { path: "/", secure, sameSite: "Strict" });
    return c.req.path.startsWith("/api/")
      ? c.json({ authenticated: false })
      : c.redirect("/login", 303);
  };
  app.post("/logout", signOut);
  if (deps.skills)
    app.route(
      "/api",
      createSkillsPanel(deps.skills, (id) => !!getAgentSetup?.(id)),
    );
  if (deps.chat)
    app.route(
      "/api",
      createChatPanel(
        deps.chat,
        (id) => !!getAgentSetup?.(id),
        (c, id) => canAccessAgent(c as Context<PanelEnv>, id),
      ),
    );
  app.post("/api/logout", signOut);
  app.post("/api/account/password", async (c) => {
    if (!authentication) return c.json(panelError("users_save_failed"), 503);
    const form = await parseForm(
      c,
      passwordChangeForm,
      "invalid_password_change",
    );
    if (form.response) return form.response;
    const user = c.get("user");
    try {
      const result = await authentication.changePassword(
        user.id,
        form.data.currentPassword,
        form.data.password,
      );
      if (result === "incorrect_password")
        return c.json(panelError("current_password_incorrect"), 403);
      if (result === "not_found")
        return c.json(panelError("unauthorized"), 401);
    } catch {
      return c.json(panelError("users_save_failed"), 503);
    }
    // Other browsers sign in again; this one continues with a fresh session.
    endUserSessions(user.id);
    const updated = identity(user.id);
    if (updated) createSession(c, updated);
    return c.json({ saved: true });
  });
  if (authentication) {
    app.get("/api/users", (c) =>
      c.json({
        users: authentication.users(),
        invitations: authentication.invitations(now()),
      } satisfies PanelUsers),
    );
    app.post("/api/users/:userId", async (c) => {
      const form = await parseForm(c, userChangeForm, "invalid_user_change");
      if (form.response) return form.response;
      const userId = c.req.param("userId");
      try {
        const result = await authentication.updateUser(
          userId,
          {
            role: form.data.role,
            disabled:
              form.data.disabled === undefined
                ? undefined
                : form.data.disabled === "true",
          },
          now(),
        );
        if (result === "not_found")
          return c.json(panelError("user_not_found"), 404);
        if (result === "last_admin")
          return c.json(panelError("last_admin"), 409);
      } catch {
        return c.json(panelError("users_save_failed"), 503);
      }
      if (form.data.disabled === "true") endUserSessions(userId);
      return c.json({ saved: true });
    });
    app.post("/api/users/:userId/password", async (c) => {
      const form = await parseForm(c, passwordResetForm, "invalid_account");
      if (form.response) return form.response;
      const userId = c.req.param("userId");
      try {
        if (
          (await authentication.setPassword(userId, form.data.password)) ===
          "not_found"
        )
          return c.json(panelError("user_not_found"), 404);
      } catch {
        return c.json(panelError("users_save_failed"), 503);
      }
      endUserSessions(userId);
      // An administrator resetting their own password stays signed in here.
      const self = c.get("user");
      if (self.id === userId) {
        const updated = identity(userId);
        if (updated) createSession(c, updated);
      }
      return c.json({ saved: true });
    });
    app.post("/api/invitations", async (c) => {
      const form = await parseForm(c, invitationForm, "invalid_user_change");
      if (form.response) return form.response;
      try {
        const invitation = await authentication.createInvitation(
          c.get("user").id,
          form.data.role,
          now(),
        );
        return c.json(
          {
            id: invitation.id,
            link: `${config.origin}/invite#token=${invitation.token}`,
            expiresAt: invitation.expiresAt,
          } satisfies PanelInvitationCreated,
          201,
        );
      } catch {
        return c.json(panelError("users_save_failed"), 503);
      }
    });
    app.post("/api/invitations/:invitationId/revoke", async (c) => {
      try {
        return (await authentication.revokeInvitation(
          c.req.param("invitationId"),
          now(),
        ))
          ? c.json({ revoked: true })
          : c.json(panelError("invitation_not_found"), 404);
      } catch {
        return c.json(panelError("users_save_failed"), 503);
      }
    });
  }
  if (deps.agentOwnership) {
    const ownership = deps.agentOwnership;
    app.post("/api/agents/:id/owner", async (c) => {
      if (!isAdmin(c)) return c.json(panelError("admin_required"), 403);
      const form = await parseForm(c, agentOwnerForm, "invalid_agent_owner");
      if (form.response) return form.response;
      if (!activeUser(form.data.ownerUserId))
        return c.json(panelError("invalid_agent_owner"), 400);
      try {
        ownership.setOwnerUser(c.req.param("id"), form.data.ownerUserId);
      } catch {
        return c.json(panelError("agent_not_found"), 404);
      }
      return c.json({ saved: true });
    });
    app.post("/api/agents/:id/permissions", async (c) => {
      if (!isAdmin(c)) return c.json(panelError("admin_required"), 403);
      const form = await parseForm(
        c,
        agentPermissionsForm,
        "invalid_agent_permissions",
      );
      if (form.response) return form.response;
      const id = c.req.param("id");
      const agent = ownership.get(id);
      if (!agent) return c.json(panelError("agent_not_found"), 404);
      const allowed = form.data.canCreateAgents === "true";
      if (allowed && agent.globalListening)
        return c.json(panelError("agent_permission_global"), 400);
      ownership.setCanCreateAgents(id, allowed);
      return c.json({ canCreateAgents: allowed });
    });
  }
  if (deps.backups) {
    const backups = deps.backups;
    app.get("/api/backups", (c) => c.json(backups.status()));
    app.post("/api/backups/export", (c) => c.json(backups.export(), 202));
    app.post("/api/backups/upload", async (c) => {
      if (
        c.req.header("Content-Type") !== "application/octet-stream" ||
        !c.req.raw.body
      )
        return c.json({ error: "Select a backup file to upload." }, 400);
      const length = c.req.header("Content-Length");
      if (length && Number(length) > backups.status().maxBytes)
        return c.json(
          { error: "Backup exceeds the configured size limit." },
          413,
        );
      return c.json(await backups.upload(c.req.raw.body), 202);
    });
    app.post("/api/backups/restore", async (c) => {
      const body: unknown = await c.req.json();
      const input = z
        .object({ id: z.string().uuid(), confirm: z.literal(true) })
        .strict()
        .safeParse(body);
      if (!input.success)
        return c.json(
          { error: "Confirm the validated backup before restoring." },
          400,
        );
      return c.json(backups.restore(input.data.id), 202);
    });
    app.get("/api/backups/:id/download", async (c) => {
      const { stream, size } = await backups.download(c.req.param("id"));
      return c.body(Readable.toWeb(stream) as ReadableStream, 200, {
        "Content-Type": "application/gzip",
        "Content-Length": String(size),
        "Content-Disposition": 'attachment; filename="nimbot-backup.tar.gz"',
        "Cache-Control": "no-store",
      });
    });
  }
  if (deps.gitCredentials)
    app.route("/api", createGitPanel(deps.gitCredentials));
  if (deps.mcp) app.route("/api", createMcpPanel(deps.mcp));
  for (const path of [
    "/api/agents/:id/schedules",
    "/api/agents/:id/schedules/*",
  ]) {
    app.use(path, async (c, next) => {
      if (!getAgentSetup?.(c.req.param("id")!))
        return c.json(panelError("agent_not_found"), 404);
      if (!deps.schedules)
        return c.json(panelError("schedules_unavailable"), 503);
      await next();
    });
  }
  const ownedSchedule = (c: Context) => {
    const schedule = deps.schedules!.store.get(c.req.param("scheduleId")!);
    return schedule?.agentId === c.req.param("id") ? schedule : undefined;
  };
  async function scheduleFields(c: Context): Promise<Record<string, unknown>> {
    const type = c.req
      .header("Content-Type")
      ?.split(";")[0]
      ?.trim()
      .toLowerCase();
    if (
      type &&
      !["application/x-www-form-urlencoded", "multipart/form-data"].includes(
        type,
      )
    ) {
      throw new ScheduleValidationError("Use form data for schedule requests.");
    }
    try {
      return await c.req.parseBody({ all: true });
    } catch {
      throw new ScheduleValidationError("Invalid schedule form data.");
    }
  }
  if (deps.schedules) {
    const { store } = deps.schedules;
    app.get("/api/settings/schedules", (c) =>
      c.json({ timeZone: store.getDefaultTimeZone() }),
    );
    app.post("/api/settings/schedules", async (c) => {
      const { timeZone, ...extra } = await scheduleFields(c);
      if (typeof timeZone !== "string" || Object.keys(extra).length)
        throw new ScheduleValidationError("Enter a schedule time zone.");
      return c.json({ timeZone: store.setDefaultTimeZone(timeZone) });
    });
  }
  if (deps.rules) {
    const rules = deps.rules;
    for (const path of ["/api/rules", "/api/agents/:id/rules"]) {
      const scope = (c: Context) => c.req.param("id") ?? null;
      const available = (id: string | null) =>
        id === null || !!getAgentSetup?.(id);
      const missing = (c: Context) =>
        c.json(panelError("agent_rule_not_found"), 404);
      const save = async (c: Context, ruleId?: number) => {
        const form = await parseForm(c, ruleForm, "invalid_agent_rule");
        const id = scope(c);
        if (!available(id)) return missing(c);
        if (form.response) return form.response;
        try {
          const rule = rules.save(id, form.data, ruleId);
          return rule
            ? c.json(rule, ruleId === undefined ? 201 : 200)
            : missing(c);
        } catch (error) {
          if (error instanceof RuleLimitError)
            return c.json(panelError("agent_rule_scope_limit"), 400);
          throw error;
        }
      };
      const ruleId = (c: Context) => {
        const value = c.req.param("ruleId");
        if (!value || !/^[1-9]\d*$/.test(value)) return undefined;
        const id = Number(value);
        return Number.isSafeInteger(id) ? id : undefined;
      };
      app.get(path, (c) => {
        const id = scope(c);
        if (!available(id)) return missing(c);
        return c.json({
          rules: rules.list(id),
          ...(id === null ? {} : { sharedRules: rules.list(null) }),
        });
      });
      app.post(path, (c) => save(c));
      app.post(`${path}/:ruleId`, (c) => {
        const id = ruleId(c);
        return id === undefined ? missing(c) : save(c, id);
      });
      app.post(`${path}/:ruleId/remove`, (c) => {
        const id = ruleId(c);
        const agent = scope(c);
        return id !== undefined && available(agent) && rules.remove(agent, id)
          ? c.json({ removed: true })
          : missing(c);
      });
    }
  }
  async function scheduleInput(c: Context): Promise<ScheduleInput> {
    const fields = scheduleForm.safeParse(await scheduleFields(c));
    if (!fields.success) {
      throw new ScheduleValidationError(
        fields.error.issues.some((issue) => issue.code === "unrecognized_keys")
          ? "Unknown schedule field."
          : "Enter a name, prompt, cadence, and time zone.",
      );
    }
    const body = fields.data;
    let cadence: unknown;
    try {
      cadence = JSON.parse(body.cadence);
    } catch {
      throw new ScheduleValidationError("Cadence must be valid JSON.");
    }
    if (cadence && typeof cadence === "object" && "kind" in cadence) {
      const kind = cadence.kind;
      const keys =
        kind === "webhook"
          ? ["kind"]
          : kind === "interval"
            ? ["kind", "minutes"]
            : kind === "once"
              ? ["kind", "date", "time"]
              : kind === "weekly"
                ? ["kind", "weekdays", "time"]
                : kind === "cron"
                  ? ["kind", "expression"]
                  : ["kind", "time"];
      if (Object.keys(cadence).some((key) => !keys.includes(key)))
        throw new ScheduleValidationError("Unknown cadence field.");
      if (kind === "interval") cadence = { ...cadence, anchor: now() };
    }
    try {
      return {
        name: body.name,
        prompt: body.prompt,
        timeZone: body.timeZone,
        deliveryChannel: body.deliveryChannel,
        cadence: validateCadence(cadence, body.timeZone, now()),
      };
    } catch (error) {
      throw new ScheduleValidationError(
        error instanceof Error ? error.message : "Invalid cadence.",
        { cause: error },
      );
    }
  }
  app.get("/api/agents/:id/schedules", (c) => {
    const id = c.req.param("id");
    const store = deps.schedules!.store;
    return c.json({
      schedules: store.listByAgent(id).map((schedule) => {
        const recentRuns = store.recentRuns(schedule.id, 5);
        return { ...schedule, lastRun: recentRuns[0] ?? null, recentRuns };
      }),
      limits: SCHEDULE_LIMITS,
      ownerLinked: deps.schedules!.ownerLinked(id),
      discordOwnerLinked: deps.schedules!.discordOwnerLinked?.(id) ?? false,
      whatsappLinked: deps.schedules!.whatsappLinked?.(id) ?? false,
      defaultTimeZone: store.getDefaultTimeZone(),
    } satisfies ScheduleList);
  });
  app.post("/api/agents/:id/schedules", async (c) => {
    const input = await scheduleInput(c);
    if (!getAgentSetup?.(c.req.param("id")))
      return c.json(panelError("agent_not_found"), 404);
    const schedule = deps.schedules!.store.create({
      ...input,
      agentId: c.req.param("id"),
    });
    return c.json({ schedule }, 201);
  });
  app.post("/api/agents/:id/schedules/:scheduleId", async (c) => {
    const schedule = ownedSchedule(c);
    if (!schedule) return c.json(panelError("schedule_not_found"), 404);
    const input = await scheduleInput(c);
    const updated = deps.schedules!.store.update(schedule.id, input);
    return updated
      ? c.json({ schedule: updated })
      : c.json(panelError("schedule_not_found"), 404);
  });
  app.get("/api/agents/:id/schedules/:scheduleId/webhook", (c) => {
    const schedule = ownedSchedule(c);
    if (!schedule || schedule.cadence.kind !== "webhook")
      return c.json(panelError("webhook_schedule_not_found"), 404);
    return c.json({
      url: `${config.origin}/hooks/schedules/${schedule.id}`,
      token: deps.schedules!.store.webhookToken(schedule.id),
    });
  });
  app.post(
    "/api/agents/:id/schedules/:scheduleId/webhook/rotate",
    async (c) => {
      const schedule = ownedSchedule(c);
      if (!schedule || schedule.cadence.kind !== "webhook")
        return c.json(panelError("webhook_schedule_not_found"), 404);
      if (Object.keys(await scheduleFields(c)).length)
        throw new ScheduleValidationError(
          "This action does not accept form fields.",
        );
      const token = deps.schedules!.store.rotateWebhookToken(schedule.id);
      if (!token) return c.json(panelError("webhook_schedule_not_found"), 404);
      return c.json({
        url: `${config.origin}/hooks/schedules/${schedule.id}`,
        token,
      });
    },
  );
  for (const action of ["pause", "resume", "remove", "run"] as const) {
    app.post(`/api/agents/:id/schedules/:scheduleId/${action}`, async (c) => {
      let schedule = ownedSchedule(c);
      if (!schedule) return c.json(panelError("schedule_not_found"), 404);
      if (Object.keys(await scheduleFields(c)).length)
        throw new ScheduleValidationError(
          "This action does not accept form fields.",
        );
      schedule = ownedSchedule(c);
      if (!schedule) return c.json(panelError("schedule_not_found"), 404);
      if (action === "remove")
        return c.json({ removed: deps.schedules!.store.remove(schedule.id) });
      if (action === "run") {
        const result = await deps.schedules!.runNow(schedule);
        if (result.outcome === "changed")
          return c.json(
            {
              ...result,
              ...panelError("schedule_changed"),
            },
            409,
          );
        if (result.outcome === "unavailable")
          return c.json(
            {
              ...result,
              ...panelError("scheduled_execution_unavailable"),
            },
            503,
          );
        return c.json(result);
      }
      return c.json({
        schedule: deps.schedules!.store.setEnabled(
          schedule.id,
          action === "resume",
        ),
      });
    });
  }
  for (const path of ["/api/providers", "/api/providers/*"])
    app.use(path, async (c, next) => {
      if (!deps.providers) return c.notFound();
      await next();
    });
  app.get("/api/providers", async (c) =>
    c.json(await deps.providers!.status()),
  );
  app.get("/api/providers/local/connections", (c) =>
    deps.providers?.local ? c.json(deps.providers.local.list()) : c.notFound(),
  );
  app.post("/api/providers/local/:id/:operation", async (c) => {
    const local = deps.providers?.local;
    const id = localId.safeParse(c.req.param("id"));
    const operation = c.req.param("operation");
    if (
      !local ||
      !id.success ||
      !["test", "save", "remove"].includes(operation)
    )
      return c.notFound();
    if (operation === "remove") {
      local.remove(id.data);
      return c.json({ removed: true });
    }
    const form = await parseForm(c, localForm, "local_provider_invalid");
    if (form.response) return form.response;
    try {
      return c.json({
        models: await local.connect(id.data, form.data, operation === "save"),
      });
    } catch {
      return c.json(panelError("local_provider_failed"), 502);
    }
  });
  app.post("/api/providers/:provider/device-login", async (c) => {
    const { provider } = c.req.param();
    if (provider !== "openai" && provider !== "opencode") return c.notFound();
    return c.json(
      await (provider === "openai"
        ? deps.providers!.startLogin()
        : deps.providers!.startLogin(provider)),
      202,
    );
  });
  app.post(
    "/api/providers/:provider/device-login/:attempt/cancel",
    validated("param", loginAttemptParams.loose(), "invalid_login_attempt"),
    async (c) => {
      const { provider, attempt } = c.req.param();
      if (provider !== "openai" && provider !== "opencode") return c.notFound();
      const result = await (provider === "openai"
        ? deps.providers!.cancelLogin(attempt)
        : deps.providers!.cancelLogin(attempt, provider));
      return c.json(result);
    },
  );
  app.post("/api/providers/:provider", async (c) => {
    const provider = c.req.param("provider");
    if (!isProviderId(provider))
      return c.json(panelError("unknown_provider"), 400);
    const form = await parseForm(c, providerKeyForm, "invalid_api_key_format");
    if (form.response) return form.response;
    await deps.providers!.save(provider, form.data.key);
    return c.json({ saved: true });
  });
  app.post("/api/providers/:provider/remove", async (c) => {
    const provider = c.req.param("provider");
    if (!isProviderId(provider))
      return c.json(panelError("unknown_provider"), 400);
    await deps.providers!.remove(provider);
    return c.json({ removed: true });
  });
  for (const suffix of ["models", "model", "usage"])
    app.use(`/api/agents/:id/${suffix}`, async (c, next) => {
      if (!getAgentSetup?.(c.req.param("id")!))
        return c.json(panelError("agent_not_found"), 404);
      if (!deps.usage)
        return c.json(panelError("model_settings_unavailable"), 503);
      await next();
    });
  app.get("/api/agents/:id/models", async (c) =>
    c.json(await deps.usage!.models(c.req.param("id"))),
  );
  app.post("/api/agents/:id/model", async (c) => {
    const id = c.req.param("id");
    const parsed = z
      .strictObject({ model: modelSelection.nullable() })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json(panelError("invalid_model_selection"), 400);
    let saved;
    try {
      saved = await deps.usage!.setModel(id, parsed.data.model);
    } catch {
      return c.json(panelError("model_catalog_unavailable"), 503);
    }
    if (saved === "effort_unavailable")
      return c.json(panelError("reasoning_effort_unavailable"), 409);
    if (saved === "model_unavailable")
      return c.json(panelError("model_unavailable"), 409);
    void deps.usage!.wake(id).catch(() => {});
    return c.json({ selected: parsed.data.model });
  });
  app.get(
    "/api/usage/overview",
    validated(
      "query",
      z.object({
        days: z.enum(["7", "30"]).transform(Number).default(7),
      }),
      "invalid_usage_range",
    ),
    (c) =>
      deps.usage
        ? c.json(
            deps.usage.overview(
              c.req.valid("query").days,
              isAdmin(c)
                ? undefined
                : (listAgentIds?.() ?? []).filter((id) =>
                    canAccessAgent(c, id),
                  ),
            ),
          )
        : c.json(panelError("usage_unavailable"), 503),
  );
  app.get(
    "/api/agents/:id/usage",
    validated(
      "query",
      z.object({
        before: z
          .string()
          .regex(/^\d+$/)
          .transform(Number)
          .pipe(z.int().positive())
          .optional(),
      }),
      "invalid_usage_page",
    ),
    (c) => {
      const id = c.req.param("id");
      deps.usage!.refresh(id);
      return c.json(deps.usage!.report(id, c.req.valid("query").before));
    },
  );
  for (const path of ["/api/agents/:id/peers", "/api/agents/:id/peers/*"])
    app.use(path, async (c, next) => {
      if (!getAgentSetup?.(c.req.param("id")!))
        return c.json(panelError("agent_not_found"), 404);
      if (!deps.peers) return c.json(panelError("peers_unavailable"), 503);
      await next();
    });
  app.get("/api/agents/:id/peers", (c) =>
    c.json({
      grants: deps.peers!.grants.list(c.req.param("id")),
      candidates: deps
        .peers!.candidates(c.req.param("id"))
        .filter((candidate) => canAccessAgent(c, candidate.id)),
    }),
  );
  for (const action of ["grant", "revoke"] as const)
    app.post(`/api/agents/:id/peers/${action}`, async (c) => {
      const form = await parseForm(c, peerGrantForm, "invalid_grant");
      if (form.response) return form.response;
      const { target, permission } = form.data;
      const id = c.req.param("id");
      if (action === "grant" && !canAccessAgent(c, target))
        return c.json(panelError("grant_owner_mismatch"), 400);
      if (action === "revoke")
        return deps.peers!.grants.revoke(id, target, permission)
          ? c.json({ revoked: true })
          : c.json(panelError("grant_not_found"), 404);
      try {
        return c.json(deps.peers!.grants.grant(id, target, permission), 201);
      } catch {
        return c.json(panelError("grant_owner_mismatch"), 400);
      }
    });
  app.use("/api/agents/:id/approvals", async (c, next) => {
    if (!getAgentSetup?.(c.req.param("id")!))
      return c.json(panelError("agent_not_found"), 404);
    if (!deps.approvals)
      return c.json(panelError("approvals_unavailable"), 503);
    await next();
  });
  app.use("/api/agents/:id/approvals/*", async (c, next) => {
    if (!getAgentSetup?.(c.req.param("id")!))
      return c.json(panelError("agent_not_found"), 404);
    if (!deps.approvals)
      return c.json(panelError("approvals_unavailable"), 503);
    await next();
  });
  const pageOf = (value: string | undefined) => {
    const page = Number(value ?? "1");
    return Number.isSafeInteger(page) && page >= 1 && page <= 1000 ? page : 1;
  };
  for (const path of [
    "/api/agents/:id/delegations",
    "/api/agents/:id/delegations/*",
  ])
    app.use(path, async (c, next) => {
      if (!getAgentSetup?.(c.req.param("id")!))
        return c.json(panelError("agent_not_found"), 404);
      if (!deps.delegations)
        return c.json(panelError("delegations_unavailable"), 503);
      await next();
    });
  app.get("/api/agents/:id/delegations", (c) =>
    c.json(
      deps.delegations!.store.listDelegations(
        c.req.param("id"),
        pageOf(c.req.query("page")),
      ),
    ),
  );
  app.post(
    "/api/agents/:id/delegations/:delegationId/cancel",
    validated("param", delegationParams.loose(), "invalid_delegation_id"),
    async (c) => {
      const id = c.req.param("delegationId");
      const source = c.req.param("id");
      const saved = deps.delegations!.store.getDelegation(source, id);
      if (!saved) return c.json(panelError("delegation_not_found"), 404);
      if (
        saved.cancellationRequested ||
        !["queued", "running"].includes(saved.childStatus ?? "")
      )
        return c.json(panelError("delegation_not_cancellable"), 409);
      try {
        return (await deps.delegations!.cancel(source, id))
          ? c.json({ cancellationRequested: true })
          : c.json(panelError("delegation_not_cancellable"), 409);
      } catch {
        return c.json(panelError("delegation_cancellation_unavailable"), 503);
      }
    },
  );
  app.get("/api/agents/:id/approvals", (c) =>
    c.json(
      deps.approvals!.history.listByAgent(
        c.req.param("id"),
        pageOf(c.req.query("page")),
      ),
    ),
  );
  app.get("/api/agents/:id/approvals/rules", (c) =>
    c.json(
      deps.approvals!.rules.list(
        c.req.param("id"),
        pageOf(c.req.query("page")),
      ),
    ),
  );
  app.post("/api/agents/:id/approvals/rules", async (c) => {
    const form = await parseForm(c, approvalRuleForm, "invalid_rule");
    if (form.response) return form.response;
    const { actionType, target, effect, ttlDays: days } = form.data;
    try {
      return c.json(
        deps.approvals!.rules.create({
          agentId: c.req.param("id"),
          actionType,
          target,
          effect,
          ...(days === undefined ? {} : { ttlMs: days * 86_400_000 }),
        }),
        201,
      );
    } catch (error) {
      return c.json(
        describePanelError(
          error instanceof Error && /read-only|Too many/.test(error.message)
            ? error.message
            : "Invalid rule.",
        ),
        400,
      );
    }
  });
  app.post("/api/agents/:id/approvals/rules/:ruleId/revoke", (c) =>
    deps.approvals!.rules.revoke(c.req.param("id"), c.req.param("ruleId"))
      ? c.json({ revoked: true })
      : c.json(panelError("rule_not_found"), 404),
  );
  for (const route of [
    "/api/agents/:id/contacts",
    "/api/agents/:id/contacts/*",
  ])
    app.use(route, async (c, next) => {
      if (!getAgentSetup?.(c.req.param("id")!))
        return c.json(panelError("agent_not_found"), 404);
      if (!deps.contacts)
        return c.json(panelError("contacts_unavailable"), 503);
      await next();
    });
  app.get("/api/agents/:id/contacts", (c) =>
    c.json({
      contacts: deps.contacts!.list(c.req.param("id")),
    }),
  );
  app.get("/api/agents/:id/contacts/:contactId/messages", (c) => {
    const messages = deps.contacts!.conversation(
      c.req.param("id"),
      c.req.param("contactId"),
    );
    return messages
      ? c.json({
          messages,
          handoff: deps.contacts!.handoffMessages(
            c.req.param("id"),
            c.req.param("contactId"),
          ),
        })
      : c.json(panelError("contact_not_found"), 404);
  });
  app.post("/api/agents/:id/contacts/:contactId/reply", async (c) => {
    const form = await parseForm(c, contactReplyForm, "invalid_contact_reply");
    if (form.response) return form.response;
    const result = await deps.contacts!.reply(
      c.req.param("id"),
      c.req.param("contactId"),
      form.data.text,
    );
    return result === "sent"
      ? c.json({ sent: true })
      : result === "not_found"
        ? c.json(panelError("contact_not_found"), 404)
        : result === "window_closed"
          ? c.json(panelError("contact_window_closed"), 409)
          : c.json(panelError("contact_reply_unavailable"), 503);
  });
  app.post("/api/agents/:id/contacts/:contactId/resume", (c) =>
    deps.contacts!.resumeAgent(c.req.param("id"), c.req.param("contactId"))
      ? c.json({ resumed: true })
      : c.json(panelError("contact_not_found"), 404),
  );
  app.post("/api/agents/:id/contacts/:contactId/delete", async (c) => {
    const result = await deps.contacts!.deleteConversation(
      c.req.param("id"),
      c.req.param("contactId"),
    );
    return result === "deleted"
      ? c.json({ deleted: true })
      : result === "not_found"
        ? c.json(panelError("contact_not_found"), 404)
        : result === "busy"
          ? c.json(panelError("contact_busy"), 409)
          : c.json(panelError("contact_delete_unavailable"), 503);
  });
  app.post("/api/agents/:id/contacts/:contactId/block", async (c) => {
    const form = await parseForm(
      c,
      contactBlockForm,
      "invalid_contact_setting",
    );
    if (form.response) return form.response;
    return deps.contacts!.setBlocked(
      c.req.param("id"),
      c.req.param("contactId"),
      form.data.blocked,
    )
      ? c.json({ blocked: form.data.blocked })
      : c.json(panelError("contact_not_found"), 404);
  });
  app.use("/api/agents/:id/memories", async (c, next) => {
    if (!getAgentSetup?.(c.req.param("id")!))
      return c.json(panelError("agent_not_found"), 404);
    if (!deps.memories) return c.json(panelError("memory_unavailable"), 503);
    await next();
  });
  app.use("/api/agents/:id/memories/*", async (c, next) => {
    if (!getAgentSetup?.(c.req.param("id")!))
      return c.json(panelError("agent_not_found"), 404);
    if (!deps.memories) return c.json(panelError("memory_unavailable"), 503);
    await next();
  });
  app.get("/api/agents/:id/memories", async (c) =>
    c.json(
      await deps.memories!.list(
        c.req.param("id"),
        Number(c.req.query("page") ?? "1"),
      ),
    ),
  );
  app.post("/api/agents/:id/memories/:memoryId/delete", async (c) => {
    await deps.memories!.remove(c.req.param("id"), c.req.param("memoryId"));
    return c.json({ deleted: true });
  });
  if (deps.executions) {
    const executions = deps.executions;
    app.get("/api/agents/:id/executions", (c) => {
      const id = c.req.param("id");
      if (!getAgentSetup?.(id))
        return c.json(panelError("agent_not_found"), 404);
      const raw = c.req.query("before");
      if (raw === undefined) return c.json(executions.list(id));
      const [finishedAt, seq] = raw.split(".").map(Number);
      if (
        !/^\d+\.[1-9]\d*$/.test(raw) ||
        !Number.isSafeInteger(finishedAt) ||
        !Number.isSafeInteger(seq)
      )
        return c.json(panelError("invalid_execution_cursor"), 400);
      return c.json(
        executions.list(id, { finishedAt: finishedAt!, seq: seq! }),
      );
    });
    app.get("/api/agents/:id/executions/:taskId", (c) => {
      const { id, taskId } = c.req.param();
      if (!getAgentSetup?.(id))
        return c.json(panelError("agent_not_found"), 404);
      const execution = executions.detail(id, taskId);
      return execution
        ? c.json(execution)
        : c.json(panelError("execution_not_found"), 404);
    });
  }
  app.get("/api/agents/:id/avatar", async (c) => {
    const id = c.req.param("id");
    if (!getAgentSetup?.(id)) return c.json(panelError("agent_not_found"), 404);
    const avatar = await deps.loadAvatar?.(id);
    if (!avatar) return c.json(panelError("avatar_unavailable"), 503);
    return c.body(new Uint8Array(avatar), 200, {
      "Content-Type": "image/jpeg",
    });
  });
  app.post("/api/agents/:id/avatar/sync", async (c) => {
    const id = c.req.param("id");
    if (!deps.refreshAvatar || !getAgentSetup?.(id))
      return c.json(panelError("agent_not_found"), 404);
    try {
      await deps.refreshAvatar(id);
      return c.json({ agentId: id, status: "completed" });
    } catch {
      return c.json(panelError("avatar_sync_failed"), 502);
    }
  });
  app.get("/api/agents/:id", async (c) => {
    const id = c.req.param("id");
    const setup = getAgentSetup?.(id);
    if (!setup) return c.json(panelError("agent_not_found"), 404);
    const hostState = await agentSettings?.hostStatus?.(id);
    const settings = agentSettings?.get(id);
    const discordConnection = deps.discord?.get(id);
    const registered = deps.agentOwnership?.get(id);
    const admin = isAdmin(c);
    const creator = registered?.createdByAgentId
      ? deps.agentOwnership?.get(registered.createdByAgentId)
      : undefined;
    return c.json({
      id,
      ...setup,
      settings,
      ...(registered
        ? {
            owner: registered.ownerUserId
              ? {
                  userId: registered.ownerUserId,
                  username:
                    authentication?.ready && !authentication.pending
                      ? (authentication
                          .users()
                          .find((user) => user.id === registered.ownerUserId)
                          ?.username ?? null)
                      : null,
                }
              : null,
            createdBy: registered.createdByAgentId
              ? {
                  id: registered.createdByAgentId,
                  // Names of agents the account can't open stay hidden.
                  name:
                    creator && canAccessAgent(c, creator.id)
                      ? creator.name
                      : null,
                }
              : null,
            canCreateAgents: registered.canCreateAgents,
          }
        : {}),
      whatsapp: deps.whatsapp ? whatsappDetail(id) : undefined,
      discord: deps.discord
        ? {
            conversation: deps.discord.status?.(id),
            connection: discordConnection
              ? {
                  botId: discordConnection.botId,
                  botUsername: discordConnection.botUsername,
                  ownerId: discordConnection.ownerId,
                }
              : null,
          }
        : undefined,
      hostState,
      capabilities: {
        edit: !!settings,
        connectTelegram:
          !!deps.connectTelegram && setup.setupAccess?.bot === "unlinked",
        replaceToken:
          !!settings && !!agentSettings?.saveToken && !!setup.botUsername,
        process:
          setup.process && deps.processAction
            ? {
                start:
                  setup.process.desiredState !== undefined &&
                  ["stopped", "failed"].includes(setup.process.state),
                stop:
                  setup.process.state === "running" ||
                  (setup.process.state === "failed" &&
                    setup.process.desiredState === "running"),
                restart: setup.process.state === "running",
              }
            : undefined,
        delete: !!deleteAgent,
        ...(registered && admin
          ? {
              manageOwner: !!authentication,
              managePermissions: !registered.globalListening,
            }
          : {}),
      },
    } satisfies AgentDetail);
  });
  app.post("/api/agents/:id/settings", async (c) => {
    const id = c.req.param("id");
    if (!agentSettings?.get(id))
      return c.json(panelError("agent_not_found"), 404);
    const form = await parseForm(c, settingsForm, "invalid_agent_details");
    if (form.response) return form.response;
    try {
      const { name, instructions, referenceText } = form.data;
      agentSettings.save(
        id,
        name,
        instructions,
        referenceText === undefined
          ? undefined
          : {
              referenceText,
              contactTokenBudget: form.data.contactTokenBudget ?? null,
              contactsTokenBudget: form.data.contactsTokenBudget ?? null,
              contactRetentionDays: form.data.contactRetentionDays ?? null,
            },
      );
      return c.json({ saved: true });
    } catch {
      return c.json(panelError("agent_save_failed"), 500);
    }
  });
  function whatsappDetail(
    id: string,
  ): import("./panel-contracts.js").WhatsAppPanelDetail {
    const connection = deps.whatsapp!.get(id);
    const origin = new URL(config.origin);
    return {
      connection: connection
        ? {
            phoneNumberId: connection.phoneNumberId,
            displayNumber: connection.displayNumber,
            ownerId: connection.ownerId,
            verifyToken: connection.verifyToken,
          }
        : null,
      ...(connection ? { status: deps.whatsapp!.status(id) } : {}),
      webhookUrl: `${config.origin}/whatsapp/webhook/${encodeURIComponent(id)}`,
      publicHttps:
        origin.protocol === "https:" &&
        !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname),
    };
  }
  app.get("/api/agents/:id/whatsapp", (c) => {
    const id = c.req.param("id");
    if (!deps.whatsapp || !getAgentSetup?.(id))
      return c.json(panelError("agent_not_found"), 404);
    return c.json(whatsappDetail(id));
  });
  app.post("/api/agents/:id/whatsapp", async (c) => {
    const id = c.req.param("id");
    if (!deps.whatsapp || !getAgentSetup?.(id))
      return c.json(panelError("agent_not_found"), 404);
    const form = whatsappConfigureForm.safeParse(
      await c.req.parseBody({ all: true }),
    );
    if (!form.success) {
      const field = form.error.issues[0]?.path[0];
      return c.json(
        panelError(
          field === "phoneNumberId"
            ? "whatsapp_phone_number_id_invalid"
            : field === "ownerNumber"
              ? "whatsapp_owner_invalid"
              : field === "appSecret"
                ? "whatsapp_app_secret_invalid"
                : "whatsapp_access_token_invalid",
        ),
        400,
      );
    }
    try {
      const result = await deps.whatsapp.configure(id, form.data);
      return c.json({ saved: true, cleanupPending: result.cleanupPending });
    } catch (error) {
      if (error instanceof InvalidWhatsAppCredentials)
        return c.json(panelError("whatsapp_credentials_rejected"), 400);
      if (error instanceof WhatsAppNumberAlreadyAssigned)
        return c.json(panelError("whatsapp_number_already_assigned"), 409);
      if (error instanceof WhatsAppOwnerIsAgentNumber)
        return c.json(panelError("whatsapp_owner_is_agent_number"), 400);
      if (error instanceof Error && error.message === "Invalid WhatsApp owner")
        return c.json(panelError("whatsapp_owner_invalid"), 400);
      return c.json(panelError("whatsapp_save_failed"), 400);
    }
  });
  app.post("/api/agents/:id/whatsapp/test", async (c) => {
    const id = c.req.param("id");
    if (!deps.whatsapp?.test || !getAgentSetup?.(id))
      return c.json(panelError("agent_not_found"), 404);
    const form = await parseForm(
      c,
      discordTestForm,
      "invalid_notification_request_id",
    );
    if (form.response) return form.response;
    try {
      return c.json(await deps.whatsapp.test(id, form.data.requestId));
    } catch {
      return c.json(panelError("whatsapp_delivery_unconfirmed"), 500);
    }
  });
  app.post("/api/agents/:id/whatsapp/remove", async (c) => {
    const id = c.req.param("id");
    if (!deps.whatsapp || !getAgentSetup?.(id))
      return c.json(panelError("agent_not_found"), 404);
    const form = await parseForm(
      c,
      confirmForm(id),
      "whatsapp_remove_confirmation",
    );
    if (form.response) return form.response;
    try {
      const result = await deps.whatsapp.remove(id);
      return c.json({ removed: true, cleanupPending: result.cleanupPending });
    } catch {
      return c.json(panelError("whatsapp_remove_failed"), 500);
    }
  });
  app.get("/api/agents/:id/discord", (c) => {
    const id = c.req.param("id");
    if (!deps.discord || !getAgentSetup?.(id))
      return c.json(panelError("agent_not_found"), 404);
    const connection = deps.discord.get(id);
    return c.json({
      connection: connection
        ? {
            botId: connection.botId,
            botUsername: connection.botUsername,
            ownerId: connection.ownerId,
          }
        : null,
    });
  });
  app.post("/api/agents/:id/discord", async (c) => {
    const id = c.req.param("id");
    if (!deps.discord || !getAgentSetup?.(id))
      return c.json(panelError("agent_not_found"), 404);
    const form = discordConfigureForm.safeParse(
      await c.req.parseBody({ all: true }),
    );
    if (!form.success) {
      if (form.error.issues.some((issue) => issue.path[0] === "ownerId"))
        return c.json(panelError("discord_owner_id_invalid"), 400);
      return c.json(panelError("discord_token_invalid"), 400);
    }
    try {
      const result = await deps.discord.configure(
        id,
        form.data.ownerId,
        form.data.token,
      );
      return c.json({ saved: true, cleanupPending: result.cleanupPending });
    } catch (error) {
      if (error instanceof InvalidDiscordBotToken)
        return c.json(panelError("discord_token_rejected"), 400);
      if (error instanceof DiscordBotAlreadyAssigned)
        return c.json(panelError("discord_bot_already_assigned"), 409);
      return c.json(panelError("discord_save_failed"), 400);
    }
  });
  app.post("/api/agents/:id/discord/test", async (c) => {
    const id = c.req.param("id");
    if (!deps.discord?.test || !getAgentSetup?.(id))
      return c.json(panelError("agent_not_found"), 404);
    const form = await parseForm(
      c,
      discordTestForm,
      "invalid_notification_request_id",
    );
    if (form.response) return form.response;
    try {
      return c.json(await deps.discord.test(id, form.data.requestId));
    } catch {
      return c.json(panelError("discord_delivery_unconfirmed"), 500);
    }
  });
  app.post("/api/agents/:id/discord/remove", async (c) => {
    const id = c.req.param("id");
    if (!deps.discord || !getAgentSetup?.(id))
      return c.json(panelError("agent_not_found"), 404);
    const form = await parseForm(
      c,
      confirmForm(id),
      "discord_remove_confirmation",
    );
    if (form.response) return form.response;
    try {
      const result = await deps.discord.remove(id);
      return c.json({ removed: true, cleanupPending: result.cleanupPending });
    } catch {
      return c.json(panelError("discord_remove_failed"), 500);
    }
  });
  app.post("/api/agents/:id/telegram", async (c) => {
    const id = c.req.param("id");
    if (!deps.connectTelegram || !getAgentSetup?.(id))
      return c.json(panelError("agent_not_found"), 404);
    const form = await parseForm(
      c,
      telegramConfigureForm,
      "invalid_telegram_credentials",
    );
    if (form.response) return form.response;
    try {
      await deps.connectTelegram(id, form.data.ownerId, form.data.token);
      return c.json({ saved: true });
    } catch {
      return c.json(panelError("telegram_connect_failed"), 400);
    }
  });
  app.post("/api/agents/:id/token", async (c) => {
    const id = c.req.param("id");
    if (!agentSettings?.get(id) || !agentSettings.saveToken)
      return c.json(panelError("agent_not_found"), 404);
    const form = await parseForm(c, tokenForm, "invalid_replacement_token");
    if (form.response) return form.response;
    try {
      await agentSettings.saveToken(id, form.data.token);
      return c.json({ saved: true });
    } catch {
      return c.json(panelError("token_save_failed"), 400);
    }
  });
  app.post("/api/agents", async (c) => {
    if (!registerAgent) return c.notFound();
    const form = await parseForm(
      c,
      registerAgentForm,
      "invalid_agent_settings",
    );
    if (form.response) return form.response;
    const user = c.get("user");
    const { ownerUserId: requestedOwner, ...input } = form.data;
    if (requestedOwner !== undefined && requestedOwner !== user.id) {
      if (!isAdmin(c)) return c.json(panelError("admin_required"), 403);
      if (!activeUser(requestedOwner))
        return c.json(panelError("invalid_agent_owner"), 400);
    }
    try {
      // Without accounts, the static administrator owns nothing in particular.
      const result = await registerAgent(
        authentication
          ? { ...input, ownerUserId: requestedOwner ?? user.id }
          : input,
      );
      return c.json(result, 201);
    } catch {
      return c.json(panelError("agent_create_failed"), 400);
    }
  });
  app.post("/api/agents/:id/delete", async (c) => {
    if (!deleteAgent) return c.notFound();
    const id = c.req.param("id");
    const form = await parseForm(
      c,
      deleteAgentForm(id),
      "agent_delete_confirmation",
    );
    if (form.response) return form.response;
    const deleteData = form.data.deleteData === "true";
    try {
      await deleteAgent(id, deleteData);
      return c.json({ agentId: id, deleted: true, dataDeleted: deleteData });
    } catch {
      return c.json(panelError("agent_delete_failed"), 409);
    }
  });
  app.post("/api/agents/:id/process", async (c) => {
    if (!deps.processAction) return c.notFound();
    const id = c.req.param("id");
    if (!getAgentSetup?.(id)?.process)
      return c.json(panelError("agent_not_found"), 404);
    const form = await parseForm(c, processForm(id), "invalid_process_action");
    if (form.response) return form.response;
    try {
      await deps.processAction(id, form.data.action);
      return c.json({
        agentId: id,
        action: form.data.action,
        status: "completed",
      });
    } catch {
      return c.json(panelError("process_action_failed"), 409);
    }
  });
  app.get("/api/status", async (c) =>
    c.json({
      agents: (listAgentIds?.() ?? []).flatMap((id) => {
        const setup = getAgentSetup?.(id);
        if (!setup || !canAccessAgent(c, id)) return [];
        const discordConnection = deps.discord?.get(id);
        return [
          {
            id,
            ...setup,
            discord: deps.discord
              ? {
                  connection: discordConnection
                    ? { botUsername: discordConnection.botUsername }
                    : null,
                  conversation: discordConnection
                    ? deps.discord.status?.(id)
                    : undefined,
                }
              : undefined,
            whatsapp: deps.whatsapp
              ? {
                  connection: (() => {
                    const connection = deps.whatsapp.get(id);
                    return connection
                      ? { displayNumber: connection.displayNumber }
                      : null;
                  })(),
                }
              : undefined,
            optionCapabilities: {
              edit: !!agentSettings?.get(id),
              discord: !!deps.discord,
            },
          },
        ];
      }),
    } satisfies PanelStatus),
  );
  const adapters: Array<
    [string, (id: string) => string, (id: string) => string]
  > = [
    ["/agents/new", () => "/api/agents", () => "/"],
    [
      "/agents/:id/settings",
      (id) => `/api/agents/${id}/settings`,
      (id) => `/agents/${id}/settings?saved=1`,
    ],
    [
      "/agents/:id/token",
      (id) => `/api/agents/${id}/token`,
      (id) => `/agents/${id}/token?saved=1`,
    ],
    ["/agents/:id/delete", (id) => `/api/agents/${id}/delete`, () => "/"],
  ];
  for (const [path, target, back] of adapters)
    app.post(path, async (c) => {
      const id = encodeURIComponent(c.req.param("id") ?? "");
      const form = new URLSearchParams(await c.req.text());
      if (path.endsWith("/delete") && !form.has("deleteData"))
        form.set("deleteData", "false");
      const result = await app.request(target(id), {
        method: "POST",
        headers: c.req.raw.headers,
        body: form.toString(),
      });
      if (!result.ok) return result;
      if (path === "/agents/new") {
        const created = (await result.json()) as { agentId: string };
        return c.redirect(
          `/agents/${encodeURIComponent(created.agentId)}/setup`,
          303,
        );
      }
      return c.redirect(back(id), 303);
    });
  app.get("/", entry);
  if (deps.gitCredentials) app.get("/git-credentials", entry);
  if (deps.providers) {
    app.get("/providers", entry);
    app.get("/agents/:id/providers", (c) => c.redirect("/providers", 303));
  }
  app.get("/settings", entry);
  if (authentication) app.get("/users", entry);
  if (deps.rules) app.get("/rules", entry);
  if (deps.skills) app.get("/skills", entry);
  if (deps.mcp) {
    app.get("/mcp", entry);
    app.get("/mcp/:definitionId", entry);
  }
  app.get("/agents/new", (c) => (registerAgent ? entry(c) : c.notFound()));
  for (const suffix of [
    "setup",
    "channels",
    "telegram",
    "discord",
    "whatsapp",
    "usage",
    "memory",
    "approvals",
    "access",
    "peers",
    "delegations",
    "executions",
    "mcp",
    "schedules",
    "settings",
    "rules",
    "skills",
    "token",
    "process/stop",
    "process/restart",
    "delete",
  ]) {
    app.get(`/agents/:id/${suffix}`, (c) => {
      const id = c.req.param("id");
      if (
        !getAgentSetup?.(id) ||
        (suffix === "schedules" && !deps.schedules) ||
        (suffix === "memory" && !deps.memories) ||
        (suffix === "usage" && !deps.usage) ||
        (suffix === "approvals" && !deps.approvals) ||
        (suffix === "peers" && !deps.peers) ||
        (suffix === "delegations" && !deps.delegations) ||
        (suffix === "executions" && !deps.executions) ||
        (suffix === "mcp" && !deps.mcp) ||
        (suffix === "rules" && !deps.rules) ||
        (suffix === "skills" && !deps.skills) ||
        (suffix === "settings" && !agentSettings?.get(id)) ||
        (suffix === "token" &&
          (!agentSettings?.get(id) || !agentSettings.saveToken)) ||
        (suffix === "delete" && !deleteAgent) ||
        (suffix.startsWith("process/") &&
          (!deps.processAction || !getAgentSetup(id)?.process))
      )
        return c.notFound();
      if (suffix === "peers" || suffix === "mcp")
        return c.redirect(`/agents/${encodeURIComponent(id)}/access`, 302);
      return entry(c);
    });
  }
  app.onError((error, c) => {
    if (error instanceof BackupError)
      return c.json({ error: error.message }, error.status);
    if (c.req.path.startsWith("/api/backups"))
      return c.json(
        {
          error:
            "The backup operation failed. Check the file and available disk space.",
        },
        400,
      );
    if (error instanceof ScheduleValidationError)
      return c.json(describePanelError(error.message, error.cause), 400);
    if (error instanceof HostMemoryError) {
      const code = {
        400: "invalid_memory_request",
        404: "memory_not_found",
        503: "host_memory_unavailable",
      } as const;
      return c.json(panelError(code[error.status]), error.status);
    }
    if (error instanceof HostProviderError) {
      const reason = {
        opencode_missing: "provider_opencode_missing",
        opencode_start_failed: "provider_opencode_start_failed",
        opencode_start_timeout: "provider_opencode_start_timeout",
        opencode_check_failed: "provider_opencode_check_failed",
      } as const;
      const code = {
        400: "invalid_provider_request",
        403: "provider_key_denied",
        404: "login_attempt_not_found",
        409: "authentication_change_in_progress",
        422: "provider_key_rejected",
        429: "provider_key_rate_limited",
        502: "provider_key_check_failed",
        503: error.reason
          ? reason[error.reason]
          : "provider_settings_unavailable",
      } as const;
      return c.json(panelError(code[error.status]), error.status);
    }
    return c.json(panelError("request_failed"), 500);
  });
  return app;
}
