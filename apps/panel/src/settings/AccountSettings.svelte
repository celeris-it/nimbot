<script lang="ts">
  import type { PanelSessionUser } from "../../../server/src/panel/panel-contracts.js";
  import { tick } from "svelte";
  import { ApiError, post } from "../api.js";
  import { messages } from "../i18n/language.js";
  import { ActionButton, PasswordField } from "../components/index.js";
  import SettingsTile from "./SettingsTile.svelte";

  let {
    user,
    expireSession,
  }: { user: PanelSessionUser; expireSession: () => void } = $props();
  let currentPassword = $state("");
  let password = $state("");
  let confirmation = $state("");
  let busy = $state(false);
  let failure = $state<unknown>();
  let saved = $state(false);
  const error = $derived(
    failure instanceof ApiError
      ? failure.display($messages)
      : failure
        ? $messages(
            "The result could not be confirmed. Refresh the status before retrying.",
          )
        : "",
  );
  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    busy = true;
    failure = undefined;
    saved = false;
    try {
      await post("/api/account/password", {
        currentPassword,
        password,
        confirmation,
      });
      currentPassword = "";
      password = "";
      confirmation = "";
      saved = true;
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401)
        return expireSession();
      failure = cause;
      await tick();
      document.getElementById("account-password-error")?.focus();
    } finally {
      busy = false;
    }
  }
</script>

<SettingsTile
  icon="key"
  span="full"
  headingId="account-heading"
  descriptionId="account-help"
>
  {#snippet title()}{$messages("Your account")}{/snippet}
  {#snippet description()}{$messages(
      "Signed in as {0} ({1}). Changing your password signs out your other browsers.",
      user.username,
      user.role === "admin" ? $messages("Administrator") : $messages("Member"),
    )}{/snippet}
  <form
    id="account-password"
    onsubmit={save}
    aria-busy={busy}
    aria-describedby="account-password-error"
  >
    <label for="account-current-password">{$messages("Current password")}</label
    >
    <PasswordField
      id="account-current-password"
      autocomplete="current-password"
      required
      maxlength={256}
      bind:value={currentPassword}
    />
    <label for="account-new-password">{$messages("New password")}</label>
    <PasswordField
      id="account-new-password"
      autocomplete="new-password"
      required
      minlength={8}
      maxlength={256}
      bind:value={password}
    />
    <label for="account-confirm-password">{$messages("Confirm password")}</label
    >
    <PasswordField
      id="account-confirm-password"
      autocomplete="new-password"
      required
      minlength={8}
      maxlength={256}
      bind:value={confirmation}
    />
    <ActionButton type="submit" variant="primary" disabled={busy}
      >{busy
        ? $messages("Saving…")
        : $messages("Change password")}</ActionButton
    >
    {#if error}<p id="account-password-error" role="alert" tabindex="-1">
        {error}
      </p>{/if}
    <p role="status">{saved ? $messages("Password changed.") : ""}</p>
  </form>
</SettingsTile>
