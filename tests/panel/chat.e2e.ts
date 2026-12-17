import { expect, test, type Page } from "@playwright/test";

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Username").fill("admin");
  await page
    .getByLabel("Password", { exact: true })
    .fill("panel-test-password");
  await page.getByRole("button", { name: "Sign in to the panel" }).click();
  await expect(
    page.getByRole("heading", { name: "Your agents." }),
  ).toBeVisible();
}

test.beforeEach(async ({ request }) => {
  await request.post("/__test/reset");
  await request.post("/__test/agent/chat-test");
});

for (const fallback of [false, true]) {
  test(`renders safe Markdown replies (${fallback ? "DOMPurify" : "native"})`, async ({
    page,
  }) => {
    if (fallback) {
      await page.addInitScript(() => {
        delete (Element.prototype as unknown as { setHTML?: unknown }).setHTML;
      });
    }
    const reply = [
      "## Sample report",
      "**Summary** | Status **Ready** | [Read details](https://example.test/report)",
      "Second line",
      "",
      "- First item",
      "- Second item with *emphasis* and ~~strikethrough~~",
      "",
      "1. First step",
      "2. Second step",
      "",
      "> Review the details.",
      "",
      "| Item | Status |",
      "| --- | --- |",
      `| ${"LongTableCell".repeat(20)} | Ready |`,
      "",
      "```ts",
      `const example = '${"long-code".repeat(30)}';`,
      "```",
      "",
      "Inline `code` and **incomplete Markdown",
      "",
      "<strong>literal HTML</strong>",
      '<img src=x onerror="window.markdownXss=true">',
      "<script>window.markdownXss=true</script>",
      "[Unsafe](javascript:alert%281%29)",
      "[Data](data:text/html,bad)",
      "![Only the image label](https://example.test/never-load.png)",
      "",
      "- [x] Done",
      "- [ ] Pending",
    ].join("\n");
    await page.route("**/api/agents/dev/chat*", async (route) => {
      await route.fulfill({
        json: {
          exchanges: [
            {
              id: "markdown-reply",
              prompt: "Create a sample report",
              channel: "web",
              status: "completed",
              createdAt: Date.now(),
              finishedAt: Date.now(),
              response: { text: reply, partial: true },
              notices: [],
              attachment: false,
            },
          ],
          nextCursor: null,
          approvals: [],
          available: true,
        },
      });
    });
    let imageRequests = 0;
    await page.route("https://example.test/never-load.png", async (route) => {
      imageRequests++;
      await route.abort();
    });
    await login(page);
    if (!fallback)
      test.skip(
        !(await page.evaluate(() => "setHTML" in Element.prototype)),
        "Native Sanitizer API unavailable in this browser",
      );
    await page.getByRole("button", { name: "Chat with agents" }).click();
    const chat = page.getByRole("dialog", { name: "Chat with agents" });
    await expect(
      chat.getByRole("heading", { name: "Sample report" }),
    ).toBeVisible();
    await expect(chat.locator("strong").first()).toHaveText("Summary");
    const link = chat.getByRole("link", { name: "Read details" });
    await expect(link).toHaveAttribute("href", "https://example.test/report");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
    await expect(chat.locator("ul > li")).toHaveCount(4);
    await expect(chat.locator("ol > li")).toHaveCount(2);
    await expect(chat.locator("blockquote")).toHaveText("Review the details.");
    await expect(chat.locator("table")).toHaveCount(1);
    await expect(chat.locator("pre code")).toContainText("const example");
    await expect(chat.locator("em")).toHaveText("emphasis");
    await expect(chat.locator("del")).toHaveText("strikethrough");
    await expect(chat.locator("br").first()).toBeAttached();
    await expect(
      chat.getByText("Partial response", { exact: false }),
    ).toBeVisible();
    await expect(
      chat.getByText("Only the image label", { exact: false }),
    ).toBeVisible();
    await expect(
      chat.getByText("<strong>literal HTML</strong>", { exact: false }),
    ).toBeVisible();
    await expect(
      chat
        .getByRole("region", { name: "Conversation" })
        .locator(
          "script, img, [onerror], a[href^='javascript:'], a[href^='data:']",
        ),
    ).toHaveCount(0);
    expect(
      await page.evaluate(
        () => (window as unknown as { markdownXss?: boolean }).markdownXss,
      ),
    ).toBeUndefined();
    expect(imageRequests).toBe(0);

    for (const theme of ["light", "dark"]) {
      await page.evaluate(
        (theme) => document.documentElement.setAttribute("data-theme", theme),
        theme,
      );
      for (const expanded of [false, true]) {
        if (expanded)
          await chat.getByRole("button", { name: "Expand chat" }).click();
        for (const width of [320, 375, 1280]) {
          await page.setViewportSize({ width, height: 800 });
          expect(
            await chat.evaluate((node) => node.scrollWidth <= node.clientWidth),
          ).toBe(true);
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          ).toBe(true);
          await expect
            .poll(() =>
              chat
                .locator("pre")
                .evaluate((node) => node.scrollWidth > node.clientWidth),
            )
            .toBe(true);
          await expect
            .poll(() =>
              chat
                .locator("table")
                .evaluate(
                  (node) =>
                    node.parentElement!.scrollWidth >
                    node.parentElement!.clientWidth,
                ),
            )
            .toBe(true);
          if (width === 375 || width === 1280) {
            await chat
              .getByRole("region", { name: "Conversation" })
              .evaluate((node) => {
                node.scrollTop = 0;
              });
            await page.screenshot({
              path: test
                .info()
                .outputPath(`markdown-${theme}-${width}-${expanded}.png`),
            });
          }
        }
        if (expanded)
          await chat.getByRole("button", { name: "Restore chat" }).click();
      }
    }
    await chat.getByLabel("Agent", { exact: true }).selectOption("chat-test");
    await expect(
      chat.getByRole("heading", { name: "Sample report" }),
    ).toHaveCount(0);
    await expect(chat.getByLabel("Message", { exact: true })).toBeEditable();
  });
}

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
  await expect(
    chat.getByRole("region", { name: "Conversation" }).locator("img"),
  ).toHaveCount(0);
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

