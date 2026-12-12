<script lang="ts">
  import {
    languagePreference,
    messages,
    saveLanguage,
    type LanguagePreference,
  } from "../i18n/language.js";

  let { labelledBy, describedBy }: { labelledBy: string; describedBy: string } =
    $props();

  const options: {
    value: LanguagePreference;
    label: () => string;
    lang?: string;
  }[] = [
    { value: "browser", label: () => $messages("Browser default") },
    { value: "en", label: () => "English", lang: "en" },
    { value: "es", label: () => "Español", lang: "es" },
  ];
</script>

<div
  class="language-options"
  role="radiogroup"
  aria-labelledby={labelledBy}
  aria-describedby={describedBy}
>
  {#each options as option (option.value)}
    <label class="language-option" lang={option.lang}>
      <input
        type="radio"
        name="panel-language"
        id={option.value === $languagePreference ? "panel-language" : undefined}
        value={option.value}
        checked={option.value === $languagePreference}
        onchange={() => saveLanguage(option.value)}
      />
      {option.label()}
    </label>
  {/each}
</div>

<style>
  .language-options {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .language-option {
    position: relative;
    display: inline-flex;
    align-items: center;
    min-block-size: 40px;
    padding-inline: 16px;
    border: 1px solid var(--color-base-300);
    border-radius: 999px;
    background: var(--color-field);
    font-size: 0.875rem;
    font-weight: 500;
    cursor: pointer;
  }
  .language-option:hover {
    border-color: var(--color-field-border);
  }
  .language-option:has(input:checked) {
    border-color: var(--color-primary);
    background: var(--color-primary);
    color: var(--color-primary-content);
  }
  .language-option:has(input:focus-visible) {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }
  input {
    position: absolute;
    inset: 0;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }
</style>
