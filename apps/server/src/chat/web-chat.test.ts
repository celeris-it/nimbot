import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { prepareStateSchema } from "../../../../scripts/state-schema.mjs";
import { afterEach, expect, it, vi } from "vitest";
import { createBotTasks } from "../tasks/bot-tasks.js";
import { createAgentTaskServices } from "../tasks/agent-task-services.js";
import { openTaskStore } from "../tasks/task-queue.js";
import { openApprovalStore } from "../approvals/approval-store.js";
import { openApprovalRules } from "../approvals/approval-rules.js";
import { createWebApprovals } from "../approvals/web-approvals.js";
import { openScheduleStore } from "../schedules/schedule-store.js";
import { createWebChat } from "./web-chat.js";
import { createPanel } from "../panel/panel.js";
import { readPanelConfig } from "../panel/panel-config.js";
import { hashPassword } from "../panel/panel-auth.js";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "nimbot-chat-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "server.sqlite");
  const store = openTaskStore(path);
  cleanup.push(() => store.close());
  return { dir, path, store };
}

it("persists exact web origins, deduplicates retries, and preserves mixed-channel FIFO across restart", () => {
  const { path, store } = fixture();
  const telegram = store.enqueue({
    agentId: "a",
    botId: 1,
    chatId: 2,
    prompt: "Telegram",
  });
  const requestId = randomUUID();
  const web = store.enqueueWeb("a", "web", requestId);
  expect(web.ahead).toBe(1);
  expect(store.enqueueWeb("a", "web", requestId)).toMatchObject({
    id: web.id,
    duplicate: true,
  });
  expect(() => store.enqueueWeb("a", "different", requestId)).toThrow(
    "conflict",
  );
  expect(store.enqueueWeb("b", "another agent", requestId).duplicate).toBe(
    false,
  );
  const discord = store.enqueueDiscord({
    agentId: "a",
    prompt: "Discord",
    origin: {
      platform: "discord",
      botId: "123",
      ownerId: "234",
      channelId: "345",
      messageId: "456",
    },
  });
  const reopened = openTaskStore(path);
  try {
    expect(reopened.claimNextTask("a")?.id).toBe(telegram.id);
    reopened.finish(telegram.id, "completed");
    expect(reopened.claimNextTask("a")).toEqual({
      id: web.id,
      executionMode: "build",
      agentId: "a",
      prompt: "web",
      origin: { platform: "web", agentId: "a" },
    });
    expect(reopened.claimNextTask("a")).toBeUndefined();
    reopened.finish(
      web.id,
      "completed",
      { ok: true, output: "Web reply" },
      true,
    );
    expect(reopened.claimNextTask("a")?.id).toBe(discord.id);
  } finally {
    reopened.close();
  }
});

it("paginates direct messages, returns stored replies and notices, and excludes other agents and background tasks", async () => {
  const { dir, store } = fixture();
  const services = createAgentTaskServices(async () => {
    throw new Error("Must not start a Host to read chat");
  });
  cleanup.push(() => services.close());
  const chat = createWebChat(store, dir, services, () => false);
  for (let i = 0; i < 55; i++) {
    const saved = store.enqueueWeb("a", `message ${i}`, randomUUID());
    store.claimNextTask("a");
    store.finish(
      saved.id,
      "completed",
      { ok: true, output: `reply ${i}` },
      true,
    );
    if (i === 54)
      store.saveChatNotice(saved.id, "child-result", "Delegated result");
  }
  store.enqueueWeb("b", "private", randomUUID());
  const page = chat.list("a");
  expect(page.exchanges).toHaveLength(50);
  expect(page.exchanges[0]?.prompt).toBe("message 5");
  expect(page.exchanges[49]).toMatchObject({
    response: { text: "reply 54" },
    notices: [{ text: "Delegated result" }],
  });
  expect(
    chat
      .list("a", Number(page.nextCursor))
      .exchanges.map((item) => item.prompt),
  ).toEqual(["message 0", "message 1", "message 2", "message 3", "message 4"]);
  expect(chat.list("a", Number(page.nextCursor)).nextCursor).toBeNull();
  expect(chat.list("missing").exchanges).toEqual([]);
  const telegram = store.enqueue({
    agentId: "mixed",
    botId: 1,
    chatId: 2,
    prompt: "From Telegram",
  });
  store.claimNextTask("mixed");
  store.finish(telegram.id, "completed");
  store.enqueueDiscord({
    agentId: "mixed",
    prompt: "From Discord",
    origin: {
      platform: "discord",
      botId: "123",
      ownerId: "234",
      channelId: "345",
      messageId: "456",
    },
  });
  expect(
    chat
      .list("mixed")
      .exchanges.map((item) => [item.channel, item.prompt, item.response]),
  ).toEqual([
    ["telegram", "From Telegram", null],
    ["discord", "From Discord", null],
  ]);
});

