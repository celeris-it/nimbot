# Nimbot architecture

One Nimbot Server serves the administration panel, maintains each agent’s Telegram, Discord, and WhatsApp connections, and manages agent runtime lifecycle on the same machine. Native development uses Server-managed Agent Host child processes. Docker packages the same Server and Agent Host processes in one non-root container per installation.

```text
  Web panel (admin)    Telegram, Discord, WhatsApp
          |                         |
          +------------+------------+
                       |
                       v
              +------------------+
              |   Nimbot Server   |
              |                  |
              | Channel Adapters |
              | Agent Registry   |
              | Task Router      |
              | Scheduler        |
              | Process Manager  |
              | SQLite Database  |
              +--------+---------+
                       |
               Child processes
                       |
          +------------+------------+
          |                         |
          v                         v
   +-------------+           +-------------+
   | Agent Host A|           | Agent Host B|
   | OpenCode/ACP|           | OpenCode/ACP|
   | Tools       |           | Tools       |
   | Workspace   |           | Workspace   |
   +------+------+           +------+------+
          |                         |
          v                         v
   Persistent directories    Persistent directories
```

- **Nimbot Server:** panel accounts and authentication, bot credentials and connections, owner authorization, agent registration, task routing and scheduling, process lifecycle, and diagnostics. Agent-generated commands run only in Agent Host processes, never in the Server process.
- **Agent Host:** a separate child process per agent in both native and Docker deployments, using OpenCode as its sole AI engine and running the tools, tasks, workspace, and conversation state. An authenticated private API connects it to the server. Platform-specific code stays outside the runtime; OpenCode-specific code stays behind the engine interface.
- **Panel:** Svelte 5, TypeScript, Vite, Tailwind CSS, and Iconify. Hono serves compiled assets and the same-origin API from one process. JavaScript is required; visible views refresh every five seconds and forms submit without document reloads.
- **Storage:** SQLite and persistent directories, stored in one named volume for the Docker deployment. No PostgreSQL, Redis, Kubernetes, message broker, or separate frontend service is required.

The stack uses strict TypeScript on Node.js, pnpm workspaces, Hono, Zod, grammY, Drizzle for task persistence, Node's built-in SQLite API for the registry, Docker, Playwright, Vitest, ESLint, and Prettier.

## Application tools

The Host persists tool requests as events. The Server polls those events,
validates requests against Server state, and sends authenticated outcomes back
to the Host. The Server initiates every connection to the Host. Local memory
operations stay in the Host. The Server records write outcomes to prevent replay
and uses a per-task policy to decide which tools to expose.

`tests/host-polling.integration.test.ts` emits an event just after a poll and
verifies a five-second local transport allowance within the 60-second tool-call
budget. The test uses local HTTP and the production one-second polling interval.

### Structured approvals

Service-validated actions go through an approval gate: per-agent rules (Ask each time, Deny, Always allow for verified read-only actions) matched on a trusted operation identifier and exact target, with deny taking precedence and asking as the default. Questions go to the task's own Telegram chat, Discord DM, or WhatsApp chat using single-use buttons (WhatsApp reply buttons must answer the approval message itself), rechecked for the current owner and binding at click time.

Rules, grants and the action fingerprint are checked again immediately before the side effect; expiry, failed delivery, cancellation or a restart deny, and an interrupted execution is recorded as uncertain and never replayed.

The panel's **Approvals** page edits rules and shows decision history. Peer note sends and delegation handoffs use this gate. External MCP calls use it when an exact rule requires asking or denying the call. Otherwise, they use the administrator-granted catalog access. OpenCode handles its own permission approvals.

### Agent communication and delegation

Directed panel grants enable peer discovery, notes and delegation handoffs for chat tasks only; no grants means no peer tools. The Server returns only granted agent IDs and bounded display names.

Sending a note asks the initiating owner for confirmation with a 30-second deadline and rechecks the exact target grant before storing it. Recipients read explicit, untrusted messages in their own tasks; receiving or reading a note never starts work. Notes live in `agent_notes` in Server SQLite, capped at 1,000 characters each and 100 retained entries per recipient. A full inbox preserves unread notes and rejects new sends; read entries can be reclaimed. Unread pages are atomic and bounded by count and UTF-8 bytes. Grant and saved source-conversation checks apply before reading and before replaying saved results.

