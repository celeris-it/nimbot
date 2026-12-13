import { tick } from "svelte";
import { get } from "svelte/store";
import type {
  SkillList,
  SkillSummary,
  SkillDetail,
  SkillImport,
} from "../../../server/src/skills/skill-contracts.js";
import { panelErrorMessages } from "../../../server/src/panel/panel-error-messages.js";
import { ApiError, request } from "../api.js";
import { messages, type Translate } from "../i18n/language.js";

export const defaultSkillMarkdown =
  "---\nname: my-skill\ndescription: Describe when to use this skill.\n---\n\nWrite the procedure here.\n";

export interface SkillGroup {
  label: string;
  skills: SkillSummary[];
  inherited: boolean;
}

/** State and actions for the Skills page, shared by every layout of it. */
export class SkillsController {
  data = $state<SkillList>();
  detail = $state<SkillDetail>();
  shared = $state(false);
  busy = $state(false);
  failure = $state<unknown>();
  notice = $state(false);
  mode = $state<"list" | "create" | "import">("list");
  identifier = $state("");
  markdown = $state(defaultSkillMarkdown);
  source = $state("");
  zipFiles = $state<FileList>();
  uploadFiles = $state<FileList>();
  filePath = $state("SKILL.md");
  uploadPath = $state("");
  text = $state("");
  binary = $state(false);
  fileLoaded = $state(false);
  job = $state<SkillImport>();
  selected = $state<string[]>([]);
  /** The page heading; layouts bind it so focus can return after actions. */
  heading = $state<HTMLElement>();

