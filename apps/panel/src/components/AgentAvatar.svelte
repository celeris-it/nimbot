<script lang="ts">
  const hues = 5;

  let {
    agentId,
    name,
    small = false,
    tile = false,
  }: {
    agentId: string;
    name: string;
    small?: boolean;
    tile?: boolean;
  } = $props();
  let loaded = $state(false);
  let failed = $state(false);
  let initials = $derived(
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((word) => Array.from(word)[0] ?? "")
      .join("")
      .toUpperCase() || "A",
  );
  let hue = $derived(
    Array.from(agentId).reduce((sum, char) => sum + char.codePointAt(0)!, 0) %
      hues,
  );
</script>

<span
  class="agent-avatar"
  data-small={small}
  data-tile={tile || undefined}
  data-hue={tile ? hue : undefined}
  aria-hidden="true"
>
  {#if !loaded}<span>{initials}</span>{/if}
  {#if !failed}
    <img
      src={`/api/agents/${encodeURIComponent(agentId)}/avatar`}
      alt=""
      class="size-full object-cover"
      hidden={!loaded}
      onload={() => (loaded = true)}
      onerror={() => {
        loaded = false;
        failed = true;
      }}
    />
  {/if}
</span>
