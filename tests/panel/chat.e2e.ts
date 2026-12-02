import { expect, test, type Page } from "@playwright/test";

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Administrator password").fill("panel-test-password");
  await page.getByRole("button", { name: "Sign in to the panel" }).click();
  await expect(
    page.getByRole("heading", { name: "Your agents." }),
  ).toBeVisible();
}

test.beforeEach(async ({ request }) => {
  await request.post("/__test/reset");
  await request.post("/__test/agent/chat-test");
});

test("chats with agents, keeps drafts and escapes text across navigation", async ({
  page,
  request,
}) => {
  await request.post("/__test/execution");
  await login(page);
  const launch = page.getByRole("button", { name: "Chat with agents" });
  await launch.click();
  const chat = page.getByRole("dialog", { name: "Chat with agents" });
  await expect(chat).toBeVisible();
  await expect(
    chat.getByText("Summarize the report.", { exact: true }),
  ).toBeVisible();
  await expect(
    chat.getByText("The report contains <strong>three findings</strong>.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(chat.locator("strong")).toHaveCount(0);
  const input = chat.getByLabel("Message", { exact: true });
  await input.fill("developer draft");
  await chat.getByLabel("Agent", { exact: true }).selectOption("chat-test");
  await input.fill("Hello <img src=x onerror=alert(1)>");
  await input.press("Enter");
  await expect(
    chat.getByText("Reply: Hello <img src=x onerror=alert(1)>", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(input).toHaveValue("");
  await expect(chat.locator("img")).toHaveCount(0);
  await input.fill("first line");
  await input.press("Shift+Enter");
  await input.press("a");
  await expect(input).toHaveValue("first line\na");
  await page
    .getByRole("link", { name: "Settings", exact: true })
    .first()
    .click();
  await expect(chat).toBeVisible();
  await expect(input).toHaveValue("first line\na");
  await chat.getByLabel("Agent", { exact: true }).selectOption("dev");
  await expect(input).toHaveValue("developer draft");
  await chat.getByRole("button", { name: "Close chat" }).click();
  await expect(launch).toBeFocused();
  await launch.click();
  await expect(input).toHaveValue("developer draft");
  await input.press("Escape");
  await expect(chat).not.toBeVisible();
  await expect(launch).toBeFocused();
});

test("handles approval requests from a web task", async ({ page }) => {
  await login(page);
  await page.getByRole("button", { name: "Chat with agents" }).click();
  const chat = page.getByRole("dialog", { name: "Chat with agents" });
  await chat.getByLabel("Agent", { exact: true }).selectOption("chat-test");
  await chat.getByLabel("Message", { exact: true }).fill("Request approval");
  await chat.getByRole("button", { name: "Send message" }).click();
  await expect(chat.getByText(/Run the requested action/)).toBeVisible();
  await chat.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(
    chat.getByText("Action approved.", { exact: true }),
  ).toBeVisible();
  await expect(
    chat.getByRole("button", { name: "Approve", exact: true }),
  ).toHaveCount(0);
});

for (const theme of ["light", "dark"]) {
  test(`fits mobile and desktop in the ${theme} theme`, async ({ page }) => {
    await page.addInitScript(
      (value) => localStorage.setItem("nimbot-panel-appearance", value),
      theme,
    );
    await login(page);
    await page.getByRole("button", { name: "Chat with agents" }).click();
    const chat = page.getByRole("dialog", { name: "Chat with agents" });
    for (const width of [320, 375, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(chat).toBeVisible();
      if (width === 375)
        await page.screenshot({ path: `/tmp/nimbot-chat-mobile-${theme}.png` });
      await expect(
        chat.getByRole("button", { name: "Close chat" }),
      ).toBeInViewport();
      await expect(
        chat.getByLabel("Message", { exact: true }),
      ).toBeInViewport();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
      ).toBe(false);
      expect(
        await chat.evaluate(
          (element) => element.scrollWidth > element.clientWidth,
        ),
      ).toBe(false);
    }
    await page.screenshot({ path: `/tmp/nimbot-chat-${theme}.png` });
  });
}
