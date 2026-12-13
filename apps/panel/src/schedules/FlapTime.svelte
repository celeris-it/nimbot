<script lang="ts">
  let {
    time,
    delay = 0,
    highlight = false,
    size = "regular",
  }: {
    /** Characters to show, one tile each; ":" renders as a separator. */
    time: string;
    /** Stagger offset in ms for the flip-in animation. */
    delay?: number;
    highlight?: boolean;
    size?: "regular" | "large";
  } = $props();
</script>

<span
  data-ui="flaps"
  data-highlight={highlight}
  data-size={size}
  aria-hidden="true"
>
  {#each time as char, index (`${time}-${index}`)}<span
      data-flap
      data-colon={char === ":"}
      style:--flap-delay={`${delay + index * 60}ms`}>{char}</span
    >{/each}
</span>

<style>
  /* Split-flap tiles in the Nimbot theme colours, for dark and light. */
  [data-ui="flaps"] {
    --flap-top: color-mix(
      in srgb,
      var(--color-base-300) 70%,
      var(--color-base-100)
    );
    --flap-bottom: var(--color-base-200);
    --flap-hinge: color-mix(
      in srgb,
      var(--color-base-content) 22%,
      transparent
    );
    --flap-width: 1.5rem;
    --flap-height: 2rem;
    --flap-font: 1.2rem;
    display: inline-flex;
    gap: 3px;
    perspective: 400px;
  }
  [data-size="large"] {
    --flap-width: 2.2rem;
    --flap-height: 3rem;
    --flap-font: 1.8rem;
    gap: 4px;
  }
  [data-flap] {
    position: relative;
    display: grid;
    place-items: center;
    inline-size: var(--flap-width);
    block-size: var(--flap-height);
    border-radius: 5px;
    background: linear-gradient(
      var(--flap-top) 0 49%,
      var(--flap-bottom) 51% 100%
    );
    box-shadow:
      inset 0 0 0 1px color-mix(in srgb, var(--color-base-300) 80%, transparent),
      0 2px 0 color-mix(in srgb, var(--color-base-content) 10%, transparent);
    color: var(--color-base-content);
    font-family: ui-monospace, "SFMono-Regular", Menlo, monospace;
    font-size: var(--flap-font);
    font-weight: 700;
    line-height: 1;
    font-variant-numeric: tabular-nums;
    animation: flap 0.5s cubic-bezier(0.3, 1.4, 0.6, 1) both;
    animation-delay: var(--flap-delay, 0ms);
  }
  [data-flap]::after {
    content: "";
    position: absolute;
    inset-inline: 0;
    inset-block-start: 50%;
    block-size: 1px;
    background: var(--flap-hinge);
  }
  [data-flap][data-colon="true"] {
    inline-size: calc(var(--flap-width) / 3);
    background: none;
    box-shadow: none;
    color: var(--color-muted);
  }
  [data-flap][data-colon="true"]::after {
    display: none;
  }
  [data-highlight="true"] [data-flap]:not([data-colon="true"]) {
    color: var(--color-primary);
  }
  @container (width < 420px) {
    [data-size="regular"] {
      --flap-width: 1.2rem;
      --flap-height: 1.7rem;
      --flap-font: 1rem;
    }
  }
  @keyframes flap {
    0% {
      transform: rotateX(-90deg);
    }
    60% {
      transform: rotateX(12deg);
    }
    100% {
      transform: rotateX(0);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    [data-flap] {
      animation: none;
    }
  }
</style>
