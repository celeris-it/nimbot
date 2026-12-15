import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

const document = z.object({
  revision: z.uuid(),
  connections: z.partialRecord(
    z.enum(["ollama", "lmstudio", "vllm", "local"]),
    z
      .object({
        url: z.string(),
        key: z.string(),
        models: z.array(z.string()),
      })
      .nullable(),
  ),
});

export function localConfiguration() {
  const directory = process.env.NIMBOT_SHARED_ENGINE_DIR;
  if (!directory) return;
  try {
    const raw = readFileSync(
      resolve(directory, "local-providers.json"),
      "utf8",
    );
    const result = document.safeParse(JSON.parse(raw));
    if (result.success) return result.data;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
  }
  throw new Error("Invalid local provider configuration");
}

export function localOpenCodeProviders(
  connections: z.infer<typeof document>["connections"],
) {
  return Object.fromEntries(
    Object.entries(connections).flatMap(([id, entry]) => {
      if (!entry) return [];
      const settings = {
        baseURL: entry.url,
        ...(entry.key ? { apiKey: entry.key } : {}),
      };
      if (id !== "local") return [[id, { settings }]];
      return [
        [
          id,
          {
            name: "OpenAI Compatible",
            package: "@opencode/ai/providers/openai-compatible",
            settings,
            models: Object.fromEntries(
              entry.models.map((name) => [name, { name }]),
            ),
          },
        ],
      ];
    }),
  );
}

export function isLocalProvider(id: string) {
  return ["ollama", "lmstudio", "vllm", "local"].includes(id);
}
