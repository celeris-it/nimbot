import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gitCredentialEnvironment } from "../git/git-environment.js";
import { SKILL_LIMITS } from "./skill-contracts.js";
import { SkillError } from "./skill-files.js";

export type SkillInstaller = (
  source: string,
  directory: string,
  signal: AbortSignal,
) => Promise<void>;
export function validateSource(source: string) {
  if (source.length > 2048) throw new SkillError("skills_invalid");
  if (/^[a-zA-Z0-9][\w.-]*\/[a-zA-Z0-9][\w.-]*(?:@[\w./-]+)?$/.test(source))
    return source;
  try {
    const url = new URL(source);
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    )
      return source;
  } catch {
    /* Invalid sources are reported without echoing credentials. */
  }
  throw new SkillError("skills_invalid");
}
/** Administrator-requested fixed command, never an agent-provided shell command. */
export function createSkillInstaller(stateDirectory: string): SkillInstaller {
  return async (source, directory, signal) => {
    validateSource(source);
    await mkdir(join(directory, "home"), { recursive: true, mode: 0o700 });
    await writeFile(join(directory, "package.json"), '{"private":true}');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) controller.abort();
    const timer = setTimeout(abort, SKILL_LIMITS.timeoutMs);
    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            fileURLToPath(import.meta.resolve("skills/bin/cli.mjs")),
            "add",
            source,
            "--agent",
            "opencode",
            "--skill",
            "*",
            "--copy",
            "--yes",
          ],
          {
            cwd: directory,
            detached: process.platform !== "win32",
            env: {
              PATH: process.env.PATH,
              HOME: join(directory, "home"),
              XDG_CONFIG_HOME: join(directory, "home", ".config"),
              TMPDIR: directory,
              CI: "1",
              DISABLE_TELEMETRY: "1",
              ...gitCredentialEnvironment(stateDirectory),
            },
            stdio: "ignore",
          },
        );
        let killTimer: ReturnType<typeof setTimeout> | undefined;
        const kill = (signal: NodeJS.Signals) => {
          try {
            if (child.pid && process.platform !== "win32")
              process.kill(-child.pid, signal);
            else child.kill(signal);
          } catch {
            /* The subprocess group may already have exited. */
          }
        };
        const stop = () => {
          kill("SIGTERM");
          killTimer = setTimeout(() => kill("SIGKILL"), 2000);
        };
        controller.signal.addEventListener("abort", stop, { once: true });
        if (controller.signal.aborted) stop();
        child.once("error", () =>
          reject(new SkillError("skills_install_failed", 503)),
        );
        child.once("close", (code) => {
          clearTimeout(killTimer);
          controller.signal.removeEventListener("abort", stop);
          if (code === 0 && !controller.signal.aborted) resolve();
          else reject(new SkillError("skills_install_failed", 503));
        });
      });
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
  };
}
