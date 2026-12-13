<script lang="ts">
  import { onMount, tick } from "svelte";
  import type { AgentRule } from "../../server/src/agents/agent-rules.js";
  import { ApiError, post, request } from "./api.js";
  import { ActionButton, Icon } from "./components/index.js";
  import { messages } from "./i18n/language.js";

  let {
    agentId,
    expireSession,
  }: { agentId?: string; expireSession: () => void } = $props();
  const endpoint = $derived(
    agentId ? `/api/agents/${encodeURIComponent(agentId)}/rules` : "/api/rules",
  );
  type RuleList = { rules: AgentRule[]; sharedRules?: AgentRule[] };

  let data = $state<RuleList>();
  let busy = $state(false);
  let editing = $state<number | "new">();
  let markdown = $state("");
  let failure = $state<{
    cause: unknown;
    action: "load" | "save" | "remove";
  }>();
  let notice = $state<"saved" | "removed">();
  let heading: HTMLHeadingElement;

  function failed(cause: unknown, action: "load" | "save" | "remove") {
    if (cause instanceof ApiError && cause.status === 401) expireSession();
    else failure = { cause, action };
  }

  async function load(signal?: AbortSignal) {
    busy = true;
    failure = undefined;
    try {
      data = await request<RuleList>(endpoint, { signal });
    } catch (cause) {
      if (!signal?.aborted) failed(cause, "load");
    } finally {
      busy = false;
    }
  }

  onMount(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  });

  async function edit(rule?: AgentRule) {
    editing = rule?.id ?? "new";
    markdown = rule?.markdown ?? "";
    failure = undefined;
    notice = undefined;
    await tick();
    if (heading?.isConnected) document.getElementById("rule-markdown")?.focus();
  }

  async function closeEditor(id?: number) {
    editing = undefined;
    failure = undefined;
    await tick();
    if (!heading?.isConnected) return;
    const target =
      id === undefined ? undefined : document.getElementById(`rule-${id}-edit`);
    (target ?? heading)?.focus();
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (busy || editing === undefined || !data) return;
    busy = true;
    failure = undefined;
    try {
      const rule = await post<AgentRule>(
        editing === "new" ? endpoint : `${endpoint}/${editing}`,
        { markdown },
      );
      data.rules =
        editing === "new"
          ? [...data.rules, rule]
          : data.rules.map((item) => (item.id === rule.id ? rule : item));
      busy = false;
      await closeEditor(rule.id);
      notice = "saved";
    } catch (cause) {
      failed(cause, "save");
    } finally {
      busy = false;
    }
  }

  function rulePreview(markdown: string) {
    const firstLine = markdown
      .trimStart()
      .split(/\r\n|[\r\n]/, 1)[0]!
      .trimEnd();
    return firstLine.length > 120
      ? `${firstLine.slice(0, 119).trimEnd()}…`
      : firstLine;
  }

  /** The rule text after its first line, shown as the card body. */
  function ruleBody(markdown: string) {
    const text = markdown.trimStart();
    const end = text.search(/\r\n|[\r\n]/);
    return end === -1 ? "" : text.slice(end).trim();
  }

  async function remove(rule: AgentRule) {
    if (
      busy ||
      !data ||
      !window.confirm(
        $messages("Remove the rule “{0}”?", rulePreview(rule.markdown)),
      )
    )
      return;
    busy = true;
    failure = undefined;
    notice = undefined;
    try {
      await post(`${endpoint}/${rule.id}/remove`, {});
      data.rules = data.rules.filter((item) => item.id !== rule.id);
      if (editing === rule.id) await closeEditor();
      else heading?.focus();
      notice = "removed";
    } catch (cause) {
      failed(cause, "remove");
    } finally {
      busy = false;
    }
  }
</script>

