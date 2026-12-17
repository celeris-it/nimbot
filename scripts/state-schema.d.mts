import type { DatabaseSync } from "node:sqlite";

export const mcpAttemptsSchema: string;
export const mcpAgentToolsSchema: string;
export const contactsSchema: string;
export const taskContactsSchema: string;
export const whatsappContactsSchema: string;
export const agentReferenceSchema: string;
export const contactBudgetsSchema: string;
export const contactRetentionSchema: string;
export const contactHandoffsSchema: string;
export const agentOwnershipSchema: string;
export const taskExecutionSchema: string;
export const executionModeSchema: string;

export function prepareStateSchema(
  path: string | DatabaseSync,
  kind: "server" | "server-process" | "tasks" | "memory",
  options?: {
    existing?: boolean;
    legacy?: boolean;
    definition?: {
      version: number;
      current?: string;
      migrations: Record<number, (database: DatabaseSync) => void>;
    };
  },
): void;

export const webChatSchema: string;

export const webChatFilesSchema: string;
