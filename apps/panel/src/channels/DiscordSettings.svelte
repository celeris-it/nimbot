<script lang="ts">
  import { messages } from "../i18n/language.js";
  import { tick, untrack } from "svelte";
  import {
    ActionButton,
    Icon,
    PasswordField,
    StatusBadge,
    TextField,
    type TabItem,
  } from "../components/index.js";
  import type { AgentDetail } from "../../../server/src/panel/panel-contracts.js";
  import type { ApiError } from "../api.js";
  import { discordConversationLabels } from "../labels.js";
  import ChannelHeading from "./ChannelHeading.svelte";
  import ChannelSheet from "./ChannelSheet.svelte";
  import SetupSteps from "./SetupSteps.svelte";
  let {
    agent,
    busy,
    action,
    refresh,
    syncAvatar,
  }: {
    agent: AgentDetail;
    busy: boolean;
    refresh: () => void;
    syncAvatar: () => Promise<void>;
    action: (
      kind: "save" | "remove" | "test",
      fields: Record<string, string>,
      handleSaveError?: (error: ApiError) => boolean,
    ) => Promise<boolean | undefined>;
  } = $props();
  let ownerId = $state(untrack(() => agent.discord?.connection?.ownerId ?? ""));
  let token = $state("");
  let tokenVisible = $state(false);
  let fieldError = $state<{ field: "owner" | "token"; error: ApiError }>();
  let requestId = $state("");
  let section: HTMLElement;
  type Tab = "overview" | "credentials" | "guide" | "danger";
  let tab = $state<Tab>("overview");
  const conversationTones = {
    connecting: "warning",
    ready: "good",
    reconnecting: "warning",
    failed: "danger",
    stopped: "neutral",
  } as const;
  const tabs: TabItem<Tab>[] = $derived([
    {
      id: "overview",
      label: $messages("Overview"),
      alert:
        !!agent.discord?.conversation &&
        (!agent.discord.conversation.ownerLinked ||
          agent.discord.conversation.state === "failed"),
    },
    { id: "credentials", label: $messages("Credentials") },
    { id: "guide", label: $messages("Setup guide") },
    { id: "danger", label: $messages("Danger zone"), danger: true },
  ]);
  let wasConnected = untrack(() => !!agent.discord?.connection);
  $effect.pre(() => {
    const connected = !!agent.discord?.connection;
    if (connected === wasConnected) return;
    wasConnected = connected;
    tab = "overview";
    if (
      document.activeElement === document.body ||
      section.contains(document.activeElement)
    ) {
      void tick().then(() =>
        document.getElementById("discord-connection")?.focus(),
      );
    }
  });
  async function testDelivery(newRequest: boolean) {
    if (busy) return;
    if (newRequest || !requestId) requestId = crypto.randomUUID();
    await action("test", { requestId });
  }
  let confirmation = $state("");
  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    fieldError = undefined;
    tokenVisible = false;
    const saved = await action("save", { ownerId, token }, (error) => {
      switch (error.code) {
        case "discord_owner_id_invalid":
          fieldError = { field: "owner", error };
          return true;
        case "discord_token_rejected":
          token = "";
        // Fall through to show the error next to the token field.
        case "discord_token_invalid":
        case "discord_bot_already_assigned":
          fieldError = { field: "token", error };
          return true;
        default:
          return false;
      }
    });
    tokenVisible = false;
    if (saved) {
      token = "";
      tab = "overview";
    }
    if (fieldError) {
      const { field } = fieldError;
      await tick();
      section.querySelector<HTMLInputElement>(`#discord-${field}`)?.focus();
    }
  }
  async function remove(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    await action("remove", { confirm: confirmation });
    confirmation = "";
  }
</script>

