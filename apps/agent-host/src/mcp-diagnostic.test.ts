import { expect, it } from "vitest";
import { isMcpDiagnostic, McpToolError } from "./mcp-diagnostic.js";
import { isToolOutcome } from "./tool-requests.js";
const diagnostic = {
  attemptId: "a0000000-0000-4000-8000-000000000099",
  stage: "call_tool",
  message: "The MCP endpoint provided no further details.",
  errorCode: -32000,
};
it("accepts old outcomes and bounded MCP diagnostics while rejecting stderr and unknown fields", () => {
  expect(isToolOutcome({ ok: false, error: "unavailable" })).toBe(true);
  expect(
    isToolOutcome({
      ok: false,
      error: "unavailable",
      mcpDiagnostic: diagnostic,
    }),
  ).toBe(true);
  expect(
    isToolOutcome({ ok: true, result: {}, mcpDiagnostic: diagnostic }),
  ).toBe(true);
  for (const value of [
    { ...diagnostic, detail: "stderr" },
    { ...diagnostic, message: "é".repeat(257) },
    { ...diagnostic, stage: "unknown" },
    { ...diagnostic, attemptId: "bad" },
  ])
    expect(isMcpDiagnostic(value)).toBe(false);
  if (!isMcpDiagnostic(diagnostic)) throw new Error("Invalid fixture");
  expect(new McpToolError(diagnostic).message).toContain(diagnostic.attemptId);
  expect(new McpToolError(diagnostic).message).toContain(diagnostic.message);
});
