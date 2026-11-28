import { Hono } from "hono";
import { z } from "zod";
import { panelError } from "../panel/panel-errors.js";
import {
  gitCreate,
  gitUpdate,
  GitCredentialConflict,
  type GitCredentials,
} from "./git-credentials.js";

/** Mounted behind panel authentication, Origin checks and body limits. */
export function createGitPanel(credentials: GitCredentials) {
  const app = new Hono();
  app.onError((error, c) =>
    c.json(
      panelError(
        error instanceof GitCredentialConflict
          ? "git_credentials_changed"
          : "git_credentials_unavailable",
      ),
      error instanceof GitCredentialConflict ? 409 : 503,
    ),
  );
  app.get("/git-credentials", (c) =>
    c.json({ credentials: credentials.list() }),
  );
  app.use("/git-credentials", async (c, next) => {
    if (
      c.req.method !== "GET" &&
      c.req.header("Content-Type")?.split(";")[0]?.trim() !== "application/json"
    )
      return c.json(panelError("git_credentials_invalid"), 400);
    await next();
  });
  app.use("/git-credentials/*", async (c, next) => {
    if (
      c.req.header("Content-Type")?.split(";")[0]?.trim() !== "application/json"
    )
      return c.json(panelError("git_credentials_invalid"), 400);
    await next();
  });
  app.post("/git-credentials", async (c) => {
    const input = gitCreate.safeParse(await c.req.json().catch(() => null));
    if (!input.success)
      return c.json(panelError("git_credentials_invalid"), 400);
    return c.json(credentials.create(input.data), 201);
  });
  app.patch("/git-credentials/:id", async (c) => {
    const input = gitUpdate.safeParse(await c.req.json().catch(() => null));
    if (!input.success)
      return c.json(panelError("git_credentials_invalid"), 400);
    const result = credentials.update(c.req.param("id"), input.data);
    return result
      ? c.json(result)
      : c.json(panelError("git_credentials_missing"), 404);
  });
  app.delete("/git-credentials/:id", async (c) => {
    const input = z
      .object({ revision: z.int().positive() })
      .strict()
      .safeParse(await c.req.json().catch(() => null));
    if (!input.success)
      return c.json(panelError("git_credentials_invalid"), 400);
    return credentials.remove(c.req.param("id"), input.data.revision)
      ? c.json({ deleted: true })
      : c.json(panelError("git_credentials_missing"), 404);
  });
  return app;
}
