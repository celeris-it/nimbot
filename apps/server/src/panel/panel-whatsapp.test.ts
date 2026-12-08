import { mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { createPanel } from "./panel.js";
import { hashPassword } from "./panel-auth.js";
import { readPanelConfig } from "./panel-config.js";
import { openAgentRegistry } from "../agents/agent-registry.js";
import { openWhatsAppSecrets } from "../whatsapp/whatsapp-secret.js";
import { createWhatsAppConfiguration } from "../whatsapp/whatsapp-configuration.js";
import {
  InvalidWhatsAppCredentials,
  type verifyWhatsAppNumber,
} from "../whatsapp/whatsapp-identity.js";

it("protects WhatsApp configuration, isolates agents, and never returns credentials", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panel-whatsapp-"));
  const registry = openAgentRegistry(":memory:");
  try {
    for (const id of ["a", "b"])
      registry.createPending({ id, name: id, ownerId: 42 });
    const secrets = await openWhatsAppSecrets(dir);
    const verify = vi.fn<typeof verifyWhatsAppNumber>(
      async (phoneNumberId) => ({
        phoneNumberId,
        displayNumber: "15550100",
      }),
    );
    const whatsapp = createWhatsAppConfiguration(registry, secrets, verify);
    const config = readPanelConfig({
      PANEL_PASSWORD_HASH: await hashPassword("test-password"),
    });
    const testDelivery = vi.fn(
      async () =>
        ({
          id: "n1",
          agentId: "a",
          requestId: "test",
          channel: "whatsapp",
          status: "sent",
        }) as never,
    );
    const app = createPanel(config, {
      listAgentIds: () => ["a", "b"],
      getAgentSetup: (id) =>
        registry.get(id)
          ? { name: id, botUsername: null, provisioning: "pending" }
          : undefined,
      whatsapp: {
        ...whatsapp,
        status: () => ({
          state: "connected",
          lastInboundAt: null,
          windowOpen: false,
        }),
        test: testDelivery,
        get: (id) => registry.getWhatsAppConnection(id),
      },
    });
    let cookie = "";
    const post = (path: string, body: string, origin = config.origin) =>
      app.request(path, {
        method: "POST",
        headers: {
          Origin: origin,
          Cookie: cookie,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body,
      });
    const get = (id: string) =>
      app.request(`/api/agents/${id}/whatsapp`, {
        headers: { Cookie: cookie },
      });
    const accessToken = "EAAprivatetoken0123456789";
    const appSecret = "0123456789abcdef0123456789abcdef";
    const payload = new URLSearchParams({
      phoneNumberId: "1234567890",
      ownerNumber: "+54 9 11 5555-0000",
      accessToken,
      appSecret,
    }).toString();

    expect((await get("a")).status).toBe(401);
    expect((await post("/api/agents/a/whatsapp", payload)).status).toBe(401);
    expect(
      (await post("/api/agents/a/whatsapp/remove", "confirm=a")).status,
    ).toBe(401);
    expect(
      (await post("/api/agents/a/whatsapp/test", "requestId=test")).status,
    ).toBe(401);
    cookie = (await post("/api/login", "password=test-password")).headers
      .get("set-cookie")!
      .split(";")[0]!;

    expect(
      (await post("/api/agents/a/whatsapp", payload, "https://other.example"))
        .status,
    ).toBe(403);
    expect((await post("/api/agents/missing/whatsapp", payload)).status).toBe(
      404,
    );
    expect((await get("missing")).status).toBe(404);
    expect(await (await get("a")).json()).toEqual({
      connection: null,
      webhookUrl: `${config.origin}/whatsapp/webhook/a`,
      publicHttps: false,
    });

    for (const [field, value, code] of [
      ["phoneNumberId", "abc", "whatsapp_phone_number_id_invalid"],
      ["ownerNumber", "x", "whatsapp_owner_invalid"],
      ["accessToken", "short", "whatsapp_access_token_invalid"],
      ["appSecret", "bad secret!", "whatsapp_app_secret_invalid"],
    ] as const) {
      const body = new URLSearchParams(payload);
      body.set(field, value);
      const response = await post("/api/agents/a/whatsapp", body.toString());
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code });
    }
    expect(verify).not.toHaveBeenCalled();

    verify.mockRejectedValueOnce(new InvalidWhatsAppCredentials());
    const rejected = await post("/api/agents/a/whatsapp", payload);
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({
      code: "whatsapp_credentials_rejected",
    });
    const selfOwner = new URLSearchParams(payload);
    selfOwner.set("ownerNumber", "+1 555-0100");
    expect(
      await (await post("/api/agents/a/whatsapp", selfOwner.toString())).json(),
    ).toMatchObject({ code: "whatsapp_owner_is_agent_number" });
    expect(await readdir(dir)).toEqual([]);

    expect(
      await (await post("/api/agents/a/whatsapp", payload)).json(),
    ).toEqual({ saved: true, cleanupPending: false });
    const duplicate = await post("/api/agents/b/whatsapp", payload);
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({
      code: "whatsapp_number_already_assigned",
    });

    const detail = await (await get("a")).json();
    expect(detail).toMatchObject({
      connection: {
        phoneNumberId: "1234567890",
        displayNumber: "15550100",
        ownerId: "5491155550000",
      },
      status: { state: "connected", windowOpen: false },
    });
    const verifyToken = detail.connection.verifyToken as string;
    expect(verifyToken.length).toBeGreaterThan(20);
    const serialized = JSON.stringify(detail);
    for (const secret of [accessToken, appSecret, "file:"])
      expect(serialized).not.toContain(secret);
    expect(await (await get("b")).json()).toMatchObject({ connection: null });

    // Editing keeps the verify token so Meta's subscription stays valid.
    await post("/api/agents/a/whatsapp", payload);
    expect((await (await get("a")).json()).connection.verifyToken).toBe(
      verifyToken,
    );
    expect(await readdir(dir)).toHaveLength(1);

    expect(
      await (
        await post("/api/agents/a/whatsapp/test", "requestId=test")
      ).json(),
    ).toMatchObject({ status: "sent" });
    expect(testDelivery).toHaveBeenCalledWith("a", "test");

    const unconfirmed = await post(
      "/api/agents/a/whatsapp/remove",
      "confirm=b",
    );
    expect(unconfirmed.status).toBe(400);
    expect(await unconfirmed.json()).toMatchObject({
      code: "whatsapp_remove_confirmation",
    });
    expect(
      await (await post("/api/agents/a/whatsapp/remove", "confirm=a")).json(),
    ).toEqual({ removed: true, cleanupPending: false });
    expect(await (await get("a")).json()).toMatchObject({ connection: null });
    expect(registry.get("a")).toBeDefined();
    expect(await readdir(dir)).toEqual([]);
  } finally {
    registry.close();
    await rm(dir, { recursive: true, force: true });
  }
});
