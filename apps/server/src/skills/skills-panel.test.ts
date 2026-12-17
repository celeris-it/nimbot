import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createPanel, type PanelSessions } from "../panel/panel.js";
import { STATIC_ADMIN } from "../panel/panel-authentication.js";
import { openSkills, type Skills } from "./skills.js";

let directory: string;
let skills: Skills;
afterEach(async () => {
  await skills?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});
async function fixture() {
  directory = await mkdtemp(join(tmpdir(), "nimbot-skills-panel-"));
  skills = await openSkills(directory, (id) => id === "one");
  const sessions: PanelSessions = new Map([
    [
      "fixture",
      { userId: STATIC_ADMIN.id, epoch: 0, expires: Date.now() + 60_000 },
    ],
  ]);
  const app = createPanel(
    {
      origin: "http://localhost:3000",
      passwordHash: "",
      hostname: "127.0.0.1",
      port: 3000,
    },
    {
      skills,
      getAgentSetup: (id) =>
        id === "one"
          ? { name: "One", botUsername: null, provisioning: "ready" }
          : undefined,
    },
    Date.now,
    sessions,
  );
  const call = (
    path: string,
    method = "GET",
    body?: string,
    extra: Record<string, string> = {},
  ) =>
    app.request(`/api${path}`, {
      method,
      body,
      headers: {
        Cookie: "nimbot_session=fixture",
        Origin: "http://localhost:3000",
        "Content-Type": "application/json",
        ...extra,
      },
    });
  return { app, call };
}
it("protects skills endpoints with session and Origin checks", async () => {
  const { app, call } = await fixture();
  expect((await app.request("/api/skills")).status).toBe(401);
  expect(
    (await call("/skills", "POST", "{}", { Origin: "http://other.test" }))
      .status,
  ).toBe(403);
  expect((await call("/agents/missing/skills")).status).toBe(404);
  expect(await (await call("/session")).json()).toMatchObject({
    capabilities: { skills: true },
  });
});
it("round trips Markdown and binary files, supports copies and returns typed errors", async () => {
  const { call } = await fixture();
  const markdown =
    "---\nname: sample\ndescription: Sample procedure.\n---\nWork here.";
  expect(
    (await call("/skills", "POST", JSON.stringify({ id: "sample", markdown })))
      .status,
  ).toBe(201);
  expect(
    (await call("/skills", "POST", JSON.stringify({ id: "sample", markdown })))
      .status,
  ).toBe(409);
  expect(
    (
      await call(
        "/skills/sample/file?path=references/data.bin",
        "PUT",
        "\0binary",
        { "Content-Type": "application/octet-stream" },
      )
    ).status,
  ).toBe(200);
  expect(
    await (await call("/skills/sample/file?path=references/data.bin")).json(),
  ).toMatchObject({ binary: true });
  const downloaded = await call(
    "/skills/sample/file?path=references/data.bin&download=1",
  );
  expect(downloaded.headers.get("Content-Disposition")).toBe("attachment");
  expect(await downloaded.text()).toBe("\0binary");
  expect(
    (await call("/agents/one/skills/sample/copy", "POST", "{}")).status,
  ).toBe(201);
  expect(
    (await call("/agents/one/skills/sample/remove", "POST", "{}")).status,
  ).toBe(200);
  expect(
    await (await call("/skills/sample/file?path=..%2Foutside")).json(),
  ).toMatchObject({ code: "skills_invalid" });
  expect(
    (
      await call(
        "/skills/sample/file/remove",
        "POST",
        JSON.stringify({ path: "SKILL.md" }),
      )
    ).status,
  ).toBe(400);
  expect(
    (
      await call(
        "/skills/imports",
        "POST",
        JSON.stringify({ source: "--help" }),
      )
    ).status,
  ).toBe(400);
});
it("allows bounded large skill bodies through the panel's default 64 KiB limit", async () => {
  const { call } = await fixture();
  const markdown =
    "---\nname: large\ndescription: Large skill.\n---\n" + "x".repeat(70000);
  expect(
    (await call("/skills", "POST", JSON.stringify({ id: "large", markdown })))
      .status,
  ).toBe(201);
  expect(
    (
      await call("/skills/imports", "POST", "x".repeat(10 * 1024 ** 2 + 1), {
        "Content-Type": "application/zip",
      })
    ).status,
  ).toBe(413);
});
