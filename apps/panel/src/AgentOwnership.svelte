<script lang="ts">
  import type {
    AgentDetail,
    PanelUsers,
  } from "../../server/src/panel/panel-contracts.js";
  import { onMount, tick } from "svelte";
  import { ApiError, post, request } from "./api.js";
  import { messages } from "./i18n/language.js";
  import { ActionButton, Select, Switch } from "./components/index.js";
  import SettingsTile from "./settings/SettingsTile.svelte";

  let {
    agent,
    refresh,
    expireSession,
  }: {
    agent: AgentDetail;
    refresh: () => void;
    expireSession: () => void;
  } = $props();
  let users = $state<PanelUsers["users"]>();
  let owner = $state("");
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
  onMount(() => {
    owner = agent.owner?.userId ?? "";
    if (agent.capabilities.manageOwner)
      void request<PanelUsers>("/api/users")
        .then((data) => {
          users = data.users.filter((user) => user.disabledAt === null);
        })
        .catch(() => {
          users = undefined;
        });
  });
  async function run(path: string, fields: Record<string, string>) {
    if (busy) return;
    busy = true;
    failure = undefined;
    try {
      await post(`/api/agents/${encodeURIComponent(agent.id)}/${path}`, fields);
      refresh();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401)
        return expireSession();
      failure = cause;
      await tick();
      document.getElementById("ownership-error")?.focus();
    } finally {
      busy = false;
    }
  }
</script>

<SettingsTile icon="shield" headingId="agent-ownership" span="half">
  {#snippet title()}{$messages("Ownership")}{/snippet}
  {#snippet description()}{$messages(
      "The owner manages this agent in the panel. Administrators manage every agent.",
    )}{/snippet}
  <p>
    {$messages("Owner")}:
    <strong
      >{agent.owner
        ? (agent.owner.username ?? agent.owner.userId)
        : $messages("No owner (administrators only)")}</strong
    >
  </p>
  {#if agent.createdBy}
    <p>
      {$messages("Created by agent")}:
      {#if agent.createdBy.name}<a
          href={`/agents/${encodeURIComponent(agent.createdBy.id)}/setup`}
          >{agent.createdBy.name}</a
        >{:else}<code>{agent.createdBy.id}</code>{/if}
    </p>
  {/if}
  {#if error}<p id="ownership-error" role="alert" tabindex="-1">{error}</p>{/if}
  {#if agent.capabilities.manageOwner && users}
    <form
      onsubmit={(event) => {
        event.preventDefault();
        if (owner) void run("owner", { ownerUserId: owner });
      }}
      aria-busy={busy}
      aria-describedby="ownership-error"
    >
      <label>
        {$messages("Assign owner")}
        <Select bind:value={owner} required disabled={busy}>
          <option value="" disabled>{$messages("Choose a user")}</option>
          {#each users as user (user.id)}
            <option value={user.id}>{user.username}</option>
          {/each}
        </Select>
      </label>
      <ActionButton
        type="submit"
        variant="primary"
        disabled={busy || !owner || owner === agent.owner?.userId}
        >{$messages("Save owner")}</ActionButton
      >
    </form>
  {/if}
  {#if agent.capabilities.managePermissions}
    <Switch
      checked={agent.canCreateAgents ?? false}
      disabled={busy}
      aria-describedby="create-agents-help"
      onchange={(event) =>
        run("permissions", {
          canCreateAgents: String(event.currentTarget.checked),
        })}>{$messages("Can create agents")}</Switch
    >
    <p id="create-agents-help" data-ui="muted">
      {$messages(
        "Adds an agent creation tool to this agent's chats. The owner approves each creation, and new agents start without Telegram, Discord or WhatsApp. Created agents belong to this agent's owner and can't create agents themselves.",
      )}
    </p>
  {:else if agent.canCreateAgents}
    <p>{$messages("This agent can create agents.")}</p>
  {/if}
</SettingsTile>
