import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { WhatsAppAttachmentInput } from "./whatsapp-attachments.js";
import { isWhatsAppId, isWhatsAppMessageId } from "./whatsapp-identity.js";
import { whatsappContactsSchema } from "../../../../scripts/state-schema.mjs";

/** One owner message read from a verified webhook delivery. */
export interface WhatsAppInboundMessage {
  id: string;
  content: string;
  /** Meta's send time, in milliseconds. */
  sentAt: number;
  attachment?: WhatsAppAttachmentInput;
}

export interface WhatsAppIdentity {
  phoneNumberId: string;
  ownerId: string;
  credentialRef: string;
}

/**
 * Owner messages awaiting queue admission. Saving a message also opens the
 * 24-hour window, in the same transaction, before the webhook is acknowledged.
 */
export function openWhatsAppInbox(path: string, now: () => number = Date.now) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS whatsapp_incoming_messages (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL REFERENCES agents(id),
        phone_number_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        content TEXT NOT NULL,
        attachment TEXT,
        created_at INTEGER NOT NULL,
        handled_at INTEGER,
        UNIQUE(phone_number_id, message_id)
      );`);
    if (
      !db
        .prepare("PRAGMA table_info(whatsapp_incoming_messages)")
        .all()
        .some((column) => column.name === "contact_id")
    )
      db.exec(whatsappContactsSchema);
  } catch (error) {
    db.close();
    throw error;
  }
  return {
    /** Called only after signature and owner checks; recheck the saved connection inside the transaction. */
    accept(
      agentId: string,
      identity: WhatsAppIdentity,
      message: WhatsAppInboundMessage,
    ) {
      if (
        !isWhatsAppId(identity.phoneNumberId) ||
        !isWhatsAppId(identity.ownerId) ||
        !isWhatsAppMessageId(message.id) ||
        (!message.content.trim() &&
          !message.attachment?.document &&
          !message.attachment?.error) ||
        message.content.length > 4096 ||
        !Number.isSafeInteger(message.sentAt)
      )
        throw new Error("Invalid WhatsApp message");
      const attachment = message.attachment
        ? JSON.stringify(message.attachment)
        : null;
      db.exec("BEGIN IMMEDIATE");
      try {
        const connection = db
          .prepare(
            `SELECT 1 FROM agent_whatsapp_connections w
          JOIN agents a ON a.id = w.agent_id WHERE a.id = ? AND a.deleted_at IS NULL
          AND w.phone_number_id = ? AND w.owner_id = ? AND w.credential_ref = ?`,
          )
          .get(
            agentId,
            identity.phoneNumberId,
            identity.ownerId,
            identity.credentialRef,
          );
        if (!connection)
          throw new Error("WhatsApp connection is no longer current");
        const existing = db
          .prepare(
            `SELECT id, agent_id, owner_id, content, attachment
          FROM whatsapp_incoming_messages WHERE phone_number_id = ? AND message_id = ?`,
          )
          .get(identity.phoneNumberId, message.id);
        if (existing) {
          if (
            existing.agent_id !== agentId ||
            existing.owner_id !== identity.ownerId ||
            existing.content !== message.content ||
            existing.attachment !== attachment
          )
            throw new Error(
              "WhatsApp message identity conflicts with saved message",
            );
          db.exec("COMMIT");
          return { id: String(existing.id), duplicate: true };
        }
        const id = randomUUID();
        const received = now();
        db.prepare(
          `INSERT INTO whatsapp_incoming_messages
          (id, agent_id, phone_number_id, owner_id, message_id, content, attachment, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          agentId,
          identity.phoneNumberId,
          identity.ownerId,
          message.id,
          message.content,
          attachment,
          received,
        );
        // The window starts when the owner sent the message, never in the future.
        db.prepare(
          `UPDATE agent_whatsapp_connections SET last_inbound_at = max(coalesce(last_inbound_at, 0), ?)
          WHERE agent_id = ? AND phone_number_id = ? AND owner_id = ?`,
        ).run(
          Math.min(message.sentAt, received),
          agentId,
          identity.phoneNumberId,
          identity.ownerId,
        );
        db.exec("COMMIT");
        return { id, duplicate: false };
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    /**
     * A text message from a global listening contact; `from` is its `wa_id`.
     * The contact's own window is tracked with the contact, not the connection.
     */
    acceptContact(
      agentId: string,
      identity: Pick<WhatsAppIdentity, "phoneNumberId" | "credentialRef">,
      message: WhatsAppInboundMessage & { from: string },
      contactId: string,
    ) {
      if (
        !isWhatsAppId(identity.phoneNumberId) ||
        !isWhatsAppId(message.from) ||
        !isWhatsAppMessageId(message.id) ||
        message.content.length > 4096 ||
        message.attachment !== undefined
      )
        throw new Error("Invalid WhatsApp message");
      db.exec("BEGIN IMMEDIATE");
      try {
        const connection = db
          .prepare(
            `SELECT 1 FROM agent_whatsapp_connections w
          JOIN agents a ON a.id = w.agent_id WHERE a.id = ? AND a.deleted_at IS NULL
          AND a.global_listening = 1 AND w.phone_number_id = ? AND w.credential_ref = ?
          AND w.owner_id <> ?`,
          )
          .get(
            agentId,
            identity.phoneNumberId,
            identity.credentialRef,
            message.from,
          );
        if (!connection)
          throw new Error("WhatsApp connection is no longer current");
        const existing = db
          .prepare(
            `SELECT id, agent_id, owner_id, content, contact_id
          FROM whatsapp_incoming_messages WHERE phone_number_id = ? AND message_id = ?`,
          )
          .get(identity.phoneNumberId, message.id);
        if (existing) {
          if (
            existing.agent_id !== agentId ||
            existing.owner_id !== message.from ||
            existing.content !== message.content ||
            existing.contact_id !== contactId
          )
            throw new Error(
              "WhatsApp message identity conflicts with saved message",
            );
          db.exec("COMMIT");
          return { id: String(existing.id), duplicate: true };
        }
        const id = randomUUID();
        db.prepare(
          `INSERT INTO whatsapp_incoming_messages
          (id, agent_id, phone_number_id, owner_id, message_id, content, created_at, contact_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          agentId,
          identity.phoneNumberId,
          message.from,
          message.id,
          message.content,
          now(),
          contactId,
        );
        db.exec("COMMIT");
        return { id, duplicate: false };
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    pending(agentId: string) {
      const rows = db
        .prepare(
          `SELECT m.id, m.phone_number_id AS phoneNumberId, m.owner_id AS ownerId,
          m.message_id AS messageId, m.content, m.attachment, m.contact_id AS contactId
        FROM whatsapp_incoming_messages m JOIN agent_whatsapp_connections w
          ON w.agent_id = m.agent_id AND w.phone_number_id = m.phone_number_id
          AND (m.contact_id IS NOT NULL OR w.owner_id = m.owner_id)
        JOIN agents a ON a.id = m.agent_id
        WHERE m.agent_id = ? AND m.handled_at IS NULL AND a.deleted_at IS NULL ORDER BY m.rowid`,
        )
        .all(agentId) as unknown as {
        id: string;
        phoneNumberId: string;
        ownerId: string;
        messageId: string;
        content: string;
        attachment: string | null;
        contactId: string | null;
      }[];
      return rows.map(({ attachment, contactId, ...message }) => ({
        ...message,
        ...(contactId ? { contactId } : {}),
        ...(attachment
          ? { attachment: JSON.parse(attachment) as WhatsAppAttachmentInput }
          : {}),
      }));
    },
    markHandled(id: string) {
      db.prepare(
        "UPDATE whatsapp_incoming_messages SET handled_at = ? WHERE id = ?",
      ).run(now(), id);
    },
    close() {
      db.close();
    },
  };
}
