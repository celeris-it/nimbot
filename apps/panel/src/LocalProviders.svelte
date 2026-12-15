<script lang="ts">
  import { onMount } from "svelte";
  import {
    localProviders,
    type LocalConnection,
    type LocalProviderId,
  } from "../../server/src/providers/provider-contracts.js";
  import { ActionButton, PasswordField } from "./components/index.js";
  import { messages } from "./i18n/language.js";
  import { ApiError, post, request } from "./api.js";
  let connections = $state<LocalConnection[]>([]);
  let active = $state<LocalProviderId>();
  let url = $state("");
  let key = $state("");
  let manual = $state("");
  let busy = $state(false);
  let ready = $state(false);
  let error = $state<unknown>();
  let tested = $state<string[]>();
  let confirming = $state(false);
  let saved = $derived(connections.find((c) => c.id === active));
  async function load() {
    error = undefined;
    try {
      connections = await request<LocalConnection[]>(
        "/api/providers/local/connections",
      );
      ready = true;
    } catch (e) {
      error = e;
    }
  }
  onMount(() => {
    void load();
  });
  function edit(provider: (typeof localProviders)[number]) {
    const current = connections.find((c) => c.id === provider.id);
    active = active === provider.id ? undefined : provider.id;
    url =
      current?.url ??
      (provider.port ? "http://localhost:" + provider.port + "/v1" : "");
    manual = current?.manual ?? "";
    key = "";
    tested = undefined;
    confirming = false;
    error = undefined;
  }
  async function submit(operation: "save" | "test" | "remove") {
    if (!active || busy) return;
    const id = active;
    busy = true;
    error = undefined;
    tested = undefined;
    try {
      const result = await post<{ models: string[] }>(
        "/api/providers/local/" + id + "/" + operation,
        operation === "remove" ? {} : { url, key, manual },
      );
      if (operation === "test") tested = result.models;
      else {
        key = "";
        active = undefined;
        ready = false;
        await load();
      }
    } catch (e) {
      error = e;
    } finally {
      busy = false;
    }
  }
</script>

<section class="card local" aria-labelledby="local-heading">
  <h2 class="section-title" id="local-heading">
    {$messages("Local providers")}
  </h2>
  <p>
    {$messages(
      "Use a running model server. In Docker, try host.docker.internal instead of localhost for a server on the host.",
    )}
  </p>
  {#if ready}
    {#each localProviders as provider (provider.id)}
      {@const connection = connections.find((c) => c.id === provider.id)}
      <div class="line">
        <div>
          <strong>{provider.name}</strong>
          <p>{connection?.url ?? $messages("Not configured")}</p>
        </div>
        <ActionButton
          disabled={busy}
          aria-expanded={active === provider.id}
          onclick={() => edit(provider)}
        >
          {active === provider.id
            ? $messages("Cancel")
            : connection
              ? $messages("Manage")
              : $messages("Connect")}<span class="sr-only">
            {provider.name}</span
          >
        </ActionButton>
      </div>
      {#if active === provider.id}
        <form
          onsubmit={(e) => {
            e.preventDefault();
            void submit("save");
          }}
          oninput={() => {
            tested = undefined;
            error = undefined;
            confirming = false;
          }}
        >
          <label for="local-url"
            >{$messages("API base URL (ends in /v1)")}</label
          >
          <input
            id="local-url"
            class="input"
            type="url"
            required
            disabled={busy}
            bind:value={url}
          />
          <label for="local-key">{$messages("Optional API key")}</label>
          <PasswordField
            id="local-key"
            autocomplete="new-password"
            disabled={busy}
            bind:value={key}
          />
          {#if saved?.hasKey && saved.url === url}<p>
              {$messages("Leave blank to keep the saved key.")}
            </p>{/if}
          {#if provider.id === "local"}
            <label for="local-model"
              >{$messages(
                "Model ID (leave blank to discover all models)",
              )}</label
            >
            <input
              class="input"
              id="local-model"
              disabled={busy}
              bind:value={manual}
            />
          {/if}
          {#if tested || saved}
            <p role="status">
              {tested
                ? $messages("Detected models")
                : $messages("Models at last save")} · {(
                tested ?? saved?.models
              )?.join(", ")}
            </p>
          {/if}
          <div class="actions">
            <ActionButton disabled={busy || !url} onclick={() => submit("test")}
              >{$messages("Test connection")}</ActionButton
            >
            <ActionButton
              variant="primary"
              type="submit"
              disabled={busy || !url}>{$messages("Save")}</ActionButton
            >
            {#if saved}
              <ActionButton
                variant="danger"
                disabled={busy}
                onclick={() => {
                  if (confirming) void submit("remove");
                  else confirming = true;
                }}
                >{confirming
                  ? $messages("Disconnect for all agents?")
                  : $messages("Disconnect provider")}</ActionButton
              >
            {/if}
          </div>
        </form>
      {/if}
    {/each}
  {:else if error}
    <ActionButton onclick={load}>{$messages("Refresh")}</ActionButton>
  {/if}
  {#if error}<p role="alert">
      {error instanceof ApiError
        ? error.display($messages)
        : $messages("Provider settings unavailable.")}
    </p>{/if}
</section>

<style>
  .local,
  form {
    display: grid;
    gap: 0.75rem;
    min-width: 0;
    grid-template-columns: minmax(0, 1fr);
  }
  .local {
    padding: 1.25rem;
  }
  .line,
  .actions {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    flex-wrap: wrap;
  }
  .line {
    justify-content: space-between;
    border-top: 1px solid var(--color-base-300);
    padding-top: 0.75rem;
  }
  p {
    margin: 0;
    font-size: 0.875rem;
    overflow-wrap: anywhere;
    opacity: 0.8;
  }
  form {
    max-width: 40rem;
  }
  form :global(.input) {
    width: 100%;
  }
  [role="alert"] {
    color: var(--color-error);
  }
</style>
