import { mkdtemp, rm, stat, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  openAgentRegistry,
  WhatsAppNumberAlreadyAssigned,
} from "../agents/agent-registry.js";
import { openWhatsAppSecrets } from "./whatsapp-secret.js";
import {
  createWhatsAppConfiguration,
  WhatsAppOwnerIsAgentNumber,
} from "./whatsapp-configuration.js";
import {
  InvalidWhatsAppCredentials,
  verifyWhatsAppNumber,
} from "./whatsapp-identity.js";

const settings = {
  phoneNumberId: "106540352242922",
  accessToken: "EAAGtokenfirst0000",
  appSecret: "0123456789abcdef0123456789abcdef",
  ownerNumber: "+54 9 11 5555-0100",
};
const verified = vi.fn(async (phoneNumberId: string) => ({
  phoneNumberId,
  displayNumber: "15550001111",
}));

it("stores private credentials, keeps the verify token, replaces and removes without touching the agent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "whatsapp-config-"));
  const path = join(dir, "state.sqlite");
  let registry = openAgentRegistry(path);
  try {
    registry.createPending({ id: "a", name: "A", ownerId: 42 });
    const before = registry.get("a");
    const secrets = await openWhatsAppSecrets(join(dir, "whatsapp-secrets"));
    let config = createWhatsAppConfiguration(registry, secrets, verified);
    await config.configure("a", settings);
    const connection = registry.getWhatsAppConnection("a")!;
    expect(connection).toMatchObject({
      phoneNumberId: "106540352242922",
      displayNumber: "15550001111",
      ownerId: "5491155550100",
      lastInboundAt: null,
    });
    expect(connection.verifyToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await stat(join(dir, "whatsapp-secrets"))).mode & 0o077).toBe(0);
    const file = join(
      dir,
      "whatsapp-secrets",
      connection.credentialRef.slice(5),
    );
    expect((await stat(file)).mode & 0o077).toBe(0);
    const database = await readFile(path);
    expect(database.includes(Buffer.from(settings.accessToken))).toBe(false);
    expect(database.includes(Buffer.from(settings.appSecret))).toBe(false);

    registry.recordWhatsAppInbound("a", "106540352242922", "5491155550100", 5);
    registry.close();
    registry = openAgentRegistry(path);
    config = createWhatsAppConfiguration(registry, secrets, verified);
    const old = await config.resolve("a");
    expect(old?.credentials).toEqual({
      accessToken: settings.accessToken,
      appSecret: settings.appSecret,
    });
    await config.configure("a", {
      ...settings,
      accessToken: "EAAGtokensecond000",
    });
    expect(old?.isCurrent()).toBe(false);
    const replaced = registry.getWhatsAppConnection("a")!;
    expect(replaced.verifyToken).toBe(connection.verifyToken);
    expect(replaced.lastInboundAt).toBe(5);
    expect(await readdir(join(dir, "whatsapp-secrets"))).toHaveLength(1);

    await config.configure("a", { ...settings, ownerNumber: "5491155550199" });
    expect(registry.getWhatsAppConnection("a")!.lastInboundAt).toBeNull();
    expect(registry.get("a")).toEqual(before);

    const active = await config.resolve("a");
    await config.remove("a");
    expect(active?.isCurrent()).toBe(false);
    expect(registry.getWhatsAppConnection("a")).toBeUndefined();
    expect(await readdir(join(dir, "whatsapp-secrets"))).toEqual([]);
    expect(registry.get("a")).toEqual(before);
  } finally {
    registry.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it("rejects invalid input, an owner equal to the agent number and a number assigned elsewhere", async () => {
  const dir = await mkdtemp(join(tmpdir(), "whatsapp-config-"));
  const registry = openAgentRegistry(":memory:");
  try {
    for (const id of ["a", "b"]) registry.createPending({ id, name: id });
    const secrets = await openWhatsAppSecrets(dir);
    const config = createWhatsAppConfiguration(registry, secrets, verified);
    await expect(
      config.configure("a", { ...settings, ownerNumber: "12" }),
    ).rejects.toThrow("Invalid WhatsApp owner");
    await expect(
      config.configure("a", { ...settings, phoneNumberId: "abc" }),
    ).rejects.toThrow("Invalid WhatsApp phone number ID");
    await expect(
      config.configure("a", { ...settings, appSecret: "short" }),
    ).rejects.toThrow("Invalid WhatsApp App Secret");
    await expect(config.configure("missing", settings)).rejects.toThrow(
      "Agent is unavailable",
    );
    await expect(
      config.configure("a", { ...settings, ownerNumber: "+1 555 000 1111" }),
    ).rejects.toBeInstanceOf(WhatsAppOwnerIsAgentNumber);
    expect(await readdir(dir)).toEqual([]);

    await config.configure("a", settings);
    await expect(config.configure("b", settings)).rejects.toBeInstanceOf(
      WhatsAppNumberAlreadyAssigned,
    );
    expect(await readdir(dir)).toHaveLength(1);
    expect(registry.getWhatsAppConnection("b")).toBeUndefined();
  } finally {
    registry.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it("refuses stale edits and keeps the agent while a WhatsApp connection exists", () => {
  const registry = openAgentRegistry(":memory:");
  try {
    registry.createPending({ id: "a", name: "A" });
    const connection = {
      phoneNumberId: "106540352242922",
      displayNumber: "15550001111",
      ownerId: "5491155550100",
      credentialRef: `file:whatsapp-${"a".repeat(36)}`,
      verifyToken: "t".repeat(43),
    };
    registry.setWhatsAppConnection("a", connection, null);
    expect(() =>
      registry.setWhatsAppConnection(
        "a",
        { ...connection, credentialRef: `file:whatsapp-${"b".repeat(36)}` },
        null,
      ),
    ).toThrow("WhatsApp connection changed");
    expect(() =>
      registry.setWhatsAppConnection(
        "a",
        { ...connection, ownerId: connection.displayNumber },
        connection.credentialRef,
      ),
    ).toThrow("Invalid WhatsApp connection");
    registry.recordWhatsAppInbound("a", connection.phoneNumberId, "999999", 9);
    expect(registry.getWhatsAppConnection("a")!.lastInboundAt).toBeNull();
    registry.recordWhatsAppInbound(
      "a",
      connection.phoneNumberId,
      connection.ownerId,
      9,
    );
    registry.recordWhatsAppInbound(
      "a",
      connection.phoneNumberId,
      connection.ownerId,
      3,
    );
    expect(registry.getWhatsAppConnection("a")!.lastInboundAt).toBe(9);
  } finally {
    registry.close();
  }
});

it("verifies the number with Meta without exposing provider responses", async () => {
  const request = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          id: "106540352242922",
          display_phone_number: "+1 555-000-1111",
          verified_name: "Shop",
        }),
      ),
  );
  await expect(
    verifyWhatsAppNumber("106540352242922", "EAAGtokenfirst0000", request),
  ).resolves.toEqual({
    phoneNumberId: "106540352242922",
    displayNumber: "15550001111",
  });
  expect(request).toHaveBeenCalledWith(
    "https://graph.facebook.com/v23.0/106540352242922?fields=display_phone_number,verified_name",
    expect.objectContaining({
      headers: { Authorization: "Bearer EAAGtokenfirst0000" },
      redirect: "error",
    }),
  );
  await expect(
    verifyWhatsAppNumber(
      "106540352242922",
      "EAAGtokenfirst0000",
      async () =>
        new Response('{"error":{"message":"secret detail"}}', { status: 401 }),
    ),
  ).rejects.toBeInstanceOf(InvalidWhatsAppCredentials);
  await expect(
    verifyWhatsAppNumber("106540352242922", "EAAGtokenfirst0000", async () => {
      throw new Error("network");
    }),
  ).rejects.toThrow("Could not verify WhatsApp number");
  await expect(
    verifyWhatsAppNumber(
      "106540352242922",
      "EAAGtokenfirst0000",
      async () =>
        new Response(
          JSON.stringify({ id: "other", display_phone_number: "1" }),
        ),
    ),
  ).rejects.toThrow("Could not verify WhatsApp number");
  await expect(
    verifyWhatsAppNumber("106540352242922", "bad token", request),
  ).rejects.toBeInstanceOf(InvalidWhatsAppCredentials);
});
