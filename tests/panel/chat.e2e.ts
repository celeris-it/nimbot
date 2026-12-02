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
  await launch.focus();
  await launch.press("Enter");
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
  await expect(input).toBeFocused();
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
  await expect(chat.getByRole("region", { name: "Approvals" })).toContainText(
    "Run the requested action",
  );
  await chat.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(
    chat.getByText("Action approved.", { exact: true }),
  ).toBeVisible();
  await expect(
    chat.getByRole("button", { name: "Approve", exact: true }),
  ).toHaveCount(0);
});

test("preserves reading position when scrolling during a refresh", async ({
  page,
  request,
}) => {
  for (let index = 0; index < 12; index++)
    await request.post("/__test/execution");
  await login(page);
  await page.getByRole("button", { name: "Chat with agents" }).click();
  const transcript = page.getByRole("region", { name: "Conversation" });
  await expect
    .poll(() =>
      transcript.evaluate(
        (element) =>
          element.scrollHeight - element.scrollTop - element.clientHeight,
      ),
    )
    .toBeLessThan(2);

  let release!: () => void;
  const pending = new Promise<void>((resolve) => (release = resolve));
  let started!: () => void;
  const refreshing = new Promise<void>((resolve) => (started = resolve));
  await page.route(
    "**/api/agents/dev/chat",
    async (route) => {
      const response = await route.fetch();
      started();
      await pending;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await refreshing;
  await transcript.evaluate((element) => (element.scrollTop = 100));
  const response = page.waitForResponse("**/api/agents/dev/chat");
  release();
  await response;
  // A subsequent poll also verifies that reading history stays put.
  await page.waitForResponse("**/api/agents/dev/chat");
  expect(await transcript.evaluate((element) => element.scrollTop)).toBe(100);
  const latest = page.getByRole("button", { name: "Jump to latest messages" });
  await expect(latest).toBeVisible();
  await page.screenshot({ path: "/tmp/nimbot-chat-history.png" });
  await latest.focus();
  await latest.press("Enter");
  await expect(latest).toBeHidden();
  await expect(transcript).toBeFocused();
  await expect
    .poll(() =>
      transcript.evaluate(
        (element) =>
          element.scrollHeight - element.scrollTop - element.clientHeight,
      ),
    )
    .toBeLessThan(2);
});

test("keeps send failures visible and retries without duplicating an accepted message", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 640 });
  await login(page);
  await page.getByRole("button", { name: "Chat with agents" }).click();
  const chat = page.getByRole("dialog", { name: "Chat with agents" });
  await chat.getByLabel("Agent", { exact: true }).selectOption("chat-test");
  const input = chat.getByLabel("Message", { exact: true });
  const attempts: unknown[] = [];
  await page.route("**/api/agents/chat-test/chat", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    attempts.push(route.request().postDataJSON());
    const response = await route.fetch();
    if (attempts.length === 1) await route.abort("failed");
    else await route.fulfill({ response });
  });
  await input.fill("Keep my message");
  await input.press("Enter");
  const alert = chat.getByRole("alert");
  await expect(alert).toContainText("Your draft is saved");
  await expect(input).toHaveValue("Keep my message");
  await page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/agents/chat-test/chat") &&
      response.request().method() === "GET",
  );
  await expect(alert).toBeVisible();
  await page.screenshot({ path: "/tmp/nimbot-chat-send-error.png" });
  await chat.getByRole("button", { name: "Retry sending" }).click();
  await expect(input).toHaveValue("");
  await expect(alert).toBeHidden();
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toEqual(attempts[1]);
  await expect(chat.getByText("Keep my message", { exact: true })).toHaveCount(
    1,
  );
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
