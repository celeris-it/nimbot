import { expect, test, type Page } from "@playwright/test";
import {
  zipSync,
  strToU8,
} from "../../apps/server/node_modules/fflate/esm/index.mjs";

async function login(page: Page, language = "en") {
  await page.addInitScript(
    (language) => localStorage.setItem("nimbot-panel-language", language),
    language,
  );
  await page.goto("/login");
  await page.locator("#username").fill("admin");
  await page.locator('input[type="password"]').fill("panel-test-password");
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL("/");
  await page.goto("/skills");
}
test.beforeEach(async ({ request }) => {
  await request.post("/__test/reset");
});
const markdown =
  "---\nname: report\ndescription: Prepare a monthly report.\n---\nFollow the report procedure.";

test("creates a shared skill, edits files, customizes an agent copy and restores inheritance", async ({
  page,
}) => {
  await login(page);
  await page.getByRole("button", { name: "Create skill", exact: true }).click();
  await page.getByLabel("Identifier", { exact: true }).fill("report");
  await page.getByLabel("SKILL.md", { exact: true }).fill(markdown);
  await page
    .getByRole("form", { name: "Create skill" })
    .getByRole("button", { name: "Create skill" })
    .click();
  await expect(page.getByRole("main").getByRole("status")).toHaveText(
    "Skills updated. Changes are available from the next task.",
  );
  await page.getByRole("button", { name: "SKILL.md", exact: true }).click();
  await page.getByLabel("File content").fill(markdown + "\nUPDATED");
  await page.getByRole("button", { name: "Save file" }).click();
  await expect(page.getByRole("main").getByRole("status")).toContainText(
    "Skills updated",
  );
  await page.getByLabel("Relative file path").fill("references/data.bin");
  await page.getByLabel("File to upload").setInputFiles({
    name: "data.bin",
    mimeType: "application/octet-stream",
    buffer: Buffer.from([0, 255, 7]),
  });
  await page.getByRole("button", { name: "Upload file", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "references/data.bin", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "references/data.bin", exact: true })
    .click();
  await expect(
    page.getByText("This file is binary. Download it to view its contents."),
  ).toBeVisible();
  await page.goto("/agents/dev/skills");
  await page.getByRole("button", { name: "View files" }).click();
  await page.getByRole("button", { name: "Create agent copy" }).click();
  await expect(
    page.getByText("Replaced by this agent’s own skill"),
  ).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await page
    .getByRole("button", { name: "Remove skill", exact: true })
    .first()
    .click();
  await expect(
    page.getByText("Replaced by this agent’s own skill"),
  ).toHaveCount(0);
});

test("imports ZIP packages and confirms replacement before publishing", async ({
  page,
}) => {
  await login(page);
  await page.getByRole("button", { name: "Import skills" }).click();
  const buffer = Buffer.from(
    zipSync({
      "report/SKILL.md": strToU8(markdown),
      "other/SKILL.md": strToU8(
        markdown.replace("name: report", "name: other"),
      ),
    }),
  );
  await page
    .getByLabel("ZIP file")
    .setInputFiles({ name: "skills.zip", mimeType: "application/zip", buffer });
  await page.getByRole("button", { name: "Prepare ZIP" }).click();
  await expect(page.getByRole("form", { name: "Select skills" })).toBeVisible();
  await page.getByRole("checkbox").last().uncheck();
  await page.getByRole("button", { name: "Install selected skills" }).click();
  await expect(
    page
      .getByRole("region", { name: "Shared skills" })
      .getByRole("heading", { level: 3 }),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "Import skills" }).click();
  await page
    .getByLabel("ZIP file")
    .setInputFiles({ name: "skills.zip", mimeType: "application/zip", buffer });
  await page.getByRole("button", { name: "Prepare ZIP" }).click();
  await expect(page.getByText("Will replace an existing skill")).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Install selected skills" }).click();
  await expect(
    page
      .getByRole("region", { name: "Shared skills" })
      .getByRole("heading", { level: 3 }),
  ).toHaveCount(2);
});

test("prepares repository skills through the panel and keeps the Spanish mobile page usable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await login(page, "es");
  await page.getByRole("button", { name: "Importar skills" }).click();
  await page.getByLabel("Repositorio o URL HTTPS").fill("owner/repo");
  await page.getByRole("button", { name: "Preparar repositorio" }).click();
  await expect(page.getByRole("checkbox")).toBeVisible();
  await page
    .getByRole("button", { name: "Instalar skills seleccionadas" })
    .click();
  await expect(
    page.getByText(
      "Skills actualizadas. Los cambios estarán disponibles a partir de la próxima tarea.",
    ),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "Ver archivos" }).click();
  await page.getByRole("button", { name: "SKILL.md", exact: true }).click();
  await expect(page.getByLabel("Contenido del archivo")).toBeFocused();
  await page.screenshot({
    path: test.info().outputPath("skills-mobile.png"),
    fullPage: true,
  });
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  }
  await page.screenshot({
    path: test.info().outputPath("skills-desktop.png"),
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
