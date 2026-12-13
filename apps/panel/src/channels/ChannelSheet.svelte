<script lang="ts" generics="Id extends string">
  import type { Snippet } from "svelte";
  import { messages } from "../i18n/language.js";
  import { Tabs, type TabItem } from "../components/index.js";

  let {
    brand,
    title,
    headingId,
    meta,
    tabs,
    selected = $bindable(),
    panel,
    children,
  }: {
    brand: "telegram" | "discord" | "whatsapp";
    title: string;
    headingId: string;
    meta?: Snippet;
    tabs?: TabItem<Id>[];
    selected?: Id;
    panel?: Snippet<[Id]>;
    children?: Snippet;
  } = $props();
</script>

<section
  class="card"
  data-ui="channel-sheet"
  data-brand={brand}
  aria-labelledby={headingId}
>
  <header data-ui="channel-band">
    <div>
      <h2 id={headingId}>{title}</h2>
      {#if meta}<div data-ui="channel-band-meta">{@render meta()}</div>{/if}
    </div>
  </header>
  {#if tabs && selected !== undefined && panel}
    <Tabs
      items={tabs}
      bind:selected
      idPrefix={headingId}
      label={$messages("Connection settings")}
    />
    {#each tabs as item (item.id)}
      <div
        role="tabpanel"
        id={`${headingId}-panel-${item.id}`}
        aria-labelledby={`${headingId}-tab-${item.id}`}
        data-ui="channel-panel"
        hidden={selected !== item.id}
      >
        {@render panel(item.id)}
      </div>
    {/each}
  {:else if children}
    <div data-ui="channel-panel">{@render children()}</div>
  {/if}
</section>
