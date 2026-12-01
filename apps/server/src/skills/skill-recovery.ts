import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, relative } from "node:path";
import { checkedPath, exists, SkillError, skillPath } from "./skill-files.js";

/** Recover an interrupted directory replacement before discarding import temporaries. */
export async function recoverSkillWrites(state: string, temporary: string) {
  if (!(await exists(temporary))) return;
  await checkedPath(temporary);
  for (const name of await readdir(temporary)) {
    if (!name.startsWith("rollback-")) continue;
    const recovery = join(temporary, name);
    const record = join(recovery, "target.json");
    if (!(await exists(record))) continue;
    await checkedPath(record);
    const path = JSON.parse(await readFile(record, "utf8"));
    if (
      typeof path !== "string" ||
      !/^(?:skills|agents\/[a-z0-9][a-z0-9-]{0,47}\/workspace)\/\.agents\/skills\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(
        path,
      )
    )
      throw new SkillError("skills_invalid");
    const target = join(state, skillPath(path));
    const previous = join(recovery, "previous");
    if ((await exists(previous)) && !(await exists(target))) {
      await checkedPath(join(target, ".."));
      await rename(previous, target);
    }
    await rm(recovery, { recursive: true, force: true });
  }
}
export async function preserveSkill(
  state: string,
  temporary: string,
  target: string,
) {
  await mkdir(temporary, { mode: 0o700 });
  await writeFile(
    join(temporary, "target.json"),
    JSON.stringify(relative(state, target)),
    { flag: "wx", flush: true },
  );
  const previous = join(temporary, "previous");
  await rename(target, previous);
  return previous;
}
