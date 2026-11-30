<script lang="ts">
  import type { McpRuntimeStatus } from "../../server/src/mcp/mcp-sessions.js";
  import { StatusBadge } from "./components/index.js";
  import { messages, formattingLocale } from "./i18n/language.js";
  let {
    status,
    detail = false,
  }: { status: McpRuntimeStatus; detail?: boolean } = $props();
  const labels = {
    disabled: "MCP stopped",
    starting: "MCP starting",
    ready: "MCP ready",
    retrying: "MCP retrying",
    failed: "MCP failed",
  } as const;
</script>

<div class="grid min-w-0 gap-2" role="status">
  <StatusBadge
    label={$messages(labels[status.state])}
    tone={status.state === "ready"
      ? "good"
      : status.state === "failed"
        ? "danger"
        : status.state === "disabled"
          ? "neutral"
          : "warning"}
  />
  {#if detail}
    {#if status.retryAt}
      <p class="text-muted">
        {$messages(
          "Next MCP retry: {0}",
          new Date(status.retryAt).toLocaleTimeString($formattingLocale),
        )}
      </p>
    {/if}
    {#if status.state === "failed"}
      <p>{$messages("Test the connection to retry startup.")}</p>
    {/if}
    {#if status.diagnostic}
      <p class="text-muted [overflow-wrap:anywhere]">
        {status.diagnostic.message}
      </p>
    {/if}
  {/if}
</div>