it("executes web tasks without connected bots and preserves results after the service stops", async () => {
  const { store } = fixture();
  const run = vi.fn(async () => "Hello from the agent");
  const service = createBotTasks({
    agentId: "a",
    ownerId: () => 0,
    store,
    webAvailable: () => true,
    run,
  });
  cleanup.push(() => service.close());
  const saved = service.submitWeb("hello", randomUUID());
  await service.idle();
  expect(run).toHaveBeenCalledOnce();
  expect(store.getExecution("a", saved.id)).toMatchObject({
    status: "completed",
    responseText: "Hello from the agent",
    delivery: "delivered",
  });
  expect(store.getExecution("b", saved.id)).toBeUndefined();
  expect(store.listChatTasks("a").ids).toEqual([saved.id]);
});

it.each([false, true])(
  "routes native Host approval decisions back to the bound web task exactly once (scheduled=%s)",
  async (scheduled) => {
    const { store, path } = fixture();
    let finish!: (text: string) => void;
    const decide = vi.fn(
      async (_task: string, _approval: string, allow: boolean) => {
        finish(allow ? "approved" : "denied");
        return true;
      },
    );
    const hostId = randomUUID();
    const approvalId = randomUUID();
    const service = createBotTasks({
      agentId: "a",
      ownerId: () => 0,
      store,
      webAvailable: () => true,
      decide,
      run: async (_prompt, _report, _signal, ask, execution) => {
        const result = new Promise<string>((resolve) => {
          finish = resolve;
        });
        execution?.onAccepted?.(hostId);
        ask?.({ taskId: hostId, id: approvalId, title: "Run a command?" });
        return result;
      },
    });
    cleanup.push(() => service.close());
    if (scheduled) {
      const schedules = openScheduleStore(path);
      cleanup.push(() => schedules.close());
      const schedule = schedules.create({
        agentId: "a",
        deliveryChannel: "web",
        name: "Approval",
        prompt: "hello",
        timeZone: "UTC",
        cadence: { kind: "webhook" },
      });
      schedules.runNow(schedule, "enqueued", { platform: "web", agentId: "a" });
      service.resume();
    } else service.submitWeb("hello", randomUUID());
    await vi.waitFor(() => expect(service.webApprovals.list()).toHaveLength(1));
    const [approval] = service.webApprovals.list();
    expect(await service.webApprovals.answer(approval!.id, true)).toBe(true);
    expect(await service.webApprovals.answer(approval!.id, true)).toBe(false);
    await service.idle();
    expect(decide).toHaveBeenCalledExactlyOnceWith(hostId, approvalId, true);
  },
);

it("uses existing rules and gate state for web application-tool approvals", async () => {
  const { store, path } = fixture();
  const approvalStore = openApprovalStore(path);
  const rules = openApprovalRules(path, () => false);
  cleanup.push(() => {
    rules.close();
    approvalStore.close();
  });
  const perform = vi.fn(async () => "done");
  const service = createBotTasks({
    agentId: "a",
    ownerId: () => 0,
    store,
    webAvailable: () => true,
    approvals: { store: approvalStore, rules },
    run: async (_prompt, _report, signal, _ask, execution) => {
      const task = store.getTask(execution!.identity!.serverTaskId)!;
      const result = await service.guardAction(
        task,
        {
          actionType: "test.write",
          target: "thing",
          summary: "Change thing",
          arguments: {},
        },
        perform,
        signal!,
      );
      return result.status;
    },
  });
  cleanup.push(() => service.close());
  service.submitWeb("change", randomUUID());
  await vi.waitFor(() => expect(service.webApprovals.list()).toHaveLength(1));
  expect(perform).not.toHaveBeenCalled();
  expect(
    await service.webApprovals.answer(
      service.webApprovals.list()[0]!.id,
      false,
    ),
  ).toBe(true);
  await service.idle();
  expect(perform).not.toHaveBeenCalled();
});

