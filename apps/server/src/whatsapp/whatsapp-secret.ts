import { mkdir, readFile, writeFile, unlink, stat } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

/** The access token and App Secret never leave the Server process. */
export interface WhatsAppCredentials {
  accessToken: string;
  appSecret: string;
}

export const WHATSAPP_CREDENTIAL_REF = /^file:whatsapp-[a-f0-9-]{36}$/;

/** Server-only secret files. Store only their opaque references in SQLite. */
export async function openWhatsAppSecrets(directory: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await stat(directory);
  if (info.mode & 0o077)
    throw new Error("WhatsApp secret directory must be private");
  const path = (ref: string) => {
    if (!WHATSAPP_CREDENTIAL_REF.test(ref))
      throw new Error("Invalid credential reference");
    return join(directory, ref.slice(5));
  };
  return {
    async save(credentials: WhatsAppCredentials) {
      const ref = `file:whatsapp-${randomUUID()}`;
      await writeFile(
        path(ref),
        JSON.stringify({
          accessToken: credentials.accessToken,
          appSecret: credentials.appSecret,
        }),
        { mode: 0o600, flag: "wx" },
      );
      return ref;
    },
    async read(ref: string): Promise<WhatsAppCredentials> {
      if ((await stat(path(ref))).mode & 0o077)
        throw new Error("WhatsApp secret file must be private");
      const value: unknown = JSON.parse(await readFile(path(ref), "utf8"));
      if (
        !value ||
        typeof value !== "object" ||
        !("accessToken" in value) ||
        typeof value.accessToken !== "string" ||
        !("appSecret" in value) ||
        typeof value.appSecret !== "string"
      )
        throw new Error("Invalid WhatsApp credentials");
      return { accessToken: value.accessToken, appSecret: value.appSecret };
    },
    async remove(ref: string) {
      await unlink(path(ref));
    },
  };
}
