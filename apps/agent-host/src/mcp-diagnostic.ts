/** Keep this wire contract compatible with the Server's bounded MCP diagnostic. */
export interface McpToolDiagnostic {
  attemptId: string;
  stage: "credentials" | "launch" | "initialize" | "list_tools" | "call_tool";
  message: string;
  category?: "transport" | "json_rpc" | "tool" | "local" | "configuration";
  errorCode?: string | number;
  httpStatus?: number;
  exitCode?: number;
  signal?: string;
  requests?: number;
  retryAfter?: string;
}
export function isMcpDiagnostic(value: unknown): value is McpToolDiagnostic {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  const keys = [
    "attemptId",
    "stage",
    "message",
    "category",
    "errorCode",
    "httpStatus",
    "exitCode",
    "signal",
    "requests",
    "retryAfter",
  ];
  return (
    Object.keys(data).every((key) => keys.includes(key)) &&
    typeof data.attemptId === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
      data.attemptId,
    ) &&
    typeof data.stage === "string" &&
    ["credentials", "launch", "initialize", "list_tools", "call_tool"].includes(
      data.stage,
    ) &&
    typeof data.message === "string" &&
    Buffer.byteLength(data.message) <= 512 &&
    (data.category === undefined ||
      ["transport", "json_rpc", "tool", "local", "configuration"].includes(
        String(data.category),
      )) &&
    (data.errorCode === undefined ||
      (typeof data.errorCode === "number" &&
        Number.isSafeInteger(data.errorCode)) ||
      (typeof data.errorCode === "string" &&
        /^[A-Z_0-9]{1,64}$/.test(data.errorCode))) &&
    ["httpStatus", "exitCode", "requests"].every(
      (key) =>
        data[key] === undefined ||
        (typeof data[key] === "number" && Number.isSafeInteger(data[key])),
    ) &&
    ["signal", "retryAfter"].every(
      (key) =>
        data[key] === undefined ||
        (typeof data[key] === "string" &&
          /^[\x20-\x7e]{1,64}$/.test(data[key])),
    ) &&
    Buffer.byteLength(JSON.stringify(data)) <= 1024
  );
}
export class McpToolError extends Error {
  constructor(readonly diagnostic: McpToolDiagnostic) {
    super(
      `MCP ${diagnostic.stage}: ${diagnostic.message} Reference: ${diagnostic.attemptId}`,
    );
  }
}
