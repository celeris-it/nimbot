import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { createOpenCodeApi } from "../apps/agent-host/src/opencode-api.js";

/** No provider or model calls: inspect the real pinned engine's native skill catalog. */
it.skipIf(process.env.NIMBOT_TEST_NATIVE_OPENCODE !== "1")(
  "discovers shared and own skills with the pinned engine, including the next task's changes",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "nimbot-native-skills-"));
    const workspace = join(directory, "workspace");
    const shared = join(directory, "shared");
    const own = join(workspace, ".agents/skills");
    const sources = [shared, own];
    const apis: ReturnType<typeof createOpenCodeApi>[] = [];
    try {
      for (const [key, value] of Object.entries({
        PATH: process.env.NIMBOT_TEST_OPENCODE_PATH || process.env.PATH!,
        HOME: join(directory, "home"),
        WORKSPACE: workspace,
        XDG_DATA_HOME: join(directory, "data"),
        XDG_CONFIG_HOME: join(directory, "config"),
        XDG_CACHE_HOME: join(directory, "cache"),
        XDG_STATE_HOME: join(directory, "state"),
        NIMBOT_SHARED_SKILLS_DIR: shared,
        OPENCODE_CONFIG_CONTENT: JSON.stringify({
          permissions: [{ action: "execute", resource: "*", effect: "deny" }],
        }),
      }))
        vi.stubEnv(key, value);
      expect(
        execFileSync("opencode", ["--version"], { encoding: "utf8" }).trim(),
      ).toBe("opencode v2.2.7");
      for (const [index, source] of sources.entries()) {
        const root = join(source, "native-probe");
        await mkdir(root, { recursive: true });
        await writeFile(
          join(root, "SKILL.md"),
          `---\nname: native-probe\ndescription: ${index ? "Own" : "Shared"} skill procedure.\n---\n${index ? "OWN_CONTENT" : "SHARED_CONTENT"}`,
        );
        await writeFile(join(root, "reference.txt"), "REFERENCE_CONTENT");
      }
      async function resolve() {
        const api = createOpenCodeApi(workspace);
        apis.push(api);
        for (let attempt = 0; attempt < 150; attempt++) {
          const response = (await api.request("/api/skill")) as {
            data: { id: string; path: string; content: string }[];
          };
          const skill = response.data.find(
            (entry) => entry.id === "native-probe",
          );
          if (skill) return skill;
          await delay(100);
        }
        throw new Error("Native skill catalog did not become ready");
      }
      expect(await resolve()).toMatchObject({
        content: "OWN_CONTENT",
        path: join(own, "native-probe/SKILL.md"),
      });
      await apis.at(-1)!.close();
      await rm(join(own, "native-probe"), { recursive: true });
      const inherited = await resolve();
      expect(inherited).toMatchObject({
        content: "SHARED_CONTENT",
        path: join(shared, "native-probe/SKILL.md"),
      });
      expect(
        await readFile(join(shared, "native-probe/reference.txt"), "utf8"),
      ).toBe("REFERENCE_CONTENT");
    } finally {
      await Promise.all(apis.map((api) => api.close()));
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    }
  },
  45000,
);
