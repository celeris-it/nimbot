<script lang="ts">
  import type {
    PanelInvitationCreated,
    PanelRole,
    PanelUsers,
  } from "../../server/src/panel/panel-contracts.js";
  import { onMount, tick } from "svelte";
  import { ApiError, post, request } from "./api.js";
  import { formattingLocale, messages } from "./i18n/language.js";
  import {
    ActionButton,
    Icon,
    PageHeader,
    PasswordField,
    Select,
    StatusBadge,
  } from "./components/index.js";
  import SettingsTile from "./settings/SettingsTile.svelte";

  let {
    currentUserId,
    expireSession,
  }: { currentUserId: string; expireSession: () => void } = $props();

  let data = $state<PanelUsers>();
  let loadFailed = $state(false);
  let busy = $state(false);
  let failure = $state<unknown>();
  let notice = $state<() => string>();
  let invitationRole = $state<PanelRole>("member");
  let created = $state<PanelInvitationCreated>();
  let resetting = $state<string>();
  let resetPassword = $state("");
  let resetConfirmation = $state("");
  const error = $derived(
    failure instanceof ApiError
      ? failure.display($messages)
      : failure
        ? $messages(
            "The result could not be confirmed. Refresh the status before retrying.",
          )
        : "",
  );
  const roleLabel = $derived<Record<PanelRole, string>>({
    admin: $messages("Administrator"),
    member: $messages("Member"),
  });
  const statusLabel = $derived({
    pending: $messages("Pending"),
    used: $messages("Used"),
    revoked: $messages("Revoked"),
    expired: $messages("Expired"),
  });
  const date = (value: number) =>
    new Date(value).toLocaleString($formattingLocale, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  const username = (id: string | null) =>
    data?.users.find((user) => user.id === id)?.username ?? "—";

  async function load() {
    try {
      data = await request<PanelUsers>("/api/users");
      loadFailed = false;
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401)
        return expireSession();
      loadFailed = true;
    }
  }
  onMount(() => {
    void load();
  });

  async function run(action: () => Promise<unknown>, done?: () => string) {
    if (busy) return false;
    busy = true;
    failure = undefined;
    notice = undefined;
    try {
      await action();
      notice = done;
      await load();
      return true;
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        expireSession();
        return false;
      }
      failure = cause;
      await tick();
      document.getElementById("users-error")?.focus();
      return false;
    } finally {
      busy = false;
    }
  }

  async function invite(event: SubmitEvent) {
    event.preventDefault();
    await run(async () => {
      created = await post<PanelInvitationCreated>("/api/invitations", {
        role: invitationRole,
      });
    });
  }
  async function copyLink() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.link);
      notice = () => $messages("Invitation link copied.");
    } catch {
      notice = () => $messages("Copy the link manually.");
    }
  }
  async function reset(event: SubmitEvent, id: string) {
    event.preventDefault();
    const fields = {
      password: resetPassword,
      confirmation: resetConfirmation,
    };
    if (
      await run(
        () => post(`/api/users/${encodeURIComponent(id)}/password`, fields),
        () => $messages("Password reset. That user's sessions have ended."),
      )
    ) {
      resetting = undefined;
      resetPassword = "";
      resetConfirmation = "";
    }
  }
</script>

<PageHeader
  title={$messages("Users")}
  lead={$messages(
    "Members see and manage only the agents they own. Administrators manage every agent, the users and the installation settings.",
  )}
/>
<p data-ui="muted">
  <Icon name="info" size={16} />
  {$messages(
    "This is not isolation. Agents with terminal access can read other users' agents and installation secrets. Use separate installations for people who must not share data.",
  )}
