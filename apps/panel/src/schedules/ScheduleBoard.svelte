<script lang="ts">
  import type { Snippet } from "svelte";
  import { ActionButton, Icon, type IconName } from "../components/index.js";
  import type { Translate } from "../i18n/language.js";
  import type {
    ScheduleList,
    ScheduleSettings,
  } from "../../../server/src/panel/panel-contracts.js";
  import {
    scheduleCadenceLabel,
    scheduleRunLabel,
    scheduleStateLabel,
    scheduleText,
    scheduleTimeLabel,
  } from "../labels.js";
  import RunStrip from "./RunStrip.svelte";
  import { relativeUntil } from "./schedule-view.js";

  type ScheduleItem = ScheduleList["schedules"][number];
  type DeliveryChannel = ScheduleSettings["deliveryChannel"];

  let {
    schedules,
    now,
    locale,
    busy,
    formVisible,
    t,
    linked,
    channelLabel,
    run,
    toggle,
    edit,
    remove,
    webhookPanel,
  }: {
    schedules: ScheduleItem[];
    /** Ticks so countdowns stay current between polls. */
    now: number;
    locale: string;
    busy: boolean;
    formVisible: boolean;
    t: Translate;
    linked: (channel: DeliveryChannel) => boolean;
    channelLabel: Record<DeliveryChannel, string>;
    run: (schedule: ScheduleItem) => void;
    toggle: (schedule: ScheduleItem) => void;
    edit: (schedule: ScheduleItem) => void;
    remove: (schedule: ScheduleItem) => void;
    webhookPanel: Snippet<[ScheduleItem]>;
  } = $props();

  const text = $derived(scheduleText(t));
  const channelIcon: Record<DeliveryChannel, IconName> = {
    telegram: "telegram",
    discord: "discord",
    whatsapp: "whatsapp",
    web: "globe",
  };
  // Soonest departure first; schedules with nothing due go last.
  const board = $derived(
    [...schedules].sort(
      (a, b) =>
        (a.nextRunAt ?? Number.POSITIVE_INFINITY) -
        (b.nextRunAt ?? Number.POSITIVE_INFINITY),
    ),
  );

  /** HH:MM in the schedule's zone, or dashes when nothing is due. */
  function flapTime(schedule: ScheduleItem) {
    if (schedule.nextRunAt === null) return "--:--";
    try {
      return new Intl.DateTimeFormat("en-GB", {
        timeZone: schedule.timeZone,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(schedule.nextRunAt);
    } catch {
      return "--:--";
    }
  }
  function boardState(schedule: ScheduleItem) {
    if (schedule.cadence.kind === "webhook" && schedule.enabled)
      return { tone: "webhook", label: text.webhookWaiting };
    const label = scheduleStateLabel(t, schedule);
    return {
      tone: schedule.enabled
        ? "enabled"
        : label === text.finished
          ? "finished"
          : "paused",
      label,
    };
  }
</script>

{#snippet flaps(time: string, row: number, next = false)}
  <span data-ui="flaps" data-next={next} aria-hidden="true">
    {#each time as char, index (`${time}-${index}`)}<span
        data-flap
        data-colon={char === ":"}
        style:--flap-delay={`${row * 90 + index * 60}ms`}>{char}</span
      >{/each}
  </span>
{/snippet}

{#if schedules.length === 0 && !formVisible}
  <div data-ui="board" data-empty="true">
    {@render flaps("--:--", 0)}
    <p role="status">{text.none}</p>
  </div>
{:else if schedules.length > 0}
  <div data-ui="board">
    <div data-ui="board-head" aria-hidden="true">
      <span>{text.next}</span>
      <span>{t("Schedule name")}</span>
      <span>{t("Delivery channel")}</span>
    </div>
    <ol data-ui="board-rows">
      {#each board as schedule, row (schedule.id)}
        {@const state = boardState(schedule)}
        {@const headingId = `schedule-${schedule.id}`}
        {@const due = schedule.enabled && schedule.nextRunAt !== null}
        <li>
          <section data-ui="departure" aria-labelledby={headingId}>
            <div data-ui="departure-line">
              <span data-ui="flap-cell">
                {@render flaps(flapTime(schedule), row, due && row === 0)}
                <small data-ui="countdown">
                  {due ? relativeUntil(locale, schedule.nextRunAt!, now) : "—"}
                </small>
              </span>
              <span data-ui="destination">
                <h2 id={headingId}>{schedule.name}</h2>
                <span
                  data-ui="cadence"
                  class:font-mono={schedule.cadence.kind === "cron"}
                  >{scheduleCadenceLabel(t, schedule.cadence)}</span
                >
              </span>
              <span
                data-ui="channel"
                data-channel={schedule.deliveryChannel}
                data-unlinked={!linked(schedule.deliveryChannel)}
              >
                <Icon name={channelIcon[schedule.deliveryChannel]} size={14} />
                <span
                  >{t("Delivery via")}
                  {channelLabel[schedule.deliveryChannel]}{linked(
                    schedule.deliveryChannel,
                  )
                    ? ""
                    : t(" (owner chat unlinked)")}</span
                >
              </span>
              <span data-ui="status" data-tone={state.tone}>{state.label}</span>
            </div>
            <dl data-ui="ticker">
              <div>
                <dt>{text.next}</dt>
                <dd>
                  {#if schedule.nextRunAt !== null}<time
                      datetime={new Date(schedule.nextRunAt).toISOString()}
                      >{scheduleTimeLabel(
                        locale,
                        schedule.nextRunAt,
                        schedule.timeZone,
                      )}</time
                    >{:else if schedule.cadence.kind === "webhook"}{text.webhookWaiting}{:else}{text.noNext}
                    ({schedule.timeZone}){/if}
                </dd>
              </div>
              <div>
                <dt>{text.last}</dt>
                <dd>
                  {schedule.lastRun
                    ? scheduleRunLabel(t, schedule.lastRun)
                    : text.noRuns}
                </dd>
              </div>
            </dl>
            <span data-ui="departure-actions">
              <ActionButton
                variant="primary"
                disabled={busy}
                onclick={() => run(schedule)}
                ><Icon name="play" size={16} />{text.run}</ActionButton
              >
              <ActionButton
                disabled={busy}
                onclick={() => toggle(schedule)}
                icon={schedule.enabled ? "pause" : "restart"}
                iconOnly
                aria-label={schedule.enabled ? text.pause : text.resume}
                title={schedule.enabled ? text.pause : text.resume}
              />
              <ActionButton
                disabled={busy}
                onclick={() => edit(schedule)}
                icon="edit"
                iconOnly
                aria-label={text.edit}
                title={text.edit}
              />
              <ActionButton
                data-ui="departure-delete"
                disabled={busy}
                onclick={() => remove(schedule)}
                icon="trash"
                iconOnly
                aria-label={text.remove}
                title={text.remove}
              />
            </span>
            {#if schedule.recentRuns.length > 0}
              <details data-ui="history">
                <summary
                  ><span>{text.history} ({schedule.recentRuns.length})</span
                  ><RunStrip runs={schedule.recentRuns} /></summary
                >
                <ol>
                  {#each schedule.recentRuns as entry (entry.id)}<li>
                      <time
                        datetime={new Date(entry.scheduledFor).toISOString()}
                        >{scheduleTimeLabel(
                          locale,
                          entry.scheduledFor,
                          schedule.timeZone,
                        )}</time
                      >
                      <span>{scheduleRunLabel(t, entry)}</span>
                    </li>{/each}
                </ol>
              </details>
            {/if}
            {#if schedule.cadence.kind === "webhook"}
              {@render webhookPanel(schedule)}
            {/if}
            {#if !schedule.enabled}<p data-ui="note">{text.pausedHelp}</p>{/if}
          </section>
        </li>
      {/each}
    </ol>
  </div>
{/if}

<style>
  /* Colours come from the Nimbot theme tokens, so the board follows dark and light. */
  [data-ui="board"] {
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
    --board-line: color-mix(in srgb, var(--color-base-300) 80%, transparent);
    position: relative;
    container-type: inline-size;
    display: grid;
    gap: 4px;
    padding: 14px;
    overflow: hidden;
    border: 1px solid var(--color-base-300);
    border-radius: var(--radius-box);
    background: var(--color-base-100);
  }
  /* Thin stripe in the Nimbot agent hues, like the logo gradient. */
  [data-ui="board"]::before {
    content: "";
    position: absolute;
    inset-inline: 0;
    inset-block-start: 0;
    block-size: 3px;
    background: linear-gradient(
      90deg,
      var(--agent-hue-0),
      var(--agent-hue-3),
      var(--agent-hue-1),
      var(--agent-hue-2)
    );
  }
  [data-empty="true"] {
    justify-items: center;
    gap: 16px;
    padding-block: 40px;
    text-align: center;
  }
  [data-empty="true"] p {
    max-inline-size: 36ch;
    color: var(--color-muted);
  }

  [data-ui="board-head"],
  [data-ui="departure-line"] {
    display: grid;
    grid-template-columns: 8.5rem minmax(0, 1fr) minmax(0, 14rem) minmax(
        0,
        11rem
      );
    align-items: center;
    gap: 16px;
  }
  [data-ui="board-head"] {
    padding: 6px 12px 10px;
    border-block-end: 1px solid var(--board-line);
    color: var(--color-primary);
    font-size: 0.68rem;
    font-weight: 700;
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }
  [data-ui="board-rows"] {
    display: grid;
  }
  [data-ui="board-rows"] > li + li {
    border-block-start: 1px solid var(--board-line);
  }

  [data-ui="departure"] {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px 16px;
    padding: 12px;
    border-radius: calc(var(--radius-box) - 6px);
    transition: background-color 0.15s;
  }
  [data-ui="departure"]:hover,
  [data-ui="departure"]:focus-within {
    background: color-mix(in srgb, var(--color-base-content) 4%, transparent);
  }

  /* Split-flap time. */
  [data-ui="flap-cell"] {
    display: grid;
    gap: 4px;
  }
  [data-ui="flaps"] {
    display: inline-flex;
    gap: 3px;
    perspective: 400px;
  }
  [data-flap] {
    position: relative;
    display: grid;
    place-items: center;
    inline-size: 1.5rem;
    block-size: 2rem;
    border-radius: 5px;
    background: linear-gradient(
      var(--flap-top) 0 49%,
      var(--flap-bottom) 51% 100%
    );
    box-shadow:
      inset 0 0 0 1px var(--board-line),
      0 2px 0 color-mix(in srgb, var(--color-base-content) 10%, transparent);
    color: var(--color-base-content);
    font-family: ui-monospace, "SFMono-Regular", Menlo, monospace;
    font-size: 1.2rem;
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
    inline-size: 0.5rem;
    background: none;
    box-shadow: none;
    color: var(--color-muted);
  }
  [data-flap][data-colon="true"]::after {
    display: none;
  }
  /* The next departure on the board lights up in the Nimbot blue. */
  [data-next="true"] [data-flap]:not([data-colon="true"]) {
    color: var(--color-primary);
  }
  [data-ui="countdown"] {
    color: var(--color-muted);
    font-size: 0.72rem;
    font-variant-numeric: tabular-nums;
  }

  [data-ui="destination"] {
    display: grid;
    gap: 2px;
    min-inline-size: 0;
  }
  h2 {
    overflow-wrap: anywhere;
    font-size: 0.95rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  [data-ui="cadence"] {
    overflow-wrap: anywhere;
    color: var(--color-muted);
    font-size: 0.78rem;
  }
  [data-ui="channel"] {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-inline-size: 0;
    overflow-wrap: anywhere;
    font-size: 0.78rem;
  }
  [data-channel="telegram"] :global([data-ui="icon"]) {
    color: var(--telegram-icon);
  }
  [data-channel="discord"] :global([data-ui="icon"]) {
    color: var(--discord-icon);
  }
  [data-channel="whatsapp"] :global([data-ui="icon"]) {
    color: var(--whatsapp-icon);
  }
  [data-channel="web"] :global([data-ui="icon"]) {
    color: var(--color-primary);
  }
  [data-ui="channel"][data-unlinked="true"] {
    color: var(--color-warning);
  }

  [data-ui="status"] {
    display: inline-flex;
    align-items: center;
    justify-self: start;
    gap: 6px;
    padding: 4px 10px;
    border-radius: 999px;
    font-size: 0.68rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  [data-ui="status"]::before {
    content: "";
    flex: none;
    inline-size: 6px;
    block-size: 6px;
    border-radius: 50%;
    background: currentColor;
  }
  [data-tone="enabled"] {
    background: color-mix(in srgb, var(--color-primary) 16%, transparent);
    color: var(--color-primary);
  }
  [data-tone="paused"] {
    background: color-mix(in srgb, var(--color-warning) 16%, transparent);
    color: var(--color-warning);
  }
  [data-tone="paused"]::before {
    animation: blink 1.2s steps(2, start) infinite;
  }
  [data-tone="finished"] {
    background: color-mix(in srgb, var(--color-base-content) 8%, transparent);
    color: var(--color-muted);
  }
  [data-tone="webhook"] {
    background: color-mix(in srgb, var(--agent-hue-4) 16%, transparent);
    color: var(--agent-hue-4);
  }

  [data-ui="departure"]
    > :not([data-ui="ticker"], [data-ui="departure-actions"]) {
    grid-column: 1 / -1;
  }
  [data-ui="departure-actions"] {
    grid-column: 2;
    grid-row: 2;
    display: flex;
    align-items: center;
    justify-content: end;
    gap: 6px;
  }
  [data-ui="departure-actions"] :global(.btn:not(.btn-primary)) {
    border-color: var(--color-field-border);
  }
  [data-ui="departure-actions"] :global(.btn-circle) {
    flex: none;
    inline-size: 44px;
    block-size: 44px;
    padding: 0;
  }
  [data-ui="departure-actions"] :global([data-ui="departure-delete"]:hover) {
    border-color: var(--color-error);
    color: var(--color-error);
  }

  /* Ticker line under each departure. */
  [data-ui="ticker"] {
    grid-column: 1;
    grid-row: 2;
    display: flex;
    flex-wrap: wrap;
    gap: 4px 24px;
    padding-inline-start: calc(8.5rem + 16px);
    font-size: 0.78rem;
  }
  [data-ui="ticker"] > div {
    display: flex;
    flex-wrap: wrap;
    gap: 0 8px;
    min-inline-size: 0;
  }
  [data-ui="ticker"] dt {
    color: var(--color-muted);
  }
  [data-ui="ticker"] dd {
    overflow-wrap: anywhere;
    font-variant-numeric: tabular-nums;
  }

  [data-ui="history"],
  [data-ui="note"],
  [data-ui="departure"] > :global([data-ui="schedule-webhook"]) {
    margin-inline-start: calc(8.5rem + 16px);
  }
  [data-ui="history"] summary {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
    min-block-size: 44px;
    color: var(--color-muted);
    font-size: 0.78rem;
    cursor: pointer;
    list-style: none;
  }
  [data-ui="history"] summary::-webkit-details-marker {
    display: none;
  }
  [data-ui="history"] summary > span:first-child::before {
    content: "▸ ";
  }
  [data-ui="history"][open] summary > span:first-child::before {
    content: "▾ ";
  }
  [data-ui="history"] ol {
    display: grid;
    gap: 6px;
    padding-block-end: 4px;
    font-size: 0.78rem;
  }
  [data-ui="history"] li {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    overflow-wrap: anywhere;
  }
  [data-ui="history"] time {
    color: var(--color-muted);
  }
  [data-ui="note"] {
    color: var(--color-muted);
    font-size: 0.78rem;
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
  @keyframes blink {
    to {
      visibility: hidden;
    }
  }

  @container (width < 640px) {
    [data-ui="board-head"] {
      display: none;
    }
    [data-ui="departure-line"] {
      grid-template-columns: auto minmax(0, 1fr);
      grid-template-areas:
        "time dest"
        "time channel"
        "time status";
      align-items: start;
      gap: 6px 14px;
    }
    [data-ui="flap-cell"] {
      grid-area: time;
    }
    [data-ui="destination"] {
      grid-area: dest;
    }
    [data-ui="channel"] {
      grid-area: channel;
    }
    [data-ui="status"] {
      grid-area: status;
    }
    [data-ui="departure"] {
      grid-template-columns: minmax(0, 1fr);
    }
    [data-ui="departure-actions"] {
      grid-column: 1;
      grid-row: 2;
      justify-content: start;
      padding-block-start: 4px;
    }
    [data-ui="ticker"] {
      grid-row: 3;
    }
    [data-ui="ticker"],
    [data-ui="history"],
    [data-ui="note"],
    [data-ui="departure"] > :global([data-ui="schedule-webhook"]) {
      margin-inline-start: 0;
      padding-inline-start: 0;
    }
  }
  @container (width < 420px) {
    [data-ui="board"] {
      padding: 8px;
    }
    [data-flap] {
      inline-size: 1.2rem;
      block-size: 1.7rem;
      font-size: 1rem;
    }
    [data-flap][data-colon="true"] {
      inline-size: 0.4rem;
    }
    [data-ui="ticker"] {
      display: grid;
    }
    [data-ui="ticker"] > div {
      display: grid;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    [data-flap],
    [data-tone="paused"]::before {
      animation: none;
    }
  }
</style>
