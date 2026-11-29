import { McpCatalogValidationError } from "./mcp-catalog.js";

export function mcpEnvironment(value: unknown): Record<string, string> | null {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new McpCatalogValidationError(
      "Enter a JSON object of environment variables.",
    );
  const entries = Object.entries(value);
  if (
    entries.length > 32 ||
    entries.some(
      ([name, entry]) =>
        !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name) ||
        /^(?:PATH|HOME|TMPDIR|XDG_(?:CONFIG|DATA)_HOME|NPM_CONFIG_(?:CACHE|YES)|UV_(?:CACHE_DIR|PYTHON_INSTALL_DIR))$/i.test(
          name,
        ) ||
        typeof entry !== "string" ||
        entry.includes("\0"),
    ) ||
    Buffer.byteLength(JSON.stringify(value)) > 4096
  )
    throw new McpCatalogValidationError("Invalid MCP environment variables.");
  return entries.length ? Object.fromEntries(entries) : null;
}

export function mergeMcpEnvironment(
  publicEnvironment: Record<string, string> | null | undefined,
  environment: Record<string, string> | null | undefined,
): Record<string, string> {
  const publicValues = mcpEnvironment(publicEnvironment ?? null) ?? {};
  const privateValues = mcpEnvironment(environment ?? null) ?? {};
  if (
    Object.keys(publicValues).some((name) => Object.hasOwn(privateValues, name))
  )
    throw new McpCatalogValidationError("Invalid MCP environment variables.");
  return mcpEnvironment({ ...publicValues, ...privateValues }) ?? {};
}
