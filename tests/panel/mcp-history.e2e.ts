import { expect, test } from "@playwright/test";

test("queries MCP history, opens and copies diagnostics, and recovers from empty and error states", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/login");
  await page.getByLabel("Username").fill("admin");
  await page
    .getByLabel("Password", { exact: true })
    .fill("panel-test-password");
  await page.getByRole("button", { name: "Sign in to the panel" }).click();
  await expect(
    page.getByRole("heading", { name: "Your agents." }),
  ).toBeVisible();
  const created = await page.request.post("/api/mcp", {
    headers: { Origin: "http://127.0.0.1:3199" },
    data: {
      label: "History fixture",
      endpoint: "https://history.example.test/mcp",
      enabled: true,
      tools: [],
    },
  });
  expect(created.ok()).toBe(true);
  const definition = await created.json();
  await page.goto(`/mcp/${definition.id}`);
  await page.getByRole("tab", { name: /^History/ }).click();
  const history = page.getByRole("region", {
    name: "MCP history",
    exact: true,
  });
  await expect(
    history.locator("li").getByText("Succeeded", { exact: true }),
  ).toBeVisible();
  await history.getByRole("button", { name: /Administration/ }).click();
  await expect(history.locator("pre")).toContainText('"attemptId"');
  const listing = await (
    await page.request.get(`/api/mcp/${definition.id}/attempts`)
  ).json();
  const attemptId = listing.items[0].attemptId;
  await expect(history.locator("pre")).toContainText(attemptId);
  await history
    .getByRole("button", { name: "Copy diagnostic", exact: true })
    .click();
  await expect(history.getByRole("status")).toHaveText("Diagnostic copied.");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
    attemptId,
  );
  await history.getByLabel("Attempt ID").fill(attemptId);
  await history.getByRole("button", { name: "Search", exact: true }).click();
  await expect(
    history.locator("li").getByText("Succeeded", { exact: true }),
  ).toBeVisible();
  await history.getByLabel("Result", { exact: true }).selectOption("failed");
  await expect(history.getByRole("status")).toHaveText(
    "No MCP attempts match these filters.",
  );
  await page.route(`**/api/mcp/${definition.id}/attempts?*`, (route) =>
    route.fulfill({ status: 503, json: { error: "Unavailable" } }),
  );
  await history.getByRole("button", { name: "Refresh history" }).click();
  await expect(history.getByRole("alert")).toContainText(
    "Could not load MCP history",
  );
  await page.unroute(`**/api/mcp/${definition.id}/attempts?*`);
  await history.getByLabel("Result", { exact: true }).selectOption("");
  await expect(
    history.locator("li").getByText("Succeeded", { exact: true }),
  ).toBeVisible();
  const pagesPath = `**/api/mcp/${definition.id}/attempts?*`;
  await page.route(pagesPath, (route) => {
    const second = new URL(route.request().url()).searchParams.has("cursor");
    return route.fulfill({
      json: {
        items: second
          ? [listing.items[0]]
          : Array.from({ length: 50 }, (_, index) => ({
              ...listing.items[0],
              attemptId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
            })),
        agents: [],
        ...(second ? {} : { nextCursor: "page-two" }),
      },
    });
  });
  await history.getByRole("button", { name: "Refresh history" }).click();
  await expect(history.locator("li")).toHaveCount(50);
  await history.getByRole("button", { name: "Next", exact: true }).click();
  await expect(history.locator("li")).toHaveCount(1);
  await history.getByRole("button", { name: "Previous", exact: true }).click();
  await expect(history.locator("li")).toHaveCount(50);
  await page.unroute(pagesPath);
  await history.getByRole("button", { name: "Refresh history" }).click();
  await expect(history.locator("li")).toHaveCount(1);
  await expect(
    history.getByRole("button", { name: "Previous", exact: true }),
  ).toBeDisabled();
  for (const width of [320, 375, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: test.info().outputPath(`mcp-history-${width}.png`),
      fullPage: true,
    });
  }
  const toggle = history.getByRole("button", { name: /Administration/ });
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
});
