<script lang="ts">
  import { messages } from "../i18n/language.js";
  import { ActionButton, PageHeader } from "../components/index.js";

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

<PageHeader {id} icon={brand} {brand} {title}>
  {#snippet actions()}
    {#if syncAvatar}
      <ActionButton disabled={busy} onclick={syncAvatar} icon="refresh"
        >{$messages("Update bot avatars")}</ActionButton
      >
    {/if}
    <ActionButton disabled={busy} onclick={refresh} icon="refresh"
      >{$messages("Refresh channel status")}</ActionButton
    >
  {/snippet}
</PageHeader>
