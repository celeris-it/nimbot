import type { McpSessions } from "./mcp-sessions.js";
import { mcpEnvironment, mergeMcpEnvironment } from "./mcp-environment.js";
import { describePanelError, panelError } from "../panel/panel-errors.js";
import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  McpCatalogValidationError,
  type McpCatalog,
  type McpDefinition,
} from "./mcp-catalog.js";
import { isMcpBearer, type McpCredentials } from "./mcp-credentials.js";
import type {
  McpActivationResult,
  createMcpDiscovery,
} from "./mcp-discovery.js";
import { createMcpAttempt } from "./mcp-diagnostics.js";
import {
  attemptFilters,
  McpHistoryCursorError,
  type McpAttemptStore,
} from "./mcp-attempt-store.js";
import { mcpExamples } from "./mcp-examples.js";

export interface McpPanelDeps {
  sessions?: McpSessions;
  history?: McpAttemptStore;
  catalog: McpCatalog;
  credentials: McpCredentials;
  agentExists(id: string): boolean;
  discover: ReturnType<typeof createMcpDiscovery>;
}

const summarize = ({
  id,
  label,
  enabled,
  revision,
  credentialStatus,
  blockedTools,
  toolSetup,
}: McpDefinition) => ({
  id,
  label,
  enabled,
  revision,
  credentialStatus,
  ...(toolSetup ? { toolSetup } : {}),
  ...(blockedTools?.length ? { blockedTools } : {}),
});

