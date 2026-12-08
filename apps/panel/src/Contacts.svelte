<script lang="ts">
  import { formattingLocale, messages, numberFormat } from "./i18n/language.js";
  import { ActionButton, StatusBadge } from "./components/index.js";
  import type { PanelContact as Contact } from "../../server/src/panel/panel-contracts.js";
  let {
    agent,
    contacts,
    busy,
    block,
  }: {
    agent: { id: string; name: string };
    contacts: Contact[] | undefined;
    busy: boolean;
    block: (contact: Contact, blocked: boolean) => Promise<void>;
  } = $props();
  const date = (at: number) => new Date(at).toLocaleString($formattingLocale);
  const channels = {
    telegram: "Telegram",
    discord: "Discord",
    whatsapp: "WhatsApp",
  } as const;
</script>

<div data-ui="page-heading" class="flex-wrap">
  <h1 tabindex="-1">{$messages("Contacts of")} {agent.name}</h1>
  <ActionButton href={`/agents/${encodeURIComponent(agent.id)}/setup`}
    >{$messages("Back to agent")}</ActionButton
  >
</div>
<p>
  {$messages(
    "People who wrote to this agent. Each contact has a separate conversation. A blocked contact gets no answer. Token days and months start in UTC.",
  )}
</p>
<section class="card" aria-label={$messages("Contacts")}>
  {#if !contacts}
    <p role="status">{$messages("Contacts are unavailable.")}</p>
  {:else if contacts.length === 0}
    <p>{$messages("Nobody has written to this agent yet.")}</p>
  {:else}
    <table class="table">
      <thead>
        <tr>
          <th scope="col">{$messages("Name")}</th>
          <th scope="col">{$messages("Channel")}</th>
          <th scope="col">{$messages("Last message")}</th>
          <th scope="col">{$messages("Tokens today")}</th>
          <th scope="col">{$messages("Tokens this month")}</th>
          <th scope="col">{$messages("Status")}</th>
          <th scope="col"
            ><span class="sr-only">{$messages("Actions")}</span></th
          >
        </tr>
      </thead>
      <tbody>
        {#each contacts as contact (contact.id)}
          <tr>
            <td>{contact.displayName || contact.platformUserId}</td>
            <td>{channels[contact.channel]}</td>
            <td>{date(contact.lastSeenAt)}</td>
            <td>{$numberFormat.format(contact.tokens.today)}</td>
            <td>{$numberFormat.format(contact.tokens.month)}</td>
            <td>
              <StatusBadge
                tone={contact.blockedAt ? "danger" : "good"}
                label={contact.blockedAt
                  ? $messages("Blocked")
                  : $messages("Active")}
              />
            </td>
            <td>
              <ActionButton
                variant={contact.blockedAt ? "ghost" : "danger"}
                disabled={busy}
                onclick={() => block(contact, contact.blockedAt === null)}
                >{contact.blockedAt
                  ? $messages("Unblock")
                  : $messages("Block")}</ActionButton
              >
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
</section>