The `agent_delegate` tool asks the originating owner for approval with a 30-second deadline, then immediately returns a pending handoff ID. It stages bounded one-hop briefs and atomically admits a child when its parent completes and authorization still holds. The task service activates target workers only after that commit and reconciles committed queued handoffs on startup, preserving them if target loading fails. Accepted parent cancellation discards the handoff even if the Host returns a completed result. Child outcomes commit with terminal state as immutable JSON capped at 8,192 UTF-8 bytes, with truncation flagged; recovery records interrupted work without repeating it. Ordinary chat results remain on the Host.

Structured child approval routing has a Server-only relay that validates the saved handoff, current grant and original owner conversation, uses the source agent bot and rejects stale or foreign callbacks. The `agent_delegation_status` tool reads a source agent's own handoff state and bounded result, rechecking both the saved parent conversation and current chat grants on each call. A pending handoff stays pending for the rest of its parent turn; results are read from later turns as untrusted data. Native OpenCode child permission requests also have a bounded relay handler that checks the child's exact accepted Host task ID and forwards single-use owner decisions to that Host; these permissions keep their existing semantics and do not match structured rules. Ending the child turn or closing either service denies pending requests.

Child outcome delivery has a source-service relay that reads only committed bounded results, rechecks the saved initiating conversation and live grant before each message part, and persists notification intent before sending. Delivered, partial and uncertain sends are never automatically repeated; a later source task can retrieve the result through the status tool. This relay never starts a task.

Delegated children execute in the destination FIFO after rechecking the admitted handoff, original conversation, grant and destination readiness. The destination must pass the existing linked Telegram bot, owner chat and process-readiness checks; failed checks record `not_ready` without invoking its Host. The Server selects a fresh OpenCode session outside the prompt, so the child receives only the explicit source brief plus its own configured agent instructions and cannot replace the saved owner conversation. Production children receive no application-tool capabilities, preventing further delegation. A queued or running child never holds the source agent turn open.

Startup and source-bot attachment recover terminal results that have no notification intent, with paginated source-scoped scans and fresh grant/origin checks. Existing intents are skipped, so interrupted delivery is never replayed. Missing source credentials or an unattached Telegram bot leave results pending for a later resume or attachment. Outcome recovery never starts an agent task.

The task service supports cancellation of a specific child: queued cancellation commits its outcome without stopping earlier target work, and running cancellation persists before aborting that child. Permission relays reject a cancellation-requested child; late success and restart recovery preserve cancellation. The requesting agent can see the cancellation request through its status tool.

Queued children pause during pending process actions and after recorded completed or interrupted stops; starting that target resumes its FIFO. Deleted-target reconciliation atomically fails only correlated queued children as `not_ready`, without loading target credentials or repeating running work. Prior results remain unchanged, and result delivery still requires a live grant and saved origin.

Authenticated panel APIs expose paginated delegation metadata and source-scoped cancellation, including queued children whose target cannot load. History omits parent prompts and child output; running cancellation uses the existing runner or the exact bound Host ID. Open **Delegations** from the source agent’s panel page to review handoffs and cancel a specific queued or running child.

### External MCP tools

The panel’s **MCP catalog** stores administrator-selected HTTPS and local stdio definitions, pinned tool schemas, read/write classifications, and tool setup state in Server SQLite. New integrations import compatible tools on their first successful connection. Connection tests also persist and enable newly discovered compatible tools while preserving manual deactivations and schema-review blocks. Enabled integrations are available to all current and future agents by default. Open **Access** on an agent’s page to toggle its access. The optional shared bearer credential is configured in the catalog and lives in a private Server file. Changing the endpoint retires its saved credential.

Existing integrations retain their tool selections until an administrator enables all tools. Explicit updates add compatible tools, preserve manual deactivations, and block changed schemas pending review. The Server validates arguments against the pinned schema without type conversion or inserted defaults. A missing tool or schema change detected during invocation also blocks the tool until the administrator reviews it.

Authorized Web, Telegram and Discord chat turns, scheduled runs, manual schedule runs and webhook tasks receive catalog functions to list and call tools and read large results. The Server snapshots eligible tool identifiers when issuing the task lease and checks current agent access, credential status, schemas, and tool state before listing, calling, or replaying a result. Tool schemas are retrieved on demand. Delegated tasks receive no catalog functions.

