import { recoverSkillWrites, preserveSkill } from "./skill-recovery.js";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { agentProcessDirectories } from "../processes/agent-process-config.js";
import {
  SKILL_LIMITS,
  type SkillScope,
  type SkillSummary,
  type SkillDetail,
  type SkillImport,
} from "./skill-contracts.js";
import {
  checkedPath,
  copySkill,
  exists,
  SkillError,
  skillId,
  skillPath,
  validateSkill,
} from "./skill-files.js";
import {
  createSkillInstaller,
  validateSource,
  type SkillInstaller,
} from "./skill-installer.js";
import { extractSkillZip } from "./skill-zip.js";

export const SKILL_TEMP_DIRECTORY = ".nimbot-skills-tmp";
interface ImportJob {
  scope: SkillScope;
  directory: string;
  candidates: Map<string, string>;
  result: SkillImport;
  controller: AbortController;
  pending?: Promise<void>;
  expiry: ReturnType<typeof setTimeout>;
}

export async function openSkills(
  state: string,
  agentExists: (id: string) => boolean,
  installer: SkillInstaller = createSkillInstaller(state),
) {
  const temporary = join(state, SKILL_TEMP_DIRECTORY);
  await recoverSkillWrites(state, temporary);
  await rm(temporary, { recursive: true, force: true });
  await mkdir(temporary, { recursive: true, mode: 0o700 });
  const jobs = new Map<string, ImportJob>();
  let closed = false;
  let serial: Promise<unknown> = Promise.resolve();
  function requireScope(scope: SkillScope) {
    if (closed) throw new SkillError("skills_unavailable", 503);
    if (scope !== null && !agentExists(scope))
      throw new SkillError("skills_missing", 404);
  }
  function root(scope: SkillScope) {
    requireScope(scope);
    return scope === null
      ? join(state, "skills", ".agents", "skills")
      : join(
          agentProcessDirectories(state, scope).workspace,
          ".agents",
          "skills",
        );
  }
  async function lock<T>(action: () => Promise<T>): Promise<T> {
    if (closed) throw new SkillError("skills_unavailable", 503);
    const pending = serial.then(action);
    serial = pending.catch(() => {});
    return pending;
  }
  async function skillRoot(scope: SkillScope, id: string) {
    const path = join(root(scope), skillId(id));
    if (!(await exists(path))) throw new SkillError("skills_missing", 404);
    return checkedPath(path);
  }
  async function summary(scope: SkillScope, id: string): Promise<SkillDetail> {
    const base = {
      id,
      name: id,
      description: "",
      scope: scope === null ? ("shared" as const) : ("agent" as const),
    };
    try {
      return { ...base, ...(await validateSkill(await skillRoot(scope, id))) };
    } catch (error) {
      if (!(error instanceof SkillError)) throw error;
      return { ...base, files: [], error: error.code };
    }
  }
  async function listScope(scope: SkillScope): Promise<SkillSummary[]> {
    const directory = root(scope);
    if (!(await exists(directory))) return [];
    await checkedPath(directory);
    const items: SkillSummary[] = [];
    for (const entry of await readdir(directory)) {
      if (entry.startsWith(".")) continue;
      try {
        skillId(entry);
      } catch {
        items.push({
          id: entry,
          name: entry,
          description: "",
          scope: scope === null ? "shared" : "agent",
          error: "skills_invalid",
        });
        continue;
      }
      const item = await summary(scope, entry);
      items.push({
        id: item.id,
        name: item.name,
        description: item.description,
        scope: item.scope,
        ...(item.error ? { error: item.error } : {}),
      });
    }
    return items.sort((a, b) => a.id.localeCompare(b.id));
  }
  async function publish(
    scope: SkillScope,
    id: string,
    candidate: string,
    replace: boolean,
  ) {
    const target = join(root(scope), skillId(id));
    await validateSkill(candidate);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await checkedPath(dirname(target));
    const present = await exists(target);
    if (present && !replace) throw new SkillError("skills_conflict", 409);
    const recovery = join(temporary, `rollback-${randomUUID()}`);
    const previous = present
      ? await preserveSkill(state, recovery, target)
      : undefined;
    try {
      await rename(candidate, target);
    } catch (error) {
      if (previous) await rename(previous, target);
      throw error;
    }
    if (previous) await rm(recovery, { recursive: true, force: true });
    return summary(scope, id);
  }
  async function edit(
    scope: SkillScope,
    id: string,
    change: (directory: string) => Promise<void>,
  ) {
    return lock(async () => {
      const source = await skillRoot(scope, id);
      const staging = await mkdtemp(join(temporary, "edit-"));
      try {
        await copySkill(source, staging);
        await change(staging);
        return await publish(scope, id, staging, true);
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    });
  }
  function getJob(scope: SkillScope, id: string) {
    requireScope(scope);
    const job = jobs.get(id);
    if (!job || job.scope !== scope)
      throw new SkillError("skills_missing", 404);
    return job;
  }
  async function importStatus(
    scope: SkillScope,
    id: string,
  ): Promise<SkillImport> {
    const job = getJob(scope, id);
    const conflicts = [];
    if (job.result.status === "ready")
      for (const candidate of job.candidates.keys())
        if (await exists(join(root(scope), candidate)))
          conflicts.push(candidate);
    return { ...job.result, conflicts };
  }
  async function discover(job: ImportJob, directory: string) {
    let entries = 0;
    let bytes = 0;
    async function visit(path: string, depth: number) {
      if (depth > 16) throw new SkillError("skills_limit", 413);
      const children = await readdir(path, { withFileTypes: true });
      if (children.some((entry) => entry.name === "SKILL.md")) {
        const id = skillId(
          path === directory ? "imported-skill" : path.split("/").at(-1)!,
        );
        if (job.candidates.has(id))
          throw new SkillError("skills_conflict", 409);
        const { files, ...details } = await validateSkill(path);
        entries += files.length;
        bytes += files.reduce((total, file) => total + file.size, 0);
        if (entries > SKILL_LIMITS.files || bytes > SKILL_LIMITS.packageBytes)
          throw new SkillError("skills_limit", 413);
        job.candidates.set(id, path);
        job.result.skills.push({
          id,
          ...details,
          scope: job.scope === null ? "shared" : "agent",
        });
        return;
      }
      for (const entry of children) {
        if (++entries > SKILL_LIMITS.files)
          throw new SkillError("skills_limit", 413);
        if (entry.isDirectory()) await visit(join(path, entry.name), depth + 1);
        else if (!entry.isFile()) throw new SkillError("skills_invalid");
      }
    }
    await checkedPath(directory);
    await visit(directory, 0);
    if (!job.candidates.size) throw new SkillError("skills_invalid");
  }
  async function prepare(scope: SkillScope, input: Uint8Array | string) {
    requireScope(scope);
    if (typeof input === "string") validateSource(input);
    if (
      jobs.size >= 24 ||
      [...jobs.values()].filter((job) => job.result.status === "preparing")
        .length >= 4
    )
      throw new SkillError("skills_conflict", 409);
    const id = randomUUID();
    const directory = await mkdtemp(join(temporary, "import-"));
    const job: ImportJob = {
      scope,
      directory,
      candidates: new Map(),
      controller: new AbortController(),
      result: { id, status: "preparing", skills: [], conflicts: [] },
      expiry: setTimeout(() => {
        job.controller.abort();
        jobs.delete(id);
        void Promise.resolve(job.pending)
          .then(() => rm(directory, { recursive: true, force: true }))
          .catch(() => {});
      }, 30 * 60_000),
    };
    job.expiry.unref();
    jobs.set(id, job);
    job.pending = (async () => {
      try {
        const content = join(directory, "content");
        await mkdir(content, { mode: 0o700 });
        if (typeof input === "string") {
          await installer(input, content, job.controller.signal);
          await discover(job, join(content, ".agents", "skills"));
        } else {
          await extractSkillZip(input, content);
          // A ZIP containing only the files of a skill takes its ID from the portable name.
          if (await exists(join(content, "SKILL.md"))) {
            const info = await validateSkill(content);
            const candidate = join(directory, skillId(info.name));
            await rename(content, candidate);
            await discover(job, candidate);
            const only = job.result.skills[0]!;
            job.candidates.delete("imported-skill");
            only.id = skillId(info.name);
            job.candidates.set(only.id, candidate);
          } else await discover(job, content);
        }
        if (job.controller.signal.aborted)
          throw new SkillError("skills_install_failed", 503);
        job.result.status = "ready";
      } catch (error) {
        job.result.status = "failed";
        job.result.error =
          error instanceof SkillError ? error.code : "skills_install_failed";
        job.result.skills = [];
        await rm(directory, { recursive: true, force: true });
      }
    })();
    return { ...job.result };
  }
  return {
    async list(scope: SkillScope) {
      const skills = await listScope(scope);
      const own = new Set(
        skills.filter((skill) => !skill.error).map((skill) => skill.id),
      );
      const sharedSkills =
        scope === null
          ? []
          : (await listScope(null)).map((skill) => ({
              ...skill,
              overridden: own.has(skill.id),
            }));
      return { skills, sharedSkills };
    },
    detail: summary,
    async create(scope: SkillScope, id: string, markdown: string) {
      skillId(id);
      if (Buffer.byteLength(markdown) > SKILL_LIMITS.textBytes)
        throw new SkillError("skills_limit", 413);
      return lock(async () => {
        const staging = await mkdtemp(join(temporary, "create-"));
        try {
          await writeFile(join(staging, "SKILL.md"), markdown);
          return await publish(scope, id, staging, false);
        } finally {
          await rm(staging, { recursive: true, force: true });
        }
      });
    },
    async read(scope: SkillScope, id: string, path: string) {
      const directory = await skillRoot(scope, id);
      const file = await checkedPath(directory, path);
      const info = await lstat(file);
      if (!info.isFile()) throw new SkillError("skills_invalid");
      if (info.size > SKILL_LIMITS.packageBytes)
        throw new SkillError("skills_limit", 413);
      return readFile(file);
    },
    async write(
      scope: SkillScope,
      id: string,
      path: string,
      content: Uint8Array,
    ) {
      skillPath(path);
      if (content.length > SKILL_LIMITS.uploadBytes)
        throw new SkillError("skills_limit", 413);
      return edit(scope, id, async (directory) => {
        const target = join(directory, path);
        await mkdir(dirname(target), { recursive: true, mode: 0o700 });
        await writeFile(target, content);
        if (path.startsWith("scripts/")) await chmod(target, 0o700);
      });
    },
    async removeFile(scope: SkillScope, id: string, path: string) {
      skillPath(path);
      if (path === "SKILL.md") throw new SkillError("skills_invalid");
      return edit(scope, id, async (directory) => {
        const target = await checkedPath(directory, path);
        if (!(await lstat(target)).isFile())
          throw new SkillError("skills_invalid");
        await rm(target);
      });
    },
    remove(scope: SkillScope, id: string) {
      return lock(async () => {
        const target = join(root(scope), skillId(id));
        if (!(await exists(target)))
          throw new SkillError("skills_missing", 404);
        // Remove the directory entry itself, without following a manually-created symlink.
        await rm(target, { recursive: true, force: true });
      });
    },
    copy(scope: SkillScope, id: string) {
      if (scope === null) throw new SkillError("skills_invalid");
      return lock(async () => {
        const staging = await mkdtemp(join(temporary, "copy-"));
        try {
          await copySkill(await skillRoot(null, id), staging);
          return await publish(scope, id, staging, false);
        } finally {
          await rm(staging, { recursive: true, force: true });
        }
      });
    },
    prepare,
    importStatus,
    async install(
      scope: SkillScope,
      id: string,
      selected: string[],
      replace: boolean,
    ) {
      return lock(async () => {
        const job = getJob(scope, id);
        if (
          job.result.status !== "ready" ||
          !selected.length ||
          new Set(selected).size !== selected.length ||
          selected.some((name) => !job.candidates.has(name))
        )
          throw new SkillError("skills_invalid");
        // Validate all selections and conflicts before the first publication.
        for (const name of selected) {
          await validateSkill(job.candidates.get(name)!);
          if (!replace && (await exists(join(root(scope), name))))
            throw new SkillError("skills_conflict", 409);
        }
        for (const name of selected) {
          const staging = await mkdtemp(join(temporary, "publish-"));
          try {
            await copySkill(job.candidates.get(name)!, staging);
            await publish(scope, name, staging, replace);
          } finally {
            await rm(staging, { recursive: true, force: true });
          }
        }
        job.result.status = "completed";
        await rm(job.directory, { recursive: true, force: true });
        return { ...job.result };
      });
    },
    async close() {
      closed = true;
      for (const job of jobs.values()) {
        clearTimeout(job.expiry);
        job.controller.abort();
      }
      await Promise.all([...jobs.values()].map((job) => job.pending));
      await serial;
      jobs.clear();
      await recoverSkillWrites(state, temporary);
      await rm(temporary, { recursive: true, force: true });
    },
  };
}
export type Skills = Awaited<ReturnType<typeof openSkills>>;