it("drops browser approval tickets on expiry, cancellation and service restart", async () => {
  let active = true;
  const book = createWebApprovals(() => active);
  const answer = vi.fn(async () => true);
  const expired = book.add("t", "Approve?", answer, Date.now() - 1);
  expect(await book.answer(expired, true)).toBe(false);
  const cancelled = book.add("t", "Approve?", answer);
  active = false;
  expect(await book.answer(cancelled, true)).toBe(false);
  active = true;
  const restarted = book.add("t", "Approve?", answer);
  book.close();
  expect(await book.answer(restarted, true)).toBe(false);
  expect(answer).not.toHaveBeenCalled();
});

it("authenticates chat endpoints, validates inputs, scopes approvals and denies cross-origin writes", async () => {
  const { dir, store } = fixture();
  let available = true;
  const services = createAgentTaskServices(async (id) => ({
    agentId: id,
    ownerId: () => 0,
    store,
    webAvailable: () => available,
    run: async () => "reply",
  }));
  cleanup.push(() => services.close());
  const chat = createWebChat(store, dir, services, () => available);
  const config = readPanelConfig({
    PANEL_PASSWORD_HASH: await hashPassword("test-password"),
  });
  const app = createPanel(config, {
    chat,
    getAgentSetup: (id) =>
      ["a", "b"].includes(id)
        ? { name: id, botUsername: null, provisioning: "ready" }
        : undefined,
  });
  const base = "/api/agents/a/chat";
  expect((await app.request(base)).status).toBe(401);
  expect((await app.request("/api/chat/updates")).status).toBe(401);
  const login = await app.request("/api/login", {
    method: "POST",
    headers: {
      Origin: config.origin,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "password=test-password",
  });
  const headers = {
    Cookie: login.headers.get("Set-Cookie")!.split(";")[0]!,
    Origin: config.origin,
    "Content-Type": "application/json",
  };
  expect(
    (await app.request("/api/chat/updates?since=bad", { headers })).status,
  ).toBe(400);
  expect(
    await (await app.request("/api/chat/updates", { headers })).json(),
  ).toMatchObject({ replies: [] });
  const send = (url: string, data: unknown, origin = config.origin) =>
    app.request(url, {
      method: "POST",
      headers: { ...headers, Origin: origin },
      body: JSON.stringify(data),
    });
  expect(
    (
      await send(
        base,
        { text: "hello", requestId: randomUUID() },
        "https://wrong.test",
      )
    ).status,
  ).toBe(403);
  for (const text of ["", "  ", "x".repeat(16001)])
    expect((await send(base, { text, requestId: randomUUID() })).status).toBe(
      400,
    );
  expect((await app.request(`${base}?before=NaN`, { headers })).status).toBe(
    400,
  );
  expect(
    (await app.request("/api/agents/missing/chat", { headers })).status,
  ).toBe(404);
  const payload = { text: "hello", requestId: randomUUID() };
  const first = await send(base, payload);
  expect(first.status).toBe(202);
  const saved = (await first.json()) as { id: string };
  const retry = await send(base, payload);
  expect(await retry.json()).toMatchObject({ id: saved.id, duplicate: true });
  expect((await send(base, { ...payload, text: "different" })).status).toBe(
    409,
  );
  const service = await services.get("a");
  await service.idle();
  const updates = await app.request("/api/chat/updates?since=1", { headers });
  expect(updates.headers.get("Cache-Control")).toBe("no-store");
  expect(await updates.json()).toMatchObject({
    since: 1,
    replies: [{ id: saved.id, agentId: "a" }],
  });
  const response = await app.request(base, { headers });
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.json()).toMatchObject({
    exchanges: [{ prompt: "hello", response: { text: "reply" } }],
  });
  expect(
    (await send("/api/agents/b/chat/approvals/unknown", { allow: true }))
      .status,
  ).toBe(409);
  available = false;
  expect(
    (await send(base, { text: "hello", requestId: randomUUID() })).status,
  ).toBe(503);
  expect((await app.request(base, { headers })).status).toBe(200);
});

