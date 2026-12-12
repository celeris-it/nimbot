export const unreadStorageKey = "nimbot.chat.read.v1";

export interface ChatReadState {
  since: number;
  read: string[];
}

export function parseReadState(
  value: string | null,
): ChatReadState | undefined {
  try {
    const state: unknown = JSON.parse(value ?? "null");
    if (!state || typeof state !== "object") return;
    const { since, read } = state as ChatReadState;
    if (
      !Number.isSafeInteger(since) ||
      since <= 0 ||
      !Array.isArray(read) ||
      !read.every((id) => typeof id === "string")
    )
      return;
    return { since, read };
  } catch {
    return;
  }
}

export function mergeReadState(
  a: ChatReadState,
  b: ChatReadState,
): ChatReadState {
  return {
    since: Math.min(a.since, b.since),
    read: [...new Set([...a.read, ...b.read])].sort(),
  };
}

export function badgeCount(count: number): string {
  return count > 99 ? "99+" : String(count);
}
