<script lang="ts">
  import type { Snippet } from "svelte";
  import { Icon, type IconName } from "../components/index.js";

  let {
    icon,
    headingId,
    span,
    tone,
    class: className,
    descriptionId,
    named = true,
    title,
    description,
    children,
  }: {
    icon: IconName;
    headingId: string;
    span: "wide" | "narrow" | "half" | "full";
    tone?: "danger" | "warning";
    class?: string;
    descriptionId?: string;
    /** Tiles whose title labels a field stay unnamed so the label names only the field. */
    named?: boolean;
    title: Snippet;
    description?: Snippet;
    children?: Snippet;
  } = $props();
</script>

<section
  class={["card settings-tile", className]}
  data-span={span}
  data-tone={tone}
  aria-labelledby={named ? headingId : undefined}
>
  <header class="settings-tile-head">
    <span class="settings-tile-icon"><Icon name={icon} size={20} /></span>
    <div>
      <h2 id={headingId} tabindex="-1" class="section-title">
        {@render title()}
      </h2>
      {#if description}<p id={descriptionId}>{@render description()}</p>{/if}
    </div>
  </header>
  {@render children?.()}
</section>