  readonly #agentId: () => string | undefined;
  readonly #expireSession: () => void;
  #disposed = false;
  #controller = new AbortController();
  #pollTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(agentId: () => string | undefined, expireSession: () => void) {
    this.#agentId = agentId;
    this.#expireSession = expireSession;
  }

  get agentId() {
    return this.#agentId();
  }
  get endpoint() {
    const agentId = this.#agentId();
    return agentId
      ? `/api/agents/${encodeURIComponent(agentId)}/skills`
      : "/api/skills";
  }
  get activeEndpoint() {
    return this.shared ? "/api/skills" : this.endpoint;
  }
  get preparing() {
    return this.job?.status === "preparing";
  }
  fileUrl(path = this.filePath) {
    return this.detail
      ? `${this.activeEndpoint}/${encodeURIComponent(this.detail.id)}/file?path=${encodeURIComponent(path)}`
      : "";
  }
  downloadUrl(path = this.filePath) {
    return `${this.fileUrl(path)}&download=1`;
  }
  groups(t: Translate): SkillGroup[] {
    if (!this.data) return [];
    const own = {
      label: this.agentId ? t("Agent skills") : t("Shared skills"),
      skills: this.data.skills,
      inherited: false,
    };
    return this.agentId
      ? [
          own,
          {
            label: t("Shared skills"),
            skills: this.data.sharedSkills,
            inherited: true,
          },
        ]
      : [own];
  }
  errorText(t: Translate) {
    return this.failure instanceof ApiError
      ? this.failure.display(t)
      : this.failure
        ? t("Could not update skills. Refresh and try again.")
        : "";
  }
  statusText(t: Translate) {
    return this.notice
      ? t("Skills updated. Changes are available from the next task.")
      : this.busy
        ? t("Working…")
        : "";
  }
  diagnostic(t: Translate, code: string) {
    return t(
      code === "skills_limit"
        ? panelErrorMessages.skills_limit
        : code === "skills_install_failed"
          ? panelErrorMessages.skills_install_failed
          : panelErrorMessages.skills_invalid,
    );
  }

  /** Call from onMount; returns the cleanup. */
  start() {
    void this.run(() => this.load());
    return () => {
      this.#disposed = true;
      this.#controller.abort();
      clearTimeout(this.#pollTimer);
    };
  }
  async focusHeading() {
    await tick();
    this.heading?.focus();
  }
  async run(action: () => Promise<void>) {
    if (this.busy || this.#disposed) return;
    this.busy = true;
    this.failure = undefined;
    this.notice = false;
    try {
      await action();
    } catch (cause) {
      if (!this.#disposed) {
        if (cause instanceof ApiError && cause.status === 401)
          this.#expireSession();
        else {
          this.failure = cause;
          await tick();
          document.getElementById("skills-error")?.focus();
        }
      }
    } finally {
      this.busy = false;
    }
  }
  async load() {
    this.data = await request<SkillList>(this.endpoint, {
      signal: this.#controller.signal,
    });
  }
  refresh() {
    return this.run(() => this.load());
  }
  #send<T>(path: string, value: unknown): Promise<T> {
    return request<T>(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(value),
      signal: this.#controller.signal,
    });
  }

  showList() {
    this.mode = "list";
    void this.focusHeading();
  }
  showCreate() {
    this.detail = undefined;
    this.mode = "create";
    void this.focusHeading();
  }
  showImport() {
    this.detail = undefined;
    this.mode = "import";
    void this.focusHeading();
  }
  closeDetail() {
    this.detail = undefined;
    void this.focusHeading();
  }

  create() {
    return this.run(async () => {
      this.detail = await this.#send<SkillDetail>(this.endpoint, {
        id: this.identifier,
        markdown: this.markdown,
      });
      this.shared = false;
      this.fileLoaded = false;
      await this.load();
      this.mode = "list";
      this.notice = true;
      await this.focusHeading();
    });
  }
  openSkill(skill: SkillSummary, inherited: boolean) {
    return this.run(async () => {
      this.shared = inherited;
      this.detail = await request<SkillDetail>(
        `${inherited ? "/api/skills" : this.endpoint}/${encodeURIComponent(skill.id)}`,
        { signal: this.#controller.signal },
      );
      this.fileLoaded = false;
      this.mode = "list";
      await this.focusHeading();
    });
  }
  async openFile(path: string) {
    await this.run(async () => {
      const result = await request<{ text?: string; binary: boolean }>(
        this.fileUrl(path),
        { signal: this.#controller.signal },
      );
      this.filePath = path;
      this.text = result.text ?? "";
      this.binary = result.binary;
      this.fileLoaded = true;
    });
    if (!this.failure && !this.#disposed) {
      await tick();
      document
        .getElementById(this.binary ? "skill-download" : "skill-text")
        ?.focus();
    }
  }
  async #writeFile(content: BodyInit, path = this.filePath) {
    if (typeof content === "string" && new Blob([content]).size > 1024 ** 2)
      throw new ApiError(413, panelErrorMessages.skills_limit, "skills_limit");
    this.detail = await request<SkillDetail>(this.fileUrl(path), {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: content,
      signal: this.#controller.signal,
    });
    await this.load();
    this.notice = true;
  }
  saveFile() {
    return this.run(() => this.#writeFile(this.text));
  }
  uploadFile() {
    const upload = this.uploadFiles?.[0];
    if (!upload) return;
    if (
      this.detail?.files.some((file) => file.path === this.uploadPath) &&
      !window.confirm(get(messages)("Replace file “{0}”?", this.uploadPath))
    )
      return;
    return this.run(async () => {
      await this.#writeFile(upload, this.uploadPath);
      this.uploadFiles = undefined;
      this.fileLoaded = false;
    });
  }
  removeFile(path: string) {
    if (!window.confirm(get(messages)("Remove file “{0}”?", path))) return;
    return this.run(async () => {
      this.detail = await this.#send<SkillDetail>(
        `${this.endpoint}/${encodeURIComponent(this.detail!.id)}/file/remove`,
        { path },
      );
      this.fileLoaded = false;
      this.notice = true;
    });
  }
  async removeSkill(skill: SkillSummary) {
    if (
      !window.confirm(
        get(messages)("Remove skill “{0}” and its files?", skill.id),
      )
    )
      return;
    await this.run(async () => {
      await this.#send(
        `${this.endpoint}/${encodeURIComponent(skill.id)}/remove`,
        {},
      );
      this.detail = undefined;
      await this.load();
      this.notice = true;
      await this.focusHeading();
    });
  }
  copyToAgent() {
    return this.run(async () => {
      this.detail = await this.#send<SkillDetail>(
        `${this.endpoint}/${encodeURIComponent(this.detail!.id)}/copy`,
        {},
      );
      this.shared = false;
      this.fileLoaded = false;
      await this.load();
      this.notice = true;
      await this.focusHeading();
    });
  }

  async #poll(id: string) {
    try {
      this.job = await request<SkillImport>(
        `${this.endpoint}/imports/${encodeURIComponent(id)}`,
        { signal: this.#controller.signal },
      );
      if (this.job.status === "preparing")
        this.#pollTimer = setTimeout(() => void this.#poll(id), 800);
      else {
        this.selected = this.job.skills.map((skill) => skill.id);
        await this.focusHeading();
      }
    } catch (cause) {
      if (!this.#disposed) {
        this.failure = cause;
        if (cause instanceof ApiError && cause.status === 401)
          this.#expireSession();
      }
    }
  }
  async #prepare(content: string | File) {
    clearTimeout(this.#pollTimer);
    this.job =
      typeof content === "string"
        ? await this.#send<SkillImport>(`${this.endpoint}/imports`, {
            source: content,
          })
        : await request<SkillImport>(`${this.endpoint}/imports`, {
            method: "POST",
            headers: { "Content-Type": "application/zip" },
            body: content,
            signal: this.#controller.signal,
          });
    this.selected = [];
    await this.#poll(this.job.id);
  }
  prepareRepository() {
    return this.run(() => this.#prepare(this.source));
  }
  prepareZip() {
    const zip = this.zipFiles?.[0];
    if (zip) return this.run(() => this.#prepare(zip));
  }
  async install() {
    const job = this.job;
    if (!job) return;
    const conflicts = this.selected.filter((id) => job.conflicts.includes(id));
    if (
      conflicts.length &&
      !window.confirm(
        get(messages)(
          "Replace these skills and all their files: {0}?",
          conflicts.join(", "),
        ),
      )
    )
      return;
    await this.run(async () => {
      this.job = await this.#send<SkillImport>(
        `${this.endpoint}/imports/${job.id}/install`,
        { skills: this.selected, replace: conflicts.length > 0 },
      );
      await this.load();
      this.mode = "list";
      this.notice = true;
      await this.focusHeading();
    });
  }
}
