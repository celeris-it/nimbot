<script lang="ts">
  import { onMount, tick } from "svelte";
  import type {
    AgentSummary,
    ChatExchange,
    ChatPage,
    ChatUpdates,
  } from "../../server/src/panel/panel-contracts.js";
  import { ApiError, post, request } from "./api.js";
  import {
    formattingLocale,
    messages,
    translateDescription,
  } from "./i18n/language.js";
  import Icon from "./components/Icon.svelte";
  import AgentAvatar from "./components/AgentAvatar.svelte";
  import Markdown from "./chat/Markdown.svelte";
  import { prepareMarkdown } from "./chat/markdown.js";
  import {
    badgeCount,
    mergeReadState,
    parseReadState,
    unreadStorageKey,
    type ChatReadState,
  } from "./chat/unread.js";

  let {
    agents,
    currentAgentId,
    onExpired,
    unreadByAgent = $bindable({}),
  }: {
    agents: AgentSummary[];
    currentAgentId?: string;
    onExpired: () => void;
    unreadByAgent?: Record<string, number>;
  } = $props();
  let panel: HTMLDialogElement;
  let trigger: HTMLButtonElement;
  let sizeToggle: HTMLButtonElement;
  let composer: HTMLTextAreaElement;
  let fileInput: HTMLInputElement;
  let transcript: HTMLDivElement;
  let open = $state(false);
  let expanded = $state(false);
  let richPicker = $state(false);
  let selected = $state("");
  const selectedAgent = $derived(agents.find((agent) => agent.id === selected));
  let drafts = $state<Record<string, string>>({});
  type SelectedFile = {
    key: string;
    file: File;
    uploaded?: { id: string; name: string; size: number };
  };
  let attachments = $state<Record<string, SelectedFile[]>>({});
  let uploadStatus = $state("");
  let selectionError = $state("");
  let retries: Record<
    string,
    { text: string; requestId: string; files: string[] }
  > = {};
  let exchanges = $state<ChatExchange[]>([]);
  let approvals = $state<ChatPage["approvals"]>([]);
  let before = $state<string | null>(null);
  let available = $state(false);
  let loading = $state(false);
  let sending = $state(false);
  let deciding = $state("");
  let error = $state<unknown>();
  let sendError = $state<unknown>();
  let atBottom = $state(true);
  let announcement = $state("");
  let readState = $state<ChatReadState>();
  let replies = $state<ChatUpdates["replies"]>([]);
  const readIds = $derived(new Set(readState?.read ?? []));
  const unread = $derived(
    replies.filter(
      (reply) =>
        agents.some((agent) => agent.id === reply.agentId) &&
        !readIds.has(reply.id),
    ),
  );
  const unreadCounts = $derived(
    unread.reduce<Record<string, number>>((counts, reply) => {
      counts[reply.agentId] = (counts[reply.agentId] ?? 0) + 1;
      return counts;
    }, {}),
  );
  $effect(() => {
    unreadByAgent = unreadCounts;
  });
  let updatesController: AbortController | undefined;
  let pollingUpdates = false;

  function saveReadState(next: ChatReadState) {
    try {
      const stored = parseReadState(localStorage.getItem(unreadStorageKey));
      if (stored) next = mergeReadState(next, stored);
      const encoded = JSON.stringify(next);
      if (localStorage.getItem(unreadStorageKey) !== encoded)
        localStorage.setItem(unreadStorageKey, encoded);
    } catch {
      /* Keep notifications working in memory when storage is unavailable. */
    }
    readState = next;
  }
  function markVisibleRead() {
    if (
      !readState ||
      !open ||
      loading ||
      document.hidden ||
      !document.hasFocus() ||
      !transcript ||
      transcript.scrollHeight -
        transcript.scrollTop -
        transcript.clientHeight >=
        80
    )
      return;
    const ids = exchanges
      .filter(
        (item) =>
          item.finishedAt !== null &&
          item.finishedAt >= readState!.since &&
          (!!item.response ||
            item.files?.some((file) => file.direction === "output")),
      )
      .map((item) => item.id);
    if (ids.some((id) => !readIds.has(id)))
      saveReadState(
        mergeReadState(readState, { since: readState.since, read: ids }),
      );
  }
  async function loadUpdates() {
    if (pollingUpdates || document.hidden) return;
    pollingUpdates = true;
    const current = new AbortController();
    updatesController = current;
    try {
      const data = await request<ChatUpdates>(
        `/api/chat/updates${readState ? `?since=${readState.since}` : ""}`,
        {
          signal: AbortSignal.any([
            current.signal,
            AbortSignal.timeout(15_000),
          ]),
        },
      );
      if (current.signal.aborted) return;
      if (!readState) saveReadState({ since: data.since, read: [] });
      replies = data.replies;
      markVisibleRead();
    } catch (cause) {
      if (
        !current.signal.aborted &&
        cause instanceof ApiError &&
        cause.status === 401
      )
        onExpired();
    } finally {
      pollingUpdates = false;
    }
  }
  let controller: AbortController | undefined;
  let version = 0;
  let loadedOlder = false;
  let refreshing = false;
  const errorText = $derived(
    sendError instanceof ApiError
      ? sendError.display($messages)
      : sendError
        ? $messages("Could not send message. Your draft is saved. Try again.")
        : error instanceof ApiError
          ? error.display($messages)
          : error
            ? $messages("Could not load chat. Try again.")
            : "",
  );
  const statuses = $derived({
    queued: $messages("Queued"),
    running: $messages("Running"),
    completed: $messages("Completed"),
    failed: $messages("Failed"),
    cancelled: $messages("Cancelled"),
    interrupted: $messages("Interrupted"),
  });

  function close(returnFocus = true) {
    if (panel.open) panel.close();
    else if (typeof panel.hidePopover === "function") panel.hidePopover();
    open = false;
    expanded = false;
    controller?.abort();
    if (returnFocus) trigger.focus();
  }
  async function toggleSize() {
    const bottom = atBottom;
    const top = transcript.scrollTop;
    const messages = Array.from(transcript.querySelectorAll(".chat"));
    const viewportTop = transcript.getBoundingClientRect().top;
    const anchor =
      messages.find(
        (node) => node.getBoundingClientRect().top >= viewportTop,
      ) ??
      messages.find(
        (node) => node.getBoundingClientRect().bottom > viewportTop,
      );
    const offset = anchor
      ? anchor.getBoundingClientRect().top -
        transcript.getBoundingClientRect().top
      : 0;
    if (expanded) {
      panel.close();
      expanded = false;
      await tick();
      if (typeof panel.showPopover === "function") panel.showPopover();
      else panel.show();
    } else {
      expanded = true;
      if (panel.open) panel.close();
      else panel.hidePopover();
      await tick();
      panel.showModal();
    }
    sizeToggle.focus({ preventScroll: true });
    if (bottom) transcript.scrollTop = transcript.scrollHeight;
    else if (anchor)
      transcript.scrollTop +=
        anchor.getBoundingClientRect().top -
        transcript.getBoundingClientRect().top -
        offset;
    else transcript.scrollTop = top;
  }
  export async function openFor(agentId: string) {
    selected = agentId;
    if (open) await load(true);
    else await show();
  }
  async function show() {
    if (!selected || !agents.some((agent) => agent.id === selected)) {
      selected =
        agents.find((agent) => agent.id === currentAgentId)?.id ??
        agents[0]?.id ??
        "";
    }
    if (typeof panel.showPopover === "function") panel.showPopover();
    else panel.show();
    open = true;
    await tick();
    composer?.focus();
    await load(true);
  }
  async function load(reset = false, older = false) {
    if (!open || !selected || (refreshing && !reset)) return;
    if (reset) {
      controller?.abort();
      version++;
      loadedOlder = false;
      exchanges = [];
      approvals = [];
      error = undefined;
      sendError = undefined;
      selectionError = "";
      before = null;
      available = false;
    }
    const attempt = version;
    const id = selected;
    const current = new AbortController();
    controller = current;
    refreshing = true;
    if (reset || older) loading = true;
    const cursor =
      older && before ? `?before=${encodeURIComponent(before)}` : "";
    try {
      const data = await request<ChatPage>(
        `/api/agents/${encodeURIComponent(id)}/chat${cursor}`,
        { signal: current.signal },
      );
      await prepareMarkdown();
      if (current.signal.aborted || attempt !== version || id !== selected)
        return;
      // Read after the request: the user may have scrolled while it was pending.
      const previousHeight = transcript?.scrollHeight ?? 0;
      const previousTop = transcript?.scrollTop ?? 0;
      const nearBottom =
        !transcript ||
        previousHeight - previousTop - transcript.clientHeight < 80;
      const previous = new Map(exchanges.map((item) => [item.id, item]));
      if (older) {
        exchanges = [
          ...data.exchanges.filter((item) => !previous.has(item.id)),
          ...exchanges,
        ];
        loadedOlder = true;
      } else {
        const updated = new Map(data.exchanges.map((item) => [item.id, item]));
        exchanges = loadedOlder
          ? [
              ...exchanges.filter((item) => !updated.has(item.id)),
              ...data.exchanges,
            ]
          : data.exchanges;
      }
      if (older || !loadedOlder) before = data.nextCursor;
      approvals = data.approvals;
      available = data.available;
      error = undefined;
      if (
        !reset &&
        !older &&
        data.exchanges.some(
          (item) =>
            previous.has(item.id) &&
            previous.get(item.id)?.status !== item.status,
        )
      )
        announcement = $messages("Chat updated.");
      await tick();
      if (attempt !== version || !transcript) return;
      if (older)
        transcript.scrollTop =
          previousTop + transcript.scrollHeight - previousHeight;
      else if (reset || nearBottom)
        transcript.scrollTop = transcript.scrollHeight;
    } catch (cause) {
      if (current.signal.aborted || attempt !== version) return;
      if (cause instanceof ApiError && cause.status === 401) onExpired();
      else error = cause;
    } finally {
      if (attempt === version) {
        refreshing = false;
        loading = false;
        markVisibleRead();
      }
    }
  }
  function selectFiles(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const files = [...(input.files ?? [])];
    const current = attachments[selected] ?? [];
    input.value = "";
    if (
      current.length + files.length > 5 ||
      files.some((file) => file.size > 10 * 1024 * 1024) ||
      [...current.map((item) => item.file), ...files].reduce(
        (n, file) => n + file.size,
        0,
      ) >
        25 * 1024 * 1024
    ) {
      selectionError = $messages(
        "Select up to 5 files, 10 MiB each and 25 MiB total.",
      );
      return;
    }
    selectionError = "";
    sendError = undefined;
    attachments[selected] = [
      ...current,
      ...files.map((file) => ({ key: crypto.randomUUID(), file })),
    ];
  }
  function removeFile(key: string) {
    attachments[selected] = (attachments[selected] ?? []).filter(
      (item) => item.key !== key,
    );
    selectionError = "";
    sendError = undefined;
  }
  function fileSize(bytes: number) {
    if (bytes < 1024)
      return new Intl.NumberFormat($formattingLocale).format(bytes) + " B";
    return (
      new Intl.NumberFormat($formattingLocale, {
        maximumFractionDigits: 1,
      }).format(bytes / 1024) + " KiB"
    );
  }
  async function send() {
    const id = selected;
    const text = drafts[id] ?? "";
    const files = attachments[id] ?? [];
    if ((!text.trim() && !files.length) || sending || !available) return;
    sending = true;
    error = undefined;
    sendError = undefined;
    selectionError = "";
    try {
      for (const [index, item] of files.entries()) {
        if (item.uploaded) continue;
        uploadStatus = $messages(
          "Uploading file {0} of {1}…",
          index + 1,
          files.length,
        );
        const uploaded = await request<{
          id: string;
          name: string;
          size: number;
        }>(`/api/agents/${encodeURIComponent(id)}/chat/files`, {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            "X-Attachment-Name": encodeURIComponent(item.file.name),
          },
          body: item.file,
        });
        const selectedFile = attachments[id]?.find(
          (file) => file.key === item.key,
        );
        if (selectedFile) selectedFile.uploaded = uploaded;
        item.uploaded = uploaded;
      }
      uploadStatus = "";
      const fileIds = files.map((item) => item.uploaded!.id);
      const retry =
        retries[id]?.text === text &&
        JSON.stringify(retries[id]?.files) === JSON.stringify(fileIds)
          ? retries[id]!
          : { text, files: fileIds, requestId: crypto.randomUUID() };
      retries[id] = retry;
      await post(
        `/api/agents/${encodeURIComponent(id)}/chat`,
        JSON.stringify(retry),
      );
      if (drafts[id] === text) drafts[id] = "";
      attachments[id] = (attachments[id] ?? []).filter(
        (item) => !files.some((sent) => sent.key === item.key),
      );
      delete retries[id];
      if (id === selected) {
        announcement = $messages("Message queued.");
        await load();
      }
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) onExpired();
      else if (id === selected) sendError = cause;
      // A removed/expired staged upload requires fresh uploads on the next attempt.
      if (cause instanceof ApiError && cause.code === "chat_files_invalid") {
        for (const file of attachments[id] ?? []) file.uploaded = undefined;
      }
    } finally {
      uploadStatus = "";
      sending = false;
    }
  }
  async function decide(id: string, allow: boolean) {
    if (deciding) return;
    const agentId = selected;
    deciding = id;
    try {
      await post(
        `/api/agents/${encodeURIComponent(agentId)}/chat/approvals/${id}`,
        JSON.stringify({ allow }),
      );
      if (agentId === selected) {
        approvals = approvals.filter((item) => item.id !== id);
        await load();
      }
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) onExpired();
      else if (agentId === selected) error = cause;
    } finally {
      deciding = "";
    }
  }
  function timestamp(at: number) {
    return new Intl.DateTimeFormat($formattingLocale, {
      dateStyle: "short",
      timeStyle: "short",
    }).format(at);
  }
  onMount(() => {
    try {
      readState = parseReadState(localStorage.getItem(unreadStorageKey));
    } catch {
      /* Storage is optional. */
    }
    void loadUpdates();
    const updatesTimer = setInterval(() => void loadUpdates(), 5000);
    const storage = (event: StorageEvent) => {
      if (event.key !== unreadStorageKey) return;
      const next = parseReadState(event.newValue);
      if (!next) return;
      saveReadState(readState ? mergeReadState(readState, next) : next);
      void loadUpdates();
    };
    const focused = () => {
      markVisibleRead();
      void loadUpdates();
    };
    window.addEventListener("storage", storage);
    window.addEventListener("focus", focused);
    richPicker = CSS.supports("appearance", "base-select");
    const timer = setInterval(() => {
      if (open && !document.hidden) void load();
    }, 2000);
    const visible = () => {
      if (!document.hidden) void loadUpdates();
      if (!document.hidden && open) void load();
      else controller?.abort();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && open && !expanded) {
        event.preventDefault();
        close();
      }
    };
    // Keep controls on the underlying page accessible when tabbing behind the window.
    const focus = (event: FocusEvent) => {
      if (
        !open ||
        expanded ||
        !(event.target instanceof HTMLElement) ||
        panel.contains(event.target) ||
        event.target === trigger
      )
        return;
      const a = panel.getBoundingClientRect();
      const b = event.target.getBoundingClientRect();
      if (
        b.width > 0 &&
        b.height > 0 &&
        b.left >= a.left &&
        b.right <= a.right &&
        b.top >= a.top &&
        b.bottom <= a.bottom
      )
        close(false);
    };
    document.addEventListener("visibilitychange", visible);
    document.addEventListener("keydown", escape);
    document.addEventListener("focusin", focus);
    return () => {
      clearInterval(timer);
      clearInterval(updatesTimer);
      updatesController?.abort();
      window.removeEventListener("storage", storage);
      window.removeEventListener("focus", focused);
      controller?.abort();
      document.removeEventListener("visibilitychange", visible);
      document.removeEventListener("keydown", escape);
      document.removeEventListener("focusin", focus);
    };
  });
