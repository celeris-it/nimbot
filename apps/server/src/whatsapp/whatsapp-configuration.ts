import { randomBytes } from "node:crypto";
import {
  WhatsAppNumberAlreadyAssigned,
  type openAgentRegistry,
} from "../agents/agent-registry.js";
import type {
  openWhatsAppSecrets,
  WhatsAppCredentials,
} from "./whatsapp-secret.js";
import {
  isWhatsAppAccessToken,
  isWhatsAppAppSecret,
  isWhatsAppId,
  verifyWhatsAppNumber,
  whatsAppDigits,
} from "./whatsapp-identity.js";

export class WhatsAppOwnerIsAgentNumber extends Error {
  constructor() {
    super("The owner number must differ from the agent's WhatsApp number");
  }
}

export interface WhatsAppSettings {
  phoneNumberId: string;
  accessToken: string;
  appSecret: string;
  /** The owner's number; any formatting is reduced to the `wa_id` digits. */
  ownerNumber: string;
}

/** Everything the Server needs to answer the bound owner through Meta. */
export interface WhatsAppTarget {
  phoneNumberId: string;
  ownerId: string;
  credentials: WhatsAppCredentials;
  isCurrent(): boolean;
}

/** Server-only configuration operations; panel authentication belongs at the route. */
export function createWhatsAppConfiguration(
  registry: ReturnType<typeof openAgentRegistry>,
  secrets: Awaited<ReturnType<typeof openWhatsAppSecrets>>,
  verify = verifyWhatsAppNumber,
) {
  async function erase(ref: string) {
    try {
      await secrets.remove(ref);
      return true;
    } catch {
      return false;
    }
  }
  return {
    async configure(id: string, settings: WhatsAppSettings) {
      const ownerId = whatsAppDigits(settings.ownerNumber);
      if (!isWhatsAppId(ownerId)) throw new Error("Invalid WhatsApp owner");
      if (!isWhatsAppId(settings.phoneNumberId))
        throw new Error("Invalid WhatsApp phone number ID");
      if (!isWhatsAppAccessToken(settings.accessToken))
        throw new Error("Invalid WhatsApp access token");
      if (!isWhatsAppAppSecret(settings.appSecret))
        throw new Error("Invalid WhatsApp App Secret");
      if (!registry.get(id)) throw new Error("Agent is unavailable");
      const previous = registry.getWhatsAppConnection(id);
      const number = await verify(settings.phoneNumberId, settings.accessToken);
      // Answering our own number would echo every reply back as a new task.
      if (number.displayNumber === ownerId)
        throw new WhatsAppOwnerIsAgentNumber();
      const credentialRef = await secrets.save({
        accessToken: settings.accessToken,
        appSecret: settings.appSecret,
      });
      try {
        registry.setWhatsAppConnection(
          id,
          {
            phoneNumberId: number.phoneNumberId,
            displayNumber: number.displayNumber,
            ownerId,
            credentialRef,
            // Meta only uses it for the subscription handshake; keep it stable across edits.
            verifyToken:
              previous?.verifyToken ?? randomBytes(32).toString("base64url"),
          },
          previous?.credentialRef ?? null,
        );
      } catch (error) {
        await erase(credentialRef);
        if (error instanceof WhatsAppNumberAlreadyAssigned) throw error;
        throw new Error("Could not save WhatsApp connection", { cause: error });
      }
      return {
        cleanupPending: previous
          ? !(await erase(previous.credentialRef))
          : false,
      };
    },
    /** Removes only the connection and its credentials; tasks and history remain. */
    async remove(id: string) {
      const current = registry.getWhatsAppConnection(id);
      if (!current) return { cleanupPending: false };
      registry.removeWhatsAppConnection(id, current.credentialRef);
      return { cleanupPending: !(await erase(current.credentialRef)) };
    },
    async resolve(id: string): Promise<WhatsAppTarget | undefined> {
      const current = registry.getWhatsAppConnection(id);
      if (!current) return undefined;
      const credentials = await secrets.read(current.credentialRef);
      return {
        phoneNumberId: current.phoneNumberId,
        ownerId: current.ownerId,
        credentials,
        isCurrent() {
          const latest = registry.getWhatsAppConnection(id);
          return (
            latest?.credentialRef === current.credentialRef &&
            latest.phoneNumberId === current.phoneNumberId &&
            latest.ownerId === current.ownerId
          );
        },
      };
    },
  };
}
