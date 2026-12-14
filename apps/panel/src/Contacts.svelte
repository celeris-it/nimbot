<script lang="ts">
  import { formattingLocale, messages, numberFormat } from "./i18n/language.js";
  import {
    ActionButton,
    Ledger,
    PageHeader,
    StatusBadge,
  } from "./components/index.js";
  import type {
    ContactMessage,
    HandoffMessage,
    PanelContact as Contact,
  } from "../../server/src/panel/panel-contracts.js";
  let {
    agent,
    contacts,
    busy,
    block,
    loadConversation,
    deleteConversation,
    reply,
    resume,
  }: {
    agent: { id: string; name: string };
    contacts: Contact[] | undefined;
    busy: boolean;
    block: (contact: Contact, blocked: boolean) => Promise<void>;
    loadConversation: (
      contact: Contact,
    ) => Promise<{ messages: ContactMessage[]; handoff: HandoffMessage[] }>;
    deleteConversation: (contact: Contact) => Promise<void>;
    reply: (contact: Contact, text: string) => Promise<boolean>;
    resume: (contact: Contact) => Promise<void>;
  } = $props();
  let open = $state<{
    contact: Contact;
    messages: ContactMessage[] | undefined;
    handoff: HandoffMessage[];
  }>();
  let replyText = $state("");
  // The table reloads after each change; follow the open contact's latest state.
  const current = $derived(
    open &&
      (contacts?.find(({ id }) => id === open!.contact.id) ?? open.contact),
  );
  async function send(event: SubmitEvent) {
    event.preventDefault();
    if (!current || busy || !replyText.trim()) return;
    if (await reply(current, replyText)) {
      replyText = "";
      await show(current);
    }
  }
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
    open = { contact, messages: undefined, handoff: [] };
    try {
      const { messages, handoff } = await loadConversation(contact);
      if (open?.contact.id === contact.id)
        open = { contact, messages, handoff };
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

<PageHeader
  title={`${$messages("Contacts of")} ${agent.name}`}
  lead={$messages(
    "People who wrote to this agent. Each contact has a separate conversation. A blocked contact gets no answer. Token days and months start in UTC.",
  )}
/>
<Ledger
  title={$messages("Contacts")}
  headingId="contacts-heading"
  tally={contacts
    ? [
        {
          key: "active",
          label: $messages("Active"),
          count: contacts.filter((c) => !c.blockedAt && !c.handoffAt).length,
        },
        {
          key: "handoff",
          label: $messages("With a person"),
          count: contacts.filter((c) => !c.blockedAt && c.handoffAt).length,
          attention: true,
        },
        {
          key: "blocked",
          label: $messages("Blocked"),
          count: contacts.filter((c) => c.blockedAt).length,
        },
      ]
    : []}
  status={contacts ? undefined : $messages("Contacts are unavailable.")}
>
  {#if contacts?.length === 0}
    <p data-ui="ledger-empty" role="status">
      {$messages("Nobody has written to this agent yet.")}
    </p>
  {:else if contacts}
    <div class="overflow-x-auto">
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
                  tone={contact.blockedAt
                    ? "danger"
                    : contact.handoffAt
                      ? "warning"
                      : "good"}
                  label={contact.blockedAt
                    ? $messages("Blocked")
                    : contact.handoffAt
                      ? $messages("With a person")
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
    </div>
  {/if}
</Ledger>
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
    {#if current?.handoffAt}
      <h3>{$messages("With a person")}</h3>
      <p data-tone="warning">
        {$messages(
          "The agent stopped answering this contact and asked for a person. Reply here, then resume the agent when you are done. The agent does not see these messages.",
        )}
      </p>
      {#if current.handoffReason}
        <p>{$messages("Reason:")} {current.handoffReason}</p>
      {/if}
      {#each open.handoff as message (message.id)}
        <div
          class={[
            "chat",
            message.direction === "in" ? "chat-start" : "chat-end",
          ]}
        >
          <div class="chat-header">
            {message.direction === "in"
              ? current.displayName || current.platformUserId
              : $messages("You")}
            <time class="opacity-70">{date(message.createdAt)}</time>
          </div>
          <div class="chat-bubble whitespace-pre-wrap">{message.content}</div>
        </div>
      {/each}
      <form onsubmit={send} aria-busy={busy}>
        <label for="contact-reply">{$messages("Reply")}</label>
        <textarea
          class="textarea"
          id="contact-reply"
          rows="3"
          maxlength={4096}
          required
          bind:value={replyText}></textarea>
        <div class="flex flex-wrap gap-2">
          <ActionButton type="submit" variant="primary" disabled={busy}
            >{$messages("Send reply")}</ActionButton
          >
          <ActionButton
            disabled={busy}
            onclick={async () => {
              await resume(current!);
              await show(current!);
            }}>{$messages("Resume the agent")}</ActionButton
          >
        </div>
      </form>
    {/if}
  </section>
{/if}