{#snippet troubleshooting()}
  <details>
    <summary class="cursor-pointer"
      >{$messages("Trouble opening a Discord DM?")}</summary
    >
    <p class="mt-2">
      {$messages("If you still can't open a DM, open your app's")}
      <strong>Installation</strong>
      {$messages("settings, enable")}
      <strong>Guild Install</strong>{$messages(", and select")}
      <strong>Discord Provided Link</strong>{$messages(". Add the")}
      <code>bot</code>
      {$messages("scope under")} <strong>Guild Install</strong>
      {$messages(
        "and use the install link to add the bot to a private server you manage. See",
      )}
      <a
        class="underline"
        href="https://docs.discord.com/developers/quick-start/getting-started#installing-your-app"
        target="_blank"
        rel="noopener noreferrer">{$messages("Discord's installation guide")}</a
      >
      {$messages("and check that your")}
      <a
        class="underline"
        href="https://support.discord.com/hc/en-us/articles/217916488-Blocking-Privacy-Settings"
        target="_blank"
        rel="noopener noreferrer">{$messages("Discord DM settings")}</a
      >
      {$messages("allow messages from members of that server.")}
    </p>
  </details>
{/snippet}

{#snippet credentials()}
  <form onsubmit={save} aria-busy={busy} aria-describedby="form-error">
    <label for="discord-owner">{$messages("Owner's Discord user ID")}</label>
    <p id="discord-owner-help">
      {$messages(
        "Copy the user ID from your personal Discord profile. Nimbot accepts DMs from this account only.",
      )}
      <a
        class="underline"
        href="https://support.discord.com/hc/en-us/articles/206346498-Where-can-I-find-my-User-Server-Message-ID"
        target="_blank"
        rel="noopener noreferrer"
        >{$messages("Discord's user ID instructions")}</a
      >.
    </p>
    <TextField
      id="discord-owner"
      name="ownerId"
      inputmode="numeric"
      pattern={"[1-9][0-9]{0,19}"}
      maxlength={20}
      required
      readonly={busy}
      bind:value={ownerId}
      aria-invalid={fieldError?.field === "owner" || undefined}
      aria-describedby={fieldError?.field === "owner"
        ? "discord-owner-error discord-owner-help"
        : "discord-owner-help"}
      oninput={() => {
        if (fieldError?.field === "owner") fieldError = undefined;
      }}
    />
    {#if fieldError?.field === "owner"}
      <p id="discord-owner-error" class="discord-field-error" role="alert">
        {fieldError.error.display($messages)}
      </p>
    {/if}
    <label for="discord-token">{$messages("Discord bot token")}</label>
    <PasswordField
      id="discord-token"
      name="token"
      autocomplete="off"
      maxlength={256}
      required
      readonly={busy}
      bind:value={token}
      bind:visible={tokenVisible}
      aria-invalid={fieldError?.field === "token" || undefined}
      aria-describedby={fieldError?.field === "token"
        ? "discord-token-error"
        : undefined}
      oninput={() => {
        if (fieldError?.field === "token") fieldError = undefined;
      }}
    />
    {#if fieldError?.field === "token"}
      <p id="discord-token-error" class="discord-field-error" role="alert">
        {fieldError.error.display($messages)}
      </p>
    {/if}
    <ActionButton variant="primary" type="submit" disabled={busy}
      ><Icon name="link" size={16} />{busy
        ? $messages("Saving…")
        : agent.discord?.connection
          ? $messages("Replace Discord connection")
          : $messages("Connect Discord")}</ActionButton
    >
  </form>
{/snippet}

{#snippet guide(complete: boolean)}
  {#snippet createBot()}
    <p>
      {$messages("Open the")}
      <a
        class="underline"
        href="https://discord.com/developers/applications"
        target="_blank"
        rel="noopener noreferrer">{$messages("Discord Developer Portal")}</a
      >{$messages(", choose")} <strong>New Application</strong>{$messages(
        ", then open",
      )}
      <strong>{$messages("Bot")}</strong>
      {$messages("and select")} <strong>Reset Token</strong>{$messages(
        ". Copy the bot token and leave privileged intents off.",
      )}
    </p>
  {/snippet}
  {#snippet copyUserId()}
    <p>
      {$messages("Enable Developer Mode in Discord and choose")}
      <strong>Copy User ID</strong>
      {$messages("from your personal profile.")}
    </p>
  {/snippet}
  {#snippet installApp()}
    <p>
      {$messages("In your app's")} <strong>Installation</strong>
      {$messages("settings, enable")}
      <strong>User Install</strong>
      {$messages("and select")}
      <strong>Discord Provided Link</strong>{$messages(". Under")}
      <strong>Default Install Settings</strong>{$messages(", add the")}
      <code class="wrap-anywhere">applications.commands</code>
      {$messages("scope to")} <strong>User Install</strong>{$messages(
        ". Open the install link as the owner and choose",
      )} <strong>Add to my apps</strong>{$messages(
        ". This lets you open a DM without a shared server. See",
      )}
      <a
        class="underline"
        href="https://docs.discord.com/developers/quick-start/getting-started#install-to-user-account"
        target="_blank"
        rel="noopener noreferrer"
        >{$messages("Discord's account installation guide")}</a
      >.
    </p>
  {/snippet}
  <SetupSteps
    id={complete ? "discord-guide" : "discord-setup"}
    {complete}
    label={$messages("Set up a Discord bot")}
    steps={[
      { title: $messages("Create a bot and copy its token"), body: createBot },
      { title: $messages("Copy your Discord user ID"), body: copyUserId },
      {
        title: $messages("Install the app on your Discord account"),
        body: installApp,
      },
    ]}
  />
{/snippet}

<ChannelHeading
  id="discord-connection"
  brand="discord"
  title={$messages("Discord connection")}
  {busy}
  {refresh}
  {syncAvatar}
/>
<section
  bind:this={section}
  data-ui="agent-channels"
  aria-label={$messages("Discord connection")}
>
  {#if agent.discord?.connection}
    {@const connection = agent.discord.connection}
    {@const conversation = agent.discord.conversation}
    <ChannelSheet
      brand="discord"
      title={connection.botUsername}
      headingId="discord-bot"
      {tabs}
      bind:selected={tab}
    >
      {#snippet meta()}
        {#if conversation}
          <StatusBadge
            tone={conversationTones[conversation.state]}
            label={$messages(discordConversationLabels[conversation.state])}
          />
        {/if}
      {/snippet}
      {#snippet panel(id)}
        {#if id === "overview"}
          <dl data-ui="channel-ledger">
            <div>
              <dt>{$messages("Discord owner")}</dt>
              <dd data-ui="channel-identifier" title={connection.ownerId}>
                {connection.ownerId}
              </dd>
            </div>
            {#if conversation}
              <div>
                <dt>{$messages("Owner DM")}</dt>
                <dd>
                  <StatusBadge
                    tone={conversation.ownerLinked ? "good" : "warning"}
                    label={conversation.ownerLinked
                      ? $messages("Linked")
                      : $messages("Waiting for a reply")}
                  />
                </dd>
              </div>
            {/if}
          </dl>
          {#if conversation && !conversation.ownerLinked}
            <p data-ui="channel-callout">
              <Icon name="alert" size={18} /><span
                >{$messages("Select")}
                <strong>{$messages("Send Discord test")}</strong>{$messages(
                  ", then reply to the bot in Discord from the owner's account to link the DM.",
                )}</span
              >
            </p>
          {/if}
          <div class="button-row">
            <ActionButton
              variant="primary"
              disabled={busy}
              onclick={() => testDelivery(true)}
              ><Icon name="send" size={16} />{$messages(
                "Send Discord test",
              )}</ActionButton
            >
            {#if requestId}
              <ActionButton disabled={busy} onclick={() => testDelivery(false)}
                ><Icon name="refresh" size={16} />{$messages(
                  "Check last test status",
                )}</ActionButton
              >
            {/if}
          </div>
          {#if requestId}
            <p class="text-muted">
              {$messages(
                "Check the last status before sending another test if delivery is uncertain.",
              )}
            </p>
          {/if}
          {@render troubleshooting()}
        {:else if id === "credentials"}
          <h3>{$messages("Change Discord credentials")}</h3>
          {@render credentials()}
        {:else if id === "guide"}
          {@render guide(true)}
        {:else}
          <h3>{$messages("Disconnect Discord")}</h3>
          <p class="text-muted">
            {$messages(
              "Disconnecting Discord keeps the agent and its files. The bot remains in Discord.",
            )}
          </p>
          <form
            onsubmit={remove}
            aria-busy={busy}
            aria-describedby="form-error"
          >
            <label for="discord-confirm"
              >{$messages("Type")}
              {agent.id}
              {$messages("to confirm removal")}</label
            >
            <TextField
              id="discord-confirm"
              name="confirm"
              autocomplete="off"
              required
              bind:value={confirmation}
            />
            <ActionButton
              variant="danger"
              type="submit"
              disabled={busy || confirmation !== agent.id}
              ><Icon name="trash" size={16} />{$messages(
                "Remove Discord connection",
              )}</ActionButton
            >
          </form>
        {/if}
      {/snippet}
    </ChannelSheet>
  {:else}
    <ChannelSheet
      brand="discord"
      title={$messages("Set up a Discord bot")}
      headingId="discord-setup-heading"
    >
      {#snippet meta()}
        <span>{$messages("Discord is not configured.")}</span>
        <span
          >{$messages(
            "You'll need a bot token and your personal Discord user ID.",
          )}</span
        >
      {/snippet}
      <div data-ui="channel-setup">
        {@render guide(false)}
        <section aria-labelledby="discord-connect-heading">
          <h3 id="discord-connect-heading">{$messages("Connect Discord")}</h3>
          {@render credentials()}
          {@render troubleshooting()}
        </section>
      </div>
    </ChannelSheet>
  {/if}
</section>

<style>
  .discord-field-error {
    color: var(--color-error);
  }
</style>