HTTPS connections originate on the Server and use the saved HTTPS endpoint and the integration’s optional shared bearer credential. The administrator is trusted to choose endpoints. Remote servers receive MCP negotiation/session traffic, the selected tool name and its validated argument object. Reads and writes run without confirmation by default. To require approval or deny a tool, use `mcp.write` or `mcp.read` and the exact target `<definition ID>:<remote tool name>` on the Approvals page. An Ask rule gives the owner 30 seconds to respond in the task’s saved delivery channel, including the panel for Web. Creating a schedule does not preapprove future MCP calls. Calls have a 30-second remote lifetime, four listing pages and a 256 KiB aggregate response budget. Results redact the endpoint and configured bearer value. Ending a task cancels pending calls where supported. Invocation intents are saved before execution, and saved or uncertain outcomes prevent a retry from repeating the same invocation.

Results up to 12,000 bytes are returned directly. Larger results return a JSON fragment and a cursor for `read_mcp_result`, which rechecks access and reads the saved response without calling the provider again. The Server stores up to 256 KiB per saved result and 2 MiB per task in memory and clears that data when the task lease ends. Exceeding a response or storage budget produces a size error.

Local MCP connections use the same catalog, tool validation, and approval flow. The Server manages the MCP protocol and starts an Agent Host entry point to launch `npx`, `pnpm dlx`, or `uvx` under the installation account. It uses an integration-specific working directory and a minimal environment with optional private variables. The package launchers share persistent download caches, including a shared pnpm package store and dlx cache. The connection and package configuration are independent of the engine. One persistent process and MCP client are shared per enabled local integration across authorized agents. Sessions start in the background when enabled and at application startup, with a five-minute initialization deadline and an eight-second initial tool listing. Calls made before readiness return unavailable without waiting for startup. Each invocation retains independent authorization, schema validation, cancellation, a 30-second listing/call budget and the outer 45-second dispatch deadline. Cancelling a caller does not terminate the session or other calls. Connection tests borrow the same session; startup listing does not automatically approve new tools.

Command or environment changes replace the process after closing its predecessor; label, access and tool-catalog edits alone do not. Disable, deletion, maintenance and shutdown close the process group. Failed startup or unexpected exit allows three automatic restarts after 1, 5 and 15 seconds, then requires a connection test or configuration change. Recovery resets after 60 seconds of stable uptime and never replays tool calls. Runtime states and timers live in memory. Output is bounded to 256 KiB per stdio message and per invocation, with four listing pages. Stderr diagnostics retain a bounded tail and redact private values before persistence.

### Agent creation by agents

An administrator can set `agents.can_create_agents` on a personal agent from its **Access** page; global listening agents never receive it. The Server then grants `agent.create` to that agent's owner chat turns only, never to scheduled, webhook, contact, or delegated tasks. The Host registers the static `agent_create` definition; the Server validates the name (128 characters), instructions (4,000 characters) and an optional model checked against the creating agent's catalog. Every call goes through the approval gate with action `agent.create` and the fixed target `new-agent`, so one Deny rule blocks it; it can't be always allowed.

After approval the Server inserts the agent and its process intent in one transaction with `created_by_agent_id`, `created_by_task_id`, and `created_by_invocation_id`. A unique index on the task and invocation makes a replayed call return the same agent. The new agent inherits the creator's Telegram owner ID and panel owner, has no bot or channel, can't create agents, and starts in the background so the call stays within the dispatch deadline. One agent may have at most ten live created agents. The tool can't start, stop, edit, or delete agents, and it never receives channel credentials.

### Agent memory

Each Host keeps explicit notes in `memory.sqlite` in its task-state directory: title, bounded content (4,000 characters), up to 10 tags, source task, timestamps, and an optional expiry, capped at 500 notes. Search is local SQLite FTS5 keyword and tag retrieval ranked by match and recency, returning at most 10 notes and 8,000 characters. Memory tools are scoped to that agent's notes, which are never copied from transcripts automatically; the agent reads them as untrusted context. The model can edit the file from its shell, so every read re-applies the limits, skips malformed rows, and rebuilds an inconsistent index. The panel's **Memory** page lists notes (paginated) and deletes them, which also removes their search entry; earlier chat transcripts and backups may still hold copies. The Server grants memory tools automatically to authorized Telegram and Discord chat tasks for every agent. Scheduled, webhook and delegated tasks receive no memory tools. `tests/memory-fts5.integration.test.ts` (part of the Docker suite) fails if the image loses FTS5.

