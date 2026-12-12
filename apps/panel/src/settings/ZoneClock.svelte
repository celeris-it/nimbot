<script lang="ts">
  import { onMount } from "svelte";
  import { formattingLocale } from "../i18n/language.js";

  let { timeZone }: { timeZone: string } = $props();
  let now = $state(new Date());

  onMount(() => {
    const timer = setInterval(() => (now = new Date()), 15_000);
    return () => clearInterval(timer);
  });

  const time = $derived.by(() => {
    try {
      return new Intl.DateTimeFormat($formattingLocale, {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: timeZone.trim(),
      }).format(now);
    } catch {
      return undefined;
    }
  });
</script>

<p class="zone-clock" aria-hidden="true">
  {time ?? "--:--"}<small>{timeZone.trim()}</small>
</p>

<style>
  .zone-clock {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 8px;
    font-size: 2.5rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.03em;
    line-height: 1.1;
    overflow-wrap: anywhere;
  }
  small {
    color: var(--color-muted);
    font-size: 0.875rem;
    font-weight: 500;
    letter-spacing: 0;
  }
</style>