for (const richPicker of [true, false]) {
  test(`shows agent avatars in chat (${richPicker ? "rich picker" : "native fallback"})`, async ({
    page,
  }) => {
    if (!richPicker) {
      await page.addInitScript(() => {
        const supports = CSS.supports.bind(CSS);
        CSS.supports = ((...args: string[]) =>
          args.join(":").includes("base-select")
            ? false
            : Reflect.apply(supports, CSS, args)) as typeof CSS.supports;
      });
    }
    await page.route("**/api/agents/dev/avatar", (route) =>
      route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="34" height="34"><rect width="34" height="34" fill="blue"/></svg>',
      }),
    );
    await page.route("**/api/agents/chat-test/avatar", (route) =>
      route.fulfill({ status: 503, body: "Unavailable" }),
    );
    await login(page);
    await page.getByRole("button", { name: "Chat with agents" }).click();
    const chat = page.getByRole("dialog", { name: "Chat with agents" });
    const picker = chat.locator('[data-ui="chat-agent-picker"]');
    const select = chat.getByLabel("Agent", { exact: true });
    const selectedAvatar = () =>
      richPicker
        ? select.locator("button .agent-avatar")
        : picker.locator(":scope > span .agent-avatar");
    await expect(selectedAvatar().locator("img")).toBeVisible();
    await expect(select).toHaveValue("dev");
    await page.screenshot({
      path: test.info().outputPath("chat-selected-avatar.png"),
    });
    if (richPicker) {
      await select.click();
      await expect(select.locator('option[value="dev"] img')).toBeVisible();
      await expect(
        select.locator('option[value="chat-test"] .agent-avatar'),
      ).toHaveText("R");
      await page.screenshot({
        path: test.info().outputPath("chat-avatar-options.png"),
      });
      await select.locator('option[value="chat-test"]').click();
    } else await select.selectOption("chat-test");
    await expect(select).toHaveValue("chat-test");
    await expect(selectedAvatar()).toHaveText("R");
    await expect(selectedAvatar().locator("img")).toHaveCount(0);
    const input = chat.getByLabel("Message", { exact: true });
    await input.fill("Keep avatar draft");
    await select.selectOption("dev");
    await expect(selectedAvatar().locator("img")).toBeVisible();
    await select.selectOption("chat-test");
    await expect(input).toHaveValue("Keep avatar draft");
    await chat.getByRole("button", { name: "Expand chat" }).click();
    await expect(selectedAvatar()).toHaveText("R");
    await select.focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    await expect(select).toHaveValue("dev");
    await expect(selectedAvatar().locator("img")).toBeVisible();
  });
}