it("returns delegated Host approvals and completed child results to the original web conversation", async () => {
  const { dir, store, path } = fixture();
  const { openNotificationStore } =
    await import("../notifications/notification-store.js");
  const notifications = openNotificationStore(path);
  cleanup.push(() => notifications.close());
  let childResult!: (text: string) => void;
  const decide = vi.fn(
    async (_host: string, _approval: string, allow: boolean) => {
      childResult(allow ? "Child approved" : "Child denied");
      return true;
    },
  );
  const services = createAgentTaskServices(async (agentId, { wake }) => ({
    agentId,
    store,
    ownerId: () => 0,
    webAvailable: () => true,
    notificationStore: notifications,
    decide,
    approvalReach: () => true,
    delegation: { canHandoff: () => true, canExecute: () => true, wake },
    async run(_prompt, _report, _signal, ask, execution) {
      if (agentId === "parent") {
        store.stageDelegation(
          {
            parentTaskId: execution!.identity!.serverTaskId,
            targetAgentId: "child",
            invocationId: randomUUID(),
            brief: "Delegated work",
          },
          () => true,
        );
        return "Delegated the work";
      }
      const output = new Promise<string>((resolve) => {
        childResult = resolve;
      });
      const hostId = randomUUID();
      execution?.onAccepted?.(hostId);
      ask?.({ taskId: hostId, id: randomUUID(), title: "Child action?" });
      return output;
    },
  }));
  cleanup.push(() => services.close());
  const chat = createWebChat(store, dir, services, () => true);
  const saved = await chat.submit("parent", "Delegate", randomUUID());
  await vi.waitFor(() => expect(chat.list("parent").approvals).toHaveLength(1));
  expect(chat.list("child").approvals).toHaveLength(0);
  const approval = chat.list("parent").approvals[0]!;
  expect(await chat.answer("child", approval.id, true)).toBe(false);
  expect(await chat.answer("parent", approval.id, true)).toBe(true);
  await vi.waitFor(() => expect(store.chatNotices(saved.id)).toHaveLength(1));
  expect(store.chatNotices(saved.id)[0]?.text).toContain("Child approved");
  expect(chat.list("child").exchanges).toHaveLength(0);
  const originalNotice = store.chatNotices(saved.id)[0];
  await (await services.get("parent")).resumeDelegationResults();
  expect(store.chatNotices(saved.id)).toEqual([originalNotice]);
});

it("paginates web schedule and webhook results with direct messages and keeps them after schedule deletion", async () => {
  const { dir, path, store } = fixture();
  let at = Date.now();
  const schedules = openScheduleStore(path, { now: () => at });
  cleanup.push(() => schedules.close());
  const services = createAgentTaskServices(async () => {
    throw new Error("Must not start a Host to read history");
  });
  cleanup.push(() => services.close());
  const chat = createWebChat(store, dir, services, () => false);
  const schedule = schedules.create({
    agentId: "a",
    deliveryChannel: "web",
    name: "Saved check",
    prompt: "Check",
    timeZone: "UTC",
    cadence: { kind: "webhook" },
  });
  const hidden = schedules.create({
    agentId: "a",
    deliveryChannel: "telegram",
    name: "Bot check",
    prompt: "Check",
    timeZone: "UTC",
    cadence: { kind: "webhook" },
  });
  schedules.runNow(hidden, "enqueued", {
    platform: "telegram",
    botId: 1,
    chatId: 2,
  });
  const hiddenTask = store.claimNextTask("a")!;
  store.finish(hiddenTask.id, "completed");
  for (let i = 0; i < 55; i++) {
    at += 60_001;
    const result = schedules.runNow(
      schedule,
      "enqueued",
      { platform: "web", agentId: "a" },
      i % 2
        ? { token: schedules.webhookToken(schedule.id)!, payload: "{}" }
        : undefined,
    );
    expect(result.recorded).toBe(true);
    const task = store.claimNextTask("a")!;
    store.finish(
      task.id,
      "completed",
      { ok: true, output: `result ${i}` },
      true,
    );
  }
  schedules.remove(schedule.id);
  const direct = store.enqueueWeb("a", "Direct message", randomUUID());
  const latest = chat.list("a");
  expect(latest.exchanges).toHaveLength(50);
  expect(latest.exchanges[0]).toMatchObject({
    origin: "schedule",
    channel: "web",
    scheduleName: "Saved check",
    response: { text: "result 6" },
  });
  expect(latest.exchanges[49]?.id).toBe(direct.id);
  const older = chat.list("a", Number(latest.nextCursor));
  expect(older.exchanges).toHaveLength(6);
  expect(older.nextCursor).toBeNull();
  expect(chat.list("b").exchanges).toEqual([]);
});

