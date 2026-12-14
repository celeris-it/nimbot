<script lang="ts">
  import SettingsTile from "./settings/SettingsTile.svelte";
  import {
    formattingLocale,
    messages,
    translateDescription,
  } from "./i18n/language.js";
  import type {
    ExecutionDetail,
    ExecutionEntry,
    ExecutionPage,
  } from "../../server/src/panel/panel-contracts.js";
  import {
    ActionButton,
    DataTable,
    PageHeader,
    StatusBadge,
  } from "./components/index.js";

  let {
    agentId,
    data,
    detail,
    before,
    selected,
  }: {
    agentId: string;
    data: ExecutionPage | undefined;
    detail: ExecutionDetail | null | undefined;
    before: string | null;
    selected: string | null;
  } = $props();

  const origins = $derived({
    telegram: "Telegram",
    discord: "Discord",
    whatsapp: "WhatsApp",
    web: $messages("Web"),
    schedule: $messages("Schedule"),
    webhook: $messages("Webhook"),
    delegated: $messages("Delegation"),
  });
  const statuses = $derived({
    queued: $messages("Queued"),
    running: $messages("Running"),
    completed: $messages("Completed"),
    failed: $messages("Failed"),
    cancelled: $messages("Cancelled"),
    interrupted: $messages("Interrupted"),
  });
  const deliveries = $derived({
    pending: $messages("Pending"),
    delivered: $messages("Delivered"),
    not_sent: $messages("Not sent"),
    unconfirmed: $messages("Unconfirmed"),
    unknown: $messages("Unknown"),
    not_applicable: $messages("Not applicable"),
  });
  const failureReasons = $derived(
    new Map([
      [
        "attachment_unavailable",
        $messages("The attachment could not be opened."),
      ],
      ["busy", $messages("The Agent Host was busy.")],
      ["failed", $messages("The Agent Host reported a failure.")],
      ["interrupted", $messages("The execution was interrupted.")],
      [
        "timeout",
        $messages("The Server timed out waiting for the Agent Host."),
      ],
      [
        "unavailable",
        $messages("The Server could not confirm the Agent Host status."),
      ],
      ["cancelled", $messages("The execution was cancelled.")],
      [
        "not_ready",
        $messages("The agent was no longer ready to run the task."),
      ],
    ]),
  );
  const columns = $derived([
    { label: $messages("Source") },
    { label: $messages("Execution") },
    { label: $messages("Created") },
    { label: $messages("Duration") },
    { label: $messages("Cost (USD)"), numeric: true },
    { label: $messages("Chat delivery") },
    { label: $messages("Details") },
  ]);
  const dateFormat = $derived(
    new Intl.DateTimeFormat($formattingLocale, {
      dateStyle: "medium",
      timeStyle: "medium",
    }),
  );
  const usd = $derived(
    new Intl.NumberFormat($formattingLocale, {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 6,
    }),
  );
  const money = (value: number | null) =>
    value === null
      ? "—"
      : value > 0 && value < 0.000001
        ? `< ${usd.format(0.000001)}`
        : usd.format(value);
  let base = $derived(`/agents/${encodeURIComponent(agentId)}/executions`);

  function href(cursor: string | null, task: string | null = null) {
    const query = new URLSearchParams();
    if (cursor) query.set("before", cursor);
    if (task) query.set("task", task);
    return query.size ? `${base}?${query}` : base;
  }

  function duration(entry: ExecutionEntry) {
    if (entry.startedAt === null || entry.finishedAt === null) return "—";
    const seconds = Math.max(
      0,
      Math.floor((entry.finishedAt - entry.startedAt) / 1000),
    );
    const minutes = Math.floor(seconds / 60);
    return minutes
      ? $messages("{0}m {1}s", minutes, seconds % 60)
      : `${seconds}s`;
  }
</script>

