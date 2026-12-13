import { describe, expect, it } from "vitest";
import { mcpSchemaFields } from "./mcp-schema-fields.js";

describe("MCP schema fields", () => {
  it("lists properties with their type and whether they are required", () => {
    expect(
      mcpSchemaFields(
        JSON.stringify({
          type: "object",
          properties: {
            amount: { type: "number" },
            note: { type: ["string", "null"] },
            side: { enum: ["buy", "sell"] },
            raw: {},
          },
          required: ["amount", 3],
        }),
      ),
    ).toEqual([
      { name: "amount", type: "number", required: true },
      { name: "note", type: "string | null", required: false },
      { name: "side", type: "enum", required: false },
      { name: "raw", type: "any", required: false },
    ]);
  });

  it("returns no fields for an object schema without properties", () => {
    expect(mcpSchemaFields('{ "type": "object" }')).toEqual([]);
  });

  it("rejects schemas that are not JSON objects", () => {
    expect(mcpSchemaFields("{ type: object")).toBeUndefined();
    expect(mcpSchemaFields("[]")).toBeUndefined();
  });
});