### Global listening agents

A global listening agent is chosen at creation and cannot switch modes. Its Telegram bot, Discord bot, and WhatsApp number also accept private text messages from people other than the owner. Groups, channels, bots, and the agent's own number stay ignored. The Server records each sender as a contact in `contacts`, with a random ID that is not derived from the platform identity. Before it saves a message as a task, the Server checks whether the contact is blocked or handed off. It then checks the per-minute and per-day message limits, which are counted from the contact's tasks, and the daily token budgets. Budgets count recorded task usage per UTC day, for one contact and for all contacts together. A refused contact gets a short notice instead of a task. Contact tasks always run in Build and cannot change the agent-wide mode. On WhatsApp, each contact's own last message opens its 24-hour reply window.

The Server passes the contact ID to the Agent Host as `contactKey`, outside the prompt. The Host keeps one OpenCode session per contact in `contact-sessions/<contact ID>.json` and never uses the owner session for it. The owner's conversations share one lane and each contact has its own. The Server claims the oldest queued task whose lane is free, and a global agent runs up to four tasks at once. The Agent Host enforces the same lanes and limit. Each turn starts its own `opencode acp` process, so parallel turns also mean parallel engine processes. Model admissions are single use per task, so one turn's admission does not block another. History is the only per-contact isolation. All of the agent's contacts share its instructions, rules, and reference text, which the Server adds to every prompt. They also share whatever an enabled MCP tool returns. A user who asks can get any of that content revealed.

For a global agent, the Server starts the Host with no Git credentials and no shared skills, and the generated OpenCode configuration denies every built-in tool. Only the Host's `nimbot_*` bridge tools stay available. The capability issuer grants a global task only the catalog MCP operations and, for a contact task, `contact.request_human`. MCP is off until the owner enables individual tools, and enabled tools run without approval prompts. Any other approval request is denied, so a contact never sees approval buttons. `request_human` reads no data. It pauses the agent for that contact and notifies the owner on the first connected channel. Until the owner resumes the agent, the contact's messages are kept in `contact_messages` instead of becoming tasks. The owner reads them and replies from the panel through the same channel, and the agent never sees that exchange.

Deleting a conversation first asks the Host to delete the contact's tasks and its OpenCode session through the private OpenCode API. The Server then deletes its own tasks, answers, tool calls, usage, and kept messages for the contact. The contact row stays, so a block still applies. Deletion waits while the contact has queued or running work. An optional retention period deletes, once an hour, each conversation with no messages for that many days, while its agent runs. Backups can still contain deleted conversations. Server schema versions 18 through 25 and Host task schema version 3 add these settings, contacts, budgets, retention, and handoffs through transactional migrations.

## Panel accounts

Panel accounts and invitations live in the private file `panel-auth/users.json` (mode 0600) beside the legacy `password-hash`, so sign-in also works in the backup recovery panel while `server.sqlite` is closed or being replaced. Passwords use scrypt; invitations store only a SHA-256 digest of their token. A fresh installation creates its first administrator from the activation link. When no account exists, `PANEL_PASSWORD_HASH`, `PANEL_PASSWORD`, or a legacy `password-hash` file seeds an administrator named `admin`; afterward those settings are ignored.

Roles are `admin` and `member`. Sessions stay in memory, keyed to an account and its session epoch; disabling an account or changing its password increments the epoch and ends its sessions, while role changes apply on the next request. The installation always keeps one active administrator. Members get `403` on installation-wide APIs (providers, MCP catalog, Git credentials, backups, schedule defaults, users) and can read, but not change, shared rules and skills. A single guard on `/api/agents/:id/*` and `/agents/:id/*` answers `404` for agents a member doesn't own, and lists, chat updates, usage totals, and peer candidates include only the member's agents.

`agents.owner_user_id` records the panel owner (Server schema version 26). New agents belong to the account that created them; administrators can reassign them. When the runtime opens, agents without an owner, such as those from before accounts, are assigned to the oldest active administrator. Panel ownership is separate from the Telegram, Discord, and WhatsApp owner chats. It is not a security boundary: every agent with terminal access can still read other agents' data and installation secrets.

