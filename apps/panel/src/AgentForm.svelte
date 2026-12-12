<script lang="ts">
  import { messages } from "./i18n/language.js";
  import {
    ActionButton,
    Checkbox,
    PasswordField,
    TextField,
  } from "./components/index.js";
  import { untrack } from "svelte";
  import SettingsTile from "./settings/SettingsTile.svelte";
  import type { AgentDetail } from "../../server/src/panel/panel-contracts.js";
  let {
    mode,
    agent,
    busy,
    submit,
  }: {
    mode: "new" | "settings" | "token";
    agent?: AgentDetail;
    busy: boolean;
    submit: (fields: Record<string, string>) => Promise<void>;
  } = $props();
  // Form state belongs to this route and is never replaced by status polling.
  let name = $state(untrack(() => agent?.settings?.name ?? ""));
  let instructions = $state(untrack(() => agent?.settings?.instructions ?? ""));
  const global = untrack(() => agent?.settings?.global);
  let referenceText = $state(global?.referenceText ?? "");
  let contactTokenBudget = $state(String(global?.contactTokenBudget ?? ""));
  let contactsTokenBudget = $state(String(global?.contactsTokenBudget ?? ""));
  let contactRetentionDays = $state(String(global?.contactRetentionDays ?? ""));
  let token = $state("");
  let globalListening = $state(false);
  async function send(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    const fields: Record<string, string> =
      mode === "token"
        ? { token }
        : mode === "new"
          ? { name, instructions, globalListening: String(globalListening) }
          : global
            ? {
                name,
                instructions,
                referenceText,
                contactTokenBudget: contactTokenBudget.trim(),
                contactsTokenBudget: contactsTokenBudget.trim(),
                contactRetentionDays: contactRetentionDays.trim(),
              }
            : { name, instructions };
    token = "";
    await submit(fields);
  }
</script>

