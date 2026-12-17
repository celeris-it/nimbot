<script lang="ts">
  import type { PanelRole } from "../../server/src/panel/panel-contracts.js";
  import { onMount, tick } from "svelte";
  import { messages } from "./i18n/language.js";
  import { ApiError, post, request } from "./api.js";
  import {
    ActionButton,
    PasswordField,
    TextField,
  } from "./components/index.js";
  import LanguageSelect from "./components/LanguageSelect.svelte";
  let { token, done }: { token: string; done: () => void } = $props();
  let role = $state<PanelRole | null>();
  let username = $state("");
  let password = $state("");
  let confirmation = $state("");
  let busy = $state(false);
  let failure = $state<unknown>();
  const error = $derived(
    failure instanceof ApiError
      ? failure.display($messages)
      : failure
        ? $messages(
            "The result could not be confirmed. Refresh the status before retrying.",
          )
        : "",
  );
  async function refresh() {
    failure = undefined;
    if (!token) {
      role = null;
      return;
    }
    try {
      role = (
        await request<{ role: PanelRole }>(
          `/api/invitations/status?token=${encodeURIComponent(token)}`,
        )
      ).role;
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 404) role = null;
      else failure = cause;
    }
  }
  onMount(() => {
    void refresh();
  });
  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    busy = true;
    failure = undefined;
    try {
      await post("/api/invitations/accept", {
        token,
        username: username.trim(),
        password,
        confirmation,
      });
      password = "";
      confirmation = "";
      done();
    } catch (cause) {
      failure = cause;
      if (cause instanceof ApiError && cause.code === "invalid_invitation")
        role = null;
      await tick();
      document.getElementById("form-error")?.focus();
    } finally {
      busy = false;
    }
  }
</script>

<section data-ui="sign-in" aria-label={$messages("Create your account")}>
  <small>{$messages("ADMINISTRATION")}</small>
  <h1 tabindex="-1">{$messages("Create your account")}</h1>
  <div data-ui="sign-in-language">
    <label for="invite-language">{$messages("Language")}</label>
    <LanguageSelect id="invite-language" />
  </div>
  <p id="form-error" role="alert" tabindex="-1">{error}</p>
  {#if role === undefined}
    <p role="status">{$messages("Loading…")}</p>
    {#if failure}<ActionButton onclick={refresh}
        >{$messages("Retry")}</ActionButton
      >{/if}
  {:else if role === null}
    <p>
      {$messages(
        "This invitation is invalid, expired or already used. Ask an administrator for a new link.",
      )}
    </p>
    <ActionButton href="/login"
      >{$messages("Sign in to the panel")}</ActionButton
    >
  {:else}
    <p>
      {role === "admin"
        ? $messages(
            "You were invited as an administrator. You'll manage every agent, the users and the installation settings.",
          )
        : $messages(
            "You were invited as a member. You'll manage the agents you create or that an administrator assigns to you.",
          )}
    </p>
    <div class="card">
      <form onsubmit={save} aria-describedby="form-error" aria-busy={busy}>
        <label for="invite-username">{$messages("Username")}</label>
        <TextField
          id="invite-username"
          name="username"
          autocomplete="username"
          required
          minlength={3}
          maxlength={64}
          pattern={"[A-Za-z0-9][A-Za-z0-9._@\\-]{2,63}"}
          spellcheck="false"
          bind:value={username}
          aria-describedby="invite-username-help form-error"
        />
        <p id="invite-username-help">
          {$messages(
            "3–64 characters: letters, numbers, dots, dashes, underscores or @.",
          )}
        </p>
        <label for="invite-password">{$messages("Password")}</label>
        <PasswordField
          id="invite-password"
          name="password"
          autocomplete="new-password"
          required
          minlength={8}
          maxlength={256}
          bind:value={password}
          aria-describedby="invite-help form-error"
          aria-invalid={error ? "true" : undefined}
        />
        <p id="invite-help">
          {$messages(
            "Use 8–256 characters. You can paste a password from your password manager.",
          )}
        </p>
        <label for="invite-confirmation">{$messages("Confirm password")}</label>
        <PasswordField
          id="invite-confirmation"
          name="confirmation"
          autocomplete="new-password"
          required
          minlength={8}
          maxlength={256}
          bind:value={confirmation}
          aria-describedby="form-error"
          aria-invalid={error ? "true" : undefined}
        />
        <ActionButton variant="primary" type="submit" disabled={busy}>
          {busy
            ? $messages("Saving…")
            : $messages("Create account and open panel")}
        </ActionButton>
      </form>
    </div>
  {/if}
</section>