## Agent lifecycle

The server verifies BotFather tokens with Telegram and rejects bots already linked to another agent. Tokens remain in private server-side files; SQLite holds credential references. Replacing a token must preserve the bot's identity and takes effect after restarting that agent. Switching an existing agent to a different bot is outside the current scope.

Agent names and instructions persist across restarts. Instructions are snapshotted as context for each new task; edits do not modify running work or the Telegram bot's profile. Names allow up to 128 characters and instructions up to 4000 characters.

Nimbot uses the agent ID to download a Bottts Neutral avatar from DiceBear and stores the image with the agent's data. The Dashboard uses initials while the avatar is unavailable. When Telegram or Discord starts, Nimbot applies the generated avatar if the bot has no profile photo. Existing profile photos are preserved, and an unsuccessful avatar sync does not interrupt the connection. The Telegram and Discord pages have an "Update bot avatars" action that re-applies the stored avatar to the connected bots and replaces their current photos.

The Server saves the agent and its desired process state before starting its Agent
Host. Each agent gets distinct workspace, engine, task and browser directories
under `agents/<agent ID>/`, plus its own Host API credential. Hosts bind to
loopback and receive a minimal environment. Both deployment modes use the same
process lifecycle operations; neither requires access to the Docker daemon.

Deletion requires explicit confirmation and keeps agent data unless purge is
separately selected. If Telegram is connected, deletion stops polling and removes
the local Telegram chat binding and credentials. Remove Discord and WhatsApp connections from their **Discord** and **WhatsApp** pages before
deleting their agent. Deleting the Telegram bot identity is a separate action in BotFather.

Explicitly deleting agent data removes its workspace, OpenCode session history, and Host task state, including private memory and the tool outbox. Shared provider connections belong to the installation. Approval history, delegation records, peer notes, and the MCP catalog live in the separate Server database. Deleting an agent removes its MCP access settings. Shared MCP credentials belong to the installation. Backups can still contain copies of deleted data.

### WhatsApp

WhatsApp uses Meta's official Cloud API over plain HTTPS requests to the Graph API; unofficial WhatsApp Web clients are not supported. Each agent can link one Business phone number with a permanent access token, the App Secret, and one owner number. The Server verifies the number with Meta before saving, refuses an owner equal to the agent's own number, and stores the token and App Secret in a private credential file outside SQLite. Credentials never reach the Agent Host, model context, task events, or logs.

Meta delivers messages by webhook, so the installation must be reachable at a public HTTPS `PANEL_URL`. Each agent has its own callback URL, `/whatsapp/webhook/<agent ID>`, served outside panel sessions. The GET handshake requires the agent's generated verify token, which stays stable when credentials change. POST bodies are limited to 512 KiB and must carry a valid `X-Hub-Signature-256` HMAC of the raw body with the App Secret. Only the `messages` field for the linked number is processed. It accepts messages from the owner and, for a global listening agent, text messages from other senders. Echoes and the agent's own number are always ignored. Messages are deduplicated by phone number ID and `wamid` and committed with the owner's last inbound time before Meta receives `200`; a failed commit returns `500` so Meta retries.

WhatsApp only allows free-form replies within 24 hours of the owner's last message. Replies, approvals, files, typing indicators, and schedule or notification deliveries are sent only inside that window. Outside it, tasks and schedules still run, their results stay in the panel, and delivery is recorded as not sent. Template messages are not used. Replies are converted to WhatsApp formatting, split at 4,096 characters, and sent through a per-number queue that backs off on rate limits. Incoming documents, images, audio, and video up to 10 MiB are downloaded from Meta’s media hosts into the task’s attachment folder before the task runs. Server schema version 17 adds the connection, inbox, and task columns through a transactional migration.

### Web chat files

The Server streams web uploads into `agents/<agent ID>/chat-files/` before linking their metadata to a queued task in SQLite. A message accepts up to five files, each at most 10 MiB and together at most 25 MiB. Request idempotency includes the ordered input file IDs. Files reach the Host before engine execution; normalized name collisions receive distinct workspace names. File-only messages ask the agent to inspect the supplied files using conversation context.