async function jsonFields(c: Context): Promise<Record<string, unknown>> {
  const type = c.req
    .header("Content-Type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (type !== "application/json")
    throw new McpCatalogValidationError(
      "Use application/json for MCP requests.",
    );
  const value: unknown = await c.req.json().catch(() => undefined);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new McpCatalogValidationError("Invalid MCP request data.");
  return value as Record<string, unknown>;
}

const REVISION_ERROR = "Invalid MCP definition revision.";
const revisionFields = z.object({
  revision: z.int({ error: REVISION_ERROR }).min(1, { error: REVISION_ERROR }),
});
const accessFields = z.object({ enabled: z.boolean() });
const toolAccessFields = z.object({
  tool: z.string().min(1).max(128),
  enabled: z.boolean(),
});
const credentialFields = z.object({
  token: z.string().refine(isMcpBearer).nullable(),
});

function revisionOf(fields: Record<string, unknown>): number {
  const result = revisionFields.safeParse(fields);
  if (!result.success) throw new McpCatalogValidationError(REVISION_ERROR);
  return result.data.revision;
}

/** Mount after the authenticated panel's session, Origin and request-size checks. */
export function createMcpPanel({
  catalog,
  credentials,
  agentExists,
  discover,
  history,
  sessions,
}: McpPanelDeps) {
  const app = new Hono();
  const withRuntime = <T extends { id: string }>(definition: T) => ({
    ...definition,
    ...(sessions && catalog.get(definition.id)?.local
      ? { runtime: sessions.status(definition.id) }
      : {}),
  });
  const changed = (c: Context) =>
    c.json(panelError("mcp_settings_changed"), 409);
  app.onError((error, c) =>
    error instanceof McpCatalogValidationError
      ? c.json(describePanelError(error.message), 400)
      : c.json(panelError("mcp_unavailable"), 503),
  );

  async function checkConnection(
    definition: McpDefinition,
    signal: AbortSignal,
  ) {
    const { id, revision, endpoint, local } = definition;
    const binding = catalog.credentialBinding(id);
    const allowed = () => catalog.credentialBinding(id)?.revision === revision;
    if (!binding || binding.revision !== revision) return;
    if (signal.aborted || !allowed()) return;
    const attempt = createMcpAttempt({
      integrationId: id,
      revision,
      store: history,
      transport: local?.launcher ?? "https",
      operation: "connection_test",
      secrets: [endpoint, ...(local?.args ?? [])],
    });
    if (binding.required) {
      const unauthorized = {
        status: "unauthorized" as const,
        diagnostic: attempt.fail("credential_required"),
      };
      return { discovery: unauthorized, activation: unauthorized };
    }
    let environment: Record<string, string> | undefined;
    let credential: string | undefined;
    try {
      environment =
        local && binding.reference
          ? await credentials.readEnvironment(id, revision)
          : undefined;
      credential =
        !local && binding.reference
          ? await credentials.read(id, revision)
          : undefined;
    } catch {
      if (!allowed() || signal.aborted) {
        attempt.fail("cancelled", undefined, {}, "cancelled");
        return;
      }
      const unavailable = {
        status: "unavailable" as const,
        diagnostic: attempt.fail("credential_unreadable"),
      };
      return { discovery: unavailable, activation: unavailable };
    }
    if (!allowed() || signal.aborted) {
      attempt.fail("cancelled", undefined, {}, "cancelled");
      return;
    }
    if (binding.reference && !credential && !environment) {
      const unavailable = {
        status: "unavailable" as const,
        diagnostic: attempt.fail("credential_missing"),
      };
      return { discovery: unavailable, activation: unavailable };
    }
    if (local) await sessions?.retry(id);
    const discovery = local
      ? await discover(
          endpoint,
          undefined,
          signal,
          allowed,
          {
            target: { ...local, id },
            environment: environment ?? {},
            publicEnvironment: definition.publicEnvironment,
          },
          id,
          attempt,
        )
      : await discover(
          endpoint,
          credential,
          signal,
          allowed,
          undefined,
          id,
          attempt,
        );
    if (!allowed() || signal.aborted) {
      attempt.fail("cancelled", undefined, {}, "cancelled");
      return;
    }
    if (discovery.status !== "connected")
      return { discovery, activation: discovery };
    try {
      const update = catalog.activate(definition, discovery.tools);
      if (!update) {
        attempt.fail("settings_changed", undefined, {}, "cancelled");
        return;
      }
      const activation: McpActivationResult = {
        status: "connected",
        added: update.added,
        omitted: [
          ...new Set([...(discovery.omitted ?? []), ...update.omitted]),
        ],
      };
      await sessions?.reconcile();
      attempt.succeed();
      return { discovery, activation, definition: update.definition };
    } catch (error) {
      if (error instanceof McpCatalogValidationError) {
        attempt.stage = "list_tools";
        return {
          discovery,
          activation: {
            status: "catalog_limit" as const,
            diagnostic: attempt.fail("catalog_limit"),
          },
        };
      }
      attempt.fail("activation_failed", error);
      throw error;
    }
  }

  app.get("/mcp/:definitionId/attempts", (c) => {
    c.header("Cache-Control", "no-store");
    if (!history) return c.json(panelError("mcp_unavailable"), 503);
    const filters = attemptFilters.safeParse(c.req.query());
    if (!filters.success)
      return c.json({ error: "Invalid MCP history filters." }, 400);
    try {
      return c.json(history.list(c.req.param("definitionId"), filters.data));
    } catch (error) {
      if (!(error instanceof McpHistoryCursorError)) throw error;
      return c.json({ error: "Invalid MCP history cursor." }, 400);
    }
  });
  app.get("/mcp/:definitionId/attempts/:attemptId", (c) => {
    c.header("Cache-Control", "no-store");
    if (!history) return c.json(panelError("mcp_unavailable"), 503);
    if (!z.uuid().safeParse(c.req.param("attemptId")).success)
      return c.json({ error: "Invalid MCP attempt ID." }, 400);
    const entry = history.get(
      c.req.param("definitionId"),
      c.req.param("attemptId"),
    );
    return entry
      ? c.json(entry)
      : c.json({ error: "MCP attempt not found or expired." }, 404);
  });

  app.get("/mcp", (c) =>
    c.json({
      definitions: catalog.list().map((d) => withRuntime(summarize(d))),
      examples: mcpExamples,
    }),
  );
  app.post("/mcp/examples/:exampleId/discover", async (c) => {
    const example = mcpExamples.find(
      ({ id }) => id === c.req.param("exampleId"),
    );
    if (!example) return c.json(panelError("mcp_example_not_found"), 404);
    if (example.requiresBearerCredential)
      return c.json({ status: "unauthorized" });
    return c.json(
      await discover(example.endpoint, undefined, c.req.raw.signal),
    );
  });
  async function validateEnvironment(
    fields: Record<string, unknown>,
    previous?: McpDefinition,
  ) {
    if (
      !fields.local &&
      (fields.environment !== undefined ||
        fields.publicEnvironment !== undefined)
    )
      throw new McpCatalogValidationError(
        "Environment variables require a local MCP integration.",
      );
    if (!fields.local) return;
    const privateValues =
      fields.environment === undefined
        ? previous
          ? await credentials.readEnvironment(previous.id, previous.revision)
          : undefined
        : mcpEnvironment(fields.environment);
    if (
      previous &&
      fields.environment === undefined &&
      previous.credentialStatus === "saved" &&
      !privateValues
    )
      throw new Error("MCP credentials unavailable");
    const publicValues =
      fields.publicEnvironment === undefined
        ? previous?.publicEnvironment
        : mcpEnvironment(fields.publicEnvironment);
    mergeMcpEnvironment(publicValues, privateValues);
  }

  app.post("/mcp", async (c) => {
    const fields = await jsonFields(c);
    await validateEnvironment(fields);
    const pending = Array.isArray(fields.tools) && fields.tools.length === 0;
    const endpoint =
      typeof fields.endpoint === "string"
        ? URL.parse(fields.endpoint)?.href
        : undefined;
    const credentialRequired = mcpExamples.some(
      (example) =>
        example.requiresBearerCredential && example.endpoint === endpoint,
    );
    if (fields.environment !== undefined && fields.local === undefined)
      throw new McpCatalogValidationError(
        "Environment variables require a local MCP integration.",
      );
    const definition =
      fields.environment === undefined
        ? catalog.create(fields, pending, credentialRequired)
        : await credentials.withEnvironment(fields.environment, (reference) =>
            catalog.create(fields, pending, credentialRequired, reference),
          );
    await sessions?.reconcile();
    if (
      !pending ||
      credentialRequired ||
      (definition.local && !definition.enabled)
    )
      return c.json(withRuntime(definition), 201);
    const outcome = await checkConnection(definition, c.req.raw.signal);
    return c.json(
      {
        ...withRuntime(
          outcome?.definition ?? catalog.get(definition.id) ?? definition,
        ),
        ...(outcome?.activation ? { activation: outcome.activation } : {}),
      },
      201,
    );
  });
  app.get("/mcp/:definitionId", async (c) => {
    c.header("Cache-Control", "no-store");
    const definition = catalog.get(c.req.param("definitionId"));
    if (!definition) return c.json(panelError("mcp_definition_not_found"), 404);
    if (!definition.local) return c.json(definition);
    const environment = await credentials.readEnvironment(
      definition.id,
      definition.revision,
    );
    const binding = catalog.credentialBinding(definition.id);
    if (!binding || binding.revision !== definition.revision) return changed(c);
    if (binding.reference && !environment)
      return c.json(panelError("mcp_unavailable"), 503);
    return c.json({
      ...withRuntime(definition),
      environment: environment ?? {},
    });
  });
  app.post("/mcp/:definitionId", async (c) => {
    const fields = await jsonFields(c);
    if (fields.environment !== undefined && fields.local === undefined)
      throw new McpCatalogValidationError(
        "Environment variables require a local MCP integration.",
      );
    const id = c.req.param("definitionId");
    const revision = revisionOf(fields);
    const previous = catalog.get(id);
    if (!previous || previous.revision !== revision) return changed(c);
    await validateEnvironment(fields, previous);
    const updated =
      fields.environment === undefined
        ? catalog.update(id, revision, fields)
        : await credentials.withEnvironment(fields.environment, (reference) =>
            catalog.update(id, revision, fields, reference),
          );
    if (!updated) return changed(c);
    await sessions?.reconcile();
    return c.json({
      definition: withRuntime(updated),
      ...(await credentials.cleanup()),
    });
  });
  app.post("/mcp/:definitionId/delete", async (c) => {
    const revision = revisionOf(await jsonFields(c));
    if (!catalog.remove(c.req.param("definitionId"), revision))
      return changed(c);
    await sessions?.reconcile();
    return c.json(await credentials.cleanup());
  });
  app.post("/mcp/:definitionId/discover", async (c) => {
    const id = c.req.param("definitionId");
    const fields = await jsonFields(c);
    const revision = revisionOf(fields);
    const definition = catalog.get(id);
    if (!definition || definition.revision !== revision) return changed(c);
    const result = await checkConnection(definition, c.req.raw.signal);
    return result
      ? c.json({
          definition: withRuntime(result.definition ?? definition),
          discovery: result.discovery,
          activation: result.activation,
        })
      : changed(c);
  });
  app.post("/mcp/:definitionId/activate-tools", async (c) => {
    const fields = await jsonFields(c);
    const revision = revisionOf(fields);
    const definition = catalog.get(c.req.param("definitionId"));
    if (!definition || definition.revision !== revision) return changed(c);
    const result = await checkConnection(definition, c.req.raw.signal);
    return result
      ? c.json({
          definition: withRuntime(result.definition ?? definition),
          activation: result.activation,
        })
      : changed(c);
  });

  for (const route of ["/agents/:agentId/mcp", "/agents/:agentId/mcp/*"])
    app.use(route, async (c, next) => {
      if (!agentExists(c.req.param("agentId")!))
        return c.json(panelError("agent_not_found"), 404);
      await next();
    });
  app.get("/agents/:agentId/mcp", (c) => {
    const id = c.req.param("agentId");
    return c.json({
      definitions: catalog.list().map((definition) => {
        const grantedTools = catalog.toolGrants(id, definition.id);
        return {
          ...summarize(definition),
          accessEnabled: catalog.accessScope(id, definition.id) !== undefined,
          ...(grantedTools
            ? {
                tools: definition.tools.map(({ name, access }) => ({
                  name,
                  access,
                })),
                grantedTools,
              }
            : {}),
        };
      }),
    });
  });
  app.post("/agents/:agentId/mcp/:definitionId/tools", async (c) => {
    const fields = await jsonFields(c);
    const access = toolAccessFields.safeParse(fields);
    if (!access.success)
      throw new McpCatalogValidationError("Invalid MCP tool setting.");
    const agentId = c.req.param("agentId");
    const definitionId = c.req.param("definitionId");
    return catalog.setToolGrant(
      agentId,
      definitionId,
      revisionOf(fields),
      access.data.tool,
      access.data.enabled,
    )
      ? c.json({ grantedTools: catalog.toolGrants(agentId, definitionId) })
      : changed(c);
  });
  app.post("/agents/:agentId/mcp/:definitionId/access", async (c) => {
    const fields = await jsonFields(c);
    const access = accessFields.safeParse(fields);
    if (!access.success)
      throw new McpCatalogValidationError("Invalid MCP access setting.");
    return catalog.setAccess(
      c.req.param("agentId"),
      c.req.param("definitionId"),
      revisionOf(fields),
      access.data.enabled,
    )
      ? c.json({ accessEnabled: access.data.enabled })
      : changed(c);
  });
  app.post("/mcp/:definitionId/credential", async (c) => {
    const fields = await jsonFields(c);
    const parsed = credentialFields.safeParse(fields);
    if (!parsed.success)
      return c.json(panelError("invalid_mcp_bearer_credential"), 400);
    const { token } = parsed.data;
    const definitionId = c.req.param("definitionId");
    const revision = revisionOf(fields);
    if (catalog.get(definitionId)?.local)
      return c.json(panelError("invalid_mcp_bearer_credential"), 400);
    const result = await credentials.set(definitionId, revision, token);
    if (!result) return changed(c);
    const definition = catalog.get(definitionId);
    if (!definition || definition.revision !== revision + 1) return changed(c);
    if (token === null || definition.toolSetup !== "pending")
      return c.json({ ...result, definition });
    const outcome = await checkConnection(definition, c.req.raw.signal);
    return c.json({
      ...result,
      definition:
        outcome?.definition ?? catalog.get(definitionId) ?? definition,
      ...(outcome?.activation ? { activation: outcome.activation } : {}),
    });
  });
  return app;
}
