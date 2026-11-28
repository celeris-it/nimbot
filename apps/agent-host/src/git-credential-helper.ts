import { DatabaseSync } from "node:sqlite";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

interface Binding {
  username: string;
  secret_ref: string;
  revision: number;
}

/** Git's credential protocol is the only stdout output of this executable. */
export function gitCredential(stateDirectory: string, input: string): string {
  if (Buffer.byteLength(input) > 16_384) return "";
  const fields = new Map<string, string>();
  for (const line of input.split("\n")) {
    if (!line) break;
    const separator = line.indexOf("=");
    if (separator < 1) return "";
    const key = line.slice(0, separator);
    if (fields.has(key) && !key.endsWith("[]")) return "";
    fields.set(key, line.slice(separator + 1));
  }
  if (fields.get("protocol") !== "https") return "";
  const host = fields.get("host")?.toLowerCase();
  if (!host) return "";
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(join(stateDirectory, "server.sqlite"), {
      readOnly: true,
    });
    db.exec("PRAGMA busy_timeout = 1000");
    const lookup = db.prepare(
      "SELECT username, secret_ref, revision FROM git_credentials WHERE host = ? AND enabled = 1",
    );
    // A replacement can retire its old file while this process is reading it.
    for (let attempt = 0; attempt < 2; attempt++) {
      const binding = lookup.get(host) as unknown as Binding | undefined;
      if (!binding || !/^git-[a-f0-9-]{36}$/.test(binding.secret_ref))
        return "";
      if (fields.has("username") && fields.get("username") !== binding.username)
        return "";
      let token: string;
      try {
        const path = join(stateDirectory, "git-secrets", binding.secret_ref);
        const info = lstatSync(path);
        if (!info.isFile() || info.mode & 0o077 || info.size > 4096) return "";
        token = readFileSync(path, "utf8");
      } catch {
        continue;
      }
      const current = lookup.get(host) as unknown as Binding | undefined;
      if (!current) return "";
      if (
        current.revision !== binding.revision ||
        current.secret_ref !== binding.secret_ref
      )
        continue;
      if (
        !/^[^\p{Cc}\s]+$/u.test(token) ||
        !/^[^\p{Cc}\s]+$/u.test(binding.username)
      )
        return "";
      return `username=${binding.username}\npassword=${token}\n\n`;
    }
  } catch {
    // Missing/unreadable state leaves authentication to Git's other mechanisms.
  } finally {
    db?.close();
  }
  return "";
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  if (process.argv[3] === "get" && process.argv[2]) {
    let input = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => {
      input += chunk;
      if (Buffer.byteLength(input) > 16_384) process.exit(0);
    });
    process.stdin.on("end", () =>
      process.stdout.write(gitCredential(process.argv[2]!, input)),
    );
  }
}
