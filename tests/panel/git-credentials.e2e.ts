import { expect, test } from "@playwright/test";

test("manages shared Git credentials with masked tokens, translations and keyboard access", async ({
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
  await expect(page.getByRole("main").getByRole("status")).toHaveText(
    "Git credentials saved.",
  );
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
  await expect(page.locator("#git-token")).toHaveValue("");
  await expect(entry.getByText("Editing", { exact: true })).toBeVisible();
  await page
    .getByLabel("Authentication username", { exact: true })
    .fill("updated-user");
  await page.getByRole("switch", { name: "Enabled", exact: true }).uncheck();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(entry).toContainText("updated-user");
  await expect(entry).toContainText("Disabled");
  const metadata = await page.request.get("/api/git-credentials");
  expect(await metadata.text()).not.toContain("panel-secret-token");
  for (const theme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(entry.getByText("Disabled", { exact: true })).toHaveCSS(
      "color",
      theme === "dark" ? "rgb(244, 245, 247)" : "rgb(24, 36, 55)",
    );
    for (const width of [320, 375, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(
        page.getByRole("region", { name: "Saved credentials" }),
      ).toHaveCSS("border-width", "1px");
      await page.screenshot({
        path: test.info().outputPath(`git-credentials-${theme}-${width}.png`),
        fullPage: true,
      });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
    }
  }
  await entry.getByRole("button", { name: "Edit", exact: true }).click();
  await page
    .getByLabel("Authentication username", { exact: true })
    .press("Tab");
  await expect(page.locator("#git-token")).toBeFocused();
  await page.screenshot({
    path: test.info().outputPath("git-credentials.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    entry.getByRole("button", { name: "Edit", exact: true }),
  ).toBeFocused();
  await expect(
    page.getByRole("heading", { name: "Add Git credentials" }),
  ).toBeVisible();
  // Reuse the language preference supported by the existing panel.
  await page.evaluate(() =>
    localStorage.setItem("nimbot-panel-language", "es"),
  );
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Credenciales Git", exact: true }),
  ).toBeVisible();
  for (const width of [320, 375, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width);
    await page.screenshot({
      path: test.info().outputPath(`git-credentials-es-${width}.png`),
      fullPage: true,
    });
  }
  page.once("dialog", (dialog) => void dialog.accept());
  await page
    .getByRole("region", { name: "git.panel-test.example:8443" })
    .getByRole("button", { name: "Eliminar", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "git.panel-test.example:8443" }),
  ).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("status")).toHaveText(
    "Credenciales Git eliminadas.",
  );
  await expect(
    page.getByRole("heading", { name: "Credenciales guardadas" }),
  ).toBeFocused();
});
