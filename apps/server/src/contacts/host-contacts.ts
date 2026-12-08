import type { AgentHostConfig } from "../host/agent-host.js";

/** Asks an agent's Host to delete a contact's tasks and engine conversation. */
export function createHostContacts(
  resolve: (id: string) => Promise<AgentHostConfig>,
  request: typeof fetch = fetch,
) {
  return {
    async forget(
      agentId: string,
      contactId: string,
    ): Promise<"deleted" | "busy" | "unavailable"> {
      try {
        const host = await resolve(agentId);
        const response = await request(
          `${host.url}/contacts/${encodeURIComponent(contactId)}/delete`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${host.token}` },
            signal: AbortSignal.timeout(15_000),
            redirect: "error",
          },
        );
        await response.body?.cancel();
        return response.ok
          ? "deleted"
          : response.status === 409
            ? "busy"
            : "unavailable";
      } catch {
        return "unavailable";
      }
    },
  };
}
