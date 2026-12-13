<script lang="ts">
  import type { Snippet } from "svelte";
  import { tick, untrack } from "svelte";
  import { messages } from "../i18n/language.js";
  import { ActionButton, Icon } from "../components/index.js";

  let {
    id,
    steps,
    complete = false,
    label,
  }: {
    id: string;
    steps: { title: string; body: Snippet }[];
    /** The channel is connected, so every step is shown as done. */
    complete?: boolean;
    label?: string;
  } = $props();

  let done = $state(untrack(() => steps.map(() => complete)));
  let open = $state(
    untrack(() => steps.map((_, index) => !complete && !index)),
  );
  const doneCount = $derived(done.filter(Boolean).length);
  const current = $derived(done.indexOf(false));

  function toggleDone(index: number) {
    done[index] = !done[index];
    if (done[index]) open[index] = false;
  }

  async function finish(index: number) {
    done[index] = true;
    open[index] = false;
    const next = done.findIndex(
      (value, position) => !value && position > index,
    );
    const pending = next === -1 ? done.indexOf(false) : next;
    // The finish button disappears, so focus moves to the next pending step or
    // back to this step's heading.
    const target = pending === -1 ? index : pending;
    open[target] = pending !== -1;
    await tick();
    document.getElementById(`${id}-step-${target}`)?.focus();
  }
</script>

<div data-ui="setup-steps" data-complete={complete || undefined}>
  {#if !complete}
    <div data-ui="setup-progress">
      <span id={`${id}-progress`}
        >{$messages("{0} of {1} steps done", doneCount, steps.length)}</span
      >
      <span data-ui="setup-meter" aria-hidden="true">
        {#each done as value, index (index)}<i data-done={value || undefined}
          ></i>{/each}
      </span>
    </div>
  {/if}
  <ol aria-label={label}>
    {#each steps as step, index (index)}
      <li
        data-state={done[index]
          ? "done"
          : index === current
            ? "current"
            : "todo"}
      >
        {#if complete}
          <span data-ui="setup-mark"><Icon name="check" size={18} /></span>
        {:else}
          <button
            type="button"
            data-ui="setup-mark"
            aria-pressed={done[index]}
            aria-label={$messages("Step {0} done", index + 1)}
            onclick={() => toggleDone(index)}
          >
            {#if done[index]}<Icon name="check" size={18} />{:else}{index +
                1}{/if}
          </button>
        {/if}
        <div data-ui="setup-step">
          <h3>
            <button
              type="button"
              id={`${id}-step-${index}`}
              aria-expanded={open[index]}
              aria-controls={`${id}-step-${index}-body`}
              onclick={() => (open[index] = !open[index])}
              >{step.title}<Icon name="chevronDown" size={16} /></button
            >
          </h3>
          <div id={`${id}-step-${index}-body`} hidden={!open[index]}>
            {@render step.body()}
            {#if !complete && !done[index]}
              <ActionButton onclick={() => finish(index)}
                ><Icon name="check" size={16} />{index < steps.length - 1
                  ? $messages("Done, next step")
                  : $messages("Mark as done")}</ActionButton
              >
            {/if}
          </div>
        </div>
      </li>
    {/each}
  </ol>
</div>
