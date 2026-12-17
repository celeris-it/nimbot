import { expect, test } from "@playwright/test";

test("moves public MCP configuration out of private variables and preserves credentials", async ({
  page,
}) => {
  await page.goto("/login");
  await page.getByLabel("Username").fill("admin");
  await page
    .getByLabel("Password", { exact: true })
    .fill("panel-test-password");
  await page.getByRole("button", { name: "Sign in to the panel" }).click();
  await expect(
    page.getByRole("heading", { name: "Your agents." }),
  ).toBeVisible();
  const response = await page.request.post("/api/mcp", {
    headers: { Origin: "http://127.0.0.1:3199" },
    data: {
      label: "Public network fixture",
      endpoint: "",
      local: { launcher: "pnpm", args: ["example"] },
      enabled: false,
      tools: [],
      environment: {
        HYPERLIQUID_NETWORK: "testnet",
        HYPERLIQUID_PRIVATE_KEY: "private-fixture",
      },
    },
  });
  expect(response.ok()).toBe(true);
  const definition = await response.json();
  await page.goto(`/mcp/${definition.id}`);
  await page.getByRole("tab", { name: /^Environment/ }).click();
  const publicGroup = page.getByRole("group", {
    name: "Public environment variables (optional)",
    exact: true,
  });
  const privateGroup = page.getByRole("group", {
    name: "Private environment variables (optional)",
    exact: true,
  });
  await expect(publicGroup.getByLabel("Variable name")).toHaveCount(0);
  await publicGroup
    .getByRole("button", { name: "Add public variable", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await expect(publicGroup.getByLabel("Variable name")).toBeFocused();
  await publicGroup.getByLabel("Variable name").fill("HYPERLIQUID_NETWORK");
  await publicGroup.getByLabel("Variable value").fill("testnet");
  await expect(publicGroup.getByLabel("Variable value")).toHaveJSProperty(
    "type",
    "text",
  );
  await page.getByRole("button", { name: "Save integration" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Use a unique variable name" }),
  ).toBeVisible();
  await expect(privateGroup.getByLabel("Variable name").first()).toBeFocused();
  await privateGroup
    .getByRole("button", { name: "Remove variable 1", exact: true })
    .click();
  await page.getByRole("button", { name: "Save integration" }).click();
  await expect(page.getByText("All changes saved")).toBeVisible();
  await page.reload();
  await page.getByRole("tab", { name: /^Environment/ }).click();
  await expect(publicGroup.getByLabel("Variable value")).toHaveValue("testnet");
  await expect(privateGroup.getByLabel("Variable name")).toHaveValue(
    "HYPERLIQUID_PRIVATE_KEY",
  );
  await expect(privateGroup.getByLabel("Variable value")).toHaveAttribute(
    "type",
    "password",
  );
  await expect(privateGroup.getByLabel("Variable value")).toHaveValue(
    "private-fixture",
  );
  const saved = await (
    await page.request.get(`/api/mcp/${definition.id}`)
  ).json();
  expect(saved.publicEnvironment).toEqual({ HYPERLIQUID_NETWORK: "testnet" });
  expect(saved.environment).toEqual({
    HYPERLIQUID_PRIVATE_KEY: "private-fixture",
  });
  for (const width of [320, 375, 1280]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: test.info().outputPath(`mcp-environment-${width}.png`),
      fullPage: true,
    });
  }
  await publicGroup
    .getByRole("button", { name: "Remove public variable 1", exact: true })
    .click();
  await expect(
    publicGroup.getByRole("button", {
      name: "Add public variable",
      exact: true,
    }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Save integration" }).click();
  await expect(page.getByText("All changes saved")).toBeVisible();
  await page.reload();
  await page.getByRole("tab", { name: /^Environment/ }).click();
  await expect(publicGroup.getByLabel("Variable name")).toHaveCount(0);
  await expect(privateGroup.getByLabel("Variable value")).toHaveValue(
    "private-fixture",
  );
});