it("authenticates file uploads and downloads, scopes files to agents and accepts files without text", async () => {
  const { dir, store } = fixture();
  let available = true;
  const services = createAgentTaskServices(async (id) => ({
    agentId: id,
    ownerId: () => 0,
    store,
    webAvailable: () => available,
    run: async () => "done",
  }));
  cleanup.push(() => services.close());
  const chat = createWebChat(store, dir, services, () => available);
  const config = readPanelConfig({
    PANEL_PASSWORD_HASH: await hashPassword("test-password"),
  });
  const app = createPanel(config, {
    chat,
    getAgentSetup: (id) =>
      ["a", "b"].includes(id)
        ? { name: id, botUsername: null, provisioning: "ready" }
        : undefined,
  });
  const base = "/api/agents/a/chat";
  expect(
    (
      await app.request(`${base}/files`, {
        method: "POST",
        headers: { Origin: config.origin },
        body: "file",
      })
    ).status,
  ).toBe(401);
  const login = await app.request("/api/login", {
    method: "POST",
    headers: {
      Origin: config.origin,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "password=test-password",
  });
  const cookie = login.headers.get("Set-Cookie")!.split(";")[0]!;
  const headers = {
    Cookie: cookie,
    Origin: config.origin,
    "X-Attachment-Name": encodeURIComponent("../report.html"),
  };
  expect(
    (
      await app.request(`${base}/files`, {
        method: "POST",
        headers: { ...headers, Origin: "https://wrong.test" },
        body: "file",
      })
    ).status,
  ).toBe(403);
  const upload = await app.request(`${base}/files`, {
    method: "POST",
    headers,
    body: "<html>report</html>",
  });
  expect(upload.status).toBe(201);
  const file = (await upload.json()) as { id: string; name: string };
  expect(file.name).toBe("report.html");
  const url = `${base}/files/${file.id}`;
  expect((await app.request(url)).status).toBe(401);
  expect((await app.request(url, { headers })).status).toBe(404);
  const send = (agent: string, files: string[]) =>
    app.request(`/api/agents/${agent}/chat`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ text: "", requestId: randomUUID(), files }),
    });
  expect((await send("b", [file.id])).status).toBe(400);
  expect((await send("a", [file.id])).status).toBe(202);
  await (await services.get("a")).idle();
  available = false;
  const download = await app.request(url, { headers });
  expect(download.status).toBe(200);
  expect(download.headers.get("Content-Type")).toBe("application/octet-stream");
  expect(download.headers.get("Content-Disposition")).toBe(
    'attachment; filename="report.html"',
  );
  expect(download.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(await download.text()).toBe("<html>report</html>");
  expect(
    (await app.request(`/api/agents/b/chat/files/${file.id}`, { headers }))
      .status,
  ).toBe(404);
  expect(chat.list("a").exchanges.at(-1)?.files).toMatchObject([
    { name: "report.html", direction: "input" },
  ]);
  expect(
    (
      await app.request(`${base}/files`, {
        method: "POST",
        headers,
        body: "file",
      })
    ).status,
  ).toBe(503);
  available = true;
  const empty = await app.request(`${base}/files`, {
    method: "POST",
    headers: { ...headers, "Content-Length": "0" },
  });
  expect(empty.status).toBe(201);
  expect(await empty.json()).toMatchObject({ size: 0 });
  const large = await app.request(`${base}/files`, {
    method: "POST",
    headers,
    body: new Uint8Array(10 * 1024 * 1024 + 1),
  });
  expect(large.status).toBe(413);
  // The streaming upload route bypasses the normal 64 KiB JSON limit.
  expect(
    (
      await app.request(`${base}/files`, {
        method: "POST",
        headers,
        body: new Uint8Array(128 * 1024),
      })
    ).status,
  ).toBe(201);
});

