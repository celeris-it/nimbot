<script lang="ts">
  import { formattingLocale, messages } from "../i18n/language.js";
  import {
    ActionButton,
    Icon,
    NumberStepper,
    TextField,
    type IconName,
  } from "../components/index.js";
  import { ApiError, request, post } from "../api.js";
  import { translateScheduleError } from "../i18n/errors.js";
  import { tick } from "svelte";
  import {
    nextRuns,
    validateTimeZone,
    parseCronExpression,
    type ScheduleCadence,
  } from "../../../server/src/schedules/schedule-time.js";
  import type {
    AgentDetail,
    Schedule,
    ScheduleList,
    ScheduleSettings,
  } from "../../../server/src/panel/panel-contracts.js";
  import {
    scheduleText,
    scheduleKinds,
    scheduleWeekdays,
    scheduleTimeLabel,
    scheduleCadenceLabel,
  } from "../labels.js";
  import FlapTime from "./FlapTime.svelte";
  import ScheduleBoard from "./ScheduleBoard.svelte";
  import { relativeUntil } from "./schedule-view.js";

  let {
    agent,
    data,
    busy,
    save,
    action,
    refresh,
  }: {
    agent: AgentDetail;
    data: ScheduleList;
    busy: boolean;
    save: (settings: ScheduleSettings, id?: string) => Promise<boolean>;
    action: (
      id: string,
      kind: "pause" | "resume" | "run" | "remove",
    ) => Promise<boolean>;
    refresh: () => void;
  } = $props();
  // Polling updates the list, never an open form's draft.
  let webhook = $state<{ id: string; url: string; token: string }>();
  let webhookBusy = $state(false);
  let webhookErrorMessage = $state<() => string>();
  const webhookError = $derived(webhookErrorMessage?.() ?? "");
  async function loadWebhook(id: string, rotate = false) {
    if (webhookBusy || busy) return;
    if (rotate && !window.confirm(text.webhookRotateConfirm)) return;
    webhookBusy = true;
    webhookErrorMessage = undefined;
    try {
      const path = `/api/agents/${encodeURIComponent(agent.id)}/schedules/${encodeURIComponent(id)}/webhook`;
      const result = rotate
        ? await post<{ url: string; token: string }>(`${path}/rotate`, {})
        : await request<{ url: string; token: string }>(path);
      webhook = { id, ...result };
    } catch (error) {
      webhookErrorMessage = () =>
        error instanceof ApiError
          ? error.display($messages)
          : text.webhookError;
    } finally {
      webhookBusy = false;
    }
  }
  let formVisible = $state(false);
  let editId = $state<string>();
  let name = $state("");
  let prompt = $state("");
  let kind = $state<ScheduleSettings["cadence"]["kind"]>("daily");
  let date = $state("");
  let time = $state("09:00");
  let weekdays = $state<number[]>([]);
  let minutes = $state<number | undefined>(15);
  let expression = $state("");
  let cronTouched = $state(false);
  let timeZone = $state("");
  let deliveryChannel = $state<ScheduleSettings["deliveryChannel"]>("telegram");
  // Interval schedules keep their creation anchor; drafts preview from now.
  let anchor = $state(Date.now());
  type Kind = ScheduleSettings["cadence"]["kind"];
  type Channel = ScheduleSettings["deliveryChannel"];
  const kinds = Object.keys(scheduleKinds) as Kind[];
  const kindIcon: Record<Kind, IconName> = {
    once: "play",
    daily: "clock",
    weekly: "grid",
    interval: "refresh",
    cron: "terminal",
    webhook: "plug",
  };
  const channels: Channel[] = ["telegram", "discord", "whatsapp", "web"];
  const channelIcon: Record<Channel, IconName> = {
    telegram: "telegram",
    discord: "discord",
    whatsapp: "whatsapp",
    web: "globe",
  };
  const timeZones = Intl.supportedValuesOf("timeZone");
  // Short weekday names, Sunday first; 2026-01-04 is a Sunday.
  const weekdayShort = $derived(
    Array.from({ length: 7 }, (_, day) =>
      new Intl.DateTimeFormat($formattingLocale, {
        weekday: "short",
        timeZone: "UTC",
      }).format(Date.UTC(2026, 0, 4 + day)),
    ),
  );
  function localTime(at: number, zone: string) {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(at);
  }
  const channelLabel = $derived({
    telegram: "Telegram",
    discord: "Discord",
    whatsapp: "WhatsApp",
    web: $messages("Web"),
  });
  const linked = (channel: ScheduleSettings["deliveryChannel"]) =>
    channel === "web" ||
    (channel === "telegram"
      ? data.ownerLinked
      : channel === "whatsapp"
        ? data.whatsappLinked
        : data.discordOwnerLinked);
  const text = $derived(scheduleText($messages));
  let invalid = $state<"weekdays" | "zone" | undefined>();
  const localError = $derived(
    invalid === "weekdays"
      ? text.weekdayError
      : invalid === "zone"
        ? text.zoneError
        : "",
  );
  let atLimit = $derived(data.schedules.length >= data.limits.maxPerAgent);
  // Keeps countdowns and the dial hands current between polls.
  let now = $state(Date.now());
  $effect(() => {
    const timer = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(timer);
  });

  const draftCadence = $derived.by((): ScheduleCadence => {
    switch (kind) {
      case "webhook":
        return { kind };
      case "once":
        return { kind, date, time };
      case "weekly":
        return { kind, weekdays: [...weekdays].sort(), time };
      case "interval":
        return { kind, minutes: minutes ?? 0, anchor };
      case "cron":
        return { kind, expression };
      default:
        return { kind, time };
    }
  });
  // Live preview of the draft's next runs; empty while the draft is incomplete.
  const preview = $derived.by(() => {
    if (!formVisible || kind === "webhook") return [];
    try {
      validateTimeZone(timeZone);
      return nextRuns(draftCadence, timeZone, now, 5);
    } catch {
      return [];
    }
  });

  const cronPreview = $derived.by(() => {
    if (!formVisible || kind !== "cron") return {};
    try {
      parseCronExpression(expression);
    } catch (error) {
      return { error: translateScheduleError($messages, error) };
    }
    try {
      validateTimeZone(timeZone);
    } catch {
      return {};
    }
    return nextRuns({ kind: "cron", expression }, timeZone, Date.now(), 1)
      .length
      ? {}
      : { error: $messages("Schedule must have an occurrence in the future.") };
  });

  $effect(() => {
    if (invalid === "weekdays" && (kind !== "weekly" || weekdays.length > 0)) {
      invalid = undefined;
    } else if (invalid === "zone") {
      try {
        validateTimeZone(timeZone);
        invalid = undefined;
      } catch {
        /* Keep the explanation until the time zone is valid. */
      }
    }
  });

  async function openForm(schedule?: Schedule) {
    editId = schedule?.id;
    name = schedule?.name ?? "";
    prompt = schedule?.prompt ?? "";
    kind = schedule?.cadence.kind ?? "daily";
    date = schedule?.cadence.kind === "once" ? schedule.cadence.date : "";
    time =
      schedule && "time" in schedule.cadence ? schedule.cadence.time : "09:00";
    weekdays =
      schedule?.cadence.kind === "weekly" ? [...schedule.cadence.weekdays] : [];
    minutes =
      schedule?.cadence.kind === "interval"
        ? schedule.cadence.minutes
        : data.limits.minIntervalMinutes;
    expression =
      schedule?.cadence.kind === "cron" ? schedule.cadence.expression : "";
    cronTouched = false;
    anchor =
      schedule?.cadence.kind === "interval"
        ? schedule.cadence.anchor
        : Date.now();
    deliveryChannel =
      schedule?.deliveryChannel ??
      (data.ownerLinked
        ? "telegram"
        : data.discordOwnerLinked
          ? "discord"
          : data.whatsappLinked
            ? "whatsapp"
            : "web");
    timeZone = schedule?.timeZone ?? data.defaultTimeZone;

    invalid = undefined;
    formVisible = true;
    await tick();
    document.getElementById("schedule-name")?.focus();
  }
  async function closeForm() {
    formVisible = false;
    editId = undefined;

    invalid = undefined;
    await tick();
    const button = document.getElementById(
      "new-schedule",
    ) as HTMLButtonElement | null;
    (button && !button.disabled
      ? button
      : document.querySelector<HTMLElement>("h1")
    )?.focus();
  }
  async function send(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;

    invalid = undefined;
    if (kind === "weekly" && weekdays.length === 0) {
      invalid = "weekdays";
    } else if (kind !== "webhook") {
      try {
        validateTimeZone(timeZone);
      } catch {
        invalid = "zone";
      }
    }
    if (localError) {
      await tick();
      document.getElementById("schedule-form-error")?.focus();
      return;
    }
    if (kind === "cron" && cronPreview.error) {
      cronTouched = true;
      await tick();
      document.getElementById("schedule-cron")?.focus();
      return;
    }
    const cadence: ScheduleSettings["cadence"] =
      kind === "webhook"
        ? { kind }
        : kind === "once"
          ? { kind, date, time }
          : kind === "weekly"
            ? { kind, weekdays: [...weekdays], time }
            : kind === "interval"
              ? { kind, minutes: minutes ?? 0 }
              : kind === "cron"
                ? { kind, expression }
                : { kind, time };
    if (
      await save(
        {
          name,
          prompt,
          timeZone: kind === "webhook" ? "UTC" : timeZone,
          cadence,
          deliveryChannel,
        },
        editId,
      )
    )
      await closeForm();
  }
  async function remove(schedule: Schedule) {
    if (busy || !window.confirm(text.confirm(schedule.name))) return;
    if (await action(schedule.id, "remove")) {
      if (editId === schedule.id) await closeForm();
      else {
        await tick();
        document.getElementById("new-schedule")?.focus();
      }
    }
  }