</p>
{#if error}<p id="users-error" role="alert" tabindex="-1">{error}</p>{/if}
<p role="status">{notice?.() ?? ""}</p>
{#if !data}
  {#if loadFailed}
    <p role="status">{$messages("Users unavailable.")}</p>
    <ActionButton onclick={() => load()}
      ><Icon name="refresh" size={16} />{$messages(
        "Retry loading users",
      )}</ActionButton
    >
  {:else}<p role="status">{$messages("Loading…")}</p>{/if}
{:else}
  <div class="settings-bento">
    <SettingsTile icon="shield" headingId="users-accounts" span="full">
      {#snippet title()}{$messages("Accounts")}{/snippet}
      <ul data-ui="users-list">
        {#each data.users as user (user.id)}
          <li>
            <strong>{user.username}</strong>
            {#if user.id === currentUserId}<span data-ui="muted"
                >{$messages("(you)")}</span
              >{/if}
            <StatusBadge
              tone={user.disabledAt === null ? "good" : "neutral"}
              label={user.disabledAt === null
                ? roleLabel[user.role]
                : $messages("Disabled")}
            />
            <label>
              <span class="sr-only"
                >{$messages("Role for {0}", user.username)}</span
              >
              <Select
                value={user.role}
                disabled={busy}
                onchange={(event) => {
                  const role = (event.currentTarget as HTMLSelectElement).value;
                  void run(
                    () =>
                      post(`/api/users/${encodeURIComponent(user.id)}`, {
                        role,
                      }),
                    () => $messages("Role saved."),
                  );
                }}
              >
                <option value="member">{roleLabel.member}</option>
                <option value="admin">{roleLabel.admin}</option>
              </Select>
            </label>
            <ActionButton
              disabled={busy}
              onclick={() =>
                run(
                  () =>
                    post(`/api/users/${encodeURIComponent(user.id)}`, {
                      disabled: user.disabledAt === null ? "true" : "false",
                    }),
                  () =>
                    user.disabledAt === null
                      ? $messages("User disabled. Their sessions have ended.")
                      : $messages("User enabled."),
                )}
              >{user.disabledAt === null
                ? $messages("Disable")
                : $messages("Enable")}</ActionButton
            >
            <ActionButton
              disabled={busy}
              aria-expanded={resetting === user.id}
              onclick={() => {
                resetting = resetting === user.id ? undefined : user.id;
                resetPassword = "";
                resetConfirmation = "";
              }}>{$messages("Reset password")}</ActionButton
            >
            {#if resetting === user.id}
              <form
                onsubmit={(event) => reset(event, user.id)}
                aria-describedby="users-error"
                aria-busy={busy}
              >
                <label for={`reset-${user.id}`}
                  >{$messages("New password for {0}", user.username)}</label
                >
                <PasswordField
                  id={`reset-${user.id}`}
                  autocomplete="new-password"
                  required
                  minlength={8}
                  maxlength={256}
                  bind:value={resetPassword}
                />
                <label for={`reset-confirm-${user.id}`}
                  >{$messages("Confirm password")}</label
                >
                <PasswordField
                  id={`reset-confirm-${user.id}`}
                  autocomplete="new-password"
                  required
                  minlength={8}
                  maxlength={256}
                  bind:value={resetConfirmation}
                />
                <ActionButton type="submit" variant="primary" disabled={busy}
                  >{$messages("Save password")}</ActionButton
                >
              </form>
            {/if}
          </li>
        {/each}
      </ul>
    </SettingsTile>
    <SettingsTile icon="link" headingId="users-invitations" span="full">
      {#snippet title()}{$messages("Invitations")}{/snippet}
      {#snippet description()}{$messages(
          "An invitation link works once and expires after 7 days. The invited person chooses their own username and password.",
        )}{/snippet}
      <form onsubmit={invite} aria-describedby="users-error" aria-busy={busy}>
        <label>
          {$messages("Role")}
          <Select bind:value={invitationRole} disabled={busy}>
            <option value="member">{roleLabel.member}</option>
            <option value="admin">{roleLabel.admin}</option>
          </Select>
        </label>
        <ActionButton type="submit" variant="primary" disabled={busy}
          ><Icon name="plus" size={16} />{$messages(
            "Create invitation link",
          )}</ActionButton
        >
      </form>
      {#if created}
        <div data-ui="invitation-link">
          <p>
            {$messages(
              "Copy this link now. It won't be shown again. Anyone with the link can create an account.",
            )}
          </p>
          <code>{created.link}</code>
          <ActionButton onclick={copyLink}
            ><Icon name="copy" size={16} />{$messages(
              "Copy link",
            )}</ActionButton
          >
        </div>
      {/if}
      {#if data.invitations.length}
        <ul data-ui="invitation-list">
          {#each data.invitations as invitation (invitation.id)}
            <li>
              <StatusBadge
                tone={invitation.status === "pending" ? "good" : "neutral"}
                label={statusLabel[invitation.status]}
              />
              {roleLabel[invitation.role]}
              <span data-ui="muted"
                >{$messages(
                  "Created {0} by {1}",
                  date(invitation.createdAt),
                  username(invitation.createdBy),
                )}{#if invitation.status === "used"}
                  · {$messages("Used by {0}", username(invitation.usedBy))}
                {:else if invitation.status === "pending"}
                  · {$messages("Expires {0}", date(invitation.expiresAt))}
                {/if}</span
              >
              {#if invitation.status === "pending"}
                <ActionButton
                  disabled={busy}
                  onclick={() =>
                    run(
                      () =>
                        post(
                          `/api/invitations/${encodeURIComponent(invitation.id)}/revoke`,
                          {},
                        ),
                      () => $messages("Invitation revoked."),
                    )}>{$messages("Revoke")}</ActionButton
                >
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </SettingsTile>
  </div>
{/if}
