import type { AgentHostConfig } from "../host/agent-host.js";
import type { WhatsAppQueuedTask } from "../tasks/task-queue.js";
import {
  ATTACHMENT_LIMIT,
  attachmentName,
  createWorkspaceAttachments,
} from "../telegram/telegram-attachments.js";
import type { WhatsAppTarget } from "./whatsapp-configuration.js";
import { GRAPH_API, isWhatsAppMessageId } from "./whatsapp-identity.js";

/** One inbound media object; Meta keeps the bytes until the Server downloads them. */
export interface WhatsAppDocument {
  mediaId: string;
  name: string;
  mimeType: string;
}

export interface WhatsAppAttachmentInput {
  document?: WhatsAppDocument;
  replyMessageId?: string;
  error?: "too_large" | "unavailable";
}

const mediaTypes = ["document", "image", "audio", "video"] as const;
const extensions: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "audio/ogg": ".ogg",
  "audio/mpeg": ".mp3",
  "audio/mp4": ".m4a",
  "audio/aac": ".aac",
  "video/mp4": ".mp4",
  "video/3gpp": ".3gp",
  "application/pdf": ".pdf",
  "text/plain": ".txt",
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

/** Reads the media part of one webhook message, without contacting Meta. */
export function whatsAppAttachmentInput(message: Record<string, unknown>): {
  input?: WhatsAppAttachmentInput;
  caption: string;
} {
  const type = message.type;
  const replyTo = record(message.context).id;
  if (!mediaTypes.includes(type as (typeof mediaTypes)[number]))
    return {
      caption: "",
      ...(isWhatsAppMessageId(replyTo)
        ? { input: { replyMessageId: replyTo } }
        : {}),
    };
  const media = record(message[type as string]);
  const caption = typeof media.caption === "string" ? media.caption : "";
  if (typeof media.file_size === "number" && media.file_size > ATTACHMENT_LIMIT)
    return { caption, input: { error: "too_large" } };
  const mimeType =
    typeof media.mime_type === "string"
      ? media.mime_type.split(";")[0]!.trim().toLowerCase()
      : "";
  if (
    typeof media.id !== "string" ||
    !/^\d{1,32}$/.test(media.id) ||
    !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mimeType)
  )
    return { caption, input: { error: "unavailable" } };
  const name =
    typeof media.filename === "string" && media.filename.trim()
      ? attachmentName(media.filename)
      : `${String(type)}-${media.id}${extensions[mimeType] ?? ""}`;
  return {
    caption,
    input: { document: { mediaId: media.id, name, mimeType } },
  };
}

/** Meta serves media from its CDN; refuse any other download host. */
function mediaUrl(value: unknown) {
  if (typeof value !== "string" || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  return url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.port &&
    (url.hostname.endsWith(".fbsbx.com") ||
      url.hostname.endsWith(".whatsapp.net"))
    ? url.href
    : undefined;
}

/**
 * Downloads inbound media by ID into the task's attachment folder, and
 * returns exported files for upload. Same limits as the other channels.
 */
export function createWhatsAppAttachments(
  host: AgentHostConfig,
  resolve: (id: string) => Promise<WhatsAppTarget | undefined>,
  request = fetch,
) {
  const workspace = createWorkspaceAttachments(host, request);
  return {
    take: workspace.take,
    async save(
      task: WhatsAppQueuedTask,
      document: WhatsAppDocument,
      cancel: AbortSignal,
      canTransfer: () => boolean,
    ) {
      const signal = AbortSignal.any([cancel, AbortSignal.timeout(60_000)]);
      const target = await resolve(task.agentId);
      const available = () => canTransfer() && target?.isCurrent() === true;
      if (
        !target ||
        target.phoneNumberId !== task.origin.phoneNumberId ||
        target.ownerId !== task.origin.ownerId ||
        !/^\d{1,32}$/.test(document.mediaId) ||
        !available()
      )
        throw new Error("WhatsApp chat is unavailable");
      const authorization = {
        Authorization: `Bearer ${target.credentials.accessToken}`,
      };
      const response = await request(
        `${GRAPH_API}/${document.mediaId}?phone_number_id=${target.phoneNumberId}`,
        { headers: authorization, redirect: "error", signal },
      );
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new Error("WhatsApp media is unavailable");
      }
      const media = record(await response.json());
      const url = mediaUrl(media.url);
      const size =
        typeof media.file_size === "number"
          ? media.file_size
          : Number(media.file_size);
      if (
        media.id !== document.mediaId ||
        !url ||
        !Number.isSafeInteger(size) ||
        size < 0 ||
        size > ATTACHMENT_LIMIT
      )
        throw new Error("WhatsApp media does not match the saved message");
      await workspace.importFile(
        url,
        task.id,
        document.name,
        size,
        signal,
        available,
        authorization,
      );
    },
  };
}
