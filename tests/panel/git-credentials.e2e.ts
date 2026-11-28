import { expect, test } from "@playwright/test";

test("manages shared Git credentials with masked tokens, translations and keyboard access", async ({
  page,
}) => {
  await page.goto("/login");
  await page.getByLabel("Administrator password").fill("panel-test-password");
  await page.getByRole("button", { name: "Sign in to the panel" }).click();
  await expect(
    page.getByRole("heading", { name: "Your agents." }),
  ).toBeVisible();
  await page.goto("/git-credentials");
  await expect(
    page.getByRole("heading", { name: "Git credentials", exact: true }),
  ).toBeVisible();
  await page
    .getByLabel("Server", { exact: true })
    .fill("git.panel-test.example:8443");
  await page
    .getByLabel("Authentication username", { exact: true })
    .fill("panel-user");
  await page.getByLabel("Token", { exact: true }).fill("panel-secret-token");
  await expect(page.getByLabel("Token", { exact: true })).toHaveAttribute(
    "type",
    "password",
  );
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Git credentials saved.");
  const entry = page.getByRole("region", {
    name: "git.panel-test.example:8443",
  });
  await entry.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(
    page.getByLabel("Authentication username", { exact: true }),
  ).toBeFocused();
  await expect(page.getByLabel("Server", { exact: true })).toHaveAttribute(
    "readonly",
  );
  await expect(page.getByLabel("Token", { exact: true })).toHaveValue("");
  await page
    .getByLabel("Authentication username", { exact: true })
    .fill("updated-user");
  await page.getByRole("switch", { name: "Enabled", exact: true }).uncheck();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(entry).toContainText("updated-user");
  await expect(entry).toContainText("Disabled");
  const metadata = await page.request.get("/api/git-credentials");
  expect(await metadata.text()).not.toContain("panel-secret-token");
  for (const width of [320, 375, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  }
  await entry.getByRole("button", { name: "Edit", exact: true }).click();
  await page
    .getByLabel("Authentication username", { exact: true })
    .press("Tab");
  await expect(page.getByLabel("Token", { exact: true })).toBeFocused();
  await page.screenshot({
    path: test.info().outputPath("git-credentials.png"),
    fullPage: true,
  });
  // Reuse the language preference supported by the existing panel.
  await page.evaluate(() =>
    localStorage.setItem("nimbot-panel-language", "es"),
  );
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Credenciales Git", exact: true }),
  ).toBeVisible();
  page.once("dialog", (dialog) => void dialog.accept());
  await page
    .getByRole("region", { name: "git.panel-test.example:8443" })
    .getByRole("button", { name: "Eliminar", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "git.panel-test.example:8443" }),
  ).toHaveCount(0);
});
