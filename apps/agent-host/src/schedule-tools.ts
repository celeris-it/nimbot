import { createServerTool } from "./server-tool.js";

const time = { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" };

export function createScheduleToolDefinitions() {
  const definitions = [
    createServerTool({
      operation: "schedule.context",
      name: "schedule_context",
      description:
        "Read the current local date, local time, and panel-configured IANA time zone when the owner asks to schedule a reminder or recurring task. Use this to resolve relative dates and times. Tell the owner which zone applies. To use a different zone, ask the owner to update Schedule time zone in the panel first.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    }),
    createServerTool({
      operation: "schedule.create",
      name: "schedule_create",
      description:
        "Create a durable schedule immediately without confirmation. Read schedule_context first and use its timeZone. Use once for a single future action instead of sleep. Prefer once, daily, weekly or interval before cron. Provide a standalone prompt. Delivery defaults to this task's channel. Web schedules run without an open browser or linked bot; results are saved in the panel chat. WhatsApp delivers only within 24 hours of the owner's last WhatsApp message; otherwise the result stays in the panel.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", minLength: 1, maxLength: 60 },
          prompt: { type: "string", minLength: 1, maxLength: 4000 },
          timeZone: { type: "string" },
          deliveryChannel: {
            type: "string",
            enum: ["telegram", "discord", "whatsapp", "web"],
          },
          cadence: {
            type: "object",
            oneOf: [
              {
                properties: { kind: { const: "webhook" } },
                required: ["kind"],
                additionalProperties: false,
              },
              {
                properties: {
                  kind: { const: "once" },
                  date: { type: "string", format: "date" },
                  time,
                },
                required: ["kind", "date", "time"],
                additionalProperties: false,
              },
              {
                properties: { kind: { const: "daily" }, time },
                required: ["kind", "time"],
                additionalProperties: false,
              },
              {
                properties: {
                  kind: { const: "weekly" },
                  time,
                  weekdays: {
                    type: "array",
                    items: { type: "integer", minimum: 0, maximum: 6 },
                    minItems: 1,
                    maxItems: 7,
                    description: "Sunday = 0 through Saturday = 6.",
                  },
                },
                required: ["kind", "time", "weekdays"],
                additionalProperties: false,
              },
              {
                properties: {
                  kind: { const: "interval" },
                  minutes: { type: "integer", minimum: 15 },
                },
                required: ["kind", "minutes"],
                additionalProperties: false,
              },
              {
                properties: {
                  kind: { const: "cron" },
                  expression: { type: "string", maxLength: 100 },
                },
                required: ["kind", "expression"],
                additionalProperties: false,
              },
            ],
          },
        },
        required: ["name", "prompt", "timeZone", "cadence"],
        additionalProperties: false,
      },
    }),
  ];
  const settings = definitions[1]!.inputSchema as {
    properties: Record<string, unknown>;
    required: string[];
  };
  const id = { type: "string", format: "uuid" };
  return [
    ...definitions,
    ...["list", "get", "update", "delete", "set_enabled"].map((action) =>
      createServerTool({
        operation: `schedule.${action}`,
        name: `schedule_${action}`,
        description:
          action === "delete"
            ? "Delete one of your schedules without confirmation. For a once task, delete its schedule only after checking the action succeeded. Queued tasks and their results are preserved."
            : `${action} your own schedules without confirmation. Get returns full settings and recent runs; list returns summaries. Update requires full settings and preserves the delivery channel when omitted.`,
        inputSchema: {
          type: "object",
          properties:
            action === "list"
              ? {}
              : {
                  ...(action === "update" ? settings.properties : {}),
                  id,
                  ...(action === "set_enabled"
                    ? { enabled: { type: "boolean" } }
                    : {}),
                },
          required:
            action === "list"
              ? []
              : [
                  "id",
                  ...(action === "update" ? settings.required : []),
                  ...(action === "set_enabled" ? ["enabled"] : []),
                ],
          additionalProperties: false,
        },
      }),
    ),
  ];
}
