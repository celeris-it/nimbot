<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "./Icon.svelte";
  import type { IconName } from "./icons.js";

  let {
    title,
    id,
    lead,
    leadId,
    icon,
    brand,
    actions,
    heading = $bindable(),
  }: {
    title: string;
    id?: string;
    lead?: string;
    leadId?: string;
    icon?: IconName;
    brand?: "telegram" | "discord" | "whatsapp";
    actions?: Snippet;
    heading?: HTMLElement;
  } = $props();
</script>

<header data-ui="page-heading">
  <div>
    <h1 {id} tabindex="-1" data-brand={brand} bind:this={heading}>
      {#if icon}<Icon name={icon} size={34} />{/if}{title}
    </h1>
    {#if lead}<p id={leadId} data-ui="page-lead">{lead}</p>{/if}
  </div>
  {#if actions}<div class="button-row">{@render actions()}</div>{/if}
</header>
