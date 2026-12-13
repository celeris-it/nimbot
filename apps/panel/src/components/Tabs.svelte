<script lang="ts" module>
  export type TabItem<Id extends string = string> = {
    id: Id;
    label: string;
    count?: number;
    alert?: boolean;
    danger?: boolean;
  };
</script>

<script lang="ts" generics="Id extends string">
  import { flushSync } from "svelte";
  import { messages } from "../i18n/language.js";

  let {
    items,
    selected = $bindable(),
    idPrefix,
    label,
  }: {
    items: TabItem<Id>[];
    selected: Id;
    /** Tabs get `${idPrefix}-tab-${id}` and control `${idPrefix}-panel-${id}`. */
    idPrefix: string;
    label: string;
  } = $props();

  function move(event: KeyboardEvent) {
    const ids = items.map(({ id }) => id);
    const index = ids.indexOf(selected);
    const target = (
      {
        ArrowRight: index + 1,
        ArrowLeft: index - 1,
        Home: 0,
        End: ids.length - 1,
      } as Record<string, number>
    )[event.key];
    if (target === undefined) return;
    event.preventDefault();
    selected = ids[(target + ids.length) % ids.length]!;
    flushSync();
    document.getElementById(`${idPrefix}-tab-${selected}`)?.focus();
  }
</script>

<div
  role="tablist"
  tabindex="-1"
  aria-label={label}
  data-ui="tabs"
  onkeydown={move}
>
  {#each items as item (item.id)}
    <button
      type="button"
      role="tab"
      id={`${idPrefix}-tab-${item.id}`}
      aria-controls={`${idPrefix}-panel-${item.id}`}
      aria-selected={selected === item.id}
      tabindex={selected === item.id ? 0 : -1}
      data-danger={item.danger ? "" : undefined}
      onclick={() => (selected = item.id)}
      >{item.label}{#if item.count !== undefined}<span data-ui="tab-count"
          >{item.count}</span
        >{/if}{#if item.alert}<span data-ui="tab-alert"
          ><span class="sr-only">{$messages("Needs attention")}</span></span
        >{/if}</button
    >
  {/each}
</div>
