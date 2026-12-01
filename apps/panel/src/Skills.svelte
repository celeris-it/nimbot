<script lang="ts">
  import { onMount, tick } from "svelte";
  import type {
    SkillList,
    SkillSummary,
    SkillDetail,
    SkillImport,
  } from "../../server/src/skills/skill-contracts.js";
  import { ApiError, request } from "./api.js";
  import { ActionButton } from "./components/index.js";
  import { messages } from "./i18n/language.js";
  import { panelErrorMessages } from "../../server/src/panel/panel-error-messages.js";

  let {
    agentId,
    expireSession,
  }: { agentId?: string; expireSession: () => void } = $props();
  const endpoint = $derived(
    agentId
      ? `/api/agents/${encodeURIComponent(agentId)}/skills`
      : "/api/skills",
  );
  let data = $state<SkillList>();
  let detail = $state<SkillDetail>();
  let shared = $state(false);
  let busy = $state(false);
  let failure = $state<unknown>();
  let notice = $state(false);
  let mode = $state<"list" | "create" | "import">("list");
  let identifier = $state("");
  let markdown = $state(
    "---\nname: my-skill\ndescription: Describe when to use this skill.\n---\n\nWrite the procedure here.\n",
  );
  let source = $state("");
  let zipFiles = $state<FileList>();
  let uploadFiles = $state<FileList>();
  let filePath = $state("SKILL.md");
  let uploadPath = $state("");
  let text = $state("");
  let binary = $state(false);
  let fileLoaded = $state(false);
  let job = $state<SkillImport>();
  let selected = $state<string[]>([]);
  let disposed = false;
  let controller: AbortController;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let heading: HTMLHeadingElement;
  const activeEndpoint = $derived(shared ? "/api/skills" : endpoint);
  const fileUrl = $derived(
    detail
      ? `${activeEndpoint}/${encodeURIComponent(detail.id)}/file?path=${encodeURIComponent(filePath)}`
      : "",
  );
  const jobError = $derived(job?.error ? diagnostic(job.error) : "");
  const error = $derived(
    failure instanceof ApiError
      ? failure.display($messages)
      : failure
        ? $messages("Could not update skills. Refresh and try again.")
        : "",
  );

  function diagnostic(code: string) {
    return $messages(
      code === "skills_limit"
        ? panelErrorMessages.skills_limit
        : code === "skills_install_failed"
          ? panelErrorMessages.skills_install_failed
          : panelErrorMessages.skills_invalid,
    );
  }
  async function focusHeading() {
    await tick();
    heading?.focus();
  }
  async function run(action: () => Promise<void>) {
    if (busy || disposed) return;
    busy = true;
    failure = undefined;
    notice = false;
    try {
      await action();
    } catch (cause) {
      if (!disposed) {
        if (cause instanceof ApiError && cause.status === 401) expireSession();
        else {
          failure = cause;
          await tick();
          document.getElementById("skills-error")?.focus();
        }
      }
    } finally {
      busy = false;
    }
  }
  async function load() {
    data = await request<SkillList>(endpoint, { signal: controller.signal });
  }
  onMount(() => {
    controller = new AbortController();
    void run(load);
    return () => {
      disposed = true;
      controller.abort();
      clearTimeout(pollTimer);
    };
  });
  async function send<T>(path: string, value: unknown): Promise<T> {
    return request<T>(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(value),
      signal: controller.signal,
    });
  }
  async function openSkill(skill: SkillSummary, inherited: boolean) {
    await run(async () => {
      shared = inherited;
      detail = await request<SkillDetail>(
        `${inherited ? "/api/skills" : endpoint}/${encodeURIComponent(skill.id)}`,
        { signal: controller.signal },
      );
      fileLoaded = false;
      mode = "list";
      await focusHeading();
    });
  }
  async function openFile(path: string) {
    await run(async () => {
      const result = await request<{ text?: string; binary: boolean }>(
        `${activeEndpoint}/${encodeURIComponent(detail!.id)}/file?path=${encodeURIComponent(path)}`,
        { signal: controller.signal },
      );
      filePath = path;
      text = result.text ?? "";
      binary = result.binary;
      fileLoaded = true;
    });
    if (!failure && !disposed) {
      await tick();
      document
        .getElementById(binary ? "skill-download" : "skill-text")
        ?.focus();
    }
  }
  async function writeFile(content: BodyInit, path = filePath) {
    if (typeof content === "string" && new Blob([content]).size > 1024 ** 2)
      throw new ApiError(413, panelErrorMessages.skills_limit, "skills_limit");
    detail = await request<SkillDetail>(
      `${activeEndpoint}/${encodeURIComponent(detail!.id)}/file?path=${encodeURIComponent(path)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream" },
        body: content,
        signal: controller.signal,
      },
    );
    await load();
    notice = true;
  }
  async function removeSkill(skill: SkillSummary) {
    if (
      !window.confirm($messages("Remove skill “{0}” and its files?", skill.id))
    )
      return;
    await run(async () => {
      await send(`${endpoint}/${encodeURIComponent(skill.id)}/remove`, {});
      detail = undefined;
      await load();
      notice = true;
      await focusHeading();
    });
  }
  async function poll(id: string) {
    try {
      job = await request<SkillImport>(
        `${endpoint}/imports/${encodeURIComponent(id)}`,
        { signal: controller.signal },
      );
      if (job.status === "preparing")
        pollTimer = setTimeout(() => void poll(id), 800);
      else {
        selected = job.skills.map((skill) => skill.id);
        await focusHeading();
      }
    } catch (cause) {
      if (!disposed) {
        failure = cause;
        if (cause instanceof ApiError && cause.status === 401) expireSession();
      }
    }
  }
  async function prepare(content: string | File) {
    clearTimeout(pollTimer);
    job =
      typeof content === "string"
        ? await send<SkillImport>(`${endpoint}/imports`, { source: content })
        : await request<SkillImport>(`${endpoint}/imports`, {
            method: "POST",
            headers: { "Content-Type": "application/zip" },
            body: content,
            signal: controller.signal,
          });
    selected = [];
    await poll(job.id);
  }
  async function install(event: SubmitEvent) {
    event.preventDefault();
    if (!job) return;
    const conflicts = selected.filter((id) => job!.conflicts.includes(id));
    if (
      conflicts.length &&
      !window.confirm(
        $messages(
          "Replace these skills and all their files: {0}?",
          conflicts.join(", "),
        ),
      )
    )
      return;
    await run(async () => {
      job = await send<SkillImport>(`${endpoint}/imports/${job!.id}/install`, {
        skills: selected,
        replace: conflicts.length > 0,
      });
      await load();
      mode = "list";
      notice = true;
      await focusHeading();
    });
  }
</script>

<h1 tabindex="-1" bind:this={heading}>{$messages("Skills")}</h1>
<p>
  {agentId
    ? $messages(
        "This agent uses shared skills and its own skills. Its own definition takes precedence when identifiers match.",
      )
    : $messages(
        "Shared skills are available to every agent. Skills are loaded when needed, starting with the next task.",
      )}
</p>
<p>
  {$messages(
    "A skill contains SKILL.md and optional scripts, templates and references. It uses the installation’s existing tool approvals and trust model.",
  )}
</p>

<div class="flex flex-wrap gap-2">
  <ActionButton
    disabled={busy || job?.status === "preparing"}
    onclick={() => {
      detail = undefined;
      mode = "create";
      void focusHeading();
    }}>{$messages("Create skill")}</ActionButton
  >
  <ActionButton
    disabled={busy || job?.status === "preparing"}
    onclick={() => {
      detail = undefined;
      mode = "import";
      void focusHeading();
    }}>{$messages("Import skills")}</ActionButton
  >
  <ActionButton disabled={busy} onclick={() => run(load)}
    >{$messages("Refresh")}</ActionButton
  >
</div>
{#if error}<p id="skills-error" role="alert" tabindex="-1">{error}</p>{/if}
<p role="status">
  {notice
    ? $messages("Skills updated. Changes are available from the next task.")
    : busy
      ? $messages("Working…")
      : ""}
</p>

{#if mode === "create"}
  <form
    class="card"
    action={endpoint}
    method="POST"
    aria-label={$messages("Create skill")}
    onsubmit={(event) => {
      event.preventDefault();
      void run(async () => {
        detail = await send<SkillDetail>(endpoint, {
          id: identifier,
          markdown,
        });
        shared = false;
        fileLoaded = false;
        await load();
        mode = "list";
        notice = true;
        await focusHeading();
      });
    }}
  >
    <label for="skill-id">{$messages("Identifier")}</label>
    <input
      id="skill-id"
      name="id"
      class="input"
      bind:value={identifier}
      required
      maxlength="64"
      pattern="[a-z0-9]+(-[a-z0-9]+)*"
      autocorrect="off"
      autocapitalize="none"
      spellcheck="false"
      aria-describedby="skill-id-help"
      disabled={busy}
    />
    <p id="skill-id-help">
      {$messages(
        "Use lowercase letters, numbers and hyphens, for example prepare-report.",
      )}
    </p>
    <label for="skill-markdown">SKILL.md</label>
    <textarea
      id="skill-markdown"
      name="markdown"
      class="textarea w-full"
      rows="12"
      bind:value={markdown}
      required
      disabled={busy}
      spellcheck="false"></textarea>
    <div class="flex flex-wrap gap-2">
      <ActionButton type="submit" disabled={busy}
        >{$messages("Create skill")}</ActionButton
      >
      <ActionButton
        disabled={busy}
        onclick={() => {
          mode = "list";
          void focusHeading();
        }}>{$messages("Cancel")}</ActionButton
      >
    </div>
  </form>
{:else if mode === "import"}
  <section class="card" aria-label={$messages("Import skills")}>
    <h2>{$messages("Import skills")}</h2>
    <p>
      {$messages(
        "Uploads: 10 MiB compressed, 25 MiB extracted and 1000 files. Existing skills are replaced only after confirmation.",
      )}
    </p>
    <form
      action={`${endpoint}/imports`}
      method="POST"
      aria-label={$messages("Install from repository")}
      onsubmit={(event) => {
        event.preventDefault();
        void run(() => prepare(source));
      }}
    >
      <label for="skill-source">{$messages("Repository or HTTPS URL")}</label>
      <input
        id="skill-source"
        name="source"
        class="input w-full"
        bind:value={source}
        required
        maxlength="2048"
        autocorrect="off"
        autocapitalize="none"
        spellcheck="false"
        aria-describedby="skill-source-help"
        disabled={busy || job?.status === "preparing"}
      />
      <p id="skill-source-help">
        {$messages(
          "For example vercel-labs/agent-skills. Nimbot prepares the available skills before you choose what to install.",
        )}
      </p>
      <ActionButton type="submit" disabled={busy || job?.status === "preparing"}
        >{$messages("Prepare repository")}</ActionButton
      >
    </form>
    <form
      action={`${endpoint}/imports`}
      method="POST"
      aria-label={$messages("Upload ZIP")}
      onsubmit={(event) => {
        event.preventDefault();
        if (zipFiles?.[0]) void run(() => prepare(zipFiles![0]!));
      }}
    >
      <label for="skill-zip">{$messages("ZIP file")}</label>
      <input
        id="skill-zip"
        name="zip"
        type="file"
        class="file-input w-full"
        accept=".zip,application/zip"
        required
        bind:files={zipFiles}
        disabled={busy || job?.status === "preparing"}
      />
      <ActionButton type="submit" disabled={busy || job?.status === "preparing"}
        >{$messages("Prepare ZIP")}</ActionButton
      >
    </form>
    {#if job?.status === "preparing"}<p role="status">
        {$messages("Preparing skills… This can take up to five minutes.")}
      </p>{/if}
    {#if jobError}<p role="alert">{jobError}</p>{/if}
    {#if job?.status === "ready"}
      <form
        action={`${endpoint}/imports/${job.id}/install`}
        method="POST"
        aria-label={$messages("Select skills")}
        onsubmit={install}
      >
        <fieldset disabled={busy}>
          <legend>{$messages("Select skills")}</legend>
          {#each job.skills as skill (skill.id)}
            <label class="flex items-start gap-2 py-2">
              <input
                type="checkbox"
                name="skills"
                value={skill.id}
                bind:group={selected}
              />
              <span class="min-w-0 break-words"
                ><strong>{skill.name}</strong> ({skill.id}) — {skill.description}
                {#if job.conflicts.includes(skill.id)}<span class="block"
                    >{$messages("Will replace an existing skill")}</span
                  >{/if}
              </span>
            </label>
          {/each}
        </fieldset>
        <ActionButton type="submit" disabled={busy || selected.length === 0}
          >{$messages("Install selected skills")}</ActionButton
        >
      </form>
    {/if}
    <ActionButton
      disabled={busy || job?.status === "preparing"}
      onclick={() => {
        mode = "list";
        void focusHeading();
      }}>{$messages("Back to skills")}</ActionButton
    >
  </section>
{/if}

{#if detail && mode === "list"}
  <section class="card" aria-label={detail.name} aria-busy={busy}>
    <h2 class="break-words">
      {detail.name} <span class="text-base">({detail.id})</span>
    </h2>
    <p class="break-words">{detail.description}</p>
    {#if detail.error}<p role="alert">{diagnostic(detail.error)}</p>{/if}
    {#if shared}<p>
        {$messages("Shared skill. Create an agent copy to customize it.")}
      </p>{/if}
    <ul class="flex flex-col gap-2">
      {#each detail.files as file (file.path)}
        <li class="flex flex-wrap items-center gap-2">
          <ActionButton disabled={busy} onclick={() => openFile(file.path)}
            ><span class="break-all">{file.path}</span></ActionButton
          >
          <span>{file.size} B</span>
          <ActionButton
            href={`${activeEndpoint}/${encodeURIComponent(detail.id)}/file?path=${encodeURIComponent(file.path)}&download=1`}
            download={file.path.split("/").at(-1)}
            >{$messages("Download")}</ActionButton
          >
          {#if !shared && file.path !== "SKILL.md"}
            <ActionButton
              disabled={busy}
              aria-label={$messages("Remove file {0}", file.path)}
              onclick={() => {
                if (window.confirm($messages("Remove file “{0}”?", file.path)))
                  void run(async () => {
                    detail = await send<SkillDetail>(
                      `${endpoint}/${encodeURIComponent(detail!.id)}/file/remove`,
                      { path: file.path },
                    );
                    fileLoaded = false;
                    notice = true;
                  });
              }}>{$messages("Remove")}</ActionButton
            >
          {/if}
        </li>
      {/each}
    </ul>
    {#if fileLoaded}
      <h3 class="break-all">{filePath}</h3>
      {#if binary}<p>
          {$messages("This file is binary. Download it to view its contents.")}
        </p>
      {:else}
        <form
          action={fileUrl}
          method="POST"
          aria-label={$messages("Edit skill file")}
          onsubmit={(event) => {
            event.preventDefault();
            void run(() => writeFile(text));
          }}
        >
          <label for="skill-text">{$messages("File content")}</label>
          <textarea
            id="skill-text"
            name="content"
            class="textarea w-full"
            rows="16"
            bind:value={text}
            readonly={shared}
            disabled={busy}
            spellcheck="false"></textarea>
          {#if !shared}<ActionButton type="submit" disabled={busy}
              >{$messages("Save file")}</ActionButton
            >{/if}
        </form>
      {/if}
      <ActionButton
        id="skill-download"
        href={`${fileUrl}&download=1`}
        download={filePath.split("/").at(-1)}
        >{$messages("Download")}</ActionButton
      >
    {/if}
    {#if !shared}
      <form
        action={fileUrl}
        method="POST"
        aria-label={$messages("Upload skill file")}
        onsubmit={(event) => {
          event.preventDefault();
          const upload = uploadFiles?.[0];
          if (!upload) return;
          if (
            detail?.files.some((file) => file.path === uploadPath) &&
            !window.confirm($messages("Replace file “{0}”?", uploadPath))
          )
            return;
          void run(async () => {
            await writeFile(upload, uploadPath);
            uploadFiles = undefined;
            fileLoaded = false;
          });
        }}
      >
        <label for="skill-file-path">{$messages("Relative file path")}</label>
        <input
          id="skill-file-path"
          name="path"
          class="input w-full"
          bind:value={uploadPath}
          required
          disabled={busy}
          autocorrect="off"
          autocapitalize="none"
          spellcheck="false"
          aria-describedby="skill-path-help"
        />
        <p id="skill-path-help">
          {$messages(
            "For example scripts/report.py or references/guide.md. Uploads are limited to 10 MiB.",
          )}
        </p>
        <label for="skill-file-upload">{$messages("File to upload")}</label>
        <input
          id="skill-file-upload"
          name="file"
          type="file"
          class="file-input w-full"
          required
          bind:files={uploadFiles}
          disabled={busy}
        />
        <ActionButton type="submit" disabled={busy}
          >{$messages("Upload file")}</ActionButton
        >
      </form>
      <ActionButton disabled={busy} onclick={() => removeSkill(detail!)}
        >{$messages("Remove skill")}</ActionButton
      >
    {:else}
      <ActionButton
        disabled={busy}
        onclick={() =>
          run(async () => {
            detail = await send<SkillDetail>(
              `${endpoint}/${encodeURIComponent(detail!.id)}/copy`,
              {},
            );
            shared = false;
            fileLoaded = false;
            await load();
            notice = true;
            await focusHeading();
          })}>{$messages("Create agent copy")}</ActionButton
      >
    {/if}
    <ActionButton
      disabled={busy}
      onclick={() => {
        detail = undefined;
        void focusHeading();
      }}>{$messages("Close")}</ActionButton
    >
  </section>
{/if}

{#if data && mode === "list"}
  {#each [{ label: agentId ? $messages("Agent skills") : $messages("Shared skills"), skills: data.skills, inherited: false }, ...(agentId ? [{ label: $messages("Shared skills"), skills: data.sharedSkills, inherited: true }] : [])] as group (group.label)}
    <section class="card" aria-label={group.label}>
      <h2>{group.label}</h2>
      {#if group.skills.length === 0}<p>{$messages("No skills yet.")}</p>{/if}
      <ul class="flex flex-col gap-4">
        {#each group.skills as skill (skill.id)}
          <li class="min-w-0">
            <h3 class="break-words">
              {skill.name} <span class="text-base">({skill.id})</span>
            </h3>
            <p class="break-words">{skill.description}</p>
            {#if skill.error}<p>{diagnostic(skill.error)}</p>{/if}
            {#if skill.overridden}<p>
                {$messages("Replaced by this agent’s own skill")}
              </p>{/if}
            <div class="flex flex-wrap gap-2">
              <ActionButton
                disabled={busy}
                onclick={() => openSkill(skill, group.inherited)}
                >{$messages("View files")}</ActionButton
              >
              {#if !group.inherited}<ActionButton
                  disabled={busy}
                  onclick={() => removeSkill(skill)}
                  >{$messages("Remove skill")}</ActionButton
                >{/if}
            </div>
          </li>
        {/each}
      </ul>
    </section>
  {/each}
{/if}
