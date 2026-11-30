<script lang="ts">
  import { untrack } from "svelte";
  import { messages } from "./i18n/language.js";
  import { request } from "./api.js";
  import { ActionButton, Select, TextField } from "./components/index.js";
  import type {
    McpAttemptPage,
    McpAttemptEntry,
  } from "../../server/src/panel/panel-contracts.js";
  let { definitionId }: { definitionId: string } = $props();
  let page = $state<McpAttemptPage>({ items: [], agents: [] });
  let result = $state("");
  let agentId = $state("");
  let attemptId = $state("");
  let loading = $state(false);
  let error = $state(false);
  let detailError = $state(false);
  let detail = $state<McpAttemptEntry>();
  let selected = $state("");
  let copied = $state(false);
  let copyError = $state(false);
  let cursors = $state<(string | undefined)[]>([undefined]);
  let generation = 0;
  let detailGeneration = 0;
  const labels = {
    pending: "In progress",
    succeeded: "Succeeded",
    failed: "Failed",
    cancelled: "Cancelled",
    interrupted: "Interrupted",
  } as const;
  async function load(cursor?: string) {
    const version = ++generation;
    ++detailGeneration;
    loading = true;
    error = false;
    selected = "";
    detail = undefined;
    const query = new URLSearchParams();
    if (result) query.set("result", result);
    if (agentId) query.set("agentId", agentId);
    if (attemptId.trim()) query.set("attemptId", attemptId.trim());
    if (cursor) query.set("cursor", cursor);
    try {
      const data = await request<McpAttemptPage>(
        `/api/mcp/${encodeURIComponent(definitionId)}/attempts?${query}`,
      );
      if (version === generation) page = data;
    } catch {
      if (version === generation) error = true;
    } finally {
      if (version === generation) loading = false;
    }
  }
  function refresh() {
    cursors = [undefined];
    void load();
  }
  async function open(id: string) {
    const version = ++detailGeneration;
    selected = selected === id ? "" : id;
    detail = undefined;
    detailError = false;
    copied = false;
    copyError = false;
    if (!selected) return;
    try {
      const data = await request<McpAttemptEntry>(
        `/api/mcp/${encodeURIComponent(definitionId)}/attempts/${id}`,
      );
      if (version === detailGeneration) detail = data;
    } catch {
      if (version === detailGeneration) detailError = true;
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(JSON.stringify(detail, null, 2));
      copied = true;
      copyError = false;
    } catch {
      copyError = true;
    }
  }
  $effect(() => {
    if (!definitionId) return;
    untrack(refresh);
    return () => {
      ++generation;
      ++detailGeneration;
    };
  });
</script>

<section aria-labelledby="mcp-history-heading" class="grid min-w-0 gap-4">
  <h2 id="mcp-history-heading">{$messages("MCP history")}</h2>
  <p class="text-muted">
    {$messages(
      "Attempts are retained for seven days, up to 5,000 across all integrations.",
    )}
  </p>
  <form
    class="grid gap-3 sm:grid-cols-2"
    onsubmit={(event) => {
      event.preventDefault();
      refresh();
    }}
  >
    <div class="grid gap-1">
      <label for="mcp-history-result">{$messages("Result")}</label>
      <Select id="mcp-history-result" bind:value={result} onchange={refresh}>
        <option value="">{$messages("All results")}</option>
        {#each Object.entries(labels) as [value, label] (value)}<option {value}
            >{$messages(label)}</option
          >{/each}
      </Select>
    </div>
    <div class="grid gap-1">
      <label for="mcp-history-agent">{$messages("Agent")}</label>
      <Select id="mcp-history-agent" bind:value={agentId} onchange={refresh}>
        <option value="">{$messages("All agents")}</option>
        {#each page.agents as id (id)}<option value={id}>{id}</option>{/each}
      </Select>
    </div>
    <div class="grid gap-1">
      <label for="mcp-history-attempt">{$messages("Attempt ID")}</label>
      <TextField id="mcp-history-attempt" bind:value={attemptId} />
    </div>
    <div class="flex flex-wrap items-end gap-2">
      <ActionButton type="submit" disabled={loading}
        >{$messages("Search")}</ActionButton
      >
      <ActionButton onclick={refresh} disabled={loading}
        >{$messages("Refresh history")}</ActionButton
      >
    </div>
  </form>
  {#if loading}<p role="status">{$messages("Loading history…")}</p>
  {:else if error}<p role="alert">
      {$messages(
        "Could not load MCP history. Check the attempt ID and try refreshing.",
      )}
    </p>
  {:else if !page.items.length}<p role="status">
      {$messages("No MCP attempts match these filters.")}
    </p>
  {:else}
    <ul class="list min-w-0 rounded-panel border border-base-300 bg-base-100">
      {#each page.items as item (item.attemptId)}
        <li class="min-w-0 border-b border-base-300 p-3 last:border-b-0">
          <button
            type="button"
            class="grid min-h-11 w-full gap-2 text-left sm:grid-cols-5"
            aria-expanded={selected === item.attemptId}
            aria-controls={`attempt-${item.attemptId}`}
            onclick={() => open(item.attemptId)}
          >
            <time datetime={new Date(item.startedAt).toISOString()}
              >{new Date(item.startedAt).toLocaleString()}</time
            >
            <span class="[overflow-wrap:anywhere]"
              >{item.toolName ??
                (item.operation === "connection_test"
                  ? $messages("Connection test")
                  : item.operation === "startup"
                    ? $messages("MCP startup")
                    : item.operation === "process_exit"
                      ? $messages("MCP process exit")
                      : $messages("Discovery"))}</span
            >
            <span class="[overflow-wrap:anywhere]"
              >{item.agentId ?? $messages("Administration")}</span
            >
            <span>{$messages(labels[item.result])}</span>
            <span
              >{item.elapsedMs === undefined
                ? "—"
                : `${item.elapsedMs} ms`}</span
            >
          </button>
          <div
            id={`attempt-${item.attemptId}`}
            hidden={selected !== item.attemptId}
          >
            {#if detailError}<p role="alert">
                {$messages("MCP attempt is unavailable or has expired.")}
              </p>
            {:else if !detail}<p role="status">
                {$messages("Loading diagnostic…")}
              </p>
            {:else}
              <pre
                class="my-3 max-w-full whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{JSON.stringify(
                  detail,
                  null,
                  2,
                )}</pre>
              <ActionButton onclick={copy}
                >{$messages("Copy diagnostic")}</ActionButton
              >
              {#if copied}<p role="status">
                  {$messages("Diagnostic copied.")}
                </p>{/if}
              {#if copyError}<p role="alert">
                  {$messages(
                    "Could not copy the diagnostic. Select and copy the text above.",
                  )}
                </p>{/if}
            {/if}
          </div>
        </li>
      {/each}
    </ul>
  {/if}
  <nav aria-label={$messages("MCP history pages")} class="flex gap-2">
    <ActionButton
      disabled={loading || cursors.length < 2}
      onclick={() => {
        cursors = cursors.slice(0, -1);
        void load(cursors.at(-1));
      }}>{$messages("Previous")}</ActionButton
    >
    <ActionButton
      disabled={loading || error || !page.nextCursor}
      onclick={() => {
        cursors = [...cursors, page.nextCursor];
        void load(page.nextCursor);
      }}>{$messages("Next")}</ActionButton
    >
  </nav>
</section>
