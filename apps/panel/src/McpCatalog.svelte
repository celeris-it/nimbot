<script lang="ts">
  import McpRuntime from "./McpRuntime.svelte";
  import type {
    McpDefinitionSummary,
    McpExample,
  } from "../../server/src/panel/panel-contracts.js";
  import {
    ActionButton,
    Icon,
    SearchField,
    StatusBadge,
  } from "./components/index.js";
  import { messages, translateDescription } from "./i18n/language.js";

  let {
    definitions,
    examples,
    busy,
    remove,
  }: {
    definitions: readonly McpDefinitionSummary[];
    examples: readonly McpExample[];
    busy: boolean;
    remove: (definition: McpDefinitionSummary) => Promise<void>;
  } = $props();

  type Health = "ready" | "attention" | "pending" | "off";

  function health(definition: McpDefinitionSummary): Health {
    if (!definition.enabled) return "off";
    const state = definition.runtime?.state;
    if (
      definition.blockedTools?.length ||
      state === "failed" ||
      state === "retrying"
    )
      return "attention";
    if (state === "ready") return "ready";
    return "pending";
  }

  const tallyLabels = [
    ["ready", "Ready"],
    ["attention", "Needs attention"],
    ["pending", "Starting"],
    ["off", "Disabled"],
  ] as const;

  function initials(label: string) {
    return label
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)
      .slice(0, 2)
      .map((word) => word[0])
      .join("")
      .toLocaleUpperCase();
  }

  const tally = $derived(
    definitions.reduce(
      (counts, definition) => {
        counts[health(definition)] += 1;
        return counts;
      },
      { ready: 0, attention: 0, pending: 0, off: 0 } satisfies Record<
        Health,
        number
      >,
    ),
  );

  let query = $state("");
  const search = $derived(query.trim().toLocaleLowerCase());
  const localizedExamples = $derived(
    examples.map((example, index) => ({
      ...example,
      // Golden-angle steps keep neighbouring examples on clearly different hues.
      hue: Math.round((index * 137.508) % 360),
      description: translateDescription($messages, example.description),
      host: new URL(example.endpoint).host,
    })),
  );
  const matches = $derived(
    localizedExamples.filter(({ label, description }) =>
      `${label} ${description}`.toLocaleLowerCase().includes(search),
    ),
  );
</script>

<div class="grid gap-8">
  <header data-ui="page-heading" class="flex-wrap">
    <div class="min-w-0">
      <h1 id="mcp-catalog" tabindex="-1">{$messages("MCP catalog")}</h1>
      <p class="mt-2 text-muted">
        {$messages(
          "Configure integrations here and manage individual access from each agent’s Access page.",
        )}
      </p>
    </div>
    <ActionButton variant="primary" icon="plus" href="/mcp/new"
      >{$messages("Add integration")}</ActionButton
    >
  </header>

  <section data-ui="mcp-bay" aria-labelledby="mcp-integrations-heading">
    <div data-ui="mcp-bay-head">
      <h2 id="mcp-integrations-heading">{$messages("Integrations")}</h2>
      {#if definitions.length}
        <dl data-ui="mcp-tally">
          {#each tallyLabels as [key, label] (key)}
            {#if tally[key]}
              <div data-health={key}>
                <dt>{$messages(label)}</dt>
                <dd>{tally[key]}</dd>
              </div>
            {/if}
          {/each}
        </dl>
      {/if}
    </div>
    {#if definitions.length === 0}
      <p data-ui="mcp-bay-empty">
        {$messages(
          "No integrations yet. Set up an example below or add your own.",
        )}
      </p>
    {:else}
      <ul>
        {#each definitions as definition (definition.id)}
          <li data-ui="mcp-socket">
            <span
              data-ui="mcp-light"
              data-health={health(definition)}
              aria-hidden="true"
            ></span>
            <a
              data-ui="mcp-socket-name"
              href={`/mcp/${encodeURIComponent(definition.id)}`}
              >{definition.label}</a
            >
            <div data-ui="mcp-socket-end">
              <div data-ui="mcp-socket-status">
                <StatusBadge
                  label={definition.enabled
                    ? $messages("Enabled")
                    : $messages("Disabled")}
                  tone={definition.enabled ? "good" : "neutral"}
                />
                {#if definition.runtime && definition.enabled}
                  <McpRuntime status={definition.runtime} />
                {/if}
                {#if definition.blockedTools?.length}
                  <StatusBadge
                    label={$messages("Review needed")}
                    tone="warning"
                  />
                {/if}
              </div>
              <ActionButton
                variant="danger"
                class="btn-sm"
                disabled={busy}
                aria-label={$messages(
                  "Delete integration {0}",
                  definition.label,
                )}
                onclick={() => remove(definition)}
                >{$messages("Delete")}</ActionButton
              >
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <section class="grid gap-4" aria-labelledby="mcp-examples-heading">
    <div data-ui="mcp-examples-head">
      <div>
        <h2 id="mcp-examples-heading">{$messages("Examples")}</h2>
        <p role="status" data-ui="mcp-examples-count">
          {#if matches.length === 0}
            {$messages(
              "No matching examples. Try a different search or clear the field.",
            )}
          {:else if search}
            {matches.length === 1
              ? $messages("1 matching example")
              : $messages("{0} matching examples", matches.length)}
          {:else}
            {$messages("{0} examples", matches.length)}
          {/if}
        </p>
      </div>
      <div data-ui="mcp-examples-search">
        <SearchField
          label={$messages("Search examples")}
          placeholder={$messages("Search by name or purpose")}
          bind:value={query}
        />
      </div>
    </div>
    {#if matches.length}
      <ul data-ui="mcp-tiles">
        {#each matches as example (example.id)}
          <li>
            <a
              data-ui="mcp-tile"
              href={`/mcp/new?example=${encodeURIComponent(example.id)}`}
              aria-label={$messages("Set up {0}", example.label)}
              aria-describedby={example.requiresBearerCredential
                ? `mcp-example-${example.id} mcp-token-${example.id}`
                : `mcp-example-${example.id}`}
            >
              <span data-ui="mcp-tile-side">
                <span
                  data-ui="monogram"
                  style:--mcp-hue={example.hue}
                  aria-hidden="true">{initials(example.label)}</span
                >
                {#if example.requiresBearerCredential}
                  <span
                    data-ui="mcp-token"
                    data-tip={$messages("Token required")}
                    aria-hidden="true"><Icon name="key" size={14} /></span
                  >
                  <span id={`mcp-token-${example.id}`} class="sr-only"
                    >{$messages("Token required")}</span
                  >
                {/if}
              </span>
              <span data-ui="mcp-tile-body">
                <strong>{example.label}</strong>
                <span id={`mcp-example-${example.id}`} data-ui="mcp-tile-text"
                  >{example.description}</span
                >
              </span>
              <span data-ui="mcp-tile-foot">
                <code title={example.host}>{example.host}</code>
                <span data-ui="mcp-tile-action" aria-hidden="true"
                  >{$messages("Set up")}<Icon name="chevron" size={14} /></span
                >
              </span>
            </a>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
</div>
