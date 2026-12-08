# TODO

## Global listening mode (customer-facing agents)

Let an agent answer any user who writes to its bot, with each customer's
conversation isolated from the others. The agent gets no shell, no workspace
access, and no MCP tools by default. Customers only talk to it.

Isolation comes from the Server choosing the session for each contact, not
from the prompt. The agent has no tool that could read another session.

### Agent setting

- [x] Add a "Global listening" setting to the agent (panel: "Allow replies to all users").
- [x] When enabled, all MCP integrations for the agent are disabled by default. The owner can enable individual tools explicitly.
- [x] Decide whether existing personal agents can switch to global listening. Their workspace, memory, and instructions may contain the owner's private data. Options: only allow it at creation, or allow it only when the agent has no workspace or memory data.
  Decision: only at creation. The setting cannot be changed afterwards.
- [x] Versioned SQLite migration for the new setting. Update the current schema for fresh installations.

### Access (Server, Telegram and Discord)

- [x] `agent-access.ts`: in global listening mode, accept private chats from any user, not only the owner chat. Keep rejecting groups and channels.
  Decision: Telegram, Discord, and WhatsApp. On WhatsApp, each contact's own 24-hour window applies.
- [x] New `contacts` table: agent, channel, platform user ID, display name, first seen, last seen, blocked.
- [x] Per-contact rate limit (messages per minute and per day).
- [x] Block and unblock contacts.
- [x] The owner keeps their own chat as today. Decide whether the owner's chat with a global agent uses the normal tools or the same restricted mode.
  Decision: the same restricted mode. A global agent never has shell, workspace, memory, or application tools, in any chat.

### Per-contact conversation (Agent Host)

- [x] Store a session map `contactKey -> OpenCode session ID` instead of the single ordinary session.
- [x] The Server sends the contact key as task metadata outside the prompt, like `sessionMode`.
- [x] Store customer attachments per contact, outside the shared workspace.
  Decision: contacts send text only. A global agent has no file tools, so it could not open a stored file. Photos, files, and voice messages get a short notice.

### Tool lockdown

Turning off shell is not enough. OpenCode's built-in file tools can read `/data`, including other customers' sessions and Server secrets.

- [x] Deny every OpenCode built-in tool in global listening tasks: `bash`, `read`, `edit`, `write`, `grep`, `glob`, `list`, `webfetch`, and any others. Set this through the generated OpenCode config, not through instructions.
- [x] Grant no application capabilities: no memory (it is shared per agent), no peers or notes, no delegation, no schedules, no attachments beyond the contact's own.
- [x] MCP: disabled by default. Explicitly enabled tools run without approval prompts to the customer.
- [x] Never show approval buttons to a customer. Deny the request or route it to the owner.
- [x] Tests that verify a global listening task receives no tools and no capabilities.

### Business knowledge

- [x] Let the owner provide business information (instructions plus optional reference text) that the Server injects into the prompt. The agent gets no filesystem access to it.
- [x] Explain in the panel that everything in the instructions and reference text is visible to every customer.

### Concurrency and cost

- [x] Today each agent runs one turn at a time in FIFO order, which does not scale to many customers. Investigate running conversations in parallel (several ACP sessions in one OpenCode process, or several processes).
  Finding: several ACP sessions in one OpenCode process is feasible. The ACP client already routes updates by session ID, and usage is measured per session. Four places enforce one turn per agent: the Server queue's claim (`NOT EXISTS ... status = 'running'` per agent), the Host runner's `busy` flag, the Host task store's single active task check, and the per-turn engine state (one bridge endpoint, capability, and current task). Contact tasks would need a per-contact claim and per-session engine state, with a cap on concurrent turns. Done: a global listening agent runs one turn per conversation lane (the owner and each contact), up to four at once.
- [x] Per-contact and per-agent daily token or cost budget. Stop answering, with a polite message, when the budget is exhausted.
  Decision: token budgets, because some providers report no cost. Days are UTC, like the usage overview. The owner's chat is not limited.
- [x] Show per-contact usage in the panel.

### Panel

- [x] Global listening toggle with a clear warning about what the setting does.
- [x] Contacts page: list contacts, view each conversation, block, and delete a contact's conversation and files.
  Deleting removes the Server's messages, answers, tool calls, and usage, the Host's tasks, and the OpenCode session. The contact and its block stay. Contacts send text only, so there are no files.
- [x] Conversation retention setting (automatic deletion after N days).
  Decision: a whole conversation is deleted after N days without messages, because OpenCode cannot delete part of a session. An hourly sweep deletes them while the agent runs.
- [x] Human handoff: notify the owner when a customer asks for a person, and let the owner reply from the panel.
  Decision: a Server-side `request_human` tool, the only application tool a global task receives. It reads no data.
  The owner replies and resumes the agent from the contact's conversation. The agent does not see the person's messages.
- [x] Translations in the panel catalogs.

### Documentation

- [x] Update README.md scope. This changes the "owner-bound private chat" constraint in AGENTS.md.
- [x] Update ARCHITECTURE.md: contact sessions, tool lockdown, and an accurate description of what is isolated (conversation history) and what is not (instructions, reference text, and anything an enabled MCP tool returns).
- [x] User documentation in `nimbot-docs`.

### Out of scope for now

