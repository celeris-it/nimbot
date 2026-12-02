<script lang="ts">
  import { numberFormat } from "../i18n/language.js";
  let {
    label,
    options,
    value = $bindable(""),
  }: {
    label: string;
    options: Array<{ value: string; label: string; count?: number }>;
    value?: string;
  } = $props();
  const groupName = $props.id();
</script>

<div
  class="tabs tabs-box w-max max-w-full shrink-0"
  class:flex-nowrap={options.length <= 2}
  role="radiogroup"
  aria-label={label}
>
  {#each options as option (option.value)}
    <label class="tab min-h-11 gap-2 whitespace-nowrap">
      <input
        type="radio"
        name={groupName}
        value={option.value}
        bind:group={value}
      />
      {option.label}
      {#if option.count !== undefined}
        <span class="badge badge-sm">{$numberFormat.format(option.count)}</span>
      {/if}
    </label>
  {/each}
</div>
