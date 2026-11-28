import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";

export interface GitCredential {
  id: string;
  host: string;
  username: string;
  enabled: boolean;
  revision: number;
  hasToken: boolean;
}

export const gitHost = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .transform((s) => s.toLowerCase())
  .refine((host) => {
    try {
      const url = new URL(`https://${host}`);
      return (
        !url.username &&
        !url.password &&
        url.pathname === "/" &&
        !url.search &&
        !url.hash &&
        (url.host === host || host === `${url.hostname}:443`)
      );
    } catch {
      return false;
    }
  });
const credentialText = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[^\p{Cc}\s]+$/u);
export const gitCreate = z
  .object({
    host: gitHost,
    username: credentialText,
    token: credentialText,
    enabled: z.boolean().default(true),
  })
  .strict();
export const gitUpdate = z
  .object({
    revision: z.int().positive(),
    username: credentialText.optional(),
    token: credentialText.optional(),
    enabled: z.boolean().optional(),
  })
  .strict();
export class GitCredentialConflict extends Error {}

interface Row {
  id: string;
  host: string;
  username: string;
  secret_ref: string;
  enabled: number;
  revision: number;
}
const summary = (row: Row): GitCredential => ({
  id: row.id,
  host: row.host,
  username: row.username,
  enabled: !!row.enabled,
  revision: row.revision,
  hasToken: true,
});

export function openGitCredentials(statePath: string, directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = lstatSync(directory);
  if (!info.isDirectory() || info.mode & 0o077)
    throw new Error("Git credential directory must be private.");
  const db = new DatabaseSync(statePath);
  db.exec("PRAGMA busy_timeout = 5000");
  const get = (id: string) =>
    db
      .prepare("SELECT * FROM git_credentials WHERE id = ?")
      .get(id) as unknown as Row | undefined;
  function cleanup() {
    const references = new Set(
      db
        .prepare("SELECT secret_ref FROM git_credentials")
        .all()
        .map((row) => row.secret_ref),
    );
    let cleanupPending = false;
    for (const name of readdirSync(directory)) {
      if (!/^git-[a-f0-9-]{36}$/.test(name) || references.has(name)) continue;
      try {
        unlinkSync(join(directory, name));
      } catch {
        cleanupPending = true;
      }
    }
    return { cleanupPending };
  }
  function secret(token: string) {
    const reference = `git-${randomUUID()}`;
    writeFileSync(join(directory, reference), token, {
      flag: "wx",
      mode: 0o600,
    });
    return reference;
  }
  function transaction<T>(change: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = change();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    } finally {
      cleanup();
    }
  }
  // Remove orphan files left by interrupted saves, including pre-commit writes.
  cleanup();
  return {
    close: () => db.close(),
    cleanup,
    list: () =>
      (
        db
          .prepare("SELECT * FROM git_credentials ORDER BY host")
          .all() as unknown as Row[]
      ).map(summary),
    create(input: z.infer<typeof gitCreate>) {
      return transaction(() => {
        if (
          db
            .prepare("SELECT id FROM git_credentials WHERE host = ?")
            .get(input.host)
        )
          throw new GitCredentialConflict();
        const id = randomUUID();
        const reference = secret(input.token);
        db.prepare(
          "INSERT INTO git_credentials (id, host, username, secret_ref, enabled) VALUES (?, ?, ?, ?, ?)",
        ).run(id, input.host, input.username, reference, Number(input.enabled));
        return summary(get(id)!);
      });
    },
    update(id: string, input: z.infer<typeof gitUpdate>) {
      return transaction(() => {
        const row = get(id);
        if (!row) return undefined;
        if (row.revision !== input.revision) throw new GitCredentialConflict();
        const reference =
          input.token === undefined ? row.secret_ref : secret(input.token);
        db.prepare(
          "UPDATE git_credentials SET username = ?, secret_ref = ?, enabled = ?, revision = revision + 1 WHERE id = ?",
        ).run(
          input.username ?? row.username,
          reference,
          Number(input.enabled ?? !!row.enabled),
          id,
        );
        return summary(get(id)!);
      });
    },
    remove(id: string, revision: number) {
      return transaction(() => {
        const row = get(id);
        if (!row) return false;
        if (row.revision !== revision) throw new GitCredentialConflict();
        db.prepare("DELETE FROM git_credentials WHERE id = ?").run(id);
        return true;
      });
    },
  };
}
export type GitCredentials = ReturnType<typeof openGitCredentials>;