{#snippet ruleCard(rule: AgentRule, index: number, editable: boolean)}
  {@const preview = rulePreview(rule.markdown)}
  {@const body = ruleBody(rule.markdown)}
  <li
    data-ui="catalog-card"
    data-editing={editing === rule.id}
    style:--hue={`var(--agent-hue-${index % 5})`}
  >
    <div data-ui="catalog-card-top">
      <span data-ui="monogram" aria-hidden="true">{index + 1}</span>
      <div data-ui="catalog-card-title"><h3>{preview}</h3></div>
    </div>
    {#if body}<pre data-ui="rule-body">{body}</pre>{/if}
    {#if editable}
      <div data-ui="catalog-card-actions">
        <ActionButton
          id={`rule-${rule.id}-edit`}
          variant="ghost"
          disabled={busy || editing !== undefined}
          aria-label={$messages("Edit rule {0}", preview)}
          onclick={() => edit(rule)}
          ><Icon name="edit" size={16} />{$messages("Edit")}</ActionButton
        >
        <ActionButton
          variant="ghost"
          disabled={busy || editing !== undefined}
          icon="trash"
          iconOnly
          aria-label={$messages("Remove rule {0}", preview)}
          title={$messages("Remove")}
          onclick={() => remove(rule)}
        />
      </div>
    {/if}
  </li>
{/snippet}

<div data-ui="catalog">
  <header data-ui="catalog-head">
    <div>
      <h1 id="rules" tabindex="-1" bind:this={heading}>
        {$messages("Rules")}
      </h1>
      <p data-ui="catalog-lead">
        {agentId
          ? $messages(
              "These rules apply to this agent and take precedence over shared rules.",
            )
          : $messages(
              "Shared rules apply to every agent on every task. Agent rules take precedence when they conflict.",
            )}
      </p>
    </div>
  </header>

  {#if data}
    <div data-ui="hero">
      <button
        type="button"
        data-ui="hero-choice"
        aria-labelledby="rule-add-label"
        aria-describedby="rule-add-help"
        data-active={editing === "new"}
        disabled={busy || editing !== undefined}
        onclick={() => edit()}
      >
        <span data-ui="hero-icon"><Icon name="plus" size={20} /></span>
        <span data-ui="hero-text">
          <strong id="rule-add-label">{$messages("Add rule")}</strong>
          <small id="rule-add-help"
            >{$messages(
              "Use up to 4000 characters. Keep passwords and tokens out of rules.",
            )}</small
          >
        </span>
      </button>
    </div>

    {#if editing !== undefined}
      <form
        class="card"
        data-ui="catalog-panel"
        onsubmit={save}
        aria-label={editing === "new"
          ? $messages("Add rule")
          : $messages("Edit rule")}
      >
        <div data-ui="catalog-panel-title">
          <span data-ui="hero-icon"
            ><Icon name={editing === "new" ? "plus" : "edit"} size={18} /></span
          >
          <h2>
            {editing === "new" ? $messages("Add rule") : $messages("Edit rule")}
          </h2>
        </div>
        <div data-ui="catalog-field">
          <label for="rule-markdown">{$messages("Markdown")}</label>
          <textarea
            id="rule-markdown"
            class="textarea w-full font-mono"
            bind:value={markdown}
            maxlength={4000}
            rows="8"
            required
            disabled={busy}
            aria-describedby="rule-markdown-help"></textarea>
          <p id="rule-markdown-help">
            {$messages(
              "Use up to 4000 characters. Keep passwords and tokens out of rules.",
            )}
          </p>
        </div>
        <div data-ui="catalog-actions">
          <ActionButton type="submit" variant="primary" disabled={busy}
            >{busy
              ? $messages("Saving…")
              : $messages("Save rule")}</ActionButton
          >
          <ActionButton
            disabled={busy}
            onclick={() =>
              closeEditor(typeof editing === "number" ? editing : undefined)}
            >{$messages("Cancel")}</ActionButton
          >
        </div>
      </form>
    {/if}

    <section
      data-ui="catalog-group"
      aria-label={agentId
        ? $messages("Agent rules")
        : $messages("Shared rules")}
      aria-busy={busy}
    >
      <h2>
        {agentId ? $messages("Agent rules") : $messages("Shared rules")}
        <span data-ui="catalog-count">{data.rules.length}</span>
      </h2>
      {#if data.rules.length === 0}
        <p data-ui="catalog-empty">{$messages("No rules yet.")}</p>
      {:else}
        <ul data-ui="catalog-grid">
          {#each data.rules as rule, index (rule.id)}
            {@render ruleCard(rule, index, true)}
          {/each}
        </ul>
      {/if}
    </section>

    {#if agentId}
      <section data-ui="catalog-group" aria-labelledby="inherited-rules">
        <div data-ui="catalog-group-head">
          <h2 id="inherited-rules">
            {$messages("Shared rules")}
            <span data-ui="catalog-count">{data.sharedRules?.length ?? 0}</span>
          </h2>
          <a class="link link-primary" href="/rules"
            >{$messages("Manage shared rules")}</a
          >
        </div>
        {#if data.sharedRules?.length}
          <ul data-ui="catalog-grid">
            {#each data.sharedRules as rule, index (rule.id)}
              {@render ruleCard(rule, index, false)}
            {/each}
          </ul>
        {:else}
          <p data-ui="catalog-empty">{$messages("No shared rules yet.")}</p>
        {/if}
      </section>
    {/if}
  {:else if busy}
    <p role="status">{$messages("Loading…")}</p>
  {:else if failure}
    <div>
      <ActionButton onclick={() => load()}>{$messages("Retry")}</ActionButton>
    </div>
  {/if}

  {#if failure}
    <p role="alert" data-ui="catalog-alert">
      {#if failure.cause instanceof ApiError}
        {failure.cause.display($messages)}
      {:else if failure.action === "load"}
        {$messages("Could not load rules.")}
      {:else if failure.action === "remove"}
        {$messages("Could not remove rule.")}
      {:else}
        {$messages("Could not save rule.")}
      {/if}
    </p>
  {/if}
  <p role="status" data-ui="catalog-status">
    {notice === "saved"
      ? $messages("Rule saved.")
      : notice === "removed"
        ? $messages("Rule removed.")
        : ""}
  </p>
</div>

<style>
  [data-ui="rule-body"] {
    max-block-size: 12rem;
    overflow: auto;
    color: var(--color-muted);
    font-family: ui-monospace, "SFMono-Regular", Menlo, monospace;
    font-size: 0.8rem;
    line-height: 1.5;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  [data-ui="catalog-card"][data-editing="true"] {
    border-color: var(--color-primary);
  }
</style>
