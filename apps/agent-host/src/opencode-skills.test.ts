import { afterEach, expect, it, vi } from "vitest";
import { openCodeEnvironment } from "./opencode-api.js";
afterEach(() => vi.unstubAllEnvs());
it("adds shared and agent skill sources in precedence order without changing permissions", () => {
  vi.stubEnv("NIMBOT_SHARED_SKILLS_DIR", "/data/skills/.agents/skills");
  vi.stubEnv("WORKSPACE", "/data/agents/one/workspace");
  const permissions = [{ action: "execute", resource: "*", effect: "deny" }];
  vi.stubEnv("OPENCODE_CONFIG_CONTENT", JSON.stringify({ permissions }));
  expect(JSON.parse(openCodeEnvironment().OPENCODE_CONFIG_CONTENT!)).toEqual({
    permissions,
    skills: [
      "/data/skills/.agents/skills",
      "/data/agents/one/workspace/.agents/skills",
    ],
  });
});
