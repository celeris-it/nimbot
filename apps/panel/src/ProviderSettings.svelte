<script lang="ts">
  import { messages, numberFormat, pluralRules } from "./i18n/language.js";
  import { onMount, tick } from "svelte";
  import {
    ActionButton,
    Icon,
    PasswordField,
    StatusBadge,
  } from "./components/index.js";
  import type { ProviderSettings } from "../../server/src/panel/panel-contracts.js";
  let {
    settings,
    loadError,
    busy,
    action,
    refresh,
  }: {
    settings: ProviderSettings | undefined;
    loadError: string;
    busy: boolean;
    action: (
      id: string,
      kind: "save" | "remove" | "login" | "cancel",
      value?: string,
    ) => Promise<void>;
    refresh: () => void;
  } = $props();
  let keys = $state<Record<string, string>>({
    openai: "",
    anthropic: "",
    google: "",
    openrouter: "",
  });
  type Provider = ProviderSettings["providers"][number];
  let disconnectDialog: HTMLDialogElement;
  let disconnecting = $state<Provider>();
  let expanded = $state<Record<string, boolean>>({});
  const connectedCount = $derived(
    settings?.providers.filter(
      (provider) => provider.method && !provider.reconnectRequired,
    ).length ?? 0,
  );
  const reconnectCount = $derived(
    settings?.providers.filter((provider) => provider.reconnectRequired)
      .length ?? 0,
  );
  function loginFor(id: string) {
    return (settings?.login?.provider ?? "openai") === id
      ? settings?.login
      : undefined;
  }
  function needsAttention(provider: Provider) {
    const login = loginFor(provider.id);
    return (
      provider.reconnectRequired ||
      (login != null && login.state !== "completed")
    );
  }
  function isOpen(provider: Provider) {
    return expanded[provider.id] ?? needsAttention(provider);
  }
  $effect(() => {
    // Keep rows that opened for attention open, so results stay in view.
    for (const provider of settings?.providers ?? [])
      if (expanded[provider.id] === undefined && needsAttention(provider))
        expanded[provider.id] = true;
  });
  let copiedMessage = $state<() => string>();
  const copied = $derived(copiedMessage?.() ?? "");
  let interrupted = $state(false);
  let waiting = $derived(
    settings?.login?.state === "starting" ||
      settings?.login?.state === "awaiting_authorization",
  );
  let blocked = $derived(busy || !settings || settings.busy);
  $effect(() => {
    if (!settings) return;
    const storageKey = "nimbot-provider-login";
    try {
      const previous = sessionStorage.getItem(storageKey);
      if (previous && previous !== settings.login?.id) interrupted = true;
      if (waiting && settings.login)
        sessionStorage.setItem(storageKey, settings.login.id);
      else sessionStorage.removeItem(storageKey);
    } catch {
      /* Login works even if browser storage is disabled. */
    }
  });
  onMount(() => {
    const timer = setInterval(() => {
      if (!document.hidden && !busy) refresh();
    }, 2000);
    return () => clearInterval(timer);
  });
  async function save(event: SubmitEvent, id: string) {
    event.preventDefault();
    if (blocked) return;
    const key = keys[id];
    keys[id] = "";
    await action(id, "save", key);
  }
  async function requestDisconnect(provider: Provider) {
    disconnecting = provider;
    await tick();
    disconnectDialog.showModal();
  }
  function disconnect() {
    if (blocked || !disconnecting) return;
    const id = disconnecting.id;
    disconnectDialog.close();
    void action(id, "remove");
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(settings?.login?.code ?? "");
      copiedMessage = () => $messages("Code copied.");
    } catch {
      copiedMessage = () => $messages("Select and copy the code shown above.");
    }
  }
</script>

