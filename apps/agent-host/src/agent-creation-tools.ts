import { createServerTool } from "./server-tool.js";

/** Static description only. The Server grants the tool and validates and approves every call. */
export function createAgentCreationToolDefinitions() {
  return [
    createServerTool({
      operation: "agent.create",
      name: "agent_create",
      description:
        "Request owner approval to create a new Nimbot agent with a name, instructions and an optional model. The agent starts without Telegram, Discord or WhatsApp; a person connects channels from the panel. Call this once per agent the owner asked for, and never put secrets in the instructions. You can't manage the agent after creating it.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", minLength: 1, maxLength: 128 },
          instructions: { type: "string", maxLength: 4000 },
          model: {
            type: "object",
            description:
              "Optional model for the new agent. Omit to use the default.",
            properties: {
              providerId: { type: "string", minLength: 1, maxLength: 128 },
              modelId: { type: "string", minLength: 1, maxLength: 256 },
              effort: { type: "string", minLength: 1, maxLength: 32 },
            },
            required: ["providerId", "modelId"],
            additionalProperties: false,
          },
        },
        required: ["name"],
        additionalProperties: false,
      },
    }),
  ];
}
