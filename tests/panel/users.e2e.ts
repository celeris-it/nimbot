import { expect, test, type Page } from "@playwright/test";

test.beforeEach(async ({ request }) => {
  await request.post("/__test/reset");
});

async function signIn(page: Page, username: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in to the panel" }).click();
  await expect(
    page.getByRole("heading", { name: "Your agents." }),
  ).toBeVisible();
}

test("invites a member who signs in without administration pages", async ({
  page,
  browser,
}) => {
  await signIn(page, "admin", "panel-test-password");
  await page.getByRole("link", { name: "Users" }).first().click();
  await expect(page).toHaveURL(/\/users$/);
  await expect(page.getByText("This is not isolation.")).toBeVisible();
  await page.getByRole("button", { name: "Create invitation link" }).click();
  const link = await page
    .locator('[data-ui="invitation-link"] code')
    .innerText();
  expect(link).toMatch(/\/invite#token=[a-f0-9]{64}$/);

  const context = await browser.newContext();
  const invited = await context.newPage();
  await invited.goto(link);
  await expect(invited).toHaveURL(/\/invite$/);
  await expect(
    invited.getByText("You were invited as a member."),
  ).toBeVisible();
  await invited.getByLabel("Username").fill("member-user");
  await invited.getByLabel("Password", { exact: true }).fill("member password");
  await invited
    .getByLabel("Confirm password", { exact: true })
    .fill("member password");
  await invited
    .getByRole("button", { name: "Create account and open panel" })
    .click();
  await expect(
    invited.getByRole("heading", { name: "Your agents." }),
  ).toBeVisible();
  const navigation = invited.getByRole("navigation").first();
  await expect(navigation.getByRole("link", { name: "Users" })).toHaveCount(0);
  await expect(
    navigation.getByRole("link", { name: "AI providers" }),
  ).toHaveCount(0);
  await invited.goto("/users");
  await expect(invited).toHaveURL(/\/$/);
  await context.close();

  await page.reload();
  await expect(
    page.locator('[data-ui="users-list"] strong').getByText("member-user"),
  ).toBeVisible();
  await expect(page.getByText("Used", { exact: true })).toBeVisible();
});
