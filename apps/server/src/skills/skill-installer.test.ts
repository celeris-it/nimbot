import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createSkillInstaller } from "./skill-installer.js";

vi.mock("node:child_process", () => ({ spawn: vi.fn() }));
let directory: string;
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (directory) await rm(directory, { recursive: true, force: true });
});
it("uses the pinned CLI with fixed arguments and an explicit environment without Server secrets", async () => {
  directory = await mkdtemp(join(tmpdir(), "nimbot-skill-installer-"));
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "must-not-leak");
  vi.stubEnv("OPENAI_API_KEY", "must-not-leak");
  const child = new EventEmitter();
  vi.mocked(spawn).mockImplementation(() => {
    setTimeout(() => child.emit("close", 0), 0);
    return child as ChildProcess;
  });
  await createSkillInstaller("/installation")(
    "owner/repo",
    directory,
    new AbortController().signal,
  );
  const [command, args, options] = vi.mocked(spawn).mock.calls[0]!;
  expect(command).toBe(process.execPath);
  expect(args).toEqual([
    expect.stringContaining("skills/bin/cli.mjs"),
    "add",
    "owner/repo",
    "--agent",
    "opencode",
    "--skill",
    "*",
    "--copy",
    "--yes",
  ]);
  expect(options).toMatchObject({
    cwd: directory,
    stdio: "ignore",
    env: { HOME: join(directory, "home"), CI: "1", GIT_TERMINAL_PROMPT: "0" },
  });
  expect(options?.env).not.toHaveProperty("TELEGRAM_BOT_TOKEN");
  expect(options?.env).not.toHaveProperty("OPENAI_API_KEY");
  expect(options).not.toHaveProperty("shell");
});
it("terminates the installer when runtime shutdown cancels preparation", async () => {
  directory = await mkdtemp(join(tmpdir(), "nimbot-skill-installer-"));
  const child = new EventEmitter() as ChildProcess;
  child.kill = vi.fn(() => {
    queueMicrotask(() => child.emit("close", null));
    return true;
  });
  const abort = new AbortController();
  vi.mocked(spawn).mockImplementation(() => {
    queueMicrotask(() => abort.abort());
    return child;
  });
  await expect(
    createSkillInstaller("/installation")(
      "owner/repo",
      directory,
      abort.signal,
    ),
  ).rejects.toMatchObject({ code: "skills_install_failed" });
  expect(child.kill).toHaveBeenCalledWith("SIGTERM");
});
