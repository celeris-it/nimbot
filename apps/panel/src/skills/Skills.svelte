<script lang="ts">
  import { onMount } from "svelte";
  import { ActionButton, Icon } from "../components/index.js";
  import { formattingLocale, messages } from "../i18n/language.js";
  import { SkillsController } from "./skills-controller.svelte.js";

  let {
    agentId,
    expireSession,
  }: { agentId?: string; expireSession: () => void } = $props();
  const ctl = new SkillsController(
    () => agentId,
    () => expireSession(),
  );
  onMount(() => ctl.start());
  const error = $derived(ctl.errorText($messages));
  const jobError = $derived(
    ctl.job?.error ? ctl.diagnostic($messages, ctl.job.error) : "",
  );
  let importTab = $state<"repository" | "zip">("repository");
  function pick(tab: "repository" | "zip", field: string) {
    importTab = tab;
    document.getElementById(field)?.focus();
  }

  /** Stable 0–4 index so each skill keeps its agent hue. */
  function hue(id: string) {
    let hash = 0;
    for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    return hash % 5;
  }
  function monogram(id: string) {
    const parts = id.split("-").filter(Boolean);
    return (
      parts.length > 1 ? parts[0]![0]! + parts[1]![0]! : id.slice(0, 2)
    ).toUpperCase();
  }
  function size(bytes: number) {
    const [value, unit] =
      bytes >= 1024 ** 2
        ? [bytes / 1024 ** 2, "megabyte"]
        : bytes >= 1024
          ? [bytes / 1024, "kilobyte"]
          : [bytes, "byte"];
    return new Intl.NumberFormat($formattingLocale, {
      style: "unit",
      unit,
      unitDisplay: "short",
      maximumFractionDigits: 1,
    }).format(value);
  }
</script>

