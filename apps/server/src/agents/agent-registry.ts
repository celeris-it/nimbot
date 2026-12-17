import { DatabaseSync } from "node:sqlite";
import type { HostTaskInstructions } from "../host/host-tasks.js";
import { agentRules, formatRules } from "./agent-rules.js";
import { isDiscordId } from "../discord/discord-identity.js";
import { isWhatsAppId } from "../whatsapp/whatsapp-identity.js";
import { WHATSAPP_CREDENTIAL_REF } from "../whatsapp/whatsapp-secret.js";
import { prepareStateSchema } from "../../../../scripts/state-schema.mjs";

export interface DiscordConnection {
  botId: string;
  botUsername: string;
  ownerId: string;
  credentialRef: string;
}
export class DiscordBotAlreadyAssigned extends Error {
  constructor() {
    super("Discord bot is already assigned to another agent");
  }
}
export interface WhatsAppConnection {
  phoneNumberId: string;
  /** Digits of the agent's own WhatsApp number, as reported by Meta. */
  displayNumber: string;
  /** The owner's `wa_id`. */
  ownerId: string;
  credentialRef: string;
  verifyToken: string;
}
export class WhatsAppNumberAlreadyAssigned extends Error {
  constructor() {
    super("WhatsApp number is already assigned to another agent");
  }
}
export interface RegisteredAgent {
  id: string;
  name: string;
  ownerId: number | null;
  instructions: string;
  botId: number | null;
  botUsername: string | null;
  credentialRef: string | null;
  /** Fixed at creation: answers any private chat with tools and capabilities locked down. */
  globalListening: boolean;
  /** Business information a global listening agent answers from; visible to every contact. */
  referenceText: string;
  /** Daily token budgets for contact tasks, one contact and all contacts; null is unlimited. */
  contactTokenBudget: number | null;
  contactsTokenBudget: number | null;
  /** Days without messages after which a contact's conversation is deleted; null keeps it. */
  contactRetentionDays: number | null;
  /** Panel account that manages the agent; null until an administrator adopts it. */
  ownerUserId: string | null;
  /** Administrator-granted permission to create agents through the `agent.create` tool. */
  canCreateAgents: boolean;
  /** The agent whose tool call created this agent, if any. */
  createdByAgentId: string | null;
}

/** Identifies the tool invocation that created an agent, so a replay returns the same agent. */
export interface AgentCreationSource {
  agentId: string;
  taskId: string;
  invocationId: string;
}

/** Settings that only a global listening agent has. */
export type GlobalAgentSettings = Pick<
  RegisteredAgent,
  | "referenceText"
  | "contactTokenBudget"
  | "contactsTokenBudget"
  | "contactRetentionDays"
>;

export const AGENT_REFERENCE_LIMIT = 32_000;

