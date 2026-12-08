import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { spawnOpenCode, type PermissionOption } from "./acp-client.js";
import { stopEngine } from "./stop-engine.js";
import type { Engine } from "./engine.js";
import { withEnvironmentNotes } from "./engine-notes.js";
import {
  createToolBridge,
  type BridgeTool,
  type ToolBridge,
} from "./tool-bridge.js";
import { setTimeout as delay } from "node:timers/promises";
import type { ModelReference } from "./engine-usage.js";
import type { createOpenCodeUsage } from "./opencode-usage.js";

/** Grants one action only (never "always"); denial picks a reject option if offered. */
export function chooseOption(
  options: PermissionOption[],
  allow: boolean,
): string | undefined {
  return options.find((o) => o.kind === (allow ? "allow_once" : "reject_once"))
    ?.optionId;
}

/** One bounded line naming the action the engine wants to take. */
export function describeAction(request: { title?: string; kind?: string }) {
  const clean = (value?: string) => (value ?? "").replace(/\s+/g, " ").trim();
  const title = clean(request.title);
  const kind = clean(request.kind);
  // Engines often name only the target ("/etc"); the kind says what is done to it.
  const text = (
    kind && title && !title.toLowerCase().startsWith(kind.toLowerCase())
      ? `${kind}: ${title}`
      : title || kind
  ).slice(0, 200);
  return text || "an action the agent did not describe";
}

/** Single-line, bounded text for a tool step shown to the user. */
export function progressLabel(title: string) {
  const text = title.replace(/\s+/g, " ").trim().slice(0, 200);
  return `Using tool: ${text || "unnamed step"}`;
}

/** Remembers the one engine session so later tasks continue the conversation. */
export interface SessionStore {
  read(): Promise<string | undefined>;
  write(id: string): Promise<void>;
}

/** Stores the session ID in a small file; unreadable or malformed content means "no session". */
export function createSessionFile(path: string): SessionStore {
  return {
    async read() {
      try {
        const id = (
          JSON.parse(await readFile(path, "utf8")) as {
            sessionId?: unknown;
          }
        ).sessionId;
        return typeof id === "string" && id ? id : undefined;
      } catch {
        return undefined;
      }
    },
    async write(id) {
      await mkdir(dirname(path), { recursive: true });
      const temporary = `${path}.tmp`;
      await writeFile(temporary, JSON.stringify({ sessionId: id }), {
        mode: 0o600,
      });
      await rename(temporary, path);
    },
  };
}

/** Waits between engine start attempts; its length bounds how often a failed start is repeated. */
export const ENGINE_START_RETRY_DELAYS_MS: readonly number[] = [500, 1500];

