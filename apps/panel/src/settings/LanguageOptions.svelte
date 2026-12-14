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
    <label
      class="choice-card language-option"
      data-shape="pill"
      lang={option.lang}
    >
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
    display: inline-flex;
    align-items: center;
    min-block-size: 40px;
    padding-inline: 16px;
  }
</style>
