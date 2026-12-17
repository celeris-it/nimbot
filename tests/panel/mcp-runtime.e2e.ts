import { expect, test } from "@playwright/test";

test("shows persistent MCP readiness and recovery without replacing draft settings", async ({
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
  const id = "00000000-0000-4000-8000-000000000001";
  let state = "starting";
  const definition = () => ({
    id,
    label: "Persistent fixture",
    enabled: true,
    revision: 1,
    credentialStatus: "none",
    endpoint: "",
    local: { launcher: "pnpm", args: ["fixture"] },
    tools: [],
    publicEnvironment: {},
    environment: {},
    runtime: {
      state,
      ...(state === "failed"
        ? {
            diagnostic: {
              attemptId: id,
              stage: "initialize",
              elapsedMs: 300000,
              message: "MCP process exited",
            },
          }
        : {}),
    },
  });
  await page.route("**/api/mcp", (route) =>
    route.fulfill({ json: { definitions: [definition()], examples: [] } }),
  );
  await page.route(`**/api/mcp/${id}`, (route) =>
    route.fulfill({ json: definition() }),
  );
  await page.goto("/mcp");
  await expect(page.getByText("MCP starting", { exact: true })).toBeVisible();
  state = "ready";
  await expect(page.getByText("MCP ready", { exact: true })).toBeVisible({
    timeout: 10000,
  });
  await page
    .getByRole("link", { name: "Persistent fixture", exact: true })
    .click();
  await expect(page.getByText("MCP ready", { exact: true })).toBeVisible();
  await page
    .getByLabel("Integration name", { exact: true })
    .fill("Unsaved draft");
  state = "failed";
  await expect(page.getByText("MCP failed", { exact: true })).toBeVisible({
    timeout: 10000,
  });
  await expect(
    page.getByText("Test the connection to retry startup.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByLabel("Integration name", { exact: true }),
  ).toHaveValue("Unsaved draft");
  for (const width of [320, 375, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: test.info().outputPath(`mcp-runtime-${width}.png`),
      fullPage: true,
    });
  }
  await page.getByLabel("Integration name", { exact: true }).focus();
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe(
    "BODY",
  );
});