</script>

{#snippet webhookPanel(schedule: Schedule)}
  <div data-ui="schedule-webhook">
    <ActionButton
      disabled={busy || webhookBusy}
      onclick={() => loadWebhook(schedule.id)}>{text.webhookShow}</ActionButton
    >
    {#if webhook?.id === schedule.id}
      <label for={`webhook-url-${schedule.id}`}>{text.webhookUrl}</label>
      <TextField
        id={`webhook-url-${schedule.id}`}
        readonly
        value={webhook.url}
      />
      <label for={`webhook-token-${schedule.id}`}>{text.webhookToken}</label>
      <TextField
        id={`webhook-token-${schedule.id}`}
        readonly
        value={webhook.token}
      />
      <p>{text.webhookHelp}</p>
      <div data-ui="schedule-actions">
        <ActionButton
          disabled={busy || webhookBusy}
          onclick={() => loadWebhook(schedule.id, true)}
          >{text.webhookRotate}</ActionButton
        >
        <ActionButton
          onclick={() => {
            webhook = undefined;
          }}>{text.webhookHide}</ActionButton
        >
      </div>
    {/if}
  </div>
{/snippet}

<div data-ui="schedules">
  <div data-ui="page-heading" class="flex-wrap">
    <h1 id="agent-schedules" tabindex="-1">{text.title(agent.name)}</h1>
    <div data-ui="schedule-actions">
      <ActionButton
        variant="primary"
        id="new-schedule"
        disabled={busy || atLimit}
        onclick={() => openForm()}
        aria-describedby={atLimit ? "schedule-limit" : undefined}
        >{text.new}</ActionButton
      >
      <ActionButton
        disabled={busy}
        onclick={refresh}
        icon="refresh"
        iconOnly
        aria-label={text.refresh}
        title={text.refresh}
      />
    </div>
  </div>
  {#if webhookError}<p role="alert">{webhookError}</p>{/if}
  <p id="schedule-costs" data-ui="muted">{text.costs}</p>
  <p data-ui="muted">
    {text.count(data.schedules.length, data.limits.maxPerAgent)}
  </p>
  {#if atLimit}<p id="schedule-limit" role="status">{text.limit}</p>{/if}
  {#if formVisible}
    <section
      class="card"
      data-ui="schedule-editor"
      aria-labelledby="schedule-form-heading"
    >
      <header data-ui="editor-head">
        <h2 id="schedule-form-heading">{editId ? text.editTitle : text.new}</h2>
        {#if editId}<p>{text.editHelp}</p>{/if}
      </header>
      <form
        onsubmit={send}
        aria-busy={busy}
        aria-describedby="schedule-costs form-error schedule-form-error"
      >
        <p id="schedule-form-error" role="alert" tabindex="-1">{localError}</p>
        <fieldset class="schedule-fields" disabled={busy}>
          <div data-ui="editor-layout">
            <div data-ui="editor-main">
              <div data-ui="editor-group">
                <div data-ui="field">
                  <label for="schedule-name">{text.name}</label>
                  <TextField
                    id="schedule-name"
                    name="name"
                    required
                    maxlength={data.limits.maxNameLength}
                    bind:value={name}
                  />
                </div>
                <div data-ui="field">
                  <div data-ui="field-label">
                    <label for="schedule-prompt">{text.prompt}</label>
                    <span data-ui="counter" aria-hidden="true"
                      >{prompt.length} / {data.limits.maxPromptLength}</span
                    >
                  </div>
                  <textarea
                    class="textarea"
                    id="schedule-prompt"
                    name="prompt"
                    required
                    maxlength={data.limits.maxPromptLength}
                    rows="4"
                    aria-describedby="schedule-prompt-help"
                    bind:value={prompt}></textarea>
                  <p id="schedule-prompt-help">{text.promptHelp}</p>
                </div>
              </div>

              <fieldset data-ui="editor-group">
                <legend>{text.kind}</legend>
                <div data-ui="choices" data-set="kind">
                  {#each kinds as value (value)}
                    <label data-ui="choice">
                      <input
                        type="radio"
                        name="kind"
                        {value}
                        bind:group={kind}
                      /><Icon name={kindIcon[value]} size={18} /><span
                        >{$messages(scheduleKinds[value])}</span
                      >
                    </label>
                  {/each}
                </div>
                <div data-ui="when-panel">
                  {#if kind === "weekly"}
                    <fieldset
                      data-ui="weekday-picker"
                      aria-describedby="schedule-form-error"
                    >
                      <legend>{text.weekdays}</legend>
                      <div data-ui="weekday-chips">
                        {#each scheduleWeekdays as day, index (day)}
                          <label data-ui="chip">
                            <input
                              type="checkbox"
                              value={index}
                              aria-label={$messages(day)}
                              aria-invalid={invalid === "weekdays"}
                              bind:group={weekdays}
                            /><span aria-hidden="true"
                              >{weekdayShort[index]}</span
                            >
                          </label>
                        {/each}
                      </div>
                    </fieldset>
                  {/if}
                  {#if kind === "webhook"}
                    <p data-ui="when-note">
                      <Icon name="plug" size={16} />{text.webhookFormHelp}
                    </p>
                  {:else}
                    <div data-ui="field-row">
                      {#if kind === "once"}
                        <div data-ui="field">
                          <label for="schedule-date">{text.date}</label>
                          <TextField
                            id="schedule-date"
                            type="date"
                            required
                            aria-describedby="schedule-date-help"
                            bind:value={date}
                          />
                        </div>
                      {/if}
                      {#if kind === "cron"}
                        <div data-ui="field" data-wide="true">
                          <label for="schedule-cron"
                            >{$messages(scheduleKinds.cron)}</label
                          >
                          <TextField
                            class="font-mono"
                            id="schedule-cron"
                            required
                            maxlength={data.limits.maxCronExpressionLength}
                            autocomplete="off"
                            spellcheck={false}
                            placeholder="0 9 * * 1-5"
                            aria-describedby="schedule-cron-help schedule-cron-error"
                            aria-invalid={cronTouched &&
                              Boolean(cronPreview.error)}
                            onblur={() => (cronTouched = true)}
                            bind:value={expression}
                          />
                        </div>
                      {:else if kind === "interval"}
                        <div data-ui="field">
                          <label for="schedule-minutes">{text.minutes}</label>
                          <NumberStepper
                            id="schedule-minutes"
                            min={data.limits.minIntervalMinutes}
                            step="1"
                            required
                            bind:value={minutes}
                            aria-describedby="schedule-interval-help"
                            unit="min"
                          />
                        </div>
                      {:else}
                        <div data-ui="field">
                          <label for="schedule-time">{text.time}</label>
                          <TextField
                            id="schedule-time"
                            type="time"
                            required
                            aria-describedby="schedule-time-help"
                            bind:value={time}
                          />
                        </div>
                      {/if}
                      <div data-ui="field">
                        <label for="schedule-zone">{text.zone}</label>
                        <TextField
                          id="schedule-zone"
                          required
                          list="schedule-zones"
                          autocomplete="off"
                          spellcheck={false}
                          bind:value={timeZone}
                          aria-describedby="schedule-zone-help schedule-form-error"
                          aria-invalid={invalid === "zone"}
                        />
                        <datalist id="schedule-zones">
                          {#each timeZones as zone (zone)}<option value={zone}
                            ></option>{/each}
                        </datalist>
                      </div>
                    </div>
                    {#if kind === "cron"}
                      <p
                        id="schedule-cron-error"
                        role="alert"
                        data-ui="field-error"
                      >
                        {cronTouched ? (cronPreview.error ?? "") : ""}
                      </p>
                    {/if}
                    <div data-ui="when-notes">
                      {#if kind === "once"}<p id="schedule-date-help">
                          {text.dateHelp}
                        </p>{/if}
                      {#if kind === "cron"}<p id="schedule-cron-help">
                          {text.cronHelp}
                        </p>{:else if kind === "interval"}<p
                          id="schedule-interval-help"
                        >
                          {text.intervalHelp(data.limits.minIntervalMinutes)}
                        </p>{:else}<p id="schedule-time-help">
                          {text.dstHelp}
                        </p>{/if}
                      <p id="schedule-zone-help">{text.zoneHelp}</p>
                    </div>
                  {/if}
                </div>
              </fieldset>

              <fieldset data-ui="editor-group">
                <legend>{$messages("Delivery channel")}</legend>
                <div data-ui="choices" data-set="channel">
                  {#each channels as channel (channel)}
                    <label
                      data-ui="choice"
                      data-channel={channel}
                      data-unlinked={!linked(channel)}
                    >
                      <input
                        type="radio"
                        name="deliveryChannel"
                        value={channel}
                        aria-describedby="schedule-delivery-help"
                        bind:group={deliveryChannel}
                      /><Icon name={channelIcon[channel]} size={18} /><span
                        >{channelLabel[channel]}</span
                      >
                    </label>
                  {/each}
                </div>
                <p id="schedule-delivery-help">
                  {deliveryChannel === "whatsapp"
                    ? $messages(
                        "WhatsApp delivers only within 24 hours of your last WhatsApp message to this agent. Otherwise the result stays in the panel.",
                      )
                    : $messages(
                        "Web results are saved in this agent’s panel chat, even when your browser is closed.",
                      )}
                </p>
                {#if !linked(deliveryChannel)}
                  <p role="status" data-ui="schedule-warning">
                    <Icon name="alert" size={16} />
                    <span
                      >{$messages("Link the")}
                      {channelLabel[deliveryChannel]}
                      {$messages("owner chat to run this schedule.")}</span
                    >
                  </p>
                {/if}
              </fieldset>
            </div>

            <aside data-ui="editor-preview">
              <section aria-labelledby="schedule-cron-preview">
                <h3 id="schedule-cron-preview">{text.cronNextRuns}</h3>
                {#if kind === "webhook"}
                  <span data-ui="preview-webhook"
                    ><Icon name="plug" size={28} /></span
                  >
                  <p data-ui="preview-summary">
                    {scheduleCadenceLabel($messages, draftCadence)}
                  </p>
                {:else}
                  <FlapTime
                    time={preview[0] === undefined
                      ? "--:--"
                      : localTime(preview[0], timeZone)}
                    highlight={preview.length > 0}
                    size="large"
                  />
                  {#if preview[0] !== undefined}
                    <p data-ui="preview-relative">
                      {relativeUntil($formattingLocale, preview[0], now)}
                    </p>
                    <p data-ui="preview-summary">
                      {scheduleCadenceLabel($messages, draftCadence)}
                    </p>
                    <ol>
                      {#each preview as run (run)}
                        <li>
                          {scheduleTimeLabel($formattingLocale, run, timeZone)}
                        </li>
                      {/each}
                    </ol>
                  {/if}
                {/if}
                <p
                  data-ui="preview-channel"
                  data-channel={deliveryChannel}
                  data-unlinked={!linked(deliveryChannel)}
                >
                  <Icon name={channelIcon[deliveryChannel]} size={14} />
                  {$messages("Delivery via")}
                  {channelLabel[deliveryChannel]}
                </p>
              </section>
            </aside>
          </div>
          <div data-ui="editor-actions">
            <ActionButton variant="primary" type="submit"
              >{busy
                ? text.saving
                : editId
                  ? text.save
                  : text.create}</ActionButton
            >
            <ActionButton type="button" onclick={closeForm}
              >{text.cancel}</ActionButton
            >
          </div>
        </fieldset>
      </form>
    </section>
  {/if}
  <ScheduleBoard
    schedules={data.schedules}
    {now}
    locale={$formattingLocale}
    {busy}
    {formVisible}
    t={$messages}
    {linked}
    {channelLabel}
    run={(schedule) => action(schedule.id, "run")}
    toggle={(schedule) =>
      action(schedule.id, schedule.enabled ? "pause" : "resume")}
    edit={(schedule) => openForm(schedule)}
    {remove}
    {webhookPanel}
  />
  <details>
    <summary class="w-fit cursor-pointer py-1"
      >{$messages("How schedules run")}</summary
    >
    <p data-ui="muted" class="mt-2">{text.rules}</p>
  </details>
  <div>
    <ActionButton href={`/agents/${encodeURIComponent(agent.id)}/setup`}
      >{text.back}</ActionButton
    >
  </div>
</div>

<style>
  [data-ui="schedules"] {
    display: grid;
    gap: 16px;
  }
  [data-ui="schedules"] :global(.btn:not(.btn-primary)) {
    border-color: var(--color-field-border);
  }
  [data-ui="schedule-actions"] {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  [data-ui="schedule-webhook"] {
    display: grid;
    gap: 8px;
    padding: 12px;
    border-radius: var(--radius-control);
    background: var(--color-base-200);
  }
  [data-ui="schedule-webhook"] label {
    font-size: 0.8rem;
    font-weight: 600;
  }
  [data-ui="schedule-webhook"] p {
    font-size: 0.75rem;
    color: var(--color-muted);
  }
  [data-ui="schedule-webhook"] :global(.btn) {
    width: fit-content;
    justify-self: start;
  }
  /* Editor: grouped sections beside a live preview of the next runs. */
  [data-ui="schedule-editor"] {
    container-type: inline-size;
    gap: 20px;
  }
  [data-ui="editor-head"] {
    display: grid;
    gap: 4px;
  }
  [data-ui="editor-head"] h2 {
    font-size: 1.25rem;
    font-weight: 600;
  }
  [data-ui="editor-head"] p {
    max-inline-size: 60ch;
    color: var(--color-muted);
    font-size: 0.85rem;
  }
  .schedule-fields {
    display: grid;
    min-width: 0;
    padding: 0;
    gap: 20px;
    font-size: inherit;
  }
  [data-ui="editor-layout"] {
    display: grid;
    gap: 24px;
    align-items: start;
  }
  [data-ui="editor-main"] {
    display: grid;
    gap: 0;
    min-inline-size: 0;
  }
  [data-ui="editor-group"] {
    display: grid;
    gap: 14px;
    min-inline-size: 0;
    padding: 0;
    padding-block: 20px;
  }
  [data-ui="editor-group"]:first-child {
    padding-block-start: 0;
  }
  [data-ui="editor-group"] + [data-ui="editor-group"] {
    border-block-start: 1px solid var(--color-base-300);
  }
  [data-ui="editor-group"] > legend {
    float: left;
    inline-size: 100%;
    margin-block-end: 14px;
    font-size: 0.8rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--color-primary);
  }
  [data-ui="editor-group"] > legend + * {
    clear: both;
  }
  [data-ui="field"] {
    display: grid;
    gap: 6px;
    min-inline-size: 0;
  }
  [data-ui="field-label"] {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
  }
  [data-ui="counter"] {
    color: var(--color-muted);
    font-size: 0.72rem;
    font-variant-numeric: tabular-nums;
  }
  [data-ui="field"] p,
  [data-ui="editor-group"] > p,
  [data-ui="when-notes"] p {
    max-inline-size: 64ch;
  }

  /* Radio cards for activation and delivery channel. */
  [data-ui="choices"] {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 8.5rem), 1fr));
    gap: 8px;
  }
  [data-ui="choices"][data-set="channel"] {
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 7.5rem), 1fr));
  }
  [data-ui="choice"] {
    position: relative;
    display: flex;
    align-items: center;
    gap: 10px;
    min-block-size: 48px;
    padding: 10px 14px;
    border: 1px solid var(--color-field-border);
    border-radius: var(--radius-control);
    background: var(--color-field);
    font-size: 0.85rem;
    font-weight: 600;
    cursor: pointer;
    transition:
      border-color 0.15s,
      background-color 0.15s,
      color 0.15s;
  }
  [data-ui="choice"] input,
  [data-ui="chip"] input {
    position: absolute;
    inset: 0;
    margin: 0;
    opacity: 0;
    cursor: inherit;
  }
  [data-ui="choice"] :global([data-ui="icon"]) {
    color: var(--color-muted);
  }
  [data-ui="choice"]:hover {
    border-color: var(--color-base-content);
  }
  [data-ui="choice"]:has(input:checked) {
    border-color: var(--color-primary);
    background: color-mix(
      in srgb,
      var(--color-primary) 14%,
      var(--color-field)
    );
    color: var(--color-primary);
  }
  [data-ui="choice"]:has(input:checked) :global([data-ui="icon"]) {
    color: var(--color-primary);
  }
  [data-ui="choice"][data-channel="telegram"] :global([data-ui="icon"]) {
    color: var(--telegram-icon);
  }
  [data-ui="choice"][data-channel="discord"] :global([data-ui="icon"]) {
    color: var(--discord-icon);
  }
  [data-ui="choice"][data-channel="whatsapp"] :global([data-ui="icon"]) {
    color: var(--whatsapp-icon);
  }
  [data-ui="choice"][data-unlinked="true"]::after {
    content: "";
    position: absolute;
    inset-block-start: 8px;
    inset-inline-end: 8px;
    inline-size: 7px;
    block-size: 7px;
    border-radius: 50%;
    background: var(--color-warning);
  }
  [data-ui="choice"]:has(input:focus-visible),
  [data-ui="chip"]:has(input:focus-visible) {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  /* Cadence details, inset under the activation choices. */
  [data-ui="when-panel"] {
    display: grid;
    gap: 14px;
    padding: 16px;
    border-radius: var(--radius-control);
    background: var(--color-base-200);
  }
  [data-ui="field-row"] {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 11rem), 1fr));
    gap: 12px;
  }
  [data-ui="field-row"] [data-wide="true"] {
    grid-column: span 2;
  }
  [data-ui="when-notes"] {
    display: grid;
    gap: 4px;
  }
  [data-ui="when-note"] {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    color: var(--color-muted);
    font-size: 0.8rem;
  }
  [data-ui="field-error"]:not(:empty) {
    color: var(--color-error);
    font-size: 0.8rem;
  }
  [data-ui="field-error"]:empty {
    display: none;
  }
  [data-ui="weekday-picker"] {
    display: grid;
    gap: 8px;
    padding: 0;
  }
  [data-ui="weekday-picker"] legend {
    margin-block-end: 8px;
    font-size: 0.8rem;
    font-weight: 600;
  }
  [data-ui="weekday-chips"] {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 6px;
    max-inline-size: 28rem;
  }
  [data-ui="chip"] {
    position: relative;
    display: grid;
    place-items: center;
    min-block-size: 44px;
    border: 1px solid var(--color-field-border);
    border-radius: 999px;
    background: var(--color-field);
    font-size: 0.8rem;
    font-weight: 600;
    text-transform: capitalize;
    cursor: pointer;
  }
  [data-ui="chip"]:has(input:checked) {
    border-color: var(--color-primary);
    background: var(--color-primary);
    color: var(--color-primary-content);
  }
  [data-ui="chip"]:has(input[aria-invalid="true"]) {
    border-color: var(--color-error);
  }
  [data-ui="schedule-warning"] {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 10px 12px;
    border-radius: var(--radius-control);
    background: color-mix(in srgb, var(--color-warning) 12%, transparent);
    color: var(--color-warning);
    font-size: 0.8rem;
  }

  /* Live preview card. */
  [data-ui="editor-preview"] > section {
    display: grid;
    justify-items: start;
    gap: 10px;
    padding: 18px;
    border: 1px solid var(--color-base-300);
    border-radius: var(--radius-control);
    background: var(--color-base-200);
  }
  [data-ui="editor-preview"] h3 {
    color: var(--color-primary);
    font-size: 0.72rem;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
  }
  [data-ui="preview-relative"] {
    font-size: 1.1rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  [data-ui="preview-summary"] {
    color: var(--color-muted);
    font-size: 0.85rem;
    overflow-wrap: anywhere;
  }
  [data-ui="editor-preview"] ol {
    display: grid;
    gap: 6px;
    inline-size: 100%;
    padding-block-start: 10px;
    border-block-start: 1px solid var(--color-base-300);
    font-size: 0.8rem;
    font-variant-numeric: tabular-nums;
  }
  [data-ui="editor-preview"] li:first-child {
    color: var(--color-primary);
    font-weight: 600;
  }
  [data-ui="preview-webhook"] {
    display: grid;
    place-items: center;
    inline-size: 64px;
    block-size: 64px;
    border-radius: 50%;
    background: color-mix(in srgb, var(--agent-hue-4) 16%, transparent);
    color: var(--agent-hue-4);
  }
  [data-ui="preview-channel"] {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--color-base-content) 7%, transparent);
    color: var(--color-muted);
    font-size: 0.75rem;
  }
  [data-ui="preview-channel"][data-unlinked="true"] {
    background: color-mix(in srgb, var(--color-warning) 14%, transparent);
    color: var(--color-warning);
  }
  [data-ui="editor-actions"] {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding-block-start: 16px;
    border-block-start: 1px solid var(--color-base-300);
  }
  @container (width >= 860px) {
    [data-ui="editor-layout"] {
      grid-template-columns: minmax(0, 1fr) 17rem;
      gap: 32px;
    }
    [data-ui="editor-preview"] {
      position: sticky;
      inset-block-start: calc(var(--top-bar-height) + 16px);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    [data-ui="choice"] {
      transition: none;
    }
  }
  summary {
    cursor: pointer;
    min-height: 44px;
    display: list-item;
    padding-block-start: 8px;
  }
  li {
    overflow-wrap: anywhere;
  }
  #schedule-form-error:not(:empty) {
    color: var(--color-error);
  }
  #schedule-form-error:empty {
    display: none;
  }
</style>
