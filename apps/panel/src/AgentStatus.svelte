<script lang="ts">
  import type { Snippet } from "svelte";
  import { messages } from "./i18n/language.js";
  import type { AgentDetail } from "../../server/src/panel/panel-contracts.js";
  import { ActionButton, Icon } from "./components/index.js";
  import { processLabels } from "./labels.js";
  import SettingsTile from "./settings/SettingsTile.svelte";
  let {
    agent,
    busy,
    action,
    refresh,
    children,
  }: {
    agent: AgentDetail;
    busy: boolean;
    action: (kind: "start") => Promise<void>;
    refresh: () => void;
    children?: Snippet;
  } = $props();
  let base = $derived(`/agents/${encodeURIComponent(agent.id)}`);
  let available = $derived(
    agent.hostState
      ? agent.hostState === "ready" || agent.hostState === "busy"
      : false,
  );
  let processMessage = $derived(
    agent.process?.state === "starting"
      ? $messages(
          "The Agent Host is starting. Wait for the operation to finish.",
        )
      : agent.process?.state === "stopping"
        ? $messages(
            "The Agent Host is stopping. Wait for the operation to finish.",
          )
        : available
          ? $messages("The Agent Host is available.")
          : agent.process?.state === "running"
            ? $messages(
                "The process is running, but its Host API is unavailable. Refresh status or restart the agent.",
              )
            : $messages(
                "The agent is saved. Start the Agent Host to make it available.",
              ),
  );
</script>

<h1 class="sr-only" tabindex="-1">{agent.name}</h1>
<ActionButton href={`${base}/channels`}>
  <Icon name="link" size={16} />{$messages("Manage channels")}
</ActionButton>
<div class="settings-bento" data-ui="agent-overview">
  <SettingsTile icon="server" span="full" headingId="agent-host-heading">
    {#snippet title()}{agent.process
        ? $messages(
            "Agent Host {0}.",
            $messages(processLabels[agent.process.state]).toLowerCase(),
          )
        : $messages("Agent Host unavailable.")}{/snippet}
    {#snippet description()}{processMessage}{/snippet}
    <dl>
      {#if agent.process}
        <dt>{$messages("Process")}</dt>
        <dd>{$messages(processLabels[agent.process.state])}</dd>
      {/if}
      {#if agent.hostState}
        <dt>{$messages("Host API")}</dt>
        <dd>
          {{
            ready: $messages("Available"),
            busy: $messages("Busy"),
            unavailable: $messages("Offline"),
          }[agent.hostState]}
        </dd>
      {/if}
      {#if agent.process}
        <dt>{$messages("After a Server restart")}</dt>
        <dd>
          {agent.process.desiredState === "running"
            ? $messages("Restore this agent’s Host")
            : $messages("Leave this agent stopped")}
        </dd>
      {/if}
      <dt>{$messages("Identifier")}</dt>
      <dd>{agent.id}</dd>
    </dl>
    <div class="button-row">
      {#if agent.process && agent.capabilities.process?.start}<ActionButton
          variant="primary"
          disabled={busy}
          onclick={() => action("start")}
          ><Icon name="play" size={16} />{busy
            ? $messages("Starting…")
            : $messages("Start agent")}</ActionButton
        >{/if}
      {#if agent.process && agent.capabilities.process?.stop}<ActionButton
          variant="danger"
          href={`${base}/process/stop`}
          ><Icon name="stop" size={16} />{$messages(
            "Stop agent…",
          )}</ActionButton
        >{/if}
      {#if agent.process && agent.capabilities.process?.restart}<ActionButton
          variant="warning"
          href={`${base}/process/restart`}
          ><Icon name="restart" size={16} />{$messages(
            "Restart agent…",
          )}</ActionButton
        >{/if}
      <ActionButton variant="info" onclick={refresh}
        ><Icon name="refresh" size={16} />{$messages(
          "Refresh status",
        )}</ActionButton
      >
    </div>
  </SettingsTile>
  {@render children?.()}
  {#if agent.capabilities.delete}
    <SettingsTile
      icon="alert"
      span="full"
      tone="danger"
      headingId="agent-danger-heading"
    >
      {#snippet title()}{$messages("Danger zone")}{/snippet}
      {#snippet description()}{$messages(
          "Deleting an agent stops its Host. Its data is kept unless you choose to delete it on the next page.",
        )}{/snippet}
      <ActionButton variant="danger" href={`${base}/delete`}
        ><Icon name="trash" size={16} />{$messages(
          "Delete agent…",
        )}</ActionButton
      >
    </SettingsTile>
  {/if}
</div>
