import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { parse } from "yaml";
import { SKILL_LIMITS, type SkillFile } from "./skill-contracts.js";

export class SkillError extends Error {
  constructor(
    public code:
      | "skills_invalid"
      | "skills_missing"
      | "skills_conflict"
      | "skills_limit"
      | "skills_install_failed"
      | "skills_unavailable",
    public status: 400 | 404 | 409 | 413 | 503 = 400,
  ) {
    super(code);
  }
}
export function skillId(id: string): string {
  if (id.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id))
    throw new SkillError("skills_invalid");
  return id;
}
export function skillPath(path: string): string {
  if (
    !path ||
    path.length > 1024 ||
    path.includes("\0") ||
    path.includes("\\") ||
    posix.isAbsolute(path) ||
    path !== posix.normalize(path) ||
    path.split("/").some((p) => !p || p === "." || p === "..")
  )
    throw new SkillError("skills_invalid");
  return path;
}
export async function exists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
/** Check each component, including the root, before accessing managed files. */
export async function checkedPath(root: string, path?: string) {
  let current = posix.isAbsolute(root) ? "/" : ".";
  for (const part of [
    ...root.split("/").filter(Boolean),
    ...(path ? skillPath(path).split("/") : []),
  ]) {
    current = join(current, part);
    const info = await lstat(current);
    if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile()))
      throw new SkillError("skills_invalid");
  }
  return current;
}
export function metadata(markdown: string) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown);
  if (!match) throw new SkillError("skills_invalid");
  let value: unknown;
  try {
    value = parse(match[1]!, { maxAliasCount: 0 });
  } catch {
    throw new SkillError("skills_invalid");
  }
  const data = value as Record<string, unknown> | null;
  if (
    !data ||
    typeof data.name !== "string" ||
    !data.name.trim() ||
    data.name.length > 256 ||
    typeof data.description !== "string" ||
    !data.description.trim() ||
    data.description.length > 4096
  )
    throw new SkillError("skills_invalid");
  return { name: data.name, description: data.description };
}
export async function inventory(root: string): Promise<SkillFile[]> {
  await checkedPath(root);
  const files: SkillFile[] = [];
  let size = 0;
  let entries = 0;
  async function visit(parent: string, depth: number) {
    if (depth > 16) throw new SkillError("skills_limit", 413);
    for (const entry of await readdir(join(root, parent), {
      withFileTypes: true,
    })) {
      if (++entries > SKILL_LIMITS.files)
        throw new SkillError("skills_limit", 413);
      const path = skillPath(parent ? `${parent}/${entry.name}` : entry.name);
      if (entry.isDirectory()) await visit(path, depth + 1);
      else if (entry.isFile()) {
        const info = await lstat(join(root, path));
        size += info.size;
        if (size > SKILL_LIMITS.packageBytes)
          throw new SkillError("skills_limit", 413);
        files.push({ path, size: info.size });
      } else throw new SkillError("skills_invalid");
    }
  }
  await visit("", 0);
  return files.sort((a, b) => a.path.localeCompare(b.path));
}
export async function validateSkill(root: string) {
  const files = await inventory(root);
  const manifest = files.find((file) => file.path === "SKILL.md");
  if (!manifest || manifest.size > SKILL_LIMITS.textBytes)
    throw new SkillError("skills_invalid");
  return { ...metadata(await readFile(join(root, "SKILL.md"), "utf8")), files };
}
/** Copy regular files explicitly, preserving executable scripts without following links. */
export async function copySkill(source: string, target: string) {
  const files = await inventory(source);
  await mkdir(target, { recursive: true, mode: 0o700 });
  for (const file of files) {
    const from = await checkedPath(source, file.path);
    const to = join(target, file.path);
    await mkdir(dirname(to), { recursive: true, mode: 0o700 });
    await writeFile(to, await readFile(from), {
      mode: (await lstat(from)).mode & 0o700,
    });
  }
}
