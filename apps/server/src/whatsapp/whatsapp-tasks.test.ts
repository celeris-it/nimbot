import { expect, it, vi } from "vitest";
import { createBotTasks } from "../tasks/bot-tasks.js";
import { openTaskStore, type TaskOutcome } from "../tasks/task-queue.js";
import { createRegisteredWhatsApp } from "./registered-whatsapp.js";

const origin = {
  platform: "whatsapp" as const,
  phoneNumberId: "106540352242922",
  ownerId: "5491155550100",
};

function whatsapp(overrides: Record<string, unknown> = {}) {
  const delivered: TaskOutcome[] = [];
  return {
    delivered,
    config: {
      admit: () => true,
      sendText: vi.fn(async () => ({
        status: "delivered" as const,
        sentParts: 1,
      })),
      sendTyping: vi.fn(async () => {}),
      deliver: vi.fn(async (_task: unknown, outcome: TaskOutcome) => {
        delivered.push(outcome);
      }),
      sendApproval: vi.fn(async () => "wamid.approval"),
      ...overrides,
    },
  };
}

it("runs a WhatsApp task once per message ID and replies to the saved origin", async () => {
  const store = openTaskStore(":memory:");
  const run = vi.fn(async (prompt: string) => `echo ${prompt}`);
  const channel = whatsapp();
  const tasks = createBotTasks({
    agentId: "a",
    store,
    ownerId: () => 0,
    run,
    whatsapp: channel.config,
  });
  try {
    const first = tasks.submitWhatsApp(
      { ...origin, messageId: "wamid.1" },
      "hello",
    );
    const again = tasks.submitWhatsApp(
      { ...origin, messageId: "wamid.1" },
      "hello",
    );
    expect(again).toMatchObject({ id: first.id, duplicate: true });
    expect(() =>
      tasks.submitWhatsApp({ ...origin, messageId: "wamid.1" }, "changed"),
    ).toThrow("identity conflict");
    await tasks.idle();
    expect(run).toHaveBeenCalledTimes(1);
    expect(channel.delivered).toEqual([{ ok: true, output: "echo hello" }]);
    expect(channel.config.sendTyping).toHaveBeenCalledTimes(1);
    expect(store.getTask(first.id)).toMatchObject({
      status: "completed",
      origin: { platform: "whatsapp", messageId: "wamid.1" },
    });
  } finally {
    tasks.close();
    store.close();
  }
});

it("asks WhatsApp approvals with reply buttons bound to the owner and the approval message", async () => {
  const store = openTaskStore(":memory:");
  const decide = vi.fn(async () => true);
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => (release = resolve));
  const channel = whatsapp();
  const tasks = createBotTasks({
    agentId: "a",
    store,
    ownerId: () => 0,
    decide,
    run: async (_prompt, _report, _signal, onApproval) => {
      onApproval?.({ id: "approval-1", taskId: "host-1", title: "Run ls" });
      await waiting;
      return "done";
    },
    whatsapp: channel.config,
  });
  try {
    tasks.submitWhatsApp({ ...origin, messageId: "wamid.2" }, "list");
    await vi.waitFor(() =>
      expect(channel.config.sendApproval).toHaveBeenCalled(),
    );
    const [, text, buttons] = channel.config.sendApproval.mock
      .calls[0] as unknown as [
      unknown,
      string,
      { id: string; title: string }[],
    ];
    expect(text).toContain("Run ls");
    expect(buttons.map((button) => button.title)).toEqual(["Approve", "Deny"]);
    const approve = buttons[0]!.id;
    const reply = { ...origin, messageId: "wamid.approval", buttonId: approve };
    expect(
      await tasks.answerWhatsApp({ ...reply, ownerId: "5491100000000" }),
    ).toBe("expired");
    expect(
      await tasks.answerWhatsApp({ ...reply, messageId: "wamid.other" }),
    ).toBe("expired");
    expect(await tasks.answerWhatsApp(reply)).toBe("ok");
    expect(await tasks.answerWhatsApp(reply)).toBe("expired");
    expect(decide).toHaveBeenCalledExactlyOnceWith(
      "host-1",
      "approval-1",
      true,
    );
    release();
    await tasks.idle();
  } finally {
    tasks.close();
    store.close();
  }
});

it("denies a Host approval that cannot be delivered, such as a closed window", async () => {
  const store = openTaskStore(":memory:");
  const decide = vi.fn(async () => true);
  const channel = whatsapp({
    sendApproval: vi.fn(async () => {
      throw new Error("window closed");
    }),
  });
  const tasks = createBotTasks({
    agentId: "a",
    store,
    ownerId: () => 0,
    decide,
    run: async (_prompt, _report, _signal, onApproval) => {
      onApproval?.({ id: "approval-1", taskId: "host-1", title: "Run ls" });
      await vi.waitFor(() => expect(decide).toHaveBeenCalled());
      return "done";
    },
    whatsapp: channel.config,
  });
  try {
    tasks.submitWhatsApp({ ...origin, messageId: "wamid.3" }, "list");
    await tasks.idle();
    expect(decide).toHaveBeenCalledExactlyOnceWith(
      "host-1",
      "approval-1",
      false,
    );
  } finally {
    tasks.close();
    store.close();
  }
});

