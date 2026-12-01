<script lang="ts">
  import { messages } from "../i18n/language.js";
  import type { AgentSummary } from "../../../server/src/panel/panel-contracts.js";
  import { ActionButton, AgentAvatar, Icon } from "../components/index.js";

  let {
    agents,
    current,
    section,
    loading,
    unavailable,
    refresh,
  }: {
    agents: AgentSummary[];
    current: AgentSummary | undefined;
    section: string;
    loading: boolean;
    unavailable: boolean;
    refresh: () => void;
  } = $props();

  let switcher = $state<HTMLDetailsElement>();
  let summary = $state<HTMLElement>();
  let opened = $state(false);
  const href = (id: string, view: string) =>
    `/agents/${encodeURIComponent(id)}/${view}`;

  function dismissOutside(event: Event) {
    if (switcher && !event.composedPath().includes(switcher))
      switcher.open = false;
  }

  function handleKeys(event: KeyboardEvent) {
    if (
      event.target instanceof Node &&
      switcher?.open &&
      switcher.contains(event.target) &&
      event.key === "Escape"
    ) {
      event.preventDefault();
      switcher.open = false;
      summary?.focus();
    }
  }
</script>

<svelte:window
  onclick={dismissOutside}
  onfocusin={dismissOutside}
  onkeydown={handleKeys}
/>

<details
  class="dropdown dropdown-end"
  data-ui="agent-switcher"
  bind:this={switcher}
  ontoggle={(event) => {
    if (event.currentTarget.open) {
      opened = true;
      refresh();
    }
  }}
>
  <summary
    class="btn btn-ghost"
    bind:this={summary}
    aria-label={current
      ? $messages("Switch agent, {0}", current.name)
      : $messages("Switch agent")}
  >
    {#if current}
      {#key current.id}
        <AgentAvatar agentId={current.id} name={current.name} small />
      {/key}
    {/if}
    <span data-ui="agent-switcher-name"
      >{current?.name ?? $messages("Switch agent")}</span
    >
    <Icon name="chevron" size={16} />
  </summary>
  {#if opened}
    <div class="dropdown-content" data-ui="top-bar-popover">
      {#if agents.length}
        <ul class="menu">
          {#each agents as item (item.id)}
            {@const identifier = item.botUsername
              ? `@${item.botUsername}`
              : item.id}
            <li>
              <a
                href={href(item.id, section)}
                aria-current={current?.id === item.id ? "true" : undefined}
              >
                <AgentAvatar agentId={item.id} name={item.name} small />
                <span>
                  <span class="block truncate" title={item.name}
                    >{item.name}</span
                  >
                  <small class="truncate" title={identifier}>{identifier}</small
                  >
                </span>
              </a>
            </li>
          {/each}
        </ul>
      {:else if loading}
        <p role="status">{$messages("Loading agents…")}</p>
      {:else if unavailable}
        <p role="status">{$messages("Agent list unavailable.")}</p>
        <ActionButton type="button" onclick={refresh}
          >{$messages("Retry loading agents")}</ActionButton
        >
      {:else}
        <p role="status">{$messages("No agents yet.")}</p>
      {/if}
    </div>
  {/if}
</details>
