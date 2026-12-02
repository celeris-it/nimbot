<script lang="ts">
  import { numberFormat } from "../i18n/language.js";
  import ActionButton from "./ActionButton.svelte";
  let {
    label,
    options,
    value = $bindable(""),
  }: {
    label: string;
    options: Array<{ value: string; label: string; count?: number }>;
    value?: string;
  } = $props();
</script>

<div class="w-max max-w-full shrink-0" role="group" aria-label={label}>
  <ul
    class="menu menu-horizontal menu-sm max-w-full gap-1 rounded-box bg-base-200 p-1"
    class:flex-nowrap={options.length <= 2}
  >
    {#each options as option (option.value)}
      <li>
        <ActionButton
          variant="plain"
          type="button"
          class={[
            "min-h-11 content-center whitespace-nowrap",
            value === option.value && "menu-active",
          ]
            .filter(Boolean)
            .join(" ")}
          aria-pressed={value === option.value}
          onclick={() => (value = option.value)}
        >
          {option.label}
          {#if option.count !== undefined}
            <span class="badge badge-sm"
              >{$numberFormat.format(option.count)}</span
            >
          {/if}
        </ActionButton>
      </li>
    {/each}
  </ul>
</div>