/** Metadata only; provider and Telegram tokens never enter the registry. */
export function openAgentRegistry(path: string) {
  if (path !== ":memory:")
    prepareStateSchema(path, "server-process", { legacy: false });
  const db = new DatabaseSync(path);
  try {
    if (path === ":memory:")
      prepareStateSchema(db, "server-process", { legacy: false });
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON");
  } catch (error) {
    db.close();
    throw error;
  }
  const columns =
    "id, name, owner_id AS ownerId, instructions, bot_id AS botId, bot_username AS botUsername, credential_ref AS credentialRef, global_listening AS globalListening, reference_text AS referenceText, contact_token_budget AS contactTokenBudget, contacts_token_budget AS contactsTokenBudget, contact_retention_days AS contactRetentionDays, owner_user_id AS ownerUserId, can_create_agents AS canCreateAgents, created_by_agent_id AS createdByAgentId";
  const userId = (value: string | null | undefined) => {
    if (value != null && !/^[a-f0-9-]{36}$/.test(value))
      throw new Error("Invalid panel user");
    return value ?? null;
  };
  function assertBotAvailable(id: string, botId: number) {
    // Refuse accidental bot reuse, including a chat binding that outlived its agent row.
    if (
      db
        .prepare(
          "SELECT agent_id FROM chat_bindings WHERE bot_id = ? AND agent_id <> ?",
        )
        .get(botId, id)
    )
      throw new Error("Bot is already assigned to another agent");
    const other = db
      .prepare("SELECT id FROM agents WHERE bot_id = ? AND id <> ?")
      .get(botId, id);
    if (other) throw new Error("Bot is already assigned to another agent");
  }
  const rules = agentRules(db);
  return {
    rules,
    /** Everything the owner configured to guide this agent's next task. */
    taskInstructions(id: string): HostTaskInstructions {
      return {
        sharedRules: formatRules(rules.list(null)),
        instructions: this.get(id)?.instructions ?? "",
        agentRules: formatRules(rules.list(id)),
        reference: this.get(id)?.referenceText ?? "",
      };
    },
    getDiscordConnection(id: string): DiscordConnection | undefined {
      return db
        .prepare(
          `SELECT d.bot_id AS botId, d.bot_username AS botUsername,
        d.owner_id AS ownerId, d.credential_ref AS credentialRef
        FROM agent_discord_connections d JOIN agents a ON a.id = d.agent_id
        WHERE a.id = ? AND a.deleted_at IS NULL`,
        )
        .get(id) as unknown as DiscordConnection | undefined;
    },
    /** Compare the previous reference so overlapping edits cannot overwrite each other. */
    setDiscordConnection(
      id: string,
      connection: DiscordConnection,
      expectedRef: string | null,
    ) {
      if (
        !isDiscordId(connection.botId) ||
        !isDiscordId(connection.ownerId) ||
        !connection.botUsername ||
        connection.botUsername.length > 32 ||
        !/^file:discord-[a-f0-9-]{36}$/.test(connection.credentialRef)
      )
        throw new Error("Invalid Discord connection");
      const result = db
        .prepare(
          `INSERT INTO agent_discord_connections
        (agent_id, bot_id, bot_username, owner_id, credential_ref)
        SELECT id, ?, ?, ?, ? FROM agents WHERE id = ? AND deleted_at IS NULL
        AND (SELECT credential_ref FROM agent_discord_connections WHERE agent_id = ?) IS ?
        AND NOT EXISTS (
          SELECT 1 FROM agent_discord_connections WHERE bot_id = ? AND agent_id <> ?
        )
        ON CONFLICT(agent_id) DO UPDATE SET bot_id = excluded.bot_id,
        bot_username = excluded.bot_username, owner_id = excluded.owner_id,
        credential_ref = excluded.credential_ref`,
        )
        .run(
          connection.botId,
          connection.botUsername,
          connection.ownerId,
          connection.credentialRef,
          id,
          id,
          expectedRef,
          connection.botId,
          id,
        );
      if (!result.changes) {
        const assigned = db
          .prepare(
            "SELECT 1 FROM agent_discord_connections WHERE bot_id = ? AND agent_id <> ?",
          )
          .get(connection.botId, id);
        if (assigned) throw new DiscordBotAlreadyAssigned();
        throw new Error("Discord connection changed or agent is unavailable");
      }
    },
    removeDiscordConnection(id: string, expectedRef: string) {
      const result = db
        .prepare(
          "DELETE FROM agent_discord_connections WHERE agent_id = ? AND credential_ref = ?",
        )
        .run(id, expectedRef);
      if (!result.changes)
        throw new Error("Discord connection changed or is unavailable");
    },
    getWhatsAppConnection(
      id: string,
    ): (WhatsAppConnection & { lastInboundAt: number | null }) | undefined {
      return db
        .prepare(
          `SELECT w.phone_number_id AS phoneNumberId, w.display_number AS displayNumber,
        w.owner_id AS ownerId, w.credential_ref AS credentialRef, w.verify_token AS verifyToken,
        w.last_inbound_at AS lastInboundAt
        FROM agent_whatsapp_connections w JOIN agents a ON a.id = w.agent_id
        WHERE a.id = ? AND a.deleted_at IS NULL`,
        )
        .get(id) as unknown as
        (WhatsAppConnection & { lastInboundAt: number | null }) | undefined;
    },
    /** Compare the previous reference so overlapping edits cannot overwrite each other. */
    setWhatsAppConnection(
      id: string,
      connection: WhatsAppConnection,
      expectedRef: string | null,
    ) {
      if (
        !isWhatsAppId(connection.phoneNumberId) ||
        !isWhatsAppId(connection.ownerId) ||
        !isWhatsAppId(connection.displayNumber) ||
        connection.ownerId === connection.displayNumber ||
        !/^[A-Za-z0-9_-]{43}$/.test(connection.verifyToken) ||
        !WHATSAPP_CREDENTIAL_REF.test(connection.credentialRef)
      )
        throw new Error("Invalid WhatsApp connection");
      // A different number or owner starts a new 24-hour window.
      const result = db
        .prepare(
          `INSERT INTO agent_whatsapp_connections
        (agent_id, phone_number_id, display_number, owner_id, credential_ref, verify_token)
        SELECT id, ?, ?, ?, ?, ? FROM agents WHERE id = ? AND deleted_at IS NULL
        AND (SELECT credential_ref FROM agent_whatsapp_connections WHERE agent_id = ?) IS ?
        AND NOT EXISTS (
          SELECT 1 FROM agent_whatsapp_connections WHERE phone_number_id = ? AND agent_id <> ?
        )
        ON CONFLICT(agent_id) DO UPDATE SET phone_number_id = excluded.phone_number_id,
        display_number = excluded.display_number, owner_id = excluded.owner_id,
        credential_ref = excluded.credential_ref, verify_token = excluded.verify_token,
        last_inbound_at = CASE WHEN phone_number_id = excluded.phone_number_id
          AND owner_id = excluded.owner_id THEN last_inbound_at ELSE NULL END`,
        )
        .run(
          connection.phoneNumberId,
          connection.displayNumber,
          connection.ownerId,
          connection.credentialRef,
          connection.verifyToken,
          id,
          id,
          expectedRef,
          connection.phoneNumberId,
          id,
        );
      if (!result.changes) {
        const assigned = db
          .prepare(
            "SELECT 1 FROM agent_whatsapp_connections WHERE phone_number_id = ? AND agent_id <> ?",
          )
          .get(connection.phoneNumberId, id);
        if (assigned) throw new WhatsAppNumberAlreadyAssigned();
        throw new Error("WhatsApp connection changed or agent is unavailable");
      }
    },
    removeWhatsAppConnection(id: string, expectedRef: string) {
      const result = db
        .prepare(
          "DELETE FROM agent_whatsapp_connections WHERE agent_id = ? AND credential_ref = ?",
        )
        .run(id, expectedRef);
      if (!result.changes)
        throw new Error("WhatsApp connection changed or is unavailable");
    },
    /** Opens the 24-hour customer service window for the current owner only. */
    recordWhatsAppInbound(
      id: string,
      phoneNumberId: string,
      ownerId: string,
      at: number,
    ) {
      db.prepare(
        `UPDATE agent_whatsapp_connections SET last_inbound_at = max(coalesce(last_inbound_at, 0), ?)
        WHERE agent_id = ? AND phone_number_id = ? AND owner_id = ?`,
      ).run(at, id, phoneNumberId, ownerId);
    },
    getOwnerChat(id: string): number | undefined {
      const row = db
        .prepare(
          `SELECT b.chat_id FROM chat_bindings b
        JOIN agents a ON a.id = b.agent_id AND a.bot_id = b.bot_id AND a.owner_id = b.owner_id
        WHERE a.id = ?`,
        )
        .get(id);
      const chatId = row?.chat_id;
      return typeof chatId === "number" &&
        Number.isSafeInteger(chatId) &&
        chatId > 0
        ? chatId
        : undefined;
    },
    getHostCredentialRef(id: string): string | undefined {
      return db
        .prepare(
          "SELECT credential_ref FROM agent_host_credentials WHERE agent_id = ?",
        )
        .get(id)?.credential_ref as string | undefined;
    },
    registerLinkedAgent(
      agent: {
        id: string;
        name: string;
        ownerId: number;
        instructions: string;
        globalListening?: boolean;
        ownerUserId?: string | null;
      },
      bot: { id: number; username: string },
      credentialRef: string,
    ) {
      const name = agent.name.trim();
      if (
        !/^[a-z0-9][a-z0-9-]{0,47}$/.test(agent.id) ||
        !name ||
        name.length > 128 ||
        agent.instructions.length > 4000 ||
        !Number.isSafeInteger(agent.ownerId) ||
        agent.ownerId <= 0 ||
        !Number.isSafeInteger(bot.id) ||
        bot.id <= 0 ||
        !/^[A-Za-z0-9_]{1,64}$/.test(bot.username) ||
        !/^file:telegram-[a-f0-9-]{36}$/.test(credentialRef)
      )
        throw new Error("Invalid linked agent settings");
      db.exec("BEGIN IMMEDIATE");
      try {
        assertBotAvailable(agent.id, bot.id);
        db.prepare(
          "INSERT INTO agents (id, name, owner_id, instructions, bot_id, bot_username, credential_ref, global_listening, owner_user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ).run(
          agent.id,
          name,
          agent.ownerId,
          agent.instructions,
          bot.id,
          bot.username,
          credentialRef,
          agent.globalListening ? 1 : 0,
          userId(agent.ownerUserId),
        );
        db.prepare(
          "INSERT INTO agent_processes (agent_id, desired_state) VALUES (?, 'stopped')",
        ).run(agent.id);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    linkTelegram(
      id: string,
      ownerId: number,
      bot: { id: number; username: string },
      credentialRef: string,
    ) {
      db.exec("BEGIN IMMEDIATE");
      try {
        assertBotAvailable(id, bot.id);
        const result = db
          .prepare(
            `UPDATE agents SET owner_id = ?, bot_id = ?, bot_username = ?, credential_ref = ?
          WHERE id = ? AND deleted_at IS NULL AND bot_id IS NULL AND credential_ref IS NULL`,
          )
          .run(ownerId, bot.id, bot.username, credentialRef, id);
        if (!result.changes)
          throw new Error("Agent is unavailable or Telegram is already linked");
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    createPending(agent: {
      id: string;
      name: string;
      ownerId?: number;
      instructions?: string;
      globalListening?: boolean;
      ownerUserId?: string | null;
      createdBy?: AgentCreationSource;
    }) {
      const name = agent.name.trim();
      const instructions = agent.instructions ?? "";
      if (
        !agent.id ||
        !name ||
        name.length > 128 ||
        instructions.length > 4000 ||
        (agent.ownerId !== undefined &&
          (!Number.isSafeInteger(agent.ownerId) || agent.ownerId <= 0)) ||
        (agent.createdBy && agent.globalListening)
      )
        throw new Error("Invalid agent settings");
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare(
          `INSERT INTO agents (id, name, owner_id, instructions, global_listening, owner_user_id,
          created_by_agent_id, created_by_task_id, created_by_invocation_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          agent.id,
          name,
          agent.ownerId ?? null,
          instructions,
          agent.globalListening ? 1 : 0,
          userId(agent.ownerUserId),
          agent.createdBy?.agentId ?? null,
          agent.createdBy?.taskId ?? null,
          agent.createdBy?.invocationId ?? null,
        );
        db.prepare(
          "INSERT INTO agent_processes (agent_id, desired_state) VALUES (?, 'stopped')",
        ).run(agent.id);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    /** Global settings are kept when omitted. */
    updateSettings(
      id: string,
      name: string,
      instructions: string,
      global?: GlobalAgentSettings,
    ) {
      const normalized = name.trim();
      const budget = (value: number | null | undefined) =>
        value == null || (Number.isSafeInteger(value) && value > 0);
      if (
        !normalized ||
        normalized.length > 128 ||
        instructions.length > 4000 ||
        (global?.referenceText.length ?? 0) > AGENT_REFERENCE_LIMIT ||
        !budget(global?.contactTokenBudget) ||
        !budget(global?.contactsTokenBudget) ||
        !(
          global?.contactRetentionDays == null ||
          (Number.isSafeInteger(global.contactRetentionDays) &&
            global.contactRetentionDays >= 1 &&
            global.contactRetentionDays <= 3650)
        )
      )
        throw new Error("Invalid agent settings");
      const result = global
        ? db
            .prepare(
              `UPDATE agents SET name = ?, instructions = ?, reference_text = ?,
              contact_token_budget = ?, contacts_token_budget = ?, contact_retention_days = ? WHERE id = ?`,
            )
            .run(
              normalized,
              instructions,
              global.referenceText,
              global.contactTokenBudget,
              global.contactsTokenBudget,
              global.contactRetentionDays,
              id,
            )
        : db
            .prepare(
              "UPDATE agents SET name = ?, instructions = ? WHERE id = ?",
            )
            .run(normalized, instructions, id);
      if (!result.changes) throw new Error("Agent is not registered");
    },
    bindBot(id: string, botId: number, botUsername: string) {
      assertBotAvailable(id, botId);
      const result = db
        .prepare("UPDATE agents SET bot_id = ?, bot_username = ? WHERE id = ?")
        .run(botId, botUsername, id);
      if (!result.changes) throw new Error("Agent is not registered");
    },
    setCredentialRef(id: string, ref: string) {
      const result = db
        .prepare("UPDATE agents SET credential_ref = ? WHERE id = ?")
        .run(ref, id);
      if (!result.changes) throw new Error("Agent is not registered");
    },
    get(id: string): RegisteredAgent | undefined {
      const row = db
        .prepare(
          `SELECT ${columns} FROM agents WHERE id = ? AND deleted_at IS NULL`,
        )
        .get(id) as unknown as
        | (Omit<RegisteredAgent, "globalListening" | "canCreateAgents"> & {
            globalListening: number;
            canCreateAgents: number;
          })
        | undefined;
      return (
        row && {
          ...row,
          globalListening: row.globalListening === 1,
          canCreateAgents: row.canCreateAgents === 1,
        }
      );
    },
    /** Assigns the panel account that manages an agent. */
    setOwnerUser(id: string, ownerUserId: string) {
      const result = db
        .prepare(
          "UPDATE agents SET owner_user_id = ? WHERE id = ? AND deleted_at IS NULL",
        )
        .run(userId(ownerUserId), id);
      if (!result.changes) throw new Error("Agent is not registered");
    },
    /** Gives agents without a panel owner, such as those created before accounts, to an administrator. */
    adoptUnownedAgents(ownerUserId: string): number {
      return Number(
        db
          .prepare(
            "UPDATE agents SET owner_user_id = ? WHERE owner_user_id IS NULL AND deleted_at IS NULL",
          )
          .run(userId(ownerUserId)).changes,
      );
    },
    /** Global listening agents never receive the permission. */
    setCanCreateAgents(id: string, allowed: boolean) {
      const result = db
        .prepare(
          "UPDATE agents SET can_create_agents = ? WHERE id = ? AND deleted_at IS NULL AND (global_listening = 0 OR ? = 0)",
        )
        .run(allowed ? 1 : 0, id, allowed ? 1 : 0);
      if (!result.changes) throw new Error("Agent is unavailable");
    },
    /** The agent a tool invocation already created, including one deleted since. */
    findCreatedByInvocation(
      taskId: string,
      invocationId: string,
    ): { id: string; name: string; deleted: boolean } | undefined {
      const row = db
        .prepare(
          "SELECT id, name, deleted_at AS deletedAt FROM agents WHERE created_by_task_id = ? AND created_by_invocation_id = ?",
        )
        .get(taskId, invocationId) as
        { id: string; name: string; deletedAt: number | null } | undefined;
      return (
        row && { id: row.id, name: row.name, deleted: row.deletedAt !== null }
      );
    },
    /** Live agents created through another agent's tool calls. */
    countCreatedBy(agentId: string): number {
      return Number(
        db
          .prepare(
            "SELECT count(*) AS total FROM agents WHERE created_by_agent_id = ? AND deleted_at IS NULL",
          )
          .get(agentId)?.total ?? 0,
      );
    },
    /** Retires a stopped, removed Host while retaining the agent row as a data tombstone. */
    finishAgentDeletion(id: string): {
      botCredentialRef: string | null;
      hostCredentialRef: string | null;
    } {
      db.exec("BEGIN IMMEDIATE");
      try {
        const agent = db
          .prepare(
            "SELECT credential_ref FROM agents WHERE id = ? AND deleted_at IS NULL",
          )
          .get(id);
        const resourcesRemain = !!db
          .prepare("SELECT agent_id FROM agent_processes WHERE agent_id = ?")
          .get(id);
        if (!agent || resourcesRemain)
          throw new Error("Agent resources must be removed before deletion");
        if (
          db
            .prepare(
              "SELECT agent_id FROM agent_discord_connections WHERE agent_id = ?",
            )
            .get(id)
        )
          throw new Error(
            "Remove the Discord connection before deleting the agent",
          );
        if (
          db
            .prepare(
              "SELECT agent_id FROM agent_whatsapp_connections WHERE agent_id = ?",
            )
            .get(id)
        )
          throw new Error(
            "Remove the WhatsApp connection before deleting the agent",
          );
        const hostRef = db
          .prepare(
            "SELECT credential_ref FROM agent_host_credentials WHERE agent_id = ?",
          )
          .get(id);
        db.prepare("DELETE FROM chat_bindings WHERE agent_id = ?").run(id);
        db.prepare("DELETE FROM agent_host_credentials WHERE agent_id = ?").run(
          id,
        );
        db.prepare(
          "UPDATE agents SET bot_id = NULL, bot_username = NULL, credential_ref = NULL, deleted_at = ? WHERE id = ?",
        ).run(Date.now(), id);
        db.exec("COMMIT");
        return {
          botCredentialRef: (agent.credential_ref as string | null) ?? null,
          hostCredentialRef:
            (hostRef?.credential_ref as string | undefined) ?? null,
        };
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    listIds(): string[] {
      return (
        db
          .prepare(
            "SELECT id FROM agents WHERE deleted_at IS NULL ORDER BY rowid",
          )
          .all() as unknown as {
          id: string;
        }[]
      ).map((row) => row.id);
    },
    close() {
      db.close();
    },
  };
}
