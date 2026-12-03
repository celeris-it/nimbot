<script lang="ts">
  import { renderMarkdown } from "./markdown.js";

  let { text }: { text: string } = $props();
</script>

<div
  class="min-w-0 whitespace-normal [overflow-wrap:anywhere]"
  use:renderMarkdown={text}
></div>

<style>
  div :global(p),
  div :global(ul),
  div :global(ol),
  div :global(blockquote),
  div :global(pre),
  div :global(table),
  div :global(hr) {
    margin-block: 0.65em;
  }
  div :global(ul) {
    list-style: disc;
    padding-inline-start: 1.5em;
  }
  div :global(ol) {
    list-style: decimal;
    padding-inline-start: 1.5em;
  }
  div :global(li + li) {
    margin-block-start: 0.25em;
  }
  div :global(blockquote) {
    border-inline-start: 3px solid var(--color-base-content);
    padding-inline-start: 0.75em;
  }
  div :global(h1),
  div :global(h2),
  div :global(h3),
  div :global(h4),
  div :global(h5),
  div :global(h6) {
    font-weight: 700;
    margin-block: 0.75em 0.35em;
    line-height: 1.3;
  }
  div :global(h1) {
    font-size: 1.4em;
  }
  div :global(h2) {
    font-size: 1.25em;
  }
  div :global(h3) {
    font-size: 1.1em;
  }
  div :global(code) {
    font-family: var(--font-mono);
    background: var(--color-base-200);
    border-radius: 0.2em;
    padding: 0.1em 0.25em;
  }
  div :global(pre) {
    max-width: 100%;
    overflow-x: auto;
    white-space: pre;
    overflow-wrap: normal;
    background: var(--color-base-200);
    border-radius: 0.4em;
    padding: 0.75em;
  }
  div :global(pre code) {
    padding: 0;
  }
  div :global(table) {
    border-collapse: collapse;
    width: max-content;
    min-width: 100%;
  }
  div :global(th),
  div :global(td) {
    border: 1px solid var(--color-base-content);
    padding: 0.35em 0.6em;
    text-align: start;
  }
  div :global(th) {
    font-weight: 700;
  }
  div :global(hr) {
    border-color: var(--color-base-content);
  }
  div :global(> :first-child) {
    margin-block-start: 0;
  }
  div :global(> :last-child) {
    margin-block-end: 0;
  }
</style>
