import { expect, test, type Page } from "@playwright/test";

async function login(page: Page) {
  const initialized = page.waitForResponse(
    (response) => response.url().endsWith("/api/chat/updates") && response.ok(),
  );
  await page.goto("/login");
  await page.getByLabel("Username").fill("admin");
  await page
    .getByLabel("Password", { exact: true })
    .fill("panel-test-password");
  await page.getByRole("button", { name: "Sign in to the panel" }).click();
  await initialized;
}

async function reply(page: Page) {
  const response = await page.request.post(
    "/api/agents/notifications-test/chat",
    {
      headers: { Origin: "http://127.0.0.1:3199" },
      data: { text: "Notification test", requestId: crypto.randomUUID() },
    },
  );
  expect(response.status()).toBe(202);
}

const counter = (page: Page) => page.locator('[data-ui="chat-unread-count"]');

test.beforeEach(async ({ request }) => {
  await request.post("/__test/reset");
  await request.post("/__test/agent/chat-test");
  await request.post("/__test/agent/notifications-test");
});

test("keeps offline replies across reloads and clears them after reading", async ({
  page,
}) => {
  await login(page);
  await expect(counter(page)).toHaveCount(0);
  await reply(page);
  await expect(counter(page)).toHaveText("1", { timeout: 10000 });
  const dockAgent = page
    .getByRole("navigation", { name: "Main navigation" })
    .locator('a[href^="/agents/notifications-test/"]');
  await expect(dockAgent).toHaveAccessibleName("Researcher, Running, 1 unread");
  await expect(dockAgent.locator('[data-ui="dock-unread"]')).toHaveText("1");
  await expect(
    page
      .getByRole("navigation", { name: "Main navigation" })
      .locator('a[href^="/agents/chat-test/"] [data-ui="dock-unread"]'),
  ).toHaveCount(0);
  await page.reload();
  await expect(counter(page)).toHaveText("1");
  await page.getByRole("button", { name: /Chat with agents/ }).click();
  await page
    .getByLabel("Agent", { exact: true })
    .selectOption("notifications-test");
  await expect(
    page.getByText("Reply: Notification test", { exact: true }),
  ).toBeVisible();
  await expect(counter(page)).toHaveCount(0);
  await expect(dockAgent).toHaveAccessibleName("Researcher, Running");
  await expect(dockAgent.locator('[data-ui="dock-unread"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Close chat", exact: true }).click();
  await page.reload();
  await expect(counter(page)).toHaveCount(0);
  // A new reply while the panel is absent is discovered from the persisted baseline.
  await page.goto("about:blank");
  await reply(page);
  await page.goto("/");
  await expect(counter(page)).toHaveText("1");
});

test("shares reading progress with another tab", async ({ page, context }) => {
  await login(page);
  await reply(page);
  await expect(counter(page)).toHaveText("1", { timeout: 10000 });
  const other = await context.newPage();
  await other.goto("/");
  await other.bringToFront();
  await expect(counter(other)).toHaveText("1");
  await other.getByRole("button", { name: /Chat with agents/ }).click();
  await other
    .getByLabel("Agent", { exact: true })
    .selectOption("notifications-test");
  await expect(counter(other)).toHaveCount(0);
  await expect(counter(page)).toHaveCount(0);
  await other.close();
});

test("shows per-agent counts in the native selector and preserves them on network errors", async ({
  page,
}) => {
  let unavailable = false;
  await page.route("**/api/chat/updates*", async (route) => {
    if (unavailable) return route.abort();
    await route.fulfill({
      json: {
        since: 1,
        replies: [
          { id: "one", agentId: "dev", finishedAt: 2 },
          { id: "two", agentId: "chat-test", finishedAt: 3 },
        ],
      },
    });
  });
  // Exercise the native-select fallback regardless of browser support.
  await page.addInitScript(() => {
    const supports = CSS.supports.bind(CSS);
    CSS.supports = ((...args: [string, string?]) =>
      args[0] === "appearance"
        ? false
        : args.length === 1
          ? supports(args[0])
          : supports(args[0], args[1]!)) as typeof CSS.supports;
  });
  await login(page);
  await expect(counter(page)).toHaveText("2");
  await page.getByRole("button", { name: /Chat with agents/ }).click();
  await expect(page.locator('#chat-agent option[value="dev"]')).toContainText(
    "Unread messages: 1",
  );
  await expect(
    page.locator('#chat-agent option[value="chat-test"]'),
  ).toContainText("Unread messages: 1");
  unavailable = true;
  await page.waitForTimeout(5500);
  await expect(counter(page)).toHaveText("2");
});

test("preserves unread replies while reading earlier messages", async ({
  page,
}) => {
  const exchanges = Array.from({ length: 30 }, (_, i) => ({
    id: `history-${i}`,
    prompt: `Question ${i}`,
    channel: "web",
    origin: "web",
    status: "completed",
    createdAt: 1,
    finishedAt: 1,
    response: {
      text: `Answer ${i}. ${"Long reply. ".repeat(40)}`,
      partial: false,
    },
    notices: [],
    files: [],
    filesPending: false,
    attachment: false,
  }));
  let replies: { id: string; agentId: string; finishedAt: number }[] = [];
  await page.route("**/api/chat/updates*", (route) =>
    route.fulfill({ json: { since: 1, replies } }),
  );
  await page.route("**/api/agents/dev/chat", (route) =>
    route.fulfill({
      json: { exchanges, nextCursor: null, approvals: [], available: true },
    }),
  );
  await login(page);
  await page.getByRole("button", { name: /Chat with agents/ }).click();
  const transcript = page.getByRole("region", {
    name: "Conversation",
    exact: true,
  });
  await expect(
    transcript.getByText("Question 29", { exact: true }),
  ).toBeVisible();
  await transcript.evaluate((node) => {
    node.scrollTop = 0;
  });
  exchanges.push({
    ...exchanges[0]!,
    id: "new-reply",
    prompt: "New question",
    finishedAt: 2,
    response: { text: "New answer", partial: true },
  });
  replies = [{ id: "new-reply", agentId: "dev", finishedAt: 2 }];
  await expect(counter(page)).toHaveText("1", { timeout: 10000 });
  await expect
    .poll(() => transcript.evaluate((node) => node.scrollTop))
    .toBe(0);
  await transcript.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await expect(counter(page)).toHaveCount(0);
});
