<script lang="ts" module>
  import type { IconName } from "../components/icons.js";

  export type AgentSectionGroup =
    "Agent" | "Connections" | "Behavior" | "Control";
  export type AgentSectionLink = {
    view: string;
    label: string;
    icon: IconName;
    group: AgentSectionGroup;
  };
</script>

<script lang="ts">
  import type { AgentDetail } from "../../../server/src/panel/panel-contracts.js";
  import { messages } from "../i18n/language.js";
  import { processLabels, processTone } from "../labels.js";
  import { Icon } from "../components/index.js";

  let {
    links,
    agent,
    currentView,
    openChat,
  }: {
    links: AgentSectionLink[];
    agent: AgentDetail;
    currentView: string | undefined;
    openChat: (() => void) | undefined;
  } = $props();
  let disclosure: HTMLDetailsElement;
  let summary: HTMLElement;
  let current = $derived(links.find((link) => link.view === currentView));
  let base = $derived(`/agents/${encodeURIComponent(agent.id)}`);
  let state = $derived(agent.process?.state ?? "stopped");
  let groups = $derived(
    (["Agent", "Connections", "Behavior", "Control"] as const)
      .map(
        (group) =>
          [group, links.filter((link) => link.group === group)] as const,
      )
      .filter(([, items]) => items.length > 0),
  );

  function dismissWithEscape(event: KeyboardEvent) {
    if (
      event.key === "Escape" &&
      disclosure.open &&
      event.target instanceof Node &&
      disclosure.contains(event.target)
    ) {
      disclosure.open = false;
      summary.focus();
    }
  }
</script>

<svelte:window onkeydown={dismissWithEscape} />

{#snippet option(link: AgentSectionLink)}
  <li>
    <a
      data-ui="agent-nav-link"
      href={`${base}/${link.view}`}
      aria-current={currentView === link.view ? "page" : undefined}
    >
      <Icon name={link.icon} size={16} />
      {link.label}
    </a>
  </li>
{/snippet}

<nav aria-label={$messages("Agent navigation")} data-ui="agent-navigation">
  <div data-ui="agent-nav-sidebar">
    <header data-ui="agent-nav-header">
      <p data-ui="agent-nav-name">{agent.name}</p>
      <p data-ui="agent-nav-state">
        <span data-ui="dock-status" data-tone={processTone(state)}></span>
        {agent.settings?.globalListening
          ? $messages("Global listening agent")
          : $messages("Personal agent")} · {$messages(processLabels[state])}
      </p>
      {#if openChat || agent.capabilities.process?.restart}
        <div data-ui="agent-nav-actions">
          {#if openChat}
            <button
              type="button"
              class="btn btn-primary btn-sm"
              onclick={openChat}
            >
              <Icon name="chat" size={16} />
              {$messages("Chat")}
            </button>
          {/if}
          {#if agent.process && agent.capabilities.process?.restart}
            <a class="btn btn-sm" href={`${base}/process/restart`}>
              <Icon name="restart" size={16} />
              {$messages("Restart")}
            </a>
          {/if}
        </div>
      {/if}
    </header>
    {#each groups as [group, items] (group)}
      <p data-ui="agent-nav-group">{$messages(group)}</p>
      <ul class="menu" data-ui="agent-nav-options">
        {#each items as link (link.view)}{@render option(link)}{/each}
      </ul>
    {/each}
  </div>
  <details bind:this={disclosure}>
    <summary bind:this={summary}>
      {$messages("Agent sections")}{current ? ` · ${current.label}` : ""}
      <Icon name="chevron" size={16} />
    </summary>
    <ul class="menu" data-ui="agent-nav-options">
      {#each links as link (link.view)}{@render option(link)}{/each}
    </ul>
  </details>
</nav>
