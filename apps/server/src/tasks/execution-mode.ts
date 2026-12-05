export type ExecutionMode = "plan" | "build";

export function modeCommand(text: string) {
  const match = /^\/(plan|build)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/.exec(
    text.trim(),
  );
  return match
    ? { mode: match[1] as ExecutionMode, prompt: match[2]?.trim() ?? "" }
    : undefined;
}

export const modeConfirmations = {
  plan: "Plan mode enabled. New chat tasks will use Plan.",
  build: "Build mode enabled. New chat tasks will use Build.",
} as const;
