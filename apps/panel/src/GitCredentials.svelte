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
  let saved = $state(false);
  const controller = new AbortController();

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
  async function edit(credential: GitCredential) {
    editing = credential;
    host = credential.host;
    username = credential.username;
    token = "";
    enabled = credential.enabled;
    saved = false;
    error = undefined;
    await tick();
    document.getElementById("git-username")?.focus();
  }
  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    busy = true;
    error = undefined;
    saved = false;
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
      saved = true;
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
    saved = false;
    try {
      await request(`/api/git-credentials/${credential.id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: credential.revision }),
        signal: controller.signal,
      });
      if (editing?.id === credential.id) reset();
      await refresh();
      saved = true;
    } catch (cause) {
      showError(cause);
    } finally {
      busy = false;
    }
  }
</script>

<h1 tabindex="-1">{$messages("Git credentials")}</h1>
<p>
  {$messages(
    "Shared by all current and future agents. Git uses these credentials for HTTPS repositories on the configured server.",
  )}
</p>
{#if error}<p role="alert">{error()}</p>{/if}
{#if saved}<p role="status">{$messages("Git credentials saved.")}</p>{/if}
{#if loading}
  <p role="status">{$messages("Loading…")}</p>
{:else}
  <div class="git-credentials-list">
    {#each credentials as credential (credential.id)}
      <section
        class="panel-surface git-credential"
        aria-label={credential.host}
      >
        <div class="git-credential-details">
          <strong>{credential.host}</strong><span>{credential.username}</span
          ><span
            >{credential.enabled
              ? $messages("Enabled")
              : $messages("Disabled")}</span
          >
        </div>
        <div class="git-credential-actions">
          <ActionButton disabled={busy} onclick={() => void edit(credential)}
            >{$messages("Edit")}</ActionButton
          >
          <ActionButton
            variant="danger"
            disabled={busy}
            onclick={() => void remove(credential)}
            >{$messages("Delete")}</ActionButton
          >
        </div>
      </section>
    {:else}<p>{$messages("No Git credentials configured.")}</p>{/each}
  </div>
{/if}
<h2>
  {editing
    ? $messages("Edit Git credentials")
    : $messages("Add Git credentials")}
</h2>
<form
  onsubmit={save}
  oninvalid={(event) => localizeInvalidField(event, $messages)}
  oninput={clearFieldValidation}
  aria-busy={busy}
>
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
  <p id="git-host-help">
    {$messages(
      "Enter a server such as github.com, gitlab.com or bitbucket.org, optionally with a port.",
    )}
  </p>
  <label for="git-username">{$messages("Authentication username")}</label>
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
  <p id="git-user-help">
    {$messages(
      "Use the HTTPS authentication username required by your provider and token type. Commit author settings are configured separately.",
    )}
  </p>
  <label for="git-token">{$messages("Token")}</label>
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
  {#if editing}<p id="git-token-help">
      {$messages("Leave empty to keep the saved token.")}
    </p>{/if}
  <Switch bind:checked={enabled} disabled={busy}>{$messages("Enabled")}</Switch>
  <div class="git-credential-actions">
    <ActionButton type="submit" variant="primary" disabled={busy || loading}
      >{busy ? $messages("Saving…") : $messages("Save")}</ActionButton
    >
    {#if editing}<ActionButton disabled={busy} onclick={reset}
        >{$messages("Cancel")}</ActionButton
      >{/if}
  </div>
</form>

<style>
  .git-credentials-list {
    display: grid;
    gap: 1rem;
  }
  .git-credential {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 1rem;
  }
  .git-credential-details {
    display: grid;
    gap: 0.25rem;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .git-credential-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
</style>