Direct web tasks can select up to five output files using `attach_file`; Telegram and Discord retain their single-file behavior. Web output snapshots persist in the Host task-state directory under `web-exports/<Host task ID>/`. After successful task completion, the Server retrieves all snapshots, commits their metadata together, and acknowledges receipt. Pending transfers retry without running the task again. Downloads read the Server copies through authenticated, agent-scoped endpoints and work with a stopped Host. Saved files are served as binary attachments, never inline. Installation backups include both Server files and pending Host snapshots. Unlinked uploads expire after 24 hours; linked files follow explicit agent-data deletion.

## Tasks and recovery

Incoming messages and task state are committed before execution. Each agent has a persistent FIFO queue. A personal agent runs one turn at a time across its conversations; a global listening agent runs one turn per conversation lane, as described above; duplicate Telegram updates are deduplicated by bot ID and update ID. Commands remain responsive during execution. Progress, approval buttons, and results stay in the originating agent's chat, and long answers are split to fit Telegram limits. Approval callbacks check the owner, agent, and task; unanswered or undeliverable approvals are denied.

`TASK_TIMEOUT_SECONDS` bounds execution (10–3600 seconds, default 600). Failed or cancelled tasks free the queue for the next message. Uncertain task submissions are never retried automatically. Transient reads and engine startup failures use bounded retries; a failed bot connection does not stop other bots.

Direct chat admission recognizes `/plan` and `/build`, optionally followed by task instructions. The Server atomically saves the agent-wide chat mode and a per-task `executionMode` snapshot after deduplication; retries cannot restore an older mode. Commands without instructions or attachments are completed locally with a saved confirmation and never invoke the Host. Commands with attachments remain queued tasks. The original message remains saved for history and idempotency; only the command body reaches the engine. Mode changes affect new chat admissions, not running or queued tasks. Schedules, webhooks, and delegated children use Build without changing the saved chat mode. Existing tasks and agents default to Build. Telegram commands support the bot's own username suffix; Discord uses DM text commands.

The Host validates and persists `executionMode` separately from the prompt and `sessionMode`. The OpenCode adapter explicitly selects `plan` or `build` through ACP after creating or restoring the session, checks the returned mode, and fails before prompting if selection fails. Switching modes preserves the ordinary conversation. Plan keeps the current application-tool and MCP capabilities and approval policies; it is a planning workflow, not a read-only or isolation guarantee. Server schema version 16 and Host task schema version 2 add the persisted modes through transactional migrations.

The Agent Host saves its ordinary OpenCode conversation session ID in its task-state directory and loads it for later turns. Server-selected `sessionMode: "fresh"` metadata starts a separate conversation without reading or replacing that saved session, so an ordinary turn afterward resumes its prior history; the mode is persisted with the Host task, stays outside the prompt and does not enable tools. If a session cannot be loaded, it starts a new one. Running tasks become interrupted after a Host restart rather than being replayed. On server restart, saved agents reconnect with their existing owners and chat bindings, and unfinished operations are recorded as interrupted. The Server restores agents whose desired state was running; explicitly stopped agents remain stopped. Unexpected Host exits are reported and require an explicit start.

The Server resolves the agent and task from its running SQLite record and sends an `execution` object with `agentId` and `serverTaskId`, saved atomically with the Host task before execution and passed to the engine separately from the prompt. The Server saves the accepted Host ID before processing events; if it cannot save that association, it requests cancellation and does not retry submission. Both stores retain the association after restart. A repeated agent/Server-task pair cannot execute again. Prompt-only Host submissions remain supported and carry no execution identity. These fields only correlate records and grant no application tools.

The task service resolves tool operations from Server-owned policy. When a policy grants access, a short-lived capability travels separately in `tools`, and the Host passes a snapshot to the engine without persisting its token. The Server's internal dispatch guard binds each token to its agent, task, saved Host ID, original conversation, operations, and expiry, and rechecks current authorization. Cancellation, execution ending, service shutdown, and expiry revoke access; restarting cannot restore tokens. Scheduled tasks and webhooks may receive schedule administration and approved MCP capabilities; memory, attachment and peer operations remain excluded. Direct web chat tasks may also receive attachment capabilities.

For tool-enabled turns, the engine starts a bundled HTTP MCP adapter on loopback and registers it on new or restored ACP sessions. Only granted, Host-registered handlers are discoverable. Missing handlers, stale identity, or unsupported HTTP MCP fail before prompting. The adapter uses a separate per-turn credential, keeps task identity and capabilities out of model-visible tool arguments, bounds requests and responses to 64 KiB, and permits at most four concurrent calls and 100 calls per turn. Each call has a 60-second timeout capped by capability expiry. Ending the prompt or stopping the engine closes the endpoint and aborts pending calls; stopping also waits for adapter startup to settle before another turn can begin.