<div data-ui="catalog">
  <header data-ui="catalog-head">
    <div>
      <h1 tabindex="-1" bind:this={ctl.heading}>{$messages("Skills")}</h1>
      <p data-ui="catalog-lead">
        {ctl.agentId
          ? $messages(
              "This agent uses shared skills and its own skills. Its own definition takes precedence when identifiers match.",
            )
          : $messages(
              "Shared skills are available to every agent. Skills are loaded when needed, starting with the next task.",
            )}
      </p>
    </div>
    <ActionButton
      disabled={ctl.busy}
      onclick={() => ctl.refresh()}
      icon="refresh"
      iconOnly
      aria-label={$messages("Refresh")}
      title={$messages("Refresh")}
    />
  </header>

  <section data-ui="hero" aria-labelledby="skills-add">
    <h2 id="skills-add" class="sr-only">{$messages("Create skill")}</h2>
    <button
      type="button"
      data-ui="hero-choice"
      aria-labelledby="skills-create-label"
      aria-describedby="skills-create-help"
      data-active={ctl.mode === "create"}
      disabled={ctl.busy || ctl.preparing}
      onclick={() => ctl.showCreate()}
    >
      <span data-ui="hero-icon"><Icon name="plus" size={20} /></span>
      <span data-ui="hero-text">
        <strong id="skills-create-label">{$messages("Create skill")}</strong>
        <small id="skills-create-help"
          >{$messages(
            "A skill contains SKILL.md and optional scripts, templates and references. It uses the installation’s existing tool approvals and trust model.",
          )}</small
        >
      </span>
    </button>
    <button
      type="button"
      data-ui="hero-choice"
      aria-labelledby="skills-import-label"
      aria-describedby="skills-import-help"
      data-active={ctl.mode === "import"}
      disabled={ctl.busy || ctl.preparing}
      onclick={() => ctl.showImport()}
    >
      <span data-ui="hero-icon"><Icon name="archive" size={20} /></span>
      <span data-ui="hero-text">
        <strong id="skills-import-label">{$messages("Import skills")}</strong>
        <small id="skills-import-help"
          >{$messages(
            "For example vercel-labs/agent-skills. Nimbot prepares the available skills before you choose what to install.",
          )}</small
        >
      </span>
    </button>
  </section>

  {#if error}<p
      id="skills-error"
      role="alert"
      tabindex="-1"
      data-ui="catalog-alert"
    >
      {error}
    </p>{/if}
  <p role="status" data-ui="catalog-status">{ctl.statusText($messages)}</p>

  {#if ctl.mode === "create"}
    <form
      class="card"
      data-ui="catalog-panel"
      action={ctl.endpoint}
      method="POST"
      aria-label={$messages("Create skill")}
      onsubmit={(event) => {
        event.preventDefault();
        void ctl.create();
      }}
    >
      <div data-ui="catalog-panel-title">
        <span data-ui="hero-icon"><Icon name="plus" size={18} /></span>
        <h2>{$messages("Create skill")}</h2>
      </div>
      <div data-ui="catalog-field">
        <label for="skill-id">{$messages("Identifier")}</label>
        <input
          id="skill-id"
          name="id"
          class="input w-full font-mono"
          bind:value={ctl.identifier}
          required
          maxlength="64"
          pattern="[a-z0-9]+(-[a-z0-9]+)*"
          autocorrect="off"
          autocapitalize="none"
          spellcheck="false"
          aria-describedby="skill-id-help"
          disabled={ctl.busy}
        />
        <p id="skill-id-help">
          {$messages(
            "Use lowercase letters, numbers and hyphens, for example prepare-report.",
          )}
        </p>
      </div>
      <div data-ui="catalog-field">
        <label for="skill-markdown">SKILL.md</label>
        <textarea
          id="skill-markdown"
          name="markdown"
          class="textarea w-full font-mono"
          rows="12"
          bind:value={ctl.markdown}
          required
          disabled={ctl.busy}
          spellcheck="false"></textarea>
      </div>
      <div data-ui="catalog-actions">
        <ActionButton variant="primary" type="submit" disabled={ctl.busy}
          >{$messages("Create skill")}</ActionButton
        >
        <ActionButton disabled={ctl.busy} onclick={() => ctl.showList()}
          >{$messages("Cancel")}</ActionButton
        >
      </div>
    </form>
  {:else if ctl.mode === "import"}
    <section
      class="card"
      data-ui="catalog-panel"
      aria-label={$messages("Import skills")}
    >
      <div data-ui="catalog-panel-title">
        <span data-ui="hero-icon"><Icon name="archive" size={18} /></span>
        <h2>{$messages("Import skills")}</h2>
      </div>
      <p data-ui="catalog-note">
        {$messages(
          "Uploads: 10 MiB compressed, 25 MiB extracted and 1000 files. Existing skills are replaced only after confirmation.",
        )}
      </p>
      <div
        data-ui="segmented"
        role="group"
        aria-label={$messages("Import skills")}
      >
        <button
          type="button"
          aria-pressed={importTab === "repository"}
          onclick={() => pick("repository", "skill-source")}
          ><Icon name="link" size={16} />{$messages(
            "Install from repository",
          )}</button
        >
        <button
          type="button"
          aria-pressed={importTab === "zip"}
          onclick={() => pick("zip", "skill-zip")}
          ><Icon name="archive" size={16} />{$messages("Upload ZIP")}</button
        >
      </div>
      <form
        data-ui="import-form"
        data-active={importTab === "repository"}
        action={`${ctl.endpoint}/imports`}
        method="POST"
        aria-label={$messages("Install from repository")}
        onsubmit={(event) => {
          event.preventDefault();
          void ctl.prepareRepository();
        }}
      >
        <div data-ui="catalog-field">
          <label for="skill-source"
            >{$messages("Repository or HTTPS URL")}</label
          >
          <input
            id="skill-source"
            name="source"
            class="input w-full font-mono"
            bind:value={ctl.source}
            required
            maxlength="2048"
            autocorrect="off"
            autocapitalize="none"
            spellcheck="false"
            aria-describedby="skill-source-help"
            disabled={ctl.busy || ctl.preparing}
          />
          <p id="skill-source-help">
            {$messages(
              "For example vercel-labs/agent-skills. Nimbot prepares the available skills before you choose what to install.",
            )}
          </p>
        </div>
        <ActionButton
          variant="primary"
          type="submit"
          disabled={ctl.busy || ctl.preparing}
          >{$messages("Prepare repository")}</ActionButton
        >
      </form>
      <form
        data-ui="import-form"
        data-active={importTab === "zip"}
        action={`${ctl.endpoint}/imports`}
        method="POST"
        aria-label={$messages("Upload ZIP")}
        onsubmit={(event) => {
          event.preventDefault();
          void ctl.prepareZip();
        }}
      >
        <div data-ui="dropzone">
          <Icon name="archive" size={26} />
          <label for="skill-zip">{$messages("ZIP file")}</label>
          <input
            id="skill-zip"
            name="zip"
            type="file"
            class="file-input w-full"
            accept=".zip,application/zip"
            required
            bind:files={ctl.zipFiles}
            disabled={ctl.busy || ctl.preparing}
          />
        </div>
        <ActionButton
          variant="primary"
          type="submit"
          disabled={ctl.busy || ctl.preparing}
          >{$messages("Prepare ZIP")}</ActionButton
        >
      </form>
      {#if ctl.preparing}<p role="status" data-ui="preparing">
          <span data-ui="spinner" aria-hidden="true"></span>
          {$messages("Preparing skills… This can take up to five minutes.")}
        </p>{/if}
      {#if jobError}<p role="alert" data-ui="catalog-alert">{jobError}</p>{/if}
      {#if ctl.job?.status === "ready"}
        {@const job = ctl.job}
        <form
          action={`${ctl.endpoint}/imports/${job.id}/install`}
          method="POST"
          aria-label={$messages("Select skills")}
          onsubmit={(event) => {
            event.preventDefault();
            void ctl.install();
          }}
        >
          <fieldset disabled={ctl.busy} data-ui="pick-list">
            <legend>{$messages("Select skills")}</legend>
            {#each job.skills as skill (skill.id)}
              <label
                data-ui="pick"
                data-conflict={job.conflicts.includes(skill.id)}
              >
                <input
                  type="checkbox"
                  class="checkbox checkbox-primary checkbox-sm"
                  name="skills"
                  value={skill.id}
                  bind:group={ctl.selected}
                />
                <span
                  data-ui="monogram"
                  data-size="small"
                  style:--hue={`var(--agent-hue-${hue(skill.id)})`}
                  aria-hidden="true">{monogram(skill.id)}</span
                >
                <span data-ui="pick-text">
                  <strong>{skill.name}</strong>
                  <code>{skill.id}</code>
                  <span>{skill.description}</span>
                  {#if job.conflicts.includes(skill.id)}<span
                      data-ui="catalog-badge"
                      data-tone="warning"
                      >{$messages("Will replace an existing skill")}</span
                    >{/if}
                </span>
              </label>
            {/each}
          </fieldset>
          <ActionButton
            variant="primary"
            type="submit"
            disabled={ctl.busy || ctl.selected.length === 0}
            >{$messages("Install selected skills")}</ActionButton
          >
        </form>
      {/if}
      <div data-ui="catalog-actions">
        <ActionButton
          disabled={ctl.busy || ctl.preparing}
          onclick={() => ctl.showList()}
          ><Icon name="arrow" size={16} />{$messages(
            "Back to skills",
          )}</ActionButton
        >
      </div>
    </section>
  {/if}

  {#if ctl.detail && ctl.mode === "list"}
    {@const detail = ctl.detail}
    <section
      class="card"
      data-ui="detail"
      aria-label={detail.name}
      aria-busy={ctl.busy}
      style:--hue={`var(--agent-hue-${hue(detail.id)})`}
    >
      <header data-ui="detail-head">
        <span data-ui="monogram" data-size="large" aria-hidden="true"
          >{monogram(detail.id)}</span
        >
        <div data-ui="detail-title">
          <h2>{detail.name}</h2>
          <code>{detail.id}</code>
          <p>{detail.description}</p>
        </div>
        <ActionButton
          disabled={ctl.busy}
          onclick={() => ctl.closeDetail()}
          icon="close"
          iconOnly
          aria-label={$messages("Close")}
          title={$messages("Close")}
        />
      </header>
      {#if detail.error}<p role="alert" data-ui="catalog-alert">
          {ctl.diagnostic($messages, detail.error)}
        </p>{/if}
      {#if ctl.shared}<p data-ui="note">
          <Icon name="info" size={16} />{$messages(
            "Shared skill. Create an agent copy to customize it.",
          )}
        </p>{/if}
      <div data-ui="catalog-actions">
        {#if ctl.shared}
          <ActionButton
            variant="primary"
            disabled={ctl.busy}
            onclick={() => ctl.copyToAgent()}
            >{$messages("Create agent copy")}</ActionButton
          >
        {:else}
          <ActionButton
            variant="danger"
            disabled={ctl.busy}
            onclick={() => ctl.removeSkill(detail)}
            ><Icon name="trash" size={16} />{$messages(
              "Remove skill",
            )}</ActionButton
          >
        {/if}
      </div>

      <ul data-ui="files">
        {#each detail.files as file (file.path)}
          <li data-open={ctl.fileLoaded && ctl.filePath === file.path}>
            <Icon name="notebook" size={16} />
            <button
              type="button"
              data-ui="file-name"
              disabled={ctl.busy}
              onclick={() => ctl.openFile(file.path)}>{file.path}</button
            >
            <span data-ui="file-size">{size(file.size)}</span>
            <span data-ui="file-actions">
              <ActionButton
                variant="ghost"
                href={ctl.downloadUrl(file.path)}
                download={file.path.split("/").at(-1)}
                >{$messages("Download")}</ActionButton
              >
              {#if !ctl.shared && file.path !== "SKILL.md"}
                <ActionButton
                  variant="ghost"
                  disabled={ctl.busy}
                  aria-label={$messages("Remove file {0}", file.path)}
                  onclick={() => ctl.removeFile(file.path)}
                  >{$messages("Remove")}</ActionButton
                >
              {/if}
            </span>
          </li>
        {/each}
      </ul>

      {#if ctl.fileLoaded}
        <div data-ui="editor">
          <h3>{ctl.filePath}</h3>
          {#if ctl.binary}<p data-ui="note">
              <Icon name="info" size={16} />{$messages(
                "This file is binary. Download it to view its contents.",
              )}
            </p>
          {:else}
            <form
              action={ctl.fileUrl()}
              method="POST"
              aria-label={$messages("Edit skill file")}
              onsubmit={(event) => {
                event.preventDefault();
                void ctl.saveFile();
              }}
            >
              <label for="skill-text">{$messages("File content")}</label>
              <textarea
                id="skill-text"
                name="content"
                class="textarea w-full font-mono"
                rows="16"
                bind:value={ctl.text}
                readonly={ctl.shared}
                disabled={ctl.busy}
                spellcheck="false"></textarea>
              {#if !ctl.shared}<ActionButton
                  variant="primary"
                  type="submit"
                  disabled={ctl.busy}>{$messages("Save file")}</ActionButton
                >{/if}
            </form>
          {/if}
          <ActionButton
            id="skill-download"
            href={ctl.downloadUrl()}
            download={ctl.filePath.split("/").at(-1)}
            >{$messages("Download")}</ActionButton
          >
        </div>
      {/if}

      {#if !ctl.shared}
        <form
          data-ui="dropzone"
          action={ctl.fileUrl()}
          method="POST"
          aria-label={$messages("Upload skill file")}
          onsubmit={(event) => {
            event.preventDefault();
            void ctl.uploadFile();
          }}
        >
          <Icon name="attach" size={20} />
          <div data-ui="upload-fields">
            <div data-ui="catalog-field">
              <label for="skill-file-path"
                >{$messages("Relative file path")}</label
              >
              <input
                id="skill-file-path"
                name="path"
                class="input w-full font-mono"
                bind:value={ctl.uploadPath}
                required
                disabled={ctl.busy}
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
                aria-describedby="skill-path-help"
              />
            </div>
            <div data-ui="catalog-field">
              <label for="skill-file-upload"
                >{$messages("File to upload")}</label
              >
              <input
                id="skill-file-upload"
                name="file"
                type="file"
                class="file-input w-full"
                required
                bind:files={ctl.uploadFiles}
                disabled={ctl.busy}
              />
            </div>
          </div>
          <p id="skill-path-help">
            {$messages(
              "For example scripts/report.py or references/guide.md. Uploads are limited to 10 MiB.",
            )}
          </p>
          <ActionButton type="submit" disabled={ctl.busy}
            >{$messages("Upload file")}</ActionButton
          >
        </form>
      {/if}
    </section>
  {/if}

  {#if ctl.data && ctl.mode === "list"}
    {#each ctl.groups($messages) as group (group.label)}
      <section data-ui="catalog-group" aria-label={group.label}>
        <h2>
          {group.label}
          <span data-ui="catalog-count">{group.skills.length}</span>
        </h2>
        {#if group.skills.length === 0}
          <p data-ui="catalog-empty">{$messages("No skills yet.")}</p>
        {/if}
        <ul data-ui="catalog-grid">
          {#each group.skills as skill (skill.id)}
            <li
              data-ui="catalog-card"
              data-dimmed={skill.overridden ?? false}
              style:--hue={`var(--agent-hue-${hue(skill.id)})`}
            >
              <div data-ui="catalog-card-top">
                <span data-ui="monogram" aria-hidden="true"
                  >{monogram(skill.id)}</span
                >
                <div data-ui="catalog-card-title">
                  <h3>{skill.name}</h3>
                  <code>{skill.id}</code>
                </div>
              </div>
              <p data-ui="catalog-description">{skill.description}</p>
              {#if skill.error || skill.overridden}
                <div data-ui="catalog-badges">
                  {#if skill.error}<span
                      data-ui="catalog-badge"
                      data-tone="error"
                      >{ctl.diagnostic($messages, skill.error)}</span
                    >{/if}
                  {#if skill.overridden}<span
                      data-ui="catalog-badge"
                      data-tone="warning"
                      >{$messages("Replaced by this agent’s own skill")}</span
                    >{/if}
                </div>
              {/if}
              <div data-ui="catalog-card-actions">
                <ActionButton
                  variant="ghost"
                  disabled={ctl.busy}
                  onclick={() => ctl.openSkill(skill, group.inherited)}
                  ><Icon name="eye" size={16} />{$messages(
                    "View files",
                  )}</ActionButton
                >
                {#if !group.inherited}<ActionButton
                    variant="ghost"
                    disabled={ctl.busy}
                    onclick={() => ctl.removeSkill(skill)}
                    icon="trash"
                    iconOnly
                    aria-label={$messages("Remove skill")}
                    title={$messages("Remove skill")}
                  />{/if}
              </div>
            </li>
          {/each}
        </ul>
      </section>
    {/each}
  {/if}
</div>

<style>
  [data-ui="segmented"] button:focus-visible,
  [data-ui="file-name"]:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  /* Import panel. */
  [data-ui="segmented"] {
    display: inline-flex;
    flex-wrap: wrap;
    justify-self: start;
    gap: 4px;
    max-inline-size: 100%;
    padding: 4px;
    border-radius: 999px;
    background: var(--color-base-200);
  }
  [data-ui="segmented"] button {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-block-size: 40px;
    padding: 6px 16px;
    border-radius: 999px;
    color: var(--color-muted);
    font-size: 0.85rem;
    font-weight: 600;
  }
  [data-ui="segmented"] button[aria-pressed="true"] {
    background: var(--color-base-100);
    color: var(--color-base-content);
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.2);
  }
  [data-ui="import-form"] {
    display: grid;
    gap: 12px;
    padding: 16px;
    border: 1px solid var(--color-base-300);
    border-radius: var(--radius-box);
  }
  [data-ui="import-form"][data-active="true"] {
    border-color: var(--color-primary);
  }
  [data-ui="dropzone"] {
    display: grid;
    justify-items: start;
    gap: 12px;
    padding: 20px;
    border: 2px dashed var(--color-field-border);
    border-radius: var(--radius-box);
    background: color-mix(in srgb, var(--color-primary) 4%, transparent);
    color: var(--color-muted);
  }
  [data-ui="dropzone"] label {
    color: var(--color-base-content);
  }
  [data-ui="dropzone"] p {
    max-inline-size: 64ch;
    color: var(--color-muted);
    font-size: 0.8rem;
  }
  [data-ui="upload-fields"] {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
    gap: 12px;
    inline-size: 100%;
  }
  [data-ui="preparing"] {
    display: flex;
    align-items: center;
    gap: 10px;
    color: var(--color-primary);
    font-size: 0.85rem;
  }
  [data-ui="spinner"] {
    inline-size: 16px;
    block-size: 16px;
    border: 2px solid color-mix(in srgb, var(--color-primary) 30%, transparent);
    border-block-start-color: var(--color-primary);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }
  [data-ui="pick-list"] {
    display: grid;
    gap: 8px;
    padding: 0;
    margin-block-end: 12px;
  }
  [data-ui="pick-list"] legend {
    margin-block-end: 8px;
    font-weight: 600;
  }
  [data-ui="pick"] {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 12px 14px;
    border: 1px solid var(--color-base-300);
    border-radius: var(--radius-control);
    background: var(--color-base-200);
    cursor: pointer;
  }
  [data-ui="pick"]:has(input:checked) {
    border-color: var(--color-primary);
    background: color-mix(
      in srgb,
      var(--color-primary) 8%,
      var(--color-base-200)
    );
  }
  [data-ui="pick"] input {
    margin-block-start: 4px;
  }
  [data-ui="pick-text"] {
    display: grid;
    gap: 2px;
    min-inline-size: 0;
    font-size: 0.85rem;
    overflow-wrap: anywhere;
  }
  [data-ui="pick-text"] > span:not([data-ui="catalog-badge"]) {
    color: var(--color-muted);
  }
  [data-ui="monogram"][data-size="small"] {
    inline-size: 32px;
    block-size: 32px;
    border-radius: 9px;
    font-size: 0.75rem;
  }
  [data-ui="monogram"][data-size="large"] {
    inline-size: 72px;
    block-size: 72px;
    border-radius: 20px;
    font-size: 1.5rem;
  }

  /* Detail: expanded skill page. */
  [data-ui="detail"] {
    display: grid;
    gap: 18px;
    border-color: color-mix(in srgb, var(--hue) 40%, var(--color-base-300));
    background:
      linear-gradient(
        180deg,
        color-mix(in srgb, var(--hue) 10%, transparent),
        transparent 140px
      ),
      var(--color-base-100);
  }
  [data-ui="detail-head"] {
    display: flex;
    align-items: flex-start;
    gap: 18px;
  }
  [data-ui="detail-title"] {
    display: grid;
    flex: 1;
    gap: 4px;
    min-inline-size: 0;
  }
  [data-ui="detail-title"] h2 {
    font-size: 1.5rem;
    font-weight: 700;
    overflow-wrap: anywhere;
  }
  [data-ui="detail-title"] p {
    max-inline-size: 70ch;
    color: var(--color-muted);
    overflow-wrap: anywhere;
  }
  [data-ui="note"] {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    color: var(--color-muted);
    font-size: 0.85rem;
  }
  [data-ui="files"] {
    display: grid;
    border: 1px solid var(--color-base-300);
    border-radius: var(--radius-control);
    overflow: hidden;
  }
  [data-ui="files"] li {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto auto;
    align-items: center;
    gap: 12px;
    padding: 6px 8px 6px 14px;
    color: var(--color-muted);
  }
  [data-ui="files"] li + li {
    border-block-start: 1px solid var(--color-base-300);
  }
  [data-ui="files"] li[data-open="true"] {
    background: color-mix(in srgb, var(--color-primary) 8%, transparent);
  }
  [data-ui="file-name"] {
    min-block-size: 44px;
    border-radius: 6px;
    color: var(--color-base-content);
    font-family: ui-monospace, "SFMono-Regular", Menlo, monospace;
    font-size: 0.85rem;
    text-align: start;
    overflow-wrap: anywhere;
    cursor: pointer;
  }
  [data-ui="file-name"]:hover:not(:disabled) {
    color: var(--color-primary);
    text-decoration: underline;
  }
  [data-ui="file-size"] {
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
  }
  [data-ui="file-actions"] {
    display: flex;
    gap: 4px;
  }
  [data-ui="editor"] {
    display: grid;
    gap: 12px;
  }
  [data-ui="editor"] h3 {
    font-family: ui-monospace, "SFMono-Regular", Menlo, monospace;
    font-size: 0.9rem;
    overflow-wrap: anywhere;
  }
  [data-ui="editor"] form {
    display: grid;
    gap: 8px;
  }

  @container (width < 520px) {
    [data-ui="detail-head"] {
      flex-wrap: wrap;
    }
    [data-ui="monogram"][data-size="large"] {
      inline-size: 56px;
      block-size: 56px;
      font-size: 1.2rem;
    }
    [data-ui="files"] li {
      grid-template-columns: auto minmax(0, 1fr) auto;
    }
    [data-ui="file-actions"] {
      grid-column: 2 / -1;
      flex-wrap: wrap;
    }
  }
  @keyframes spin {
    to {
      rotate: 360deg;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    [data-ui="spinner"] {
      animation: none;
    }
  }
</style>
