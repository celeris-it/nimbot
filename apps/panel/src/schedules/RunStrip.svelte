<script lang="ts">
  import type { ScheduleRun } from "../../../server/src/panel/panel-contracts.js";
  import { runTone } from "./schedule-view.js";

  const SLOTS = 10;
  let { runs }: { runs: ScheduleRun[] } = $props();
  // Oldest on the left so the newest run sits next to the "now" edge.
  const recent = $derived(
    [...runs].sort((a, b) => a.scheduledFor - b.scheduledFor).slice(-SLOTS),
  );
</script>

<span data-ui="run-strip" aria-hidden="true">
  {#each { length: SLOTS - recent.length }, index (index)}
    <span data-tone="empty"></span>
  {/each}
  {#each recent as run (run.id)}
    <span data-tone={runTone(run)}></span>
  {/each}
</span>

<style>
  [data-ui="run-strip"] {
    display: inline-flex;
    align-items: end;
    gap: 3px;
    block-size: 18px;
  }
  span > span {
    inline-size: 6px;
    block-size: 100%;
    border-radius: 3px;
  }
  [data-tone="empty"] {
    block-size: 40%;
    background: color-mix(in srgb, var(--color-base-content) 14%, transparent);
  }
  [data-tone="success"] {
    background: var(--color-success);
  }
  [data-tone="error"] {
    background: var(--color-error);
  }
  [data-tone="warning"] {
    block-size: 70%;
    background: var(--color-warning);
  }
  [data-tone="active"] {
    background: repeating-linear-gradient(
      -45deg,
      var(--color-primary) 0 3px,
      color-mix(in srgb, var(--color-primary) 40%, transparent) 3px 6px
    );
  }
  [data-tone="unknown"] {
    background: var(--color-muted);
  }
</style>
