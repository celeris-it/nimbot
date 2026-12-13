<script lang="ts">
  import { messages } from "../i18n/language.js";
  import type { AgentDetail } from "../../../server/src/panel/panel-contracts.js";
  import {
    ActionButton,
    Icon,
    PasswordField,
    StatusBadge,
    TextField,
    type TabItem,
  } from "../components/index.js";
  import ChannelHeading from "./ChannelHeading.svelte";
  import ChannelSheet from "./ChannelSheet.svelte";
  import SetupSteps from "./SetupSteps.svelte";
  import {
    botLabel,
    failureLabels,
    botAccessLabels,
    ownerLabels,
  } from "../labels.js";

  let {
    agent,
    busy,
    refresh,
    connectTelegram,
    syncAvatar,
  }: {
    agent: AgentDetail;
    busy: boolean;
    refresh: () => void;
    syncAvatar: () => Promise<void>;
    connectTelegram: (fields: Record<string, string>) => Promise<void>;
  } = $props();
  let base = $derived(`/agents/${encodeURIComponent(agent.id)}`);
  let telegramOwner = $state("");
  let telegramToken = $state("");
  type Tab = "overview" | "credentials" | "guide";
  let tab = $state<Tab>("overview");
  const connectionTones = {
    not_started: "neutral",
    connecting: "warning",
    polling: "good",
    blocked: "danger",
    failed: "danger",
    stopped: "neutral",
  } as const;
  const tabs: TabItem<Tab>[] = $derived([
    {
      id: "overview",
      label: $messages("Overview"),
      alert:
        !!agent.botConnection?.failure ||
        agent.setupAccess?.owner === "pending",
    },
    ...(agent.capabilities.replaceToken
      ? [{ id: "credentials" as const, label: $messages("Credentials") }]
      : []),
    { id: "guide", label: $messages("Setup guide") },
  ]);
  async function submitTelegram(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    const fields = { ownerId: telegramOwner, token: telegramToken };
    telegramToken = "";
    await connectTelegram(fields);
  }
</script>