it("does not run WhatsApp work whose saved origin is no longer the bound owner", async () => {
  const store = openTaskStore(":memory:");
  const run = vi.fn(async () => "must not run");
  const channel = whatsapp({ admit: () => false });
  const tasks = createBotTasks({
    agentId: "a",
    store,
    ownerId: () => 0,
    run,
    whatsapp: channel.config,
  });
  try {
    tasks.submitWhatsApp({ ...origin, messageId: "wamid.4" }, "hello");
    await tasks.idle();
    expect(run).not.toHaveBeenCalled();
  } finally {
    tasks.close();
    store.close();
  }
});

it("admits saved inbox messages in order and recognizes /stop, /schedules, /plan and /build", async () => {
  const store = openTaskStore(":memory:");
  const modes: (string | undefined)[] = [];
  const run = vi.fn<Parameters<typeof createBotTasks>[0]["run"]>(
    async (prompt, _report, _signal, _approval, execution) => {
      modes.push(execution?.executionMode);
      return `ran ${prompt}`;
    },
  );
  const channel = whatsapp();
  const tasks = createBotTasks({
    agentId: "a",
    store,
    ownerId: () => 0,
    run,
    whatsapp: channel.config,
  });
  const messages = [
    { id: "1", content: "/plan", messageId: "wamid.p" },
    { id: "2", content: "/schedules", messageId: "wamid.s" },
    { id: "3", content: "first", messageId: "wamid.f" },
  ].map((message) => ({
    ...message,
    phoneNumberId: origin.phoneNumberId,
    ownerId: origin.ownerId,
  }));
  const handled: string[] = [];
  const listSchedules = vi.fn(async () => {});
  const registered = createRegisteredWhatsApp({
    inbox: {
      pending: () => messages.filter((m) => !handled.includes(m.id)),
      markHandled: (id) => void handled.push(id),
    },
    get: async () => tasks,
    listSchedules,
  });
  try {
    await registered.received("a");
    expect(handled).toEqual([]);
    await registered.start("a");
    expect(handled).toEqual(["1", "2", "3"]);
    expect(listSchedules).toHaveBeenCalledWith(
      "a",
      expect.objectContaining({ messageId: "wamid.s" }),
    );
    await tasks.idle();
    expect(channel.config.sendText).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringMatching(/plan/i),
      expect.any(Function),
      expect.stringMatching(/^confirmation:/),
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(modes).toEqual(["plan"]);
    expect(
      store.listExecutions("a").history.map((entry) => entry.channel),
    ).toEqual(["whatsapp", "whatsapp"]);
    expect(registered.getState("a")).toBe("connected");
    registered.stop("a");
    expect(registered.getState("a")).toBe("stopped");
  } finally {
    await registered.close();
    tasks.close();
    store.close();
  }
});

it("runs contact messages as contact tasks and answers their commands with a notice", async () => {
  const store = openTaskStore(":memory:");
  const executions: unknown[] = [];
  const run = vi.fn<Parameters<typeof createBotTasks>[0]["run"]>(
    async (prompt, _report, _signal, _approval, execution) => {
      executions.push(execution);
      return `ran ${prompt}`;
    },
  );
  const channel = whatsapp();
  const tasks = createBotTasks({
    agentId: "a",
    store,
    ownerId: () => 0,
    run,
    whatsapp: channel.config,
  });
  const contactId = "contact-0123456789abcdef01234567";
  const messages = [
    { id: "1", content: "/plan", messageId: "wamid.p" },
    { id: "2", content: "hola", messageId: "wamid.h" },
  ].map((message) => ({
    ...message,
    phoneNumberId: origin.phoneNumberId,
    ownerId: "5491166660200",
    contactId,
  }));
  const handled: string[] = [];
  const replyToContact = vi.fn(async () => {});
  const registered = createRegisteredWhatsApp({
    inbox: {
      pending: () => messages.filter((m) => !handled.includes(m.id)),
      markHandled: (id) => void handled.push(id),
    },
    get: async () => tasks,
    replyToContact,
  });
  try {
    await registered.start("a");
    expect(handled).toEqual(["1", "2"]);
    expect(replyToContact).toHaveBeenCalledWith(
      "a",
      contactId,
      expect.objectContaining({ messageId: "wamid.p" }),
      "Command not available. Send a text message.",
    );
    await tasks.idle();
    expect(run).toHaveBeenCalledTimes(1);
    expect(executions[0]).toMatchObject({
      executionMode: "build",
      contactKey: contactId,
    });
  } finally {
    await registered.close();
    tasks.close();
    store.close();
  }
});
