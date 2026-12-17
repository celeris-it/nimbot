<script lang="ts">
  import {
    clearFieldValidation,
    localizeInvalidField,
  } from "./i18n/validation.js";
  import LanguageSelect from "./components/LanguageSelect.svelte";
  import { messages } from "./i18n/language.js";
  import { onMount, tick, untrack } from "svelte";
  import type {
    AgentDetail,
    DelegationHistory,
    ExecutionDetail,
    ExecutionPage,
    McpActivationResult,
    McpAgentDefinition,
    McpCatalogList,
    McpConnectionTestResult,
    McpDefinition,
    McpDefinitionSummary,
    McpDefinitionDetail,
    McpDiagnostic,
    McpDiscoveryResult,
    McpExample,
    PanelAuthStatus,
    PanelSession,
    PanelStatus,
    ScheduleList,
    ScheduleDefaults,
    ScheduleSettings,
    Schedule,
    ScheduleRunNowResult,
    ProviderSettings as ProviderSettingsState,
  } from "../../server/src/panel/panel-contracts.js";
  import { ApiError, post, request } from "./api.js";
  import logo from "./nimbot-logo.svg?inline";
  import {
    applyAppearance,
    saveAppearance,
    systemAppearance,
    type Appearance,
  } from "./appearance.js";
  import PasswordSetup from "./PasswordSetup.svelte";
  import Dashboard from "./Dashboard.svelte";
  import ChatWidget from "./ChatWidget.svelte";
  import {
    ActionButton,
    Checkbox,
    PageHeader,
    Icon,
    PasswordField,
    TextField,
  } from "./components/index.js";
  import AgentForm from "./AgentForm.svelte";
  import TelegramSettings from "./channels/TelegramSettings.svelte";
  import DiscordSettings from "./channels/DiscordSettings.svelte";
  import WhatsAppSettings from "./channels/WhatsAppSettings.svelte";
  import AgentStatus from "./AgentStatus.svelte";
  import OptionSearch from "./top-bar/OptionSearch.svelte";
  import { configurationOptions } from "./option-search.js";
  import AgentNavigation, {
    type AgentSectionLink,
  } from "./navigation/AgentNavigation.svelte";
  import AgentDock from "./navigation/AgentDock.svelte";
  import Rules from "./Rules.svelte";
  import Skills from "./skills/Skills.svelte";
  import ProviderSettings from "./ProviderSettings.svelte";
  import AgentUsageView from "./AgentUsage.svelte";
  import type {
    AgentModels,
    AgentUsage,
    ModelSelection,
  } from "../../server/src/providers/usage-contracts.js";
  import Memory from "./Memory.svelte";
  import GitCredentials from "./GitCredentials.svelte";
  import BackupSettings from "./BackupSettings.svelte";
  import AppearanceOptions from "./settings/AppearanceOptions.svelte";
  import LanguageOptions from "./settings/LanguageOptions.svelte";
  import ZoneClock from "./settings/ZoneClock.svelte";
  import SettingsTile from "./settings/SettingsTile.svelte";
  import Approvals from "./Approvals.svelte";
  import Peers from "./Peers.svelte";
  import AgentOwnership from "./AgentOwnership.svelte";
  import Users from "./Users.svelte";
  import InviteAccept from "./InviteAccept.svelte";
  import AccountSettings from "./settings/AccountSettings.svelte";
  import Executions from "./Executions.svelte";
  import Delegations from "./Delegations.svelte";
  import McpAgentAccess from "./McpAgentAccess.svelte";
  import Contacts from "./Contacts.svelte";
  import type {
    ContactMessage,
    HandoffMessage,
    PanelContact as Contact,
  } from "../../server/src/panel/panel-contracts.js";
  import { mcpActivationMessage } from "./mcp-activation-message.js";
  import McpCatalog from "./McpCatalog.svelte";
  import type { McpDefinitionSettings } from "../../server/src/mcp/mcp-catalog.js";
  import McpDefinitionForm from "./McpDefinitionForm.svelte";
  import type { PeerGrant } from "../../server/src/peers/agent-grants.js";
  import type { ApprovalRequest } from "../../server/src/approvals/approval-store.js";
  import type { ApprovalRule } from "../../server/src/approvals/approval-rules.js";
  import type { MemoryEntry } from "../../server/src/memory/host-memories.js";
  import Schedules from "./schedules/Schedules.svelte";
  import { scheduleText as getScheduleText } from "./labels.js";
  const scheduleText = $derived(getScheduleText($messages));

  const { initialAppearance }: { initialAppearance: Appearance } = $props();
  let appearance = $state(untrack(() => initialAppearance));
  // Agent settings moved into General and channels split by type; keep old links working.
  function withoutLegacySettings(next: string) {
    const url = new URL(next, location.origin);
    const [, agentId, view] =
      url.pathname.match(/^\/agents\/([^/]+)\/(settings|channels)$/) ?? [];
    if (!agentId) return next;
    if (view === "settings")
      return `/agents/${agentId}/setup${url.search}#agent-settings`;
    const channel =
      url.hash === "#discord-connection"
        ? "discord"
        : url.hash === "#whatsapp-connection"
          ? "whatsapp"
          : "telegram";
    return `/agents/${agentId}/${channel}${url.search}${url.hash}`;
  }
  {
    const current = location.pathname + location.search + location.hash;
    const canonical = withoutLegacySettings(current);
    if (canonical !== current) history.replaceState(null, "", canonical);
  }
  let path = $state(location.pathname);
  let setupToken = $state("");
  if (location.pathname === "/setup" || location.pathname === "/invite") {
    setupToken = new URLSearchParams(location.hash.slice(1)).get("token") ?? "";
    history.replaceState(null, "", location.pathname + location.search);
  }
  let pageSearch = location.search;
  let session = $state<PanelSession>();
  let status = $state<PanelStatus>({ agents: [] });
  let optionQuery = $state("");
  let directoryLoading = $state(false);
  let directoryUnavailable = $state(false);
  let directoryAttempt = $state(0);
  let agent = $state<AgentDetail>();
  let providerSettings = $state<ProviderSettingsState>();
  let providerSettingsErrorMessage = $state<() => string>();
  const providerSettingsError = $derived(
    providerSettingsErrorMessage?.() ?? "",
  );
  let agentModels = $state<AgentModels>();
  let usage = $state<AgentUsage>();
  let usageBefore = $state(usageCursor(location.search));
  let schedules = $state<ScheduleList>();
  let scheduleTimeZone = $state("");
  let scheduleTimeZoneErrorMessage = $state<() => string>();
  const scheduleTimeZoneError = $derived(
    scheduleTimeZoneErrorMessage?.() ?? "",
  );
  let memories = $state<{ memories: MemoryEntry[]; hasMore: boolean }>();
  let contacts = $state<Contact[]>();
  let memoryPage = $state(1);
  let delegations = $state<DelegationHistory>();
  let executionQuery = $state(new URLSearchParams(location.search));
  let executions = $state<ExecutionPage>();
  let executionDetail = $state<ExecutionDetail | null>();
  let delegationPage = $state(delegationPageOf(location.search));
  let mcpDefinitions = $state<McpDefinitionSummary[]>([]);
  let mcpExamples = $state<readonly McpExample[]>([]);
  let mcpExample = $state<McpExample>();
  let mcpExampleId = $state(
    new URLSearchParams(location.search).get("example"),
  );
  let mcpDefinition = $state<McpDefinitionDetail>();
  let mcpDiagnostic = $state<McpDiagnostic>();
  let mcpDiscovery = $state<McpDiscoveryResult>();
  let mcpAgentDefinitions = $state<McpAgentDefinition[]>();
  let peers = $state<{
    grants: PeerGrant[];
    candidates: { id: string; name: string }[];
  }>();
  let approvalHistory = $state<{
    requests: ApprovalRequest[];
    hasMore: boolean;
  }>();
  let approvalRules = $state<{ rules: ApprovalRule[]; hasMore: boolean }>();
  let loaded = $state(false);
  let contentAvailable = $state(false);
  let missing = $state(false);
  let options = $derived(
    configurationOptions($messages, session?.capabilities, status.agents),
  );
  let busy = $state(false);
  let errorMessage = $state<() => string>();
  const error = $derived(errorMessage?.() ?? "");
  let updateErrorMessage = $state<() => string>();
  const updateError = $derived(updateErrorMessage?.() ?? "");
  let noticeMessage = $state<() => string>();
  const notice = $derived(noticeMessage?.() ?? "");
  let password = $state("");
  let username = $state("");
  let deleteData = $state(false);
  let compact = $state(false);
  let menuOpen = $state(false);
  let chatWidget = $state<ReturnType<typeof ChatWidget>>();
  let unreadByAgent = $state<Record<string, number>>({});
  let controller: AbortController | undefined;
  let inFlight = false;
  let route = $derived(
    path.match(
      /^\/agents\/([^/]+)\/(setup|telegram|discord|whatsapp|rules|skills|usage|memory|approvals|access|delegations|executions|schedules|token|delete|process\/(?:stop|restart))$/,
    ),
  );
  let mcpRoute = $derived(path.match(/^\/mcp(?:\/([^/]+))?$/));
  let mainLinks = $derived(
    (
      [
        {
          href: "/",
          label: $messages("Agents"),
          icon: "grid",
          available: true,
        },
        {
          href: "/providers",
          label: $messages("AI providers"),
          icon: "shield",
          available: session?.capabilities.providers,
        },
        {
          href: "/git-credentials",
          label: $messages("Git credentials"),
          icon: "key",
          available: session?.capabilities.gitCredentials,
        },
        {
          href: "/mcp",
          label: $messages("MCP catalog"),
          icon: "plug",
          available: session?.capabilities.mcpCatalog,
        },
        {
          href: "/skills",
          label: $messages("Skills"),
          icon: "notebook",
          available:
            session?.capabilities.skills &&
            session.capabilities.sharedLibraries,
        },
        {
          href: "/rules",
          label: $messages("Rules"),
          icon: "check",
          available:
            session?.capabilities.rules && session.capabilities.sharedLibraries,
        },
        {
          href: "/users",
          label: $messages("Users"),
          icon: "shield",
          available: session?.capabilities.users,
        },
        {
          href: "/agents/new",
          label: $messages("New agent"),
          icon: "plus",
          available: session?.capabilities.createAgent,
        },
        {
          href: "/settings",
          label: $messages("Settings"),
          icon: "settings",
          available: true,
        },
      ] as const
    ).filter((link) => link.available),
  );
  const authenticationPage = $derived(
    path === "/login" || path === "/setup" || path === "/invite",
  );
  let pageCard = $derived(!!session && !authenticationPage);
  let agentListLoading = $derived(path === "/" ? !loaded : directoryLoading);
  let agentListUnavailable = $derived(
    path === "/" ? !!updateError : directoryUnavailable,
  );
  let agentLinks = $derived(
    (
      [
        {
          view: "setup",
          label: $messages("General"),
          icon: "home",
          group: "Agent",
        },
        {
          view: "telegram",
          label: "Telegram",
          icon: "telegram",
          group: "Connections",
        },
        {
          view: "discord",
          label: "Discord",
          icon: "discord",
          group: "Connections",
          hidden: !agent?.discord,
        },
        {
          view: "whatsapp",
          label: "WhatsApp",
          icon: "whatsapp",
          group: "Connections",
          hidden: !agent?.whatsapp,
        },
        {
          view: "usage",
          label: $messages("Model and usage"),
          icon: "activity",
          group: "Agent",
        },
        {
          view: "contacts",
          label: $messages("Contacts"),
          icon: "chat",
          group: "Agent",
          hidden: !agent?.settings?.globalListening,
        },
        {
          view: "rules",
          label: $messages("Rules"),
          icon: "check",
          group: "Behavior",
          hidden: !session?.capabilities.rules,
        },
        {
          view: "skills",
          label: $messages("Skills"),
          icon: "notebook",
          group: "Behavior",
          hidden: !session?.capabilities.skills,
        },
        {
          view: "memory",
          label: $messages("Memory"),
          icon: "notebook",
          group: "Behavior",
        },
        {
          view: "schedules",
          label: scheduleText.link,
          icon: "clock",
          group: "Behavior",
        },
        {
          view: "approvals",
          label: $messages("Approvals"),
          icon: "shield",
          group: "Control",
        },
        {
          view: "access",
          label: $messages("Access"),
          icon: "key",
          group: "Control",
        },
        {
          view: "executions",
          label: $messages("Executions"),
          icon: "activity",
          group: "Control",
          hidden: !session?.capabilities.executions,
        },
        {
          view: "delegations",
          label: $messages("Delegations"),
          icon: "delegate",
          group: "Control",
        },
      ] satisfies (AgentSectionLink & { hidden?: boolean })[]
    ).filter((link) => !link.hidden),
  );
  let currentAgent = $derived(
    agent ??
      status.agents.find((item) => encodeURIComponent(item.id) === route?.[1]),
  );
  let switchSection = $derived(
    agentLinks.some((link) => link.view === route?.[2])
      ? (route?.[2] ?? "setup")
      : "setup",
  );
  $effect(() => {
    if (!session || path === "/" || path === "/login") return;
    // Refresh the agent directory independently of the selected page.
    void directoryAttempt;
    const current = new AbortController();
    directoryLoading = true;
    directoryUnavailable = false;
    void request<PanelStatus>("/api/status", { signal: current.signal })
      .then((data) => {
        if (!current.signal.aborted) status = data;
      })
      .catch((cause: unknown) => {
        if (current.signal.aborted) return;
        if (cause instanceof ApiError && cause.status === 401) expired();
        else directoryUnavailable = true;
      })
      .finally(() => {
        if (!current.signal.aborted) directoryLoading = false;
      });
    return () => current.abort();
  });
  function refreshAgentDirectory() {
    if (path === "/") {
      if (updateError) void load();
    } else if (!directoryLoading) directoryAttempt++;
  }
  let title = $derived(
    path === "/setup"
      ? $messages("Create administrator account")
      : path === "/invite"
        ? $messages("Create your account")
        : path === "/login"
          ? $messages("Sign in")
          : path === "/users"
            ? $messages("Users")
            : path === "/"
              ? $messages("Agents")
              : path === "/providers"
                ? $messages("AI providers")
                : path === "/git-credentials"
                  ? $messages("Git credentials")
                  : mcpRoute
                    ? $messages("MCP catalog")
                    : route?.[2] === "executions"
                      ? $messages("Executions")
                      : route?.[2] === "telegram"
                        ? "Telegram"
                        : route?.[2] === "discord"
                          ? "Discord"
                          : route?.[2] === "whatsapp"
                            ? "WhatsApp"
                            : route?.[2] === "access"
                              ? $messages("Access")
                              : route?.[2] === "usage"
                                ? $messages("Model and usage")
                                : route?.[2] === "schedules"
                                  ? scheduleText.pageTitle
                                  : route?.[2] === "delegations"
                                    ? $messages("Delegations")
                                    : route?.[2] === "approvals"
                                      ? $messages("Approvals")
                                      : route?.[2] === "memory"
                                        ? $messages("Memory")
                                        : path === "/agents/new"
                                          ? $messages("Create agent")
                                          : route?.[2] === "token"
                                            ? $messages("Bot token")
                                            : route?.[2] === "delete"
                                              ? $messages("Delete agent")
                                              : route?.[2] === "process/restart"
                                                ? $messages("Restart agent")
                                                : route?.[2] === "process/stop"
                                                  ? $messages("Stop agent")
                                                  : path === "/skills" ||
                                                      route?.[2] === "skills"
                                                    ? $messages("Skills")
                                                    : path === "/rules" ||
                                                        route?.[2] === "rules"
                                                      ? $messages("Rules")
                                                      : $messages(
                                                          "Agent setup",
                                                        ),
  );
  let viewLabel = $derived(
    path === "/settings"
      ? $messages("Settings")
      : route?.[2] === "setup"
        ? $messages("General")
        : title,
  );

  async function focusDestination(
    fallback = true,
    previousFocus = document.activeElement,
  ) {
    const url = location.href;
    await tick();
    if (location.href !== url) return;
    if (
      document.activeElement !== previousFocus &&
      document.activeElement !== document.body
    )
      return;
    const main = document.getElementById("main");
    if (!main) return;
    const target = document.getElementById(location.hash.slice(1));
    if (target && target !== main && main.contains(target)) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "center" });
    } else if (fallback) {
      main.querySelector("h1")?.focus();
    }
  }
  function usageCursor(search: string) {
    const value = Number(new URLSearchParams(search).get("before"));
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  }
  function delegationPageOf(search: string) {
    const page = Number(new URLSearchParams(search).get("page"));
    return Number.isInteger(page) && page >= 1 && page <= 1000 ? page : 1;
  }
  function navigate(next: string, replace = false) {
    controller?.abort();
    controller = undefined;
    inFlight = false;
    next = withoutLegacySettings(next);
    const destination = new URL(next, location.origin);
    if (destination.pathname === "/setup" && destination.hash) {
      setupToken =
        new URLSearchParams(destination.hash.slice(1)).get("token") ?? "";
      next = destination.pathname + destination.search;
    } else if (destination.pathname !== "/setup") setupToken = "";
    if (replace) history.replaceState(null, "", next);
    else history.pushState(null, "", next);
    const url = new URL(next, location.origin);
    path = url.pathname;
    pageSearch = url.search;
    optionQuery = "";
    directoryLoading = false;
    directoryUnavailable = false;
    delegationPage = delegationPageOf(url.search);
    executionQuery = new URLSearchParams(url.search);
    executions = undefined;
    executionDetail = undefined;
    usageBefore = usageCursor(url.search);
    agentModels = undefined;
    usage = undefined;
    delegations = undefined;
    mcpDefinition = undefined;
    mcpDiagnostic = undefined;
    mcpDiscovery = undefined;
    mcpExampleId = url.searchParams.get("example");
    mcpExample = undefined;
    mcpExamples = [];
    mcpDefinitions = [];
    mcpAgentDefinitions = undefined;
    peers = undefined;
    if (
      !agent ||
      !url.pathname.startsWith(`/agents/${encodeURIComponent(agent.id)}/`)
    )
      agent = undefined;
    providerSettings = undefined;
    providerSettingsErrorMessage = undefined;
    schedules = undefined;
    scheduleTimeZone = "";
    scheduleTimeZoneErrorMessage = undefined;
    loaded = false;
    contentAvailable = false;
    missing = false;
    errorMessage = undefined;
    updateErrorMessage = undefined;
    noticeMessage = undefined;
    password = "";
    deleteData = false;
    menuOpen = false;
    void load();
  }
  function expired() {
    session = undefined;
    status = { agents: [] };
    navigate("/login", true);
  }
  async function loadAccessSection<T>(
    url: string,
    signal: AbortSignal,
    update: (data: T | undefined) => void,
  ) {
    try {
      const data = await request<T>(url, { signal });
      if (!signal.aborted) update(data);
    } catch (cause) {
      if (signal.aborted || (cause instanceof ApiError && cause.status === 401))
        throw cause;
      update(undefined);
    }
  }
  async function load(accessSection?: "peers" | "mcp") {
    if (inFlight) return;
    if (authenticationPage) {
      loaded = true;
      if (path === "/login") {
        const auth = await request<PanelAuthStatus>("/api/auth/status").catch(
          () => undefined,
        );
        if (path === "/login" && auth?.setupRequired) navigate("/setup", true);
      }
      return;
    }
    inFlight = true;
    const current = new AbortController();
    controller = current;
    const initial = !loaded;
    const previousFocus = document.activeElement;
    try {
      if (!session)
        session = await request<PanelSession>("/api/session", {
          signal: current.signal,
        });
      if (current.signal.aborted) return;
      if (path === "/")
        status = await request<PanelStatus>("/api/status", {
          signal: current.signal,
        });
      else if (path === "/skills")
        missing =
          !session.capabilities.skills || !session.capabilities.sharedLibraries;
      else if (path === "/rules")
        missing =
          !session.capabilities.rules || !session.capabilities.sharedLibraries;
      else if (path === "/users") missing = !session.capabilities.users;
      else if (path === "/settings") {
        if (session.capabilities.scheduleSettings) {
          try {
            const defaults = await request<ScheduleDefaults>(
              "/api/settings/schedules",
              {
                signal: current.signal,
              },
            );
            if (!current.signal.aborted) scheduleTimeZone = defaults.timeZone;
          } catch (cause) {
            if (!(cause instanceof ApiError && cause.status === 503))
              throw cause;
          }
        }
      } else if (path === "/git-credentials") {
        missing = !session.capabilities.gitCredentials;
      } else if (path === "/providers") {
        try {
          providerSettings = await request<ProviderSettingsState>(
            "/api/providers",
            { signal: current.signal },
          );
          providerSettingsErrorMessage = undefined;
        } catch (cause) {
          if (
            current.signal.aborted ||
            (cause instanceof ApiError && cause.status === 401)
          )
            throw cause;
          providerSettings = undefined;
          providerSettingsErrorMessage = () =>
            cause instanceof ApiError
              ? cause.display($messages)
              : $messages(
                  "Could not load provider settings from the Nimbot Server.",
                );
        }
      } else if (mcpRoute) {
        const id = mcpRoute[1];
        if (!session.capabilities.mcpCatalog) missing = true;
        else if (!id || (id === "new" && mcpExampleId !== null)) {
          const data = await request<McpCatalogList>("/api/mcp", {
            signal: current.signal,
          });
          if (current.signal.aborted) return;
          mcpDefinitions = data.definitions;
          mcpExamples = data.examples;
          if (id === "new") {
            mcpExample = data.examples.find(({ id }) => id === mcpExampleId);
            missing = !mcpExample;
          }
        } else if (id !== "new") {
          const url = `/api/mcp/${id}`;
          const definition = await request<McpDefinitionDetail>(url, {
            signal: current.signal,
          });
          if (current.signal.aborted) return;
          mcpDefinition = definition;
        }
      } else if (route) {
        const detail = await request<AgentDetail>(`/api/agents/${route[1]}`, {
          signal: current.signal,
        });
        if (current.signal.aborted) return;
        agent = detail;
        if (route[2] === "usage") {
          const url = `/api/agents/${route[1]}`;
          [agentModels, usage] = await Promise.all([
            request<AgentModels>(`${url}/models`, { signal: current.signal }),
            request<AgentUsage>(
              `${url}/usage${usageBefore ? `?before=${usageBefore}` : ""}`,
              { signal: current.signal },
            ),
          ]);
        }
        if (route[2] === "access") {
          const url = `/api/agents/${route[1]}`;
          await Promise.all([
            accessSection !== "mcp" &&
              loadAccessSection<NonNullable<typeof peers>>(
                `${url}/peers`,
                current.signal,
                (data) => (peers = data),
              ),
            accessSection !== "peers" &&
              session.capabilities.mcp &&
              loadAccessSection<{ definitions: McpAgentDefinition[] }>(
                `${url}/mcp`,
                current.signal,
                (data) => (mcpAgentDefinitions = data?.definitions),
              ),
          ]);
          if (current.signal.aborted) return;
        }
        if (route[2] === "executions") {
          const base = `/api/agents/${route[1]}/executions`;
          const selected = executionQuery.get("task");
          if (selected) {
            try {
              const data = await request<ExecutionDetail>(
                `${base}/${encodeURIComponent(selected)}`,
                { signal: current.signal },
              );
              if (!current.signal.aborted) executionDetail = data;
            } catch (cause) {
              if (!(cause instanceof ApiError) || cause.status !== 404)
                throw cause;
              if (!current.signal.aborted) executionDetail = null;
            }
          } else {
            const before = executionQuery.get("before");
            const query = before ? `?before=${encodeURIComponent(before)}` : "";
            const data = await request<ExecutionPage>(base + query, {
              signal: current.signal,
            });
            if (!current.signal.aborted) executions = data;
          }
          if (current.signal.aborted) return;
        }
        if (route[2] === "delegations") {
          try {
            delegations = await request<DelegationHistory>(
              `/api/agents/${route[1]}/delegations?page=${delegationPage}`,
              { signal: current.signal },
            );
          } catch (cause) {
            if (
              current.signal.aborted ||
              (cause instanceof ApiError && cause.status === 401)
            )
              throw cause;
            delegations = undefined;
          }
        }
        if (route[2] === "approvals") {
          try {
            [approvalHistory, approvalRules] = await Promise.all([
              request<typeof approvalHistory>(
                `/api/agents/${route[1]}/approvals`,
                { signal: current.signal },
              ),
              request<typeof approvalRules>(
                `/api/agents/${route[1]}/approvals/rules`,
                { signal: current.signal },
              ),
            ]);
          } catch (cause) {
            if (
              current.signal.aborted ||
              (cause instanceof ApiError && cause.status === 401)
            )
              throw cause;
            approvalHistory = undefined;
            approvalRules = undefined;
          }
        }
        if (route[2] === "contacts") {
          try {
            contacts = (
              await request<{ contacts: Contact[] }>(
                `/api/agents/${route[1]}/contacts`,
                { signal: current.signal },
              )
            ).contacts;
          } catch (cause) {
            if (
              current.signal.aborted ||
              (cause instanceof ApiError && cause.status === 401)
            )
              throw cause;
            contacts = undefined;
          }
        }
        if (route[2] === "memory") {
          try {
            memories = await request(
              `/api/agents/${route[1]}/memories?page=${memoryPage}`,
              { signal: current.signal },
            );
          } catch (cause) {
            if (
              current.signal.aborted ||
              (cause instanceof ApiError && cause.status === 401)
            )
              throw cause;
            memories = undefined;
          }
        }
        const view = route[2];
        if (view === "schedules")
          schedules = await request<ScheduleList>(
            `/api/agents/${route[1]}/schedules`,
            { signal: current.signal },
          );
        missing =
          (view === "rules" && !session.capabilities.rules) ||
          (view === "skills" && !session.capabilities.skills) ||
          (view === "discord" && !agent.discord) ||
          (view === "whatsapp" && !agent.whatsapp) ||
          (view === "token" && !agent.capabilities.replaceToken) ||
          (view === "delete" && !agent.capabilities.delete) ||
          (view === "process/stop" && !agent.capabilities.process?.stop) ||
          (view === "process/restart" && !agent.capabilities.process?.restart);
      } else
        missing = path !== "/agents/new" || !session.capabilities.createAgent;
      updateErrorMessage = undefined;
      contentAvailable = true;
      loaded = true;
      if (initial) void focusDestination(true, previousFocus);
    } catch (cause) {
      if (current.signal.aborted) return;
      if (cause instanceof ApiError && cause.status === 401) {
        expired();
        return;
      }
      if (cause instanceof ApiError && cause.status === 404) {
        missing = true;
        agent = undefined;
      } else {
        updateErrorMessage = () =>
          contentAvailable
            ? $messages(
                "Could not update this view ({0}). Showing the last loaded data.",
                viewLabel,
              )
            : $messages("Could not load this view ({0}).", viewLabel);
      }
      loaded = true;
    } finally {
      if (controller === current) {
        inFlight = false;
        controller = undefined;
      }
    }
  }
  async function mutate<T>(
    url: string,
    fields: Record<string, string> | string,
    done: (result: T) => void,
    handleError?: (error: ApiError) => boolean,
  ) {
    if (busy) return;
    busy = true;
    errorMessage = undefined;
    noticeMessage = undefined;
    const startedPath = path;
    try {
      const result = await post<T>(url, fields);
      if (path === startedPath) done(result);
      return true;
    } catch (cause) {
      if (path !== startedPath) return;
      if (
        cause instanceof ApiError &&
        cause.status === 401 &&
        path !== "/login"
      ) {
        expired();
        return;
      }
      if (cause instanceof ApiError && handleError?.(cause)) return;
      if (
        startedPath === "/login" &&
        (!(cause instanceof ApiError) || cause.status >= 500)
      ) {
        const recovered = await request<PanelSession>("/api/session").catch(
          () => undefined,
        );
        if (path !== startedPath) return;
        if (recovered) {
          session = recovered;
          navigate("/");
          return;
        }
        errorMessage = () =>
          $messages(
            "Could not confirm sign-in. Check your connection and try signing in again.",
          );
      } else
        errorMessage = () =>
          cause instanceof ApiError
            ? cause.display($messages)
            : $messages(
                "The result could not be confirmed. Refresh the status before retrying.",
              );
      await tick();
      document.getElementById("form-error")?.focus();
    } finally {
      busy = false;
    }
  }
  async function login(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    const submitted = password;
    password = "";
    await mutate(
      "/api/login",
      { username: username.trim(), password: submitted },
      () => {
        session = undefined;
        navigate("/");
      },
    );
    if (error) document.getElementById("password")?.focus();
  }
  async function submit(fields: Record<string, string>) {
    if (path === "/agents/new") {
      await mutate<{ agentId: string }>("/api/agents", fields, (result) =>
        navigate(`/agents/${encodeURIComponent(result.agentId)}/setup`),
      );
    } else if (agent && route) {
      const mode = route[2] === "token" ? "token" : "settings";
      await mutate(
        `/api/agents/${encodeURIComponent(agent.id)}/${mode}`,
        fields,
        () => {
          noticeMessage = () =>
            mode === "token"
              ? $messages(
                  "Token saved. Restart this agent to reconnect its bot.",
                )
              : $messages("Changes saved.");
          if (mode === "settings") {
            directoryAttempt++;
            void load();
          }
        },
      );
    }
  }
  async function connectTelegram(fields: Record<string, string>) {
    if (!agent) return;
    await mutate(
      `/api/agents/${encodeURIComponent(agent.id)}/telegram`,
      fields,
      () => {
        noticeMessage = () => $messages("Telegram connection saved.");
        void load();
      },
    );
  }
  async function syncAvatar() {
    if (!agent) return;
    await mutate(
      `/api/agents/${encodeURIComponent(agent.id)}/avatar/sync`,
      {},
      () => {
        noticeMessage = () => $messages("Bot avatars updated.");
      },
    );
  }
  async function discordAction(
    kind: "save" | "remove" | "test",
    fields: Record<string, string>,
    handleSaveError?: (error: ApiError) => boolean,
  ) {
    if (!agent) return;
    if (kind === "test") {
      await mutate<
        import("../../server/src/notifications/notification-store.js").NotificationRecord
      >(
        `/api/agents/${encodeURIComponent(agent.id)}/discord/test`,
        fields,
        (result) => {
          noticeMessage = () =>
            result.status === "delivered"
              ? $messages("Discord test delivered.")
              : result.status === "sending"
                ? $messages(
                    "Discord test is still sending. Check its status again.",
                  )
                : result.status === "uncertain"
                  ? $messages(
                      "Discord delivery is uncertain. Check your DMs before sending a new test.",
                    )
                  : result.reason === "rate_limited"
                    ? $messages(
                        "Discord test was rate limited. Wait before sending a new test.",
                      )
                    : result.reason === "rejected"
                      ? $messages(
                          "Discord rejected the test. Check your DM settings and whether the bot is blocked.",
                        )
                      : $messages(
                          "Discord test failed. Check the saved connection and DM availability.",
                        );
        },
      );
      return;
    }
    return mutate<{ cleanupPending: boolean }>(
      `/api/agents/${encodeURIComponent(agent.id)}/discord${kind === "remove" ? "/remove" : ""}`,
      fields,
      (result) => {
        noticeMessage = () =>
          (kind === "remove"
            ? $messages("Discord removed.")
            : $messages("Discord connection saved.")) +
          (result.cleanupPending
            ? $messages(
                " An unused credential file could not be erased. Check server storage permissions.",
              )
            : "");
        void load();
      },
      handleSaveError,
    );
  }
  async function whatsappAction(
    kind: "save" | "remove" | "test",
    fields: Record<string, string>,
    handleSaveError?: (error: ApiError) => boolean,
  ) {
    if (!agent) return;
    if (kind === "test") {
      await mutate<
        import("../../server/src/notifications/notification-store.js").NotificationRecord
      >(
        `/api/agents/${encodeURIComponent(agent.id)}/whatsapp/test`,
        fields,
        (result) => {
          noticeMessage = () =>
            result.status === "delivered"
              ? $messages("WhatsApp test delivered.")
              : result.status === "sending"
                ? $messages(
                    "WhatsApp test is still sending. Check its status again.",
                  )
                : result.status === "uncertain"
                  ? $messages(
                      "WhatsApp delivery is uncertain. Check your chat before sending a new test.",
                    )
                  : result.reason === "window_closed"
                    ? $messages(
                        "The 24-hour window is closed. Send a message to the agent on WhatsApp first.",
                      )
                    : result.reason === "rate_limited"
                      ? $messages(
                          "WhatsApp test was rate limited. Wait before sending a new test.",
                        )
                      : result.reason === "rejected"
                        ? $messages(
                            "Meta rejected the test. Check the access token and its WhatsApp permissions.",
                          )
                        : $messages(
                            "WhatsApp test failed. Check the saved connection.",
                          );
        },
      );
      return;
    }
    return mutate<{ cleanupPending: boolean }>(
      `/api/agents/${encodeURIComponent(agent.id)}/whatsapp${kind === "remove" ? "/remove" : ""}`,
      fields,
      (result) => {
        noticeMessage = () =>
          (kind === "remove"
            ? $messages("WhatsApp removed.")
            : $messages("WhatsApp connection saved.")) +
          (result.cleanupPending
            ? $messages(
                " An unused credential file could not be erased. Check server storage permissions.",
              )
            : "");
        void load();
      },
      handleSaveError,
    );
  }
  async function action(kind: "start" | "restart" | "stop" | "delete") {
    if (!agent) return;
    const id = encodeURIComponent(agent.id);
    const target = kind === "delete" ? "delete" : "process";
    await mutate(
      `/api/agents/${id}/${target}`,
      { action: kind, confirm: agent.id, deleteData: String(deleteData) },
      () => {
        if (kind === "delete") navigate("/");
        else if (kind === "stop" || kind === "restart") {
          navigate(`/agents/${id}/setup`);
          noticeMessage = () =>
            kind === "restart"
              ? $messages(
                  "Agent restarted. Active work may have been interrupted.",
                )
              : $messages("Agent stopped. Files and history were kept.");
        } else {
          noticeMessage = () => $messages("Agent started.");
          controller?.abort();
          controller = undefined;
          inFlight = false;
          void load();
        }
      },
    );
  }
  async function saveModel(model: ModelSelection | null) {
    if (!agent) return;
    await mutate<{ selected: ModelSelection | null }>(
      `/api/agents/${encodeURIComponent(agent.id)}/model`,
      JSON.stringify({ model }),
      ({ selected }) => {
        if (agentModels) agentModels = { ...agentModels, selected };
        if (usage) usage = { ...usage, quota: null };
        noticeMessage = () => $messages("Model saved for new turns.");
        void load();
      },
    );
  }
  async function providerAction(
    id: string,
    kind: "save" | "remove" | "login" | "cancel",
    value = "",
  ) {
    const suffix =
      kind === "login"
        ? "/device-login"
        : kind === "cancel"
          ? `/device-login/${encodeURIComponent(value)}/cancel`
          : kind === "remove"
            ? "/remove"
            : "";
    await mutate(
      `/api/providers/${encodeURIComponent(id)}${suffix}`,
      kind === "save" ? { key: value } : {},
      () => {
        noticeMessage = () =>
          kind === "save"
            ? $messages("API key saved for all agents.")
            : kind === "remove"
              ? $messages("Provider disconnected for all agents.")
              : kind === "cancel"
                ? $messages("Login status updated.")
                : $messages(
                    "Device login started. Complete authorization using the link below.",
                  );
        void load();
      },
    );
  }

  async function saveMcp(
    settings: McpDefinitionSettings & { reviewedTools: string[] },
  ) {
    if (mcpDefinition) {
      await mutate<{ definition: McpDefinition; cleanupPending: boolean }>(
        `/api/mcp/${encodeURIComponent(mcpDefinition.id)}`,
        JSON.stringify({ ...settings, revision: mcpDefinition.revision }),
        (result) => {
          mcpDiagnostic = undefined;
          mcpDiscovery = undefined;
          mcpDefinition = {
            ...result.definition,
            environment:
              settings.environment === undefined
                ? mcpDefinition?.environment
                : (settings.environment ?? {}),
          };
          controller?.abort();
          inFlight = false;
          void load();
          noticeMessage = () =>
            result.cleanupPending
              ? $messages("Integration saved. Credential cleanup is pending.")
              : $messages("Integration saved.");
        },
      );
    } else {
      await mutate<McpDefinition & { activation?: McpActivationResult }>(
        "/api/mcp",
        JSON.stringify(settings),
        (result) => {
          navigate(`/mcp/${encodeURIComponent(result.id)}`, true);
          mcpDiagnostic =
            result.activation &&
            result.activation.status !== "connected" &&
            "diagnostic" in result.activation
              ? result.activation.diagnostic
              : undefined;
          noticeMessage = () =>
            result.activation
              ? mcpActivationMessage($messages, result.activation)
              : $messages("Integration saved.");
        },
      );
    }
  }
  async function deleteMcp(definition: McpDefinitionSummary) {
    if (
      busy ||
      !window.confirm(
        $messages(
          "Delete {0}? This removes the integration, its tools, and its shared credential for all agents.",
          definition.label,
        ),
      )
    )
      return;
    await mutate<{ cleanupPending: boolean }>(
      `/api/mcp/${encodeURIComponent(definition.id)}/delete`,
      JSON.stringify({ revision: definition.revision }),
      ({ cleanupPending }) => {
        navigate("/mcp", true);
        noticeMessage = () =>
          cleanupPending
            ? $messages("Integration deleted. Credential cleanup is pending.")
            : $messages("Integration deleted.");
      },
    );
  }
  async function discoverMcp() {
    if (!mcpDefinition || busy) return;
    mcpDiscovery = undefined;
    await mutate<McpConnectionTestResult>(
      `/api/mcp/${encodeURIComponent(mcpDefinition.id)}/discover`,
      JSON.stringify({ revision: mcpDefinition.revision }),
      (result) => {
        mcpDefinition = {
          ...result.definition,
          environment: mcpDefinition?.environment,
        };
        mcpDiscovery =
          result.activation.status === "catalog_limit"
            ? undefined
            : result.discovery;
        mcpDiagnostic =
          result.activation.status !== "connected"
            ? result.activation.diagnostic
            : undefined;
        noticeMessage = () =>
          mcpActivationMessage($messages, result.activation);
      },
    );
  }
  async function activateMcpTools() {
    if (!mcpDefinition) return;
    await mutate<{
      definition: McpDefinition;
      activation: McpActivationResult;
    }>(
      `/api/mcp/${encodeURIComponent(mcpDefinition.id)}/activate-tools`,
      JSON.stringify({ revision: mcpDefinition.revision }),
      (result) => {
        mcpDefinition = {
          ...result.definition,
          environment: mcpDefinition?.environment,
        };
        mcpDiscovery = undefined;
        mcpDiagnostic =
          result.activation &&
          result.activation.status !== "connected" &&
          "diagnostic" in result.activation
            ? result.activation.diagnostic
            : undefined;
        noticeMessage = () =>
          mcpActivationMessage($messages, result.activation);
      },
    );
  }
  async function saveMcpCredential(token: string | null) {
    if (!mcpDefinition || busy) return;
    await mutate<{
      definition: McpDefinition;
      cleanupPending: boolean;
      activation?: McpActivationResult;
    }>(
      `/api/mcp/${encodeURIComponent(mcpDefinition.id)}/credential`,
      JSON.stringify({ revision: mcpDefinition.revision, token }),
      (result) => {
        mcpDefinition = {
          ...result.definition,
          environment: mcpDefinition?.environment,
        };
        mcpDiscovery = undefined;
        mcpDiagnostic =
          result.activation &&
          result.activation.status !== "connected" &&
          "diagnostic" in result.activation
            ? result.activation.diagnostic
            : undefined;
        noticeMessage = () =>
          [
            token === null
              ? $messages("Credential removed.")
              : $messages("Credential saved."),
            result.activation
              ? mcpActivationMessage($messages, result.activation)
              : "",
            result.cleanupPending
              ? $messages("Credential cleanup is pending.")
              : "",
          ]
            .filter(Boolean)
            .join(" ");
      },
    );
  }
  async function mcpAgentAction(
    definition: McpAgentDefinition,
    enabled: boolean,
  ) {
    if (!agent) return;
    await mutate<{ accessEnabled: boolean }>(
      `/api/agents/${encodeURIComponent(agent.id)}/mcp/${encodeURIComponent(definition.id)}/access`,
      JSON.stringify({ revision: definition.revision, enabled }),
      ({ accessEnabled }) => {
        mcpAgentDefinitions = mcpAgentDefinitions?.map((item) =>
          item.id === definition.id ? { ...item, accessEnabled } : item,
        );
        noticeMessage = () => $messages("MCP access updated.");
      },
    );
  }
  async function mcpToolAction(
    definition: McpAgentDefinition,
    tool: string,
    enabled: boolean,
  ) {
    if (!agent) return;
    await mutate<{ grantedTools: string[] }>(
      `/api/agents/${encodeURIComponent(agent.id)}/mcp/${encodeURIComponent(definition.id)}/tools`,
      JSON.stringify({ revision: definition.revision, tool, enabled }),
      ({ grantedTools }) => {
        mcpAgentDefinitions = mcpAgentDefinitions?.map((item) =>
          item.id === definition.id ? { ...item, grantedTools } : item,
        );
        noticeMessage = () => $messages("MCP access updated.");
      },
    );
  }
  async function cancelDelegation(id: string) {
    if (!agent || busy) return;
    const startedPath = path;
    await mutate(
      `/api/agents/${encodeURIComponent(agent.id)}/delegations/${encodeURIComponent(id)}/cancel`,
      {},
      () => {
        noticeMessage = () => $messages("Cancellation requested.");
      },
    );
    if (path === startedPath && session) {
      controller?.abort();
      inFlight = false;
      void load();
    }
  }
  async function peerAction(
    kind: "grant" | "revoke",
    target: string,
    permission: string,
  ): Promise<boolean> {
    if (!agent) return false;
    let done = false;
    await mutate(
      `/api/agents/${encodeURIComponent(agent.id)}/peers/${kind}`,
      { target, permission },
      () => {
        done = true;
        noticeMessage = () =>
          kind === "grant"
            ? $messages("Grant added.")
            : $messages("Grant revoked.");
        controller?.abort();
        inFlight = false;
        void load("peers");
      },
    );
    return done;
  }
  async function createApprovalRule(
    fields: Record<string, string>,
  ): Promise<boolean> {
    if (!agent) return false;
    let saved = false;
    await mutate(
      `/api/agents/${encodeURIComponent(agent.id)}/approvals/rules`,
      fields,
      () => {
        saved = true;
        noticeMessage = () => $messages("Rule added.");
        void load();
      },
    );
    return saved;
  }
  async function revokeApprovalRule(id: string) {
    if (!agent) return;
    await mutate(
      `/api/agents/${encodeURIComponent(agent.id)}/approvals/rules/${encodeURIComponent(id)}/revoke`,
      {},
      () => {
        noticeMessage = () => $messages("Rule revoked.");
        void load();
      },
    );
  }
  async function blockContact(contact: Contact, blocked: boolean) {
    if (!agent) return;
    await mutate(
      `/api/agents/${encodeURIComponent(agent.id)}/contacts/${encodeURIComponent(contact.id)}/block`,
      { blocked: String(blocked) },
      () => {
        noticeMessage = () =>
          blocked
            ? $messages("Contact blocked.")
            : $messages("Contact unblocked.");
        void load();
      },
    );
  }
  async function replyToContact(contact: Contact, text: string) {
    if (!agent) return false;
    return (
      (await mutate(
        `/api/agents/${encodeURIComponent(agent.id)}/contacts/${encodeURIComponent(contact.id)}/reply`,
        { text },
        () => {
          noticeMessage = () => $messages("Reply sent.");
        },
      )) === true
    );
  }
  async function resumeContactAgent(contact: Contact) {
    if (!agent) return;
    await mutate(
      `/api/agents/${encodeURIComponent(agent.id)}/contacts/${encodeURIComponent(contact.id)}/resume`,
      {},
      () => {
        noticeMessage = () =>
          $messages("The agent answers this contact again.");
        void load();
      },
    );
  }
  async function deleteContactConversation(contact: Contact) {
    if (!agent) return;
    await mutate(
      `/api/agents/${encodeURIComponent(agent.id)}/contacts/${encodeURIComponent(contact.id)}/delete`,
      {},
      () => {
        noticeMessage = () => $messages("Conversation deleted.");
        void load();
      },
    );
  }
  async function deleteMemory(id: string) {
    if (!agent) return;
    await mutate(
      `/api/agents/${encodeURIComponent(agent.id)}/memories/${encodeURIComponent(id)}/delete`,
      {},
      () => {
        noticeMessage = () => $messages("Note deleted.");
        void load();
      },
    );
  }
  async function saveSchedule(
    settings: ScheduleSettings,
    id?: string,
  ): Promise<boolean> {
    if (!agent) return false;
    let saved = false;
    await mutate(
      `/api/agents/${encodeURIComponent(agent.id)}/schedules${id ? `/${encodeURIComponent(id)}` : ""}`,
      { ...settings, cadence: JSON.stringify(settings.cadence) },
      () => {
        saved = true;
        noticeMessage = () => scheduleText.saved;
        void load();
      },
    );
    return saved;
  }
  async function scheduleAction(
    id: string,
    kind: "pause" | "resume" | "run" | "remove",
  ): Promise<boolean> {
    if (!agent) return false;
    let saved = false;
    await mutate<
      ScheduleRunNowResult | { schedule: Schedule } | { removed: boolean }
    >(
      `/api/agents/${encodeURIComponent(agent.id)}/schedules/${encodeURIComponent(id)}/${kind}`,
      {},
      (result) => {
        saved = true;
        noticeMessage = () =>
          "outcome" in result
            ? scheduleText.outcomes[
                result.outcome as keyof typeof scheduleText.outcomes
              ]
            : kind === "remove"
              ? scheduleText.removed
              : kind === "pause"
                ? scheduleText.pauseDone
                : "schedule" in result && !result.schedule.enabled
                  ? scheduleText.expired
                  : scheduleText.resumeDone;
        void load();
      },
    );
    return saved;
  }
  function click(event: MouseEvent) {
    if (event.defaultPrevented) return;
    const link =
      event.target instanceof Element ? event.target.closest("a") : null;
    if (
      !link ||
      link.target ||
      link.hasAttribute("download") ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const url = new URL(link.href);
    if (
      url.origin !== location.origin ||
      (url.hash && !link.hasAttribute("data-option-link"))
    )
      return;
    event.preventDefault();
    if (busy) return;
    const next = url.pathname + url.search + url.hash;
    if (url.hash && url.pathname === path && url.search === pageSearch) {
      if (url.hash !== location.hash) history.pushState(null, "", next);
      optionQuery = "";
      if (loaded) void focusDestination();
    } else {
      navigate(next);
    }
  }
  let mcpRuntimePoll: AbortController | undefined;
  async function refreshMcpRuntime() {
    if (mcpRuntimePoll || (!mcpDefinition?.runtime && path !== "/mcp")) return;
    const requestedPath = path;
    const current = new AbortController();
    mcpRuntimePoll = current;
    try {
      const data = await request<McpCatalogList>("/api/mcp", {
        signal: current.signal,
      });
      if (current.signal.aborted || path !== requestedPath) return;
      if (path === "/mcp") mcpDefinitions = data.definitions;
      else if (mcpDefinition) {
        // Refresh only process state; do not replace the form or its history props.
        mcpDefinition.runtime = data.definitions.find(
          (d) => d.id === mcpDefinition?.id,
        )?.runtime;
      }
    } catch (cause) {
      if (
        !current.signal.aborted &&
        cause instanceof ApiError &&
        cause.status === 401
      )
        expired();
    } finally {
      if (mcpRuntimePoll === current) mcpRuntimePoll = undefined;
    }
  }

  onMount(() => {
    const compactWidth = window.matchMedia("(width < 600px)");
    const syncNavigation = () => {
      compact = compactWidth.matches;
      if (!compact) menuOpen = false;
    };
    syncNavigation();
    compactWidth.addEventListener("change", syncNavigation);
    const syncAppearance = () => {
      if (appearance === "system") applyAppearance(appearance);
    };
    systemAppearance.addEventListener("change", syncAppearance);
    syncAppearance();
    document.addEventListener("click", click);
    const pop = () => {
      if (location.pathname === path && location.search === pageSearch) {
        if (loaded && location.hash) void focusDestination(false);
      } else {
        navigate(location.pathname + location.search + location.hash, true);
      }
    };
    const visible = () => {
      if (document.hidden) {
        controller?.abort();
        controller = undefined;
        inFlight = false;
      } else void load();
    };
    window.addEventListener("popstate", pop);
    document.addEventListener("visibilitychange", visible);
    const timer = setInterval(() => {
      if (!document.hidden && !busy && mcpRoute && mcpRoute[1] !== "new")
        void refreshMcpRuntime();
      if (
        !document.hidden &&
        !busy &&
        (path === "/" ||
          route?.[2] === "setup" ||
          route?.[2] === "telegram" ||
          route?.[2] === "discord" ||
          route?.[2] === "whatsapp" ||
          route?.[2] === "schedules" ||
          route?.[2] === "executions" ||
          route?.[2] === "usage")
      )
        void load();
    }, 5000);
    void load();
    return () => {
      clearInterval(timer);
      mcpRuntimePoll?.abort();
      compactWidth.removeEventListener("change", syncNavigation);
      systemAppearance.removeEventListener("change", syncAppearance);
      controller?.abort();
      document.removeEventListener("click", click);
      window.removeEventListener("popstate", pop);
      document.removeEventListener("visibilitychange", visible);
    };
  });
</script>

<svelte:head>
  <title>{path === "/settings" ? $messages("Settings") : title} · Nimbot</title>
  <link rel="icon" type="image/svg+xml" href={logo} />
</svelte:head>
<a id="skip" href="#main">{$messages("Skip to main content")}</a>
{#snippet wordmark()}
  <a href="/" data-ui="wordmark" aria-label={$messages("Nimbot home")}>
    <img src={logo} alt="" width="30" height="30" />
    <span data-ui="wordmark-text"
      >nimbot<span data-ui="wordmark-dot">.</span></span
    >
  </a>
{/snippet}
{#if pageCard && (!compact || menuOpen)}
  <AgentDock
    agents={status.agents}
    links={mainLinks}
    {path}
    currentAgentId={currentAgent?.id}
    section={switchSection}
    unread={unreadByAgent}
    {busy}
    signOut={() => mutate("/api/logout", {}, expired)}
  />
{/if}
<header class="navbar" data-ui="top-bar" data-shell={pageCard || undefined}>
  {#if pageCard}
    <div class="navbar-start">
      <p data-ui="breadcrumb">
        {#if route && currentAgent}
          <a href={`/agents/${route[1]}/setup`}>{currentAgent.name}</a>
          <span aria-hidden="true">/</span>
        {/if}
        <span>{viewLabel}</span>
      </p>
    </div>
    <div class="navbar-end" data-ui="header-actions">
      <OptionSearch
        {options}
        loading={agentListLoading}
        unavailable={agentListUnavailable}
        refresh={refreshAgentDirectory}
        bind:query={optionQuery}
      />
      {#if compact}<ActionButton
          variant="ghost"
          type="button"
          aria-expanded={menuOpen}
          aria-controls="main-navigation"
          onclick={() => (menuOpen = !menuOpen)}
          ><Icon name={menuOpen ? "collapsePanel" : "expandPanel"} size={16} />
          {$messages("Menu")}</ActionButton
        >{/if}
    </div>
  {:else}
    <div class="navbar-start">{@render wordmark()}</div>
    <div class="navbar-end">
      <span data-ui="installation"
        ><Icon name="shield" size={15} />
        {$messages("SELF-HOSTED & PRIVATE")}</span
      >
    </div>
  {/if}
</header>
<div data-ui="panel-shell">
  <div data-ui="page-layout">
    {#if !missing && agent && route}
      {#key path}<AgentNavigation
          links={agentLinks}
          {agent}
          currentView={route[2] === "token" ? "telegram" : route[2]}
          openChat={session?.capabilities.chat && chatWidget
            ? () => void chatWidget?.openFor(agent!.id)
            : undefined}
        />{/key}
    {/if}
    <main
      id="main"
      tabindex="-1"
      oninvalidcapture={(event) => localizeInvalidField(event, $messages)}
      oninputcapture={clearFieldValidation}
      data-page={authenticationPage
        ? "login"
        : path === "/"
          ? "dashboard"
          : "detail"}
    >
      {#if !authenticationPage}<p id="form-error" role="alert" tabindex="-1">
          {error}
        </p>{/if}
      {#if notice && path !== "/settings"}<p role="status">{notice}</p>{/if}
      {#if updateError}<p role="status">{updateError}</p>
        <ActionButton onclick={() => load()}
          >{$messages("Retry loading")} {viewLabel}</ActionButton
        >{/if}
      {#if path === "/invite"}
        <InviteAccept
          token={setupToken}
          done={() => {
            setupToken = "";
            session = undefined;
            navigate("/");
          }}
        />
      {:else if path === "/setup"}
        <PasswordSetup
          token={setupToken}
          done={() => {
            setupToken = "";
            session = undefined;
            navigate("/");
          }}
        />
      {:else if path === "/login"}
        <section data-ui="sign-in" aria-label={$messages("Sign in")}>
          <small>{$messages("ADMINISTRATION")}</small>
          <h1 tabindex="-1">{$messages("Your agent workspace.")}</h1>
          <p>
            {$messages("Sign in to check the status of your installation.")}
          </p>
          <div data-ui="sign-in-language">
            <label for="login-language">{$messages("Language")}</label>
            <LanguageSelect id="login-language" />
          </div>
          <div class="card">
            <form
              onsubmit={login}
              aria-describedby="form-error"
              aria-busy={busy}
            >
              <label for="username">{$messages("Username")}</label>
              <TextField
                id="username"
                name="username"
                autocomplete="username"
                required
                maxlength={64}
                spellcheck="false"
                aria-describedby="form-error"
                bind:value={username}
              />
              <label for="password">{$messages("Password")}</label>
              <PasswordField
                aria-invalid={error ? "true" : undefined}
                id="password"
                name="password"
                autocomplete="current-password"
                required
                maxlength={256}
                aria-describedby="password-help form-error"
                bind:value={password}
              />
              <p id="password-help">
                {$messages(
                  "Use the account an administrator invited you to. Installations upgraded from a single password sign in as admin.",
                )}
              </p>
              <p id="form-error" role="alert" tabindex="-1">{error}</p>
              <ActionButton variant="primary" type="submit" disabled={busy}
                >{busy
                  ? $messages("Signing in…")
                  : $messages("Sign in to the panel")}</ActionButton
              >
            </form>
          </div>
        </section>
      {:else if !loaded}<p role="status">{$messages("Loading…")}</p>
      {:else if missing}<h1 tabindex="-1">{$messages("Page not found.")}</h1>
        <p>{$messages("This agent or action is no longer available.")}</p>
        <ActionButton href="/">{$messages("All agents")}</ActionButton>
      {:else if !contentAvailable}
        <h1 tabindex="-1">{$messages("Status unavailable.")}</h1>
        <ActionButton href="/">{$messages("All agents")}</ActionButton>
      {:else if path === "/"}
        <Dashboard
          agents={status.agents}
          canCreate={session?.capabilities.createAgent ?? false}
          refresh={() => load()}
        />
      {:else if path === "/skills"}
        <Skills expireSession={expired} />
      {:else if path === "/rules"}
        <Rules expireSession={expired} />
      {:else if path === "/users" && session}
        <Users currentUserId={session.user.id} expireSession={expired} />
      {:else if path === "/settings"}
        <PageHeader title={$messages("Settings")} />
        <div class="settings-bento">
          <SettingsTile
            icon="sunMoon"
            span="wide"
            headingId="panel-appearance-heading"
            descriptionId="panel-appearance-help"
          >
            {#snippet title()}{$messages("Appearance")}{/snippet}
            {#snippet description()}{$messages(
                "Changes apply immediately in this browser.",
              )}{/snippet}
            <AppearanceOptions
              value={appearance}
              labelledBy="panel-appearance-heading"
              describedBy="panel-appearance-help"
              onchange={(value) => {
                appearance = value;
                saveAppearance(value);
              }}
            />
          </SettingsTile>
          <SettingsTile
            icon="globe"
            span="narrow"
            headingId="panel-language-heading"
            descriptionId="panel-language-help"
          >
            {#snippet title()}{$messages("Language")}{/snippet}
            {#snippet description()}{$messages(
                "Changes apply immediately in this browser.",
              )}{/snippet}
            <LanguageOptions
              labelledBy="panel-language-heading"
              describedBy="panel-language-help"
            />
          </SettingsTile>
          {#if session?.capabilities.scheduleSettings}
            <SettingsTile
              icon="clock"
              span="narrow"
              headingId="schedule-default-zone-heading"
            >
              {#snippet title()}<label for="schedule-default-zone"
                  >{$messages("Schedule time zone")}</label
                >{/snippet}
              <ZoneClock timeZone={scheduleTimeZone} />
              <p id="schedule-default-zone-help" data-ui="muted">
                {$messages(
                  "Enter an IANA time zone such as America/New_York or UTC. This applies to new schedules created in Telegram and prefills the schedule form in the panel.",
                )}
              </p>
              <form
                class="settings-zone-form"
                aria-busy={busy}
                aria-describedby="form-error"
                onsubmit={(event) => {
                  event.preventDefault();
                  if (busy) return;
                  scheduleTimeZoneErrorMessage = undefined;
                  void mutate<ScheduleDefaults>(
                    "/api/settings/schedules",
                    { timeZone: scheduleTimeZone },
                    (result) => {
                      scheduleTimeZone = result.timeZone;
                      noticeMessage = () =>
                        $messages("Schedule time zone saved.");
                    },
                    (cause) => {
                      if (cause.status !== 400) return false;
                      scheduleTimeZoneErrorMessage = () =>
                        cause.display($messages);
                      void tick().then(() => {
                        document
                          .getElementById("schedule-default-zone")
                          ?.focus();
                      });
                      return true;
                    },
                  );
                }}
              >
                <TextField
                  id="schedule-default-zone"
                  aria-describedby={scheduleTimeZoneError
                    ? "schedule-default-zone-help schedule-default-zone-error"
                    : "schedule-default-zone-help"}
                  aria-invalid={scheduleTimeZoneError ? "true" : undefined}
                  bind:value={scheduleTimeZone}
                  oninput={() => {
                    scheduleTimeZoneErrorMessage = undefined;
                    noticeMessage = undefined;
                  }}
                  required
                  disabled={busy}
                  spellcheck="false"
                />
                <ActionButton type="submit" variant="primary" disabled={busy}
                  >{busy
                    ? $messages("Saving…")
                    : $messages("Save time zone")}</ActionButton
                >
                {#if scheduleTimeZoneError}
                  <p id="schedule-default-zone-error" role="alert">
                    {scheduleTimeZoneError}
                  </p>
                {/if}
                <p class="settings-save-status" role="status">{notice}</p>
              </form>
            </SettingsTile>
          {/if}
          {#if session?.user}
            <AccountSettings user={session.user} expireSession={expired} />
          {/if}
          {#if session?.capabilities.backups}
            <BackupSettings expireSession={expired} />
          {/if}
        </div>
      {:else if path === "/git-credentials"}
        <GitCredentials expireSession={expired} />
      {:else if path === "/providers"}
        <ProviderSettings
          settings={providerSettings}
          loadError={providerSettingsError}
          {busy}
          action={providerAction}
          refresh={() => load()}
        />
      {:else if path === "/agents/new"}
        {#key path}<AgentForm mode="new" {busy} {submit} />{/key}
      {:else if path === "/mcp"}
        <McpCatalog
          definitions={mcpDefinitions}
          examples={mcpExamples}
          {busy}
          remove={deleteMcp}
        />
      {:else if mcpRoute}
        <PageHeader
          title={mcpDefinition
            ? $messages("Edit {0}", mcpDefinition.label)
            : mcpExample
              ? $messages("Set up {0}", mcpExample.label)
              : $messages("Add MCP integration")}
        >
          {#snippet actions()}
            <ActionButton href="/mcp"
              >{$messages("Back to catalog")}</ActionButton
            >
          {/snippet}
        </PageHeader>
        {#key path + (mcpDefinition?.revision ?? mcpExample?.id ?? "")}
          <McpDefinitionForm
            definition={mcpDefinition}
            diagnostic={mcpDiagnostic}
            discovery={mcpDiscovery}
            example={mcpExample}
            {busy}
            save={saveMcp}
            saveCredential={saveMcpCredential}
            discover={discoverMcp}
            activate={activateMcpTools}
            remove={mcpDefinition
              ? () => mcpDefinition && deleteMcp(mcpDefinition)
              : undefined}
          />
        {/key}
      {:else if agent && route}
        {#if route[2] === "schedules" && schedules}
          {#key agent.id}<Schedules
              {agent}
              data={schedules}
              {busy}
              save={saveSchedule}
              action={scheduleAction}
              refresh={() => load()}
            />{/key}
        {:else if route[2] === "access"}
          <PageHeader title={`${$messages("Access for")} ${agent.name}`} />
          {#key agent.id}
            <div class="settings-bento">
              <AgentOwnership
                {agent}
                refresh={() => load()}
                expireSession={expired}
              />
              <Peers
                {agent}
                data={peers}
                {busy}
                refresh={() => load("peers")}
                grant={(target, permission) =>
                  peerAction("grant", target, permission)}
                revoke={async (target, permission) => {
                  await peerAction("revoke", target, permission);
                }}
              />
              {#if session?.capabilities.mcp}
                <McpAgentAccess
                  {busy}
                  definitions={mcpAgentDefinitions}
                  refresh={() => load("mcp")}
                  action={mcpAgentAction}
                  toolAction={mcpToolAction}
                />
              {/if}
            </div>
          {/key}
        {:else if route[2] === "executions"}
          <Executions
            agentId={agent.id}
            data={executions}
            detail={executionDetail}
            before={executionQuery.get("before")}
            selected={executionQuery.get("task")}
          />
        {:else if route[2] === "delegations"}
          <Delegations
            {agent}
            data={delegations}
            page={delegationPage}
            {busy}
            cancel={cancelDelegation}
            refresh={() => load()}
          />
        {:else if route[2] === "approvals"}
          {#key agent.id}<Approvals
              {agent}
              history={approvalHistory}
              rules={approvalRules}
              {busy}
              createRule={createApprovalRule}
              revokeRule={revokeApprovalRule}
              refresh={() => load()}
            />{/key}
        {:else if route[2] === "contacts"}
          {#key agent.id}<Contacts
              {agent}
              {contacts}
              {busy}
              block={blockContact}
              deleteConversation={deleteContactConversation}
              loadConversation={(contact) =>
                request<{
                  messages: ContactMessage[];
                  handoff: HandoffMessage[];
                }>(
                  `/api/agents/${encodeURIComponent(agent!.id)}/contacts/${encodeURIComponent(contact.id)}/messages`,
                )}
              reply={replyToContact}
              resume={resumeContactAgent}
            />{/key}
        {:else if route[2] === "memory"}
          {#key agent.id}<Memory
              {agent}
              {memories}
              page={memoryPage}
              {busy}
              remove={deleteMemory}
              go={(next) => {
                memoryPage = next;
                void load();
              }}
            />{/key}
        {:else if route[2] === "usage"}
          {#key agent.id}<AgentUsageView
              {agent}
              catalog={agentModels}
              data={usage}
              before={usageBefore}
              {busy}
              save={saveModel}
              refresh={load}
            />{/key}
        {:else if route[2] === "setup"}
          {#key agent.id}<AgentStatus
              {agent}
              {busy}
              {action}
              refresh={() => load()}
              >{#if agent.capabilities.edit && agent.settings}<AgentForm
                  mode="settings"
                  {agent}
                  {busy}
                  {submit}
                />{/if}</AgentStatus
            >{/key}
        {:else if route[2] === "telegram"}
          {#key agent.id}<TelegramSettings
              {agent}
              {busy}
              {syncAvatar}
              {connectTelegram}
              refresh={() => load()}
            />{/key}
        {:else if route[2] === "discord" && agent.discord}
          {#key agent.id}<DiscordSettings
              {agent}
              {busy}
              {syncAvatar}
              action={discordAction}
              refresh={() => load()}
            />{/key}
        {:else if route[2] === "whatsapp" && agent.whatsapp}
          {#key agent.id}<WhatsAppSettings
              {agent}
              {busy}
              action={whatsappAction}
              refresh={() => load()}
            />{/key}
        {:else if route[2] === "skills"}
          {#key agent.id}<Skills
              agentId={agent.id}
              expireSession={expired}
            />{/key}
        {:else if route[2] === "rules"}
          {#key agent.id}
            <Rules agentId={agent.id} expireSession={expired} />
          {/key}
        {:else if route[2] === "token"}
          {#key path}<AgentForm mode={route[2]} {agent} {busy} {submit} />{/key}
        {:else if route[2] === "process/stop" || route[2] === "process/restart"}
          <h1 tabindex="-1">
            {route[2] === "process/restart"
              ? $messages("Restart")
              : $messages("Stop")}
            {agent.name}?
          </h1>
          <p>
            {$messages("The Agent Host process will be")}
            {route[2] === "process/restart"
              ? $messages("stopped and started again")
              : $messages("stopped")}{$messages(
              ". Active work may be interrupted. Files and conversation history are kept.",
            )}
          </p>
          <div class="button-row">
            <ActionButton
              variant={route[2] === "process/restart" ? "primary" : "danger"}
              disabled={busy}
              onclick={() =>
                action(route?.[2] === "process/restart" ? "restart" : "stop")}
              >{busy
                ? $messages("Working…")
                : route[2] === "process/restart"
                  ? $messages("Confirm restart")
                  : $messages("Confirm stop")}</ActionButton
            >
            <ActionButton
              variant="ghost"
              href={`/agents/${encodeURIComponent(agent.id)}/setup`}
              >{$messages("Cancel")}</ActionButton
            >
          </div>
        {:else if route[2] === "delete"}
          <h1 tabindex="-1">{$messages("Delete")} {agent.name}?</h1>
          <p>
            {$messages(
              "Its Agent Host will stop. Agent data is kept unless you explicitly delete it below.",
            )}
          </p>
          {#if agent.botUsername}
            <p>
              {$messages(
                "Local Telegram credentials and the chat binding will be erased. The Telegram bot can be revoked separately in BotFather.",
              )}
            </p>
          {/if}
          <form
            onsubmit={(event) => {
              event.preventDefault();
              void action("delete");
            }}
            aria-describedby="form-error"
            aria-busy={busy}
          >
            <Checkbox bind:checked={deleteData}
              >{$messages(
                "Also permanently delete the agent data directory and AI conversation history, including its workspace, task history and browser profile.",
              )}</Checkbox
            >
            <div class="button-row">
              <ActionButton variant="danger" type="submit" disabled={busy}
                >{busy
                  ? $messages("Deleting…")
                  : deleteData
                    ? $messages("Delete agent and its data")
                    : $messages("Delete agent, keep its data")}</ActionButton
              ><ActionButton
                variant="ghost"
                href={`/agents/${encodeURIComponent(agent.id)}/setup`}
                >{$messages("Cancel")}</ActionButton
              >
            </div>
          </form>
        {/if}
      {/if}
    </main>
  </div>
</div>

{#if session?.capabilities.chat && !authenticationPage}
  <ChatWidget
    bind:this={chatWidget}
    bind:unreadByAgent
    agents={status.agents}
    currentAgentId={currentAgent?.id}
    onExpired={expired}
  />
{/if}
