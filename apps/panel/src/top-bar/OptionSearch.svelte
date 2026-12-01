<script lang="ts">
  import { messages } from "../i18n/language.js";
  import {
    matchingOptions,
    type ConfigurationGroup,
  } from "../option-search.js";
  import { ActionButton, Icon, SearchField } from "../components/index.js";

  let {
    options,
    loading,
    unavailable,
    refresh,
    query = $bindable(""),
  }: {
    options: ConfigurationGroup[];
    loading: boolean;
    unavailable: boolean;
    refresh: () => void;
    query?: string;
  } = $props();

  let search: HTMLFormElement;
  let searching = $state(false);
  let showResults = $derived(searching && query.trim().length > 0);
  let matches = $derived(matchingOptions(options, query));

  function dismissOutside(event: Event) {
    if (!event.composedPath().includes(search)) searching = false;
  }

  function handleKeys(event: KeyboardEvent) {
    if (!(event.target instanceof Node)) return;
    if (!showResults || !search.contains(event.target)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      search.querySelector("input")?.focus();
      searching = false;
    }
    if (event.key === "ArrowDown" && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      search.querySelector("a")?.focus();
    }
  }
</script>

<svelte:window
  onclick={dismissOutside}
  onfocusin={dismissOutside}
  onkeydown={handleKeys}
/>

<form
  class="dropdown"
  class:dropdown-open={showResults}
  data-ui="option-search"
  bind:this={search}
  role="search"
  aria-label={$messages("Configuration options")}
  onsubmit={(event) => {
    event.preventDefault();
    if (showResults) search.querySelector("a")?.click();
  }}
>
  <SearchField
    label={$messages("Search options")}
    placeholder={$messages("Search options")}
    bind:value={query}
    onfocus={() => {
      if (!searching && !unavailable) refresh();
      searching = true;
    }}
    oninput={() => (searching = true)}
  />
  {#if showResults}
    <div
      class="dropdown-content"
      data-ui="top-bar-popover"
      role="region"
      aria-label={$messages("Matching options")}
    >
      {#each matches as group (group.key)}
        <div
          data-ui="option-search-group"
          role="group"
          aria-label={group.label}
        >
          <p class="menu-title">{group.label}</p>
          <ul class="menu">
            {#each group.options as option (option.href)}
              <li>
                <a href={option.href} data-option-link>
                  <Icon name="settings" size={16} />
                  <span>
                    {option.label}
                    {#if option.context}<small>{option.context}</small>{/if}
                  </span>
                </a>
              </li>
            {/each}
          </ul>
        </div>
      {/each}
      {#if loading}
        <p role="status">{$messages("Loading agents…")}</p>
      {:else if unavailable}
        <p role="status">
          {$messages("Could not load the latest agent list.")}
        </p>
        <ActionButton
          type="button"
          onclick={() => {
            search.querySelector("input")?.focus();
            refresh();
          }}>{$messages("Retry loading agents")}</ActionButton
        >
      {:else if !matches.length}
        <p role="status">{$messages("No matching options.")}</p>
      {/if}
    </div>
  {/if}
</form>
