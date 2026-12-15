import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import {
  localProviders,
  type LocalConnection,
  type LocalProviderId,
} from "./provider-contracts.js";

export const localId = z.enum(localProviders.map((p) => p.id));
const modelId = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\s\p{Cc}{}]+$/u)
  .refine((id) => !Object.hasOwn(Object.prototype, id) && id !== "prototype");
export const localForm = z.strictObject({
  url: z
    .string()
    .trim()
    .max(2048)
    .refine((value) => {
      if (!URL.canParse(value) || /[{}?#\\]/.test(value)) return false;
      const url = new URL(value);
      return (
        ["http:", "https:"].includes(url.protocol) &&
        !url.username &&
        !url.password &&
        /\/v1\/?$/.test(url.pathname)
      );
    })
    .transform((value) => new URL(value).href.replace(/\/$/, "")),
  key: z
    .string()
    .max(4096)
    .regex(/^[\x21-\x7e]*$/)
    .refine((key) => !/[{}]/.test(key))
    .default(""),
  manual: z.union([modelId, z.literal("")]).default(""),
});
type Input = z.infer<typeof localForm>;
type Saved = Input & { models: string[] };
type Connections = Partial<Record<LocalProviderId, Saved | null>>;

async function discover(id: LocalProviderId, input: Input) {
  const root = input.url.slice(0, -3);
  const signal = AbortSignal.timeout(8000);
  const get = (url: string) =>
    fetch(url, {
      signal,
      redirect: "error",
      headers: input.key ? { Authorization: "Bearer " + input.key } : {},
    });
  if (id === "vllm") {
    const health = await get(root + "/health");
    await health.body?.cancel();
    if (!health.ok) throw new Error("Unhealthy runtime");
  }
  const response = await get(
    id === "ollama"
      ? root + "/api/tags"
      : id === "lmstudio"
        ? root + "/api/v1/models"
        : input.url + "/models",
  );
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    if (
      id === "local" &&
      input.manual &&
      [404, 405].includes(response.status)
    ) {
      const model = await get(
        input.url + "/models/" + encodeURIComponent(input.manual),
      );
      await model.body?.cancel();
      if (model.ok) return [input.manual];
    }
    throw new Error("Model discovery failed");
  }
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > 2 ** 20) throw new Error("Catalog too large");
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString());
  const rows = z
    .array(
      z.object({
        name: z.string().optional(),
        model: z.string().optional(),
        key: z.string().optional(),
        id: z.string().optional(),
        type: z.string().optional(),
      }),
    )
    .parse(id === "ollama" || id === "lmstudio" ? data.models : data.data);
  const names = rows
    .filter((row) => id !== "lmstudio" || row.type === "llm")
    .map((row) =>
      id === "ollama"
        ? (row.name ?? row.model)
        : id === "lmstudio"
          ? row.key
          : row.id,
    );
  const models = [
    ...new Set(
      names.filter((name): name is string => modelId.safeParse(name).success),
    ),
  ];
  if (id === "local" && input.manual) {
    if (!models.includes(input.manual)) throw new Error("Unknown model ID");
    return [input.manual];
  }
  // OpenCode receives the custom catalog in a single environment variable.
  if (id === "local" && Buffer.byteLength(JSON.stringify(models)) > 32000)
    throw new Error("Select a single model");
  if (!models.length || models.length > 1000)
    throw new Error("Invalid model inventory");
  return models;
}

export function createLocalProviders(directory: string, changed: () => void) {
  const file = resolve(directory, "local-providers.json");
  function read(): Connections {
    try {
      return JSON.parse(readFileSync(file, "utf8")).connections;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
  }
  function write(id: LocalProviderId, value: Saved | null) {
    const revision = randomUUID();
    const temporary = file + "." + revision;
    try {
      writeFileSync(
        temporary,
        JSON.stringify({ revision, connections: { ...read(), [id]: value } }),
        { mode: 0o600, flag: "wx" },
      );
      renameSync(temporary, file);
    } finally {
      rmSync(temporary, { force: true });
    }
    changed();
  }
  return {
    list(): LocalConnection[] {
      const saved = read();
      return localProviders.flatMap(({ id }) => {
        const entry = saved[id];
        return entry
          ? [
              {
                id,
                url: entry.url,
                manual: entry.manual,
                models: entry.models,
                hasKey: !!entry.key,
              },
            ]
          : [];
      });
    },
    async connect(id: LocalProviderId, input: Input, save: boolean) {
      const previous = read()[id];
      if (!input.key && previous?.url === input.url)
        input = { ...input, key: previous.key };
      const models = await discover(id, input);
      if (save) {
        if (JSON.stringify(previous) !== JSON.stringify(read()[id]))
          throw new Error("Connection changed");
        write(id, { ...input, models });
      }
      return models;
    },
    remove(id: LocalProviderId) {
      write(id, null);
    },
  };
}