<div class="provider-page">
  <div class="provider-heading">
    <h1 id="ai-providers" tabindex="-1">{$messages("AI providers")}</h1>
    <p id="provider-help">
      {$messages(
        "All agents share these connections. Choose each agent’s model on its Model and usage page.",
      )}
    </p>
  </div>

  {#if !settings}
    <div class="card provider-notice">
      <p role="status">
        {loadError || $messages("Provider settings unavailable.")}
      </p>
      <ActionButton onclick={refresh}
        ><Icon name="refresh" size={16} />{$messages(
          "Refresh provider settings",
        )}</ActionButton
      >
    </div>
  {:else}
    {#if settings.busy && !waiting}
      <p class="provider-message" role="status">
        {$messages("An authentication change is in progress.")}
      </p>
    {/if}
    {#if interrupted}
      <p class="provider-message" role="status">
        {$messages("The previous login was interrupted. Start a new login.")}
      </p>
    {/if}
    <div class="card provider-ledger">
      <p class="provider-summary">
        <strong
          >{$messages(
            "{0} of {1} providers connected",
            $numberFormat.format(connectedCount),
            $numberFormat.format(settings.providers.length),
          )}</strong
        >
        {#if reconnectCount}
          <span
            >{$messages(
              $pluralRules.select(reconnectCount) === "one"
                ? "{0} provider needs reconnecting."
                : "{0} providers need reconnecting.",
              $numberFormat.format(reconnectCount),
            )}</span
          >
        {/if}
      </p>
      {#each settings.providers as provider (provider.id)}
        {@const consoleProvider = provider.id === "opencode"}
        {@const deviceLogin = provider.id === "openai" || consoleProvider}
        {@const login = loginFor(provider.id) ?? null}
        {@const open = isOpen(provider)}
        {@const needsSetup = !provider.method || provider.reconnectRequired}
        {@const state =
          provider.method === "device"
            ? $messages(
                "Configured — {0} device login",
                consoleProvider ? "OpenCode Console" : "ChatGPT",
              )
            : provider.reconnectRequired
              ? $messages("Reconnect required")
              : provider.method === "api_key"
                ? $messages("Configured — API key")
                : $messages("Not configured")}
        <section
          class="provider-row"
          aria-labelledby={`provider-${provider.id}`}
        >
          <div class="provider-row-header">
            <div class="provider-identity">
              <h2
                id={`provider-${provider.id}`}
                tabindex="-1"
                class="section-title"
                onfocus={() => (expanded[provider.id] = true)}
              >
                <Icon name={provider.id} size={20} />{provider.name}
              </h2>
              <StatusBadge
                label={state}
                tone={provider.reconnectRequired
                  ? "warning"
                  : provider.method
                    ? "good"
                    : "neutral"}
              />
            </div>
            <ActionButton
              class="provider-toggle"
              variant={needsSetup && !open ? "primary" : "default"}
              aria-expanded={open}
              aria-controls={`provider-panel-${provider.id}`}
              onclick={() => (expanded[provider.id] = !open)}
            >
              {provider.reconnectRequired
                ? $messages("Reconnect")
                : provider.method
                  ? $messages("Manage")
                  : $messages("Connect")}<span class="sr-only">
                {provider.name}</span
              >
              <Icon name={open ? "chevronUp" : "chevronDown"} size={16} />
            </ActionButton>
          </div>
          <div
            class="provider-panel"
            id={`provider-panel-${provider.id}`}
            hidden={!open}
          >
            {#if provider.reconnectRequired}
              <p class="provider-hint">
                {$messages(
                  "Connect this provider again to use it with your agents.",
                )}
              </p>
            {/if}
            <div class="provider-options">
              {#if !consoleProvider}
                <form
                  class="provider-option provider-key"
                  onsubmit={(event) => save(event, provider.id)}
                  aria-busy={busy}
                  aria-describedby="provider-help form-error"
                >
                  <label for={`key-${provider.id}`}
                    >{provider.name} {$messages("API key")}</label
                  >
                  <div class="key-actions">
                    <PasswordField
                      id={`key-${provider.id}`}
                      name="key"
                      autocomplete="new-password"
                      spellcheck="false"
                      required
                      maxlength={4096}
                      bind:value={keys[provider.id]}
                      disabled={blocked}
                    />
                    <ActionButton
                      variant="primary"
                      type="submit"
                      disabled={blocked}
                    >
                      <Icon name="key" size={16} />
                      {provider.method
                        ? $messages("Replace with API key")
                        : $messages("Save API key")}
                    </ActionButton>
                  </div>
                </form>
              {/if}

              {#if deviceLogin}
                <div class="provider-option device-settings">
                  {#if !consoleProvider}<h3>
                      {$messages("ChatGPT device sign-in")}
                    </h3>{/if}
                  {#if !login || !waiting}
                    <p>
                      {consoleProvider
                        ? $messages(
                            "Connect a workspace to use its models, Console budgets and Go allowance.",
                          )
                        : $messages(
                            "A successful ChatGPT sign-in replaces the shared OpenAI credential. Failed or cancelled attempts keep it.",
                          )}
                    </p>
                    <ActionButton
                      variant={consoleProvider ? "primary" : "default"}
                      disabled={blocked}
                      onclick={() => {
                        interrupted = false;
                        copiedMessage = undefined;
                        void action(provider.id, "login");
                      }}
                      >{consoleProvider
                        ? $messages("Sign in to OpenCode Console")
                        : $messages("Sign in with ChatGPT")}</ActionButton
                    >
                  {/if}
                  {#if login}
                    <div class="device-status">
                      <div aria-live="polite">
                        {#if login.state === "starting"}
                          <p>{$messages("Starting device login…")}</p>
                        {:else if login.state === "awaiting_authorization"}
                          <p>{$messages("Waiting for authorization.")}</p>
                        {:else if login.state === "completed"}
                          <p>
                            {consoleProvider
                              ? $messages(
                                  "OpenCode Console login completed for all agents.",
                                )
                              : $messages(
                                  "ChatGPT login completed for all agents.",
                                )}
                          </p>
                        {:else if login.state === "cancelled"}
                          <p>
                            {$messages(
                              "Device login cancelled. The previous credential was kept.",
                            )}
                          </p>
                        {:else if login.state === "expired"}
                          <p>
                            {$messages(
                              "Device login exceeded its ten-minute time limit. Start a new login.",
                            )}
                          </p>
                        {:else}
                          <p>
                            {consoleProvider
                              ? $messages(
                                  "Device login failed. Check your OpenCode Console workspace and try again.",
                                )
                              : $messages(
                                  "Device login failed. Check that device code login is enabled in your ChatGPT account or workspace, then try again.",
                                )}
                          </p>
                        {/if}
                      </div>
                      {#if login.state === "awaiting_authorization"}
                        <p>
                          {$messages("Enter this code on the")}
                          <a
                            href={login.url}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {consoleProvider
                              ? $messages(
                                  "OpenCode Console device authorization",
                                )
                              : $messages("OpenAI device authorization")}</a
                          >
                          {$messages("page (opens in a new tab).")}
                        </p>
                        <div class="device-code">
                          <code>{login.code}</code>
                          <ActionButton onclick={copy}
                            >{$messages("Copy code")}</ActionButton
                          >
                        </div>
                        <p aria-live="polite" class:sr-only={!copied}>
                          {copied}
                        </p>
                      {/if}
                      {#if waiting}
                        <ActionButton
                          disabled={busy}
                          onclick={() =>
                            action(provider.id, "cancel", login.id)}
                          >{$messages("Cancel device login")}</ActionButton
                        >
                      {/if}
                    </div>
                  {/if}
                </div>
              {/if}
            </div>
            {#if provider.method}
              <div class="provider-disconnect">
                <ActionButton
                  disabled={blocked}
                  onclick={() => requestDisconnect(provider)}
                >
                  {$messages("Disconnect provider")}
                </ActionButton>
              </div>
            {/if}
          </div>
        </section>
      {/each}
    </div>
  {/if}
</div>

<dialog
  class="provider-dialog"
  bind:this={disconnectDialog}
  aria-labelledby="provider-disconnect-title"
  aria-describedby="provider-disconnect-help"
  onclose={(event) => {
    if (!event.currentTarget.open) disconnecting = undefined;
  }}
>
  <h2 id="provider-disconnect-title">
    {$messages("Disconnect {0}?", disconnecting?.name ?? "")}
  </h2>
  <p id="provider-disconnect-help">
    {$messages(
      "This removes the shared credential for all agents. Agents using this provider may be unable to run model tasks until it is reconnected.",
    )}
  </p>
  <div class="dialog-actions">
    <ActionButton onclick={() => disconnectDialog.close()}
      >{$messages("Keep connected")}</ActionButton
    >
    <ActionButton variant="danger" disabled={blocked} onclick={disconnect}
      >{$messages("Disconnect provider")}</ActionButton
    >
  </div>
</dialog>

<style>
  .provider-page {
    display: grid;
    gap: 24px;
  }
  .provider-heading {
    display: grid;
    gap: 8px;
  }
  .provider-heading p,
  .device-settings > p,
  .provider-dialog p {
    color: var(--color-muted);
  }
  .provider-ledger {
    container-type: inline-size;
    gap: 0;
    padding: 0;
    overflow: hidden;
  }
  .provider-summary {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    padding: 16px 24px;
    color: var(--color-muted);
    font-size: 0.875rem;
  }
  .provider-summary strong {
    color: var(--color-base-content);
  }
  .provider-row {
    border-block-start: 1px solid var(--color-base-300);
  }
  .provider-row-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 16px 24px;
  }
  .provider-identity {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
    min-width: 0;
  }
  .provider-row-header > :global(.provider-toggle) {
    flex: none;
    min-height: 44px;
  }
  .provider-panel {
    display: grid;
    gap: 16px;
    padding: 0 24px 24px;
  }
  .provider-panel[hidden] {
    display: none;
  }
  .provider-hint {
    color: var(--color-warning);
  }
  .provider-options {
    display: grid;
    gap: 16px;
  }
  .provider-option {
    display: grid;
    align-content: start;
    justify-items: start;
    gap: 12px;
    padding: 16px;
    border: 1px solid var(--color-base-300);
    border-radius: 1rem;
  }
  .provider-key {
    grid-template-columns: minmax(0, 1fr);
    justify-items: stretch;
  }
  .provider-key label,
  .device-settings h3 {
    font-size: 0.875rem;
    font-weight: 700;
  }
  .key-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: 8px;
  }
  .key-actions > :global([data-ui="field-group"]) {
    flex: 1 1 13rem;
  }
  .provider-disconnect {
    display: flex;
    justify-content: end;
  }
  @container (width >= 720px) {
    .provider-options:has(> :nth-child(2)) {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  @container (width < 420px) {
    .provider-summary,
    .provider-row-header {
      padding-inline: 16px;
    }
    .provider-panel {
      padding: 0 16px 16px;
    }
    .provider-option {
      padding: 12px;
    }
  }
  .device-status,
  .provider-message {
    display: grid;
    justify-items: start;
    gap: 8px;
    width: 100%;
    padding: 16px;
    border: 1px solid var(--color-base-300);
    border-radius: 1rem;
    background: var(--color-base-200);
  }
  .device-status a {
    color: var(--color-primary);
    text-decoration: underline;
    text-underline-offset: 0.2em;
  }
  .device-code,
  .dialog-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .device-code code {
    padding: 8px 16px;
    border-radius: 0.5rem;
    background: var(--color-base-100);
    font-weight: 700;
    letter-spacing: 0.08em;
    overflow-wrap: anywhere;
    user-select: all;
  }
  .provider-notice {
    align-items: start;
    gap: 16px;
  }
  .provider-dialog {
    margin: auto;
    inline-size: min(27rem, calc(100% - 2 * var(--screen-gutter)));
    padding: 24px;
    border: 1px solid var(--color-base-300);
    border-radius: var(--radius-panel);
    background: var(--color-base-100);
    color: var(--color-base-content);
  }
  .provider-dialog::backdrop {
    background: rgb(0 0 0 / 65%);
  }
  .provider-dialog[open] {
    display: grid;
    gap: 16px;
  }
</style>
