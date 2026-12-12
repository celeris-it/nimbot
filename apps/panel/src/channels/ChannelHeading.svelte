<script lang="ts">
  import { messages } from "../i18n/language.js";
  import { ActionButton, Icon } from "../components/index.js";

  let {
    id,
    brand,
    title,
    busy,
    refresh,
    syncAvatar,
  }: {
    id: string;
    brand: "telegram" | "discord" | "whatsapp";
    title: string;
    busy: boolean;
    refresh: () => void;
    syncAvatar?: () => Promise<void>;
  } = $props();
</script>

<div data-ui="page-heading" class="flex-wrap">
  <h1 {id} tabindex="-1" class="section-title" data-brand={brand}>
    <Icon name={brand} size={34} />{title}
  </h1>
  <div class="button-row">
    {#if syncAvatar}
      <ActionButton disabled={busy} onclick={syncAvatar}>
        <Icon name="refresh" size={16} />{$messages("Update bot avatars")}
      </ActionButton>
    {/if}
    <ActionButton disabled={busy} onclick={refresh}>
      <Icon name="refresh" size={16} />{$messages("Refresh channel status")}
    </ActionButton>
  </div>
</div>
