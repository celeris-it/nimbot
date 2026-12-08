import { randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { contactsSchema } from "../../../../scripts/state-schema.mjs";

export type ContactChannel = "telegram" | "discord" | "whatsapp";

export interface Contact {
  id: string;
  agentId: string;
  channel: ContactChannel;
  platformUserId: string;
  displayName: string;
  firstSeenAt: number;
  lastSeenAt: number;
  blockedAt: number | null;
  /** Set while a person handles the conversation; the agent does not answer. */
  handoffAt: number | null;
  handoffReason: string | null;
}

/** Messages a contact may send before the agent stops answering for a while. */
export const CONTACT_RATE_LIMITS = { perMinute: 6, perDay: 200 } as const;

export type ContactAdmission =
  | { status: "accepted"; contact: Contact }
  | { status: "blocked" }
  | { status: "handed_off"; contact: Contact }
  | { status: keyof typeof CONTACT_NOTICES; contact: Contact };

/** What a refused contact is told; a blocked contact is told nothing. */
export const CONTACT_NOTICES = {
  rate_limited:
    "You are sending messages too quickly. Wait a moment and try again.",
  over_budget:
    "I cannot answer more messages today. Please try again tomorrow.",
} as const;

const MINUTE = 60_000;
const DAY = 86_400_000;

function contactRow(row: Record<string, unknown>): Contact {
  return {
    id: String(row.id),
    agentId: String(row.agent_id),
    channel: row.channel as ContactChannel,
    platformUserId: String(row.platform_user_id),
    displayName: String(row.display_name),
    firstSeenAt: Number(row.first_seen_at),
    lastSeenAt: Number(row.last_seen_at),
    blockedAt: row.blocked_at == null ? null : Number(row.blocked_at),
    handoffAt: row.handoff_at == null ? null : Number(row.handoff_at),
    handoffReason:
      row.handoff_reason == null ? null : String(row.handoff_reason),
  };
}

/**
 * People who write to a global listening agent. A contact's ID is also the
 * Host key for its isolated conversation, so it is random and never derived
 * from platform identifiers.
 */
export function openContactStore(
  path: string,
  now: () => number = Date.now,
  /** True when the contact or its agent has used up today's token budget. */
  overBudget: (contact: Contact) => boolean = () => false,
) {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec(contactsSchema);
  } catch (error) {
    db.close();
    throw error;
  }
  function find(agentId: string, channel: ContactChannel, userId: string) {
    const row = db
      .prepare(
        "SELECT * FROM contacts WHERE agent_id = ? AND channel = ? AND platform_user_id = ?",
      )
      .get(agentId, channel, userId);
    return row ? contactRow(row) : undefined;
  }
  function get(agentId: string, contactId: string): Contact | undefined {
    const row = db
      .prepare("SELECT * FROM contacts WHERE id = ? AND agent_id = ?")
      .get(contactId, agentId);
    return row ? contactRow(row) : undefined;
  }
  /** Unfinished work would recreate the conversation after it is deleted. */
  function isAnswering(agentId: string, contactId: string): boolean {
    return !!db
      .prepare(
        `SELECT 1 FROM tasks WHERE agent_id = ? AND contact_id = ? AND status IN ('queued', 'running')
        UNION ALL SELECT 1 FROM whatsapp_incoming_messages
        WHERE agent_id = ? AND contact_id = ? AND handled_at IS NULL LIMIT 1`,
      )
      .get(agentId, contactId, agentId, contactId);
  }
  function sentSince(contactId: string, since: number) {
    return Number(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM tasks WHERE contact_id = ? AND created_at > ?",
        )
        .get(contactId, since)!.n,
    );
  }
  return {
    /** Records the contact, then decides whether its new message may become a task. */
    admit(input: {
      agentId: string;
      channel: ContactChannel;
      platformUserId: string;
      displayName: string;
    }): ContactAdmission {
      const at = now();
      const displayName = input.displayName.trim().slice(0, 128);
      db.prepare(
        `INSERT INTO contacts (id, agent_id, channel, platform_user_id, display_name, first_seen_at, last_seen_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(agent_id, channel, platform_user_id) DO UPDATE SET
          display_name = excluded.display_name, last_seen_at = excluded.last_seen_at`,
      ).run(
        `contact-${randomBytes(12).toString("hex")}`,
        input.agentId,
        input.channel,
        input.platformUserId,
        displayName,
        at,
        at,
      );
      const contact = find(input.agentId, input.channel, input.platformUserId)!;
      if (contact.blockedAt !== null) return { status: "blocked" };
      if (contact.handoffAt !== null) return { status: "handed_off", contact };
      if (
        sentSince(contact.id, at - MINUTE) >= CONTACT_RATE_LIMITS.perMinute ||
        sentSince(contact.id, at - DAY) >= CONTACT_RATE_LIMITS.perDay
      )
        return { status: "rate_limited", contact };
      if (overBudget(contact)) return { status: "over_budget", contact };
      return { status: "accepted", contact };
    },
    get,
    /** The contact still exists for this agent and channel identity and is not blocked. */
    isActive(
      agentId: string,
      contactId: string,
      channel: ContactChannel,
      platformUserId: string,
    ): boolean {
      const contact = get(agentId, contactId);
      return (
        !!contact &&
        contact.blockedAt === null &&
        contact.channel === channel &&
        contact.platformUserId === platformUserId
      );
    },
    list(agentId: string): Contact[] {
      return db
        .prepare(
          "SELECT * FROM contacts WHERE agent_id = ? ORDER BY last_seen_at DESC, id",
        )
        .all(agentId)
        .map(contactRow);
    },
    setBlocked(agentId: string, contactId: string, blocked: boolean): boolean {
      return (
        db
          .prepare(
            "UPDATE contacts SET blocked_at = ? WHERE id = ? AND agent_id = ?",
          )
          .run(blocked ? now() : null, contactId, agentId).changes === 1
      );
    },
    isAnswering,
    /** Contacts with saved messages and none since `before`. */
    staleConversations(agentId: string, before: number): string[] {
      return db
        .prepare(
          `SELECT c.id FROM contacts c WHERE c.agent_id = ?
          AND EXISTS (SELECT 1 FROM tasks t WHERE t.agent_id = c.agent_id AND t.contact_id = c.id)
          AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.agent_id = c.agent_id AND t.contact_id = c.id AND t.created_at >= ?)
          ORDER BY c.id`,
        )
        .all(agentId, before)
        .map((row) => String(row.id));
    },
    /**
     * Deletes the Server's copy of a contact's messages, answers, tool calls and
     * usage. The contact itself stays, so a block still applies.
     */
    deleteConversation(agentId: string, contactId: string): boolean {
      const scope =
        "SELECT id FROM tasks WHERE agent_id = ? AND contact_id = ?";
      db.exec("BEGIN IMMEDIATE");
      try {
        if (isAnswering(agentId, contactId)) {
          db.exec("ROLLBACK");
          return false;
        }
        for (const table of [
          "task_usage",
          "tool_invocations",
          "mcp_attempts",
          "approval_requests",
        ])
          db.prepare(`DELETE FROM ${table} WHERE task_id IN (${scope})`).run(
            agentId,
            contactId,
          );
        db.prepare(
          "DELETE FROM tasks WHERE agent_id = ? AND contact_id = ?",
        ).run(agentId, contactId);
        db.prepare(
          "DELETE FROM whatsapp_incoming_messages WHERE agent_id = ? AND contact_id = ?",
        ).run(agentId, contactId);
        db.prepare(
          "DELETE FROM contact_messages WHERE agent_id = ? AND contact_id = ?",
        ).run(agentId, contactId);
        db.exec("COMMIT");
        return true;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    /** Pauses the agent for this contact until the owner resumes it; true when newly paused. */
    requestHuman(agentId: string, contactId: string, reason: string): boolean {
      return (
        db
          .prepare(
            "UPDATE contacts SET handoff_at = ?, handoff_reason = ? WHERE id = ? AND agent_id = ? AND handoff_at IS NULL",
          )
          .run(now(), reason.trim().slice(0, 500) || null, contactId, agentId)
          .changes === 1
      );
    },
    resumeAgent(agentId: string, contactId: string): boolean {
      return (
        db
          .prepare(
            "UPDATE contacts SET handoff_at = NULL, handoff_reason = NULL WHERE id = ? AND agent_id = ?",
          )
          .run(contactId, agentId).changes === 1
      );
    },
    /** A message the agent did not handle, kept for the owner; duplicates by external ID are ignored. */
    recordMessage(
      contact: Pick<Contact, "id" | "agentId">,
      direction: "in" | "out",
      content: string,
      externalId?: string,
    ) {
      const text = content.trim().slice(0, 4096);
      if (!text) return;
      db.prepare(
        `INSERT OR IGNORE INTO contact_messages (id, agent_id, contact_id, direction, external_id, content, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        randomUUID(),
        contact.agentId,
        contact.id,
        direction,
        externalId ?? null,
        text,
        now(),
      );
    },
    /** Messages exchanged while a person handled the conversation, oldest first. */
    handoffMessages(agentId: string, contactId: string, limit = 100) {
      return db
        .prepare(
          `SELECT * FROM (SELECT rowid, id, direction, content, created_at FROM contact_messages
          WHERE agent_id = ? AND contact_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)
          ORDER BY created_at, rowid`,
        )
        .all(agentId, contactId, limit)
        .map((row) => ({
          id: String(row.id),
          direction: row.direction as "in" | "out",
          content: String(row.content),
          createdAt: Number(row.created_at),
        }));
    },
    close() {
      db.close();
    },
  };
}
export type ContactStore = ReturnType<typeof openContactStore>;
