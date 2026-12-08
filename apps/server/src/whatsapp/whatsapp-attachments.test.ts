import { expect, it, vi } from "vitest";
import { ATTACHMENT_LIMIT } from "../telegram/telegram-attachments.js";
import {
  createWhatsAppAttachments,
  whatsAppAttachmentInput,
} from "./whatsapp-attachments.js";

const host = { url: "http://127.0.0.1:9000", token: "host-token" };
const target = {
  phoneNumberId: "106540352242922",
  ownerId: "5491155550100",
  credentials: { accessToken: "EAAGtoken000000000", appSecret: "s" },
  isCurrent: () => true,
};
const task = {
  id: "task-1",
  agentId: "a",
  prompt: "",
  origin: {
    platform: "whatsapp" as const,
    phoneNumberId: target.phoneNumberId,
    ownerId: target.ownerId,
    messageId: "wamid.1",
  },
};
const document = {
  mediaId: "123456",
  name: "report.pdf",
  mimeType: "application/pdf",
};

it("reads one media object per message with the same limits as other channels", () => {
  expect(
    whatsAppAttachmentInput({
      type: "image",
      image: { id: "42", mime_type: "image/jpeg; q=1", caption: "look" },
    }),
  ).toEqual({
    caption: "look",
    input: {
      document: { mediaId: "42", name: "image-42.jpg", mimeType: "image/jpeg" },
    },
  });
  expect(
    whatsAppAttachmentInput({
      type: "document",
      document: {
        id: "1",
        mime_type: "application/pdf",
        file_size: ATTACHMENT_LIMIT + 1,
      },
    }),
  ).toEqual({ caption: "", input: { error: "too_large" } });
  expect(
    whatsAppAttachmentInput({ type: "document", document: { id: "../x" } }),
  ).toEqual({ caption: "", input: { error: "unavailable" } });
  expect(
    whatsAppAttachmentInput({ type: "text", context: { id: "wamid.doc" } }),
  ).toEqual({ caption: "", input: { replyMessageId: "wamid.doc" } });
  expect(whatsAppAttachmentInput({ type: "text" })).toEqual({ caption: "" });
});

it("downloads inbound media by ID with the Server credential and stores it for the task", async () => {
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith("https://graph.facebook.com/"))
      return new Response(
        JSON.stringify({
          id: "123456",
          url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1",
          file_size: 4,
          mime_type: "application/pdf",
        }),
      );
    if (url.startsWith("https://lookaside.fbsbx.com/"))
      return new Response("data", { headers: { "Content-Length": "4" } });
    expect(url).toBe(`${host.url}/attachments/task-1/report.pdf`);
    expect(init?.headers).toMatchObject({
      Authorization: "Bearer host-token",
    });
    return new Response(null, { status: 204 });
  });
  const attachments = createWhatsAppAttachments(
    host,
    async () => target,
    request as unknown as typeof fetch,
  );
  await attachments.save(
    task,
    document,
    new AbortController().signal,
    () => true,
  );
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls[0]![0]).toBe(
    "https://graph.facebook.com/v23.0/123456?phone_number_id=106540352242922",
  );
  for (const call of request.mock.calls.slice(0, 2))
    expect((call[1] as RequestInit).headers).toMatchObject({
      Authorization: "Bearer EAAGtoken000000000",
    });
});

it.each([
  ["a host outside Meta", "https://attacker.example/file", 4],
  ["plain HTTP", "http://lookaside.fbsbx.com/file", 4],
  [
    "an oversized file",
    "https://lookaside.fbsbx.com/file",
    ATTACHMENT_LIMIT + 1,
  ],
])("refuses media from %s before downloading", async (_name, url, size) => {
  const request = vi.fn(
    async () =>
      new Response(JSON.stringify({ id: "123456", url, file_size: size })),
  );
  const attachments = createWhatsAppAttachments(
    host,
    async () => target,
    request as unknown as typeof fetch,
  );
  await expect(
    attachments.save(task, document, new AbortController().signal, () => true),
  ).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
});

it("refuses a task from a replaced owner without contacting Meta", async () => {
  const request = vi.fn();
  const attachments = createWhatsAppAttachments(
    host,
    async () => ({ ...target, ownerId: "5491100000000" }),
    request as unknown as typeof fetch,
  );
  await expect(
    attachments.save(task, document, new AbortController().signal, () => true),
  ).rejects.toThrow("unavailable");
  expect(request).not.toHaveBeenCalled();
});