- Customers with shell or workspace access. This would need a real per-customer sandbox, which conflicts with the current constraints (no Docker socket, no per-agent OS users).

## WhatsApp channel (official Cloud API)

Add WhatsApp as a third chat channel next to Telegram and Discord, using
Meta's official WhatsApp Cloud API. Each agent connects its own WhatsApp
Business phone number and is bound to one owner (`wa_id`) in a private chat,
like the other channels.

Unlike Telegram and Discord, Meta delivers messages to an inbound webhook, so
the installation needs a public HTTPS URL. Free-form messages are only allowed
within 24 hours of the owner's last message. Nimbot does not use templates:
when the window is closed, it does not reply on WhatsApp.

### Connection and secrets (Server)

- [x] `apps/server/src/whatsapp/` module, mirroring the Discord layout.
- [x] `whatsapp-secret.ts`: store the access token and App Secret in the Server's private credential storage. Never pass them to Agent Hosts, model context, task events, or logs.
- [x] `whatsapp-identity.ts`: verify the Phone Number ID and access token against the Graph API when saving the connection.
- [x] `whatsapp-configuration.ts`: configure, replace, and remove the connection (phone number ID, display number, owner `wa_id`, credential ref, verify token). Reject a phone number already assigned to another agent. Reject an owner `wa_id` equal to the agent's own WhatsApp number.
- [x] Evaluate `@solvejet/whatsapp-cloud-api` (no runtime dependencies, signature verification, test helpers) against plain `fetch` before adding it.
  Decision: plain `fetch`, like Discord. The package has a single maintainer and we only need a few Graph calls and one HMAC check.

### Inbound webhook

- [x] Public Hono route (for example `/whatsapp/webhook/:agentId`), outside panel authentication.
- [x] GET handshake with a per-agent verify token.
- [x] Verify `X-Hub-Signature-256` with the App Secret over the raw body; reject unsigned or invalid deliveries.
- [x] Bound the request body size.
- [x] Accept only private messages from the bound owner; ignore every other sender and status updates that do not apply.
- [x] Prevent reply loops: ignore any message whose `from` is the agent's own WhatsApp number, and ignore `smb_message_echoes` events (sent when the number also uses the WhatsApp Business app through coexistence).
- [x] Deduplicate by `wamid` (Meta redelivers webhooks) and persist the message as a task before acknowledging with 200.
- [x] Record the time of the owner's last inbound message to track the 24-hour window.
- [x] Recognize `/plan` and `/build`, like Telegram and Discord.

### Outbound replies

- [x] `whatsapp-notifications.ts`: send replies in chunks of at most 4096 characters, with send-side deduplication.
- [x] Do not send when the 24-hour window is closed. Treat error `131047` as a closed window, never retry it, and mark the delivery as not delivered in the panel. The reply stays available in the panel chat.
- [x] Back off on rate limit errors (429).
- [x] `whatsapp-markdown.ts`: convert Markdown to WhatsApp formatting (`*bold*`, `_italic_`, `~strike~`, monospace blocks), with plain-text fallback.

### Approvals

- [x] `whatsapp-approvals.ts`: approval requests as interactive reply buttons (approve / deny), bound to the owner and the pending approval.

### Attachments

- [x] `whatsapp-attachments.ts`: download inbound media by media ID and upload outbound files, with the same per-file and per-message limits as the other channels.

### Schedules and notifications

- [x] Allow `whatsapp` as a schedule delivery channel and notification channel. Deliver only within the 24-hour window; otherwise record the delivery as skipped.

### Persistence

- [x] Versioned, transactional SQLite migrations: extend the `CHECK` constraints for `tasks.platform` (`task-queue.ts`), `schedules.delivery_channel` (`schedule-store.ts`), and `notifications.channel` (`notification-store.ts`). These require table rebuilds in SQLite.
- [x] Store the WhatsApp connection and the owner's last inbound message time in the agent registry.
- [x] Update the current schema for fresh installations.
- [x] Deleting an agent or removing the connection must not silently delete persistent data.

### Agent Host

- [x] Add `whatsapp` to the delivery channel enum in `apps/agent-host/src/schedule-tools.ts`. Keep WhatsApp-specific code out of the agent runtime.

### Panel

- [x] WhatsApp card in **Channels**: phone number ID, access token, App Secret, owner number, generated verify token, and the webhook URL to copy into Meta.
- [x] Connection status, last inbound message, and whether the 24-hour window is open.
- [x] Show that the webhook requires a public HTTPS URL (`PANEL_URL` or a dedicated setting).
- [x] Translations in the panel catalogs.

### Tests

- [x] Signature verification, GET handshake, owner filtering, loop prevention (own number and echoes ignored, owner equal to the bot number rejected), `wamid` deduplication, persist-before-ack, closed-window behaviour, message chunking, approvals, attachments, and migrations.

### Documentation

- [x] Update README.md scope and AGENTS.md channel constraints ("Telegram, Discord, or both").
- [x] Update ARCHITECTURE.md: inbound webhook, public HTTPS requirement, and the 24-hour window.
- [x] Setup guide in `nimbot-docs`: Meta Business account, app, phone number, permanent token, App Secret, and webhook configuration.

### Out of scope

- Unofficial WhatsApp Web clients (Baileys, QR linking).
- Template messages outside the 24-hour window.
