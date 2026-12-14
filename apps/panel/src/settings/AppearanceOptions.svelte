<script lang="ts">
  import type { Appearance } from "../appearance.js";
  import { messages, type MessageKey } from "../i18n/language.js";

  let {
    value,
    labelledBy,
    describedBy,
    onchange,
  }: {
    value: Appearance;
    labelledBy: string;
    describedBy: string;
    onchange: (value: Appearance) => void;
  } = $props();

  const options: { value: Appearance; label: MessageKey }[] = [
    { value: "system", label: "System" },
    { value: "light", label: "Light" },
    { value: "dark", label: "Dark" },
  ];
</script>

<div
  class="appearance-options"
  role="radiogroup"
  aria-labelledby={labelledBy}
  aria-describedby={describedBy}
>
  {#each options as option (option.value)}
    <label class="choice-card appearance-option">
      <input
        type="radio"
        name="panel-appearance"
        id={option.value === value ? "panel-appearance" : undefined}
        value={option.value}
        checked={option.value === value}
        onchange={() => onchange(option.value)}
      />
      <span class="appearance-preview" data-preview={option.value}>
        <span></span><span></span>
      </span>
      {$messages(option.label)}
    </label>
  {/each}
</div>

<style>
  .appearance-options {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 12px;
  }
  .appearance-option {
    display: grid;
    gap: 8px;
    padding: 8px;
  }
  .appearance-preview {
    display: grid;
    grid-template-columns: 28% 1fr;
    block-size: 64px;
    overflow: hidden;
    border: 1px solid var(--color-base-300);
    border-radius: 10px;
  }
  [data-preview="light"] > :first-child {
    background: #f1f4f9;
  }
  [data-preview="light"] > :last-child {
    background: #fff;
  }
  [data-preview="dark"] > :first-child {
    background: #10131a;
  }
  [data-preview="dark"] > :last-child {
    background: #303744;
  }
  [data-preview="system"] {
    grid-template-columns: 1fr;
    background: linear-gradient(135deg, #f1f4f9 50%, #303744 50%);
  }
  [data-preview="system"] > span {
    display: none;
  }
</style>