for (const popover of [true, false]) {
  test(`expands chat and preserves its state (${popover ? "popover" : "dialog fallback"})`, async ({
    page,
  }) => {
    if (!popover) {
      await page.addInitScript(() => {
        Object.defineProperty(HTMLElement.prototype, "showPopover", {
          value: undefined,
        });
        Object.defineProperty(HTMLElement.prototype, "hidePopover", {
          value: undefined,
        });
      });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await login(page);
    const launch = page.getByRole("button", { name: "Chat with agents" });
    await launch.click();
    const chat = page.getByRole("dialog", { name: "Chat with agents" });
    const input = chat.getByLabel("Message", { exact: true });
    await chat.getByLabel("Agent", { exact: true }).selectOption("chat-test");
    const draft = `Keep this draft (${popover ? "popover" : "fallback"})`;
    await input.fill(draft);
    const original = (await chat.boundingBox())!;
    const backdropDisplay = () =>
      chat.evaluate((node) => getComputedStyle(node, "::backdrop").display);
    await expect.poll(backdropDisplay).toBe("none");
    const navigation = page.getByRole("navigation", {
      name: "Main navigation",
    });
    await navigation
      .getByRole("link", { name: "Settings", exact: true })
      .click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(chat).toBeVisible();
    await expect(input).toHaveValue(draft);
    await chat.getByRole("button", { name: "Expand chat" }).click();
    await expect
      .poll(() => chat.evaluate((node) => node.matches(":modal")))
      .toBe(true);
    await expect.poll(backdropDisplay).not.toBe("none");
    const enlarged = (await chat.boundingBox())!;
    expect(enlarged.width).toBeGreaterThan(original.width);
    expect(enlarged.x).toBeCloseTo((1440 - enlarged.width) / 2);
    await expect(input).toHaveValue(draft);
    await expect(chat.getByLabel("Agent", { exact: true })).toHaveValue(
      "chat-test",
    );
    const restore = chat.getByRole("button", { name: "Restore chat" });
    await expect(restore).toBeFocused();
    await restore.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    // Native dialogs may yield focus to browser chrome at the tab boundary.
    // Tabbing again must return to the dialog, never to a background control.
    await page.keyboard.press("Shift+Tab");
    expect(
      await chat.evaluate((node) => node.contains(document.activeElement)),
    ).toBe(true);
    // The native modal keeps background controls inert.
    await launch.evaluate((node) => node.focus());
    expect(
      await chat.evaluate((node) => node.contains(document.activeElement)),
    ).toBe(true);
    await page.mouse.click(4, 4);
    await expect(chat).toBeVisible();
    await restore.click();
    await expect(
      chat.getByRole("button", { name: "Expand chat" }),
    ).toBeFocused();
    await expect
      .poll(() => chat.evaluate((node) => node.matches(":modal")))
      .toBe(false);
    expect((await chat.boundingBox())!.width).toBeCloseTo(original.width);
    await expect(input).toHaveValue(draft);
    await expect.poll(backdropDisplay).toBe("none");
    await navigation.getByRole("link", { name: "Agents", exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(chat).toBeVisible();
    await expect(input).toHaveValue(draft);
    await chat.getByRole("button", { name: "Expand chat" }).click();
    await input.press("Enter");
    await expect(
      chat.getByText(`Reply: ${draft}`, { exact: true }),
    ).toBeVisible();
    await input.fill("Saved after Escape");
    await input.press("Escape");
    await expect(chat).toBeHidden();
    await expect(launch).toBeFocused();
    await launch.click();
    await expect(
      chat.getByRole("button", { name: "Expand chat" }),
    ).toBeVisible();
    await expect(input).toHaveValue("Saved after Escape");
    await chat.getByRole("button", { name: "Expand chat" }).click();
    await chat.getByRole("button", { name: "Close chat" }).click();
    await expect(chat).toBeHidden();
    await expect(launch).toBeFocused();
  });
}

test("keeps the reading position and latest messages when resizing chat", async ({
  page,
}) => {
  await page.route("**/api/agents/dev/chat*", async (route) => {
    await route.fulfill({
      json: {
        exchanges: Array.from({ length: 35 }, (_, i) => ({
          id: `resize-${i}`,
          prompt: `Question ${i}`,
          channel: "web",
          status: "completed",
          createdAt: Date.now(),
          finishedAt: Date.now(),
          response: {
            text: `Reply ${i}. ${"A paragraph with enough words to wrap in the floating chat. ".repeat(8)}`,
            partial: false,
          },
          notices: [],
          attachment: false,
        })),
        nextCursor: null,
        approvals: [],
        available: true,
      },
    });
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await login(page);
  await page.getByRole("button", { name: "Chat with agents" }).click();
  const chat = page.getByRole("dialog", { name: "Chat with agents" });
  const transcript = chat.getByRole("region", { name: "Conversation" });
  await expect(chat.getByText("Question 34", { exact: true })).toBeVisible();
  const distanceFromBottom = () =>
    transcript.evaluate(
      (node) => node.scrollHeight - node.scrollTop - node.clientHeight,
    );
  await expect.poll(distanceFromBottom).toBeLessThan(2);
  await chat.getByRole("button", { name: "Expand chat" }).click();
  await expect.poll(distanceFromBottom).toBeLessThan(2);
  await chat.getByRole("button", { name: "Restore chat" }).click();
  await expect.poll(distanceFromBottom).toBeLessThan(2);
  await transcript.evaluate((node) => {
    const question = Array.from(node.querySelectorAll(".chat")).find((item) =>
      item.textContent?.includes("Question 15"),
    )!;
    node.scrollTop +=
      question.getBoundingClientRect().top -
      node.getBoundingClientRect().top -
      20;
  });
  const readingOffset = () =>
    chat
      .getByText("Question 15", { exact: true })
      .evaluate(
        (node) =>
          node.getBoundingClientRect().top -
          node.closest('[role="region"]')!.getBoundingClientRect().top,
      );
  const originalOffset = await readingOffset();
  await chat.getByRole("button", { name: "Expand chat" }).click();
  await expect.poll(readingOffset).toBeCloseTo(originalOffset, 0);
  await chat.getByRole("button", { name: "Restore chat" }).click();
  await expect.poll(readingOffset).toBeCloseTo(originalOffset, 0);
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
      await chat.getByRole("button", { name: "Expand chat" }).click();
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
      const box = (await chat.boundingBox())!;
      if (width < 600) {
        expect(box.x).toBe(0);
        expect(box.y).toBe(0);
        expect(box.width).toBe(width);
        expect(box.height).toBe(800);
      }
      await chat.getByRole("button", { name: "Restore chat" }).click();
    }
    await page.screenshot({ path: `/tmp/nimbot-chat-${theme}.png` });
  });
}

test("sends multiple files without text, preserves drafts and downloads attachments on mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 700 });
  await login(page);
  await page.getByRole("button", { name: "Chat with agents" }).click();
  const chat = page.getByRole("dialog", { name: "Chat with agents" });
  await chat.getByLabel("Agent", { exact: true }).selectOption("chat-test");
  const chooser = page.waitForEvent("filechooser");
  await chat.getByRole("button", { name: "Attach files" }).click();
  expect((await chooser).isMultiple()).toBe(true);
  const input = chat.locator("#chat-files");
  await input.setInputFiles([
    { name: "first.txt", mimeType: "text/plain", buffer: Buffer.from("first") },
    {
      name: "remove.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("remove"),
    },
    {
      name: "second.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("second"),
    },
  ]);
  await chat.getByRole("button", { name: "Remove remove.txt" }).click();
  await expect(
    chat.getByRole("list", { name: "Selected files" }).getByRole("listitem"),
  ).toHaveCount(2);
  await chat.getByLabel("Agent", { exact: true }).selectOption("dev");
  await expect(chat.getByRole("list", { name: "Selected files" })).toHaveCount(
    0,
  );
  await chat.getByLabel("Agent", { exact: true }).selectOption("chat-test");
  await chat.getByRole("button", { name: "Expand chat" }).click();
  await expect(
    chat.getByRole("list", { name: "Selected files" }).getByRole("listitem"),
  ).toHaveCount(2);
  const sends: unknown[] = [];
  let uploads = 0;
  await page.route("**/api/agents/chat-test/chat/files", async (route) => {
    uploads++;
    await route.continue();
  });
  await page.route("**/api/agents/chat-test/chat", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    sends.push(route.request().postDataJSON());
    const response = await route.fetch();
    if (sends.length === 1) await route.abort("failed");
    else await route.fulfill({ response });
  });
  await chat.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(
    chat.getByRole("button", { name: "Retry sending" }),
  ).toBeVisible();
  await expect(
    chat.getByRole("list", { name: "Selected files" }).getByRole("listitem"),
  ).toHaveCount(2);
  await chat.getByRole("button", { name: "Retry sending" }).click();
  await expect(chat.getByRole("list", { name: "Selected files" })).toHaveCount(
    0,
  );
  expect(sends[1]).toEqual(sends[0]);
  expect(uploads).toBe(2);
  const link = chat.getByRole("link", { name: /first.txt.*Download/ }).last();
  await expect(link).toBeVisible();
  const downloaded = page.waitForEvent("download");
  await link.click();
  expect((await downloaded).suggestedFilename()).toBe("first.txt");
  for (const width of [320, 375, 1280]) {
    await page.setViewportSize({ width, height: 800 });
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
  await page.screenshot({ path: "/tmp/nimbot-chat-attachments.png" });
});

test("explains file limits and allows removing a selected file with the keyboard", async ({
  page,
}) => {
  await login(page);
  await page.getByRole("button", { name: "Chat with agents" }).click();
  const chat = page.getByRole("dialog", { name: "Chat with agents" });
  const input = chat.locator("#chat-files");
  await input.setInputFiles(
    Array.from({ length: 6 }, (_, i) => ({
      name: `${i}.txt`,
      mimeType: "text/plain",
      buffer: Buffer.from("x"),
    })),
  );
  await expect(chat.getByRole("alert")).toContainText("Select up to 5 files");
  await input.setInputFiles({
    name: "keep.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("x"),
  });
  const remove = chat.getByRole("button", { name: "Remove keep.txt" });
  await remove.focus();
  await remove.press("Enter");
  await expect(chat.getByRole("list", { name: "Selected files" })).toHaveCount(
    0,
  );
});
