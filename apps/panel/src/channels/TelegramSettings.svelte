<script lang="ts">
  import { messages } from "../i18n/language.js";
  import type { AgentDetail } from "../../../server/src/panel/panel-contracts.js";
  import {
    ActionButton,
    Icon,
    PasswordField,
    TextField,
  } from "../components/index.js";
  import SettingsTile from "../settings/SettingsTile.svelte";
  import ChannelHeading from "./ChannelHeading.svelte";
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
  async function submitTelegram(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    const fields = { ownerId: telegramOwner, token: telegramToken };
    telegramToken = "";
    await connectTelegram(fields);
  }
</script>

<ChannelHeading
  id="telegram-connection"
  brand="telegram"
  title={$messages("Telegram connection")}
  {busy}
  {refresh}
  {syncAvatar}
/>
<section
  class="settings-bento"
  data-ui="agent-channels"
  aria-label={$messages("Telegram connection")}
>
  {#if agent.capabilities.connectTelegram}
    <SettingsTile icon="info" span="wide" headingId="telegram-setup-heading">
      {#snippet title()}{$messages("Set up a Telegram bot")}{/snippet}
      <ol class="list-decimal space-y-2 ps-5">
        <li>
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
        </li>
        <li>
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
        </li>
        <li>
          {$messages("Enter both values and select")}
          <strong>{$messages("Connect Telegram")}</strong>{$messages(
            ". Open your new bot in Telegram and send it a private message from the configured owner account to link the chat.",
          )}
        </li>
      </ol>
    </SettingsTile>
    <SettingsTile
      icon="link"
      span="narrow"
      headingId="telegram-connect-heading"
    >
      {#snippet title()}{$messages("Connect Telegram")}{/snippet}
      <form
        onsubmit={submitTelegram}
        aria-describedby="form-error"
        aria-busy={busy}
      >
        <label for="telegram-owner">{$messages("Owner's Telegram ID")}</label>
        <TextField
          id="telegram-owner"
          inputmode="numeric"
          pattern="[1-9][0-9]*"
          required
          bind:value={telegramOwner}
        />
        <label for="telegram-token">{$messages("Telegram bot token")}</label>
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
    </SettingsTile>
  {:else if agent.botUsername}
    <SettingsTile
      icon="telegram"
      span={agent.capabilities.replaceToken ? "wide" : "full"}
      headingId="telegram-bot-heading"
    >
      {#snippet title()}@{agent.botUsername}{/snippet}
      <dl>
        <dt>{$messages("Connection")}</dt>
        <dd>{botLabel($messages, agent)}</dd>
        {#if agent.setupAccess}
          <dt>{$messages("Bot link")}</dt>
          <dd>{$messages(botAccessLabels[agent.setupAccess.bot])}</dd>
          <dt>{$messages("Owner verification")}</dt>
          <dd>{$messages(ownerLabels[agent.setupAccess.owner])}</dd>
        {/if}
      </dl>
      {#if agent.botConnection?.failure}<p>
          {$messages(failureLabels[agent.botConnection.failure])}
        </p>{/if}
      {#if agent.botConnection?.status === "polling" && agent.setupAccess?.owner === "pending"}
        <p>
          {$messages(
            "Send the bot a private message from the configured owner's account to link the chat.",
          )}
        </p>
      {/if}
      <ActionButton href={`https://t.me/${agent.botUsername}`} icon="arrow">
        {$messages("Open chat in Telegram")}
      </ActionButton>
    </SettingsTile>
    {#if agent.capabilities.replaceToken}
      <SettingsTile icon="key" span="narrow" headingId="telegram-token-heading">
        {#snippet title()}{$messages("Replace bot token")}{/snippet}
        {#snippet description()}{$messages(
            "Only a new token for the same bot, created in BotFather, is accepted. Restart this agent after saving to reconnect its bot.",
          )}{/snippet}
        <ActionButton href={`${base}/token`}
          ><Icon name="key" size={16} />{$messages(
            "Replace bot token",
          )}</ActionButton
        >
      </SettingsTile>
    {/if}
  {:else}
    <SettingsTile icon="telegram" span="full" headingId="telegram-off-heading">
      {#snippet title()}{$messages("Telegram is unavailable.")}{/snippet}
    </SettingsTile>
  {/if}
</section>
