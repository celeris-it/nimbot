<script lang="ts">
  import { onMount, tick } from "svelte";
  import { ApiError, request } from "./api.js";
  import { messages } from "./i18n/language.js";
  import type { GitCredential } from "../../server/src/panel/panel-contracts.js";
  import {
    ActionButton,
    PasswordField,
    TextField,
    Switch,
    StatusBadge,
  } from "./components/index.js";
  import {
    clearFieldValidation,
    localizeInvalidField,
  } from "./i18n/validation.js";

  let { expireSession }: { expireSession: () => void } = $props();
  let credentials = $state<GitCredential[]>([]);
  let loading = $state(true);
  let busy = $state(false);
  let editing = $state<GitCredential>();
  let host = $state("");
  let username = $state("");
  let token = $state("");
  let enabled = $state(true);
  let error = $state<() => string>();
  let notice = $state<"saved" | "deleted">();
  const controller = new AbortController();
  const enabledCount = $derived(
    credentials.filter((credential) => credential.enabled).length,
  );

  function hostLabel(host: string) {
    const labels = host.replace(/:\d+$/, "").split(".");
    return labels.at(-2) ?? labels[0] ?? host;
  }
  function hostHue(host: string) {
    let hash = 0;
    for (const character of host)
      hash = (hash * 31 + character.charCodeAt(0)) | 0;
    return Math.abs(hash) % 360;
  }

  function showError(cause: unknown) {
    if (cause instanceof ApiError && cause.status === 401) {
      expireSession();
      return;
    }
    error = () =>
      cause instanceof ApiError
        ? cause.display($messages)
        : $messages("Git credentials are unavailable. Try again.");
  }
  async function refresh() {
    const result = await request<{ credentials: GitCredential[] }>(
      "/api/git-credentials",
      { signal: controller.signal },
    );
    credentials = result.credentials;
  }
  onMount(() => {
    void refresh()
      .catch(showError)
      .finally(() => {
        loading = false;
      });
    return () => controller.abort();
  });
  function reset() {
    editing = undefined;
    host = "";
    username = "";
    token = "";
    enabled = true;
  }
  async function cancelEdit() {
    const id = editing?.id;
    reset();
    await tick();
    document.getElementById(`git-edit-${id}`)?.focus();
  }
  async function focusSaved() {
    await tick();
    document.getElementById("git-saved-heading")?.focus();
  }
  async function edit(credential: GitCredential) {
    editing = credential;
    host = credential.host;
    username = credential.username;
    token = "";
    enabled = credential.enabled;
    notice = undefined;
    error = undefined;
    await tick();
    document.getElementById("git-username")?.focus();
  }
  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    busy = true;
    error = undefined;
    notice = undefined;
    try {
      await request(
        editing ? `/api/git-credentials/${editing.id}` : "/api/git-credentials",
        {
          method: editing ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify(
            editing
              ? {
                  revision: editing.revision,
                  username,
                  enabled,
                  ...(token ? { token } : {}),
                }
              : { host, username, token, enabled },
          ),
        },
      );
      reset();
      await refresh();
      notice = "saved";
      await focusSaved();
    } catch (cause) {
      showError(cause);
    } finally {
      busy = false;
    }
  }
  async function remove(credential: GitCredential) {
    if (
      busy ||
      !window.confirm(
        $messages("Delete Git credentials for {0}?", credential.host),
      )
    )
      return;
    busy = true;
    error = undefined;
    notice = undefined;
    try {
      await request(`/api/git-credentials/${credential.id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: credential.revision }),
        signal: controller.signal,
      });
      if (editing?.id === credential.id) reset();
      await refresh();
      notice = "deleted";
      await focusSaved();
    } catch (cause) {
      showError(cause);
    } finally {
      busy = false;
    }
  }
</script>

<div class="grid gap-8">
  <header data-ui="page-heading" class="flex-wrap">
    <div class="grid min-w-0 gap-3">
      <h1 tabindex="-1">{$messages("Git credentials")}</h1>
      <p class="text-muted max-w-[68ch]">
        {$messages(
          "Shared by all current and future agents. Git uses these credentials for HTTPS repositories on the configured server.",
        )}
      </p>
    </div>
  </header>
  {#if error}<p class="alert alert-error alert-soft" role="alert">
      {error()}
    </p>{/if}
  <p role="status" class="text-success empty:hidden">
    {#if notice === "saved"}{$messages(
        "Git credentials saved.",
      )}{:else if notice === "deleted"}{$messages(
        "Git credentials deleted.",
      )}{/if}
  </p>
  <div class="git-layout">
    <section class="git-panel" aria-labelledby="git-saved-heading">
      <div class="git-panel-head">
        <h2 id="git-saved-heading" tabindex="-1">
          {$messages("Saved credentials")}
        </h2>
        {#if credentials.length}
          <dl class="git-tally">
            {#if enabledCount}
              <div>
                <dt>{$messages("Enabled")}</dt>
                <dd>{enabledCount}</dd>
              </div>
            {/if}
            {#if credentials.length - enabledCount}
              <div>
                <dt>{$messages("Disabled")}</dt>
                <dd>{credentials.length - enabledCount}</dd>
              </div>
            {/if}
          </dl>
        {/if}
      </div>
      {#if loading}
        <p class="git-empty" role="status">{$messages("Loading…")}</p>
      {:else if credentials.length === 0}
        <p class="git-empty">{$messages("No Git credentials configured.")}</p>
      {:else}
        <ul>
          {#each credentials as credential (credential.id)}
            <li>
              <section
                class="git-row"
                aria-label={credential.host}
                data-editing={editing?.id === credential.id || undefined}
                data-enabled={credential.enabled || undefined}
              >
                <span
                  data-ui="monogram"
                  style:--git-hue={hostHue(credential.host)}
                  aria-hidden="true"
                  >{hostLabel(credential.host)
                    .charAt(0)
                    .toLocaleUpperCase()}</span
                >
                <div class="git-row-identity">
                  <h3>{credential.host}</h3>
                  <code>{credential.username}</code>
                </div>
                <div class="git-row-end">
                  {#if editing?.id === credential.id}
                    <StatusBadge label={$messages("Editing")} tone="warning" />
                  {:else if credential.enabled}
                    <StatusBadge label={$messages("Enabled")} tone="good" />
                  {:else}
                    <span
                      class="badge badge-ghost h-auto p-2 text-xs text-base-content"
                      >{$messages("Disabled")}</span
                    >
                  {/if}
                  <div class="flex flex-wrap gap-2">
                    <ActionButton
                      id={`git-edit-${credential.id}`}
                      class="btn-sm"
                      icon="edit"
                      disabled={busy}
                      onclick={() => void edit(credential)}
                      >{$messages("Edit")}</ActionButton
                    >
                    <ActionButton
                      variant="danger"
                      class="btn-sm"
                      icon="trash"
                      disabled={busy}
                      onclick={() => void remove(credential)}
                      >{$messages("Delete")}</ActionButton
                    >
                  </div>
                </div>
              </section>
            </li>
          {/each}
        </ul>
      {/if}
    </section>
    <section
      class="git-panel"
      data-editing={editing ? true : undefined}
      aria-labelledby="git-form-heading"
    >
      <div class="git-panel-head">
        <h2 id="git-form-heading">
          {editing
            ? $messages("Edit Git credentials")
            : $messages("Add Git credentials")}
        </h2>
        {#if editing}<code class="git-head-host">{editing.host}</code>{/if}
      </div>
      <form
        class="git-form"
        onsubmit={save}
        oninvalid={(event) => localizeInvalidField(event, $messages)}
        oninput={clearFieldValidation}
        aria-busy={busy}
        aria-labelledby="git-form-heading"
      >
        <div class="git-fields">
          <div class="grid gap-2">
            <label for="git-host">{$messages("Server")}</label>
            <TextField
              id="git-host"
              name="host"
              bind:value={host}
              placeholder="github.com"
              required
              maxlength={253}
              readonly={busy || !!editing}
              autocomplete="off"
              aria-describedby="git-host-help"
            />
            <p id="git-host-help" class="git-help">
              {$messages(
                "Enter a server such as github.com, gitlab.com or bitbucket.org, optionally with a port.",
              )}
            </p>
          </div>
          <div class="grid gap-2">
            <label for="git-username"
              >{$messages("Authentication username")}</label
            >
            <TextField
              id="git-username"
              name="username"
              bind:value={username}
              required
              maxlength={4096}
              readonly={busy}
              autocomplete="off"
              aria-describedby="git-user-help"
            />
            <p id="git-user-help" class="git-help">
              {$messages(
                "Use the HTTPS authentication username required by your provider and token type. Commit author settings are configured separately.",
              )}
            </p>
          </div>
          <div class="grid gap-2">
            <label for="git-token"
              >{editing
                ? $messages("Token (optional)")
                : $messages("Token")}</label
            >
            <PasswordField
              id="git-token"
              name="token"
              bind:value={token}
              required={!editing}
              maxlength={4096}
              disabled={busy}
              autocomplete="new-password"
              aria-describedby={editing ? "git-token-help" : undefined}
            />
            {#if editing}<p id="git-token-help" class="git-help">
                {$messages("Leave empty to keep the saved token.")}
              </p>{/if}
          </div>
        </div>
        <div class="git-form-foot">
          <Switch bind:checked={enabled} disabled={busy}
            >{$messages("Enabled")}</Switch
          >
          <div class="flex flex-wrap gap-2">
            {#if editing}<ActionButton disabled={busy} onclick={cancelEdit}
                >{$messages("Cancel")}</ActionButton
              >{/if}
            <ActionButton
              type="submit"
              variant="primary"
              disabled={busy || loading}
              >{busy ? $messages("Saving…") : $messages("Save")}</ActionButton
            >
          </div>
        </div>
      </form>
    </section>
  </div>
</div>

<style>
  .git-layout {
    display: grid;
    align-items: start;
    gap: 24px;
    min-width: 0;
  }
  @container (width >= 52rem) {
    .git-layout {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    }
  }
  .git-panel {
    overflow: hidden;
    min-inline-size: 0;
    border: 1px solid var(--color-base-300);
    border-radius: var(--radius-box);
    background: var(--color-base-100);
    transition: border-color 0.15s;
  }
  .git-panel[data-editing] {
    border-color: color-mix(
      in srgb,
      var(--color-primary) 55%,
      var(--color-base-300)
    );
  }
  .git-panel-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    padding: 14px 20px;
    border-block-end: 1px solid var(--color-base-300);
    background: color-mix(
      in srgb,
      var(--color-base-200) 50%,
      var(--color-base-100)
    );
  }
  .git-panel-head h2 {
    font-size: 1.1rem;
    font-weight: 600;
  }
  .git-head-host,
  .git-row-identity code {
    min-inline-size: 0;
    color: var(--color-muted);
    font-family: var(--font-mono);
    font-size: 0.8rem;
    overflow-wrap: anywhere;
  }
  .git-tally {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 16px;
    color: var(--color-muted);
    font-size: 0.8rem;
  }
  .git-tally div {
    display: flex;
    flex-direction: row-reverse;
    gap: 5px;
  }
  .git-tally dd {
    color: var(--color-base-content);
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .git-empty {
    padding: 16px 20px;
    color: var(--color-muted);
  }
  li + li .git-row {
    border-block-start: 1px solid var(--color-base-300);
  }
  .git-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px 14px;
    padding: 12px 20px;
    border-inline-start: 3px solid transparent;
  }
  .git-row[data-editing] {
    border-inline-start-color: var(--color-primary);
    background: color-mix(in srgb, var(--color-primary) 6%, transparent);
  }
  .git-row [data-ui="monogram"] {
    --hue: oklch(0.8 0.12 var(--git-hue));
    inline-size: 40px;
    block-size: 40px;
    font-size: 0.9rem;
  }
  :global(:root[data-theme="light"]) .git-row [data-ui="monogram"] {
    --hue: oklch(0.43 0.13 var(--git-hue));
  }
  .git-row:not([data-enabled]) [data-ui="monogram"] {
    filter: grayscale(1);
    opacity: 0.6;
  }
  .git-row-identity {
    display: grid;
    flex: 1 1 10rem;
    gap: 2px;
    min-inline-size: 0;
  }
  .git-row-identity h3 {
    font-size: 1rem;
    font-weight: 700;
    overflow-wrap: anywhere;
  }
  .git-row-end {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 8px 12px;
    margin-inline-start: auto;
  }
  .git-form {
    display: grid;
    gap: 0;
  }
  .git-fields {
    display: grid;
    gap: 20px;
    padding: 20px;
  }
  .git-help {
    color: var(--color-muted);
    font-size: 0.85rem;
    line-height: 1.45;
  }
  .git-form-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px 16px;
    padding: 14px 20px;
    border-block-start: 1px solid var(--color-base-300);
    background: color-mix(
      in srgb,
      var(--color-base-200) 50%,
      var(--color-base-100)
    );
  }
  @media (prefers-reduced-motion: reduce) {
    .git-panel {
      transition: none;
    }
  }
</style>