{#snippet timestamp(value: number | null)}
  {#if value === null}
    —
  {:else}
    <time datetime={new Date(value).toISOString()}
      >{dateFormat.format(value)}</time
    >
  {/if}
{/snippet}

{#snippet row(entry: ExecutionEntry)}
  <td>
    <strong>{origins[entry.origin]}</strong>
    {#if entry.scheduleName}<span class="block wrap-anywhere"
        >{entry.scheduleName}</span
      >{/if}
    {#if entry.channel && entry.channel !== entry.origin}
      <span class="block">{$messages("To")} {origins[entry.channel]}</span>
    {/if}
  </td>
  <td>
    <StatusBadge
      label={statuses[entry.status]}
      tone={entry.status === "completed"
        ? "good"
        : entry.status === "failed"
          ? "danger"
          : entry.status === "interrupted" || entry.status === "running"
            ? "warning"
            : "neutral"}
    />
  </td>
  <td>{@render timestamp(entry.createdAt)}</td>
  <td>{duration(entry)}</td>
  <td data-numeric>{money(entry.costUsd)}</td>
  <td>{entry.finishedAt === null ? "—" : deliveries[entry.delivery]}</td>
  <td>
    <ActionButton
      href={href(before, entry.id)}
      aria-label={$messages("View execution {0}", entry.id)}
      >{$messages("View")}</ActionButton
    >
  </td>
{/snippet}

{#if selected}
  <PageHeader title={$messages("Execution details")}>
    {#snippet actions()}
      <ActionButton href={href(before)}
        >{$messages("Back to executions")}</ActionButton
      >
    {/snippet}
  </PageHeader>
  {#if detail}
    <div class="settings-bento">
      <SettingsTile icon="activity" headingId="execution-summary" span="full">
        {#snippet title()}{$messages("Summary")}{/snippet}
        <dl class="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <div>
            <dt>{$messages("Source")}</dt>
            <dd>
              {origins[detail.origin]}{detail.scheduleName
                ? ` · ${detail.scheduleName}`
                : ""}
            </dd>
          </div>
          <div>
            <dt>{$messages("Execution")}</dt>
            <dd>{statuses[detail.status]}</dd>
          </div>
          <div>
            <dt>{$messages("Chat delivery")}</dt>
            <dd>
              {detail.channel
                ? `${origins[detail.channel]} · `
                : ""}{detail.finishedAt === null
                ? $messages("Awaiting execution")
                : deliveries[detail.delivery]}
            </dd>
          </div>
          <div>
            <dt>{$messages("Created")}</dt>
            <dd>{@render timestamp(detail.createdAt)}</dd>
          </div>
          <div>
            <dt>{$messages("Started")}</dt>
            <dd>{@render timestamp(detail.startedAt)}</dd>
          </div>
          <div>
            <dt>{$messages("Finished")}</dt>
            <dd>{@render timestamp(detail.finishedAt)}</dd>
          </div>
          <div>
            <dt>{$messages("Duration")}</dt>
            <dd>{duration(detail)}</dd>
          </div>
          <div>
            <dt>{$messages("Cost (USD)")}</dt>
            <dd>{money(detail.costUsd)}</dd>
          </div>
          {#if detail.failureReason}
            <div class="col-span-full">
              <dt>{$messages("Reason")}</dt>
              <dd>
                {failureReasons.get(detail.failureReason) ??
                  detail.failureReason}
              </dd>
            </div>
          {/if}
        </dl>
      </SettingsTile>
      <SettingsTile icon="send" headingId="execution-request" span="half">
        {#snippet title()}{$messages("Request")}{/snippet}
        {#if detail.prompt}
          <pre>{detail.prompt}</pre>
        {:else}
          <p>{$messages("This execution has no request text.")}</p>
        {/if}
      </SettingsTile>
      <SettingsTile icon="chat" headingId="execution-response" span="half">
        {#snippet title()}{detail.response?.partial
            ? $messages("Partial response")
            : $messages("Response")}{/snippet}
        {#if detail.response?.text}
          <pre>{detail.modeChange
              ? translateDescription($messages, detail.response.text)
              : detail.response.text}</pre>
        {:else if detail.response}
          <p>{$messages("The execution finished with an empty response.")}</p>
        {:else}
          <p>
            {detail.finishedAt === null
              ? $messages("A response is not available yet.")
              : $messages("No saved response is available.")}
          </p>
        {/if}
      </SettingsTile>
    </div>
  {:else if detail === null}
    <p role="status">{$messages("Execution not found.")}</p>
  {/if}
{:else}
  <PageHeader title={$messages("Executions")} />
  {#if data}
    <DataTable
      caption="Running and queued"
      {columns}
      rows={data.active}
      {row}
      rowKey={(entry) => entry.id}
      empty={$messages("No running or queued executions.")}
    />
    <DataTable
      caption="Execution history"
      {columns}
      rows={data.history}
      {row}
      rowKey={(entry) => entry.id}
      empty={$messages("No finished executions on this page.")}
    >
      {#snippet footer()}
        {#if before || data?.nextCursor}
          <nav
            aria-label={$messages("Execution history pages")}
            class="flex flex-wrap gap-2"
          >
            {#if before}<ActionButton href={base}
                >{$messages("Latest executions")}</ActionButton
              >{/if}
            {#if data?.nextCursor}
              <ActionButton href={href(data.nextCursor)}
                >{$messages("Older executions")}</ActionButton
              >
            {/if}
          </nav>
        {/if}
      {/snippet}
    </DataTable>
  {/if}
{/if}

<style>
  dt {
    font-weight: 600;
  }
  dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
