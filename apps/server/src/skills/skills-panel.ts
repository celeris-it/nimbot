import { Hono, type Context } from "hono";
import { z } from "zod";
import { panelError } from "../panel/panel-errors.js";
import { SKILL_LIMITS } from "./skill-contracts.js";
import { SkillError } from "./skill-files.js";
import type { Skills } from "./skills.js";

/** Count bytes while reading; never buffer an unbounded upload through formData(). */
async function body(c: Context, maximum: number) {
  const reader = c.req.raw.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > maximum) {
        await reader.cancel();
        throw new SkillError("skills_limit", 413);
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}
async function json<T>(c: Context, schema: z.ZodType<T>) {
  let input: unknown;
  try {
    input = JSON.parse(
      (await body(c, SKILL_LIMITS.textBytes + 8192)).toString("utf8"),
    );
  } catch (error) {
    if (error instanceof SkillError) throw error;
    throw new SkillError("skills_invalid");
  }
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new SkillError("skills_invalid");
  return parsed.data;
}
/** Mounted after authentication and Origin checks in the panel. */
export function createSkillsPanel(
  skills: Skills,
  agentExists: (id: string) => boolean,
) {
  const app = new Hono();
  app.onError((error, c) => {
    if (error instanceof SkillError)
      return c.json(panelError(error.code), error.status);
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return c.json(panelError("skills_missing"), 404);
    return c.json(panelError("skills_unavailable"), 503);
  });
  for (const base of ["/skills", "/agents/:agentId/skills"]) {
    const scope = (c: Context) => {
      const id = c.req.param("agentId");
      if (id && !agentExists(id)) throw new SkillError("skills_missing", 404);
      return id ?? null;
    };
    app.get(base, async (c) => c.json(await skills.list(scope(c))));
    app.post(base, async (c) => {
      const input = await json(
        c,
        z.object({ id: z.string(), markdown: z.string() }).strict(),
      );
      return c.json(
        await skills.create(scope(c), input.id, input.markdown),
        201,
      );
    });
    app.post(`${base}/imports`, async (c) => {
      const target = scope(c);
      const type = c.req.header("Content-Type")?.split(";")[0]?.trim();
      if (type === "application/zip" || type === "application/octet-stream")
        return c.json(
          await skills.prepare(target, await body(c, SKILL_LIMITS.uploadBytes)),
          202,
        );
      const input = await json(
        c,
        z.object({ source: z.string().min(1).max(2048) }).strict(),
      );
      return c.json(await skills.prepare(target, input.source), 202);
    });
    app.get(`${base}/imports/:jobId`, async (c) =>
      c.json(await skills.importStatus(scope(c), c.req.param("jobId"))),
    );
    app.post(`${base}/imports/:jobId/install`, async (c) => {
      const input = await json(
        c,
        z
          .object({
            skills: z.array(z.string()).min(1).max(SKILL_LIMITS.files),
            replace: z.boolean().default(false),
          })
          .strict(),
      );
      return c.json(
        await skills.install(
          scope(c),
          c.req.param("jobId"),
          input.skills,
          input.replace,
        ),
      );
    });
    app.get(`${base}/:skillId`, async (c) =>
      c.json(await skills.detail(scope(c), c.req.param("skillId"))),
    );
    app.post(`${base}/:skillId/copy`, async (c) =>
      c.json(await skills.copy(scope(c), c.req.param("skillId")), 201),
    );
    app.post(`${base}/:skillId/remove`, async (c) => {
      await skills.remove(scope(c), c.req.param("skillId"));
      return c.json({ removed: true });
    });
    app.get(`${base}/:skillId/file`, async (c) => {
      const content = await skills.read(
        scope(c),
        c.req.param("skillId"),
        c.req.query("path") ?? "",
      );
      if (c.req.query("download") === "1")
        return new Response(content, {
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Disposition": "attachment",
            "X-Content-Type-Options": "nosniff",
          },
        });
      if (content.length > SKILL_LIMITS.textBytes)
        throw new SkillError("skills_limit", 413);
      try {
        return c.json({
          text: new TextDecoder("utf-8", { fatal: true }).decode(content),
          binary: content.includes(0),
        });
      } catch {
        return c.json({ binary: true });
      }
    });
    app.put(`${base}/:skillId/file`, async (c) =>
      c.json(
        await skills.write(
          scope(c),
          c.req.param("skillId"),
          c.req.query("path") ?? "",
          await body(c, SKILL_LIMITS.uploadBytes),
        ),
      ),
    );
    app.post(`${base}/:skillId/file/remove`, async (c) => {
      const input = await json(c, z.object({ path: z.string() }).strict());
      return c.json(
        await skills.removeFile(scope(c), c.req.param("skillId"), input.path),
      );
    });
  }
  return app;
}
