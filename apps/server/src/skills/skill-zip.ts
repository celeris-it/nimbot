import { unzipSync } from "fflate";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { SKILL_LIMITS } from "./skill-contracts.js";
import { SkillError, skillPath } from "./skill-files.js";

/** Inspect the central directory before allocating decompressed data. ZIP64 is unsupported. */
export async function extractSkillZip(input: Uint8Array, destination: string) {
  if (input.length > SKILL_LIMITS.uploadBytes)
    throw new SkillError("skills_limit", 413);
  const data = Buffer.from(input);
  let end = data.length - 22;
  while (
    end >= Math.max(0, data.length - 65557) &&
    data.readUInt32LE(end) !== 0x06054b50
  )
    end--;
  if (
    end < 0 ||
    end < data.length - 65557 ||
    end + 22 + data.readUInt16LE(end + 20) !== data.length
  )
    throw new SkillError("skills_invalid");
  const count = data.readUInt16LE(end + 10);
  const offset = data.readUInt32LE(end + 16);
  if (
    data.readUInt16LE(end + 4) ||
    data.readUInt16LE(end + 6) ||
    data.readUInt16LE(end + 8) !== count ||
    count === 65535 ||
    count > SKILL_LIMITS.files ||
    offset + data.readUInt32LE(end + 12) !== end
  )
    throw new SkillError("skills_limit", 413);
  const entries = new Map<
    string,
    { size: number; mode: number; directory: boolean }
  >();
  let cursor = offset;
  let total = 0;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > end || data.readUInt32LE(cursor) !== 0x02014b50)
      throw new SkillError("skills_invalid");
    const length = data.readUInt16LE(cursor + 28);
    const next =
      cursor +
      46 +
      length +
      data.readUInt16LE(cursor + 30) +
      data.readUInt16LE(cursor + 32);
    if (next > end || data.readUInt16LE(cursor + 8) & 1)
      throw new SkillError("skills_invalid");
    const name = data
      .subarray(cursor + 46, cursor + 46 + length)
      .toString("utf8");
    const directory = name.endsWith("/");
    const path = skillPath(directory ? name.slice(0, -1) : name);
    const mode = data.readUInt32LE(cursor + 38) >>> 16;
    const kind = mode & 0o170000;
    if (
      (kind && kind !== (directory ? 0o040000 : 0o100000)) ||
      entries.has(name) ||
      [...entries.keys()].some((key) => key.replace(/\/$/, "") === path)
    )
      throw new SkillError("skills_invalid");
    const size = data.readUInt32LE(cursor + 24);
    total += size;
    if (total > SKILL_LIMITS.packageBytes)
      throw new SkillError("skills_limit", 413);
    entries.set(name, { size, mode: mode & 0o700 || 0o600, directory });
    cursor = next;
  }
  if (cursor !== end) throw new SkillError("skills_invalid");
  const seen = new Set<string>();
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(data, {
      filter(file) {
        const entry = entries.get(file.name);
        if (!entry || seen.has(file.name) || entry.size !== file.originalSize)
          throw new SkillError("skills_invalid");
        seen.add(file.name);
        return true;
      },
    });
  } catch {
    throw new SkillError("skills_invalid");
  }
  if (Object.keys(files).length !== entries.size)
    throw new SkillError("skills_invalid");
  for (const [name, entry] of entries) {
    const target = join(destination, name);
    if (entry.directory) await mkdir(target, { recursive: true, mode: 0o700 });
    else {
      if (files[name]!.length !== entry.size)
        throw new SkillError("skills_invalid");
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, files[name]!, { flag: "wx", mode: entry.mode });
    }
  }
}