it("reports all offline replies beyond the chat page and includes late completions and files", () => {
  const { store, dir } = fixture();
  const chat = createWebChat(
    store,
    dir,
    {
      get: vi.fn(),
      webApprovalList: () => [],
      answerWebApproval: vi.fn(),
    },
    () => false,
  );
  const baseline = chat.updates().since;
  expect(chat.updates().replies).toEqual([]);
  const early = store.enqueueWeb("a", "Slow task", randomUUID()).id;
  store.claimNextTask("a");
  for (let i = 0; i < 55; i++) {
    const id = store.enqueueWeb("b", "Offline task", randomUUID()).id;
    store.claimNextTask("b");
    store.finishWithDelegations(
      id,
      "completed",
      () => false,
      false,
      { ok: true, output: "reply" },
      true,
    );
  }
  expect(chat.updates(baseline).replies).toHaveLength(55);
  store.finishWithDelegations(
    early,
    "completed",
    () => false,
    false,
    { ok: true, output: "late reply" },
    true,
  );
  const filesOnly = store.enqueueWeb("a", "Files", randomUUID()).id;
  store.claimNextTask("a");
  store.finish(filesOnly, "completed");
  store.addChatFile({
    id: randomUUID(),
    agentId: "a",
    taskId: filesOnly,
    direction: "output",
    name: "result.txt",
    size: 1,
  });
  const failed = store.enqueueWeb("a", "No response", randomUUID()).id;
  store.claimNextTask("a");
  store.finish(failed, "failed");
  store.enqueueWeb("a", "Pending", randomUUID());
  const replies = chat.updates(baseline).replies;
  expect(replies).toHaveLength(57);
  expect(replies.some((reply) => reply.id === early)).toBe(true);
  expect(replies.some((reply) => reply.id === filesOnly)).toBe(true);
  expect(replies.some((reply) => reply.id === failed)).toBe(false);
  expect(chat.updates(baseline).replies).toEqual(replies);
  expect(JSON.stringify(replies)).not.toContain("late reply");
});

it("includes persisted Host partial replies but excludes missing and empty failed output", () => {
  const { store, dir } = fixture();
  const chat = createWebChat(
    store,
    dir,
    {
      get: vi.fn(),
      webApprovalList: () => [],
      answerWebApproval: vi.fn(),
    },
    () => false,
  );
  const hostDir = join(dir, "agents", "a", "tasks");
  mkdirSync(hostDir, { recursive: true });
  const path = join(hostDir, "tasks.sqlite");
  prepareStateSchema(path, "tasks");
  const host = new DatabaseSync(path);
  cleanup.push(() => host.close());
  const ids: string[] = [];
  for (const output of ["partial reply", ""]) {
    const id = store.enqueueWeb("a", "Reply", randomUUID()).id;
    const hostId = randomUUID();
    ids.push(id);
    store.claimNextTask("a");
    store.bindHostTask("a", id, hostId);
    host
      .prepare(
        "INSERT INTO tasks (id, agent_id, server_task_id, prompt, status, output) VALUES (?, 'a', ?, 'Reply', 'failed', ?)",
      )
      .run(hostId, id, output);
    store.finish(id, "failed");
  }
  expect(chat.updates(1).replies.map((reply) => reply.id)).toEqual([ids[0]]);
});