{#snippet guide(complete: boolean)}
  {#snippet createBot()}
    <p>
      {$messages("Open")}
      <a
        class="underline"
        href="https://t.me/BotFather"
        target="_blank"
        rel="noopener noreferrer">@BotFather</a
      >{$messages(", send")} <code>/newbot</code>{$messages(
        ", and choose a username ending in",
      )}
      <code>bot</code>{$messages(". Copy the bot token.")}
    </p>
  {/snippet}
  {#snippet findOwner()}
    <p>
      {$messages(
        "Copy your personal account's numeric Telegram user ID. You can use",
      )}
      <a
        class="underline"
        href="https://t.me/userinfobot"
        target="_blank"
        rel="noopener noreferrer">@userinfobot</a
      >{$messages(
        ", a third-party bot, to find it. Paste the bot token only into Nimbot.",
      )}
    </p>
  {/snippet}
  {#snippet linkChat()}
    <p>
      {$messages("Enter both values and select")}
      <strong>{$messages("Connect Telegram")}</strong>{$messages(
        ". Open your new bot in Telegram and send it a private message from the configured owner account to link the chat.",
      )}
    </p>
  {/snippet}
  <SetupSteps
    id={complete ? "telegram-guide" : "telegram-setup"}
    {complete}
    label={$messages("Set up a Telegram bot")}
    steps={[
      { title: $messages("Create the bot"), body: createBot },
      { title: $messages("Find your Telegram user ID"), body: findOwner },
      { title: $messages("Connect and link the chat"), body: linkChat },
    ]}
  />
{/snippet}

<ChannelHeading
  id="telegram-connection"
  brand="telegram"
  title={$messages("Telegram connection")}
  {busy}
  {refresh}
  {syncAvatar}
/>
<section data-ui="agent-channels" aria-label={$messages("Telegram connection")}>
  {#if agent.capabilities.connectTelegram}
    <ChannelSheet
      brand="telegram"
      title={$messages("Set up a Telegram bot")}
      headingId="telegram-setup-heading"
    >
      {#snippet meta()}
        <span
          >{$messages(
            "You'll need a bot token from BotFather and your numeric Telegram user ID.",
          )}</span
        >
      {/snippet}
      <div data-ui="channel-setup">
        {@render guide(false)}
        <section aria-labelledby="telegram-connect-heading">
          <h3 id="telegram-connect-heading">
            {$messages("Connect Telegram")}
          </h3>
          <form
            onsubmit={submitTelegram}
            aria-describedby="form-error"
            aria-busy={busy}
          >
            <label for="telegram-owner"
              >{$messages("Owner's Telegram ID")}</label
            >
            <TextField
              id="telegram-owner"
              inputmode="numeric"
              pattern="[1-9][0-9]*"
              required
              bind:value={telegramOwner}
            />
            <label for="telegram-token">{$messages("Telegram bot token")}</label
            >
            <PasswordField
              id="telegram-token"
              maxlength={256}
              autocomplete="off"
              required
              bind:value={telegramToken}
            />
            <ActionButton variant="primary" type="submit" disabled={busy}
              ><Icon name="link" size={16} />{busy
                ? $messages("Saving…")
                : $messages("Connect Telegram")}</ActionButton
            >
          </form>
        </section>
      </div>
    </ChannelSheet>
  {:else if agent.botUsername}
    <ChannelSheet
      brand="telegram"
      title={`@${agent.botUsername}`}
      headingId="telegram-bot"
      {tabs}
      bind:selected={tab}
    >
      {#snippet meta()}
        <StatusBadge
          tone={agent.botConnection
            ? connectionTones[agent.botConnection.status]
            : "neutral"}
          label={botLabel($messages, agent)}
        />
      {/snippet}
      {#snippet panel(id)}
        {#if id === "overview"}
          {#if agent.setupAccess}
            <dl data-ui="channel-ledger">
              <div>
                <dt>{$messages("Bot link")}</dt>
                <dd>
                  <StatusBadge
                    tone={agent.setupAccess.bot === "linked"
                      ? "good"
                      : "warning"}
                    label={$messages(botAccessLabels[agent.setupAccess.bot])}
                  />
                </dd>
              </div>
              <div>
                <dt>{$messages("Owner verification")}</dt>
                <dd>
                  <StatusBadge
                    tone={agent.setupAccess.owner === "verified"
                      ? "good"
                      : "warning"}
                    label={$messages(ownerLabels[agent.setupAccess.owner])}
                  />
                </dd>
              </div>
            </dl>
          {/if}
          {#if agent.botConnection?.failure}
            <p data-ui="channel-callout">
              <Icon name="alert" size={18} /><span
                >{$messages(failureLabels[agent.botConnection.failure])}</span
              >
            </p>
          {/if}
          {#if agent.botConnection?.status === "polling" && agent.setupAccess?.owner === "pending"}
            <p data-ui="channel-callout">
              <Icon name="alert" size={18} /><span
                >{$messages(
                  "Send the bot a private message from the configured owner's account to link the chat.",
                )}</span
              >
            </p>
          {/if}
          <div class="button-row">
            <ActionButton
              variant="primary"
              href={`https://t.me/${agent.botUsername}`}
              icon="arrow"
            >
              {$messages("Open chat in Telegram")}
            </ActionButton>
          </div>
        {:else if id === "credentials"}
          <h3>{$messages("Replace bot token")}</h3>
          <p class="text-muted">
            {$messages(
              "Only a new token for the same bot, created in BotFather, is accepted. Restart this agent after saving to reconnect its bot.",
            )}
          </p>
          <ActionButton href={`${base}/token`}
            ><Icon name="key" size={16} />{$messages(
              "Replace bot token",
            )}</ActionButton
          >
        {:else}
          {@render guide(true)}
        {/if}
      {/snippet}
    </ChannelSheet>
  {:else}
    <ChannelSheet
      brand="telegram"
      title={$messages("Telegram is unavailable.")}
      headingId="telegram-off-heading"
    />
  {/if}
</section>