</script>

<div class="fab">
  <div class="indicator">
    {#if unread.length}
      <span
        class="indicator-item badge badge-error badge-sm"
        aria-hidden="true"
        data-ui="chat-unread-count">{badgeCount(unread.length)}</span
      >
    {/if}
    <button
      bind:this={trigger}
      type="button"
      class="btn btn-accent btn-circle btn-lg"
      aria-label={unread.length
        ? `${$messages("Chat with agents")} · ${$messages("Unread messages")}: ${unread.length}`
        : $messages("Chat with agents")}
      aria-expanded={open}
      aria-controls="agent-chat"
      onclick={() => (open ? close() : void show())}
    >
      <Icon name="chat" />
    </button>
  </div>
</div>
<span class="sr-only" role="status"
  >{unread.length
    ? `${$messages("Unread messages")}: ${unread.length}`
    : ""}</span
>
<dialog
  bind:this={panel}
  id="agent-chat"
  popover="manual"
  aria-labelledby="agent-chat-title"
  class="chat-window border border-base-300 bg-base-100 text-base-content shadow-xl"
  onclose={() => {
    // A mode switch queues a close event, but the same dialog is already open again.
    if (
      open &&
      !panel.open &&
      (typeof panel.showPopover !== "function" ||
        !panel.matches(":popover-open"))
    )
      close();
  }}
>
  <div class="flex min-h-0 flex-1 flex-col">
    <header
      class="flex shrink-0 items-center gap-3 border-b border-base-300 p-4"
    >
      <h2 id="agent-chat-title" class="sr-only">
        {$messages("Chat with agents")}
      </h2>
      <button
        bind:this={sizeToggle}
        type="button"
        class="btn btn-circle"
        aria-label={$messages(expanded ? "Restore chat" : "Expand chat")}
        title={$messages(expanded ? "Restore chat" : "Expand chat")}
        onclick={() => void toggleSize()}
        ><Icon name={expanded ? "shrink" : "expand"} /></button
      >
      <div class="relative min-w-0 flex-1" data-ui="chat-agent-picker">
        <label for="chat-agent" class="sr-only">{$messages("Agent")}</label>
        <select
          id="chat-agent"
          name="agent"
          class={[
            "select w-full min-w-0",
            !richPicker && selectedAgent && "pl-12",
          ]}
          bind:value={selected}
          onchange={() => void load(true)}
          disabled={!agents.length}
        >
          {#if richPicker}
            <button
              type="button"
              class="flex min-w-0 flex-1 items-center gap-2 text-left"
            >
              {#if selectedAgent}
                {#key selectedAgent.id}<AgentAvatar
                    agentId={selectedAgent.id}
                    name={selectedAgent.name}
                    small
                  />{/key}
                <span class="truncate">{selectedAgent.name}</span>
                {#if unreadCounts[selectedAgent.id]}<span
                    class="badge badge-error badge-sm"
                    aria-label={`${$messages("Unread messages")}: ${unreadCounts[selectedAgent.id]}`}
                    >{badgeCount(unreadCounts[selectedAgent.id] ?? 0)}</span
                  >{/if}
              {/if}
            </button>
          {/if}
          {#each agents as agent (agent.id)}
            <option value={agent.id}>
              {#if richPicker}<AgentAvatar
                  agentId={agent.id}
                  name={agent.name}
                  small
                />
                <span class="min-w-0 truncate">{agent.name}</span>
                {#if unreadCounts[agent.id]}<span
                    class="badge badge-error badge-sm"
                    aria-label={`${$messages("Unread messages")}: ${unreadCounts[agent.id]}`}
                    >{badgeCount(unreadCounts[agent.id] ?? 0)}</span
                  >{/if}
              {:else}{agent.name}{unreadCounts[agent.id]
                  ? ` (${$messages("Unread messages")}: ${badgeCount(unreadCounts[agent.id] ?? 0)})`
                  : ""}{/if}
            </option>
          {/each}
        </select>
        <span
          class="pointer-events-none absolute inset-y-0 right-3 flex items-center"
          ><Icon name="chevronDown" size={16} /></span
        >
        {#if !richPicker && selectedAgent}
          <span
            class="pointer-events-none absolute inset-y-0 left-2 flex items-center"
            aria-hidden="true"
          >
            {#key selectedAgent.id}<AgentAvatar
                agentId={selectedAgent.id}
                name={selectedAgent.name}
                small
              />{/key}
          </span>
        {/if}
      </div>
      <button
        type="button"
        class="btn btn-circle btn-error btn-soft"
        aria-label={$messages("Close chat")}
        onclick={() => close()}><Icon name="close" /></button
      >
    </header>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users need to focus and scroll the transcript.) -->
    <div
      bind:this={transcript}
      class="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4"
      role="region"
      aria-label={$messages("Conversation")}
      tabindex="0"
      onscroll={() => {
        atBottom =
          transcript.scrollHeight -
            transcript.scrollTop -
            transcript.clientHeight <
          80;
        markVisibleRead();
      }}
    >
      {#if !agents.length}<p>
          {$messages("Create an agent to start chatting.")}
        </p>
      {:else if loading && !exchanges.length}<p role="status">
          <span class="loading loading-spinner loading-sm" aria-hidden="true"
          ></span>
          {$messages("Loading chat…")}
        </p>
      {:else}
        {#if before}<button
            type="button"
            class="btn mb-3 w-full"
            disabled={loading}
            onclick={() => void load(false, true)}
            >{$messages("Load older messages")}</button
          >{/if}
        {#if !exchanges.length}<p>
            {$messages("Send a message to start the conversation.")}
          </p>{/if}
        {#each exchanges as item (item.id)}
          {#if item.origin === "schedule" || item.origin === "webhook"}
            <div
              class="my-3 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]"
            >
              <p>
                {item.origin === "webhook"
                  ? $messages("Webhook")
                  : $messages("Scheduled task")} · {item.scheduleName}
              </p>
              <p>{timestamp(item.createdAt)}</p>
            </div>
          {:else}
            <div class="chat chat-end">
              <div class="chat-header">
                {$messages("You")} · {item.channel === "web"
                  ? $messages("Web")
                  : item.channel === "discord"
                    ? "Discord"
                    : item.channel === "whatsapp"
                      ? "WhatsApp"
                      : "Telegram"}
              </div>
              <div
                class="chat-bubble chat-bubble-primary max-w-full whitespace-pre-wrap [overflow-wrap:anywhere]"
              >
                {item.prompt}
                {#each (item.files ?? []).filter((file) => file.direction === "input") as file (file.id)}
                  <a
                    class="block underline [overflow-wrap:anywhere]"
                    href={file.url}
                    download
                    >{file.name} · {fileSize(file.size)} · {$messages(
                      "Download",
                    )}</a
                  >
                {/each}
                {#if item.attachment}<span class="block"
                    >{$messages("[Attachment]")}</span
                  >{/if}
              </div>
              <div class="chat-footer">{timestamp(item.createdAt)}</div>
            </div>
          {/if}
          <div class="chat chat-start">
            <div class="chat-header">
              {agents.find((agent) => agent.id === selected)?.name}
            </div>
            <div
              class="chat-bubble min-w-0 max-w-full [overflow-wrap:anywhere]"
            >
              {#if item.status === "queued" || item.status === "running"}<span
                  class="loading loading-dots loading-xs"
                  aria-hidden="true"
                ></span>
                {statuses[item.status]}{:else if item.response?.text}<Markdown
                  text={item.modeChange
                    ? translateDescription($messages, item.response.text)
                    : item.response.text}
                />{:else if item.response}{$messages(
                  "The task finished without a text response.",
                )}{:else if item.status === "completed"}{$messages(
                  "Saved response is unavailable.",
                )}{:else}{statuses[item.status]}{/if}
            </div>
            {#each (item.files ?? []).filter((file) => file.direction === "output") as file (file.id)}
              <a
                class="mb-1 block max-w-full underline [overflow-wrap:anywhere]"
                href={file.url}
                download
                >{file.name} · {fileSize(file.size)} · {$messages(
                  "Download",
                )}</a
              >
            {/each}
            {#if item.filesPending}<p class="text-sm" role="status">
                {$messages(
                  "Some files are still being transferred. The text response is saved.",
                )}
              </p>{/if}
            {#if item.finishedAt}<div class="chat-footer">
                {timestamp(item.finishedAt)}{#if item.response?.partial}
                  · {$messages("Partial response")}{/if}
              </div>{/if}
          </div>
          {#each item.notices as notice (notice.id)}<div
              class="chat chat-start"
            >
              <div
                class="chat-bubble max-w-full whitespace-pre-wrap [overflow-wrap:anywhere]"
              >
                {notice.text}
              </div>
              <div class="chat-footer">{timestamp(notice.createdAt)}</div>
            </div>{/each}
        {/each}
      {/if}
    </div>
    {#if !atBottom && exchanges.length}
      <button
        type="button"
        class="btn mx-4 mb-2 shrink-0"
        onclick={() => {
          transcript.scrollTop = transcript.scrollHeight;
          transcript.focus({ preventScroll: true });
        }}>{$messages("Jump to latest messages")}</button
      >
    {/if}
    {#if approvals.length}
      <section
        class="max-h-48 shrink-0 overflow-y-auto border-t border-base-300 p-3"
        aria-label={$messages("Approvals")}
      >
        {#each approvals as approval (approval.id)}
          <div class="alert mb-2 block">
            <p class="whitespace-pre-wrap [overflow-wrap:anywhere]">
              {approval.text}
            </p>
            <div class="mt-2 flex gap-2">
              <button
                type="button"
                class="btn"
                disabled={!!deciding}
                onclick={() => void decide(approval.id, true)}
                >{$messages("Approve")}</button
              ><button
                type="button"
                class="btn"
                disabled={!!deciding}
                onclick={() => void decide(approval.id, false)}
                >{$messages("Deny")}</button
              >
            </div>
          </div>
        {/each}
      </section>
    {/if}
    <form
      class="shrink-0 border-t border-base-300 p-3"
      onsubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      {#if errorText}<div role="alert" class="alert mb-2 block">
          <p id="chat-error">{errorText}</p>
          <button
            type="button"
            class="btn mt-2"
            disabled={sending}
            onclick={() => (sendError ? void send() : void load())}
            >{sendError
              ? $messages("Retry sending")
              : $messages("Retry")}</button
          >
        </div>{/if}
      {#if selected && !available && !loading}<p
          class="mb-2 text-sm"
          role="status"
        >
          {$messages("Start the agent to send messages.")}
        </p>{/if}
      <input
        bind:this={fileInput}
        id="chat-files"
        name="files"
        type="file"
        multiple
        hidden
        tabindex="-1"
        disabled={!selected || sending}
        onchange={selectFiles}
      />
      <p id="chat-files-hint" class="sr-only">
        {$messages("Up to 5 files · 10 MiB each · 25 MiB total")}
      </p>
      {#if selectionError}<p
          id="chat-files-error"
          role="alert"
          class="mb-2 text-sm"
        >
          {selectionError}
        </p>{/if}
      {#if (attachments[selected] ?? []).length}
        <ul
          class="mb-2 max-h-28 space-y-1 overflow-y-auto"
          aria-label={$messages("Selected files")}
        >
          {#each attachments[selected] ?? [] as item (item.key)}
            <li class="flex items-center gap-2 text-sm">
              <span class="min-w-0 flex-1 [overflow-wrap:anywhere]"
                >{item.file.name} · {fileSize(item.file.size)}</span
              >
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                disabled={sending}
                aria-label={$messages("Remove {0}", item.file.name)}
                onclick={() => removeFile(item.key)}
                >{$messages("Remove")}</button
              >
            </li>
          {/each}
        </ul>
      {/if}
      <p id="chat-files-status" class="text-sm" role="status">{uploadStatus}</p>
      <label for="chat-message" class="mb-1 block text-sm"
        >{$messages("Message")}</label
      >
      <p id="chat-hint" class="mb-2 text-xs">
        {$messages("Enter to send · Shift+Enter for a new line")}
      </p>
      <div class="flex items-end gap-2">
        <textarea
          bind:this={composer}
          id="chat-message"
          class="textarea min-h-16 min-w-0 flex-1"
          rows="2"
          maxlength="16000"
          value={drafts[selected] ?? ""}
          oninput={(event) => (drafts[selected] = event.currentTarget.value)}
          disabled={!selected}
          aria-describedby={sendError ? "chat-hint chat-error" : "chat-hint"}
          onkeydown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.isComposing
            ) {
              event.preventDefault();
              void send();
            }
          }}></textarea>
        <div class="flex flex-col gap-2">
          <button
            type="button"
            class="btn btn-ghost relative"
            aria-label={$messages("Attach files")}
            title={`${$messages("Attach files")} · ${$messages("Up to 5 files · 10 MiB each · 25 MiB total")}`}
            aria-describedby={selectionError
              ? "chat-files-hint chat-files-status chat-files-error"
              : "chat-files-hint chat-files-status"}
            disabled={!selected || sending}
            onclick={() => fileInput?.click()}
            ><Icon
              name="attach"
            />{#if (attachments[selected] ?? []).length}<span
                class="badge badge-xs badge-primary absolute -top-1 -right-1"
                aria-hidden="true">{(attachments[selected] ?? []).length}</span
              >{/if}</button
          >
          <button
            type="submit"
            class="btn"
            aria-label={$messages("Send message")}
            disabled={sending ||
              !available ||
              (!drafts[selected]?.trim() &&
                !(attachments[selected] ?? []).length)}
            >{#if sending}<span
                class="loading loading-spinner loading-sm"
                aria-hidden="true"
              ></span>{:else}<Icon name="send" />{/if}</button
          >
        </div>
      </div>
    </form>
    <p class="sr-only" role="status">{announcement}</p>
  </div>
</dialog>

<style>
  .chat-window {
    position: fixed;
    inset: auto 1rem 6rem auto;
    margin: 0;
    width: min(27rem, calc(100vw - 2rem));
    height: min(42rem, calc(100dvh - 7rem));
    max-height: calc(100dvh - 7rem);
    padding: 0;
    border-radius: var(--radius-box);
  }
  .chat-window:is([open], :popover-open) {
    display: flex;
  }
  .chat-window:not(:modal)::backdrop {
    display: none;
  }
  .chat-window form {
    display: block;
  }
  .chat-window .textarea {
    min-height: 4.5rem;
    max-height: 8rem;
  }
  @supports (appearance: base-select) {
    #chat-agent:has(> button) {
      padding: 4px 40px 4px 8px;
    }
    #chat-agent::picker(select) {
      width: anchor-size(width);
      max-height: min(20rem, 50dvh);
      overflow-y: auto;
    }
    #chat-agent option {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px;
    }
  }
  .chat-window:modal {
    inset: 0;
    margin: auto;
    width: min(72rem, calc(100vw - 3rem));
    max-width: calc(100vw - 3rem);
    height: calc(100dvh - 3rem);
    max-height: calc(100dvh - 3rem);
    overflow: hidden;
    overscroll-behavior: contain;
  }
  .chat-window:modal::backdrop {
    background: rgb(0 0 0 / 50%);
    overflow: hidden;
    overscroll-behavior: contain;
  }
  @media (width < 600px) {
    .chat-window {
      inset: 0.5rem;
      width: auto;
      height: calc(100dvh - 1rem);
      max-height: calc(100dvh - 1rem);
    }
    .chat-window:modal {
      inset: 0;
      width: 100%;
      max-width: 100%;
      height: 100dvh;
      max-height: 100dvh;
      border-radius: 0;
    }
  }
</style>
