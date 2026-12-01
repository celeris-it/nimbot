import {
  mkdtemp,
  mkdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { openSkills, SKILL_TEMP_DIRECTORY, type Skills } from "./skills.js";
import { SKILL_LIMITS, type SkillImport } from "./skill-contracts.js";
import { validateSource } from "./skill-installer.js";
import { extractSkillZip } from "./skill-zip.js";

const roots: string[] = [];
const stores: Skills[] = [];
const markdown = (name = "report", body = "Prepare the report.") =>
  `---\nname: ${name}\ndescription: Prepare reports when requested.\n---\n${body}\n`;
async function fixture(installer?: Parameters<typeof openSkills>[2]) {
  const root = await mkdtemp(join(tmpdir(), "nimbot-skills-"));
  roots.push(root);
  const skills = await openSkills(
    root,
    (id) => id === "one" || id === "two",
    installer,
  );
  stores.push(skills);
  return { root, skills };
}
afterEach(async () => {
  await Promise.all(stores.splice(0).map((store) => store.close()));
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
async function ready(skills: Skills, scope: string | null, job: SkillImport) {
  for (let retry = 0; retry < 100; retry++) {
    const status = await skills.importStatus(scope, job.id);
    if (status.status !== "preparing") return status;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Import did not settle");
}
function archive(files: Record<string, string>) {
  return zipSync(
    Object.fromEntries(
      Object.entries(files).map(([path, content]) => [path, strToU8(content)]),
    ),
  );
}

describe("filesystem skills", () => {
  it("keeps shared and own skills separate, copies all files and reveals the shared skill after removal", async () => {
    const { skills } = await fixture();
    await skills.create(null, "report", markdown());
    await skills.write(
      null,
      "report",
      "references/data.bin",
      new Uint8Array([0, 255, 11]),
    );
    await skills.copy("one", "report");
    await skills.write(
      "one",
      "report",
      "SKILL.md",
      strToU8(markdown("report", "Agent version")),
    );
    expect((await skills.list("one")).sharedSkills[0]?.overridden).toBe(true);
    expect((await skills.list("two")).skills).toEqual([]);
    expect(await skills.read("one", "report", "references/data.bin")).toEqual(
      Buffer.from([0, 255, 11]),
    );
    expect(
      (await skills.read(null, "report", "SKILL.md")).toString(),
    ).not.toContain("Agent version");
    await skills.remove("one", "report");
    expect((await skills.list("one")).sharedSkills[0]?.overridden).toBe(false);
  });
  it("discovers manual installations and reports invalid metadata or symlinks", async () => {
    const { root, skills } = await fixture();
    const manual = join(root, "agents/one/workspace/.agents/skills/manual");
    await mkdir(manual, { recursive: true });
    await writeFile(join(manual, "SKILL.md"), markdown("manual"));
    expect((await skills.list("one")).skills[0]?.name).toBe("manual");
    await writeFile(join(manual, "SKILL.md"), "Missing frontmatter");
    expect((await skills.list("one")).skills[0]?.error).toBe("skills_invalid");
    await symlink(root, join(manual, "escape"));
    await expect(
      skills.read("one", "manual", "escape/server.sqlite"),
    ).rejects.toMatchObject({ code: "skills_invalid" });
  });
  it("preserves the old package on invalid edits and serializes writes", async () => {
    const { skills } = await fixture();
    await skills.create(null, "report", markdown());
    await expect(
      skills.write(null, "report", "SKILL.md", strToU8("invalid")),
    ).rejects.toMatchObject({ code: "skills_invalid" });
    expect((await skills.read(null, "report", "SKILL.md")).toString()).toBe(
      markdown(),
    );
    await Promise.all([
      skills.write(null, "report", "a.txt", strToU8("a")),
      skills.write(null, "report", "b.txt", strToU8("b")),
    ]);
    expect(
      (await skills.detail(null, "report")).files.map((file) => file.path),
    ).toEqual(["a.txt", "b.txt", "SKILL.md"]);
    await expect(
      skills.removeFile(null, "report", "SKILL.md"),
    ).rejects.toMatchObject({ code: "skills_invalid" });
  });
  it.each([
    "../outside",
    "/outside",
    "a/../../outside",
    "a\\outside",
    "a//file",
    "a/./file",
  ])("rejects escaping path %s", async (path) => {
    const { skills } = await fixture();
    await skills.create(null, "report", markdown());
    await expect(
      skills.write(null, "report", path, strToU8("bad")),
    ).rejects.toMatchObject({ code: "skills_invalid" });
  });
  it("recovers an interrupted replacement before cleaning stale imports", async () => {
    const { root, skills } = await fixture();
    await skills.create(null, "report", markdown());
    await skills.close();
    stores.splice(stores.indexOf(skills), 1);
    const recovery = join(root, SKILL_TEMP_DIRECTORY, "rollback-test");
    await mkdir(recovery, { recursive: true });
    await writeFile(
      join(recovery, "target.json"),
      JSON.stringify("skills/.agents/skills/report"),
    );
    await rename(
      join(root, "skills/.agents/skills/report"),
      join(recovery, "previous"),
    );
    const reopened = await openSkills(root, () => true);
    stores.push(reopened);
    expect((await reopened.read(null, "report", "SKILL.md")).toString()).toBe(
      markdown(),
    );
    expect(
      await readFile(
        join(root, "skills/.agents/skills/report/SKILL.md"),
        "utf8",
      ),
    ).toBe(markdown());
  });
});

describe("skill imports", () => {
  it("prepares a multi-skill ZIP, selects a subset and requires explicit replacement", async () => {
    const { skills } = await fixture();
    await skills.create(null, "report", markdown("report", "Previous"));
    const job = await ready(
      skills,
      null,
      await skills.prepare(
        null,
        archive({
          "repo/skills/report/SKILL.md": markdown(),
          "repo/skills/report/references/guide.md": "Guide",
          "repo/skills/other/SKILL.md": markdown("other"),
        }),
      ),
    );
    expect(job.status).toBe("ready");
    expect(job.conflicts).toEqual(["report"]);
    await expect(
      skills.install(null, job.id, ["report"], false),
    ).rejects.toMatchObject({ code: "skills_conflict" });
    expect(
      (await skills.read(null, "report", "SKILL.md")).toString(),
    ).toContain("Previous");
    await skills.install(null, job.id, ["report"], true);
    expect((await skills.list(null)).skills.map((skill) => skill.id)).toEqual([
      "report",
    ]);
    expect(
      (await skills.read(null, "report", "references/guide.md")).toString(),
    ).toBe("Guide");
  });
  it("accepts a ZIP with SKILL.md at its root and scopes jobs to the chosen agent", async () => {
    const { skills } = await fixture();
    const job = await ready(
      skills,
      "one",
      await skills.prepare(
        "one",
        archive({
          "SKILL.md": markdown("root-skill"),
          "script.py": "print(1)",
        }),
      ),
    );
    expect(job.skills[0]?.id).toBe("root-skill");
    await expect(skills.importStatus("two", job.id)).rejects.toMatchObject({
      code: "skills_missing",
    });
    await skills.install("one", job.id, ["root-skill"], false);
    expect((await skills.list("one")).skills).toHaveLength(1);
  });
  it("runs the installer in staging and preserves state on failure", async () => {
    const { skills } = await fixture(async (_source, directory) => {
      await mkdir(join(directory, ".agents/skills/downloaded"), {
        recursive: true,
      });
      await writeFile(
        join(directory, ".agents/skills/downloaded/SKILL.md"),
        markdown("downloaded"),
      );
    });
    const job = await ready(
      skills,
      null,
      await skills.prepare(null, "owner/repo"),
    );
    expect(job.status).toBe("ready");
    expect((await skills.list(null)).skills).toEqual([]);
    await skills.install(null, job.id, ["downloaded"], false);
    expect((await skills.list(null)).skills[0]?.id).toBe("downloaded");
    const failed = await fixture(async () => {
      throw new Error("secret diagnostic");
    });
    const result = await ready(
      failed.skills,
      null,
      await failed.skills.prepare(null, "owner/repo"),
    );
    expect(result).toMatchObject({
      status: "failed",
      error: "skills_install_failed",
    });
    expect(JSON.stringify(result)).not.toContain("secret diagnostic");
  });
  it("aborts in-progress installer work when closing for backups", async () => {
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const { root, skills } = await fixture(
      async (_source, _directory, signal) => {
        started();
        await new Promise<void>((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          }),
        );
      },
    );
    await skills.prepare(null, "owner/repo");
    await running;
    await skills.close();
    stores.splice(stores.indexOf(skills), 1);
    const reopened = await openSkills(root, () => true);
    stores.push(reopened);
    expect((await reopened.list(null)).skills).toEqual([]);
  });
  it.each([
    "../outside",
    "/outside",
    "folder/../../outside",
    "folder\\outside",
  ])("rejects unsafe ZIP path %s", async (path) => {
    const { root } = await fixture();
    await expect(
      extractSkillZip(archive({ [path]: "bad" }), join(root, "extract")),
    ).rejects.toMatchObject({ code: "skills_invalid" });
  });
  it("rejects ZIP bombs and symlinks before extraction", async () => {
    const { root } = await fixture();
    const bomb = zipSync({
      "big.txt": new Uint8Array(SKILL_LIMITS.packageBytes + 1),
    });
    await expect(
      extractSkillZip(bomb, join(root, "bomb")),
    ).rejects.toMatchObject({ code: "skills_limit" });
    const link = zipSync({
      link: [strToU8("/outside"), { os: 3, attrs: 0o120777 << 16 }],
    });
    await expect(
      extractSkillZip(link, join(root, "link")),
    ).rejects.toMatchObject({ code: "skills_invalid" });
  });
  it.each([
    "../repo",
    "./repo",
    "/tmp/skills",
    "--help",
    "https://user:secret@example.com/repo",
    "https://example.com/repo?token=secret",
    "file:///tmp/repo",
  ])("rejects unsupported installer source %s", (source) => {
    expect(() => validateSource(source)).toThrow();
  });
});
