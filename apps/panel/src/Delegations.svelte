<script lang="ts">
  import { formattingLocale, messages } from "./i18n/language.js";
  import { ActionButton, Ledger, PageHeader } from "./components/index.js";
  import type {
    DelegationHistory,
    DelegationHistoryEntry,
  } from "../../server/src/panel/panel-contracts.js";

  let {
    agent,
    data,
    page,
    busy,
    cancel,
    refresh,
  }: {
    agent: { id: string; name: string };
    data: DelegationHistory | undefined;
    page: number;
    busy: boolean;
    cancel: (id: string) => Promise<void>;
    refresh: () => void;
  } = $props();

  let base = $derived(`/agents/${encodeURIComponent(agent.id)}`);
  const statuses: Record<DelegationHistoryEntry["status"], string> = $derived({
    pending: $messages("Pending handoff"),
    discarded: $messages("Discarded"),
    queued: $messages("Queued"),
    running: $messages("Running"),
    completed: $messages("Completed"),
    failed: $messages("Failed"),
    cancelled: $messages("Cancelled"),
    interrupted: $messages("Interrupted"),
    unavailable: $messages("Child unavailable"),
  });
  const reasons = new Map([
    ["parent_failed", $messages("Parent task failed.")],
    ["parent_cancelled", $messages("Parent task was cancelled.")],
    ["parent_interrupted", $messages("Parent task was interrupted.")],
    ["access_revoked", $messages("Delegation access was revoked.")],
  ]);
</script>

<PageHeader title={`${$messages("Delegations from")} ${agent.name}`}>
  {#snippet actions()}
    <ActionButton disabled={busy} onclick={refresh} icon="refresh"
      >{$messages("Refresh delegations")}</ActionButton
    >
  {/snippet}
</PageHeader>
<Ledger
  title={$messages("Delegation history")}
  headingId="delegation-history"
  {busy}
  status={data
    ? undefined
    : $messages("Delegation history is unavailable. Refresh to try again.")}
  empty={`${$messages(page > 1 ? "No delegations on this page" : "No delegations")}.`}
  rows={data?.delegations}
  rowKey={(entry) => entry.id}
>
  {#snippet row(entry)}
    {@const reason = entry.reason ? reasons.get(entry.reason) : undefined}
    <div data-ui="ledger-row">
      <h3>{$messages("To")} {entry.targetAgentId}</h3>
      <p>
        <strong>{statuses[entry.status]}</strong>
        {#if entry.status === "running" && entry.cancellationRequested}
          {$messages("· Cancellation requested")}
        {/if}
        · {new Date(entry.createdAt).toLocaleString($formattingLocale)}
      </p>
      <p class="brief">{entry.briefPreview}</p>
      {#if reason}<p>{reason}</p>{/if}
      {#if entry.canCancel}
        <ActionButton disabled={busy} onclick={() => cancel(entry.id)}
          >{$messages("Cancel child")}</ActionButton
        >
      {/if}
    </div>
  {/snippet}
  {#if page > 1 || data?.hasMore}
    <nav data-ui="ledger-foot" aria-label={$messages("Delegation pages")}>
      {#if page > 1}
        <ActionButton href={`${base}/delegations?page=${page - 1}`}
          >{$messages("Previous")}</ActionButton
        >
      {/if}
      <span data-ui="muted">{$messages("Page")} {page}</span>
      {#if data?.hasMore && page < 1000}
        <ActionButton href={`${base}/delegations?page=${page + 1}`}
          >{$messages("Next")}</ActionButton
        >
      {/if}
    </nav>
  {/if}
</Ledger>

<style>
  .brief {
    white-space: pre-wrap;
  }
</style>
