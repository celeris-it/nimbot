import { createServerTool } from "./server-tool.js";

/** Offered only to a global listening contact's task. */
export function createContactToolDefinitions() {
  return [
    createServerTool({
      operation: "contact.request_human",
      name: "request_human",
      description:
        "Hand the conversation to a person. Use it when the user asks for a person, when you cannot help, or when the request needs a human decision. The owner is notified and you stop answering this user until they resume you. After calling it, tell the user briefly that a person will reply here.",
      inputSchema: {
        type: "object",
        properties: {
          reason: {
            type: "string",
            maxLength: 500,
            description:
              "One sentence for the owner about what the user needs.",
          },
        },
        additionalProperties: false,
      },
    }),
  ];
}