Host-registered Server tools use a durable outbox in the task database. Each invocation and its `tool_request` event are committed together before waiting for a result. Arguments and outcomes are limited to 16 KiB each, with four pending requests and 100 invocations per turn. Reusing an invocation ID with changed arguments is rejected; identical replays return the saved outcome without publishing another request. Authenticated Host endpoints report whether an invocation is still awaiting a result and accept a single immutable outcome. Cancellation and timeout emit `tool_cancel` events; a Host restart marks unresolved requests interrupted, and no old waiter is restored. Capability and Host API credentials are not included in these events. Server dispatch and write replay protection are implemented, and private memory handlers run locally in the Host; Host records are not trusted authorization or proof of a Server side effect. Server cancellation immediately aborts active tool calls without waiting for another Host poll and rejects later tool requests. The dispatcher stops waiting even if a handler ignores cancellation, aborts the handler scope on every exit, and never replaces a saved cancelled write outcome with a late result. It rechecks authorization immediately before entering a handler.

Terminal and filesystem tools run through OpenCode in the Agent Host process environment. Browser automation uses headless Chromium through terminal execution with the bundled Playwright tooling; no external browser service is required. Client-side ACP filesystem and terminal capabilities remain disabled.

Open **Executions** in the panel to see the queue and page through finished tasks.
The detail shows the saved request and available response text, even when the
Agent Host is stopped. An execution can finish successfully while its chat delivery
remains unconfirmed. Tasks recorded before delivery tracking show **Unknown** for
delivery. Older response text is available when the associated Host record still
exists.

## Persistence and diagnostics

Server state in `server.sqlite` includes agents, owners, instructions, verified bot identities, chat bindings, desired process state, the durable task queue, and schedules with their saved prompts, cadences, time zones, UTC next-run timestamps, and private webhook tokens. It retains the latest 20 run records per schedule and reads execution status from the associated task row. Private credential directories live alongside SQLite in `SERVER_STATE_DIR` (default `.nimbot-native/` for native development, `/data` in Docker). Each agent persists workspace files, browser profiles, and task records and results under `agents/<agent ID>/`. The installation-wide database under `ai-providers/` holds provider credentials and workspace-scoped OpenCode sessions. Docker stores the entire tree in one named data volume. Back up the complete tree and `.env`; backups contain secrets.

The authenticated panel can probe and save one endpoint per local runtime. The Server atomically replaces the private `ai-providers/local-providers.json` file containing URLs, optional bearer keys, model inventories and a revision. Agent Hosts merge it into the OpenCode subprocess configuration. Revision changes invalidate model admissions and rotate catalog readers. OpenCode discovers native runtimes, while the generic compatible provider uses the saved model IDs. A disconnected runtime has a null entry so its automatically discovered models stay excluded from selection. Backups of this file contain secrets.

Manage API keys and device sign-ins from **AI providers** in the sidebar, even before creating an agent. OpenAI supports API keys and ChatGPT device sign-in, Anthropic, Google, and OpenRouter support API keys, and OpenCode Console uses device sign-in. OpenCode stores credentials and renews OAuth tokens in the installation-wide database. The panel displays connection status and device authorization instructions. All current and future agents use the saved connection. In **Model and usage**, choose a model for the agent or use **Automatic** to follow its OpenCode default. Nimbot validates API keys before saving. Failed validation or sign-in keeps the previous connection. Disconnecting removes the saved connection for all agents. The provider manages revocation.

Both applications expose health checks and emit structured JSON logs with agent and task IDs. Prompts and results are not logged, and credentials are redacted. `NIMBOT_LOG=silent` disables logging. The panel reports bot polling, owner chat linking, process status, and authenticated Host readiness separately; Host readiness checks workspace access and busy state. Stopping or restarting an agent may interrupt active work. Interrupted tasks are not automatically replayed.

## Runtime configuration

The Server assigns each Host an available port on `127.0.0.1`. Hosts report their
bound ports over Node IPC and shut down if that connection is lost. Ports and
PIDs do not persist. The manager serializes lifecycle changes, detects unexpected
exits, stops process groups during shutdown, and restores running intent from
SQLite. An explicit stop remains stopped across a Server restart.

