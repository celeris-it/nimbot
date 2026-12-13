export type McpSchemaField = { name: string; type: string; required: boolean };

export function mcpSchemaFields(schema: string): McpSchemaField[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(schema);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const properties = isRecord(parsed.properties) ? parsed.properties : {};
  const required = new Set(
    Array.isArray(parsed.required)
      ? parsed.required.filter((name) => typeof name === "string")
      : [],
  );
  return Object.entries(properties).map(([name, property]) => ({
    name,
    type: fieldType(property),
    required: required.has(name),
  }));
}

function fieldType(property: unknown) {
  if (!isRecord(property)) return "any";
  const { type } = property;
  if (typeof type === "string") return type;
  if (Array.isArray(type) && type.every((entry) => typeof entry === "string"))
    return type.join(" | ");
  if (Array.isArray(property.enum)) return "enum";
  return "any";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
