<script lang="ts">
  import type { AgentDirectoryEntry } from "../../../server/src/panel/panel-contracts.js";
  import { messages } from "../i18n/language.js";
  import { processLabels, processTone } from "../labels.js";
  import { badgeCount } from "../chat/unread.js";
  import { AgentAvatar, Icon } from "../components/index.js";
  import type { IconName } from "../components/icons.js";
  import logo from "../nimbot-logo.svg?inline";

  type Link = { href: string; label: string; icon: IconName };

  let {
    agents,
    links,
    path,
    currentAgentId,
    section,
    unread,
    busy,
    signOut,
  }: {
    agents: AgentDirectoryEntry[];
    links: readonly Link[];
    path: string;
    currentAgentId: string | undefined;
    section: string;
    unread: Record<string, number>;
    busy: boolean;
    signOut: () => void;
  } = $props();

  const home = $derived(links.find((link) => link.href === "/"));
  const create = $derived(links.find((link) => link.href === "/agents/new"));
  const globals = $derived(
    links.filter((link) => link.href !== "/" && link.href !== "/agents/new"),
  );

  function agentLabel(agent: AgentDirectoryEntry) {
    const parts = [
      agent.name,
      $messages(processLabels[agent.process?.state ?? "stopped"]),
    ];
    const count = unread[agent.id];
    if (count) parts.push($messages("{0} unread", badgeCount(count)));
    return parts.join(", ");
  }
  function current(href: string) {
    return path === href ||
      (href === "/mcp" && path.startsWith("/mcp/")) ||
      (href !== "/" && path.startsWith(`${href}/`))
      ? "page"
      : undefined;
  }
</script>

<nav
  id="main-navigation"
  aria-label={$messages("Main navigation")}
  data-ui="agent-dock"
>
  {#if home}
    <a
      href="/"
      aria-label={home.label}
      aria-current={path === "/" ? "page" : undefined}
      data-ui="dock-logo"
    >
      <img src={logo} alt="" width="32" height="32" />
      <span data-ui="dock-tip">{home.label}</span>
    </a>
  {/if}
  <ul data-ui="dock-agents">
    {#each agents as agent (agent.id)}
      {@const count = unread[agent.id] ?? 0}
      <li>
        <a
          href={`/agents/${encodeURIComponent(agent.id)}/${section}`}
          aria-label={agentLabel(agent)}
          aria-current={agent.id === currentAgentId ? "page" : undefined}
          data-ui="dock-agent"
        >
          <AgentAvatar agentId={agent.id} name={agent.name} tile />
          <span
            data-ui="dock-status"
            data-tone={processTone(agent.process?.state ?? "stopped")}
          ></span>
          {#if count}
            <span data-ui="dock-unread">{badgeCount(count)}</span>
          {/if}
          <span data-ui="dock-tip">{agent.name}</span>
        </a>
      </li>
    {/each}
    {#if create}
      <li>
        <a
          href={create.href}
          aria-label={create.label}
          aria-current={current(create.href)}
          data-ui="dock-create"
        >
          <Icon name="plus" size={20} />
          <span data-ui="dock-tip">{create.label}</span>
        </a>
      </li>
    {/if}
  </ul>
  <ul data-ui="dock-links">
    {#each globals as link (link.href)}
      <li>
        <a
          href={link.href}
          aria-label={link.label}
          aria-current={current(link.href)}
        >
          <Icon name={link.icon} size={20} />
          <span data-ui="dock-tip">{link.label}</span>
        </a>
      </li>
    {/each}
    <li>
      <button
        type="button"
        aria-label={$messages("Sign out")}
        disabled={busy}
        onclick={signOut}
      >
        <Icon name="logout" size={20} />
        <span data-ui="dock-tip">{$messages("Sign out")}</span>
      </button>
    </li>
  </ul>
</nav>
