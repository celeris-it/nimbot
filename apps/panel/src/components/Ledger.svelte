<script lang="ts" module>
  export type LedgerTally = {
    key: string;
    label: string;
    count: number;
    attention?: boolean;
  };
</script>

<script lang="ts" generics="Row">
  import type { Snippet } from "svelte";

  let {
    title,
    headingId,
    tally = [],
    meta,
    status,
    empty,
    rows,
    rowKey,
    row,
    editing = false,
    busy = false,
    children,
  }: {
    title?: string;
    headingId?: string;
    tally?: readonly LedgerTally[];
    /** Free-form content shown in the head band after the tally. */
    meta?: Snippet;
    /** Replaces the rows while they are loading or unavailable. */
    status?: string;
    /** Shown when `rows` is empty. */
    empty?: string;
    rows?: readonly Row[];
    rowKey?: (row: Row) => string;
    row?: Snippet<[Row]>;
    editing?: boolean;
    busy?: boolean;
    children?: Snippet;
  } = $props();

  const counts = $derived(tally.filter(({ count }) => count > 0));
</script>

<section
  data-ui="ledger"
  data-editing={editing || undefined}
  aria-busy={busy || undefined}
  aria-labelledby={title ? headingId : undefined}
>
  {#if title || meta}
    <div data-ui="ledger-head">
      {#if title}<h2 id={headingId} tabindex="-1">{title}</h2>{/if}
      {#if counts.length}
        <dl data-ui="ledger-tally">
          {#each counts as item (item.key)}
            <div data-attention={item.attention || undefined}>
              <dt>{item.label}</dt>
              <dd>{item.count}</dd>
            </div>
          {/each}
        </dl>
      {/if}
      {@render meta?.()}
    </div>
  {/if}
  {#if status}
    <p data-ui="ledger-empty" role="status">{status}</p>
  {:else if rows && row}
    {#if rows.length === 0}
      {#if empty}<p data-ui="ledger-empty" role="status">{empty}</p>{/if}
    {:else}
      <ul data-ui="ledger-rows" aria-labelledby={title ? headingId : undefined}>
        {#each rows as item, index (rowKey ? rowKey(item) : index)}
          <li>{@render row(item)}</li>
        {/each}
      </ul>
    {/if}
  {/if}
  {@render children?.()}
</section>