Each agent's workspace, tasks, home, engine data/configuration/cache/state,
temporary files and browser profile live under `<data directory>/agents/<agent ID>/`.
Hosts receive an explicit minimal environment, their own Host token and the
configured task timeout. Server secrets, provider keys and Node/OpenCode overrides
are not inherited. Host tokens remain in private files referenced by SQLite;
a missing or damaged saved token requires repair instead of silent rotation.
Agents can access these files through the installation’s shared OS account. See [Security](https://docs.nimbot.link/security/).

Chromium binaries can be shared with `PLAYWRIGHT_BROWSERS_PATH`. Browser calls
use each agent's assigned `AGENT_BROWSER_PROFILE_DIR`, preserving cookies and
local storage across calls and Host restarts. Run one browser probe at a time
per agent because Chromium locks its profile while in use.

For a directly invoked Host, `AGENT_HOST_BIND_ADDRESS` accepts an IPv4 or IPv6
address (default `0.0.0.0`), and `AGENT_HOST_PORT` accepts 0–65535 (default 3001).
The Server overrides these with loopback and port zero, allowing the OS to choose
the port. A fresh Server schema omits Docker lifecycle metadata and rejects
previous Server databases without modifying them. Registration commits bot
identity and initial process intent together. Removal stops the Host, removes its
schedules and connection credentials, and leaves a tombstone. Agent directories
remain unless purge is explicitly selected.

| Path | Responsibility |
|---|---|
| `apps/server/` | Panel API, Telegram, registry, routing, and process management |
| `apps/agent-host/` | AI engine, tasks, and persistent workspace per agent process |
| `apps/panel/` | Administration UI |
| `packages/` | Shared code when needed by multiple apps |
| `infrastructure/docker/` | Application image Dockerfile |
| `tests/` | Integration and panel end-to-end tests |


## Shared Git credentials

The authenticated panel manages one HTTPS Git credential per server, shared by
all agents. Metadata and revisions live in `server.sqlite`; token values live in
private `git-secrets/` files. Saves use transactional metadata changes and cleanup
of unreferenced secret files. Backups preserve both.

The Server configures a Node.js Git credential helper in the explicit environment
of each Agent Host and local MCP launcher. Git invokes the helper in the child
process, where it reads current credentials for the requested HTTPS authority.
Replacements and disabling take effect on the next credential request. The Server
executes no agent Git commands. Local MCP package installations and Git operations
share these credentials for HTTPS Git requests; direct HTTP API and archive
downloads do not use the helper. Managed helper environment variables
take precedence over custom integration variables.
This follows the installation's shared trust model and preserves other Git
configuration, including existing credential helpers.

Local MCP integrations separate public configuration (`publicEnvironment`) from private variables (`environment`). Public values are stored in SQLite and can appear in tool schemas, results, and diagnostics. Private values remain in credential files and are filtered from discovered schemas and tool results and redacted from diagnostics. Both groups are passed to the MCP process; names must be unique across groups and their combined size and count obey the environment limits. Existing installations retain all saved variables as private. To expose a schema containing a configured public value (for example, a network enum), move that variable to the public group and test the connection again to discover compatible tools. JSONC imports continue to treat environment values as private.


### Skill libraries

Skills are filesystem packages managed through authenticated panel routes, with shared packages under `skills/.agents/skills/` and agent packages under `agents/<id>/workspace/.agents/skills/` in the state directory. The Agent Host receives only the shared library path in its explicit environment; its OpenCode adapter registers shared then agent sources and leaves loading to the native skill mechanism. Each new task starts an engine process that discovers current files. No skill content is injected into all prompts and no SQLite metadata registry is introduced.

Administrative ZIP and repository imports prepare packages below `.nimbot-skills-tmp/`, validate before publication and serialize writes. A replacement retains the previous directory until publication succeeds, with a small recovery record for interruption between directory renames. Runtime startup recovers interrupted writes before removing stale import data. Backups close the skills service and exclude its temporary root. Shared and agent libraries themselves are included. The fixed repository installer runs as an administrator-requested subprocess with a minimal environment and the existing Git helper; it does not accept shell commands or expose agent-generated shell execution in the Server.
