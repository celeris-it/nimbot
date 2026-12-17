import { z } from "zod";
import { RULE_MARKDOWN_LIMIT } from "../agents/agent-rules.js";
import { AGENT_REFERENCE_LIMIT } from "../agents/agent-registry.js";
import { isDiscordId } from "../discord/discord-identity.js";
import { isApiKey } from "../providers/provider-contracts.js";
import { usernamePattern } from "./panel-authentication.js";

/** Form field schemas for the panel API. Each route supplies its own error message. */
export const AGENT_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;

export const providerKeyForm = z.object({ key: z.custom<string>(isApiKey) });

export const peerGrantForm = z.object({
  target: z.string(),
  permission: z.enum(["note", "delegate"]),
});

export const approvalRuleForm = z.object({
  actionType: z.string().trim(),
  target: z.string().trim(),
  effect: z.enum(["ask", "deny", "allow"]),
  // An empty field means "no expiry"; Number() keeps the previous parsing of the rest.
  ttlDays: z
    .string()
    .transform((days) => (days === "" ? undefined : Number(days)))
    .pipe(z.number().int().min(1).max(365).optional()),
});

/** An empty field is an unlimited budget. */
const tokenBudget = z
  .string()
  .transform((value) => (value === "" ? null : Number(value)))
  .pipe(z.number().int().min(1).max(1_000_000_000).nullable())
  .optional();

export const settingsForm = z.object({
  name: z.string().trim().min(1).max(128),
  instructions: z.string().max(4000),
  referenceText: z.string().max(AGENT_REFERENCE_LIMIT).optional(),
  contactTokenBudget: tokenBudget,
  contactsTokenBudget: tokenBudget,
  contactRetentionDays: z
    .string()
    .transform((value) => (value === "" ? null : Number(value)))
    .pipe(z.number().int().min(1).max(3650).nullable())
    .optional(),
});

export const ruleForm = z.strictObject({
  markdown: z
    .string()
    .max(RULE_MARKDOWN_LIMIT)
    .refine((value) => Boolean(value.trim())),
});

export const discordConfigureForm = z.object({
  ownerId: z.custom<string>(isDiscordId),
  token: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._-]{1,256}$/),
});

export const whatsappConfigureForm = z.object({
  phoneNumberId: z
    .string()
    .trim()
    .regex(/^[1-9]\d{4,19}$/),
  ownerNumber: z
    .string()
    .trim()
    .regex(/^\+?[\d\s().-]{5,30}$/),
  accessToken: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._|-]{16,2048}$/),
  appSecret: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9]{16,128}$/),
});

export const discordTestForm = z.strictObject({
  requestId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
});

export const tokenForm = z.object({ token: z.string().trim().min(1).max(256) });

export const telegramConfigureForm = z.object({
  ownerId: z
    .string()
    .regex(/^[1-9]\d*$/)
    .refine((id) => Number.isSafeInteger(Number(id)))
    .transform(Number),
  token: tokenForm.shape.token,
});

export const registerAgentForm = z
  .object({
    name: settingsForm.shape.name,
    ownerId: telegramConfigureForm.shape.ownerId.optional(),
    token: telegramConfigureForm.shape.token.optional(),
    instructions: settingsForm.shape.instructions.default(""),
    globalListening: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    ownerUserId: z.string().uuid().optional(),
  })
  .refine(
    ({ ownerId, token }) => (ownerId === undefined) === (token === undefined),
  );

export const contactReplyForm = z.object({
  text: z.string().trim().min(1).max(4096),
});

export const contactBlockForm = z.object({
  blocked: z.enum(["true", "false"]).transform((value) => value === "true"),
});

/** The agent being confirmed is the one in the path. */
export const confirmForm = (id: string) => z.object({ confirm: z.literal(id) });

export const deleteAgentForm = (id: string) =>
  z
    .object({ confirm: z.literal(id), deleteData: z.enum(["true", "false"]) })
    .refine(() => AGENT_ID.test(id));

export const processForm = (id: string) =>
  z
    .object({
      action: z.enum(["start", "stop", "restart"]),
      confirm: z.unknown().optional(),
    })
    .refine(
      (form) =>
        AGENT_ID.test(id) && (form.action === "start" || form.confirm === id),
    );

export const loginAttemptParams = z.object({
  attempt: z.string().regex(/^[a-f0-9-]{36}$/),
});

export const delegationParams = z.object({
  delegationId: z
    .string()
    .regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/),
});

/** Unknown fields are reported before missing or malformed ones. */
export const scheduleForm = z.strictObject({
  deliveryChannel: z
    .enum(["telegram", "discord", "whatsapp", "web"])
    .optional(),
  name: z.string(),
  prompt: z.string(),
  cadence: z.string(),
  timeZone: z.string(),
});

const username = z.string().regex(usernamePattern);
const accountPassword = z.string().min(8).max(256);
export const setupPasswordForm = z
  .strictObject({
    token: z.string().max(256),
    username,
    password: accountPassword,
    confirmation: accountPassword,
  })
  .refine((value) => value.password === value.confirmation);
export const loginForm = z.strictObject({
  username: z.string().max(64).optional(),
  password: z.string().max(256),
});
export const acceptInvitationForm = z
  .strictObject({
    token: z.string().max(256),
    username,
    password: accountPassword,
    confirmation: accountPassword,
  })
  .refine((value) => value.password === value.confirmation);
export const invitationForm = z.strictObject({
  role: z.enum(["admin", "member"]),
});
export const userChangeForm = z
  .strictObject({
    role: z.enum(["admin", "member"]).optional(),
    disabled: z.enum(["true", "false"]).optional(),
  })
  .refine((value) => value.role !== undefined || value.disabled !== undefined);
export const passwordResetForm = z
  .strictObject({
    password: accountPassword,
    confirmation: accountPassword,
  })
  .refine((value) => value.password === value.confirmation);
export const passwordChangeForm = z
  .strictObject({
    currentPassword: z.string().max(256),
    password: accountPassword,
    confirmation: accountPassword,
  })
  .refine((value) => value.password === value.confirmation);
export const agentOwnerForm = z.strictObject({
  ownerUserId: z.string().uuid(),
});
export const agentPermissionsForm = z.strictObject({
  canCreateAgents: z.enum(["true", "false"]),
});
