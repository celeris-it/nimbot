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

<header class="grid gap-3">
  <h1 tabindex="-1">{$messages("Git credentials")}</h1>
  <p class="text-muted max-w-[68ch]">
    {$messages(
      "Shared by all current and future agents. Git uses these credentials for HTTPS repositories on the configured server.",
    )}
  </p>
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
<div class="git-credentials-layout">
  <section
    class="grid content-start gap-4 min-w-0"
    aria-labelledby="git-saved-heading"
  >
    <h2 id="git-saved-heading" tabindex="-1">
      {$messages("Saved credentials")}
    </h2>
    {#if loading}
      <p role="status">{$messages("Loading…")}</p>
    {:else}
      <div class="grid gap-3">
        {#each credentials as credential (credential.id)}
          <section class="card" aria-label={credential.host}>
            <div class="flex flex-wrap items-start justify-between gap-3">
              <div class="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
                <h3 class="text-base font-semibold">{credential.host}</h3>
                <span class="text-muted">{credential.username}</span>
              </div>
              {#if credential.enabled}
                <StatusBadge label={$messages("Enabled")} tone="good" />
              {:else}
                <span
                  class="badge badge-ghost h-auto p-2 text-xs text-base-content"
                  >{$messages("Disabled")}</span
                >
              {/if}
            </div>
            <div class="flex flex-wrap gap-2">
              <ActionButton
                id={`git-edit-${credential.id}`}
                disabled={busy}
                onclick={() => void edit(credential)}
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
        {:else}
          <div class="card">
            <p class="text-muted">
              {$messages("No Git credentials configured.")}
            </p>
          </div>
        {/each}
      </div>
    {/if}
  </section>
  <section class="card min-w-0" aria-labelledby="git-form-heading">
    <h2 id="git-form-heading">
      {editing
        ? $messages("Edit Git credentials")
        : $messages("Add Git credentials")}
    </h2>
    <form
      onsubmit={save}
      oninvalid={(event) => localizeInvalidField(event, $messages)}
      oninput={clearFieldValidation}
      aria-busy={busy}
      aria-labelledby="git-form-heading"
    >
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
        <p id="git-host-help">
          {$messages(
            "Enter a server such as github.com, gitlab.com or bitbucket.org, optionally with a port.",
          )}
        </p>
      </div>
      <div class="grid gap-2">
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
      </div>
      <div class="grid gap-2">
        <label for="git-token"
          >{editing ? $messages("Token (optional)") : $messages("Token")}</label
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
        {#if editing}<p id="git-token-help">
            {$messages("Leave empty to keep the saved token.")}
          </p>{/if}
      </div>
      <Switch bind:checked={enabled} disabled={busy}
        >{$messages("Enabled")}</Switch
      >
      <div class="flex flex-wrap gap-2">
        <ActionButton type="submit" variant="primary" disabled={busy || loading}
          >{busy ? $messages("Saving…") : $messages("Save")}</ActionButton
        >
        {#if editing}<ActionButton disabled={busy} onclick={cancelEdit}
            >{$messages("Cancel")}</ActionButton
          >{/if}
      </div>
    </form>
  </section>
</div>

<style>
  .git-credentials-layout {
    display: grid;
    align-items: start;
    gap: 24px;
    min-width: 0;
  }
  @container (width >= 52rem) {
    .git-credentials-layout {
      grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.15fr);
    }
  }
</style>