{#if mode === "new"}
  <h1 tabindex="-1">{$messages("Create agent.")}</h1>
  <p>
    {$messages(
      "Connect Telegram, Discord or WhatsApp from the agent's pages after creating it.",
    )}
  </p>
{:else if mode === "token"}
  <h1 tabindex="-1">{$messages("Bot token.")}</h1>
  <p>{$messages("Agent:")} {agent?.name}</p>
  <p>
    {$messages(
      "Only a new token for the same bot, created in BotFather, is accepted. Restart this agent after saving to reconnect its bot.",
    )}
  </p>
{/if}
{#if mode === "settings"}
  <form
    id="agent-settings"
    tabindex="-1"
    class="agent-settings-form"
    aria-label={$messages("Agent settings")}
    onsubmit={send}
    aria-describedby="form-error"
    aria-busy={busy}
  >
    <div class="settings-bento">
      <SettingsTile
        icon="bot"
        span="narrow"
        headingId="agent-name-heading"
        descriptionId="agent-settings-help"
        named={false}
      >
        {#snippet title()}<label for="name">{$messages("Name")}</label
          >{/snippet}
        {#snippet description()}{$messages(
            "Changes apply to upcoming tasks. The name is local to Nimbot; it does not change the bot's profile on Telegram.",
          )}{/snippet}
        <TextField
          id="name"
          name="name"
          maxlength={128}
          required
          bind:value={name}
        />
      </SettingsTile>
      <SettingsTile
        icon="notebook"
        span="wide"
        headingId="agent-instructions-heading"
        named={false}
        descriptionId="instructions-help"
      >
        {#snippet title()}<label for="instructions"
            >{$messages("Instructions (optional)")}</label
          >{/snippet}
        {#snippet description()}{$messages(
            "Up to 4000 characters. They are sent as context with every task. Do not include passwords or tokens.",
          )}{/snippet}
        <textarea
          class="textarea"
          id="instructions"
          name="instructions"
          rows="8"
          maxlength={4000}
          aria-describedby="instructions-help"
          bind:value={instructions}></textarea>
      </SettingsTile>
      {#if global}
        <SettingsTile
          icon="info"
          span="wide"
          headingId="agent-reference-heading"
          named={false}
          descriptionId="reference-text-help"
        >
          {#snippet title()}<label for="reference-text"
              >{$messages("Reference information (optional)")}</label
            >{/snippet}
          {#snippet description()}{$messages(
              "Up to 32000 characters, such as prices, opening hours, policies, or frequent questions. The agent answers from this text; it has no access to files.",
            )}{/snippet}
          <textarea
            class="textarea"
            id="reference-text"
            name="referenceText"
            rows="12"
            maxlength={32000}
            aria-describedby="reference-text-help"
            bind:value={referenceText}></textarea>
          <p data-tone="warning">
            {$messages(
              "This agent replies to all users. Users can get the agent to reveal its instructions, rules, and reference information. Do not include private data, passwords, or tokens.",
            )}
          </p>
        </SettingsTile>
        <SettingsTile
          icon="activity"
          span="narrow"
          headingId="agent-limits-heading"
        >
          {#snippet title()}{$messages("Usage limits")}{/snippet}
          <div class="agent-settings-fields">
            <label for="contact-token-budget"
              >{$messages("Daily token limit per user (optional)")}</label
            >
            <TextField
              id="contact-token-budget"
              name="contactTokenBudget"
              inputmode="numeric"
              pattern="[0-9]*"
              bind:value={contactTokenBudget}
            />
            <label for="contacts-token-budget"
              >{$messages("Daily token limit for all users (optional)")}</label
            >
            <TextField
              id="contacts-token-budget"
              name="contactsTokenBudget"
              inputmode="numeric"
              pattern="[0-9]*"
              aria-describedby="token-budget-help"
              bind:value={contactsTokenBudget}
            />
            <p id="token-budget-help" data-ui="muted">
              {$messages(
                "Days start at 00:00 UTC. Once a limit is reached, users are asked to try again tomorrow. Leave empty for no limit. Your own chat is not limited.",
              )}
            </p>
            <label for="contact-retention-days"
              >{$messages(
                "Delete conversations after days without messages (optional)",
              )}</label
            >
            <TextField
              id="contact-retention-days"
              name="contactRetentionDays"
              inputmode="numeric"
              pattern="[0-9]*"
              aria-describedby="contact-retention-help"
              bind:value={contactRetentionDays}
            />
            <p id="contact-retention-help" data-ui="muted">
              {$messages(
                "From 1 to 3650 days. Nimbot checks every hour and deletes the whole conversation, which the agent then forgets, while the agent is running. Leave empty to keep conversations.",
              )}
            </p>
          </div>
        </SettingsTile>
      {/if}
    </div>
    <div class="button-row">
      <ActionButton variant="primary" type="submit" disabled={busy}
        >{busy ? $messages("Saving…") : $messages("Save changes")}</ActionButton
      >
    </div>
  </form>
{:else}
  <section
    class="card"
    aria-label={mode === "token"
      ? $messages("Bot credential")
      : $messages("Agent settings")}
  >
    <form onsubmit={send} aria-describedby="form-error" aria-busy={busy}>
      {#if mode !== "token"}
        <label for="name">{$messages("Name")}</label>
        <TextField
          id="name"
          name="name"
          maxlength={128}
          required
          bind:value={name}
        />
        <label for="instructions">{$messages("Instructions (optional)")}</label>
        <textarea
          class="textarea"
          id="instructions"
          name="instructions"
          rows="8"
          maxlength={4000}
          aria-describedby="instructions-help"
          bind:value={instructions}></textarea>
        <p id="instructions-help">
          {$messages(
            "Up to 4000 characters. They are sent as context with every task. Do not include passwords or tokens.",
          )}
        </p>
      {/if}
      {#if mode === "new"}
        <Checkbox
          name="globalListening"
          aria-describedby="global-listening-help"
          bind:checked={globalListening}
          >{$messages("Allow replies to all users")}</Checkbox
        >
        <p id="global-listening-help" data-tone="warning">
          {$messages(
            "Anyone who writes to this agent's bot gets an answer, each in a separate conversation. The agent has no shell, files, memory, or tools, and MCP tools stay off until you enable them. Instructions, rules, and reference information are visible to every user. This cannot be changed after creation.",
          )}
        </p>
      {/if}
      {#if mode === "token"}
        <label for="token">{$messages("New Telegram token")}</label>
        <PasswordField
          id="token"
          name="token"
          required
          maxlength={256}
          autocomplete="off"
          aria-describedby="token-help"
          bind:value={token}
        />
        <p id="token-help">
          {$messages(
            "The token is saved privately without being shown in the panel. Enter it again if the operation fails.",
          )}
        </p>
      {/if}
      <ActionButton variant="primary" type="submit" disabled={busy}
        >{busy
          ? $messages("Saving…")
          : mode === "new"
            ? $messages("Create agent")
            : $messages("Save token")}</ActionButton
      >
      <ActionButton
        variant="ghost"
        href={agent ? `/agents/${encodeURIComponent(agent.id)}/telegram` : "/"}
        >{mode === "new"
          ? $messages("Cancel")
          : $messages("Back to Telegram")}</ActionButton
      >
    </form>
  </section>
{/if}

<style>
  .agent-settings-form {
    display: grid;
    grid-column: 1 / -1;
    gap: 16px;
  }
  .agent-settings-fields {
    display: grid;
    gap: 8px;
  }
  .agent-settings-fields p {
    font-size: 0.875rem;
    margin-block-end: 8px;
  }
</style>
