# Nimbot

**Your AI agents, on your own server.**

Nimbot is a self-hosted app for running AI agents. Create and manage them in a web panel, then give them tasks through the panel chat or private Telegram, Discord, or WhatsApp messages. Each agent keeps its own files and conversation history and can continue working while you’re offline.

The self-hosted app is free. You provide the server and AI provider connection.

![Nimbot dashboard in dark mode showing four sample agents, model usage, and provider quotas](https://docs.nimbot.link/dashboard.png)

## Get started

1. [Install Nimbot with Docker](https://docs.nimbot.link/installation/). If you're coming from the older per-agent Docker layout, [start with a new data volume](https://docs.nimbot.link/installation/) and keep your old data.
2. Open the installer’s activation link and create the first administrator account, or sign in if one is already configured. Installations upgraded from a single panel password sign in as `admin`. Create an agent. From the agent's **Telegram**, **Discord**, or **WhatsApp** page, connect a bot or a WhatsApp Business number. You can connect several.
3. Connect a provider from **AI providers**. Under **Model and usage**, choose a model for your agent or use the default.
4. Send the bot a private message from the owner account you configured. The first message links your chat and starts your first task.

See the [first-agent setup guide](https://docs.nimbot.link/first-agent/) for step-by-step instructions.

## What you can do

- Connect [local models](https://docs.nimbot.link/ai-providers/) through **AI providers → Local providers**. Run Ollama, LM Studio, vLLM or an OpenAI-compatible server separately. Each agent can use a different local or hosted model. An explicit local selection stays selected if the server becomes unavailable.

- Chat with agents directly from the panel using the floating chat button. Choose an agent, send text, and review completed replies and approvals. Unread reply counters appear on the chat button and agent selector, including replies received while this browser was closed. Reading progress is saved in this browser and shared between its tabs; existing history starts as read on the first visit. Expand the floating chat into a large modal (full screen on mobile) and restore it without losing your draft or reading position. Agent replies support Markdown formatting, including links, lists, tables, and code blocks. The conversation combines direct web, Telegram, Discord, and WhatsApp tasks using the agent’s shared context; replies also return to the channel where each task started. Web chat works without a connected bot. Historical responses appear when saved data is available. Web chat supports creating and managing schedules without a connected bot; their results are saved in the panel chat. Web chat supports sending and receiving up to five files per message or response (10 MiB per file, 25 MiB total). Send files with or without text and download them from the saved conversation, even while the agent is stopped. Images are supplied as workspace files for the agent to inspect with its available tools. Unsent file selections stay in this browser tab; unused uploaded files expire after 24 hours. Streaming replies are not supported.

- Switch an agent between OpenCode Plan and Build with `/plan` and `/build` in web chat, Telegram, Discord, or WhatsApp. Add instructions after the command to run a task in that mode. The choice is shared across chats and survives restarts; queued tasks keep their original mode. Schedules, webhooks, and delegations use Build. Plan retains enabled application tools and MCP access, which can make external changes. [Planning and execution](https://docs.nimbot.link/operations/#plan-and-build)

- Connect a WhatsApp number through Meta's official WhatsApp Cloud API. Nimbot answers only the configured owner number and needs a public HTTPS URL so Meta can deliver webhooks. WhatsApp allows replies only within 24 hours of your last message to the agent; outside that window results, schedules, and notifications stay in the panel. [WhatsApp setup](https://docs.nimbot.link/whatsapp/)
- Create a customer-facing agent by selecting **Allow replies to all users** when you create it. You can't change this setting later. The agent answers anyone who writes to its Telegram or Discord bot or its WhatsApp number, and each person gets a separate conversation. It answers up to four conversations at once. It has no terminal, files, memory, schedules, or other agents, even in your own chat. Its MCP tools stay off until you enable them one at a time. Add business reference information, set daily token limits per user and for all users, and review, block, or delete conversations in **Contacts**. You can also delete idle conversations automatically. When someone asks for a person, the agent stops answering them and notifies you, and you reply from **Contacts**. Users can get the agent to reveal its instructions, rules, and reference information. [Customer-facing agents](https://docs.nimbot.link/customer-agents/)
- Ask an agent to work with files, run terminal commands, or use a browser. Send documents and receive generated files in the same chat. Send individual Telegram photos, with or without instructions, for the agent to analyze using an image-capable model.
- Queue tasks, follow progress, and review results or cancel active work. The panel shows recent executions and model usage.
- Write Markdown rules shared by every agent in **Rules**, or rules for one agent in its own **Rules** section. Agent rules take precedence over shared rules, and changes apply from the next task. Rules guide the model; tool approvals still apply.
- Create reusable **Skills** shared by all agents or specific to one agent. Edit Markdown and supporting files in the panel, import ZIP packages, or install skills from repositories. An agent’s own skill overrides a shared skill with the same identifier. Skills load on demand; changes are available from the next task. [Skills](https://docs.nimbot.link/skills/)
- Run saved prompts on a schedule or trigger them from another service with a webhook. Scheduled and webhook runs can use the MCP integrations enabled for their agent, following the same approval rules as chat. Agents manage their own schedules without confirmation; persistent one-time schedules wait through outages and can be deleted by the agent after verifying success. [Scheduled tasks](https://docs.nimbot.link/schedules/)
- Create, download, validate, and restore installation backups in **Settings → Backups**. Operations briefly pause agents and integrations. Backups exclude managed runtime temporary files and engine caches. Restores require the same Nimbot build and may download dependencies again. Keep deployment configuration and the Docker image separately. [Backups and recovery](https://docs.nimbot.link/backups/)
- Inspect persistent MCP history from each integration: connection tests, discovery and tool execution share an attempt reference with logs and model diagnostics. History retains seven days and at most 5,000 attempts globally, including when logging is disabled.
- Connect HTTPS and local `npx`, `pnpm dlx`, or `uvx` MCP tools. Local integrations start in the background when enabled and at application startup, and share one persistent process across authorized agents. Monitor readiness and bounded restart attempts in the panel, configure shared credentials or public and private environment variables, and manage per-agent access. Successful setup and connection tests save and enable new compatible tools automatically; individual tools can be disabled afterward. Enabled tools run without chat approval by default, including writes. Agents can also hand off work to other agents with owner approval. [Application tools](ARCHITECTURE.md#application-tools)

- Share one installation with several people. Administrators invite others from **Users** with single-use links that expire after seven days, choose each person's role, and can disable accounts or reset passwords. A member sees and manages only the agents they own; administrators manage every agent and the installation-wide settings (AI providers, MCP catalog, Git credentials, shared rules and skills, backups). Accounts are an organizational separation, not isolation: see [Security limitations](#security-limitations).

- Let an agent create other agents. An administrator enables **Can create agents** on the agent's **Access** page. The agent then gets an `agent_create` tool in its owner chats, and each creation asks the owner for approval, like delegations. New agents start without Telegram, Discord, or WhatsApp; a person connects them from the panel. New agents belong to the creating agent's owner, can't create agents themselves, and one agent can have at most ten created agents at a time. Add a Deny rule for `agent.create` with target `new-agent` on **Approvals** to block it.

- Configure shared HTTPS Git credentials in the panel for agents to clone, fetch, pull and push private repositories. Credentials are selected by server and apply to all agents and local MCP integrations that invoke Git over HTTPS. [Git credentials](https://docs.nimbot.link/git/)

## Panel language

The web panel supports English and Spanish. It uses the first supported language in your browser preferences and defaults to English. Choose a language on the sign-in page or in **Settings → Language** to save it for this browser.

## Architecture

Docker runs the panel, server, and one process per agent in a single non-root container. SQLite and agent workspaces are stored in a persistent Docker volume. [Architecture and storage](ARCHITECTURE.md)

## Security limitations

Agents and the server share one OS account. An agent with terminal access can read or change other agents’ files and access installation secrets, including those of agents that belong to other panel users. Panel accounts only control what each person sees and manages in the panel. Use separate installations when you need isolation between people. A customer-facing agent has no terminal or files, but every user can see what its instructions, rules, reference information, and enabled MCP tools give it. [Security limitations](https://docs.nimbot.link/security/)

## Documentation

- [Installation](https://docs.nimbot.link/installation/)
- [Upgrades and uninstall](https://docs.nimbot.link/upgrade/)
- [Everyday operations and backups](https://docs.nimbot.link/operations/)
- [Troubleshooting](https://docs.nimbot.link/troubleshooting/)
- [Development and contributing](CONTRIBUTING.md)

## Future work

The [roadmap](https://docs.nimbot.link/roadmap/) lists deferred features, including more messaging options, stronger isolation, and managed hosting.

## License

Nimbot is released under the [Apache License 2.0](LICENSE).
