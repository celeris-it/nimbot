<script lang="ts">
  import { formattingLocale, messages, numberFormat } from "./i18n/language.js";
  import { ActionButton, StatusBadge } from "./components/index.js";
  import type {
    ContactMessage,
    PanelContact as Contact,
  } from "../../server/src/panel/panel-contracts.js";
  let {
    agent,
    contacts,
    busy,
    block,
    loadConversation,
    deleteConversation,
  }: {
    agent: { id: string; name: string };
    contacts: Contact[] | undefined;
    busy: boolean;
    block: (contact: Contact, blocked: boolean) => Promise<void>;
    loadConversation: (contact: Contact) => Promise<ContactMessage[]>;
    deleteConversation: (contact: Contact) => Promise<void>;
  } = $props();
  let open = $state<{
    contact: Contact;
    messages: ContactMessage[] | undefined;
  }>();
  async function remove(contact: Contact) {
    if (
      busy ||
      !window.confirm(
        $messages(
          "Delete the conversation with {0}? The agent forgets it and the messages cannot be recovered.",
          contact.displayName || contact.platformUserId,
        ),
      )
    )
      return;
    await deleteConversation(contact);
    await show(contact);
  }
  async function show(contact: Contact) {
    open = { contact, messages: undefined };
    try {
      const messages = await loadConversation(contact);
      if (open?.contact.id === contact.id) open = { contact, messages };
    } catch {
      if (open?.contact.id === contact.id) open = undefined;
    }
  }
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
            <td class="flex flex-wrap gap-2">
              <ActionButton onclick={() => show(contact)}
                >{$messages("Conversation")}</ActionButton
              >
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
{#if open}
  <section class="card" aria-labelledby="contact-conversation">
    <h2 id="contact-conversation" tabindex="-1">
      {$messages("Conversation with")}
      {open.contact.displayName || open.contact.platformUserId}
    </h2>
    <ActionButton
      class="self-start"
      variant="danger"
      disabled={busy || !open.messages?.length}
      onclick={() => open && remove(open.contact)}
      >{$messages("Delete conversation")}</ActionButton
    >
    {#if !open.messages}
      <p role="status">{$messages("Loading…")}</p>
    {:else if open.messages.length === 0}
      <p>{$messages("No messages.")}</p>
    {:else}
      <p>{$messages("Latest 100 messages, oldest first.")}</p>
      {#each open.messages as message (message.id)}
        <div class="chat chat-start">
          <div class="chat-header">
            {open.contact.displayName || open.contact.platformUserId}
            <time class="opacity-70">{date(message.createdAt)}</time>
          </div>
          <div class="chat-bubble whitespace-pre-wrap">{message.prompt}</div>
        </div>
        <div class="chat chat-end">
          <div class="chat-header">{agent.name}</div>
          <div class="chat-bubble chat-bubble-primary whitespace-pre-wrap">
            {message.response ??
              (message.status === "queued" || message.status === "running"
                ? $messages("Answering…")
                : $messages("No answer."))}
          </div>
        </div>
      {/each}
    {/if}
  </section>
{/if}