export function createOpenCodeEngine(
  workspace: string,
  sessions?: SessionStore,
  startRetryDelaysMs: readonly number[] = ENGINE_START_RETRY_DELAYS_MS,
  tools: readonly BridgeTool[] = [],
  telemetry?: {
    usage: ReturnType<typeof createOpenCodeUsage>;
    hasCost(model: ModelReference): Promise<boolean>;
  },
  /** One saved conversation per global listening contact, never the owner session. */
  contactSessions?: (contactKey: string) => SessionStore,
): Engine {
  /** Each turn runs its own OpenCode process, so turns for different conversations can overlap. */
  interface Turn {
    abort: AbortController;
    done: Promise<void>;
    stopped: boolean;
    engine?: ReturnType<typeof spawnOpenCode>;
    bridge?: ToolBridge;
  }
  const turns = new Map<string, Turn>();
  async function shutdown(
    turn: Turn,
    engine: ReturnType<typeof spawnOpenCode>,
  ) {
    engine.client.close();
    try {
      if (engine.process.pid) await stopEngine(engine.process);
    } finally {
      if (turn.engine === engine) turn.engine = undefined;
    }
  }
  async function stopTurn(turn: Turn) {
    turn.stopped = true;
    turn.abort.abort();
    await turn.bridge?.close();
    if (turn.engine) {
      turn.engine.client.close();
      if (turn.engine.process.pid) await stopEngine(turn.engine.process);
    }
    await turn.done;
  }
  return {
    async run(prompt, onText, onProgress, requestApproval, context) {
      const key = context?.hostTaskId ?? randomUUID();
      if (turns.has(key)) throw new Error("Engine is busy");
      const controller = new AbortController();
      let finishTurn = () => {};
      const turn: Turn = {
        abort: controller,
        stopped: false,
        done: new Promise<void>((resolve) => {
          finishTurn = resolve;
        }),
      };
      turns.set(key, turn);
      try {
        if (
          context?.sessionMode !== undefined &&
          context.sessionMode !== "fresh"
        )
          throw new Error("Invalid session mode");
        if (context?.contactKey !== undefined && !contactSessions)
          throw new Error("Contact sessions are unavailable");
        // Capture before bridge startup awaits; a caller cannot change the mode mid-turn.
        const sessionStore =
          context?.sessionMode === "fresh"
            ? undefined
            : context?.contactKey !== undefined
              ? contactSessions!(context.contactKey)
              : sessions;
        if (context?.tools)
          turn.bridge = await createToolBridge(context, tools, {
            signal: controller.signal,
          });
        if (controller.signal.aborted) throw new Error("Task stopped");
        const mcpServers = turn.bridge ? [turn.bridge.server] : [];
        // Loading a session replays its history as updates; those are not new output.
        let replaying = false;
        /** Starts the engine and opens its session; nothing has been sent to the model yet. */
        async function connect() {
          const engine = spawnOpenCode(workspace, {
            onUpdate: (_id, update) => {
              if (replaying) return;
              const content = update.content as { text?: string } | undefined;
              if (
                update.sessionUpdate === "agent_message_chunk" &&
                typeof content?.text === "string"
              )
                onText(content.text);
              else if (
                update.sessionUpdate === "tool_call" &&
                typeof update.title === "string"
              )
                onProgress?.(progressLabel(update.title));
            },
            // Without an approver, or if asking fails, the request is denied.
            onPermission: async (options, request) => {
              let allow: boolean;
              try {
                allow =
                  (await requestApproval?.(describeAction(request))) === true;
              } catch {
                allow = false;
              }
              return chooseOption(options, allow);
            },
          });
          turn.engine = engine;
          try {
            await engine.client.initialize();
            let session = await sessionStore?.read();
            if (session) {
              replaying = true;
              try {
                await engine.client.loadSession(session, workspace, mcpServers);
              } catch {
                // Unsupported or no longer available: continue in a fresh session.
                session = undefined;
              } finally {
                replaying = false;
              }
            }
            if (!session) {
              session = await engine.client.newSession(workspace, mcpServers);
              // Losing continuity must not fail the task.
              await sessionStore?.write(session).catch(() => undefined);
            }
            await engine.client.setMode(
              session,
              context?.executionMode ?? "build",
            );
            if (context?.model)
              await engine.client.setModel(
                session,
                context.model.providerId,
                context.model.modelId,
                context.model.effort,
              );
            return { engine, session };
          } catch (error) {
            await shutdown(turn, engine);
            throw error;
          }
        }
        // A start that fails before the prompt is sent is safe to repeat. Once the
        // prompt is sent, a failure ends the task: repeating could act twice.
        let ready: Awaited<ReturnType<typeof connect>>;
        for (let failures = 0; ; failures++) {
          try {
            ready = await connect();
            break;
          } catch (error) {
            const wait = startRetryDelaysMs[failures];
            if (wait === undefined || turn.stopped) throw error;
            await delay(wait, undefined, { signal: controller.signal });
            if (turn.stopped) throw error;
          }
        }
        const baseline =
          telemetry && context?.model
            ? await telemetry.usage.read(
                ready.session,
                context.model,
                await telemetry.hasCost(context.model).catch(() => false),
              )
            : undefined;
        let promptStarted = false;
        let promptFinished = false;
        try {
          if (controller.signal.aborted) throw new Error("Task stopped");
          if (baseline)
            await context?.recordUsageBaseline?.(baseline).catch(() => {});
          if (controller.signal.aborted) throw new Error("Task stopped");
          promptStarted = true;
          const reason = await ready.engine.client.prompt(
            ready.session,
            withEnvironmentNotes(prompt),
          );
          promptFinished = reason !== "cancelled";
          return reason;
        } finally {
          // End tool access as soon as the prompt ends, before engine exit grace.
          controller.abort();
          try {
            await turn.bridge?.close();
            await shutdown(turn, ready.engine);
          } finally {
            if (baseline && promptStarted && telemetry)
              await context
                ?.recordUsage?.(
                  await telemetry.usage.finish(baseline, !promptFinished),
                )
                .catch(() => {});
          }
        }
      } finally {
        controller.abort();
        try {
          await turn.bridge?.close();
        } finally {
          turn.bridge = undefined;
          if (turns.get(key) === turn) turns.delete(key);
          finishTurn();
        }
      }
    },
    async stop(hostTaskId) {
      const selected =
        hostTaskId === undefined
          ? [...turns.values()]
          : [turns.get(hostTaskId)].filter((turn) => !!turn);
      await Promise.all(selected.map(stopTurn));
    },
  };
}
