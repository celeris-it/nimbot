<script lang="ts">
  import { messages, formattingLocale } from "../i18n/language.js";
  import { tick, untrack } from "svelte";
  import {
    ActionButton,
    Icon,
    PasswordField,
    StatusBadge,
    TextField,
    type TabItem,
  } from "../components/index.js";
  import type { AgentDetail } from "../../../server/src/panel/panel-contracts.js";
  import type { ApiError } from "../api.js";
  import ChannelHeading from "./ChannelHeading.svelte";
  import ChannelSheet from "./ChannelSheet.svelte";
  import SetupSteps from "./SetupSteps.svelte";
  let {
    agent,
    busy,
    action,
    refresh,
  }: {
    agent: AgentDetail;
    busy: boolean;
    refresh: () => void;
    action: (
      kind: "save" | "remove" | "test",
      fields: Record<string, string>,
      handleSaveError?: (error: ApiError) => boolean,
    ) => Promise<boolean | undefined>;
  } = $props();
  type Field = "phone" | "owner" | "token" | "secret";
  const whatsapp = $derived(agent.whatsapp!);
  let phoneNumberId = $state(
    untrack(() => agent.whatsapp?.connection?.phoneNumberId ?? ""),
  );
  let ownerNumber = $state(
    untrack(() => agent.whatsapp?.connection?.ownerId ?? ""),
  );
  let accessToken = $state("");
  let appSecret = $state("");
  let fieldError = $state<{ field: Field; error: ApiError }>();
  let requestId = $state("");
  let confirmation = $state("");
  let section: HTMLElement;
  type Tab = "overview" | "webhook" | "credentials" | "guide" | "danger";
  let tab = $state<Tab>("overview");
  const tabs: TabItem<Tab>[] = $derived([
    {
      id: "overview",
      label: $messages("Overview"),
      alert: !!whatsapp.status && !whatsapp.status.windowOpen,
    },
    {
      id: "webhook",
      label: $messages("Webhook"),
      alert: !whatsapp.publicHttps,
    },
    { id: "credentials", label: $messages("Credentials") },
    { id: "guide", label: $messages("Setup guide") },
    { id: "danger", label: $messages("Danger zone"), danger: true },
  ]);
  let wasConnected = untrack(() => !!agent.whatsapp?.connection);
  $effect.pre(() => {
    const connected = !!agent.whatsapp?.connection;
    if (connected === wasConnected) return;
    wasConnected = connected;
    tab = "overview";
    if (
      document.activeElement === document.body ||
      section.contains(document.activeElement)
    ) {
      void tick().then(() =>
        document.getElementById("whatsapp-connection")?.focus(),
      );
    }
  });
  const lastInbound = $derived(
    whatsapp.status?.lastInboundAt
      ? new Intl.DateTimeFormat($formattingLocale, {
          dateStyle: "medium",
          timeStyle: "short",
        }).format(whatsapp.status.lastInboundAt)
      : undefined,
  );
  async function copy(value: string) {
    await navigator.clipboard?.writeText(value).catch(() => {});
  }
  async function testDelivery(newRequest: boolean) {
    if (busy) return;
    if (newRequest || !requestId) requestId = crypto.randomUUID();
    await action("test", { requestId });
  }
  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    fieldError = undefined;
    const saved = await action(
      "save",
      { phoneNumberId, ownerNumber, accessToken, appSecret },
      (error) => {
        switch (error.code) {
          case "whatsapp_phone_number_id_invalid":
          case "whatsapp_number_already_assigned":
            fieldError = { field: "phone", error };
            return true;
          case "whatsapp_owner_invalid":
          case "whatsapp_owner_is_agent_number":
            fieldError = { field: "owner", error };
            return true;
          case "whatsapp_credentials_rejected":
          case "whatsapp_access_token_invalid":
            fieldError = { field: "token", error };
            return true;
          case "whatsapp_app_secret_invalid":
            fieldError = { field: "secret", error };
            return true;
          default:
            return false;
        }
      },
    );
    if (saved) {
      accessToken = "";
      appSecret = "";
      tab = "overview";
    }
    if (fieldError) {
      const { field } = fieldError;
      await tick();
      section.querySelector<HTMLInputElement>(`#whatsapp-${field}`)?.focus();
    }
  }
  async function remove(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    await action("remove", { confirm: confirmation });
    confirmation = "";
  }
</script>

{#snippet error(field: Field)}
  {#if fieldError?.field === field}
    <p id={`whatsapp-${field}-error`} class="whatsapp-field-error" role="alert">
      {fieldError.error.display($messages)}
    </p>
  {/if}
{/snippet}

{#snippet webhook()}
  <dl data-ui="channel-ledger">
    <div>
      <dt>{$messages("Callback URL")}</dt>
      <dd><code class="wrap-anywhere">{whatsapp.webhookUrl}</code></dd>
      <dd>
        <ActionButton onclick={() => copy(whatsapp.webhookUrl)}
          ><Icon name="copy" size={16} />{$messages(
            "Copy callback URL",
          )}</ActionButton
        >
      </dd>
    </div>
    {#if whatsapp.connection}
      {@const verifyToken = whatsapp.connection.verifyToken}
      <div>
        <dt>{$messages("Verify token")}</dt>
        <dd><code class="wrap-anywhere">{verifyToken}</code></dd>
        <dd>
          <ActionButton onclick={() => copy(verifyToken)}
            ><Icon name="copy" size={16} />{$messages(
              "Copy verify token",
            )}</ActionButton
          >
        </dd>
      </div>
    {/if}
  </dl>
  {#if !whatsapp.publicHttps}
    <p role="note" data-ui="channel-callout">
      <Icon name="alert" size={18} /><span
        >{$messages(
          "Meta delivers webhooks only to a public HTTPS URL. Set PANEL_URL to this installation's public HTTPS address before subscribing.",
        )}</span
      >
    </p>
  {/if}
{/snippet}

{#snippet credentials()}
  <form onsubmit={save} aria-busy={busy} aria-describedby="form-error">
    <label for="whatsapp-phone">{$messages("Phone number ID")}</label>
    <TextField
      id="whatsapp-phone"
      name="phoneNumberId"
      inputmode="numeric"
      pattern={"[1-9][0-9]{4,19}"}
      maxlength={20}
      required
      readonly={busy}
      bind:value={phoneNumberId}
      aria-invalid={fieldError?.field === "phone" || undefined}
      aria-describedby={fieldError?.field === "phone"
        ? "whatsapp-phone-error"
        : undefined}
      oninput={() => {
        if (fieldError?.field === "phone") fieldError = undefined;
      }}
    />
    {@render error("phone")}
    <label for="whatsapp-owner">{$messages("Owner's WhatsApp number")}</label>
    <p id="whatsapp-owner-help">
      {$messages(
        "Include the country code. Nimbot accepts messages from this number only.",
      )}
    </p>
    <TextField
      id="whatsapp-owner"
      name="ownerNumber"
      inputmode="tel"
      maxlength={30}
      required
      readonly={busy}
      bind:value={ownerNumber}
      aria-invalid={fieldError?.field === "owner" || undefined}
      aria-describedby={fieldError?.field === "owner"
        ? "whatsapp-owner-error whatsapp-owner-help"
        : "whatsapp-owner-help"}
      oninput={() => {
        if (fieldError?.field === "owner") fieldError = undefined;
      }}
    />
    {@render error("owner")}
    <label for="whatsapp-token">{$messages("Access token")}</label>
    <PasswordField
      id="whatsapp-token"
      name="accessToken"
      autocomplete="off"
      maxlength={2048}
      required
      readonly={busy}
      bind:value={accessToken}
      aria-invalid={fieldError?.field === "token" || undefined}
      aria-describedby={fieldError?.field === "token"
        ? "whatsapp-token-error"
        : undefined}
      oninput={() => {
        if (fieldError?.field === "token") fieldError = undefined;
      }}
    />
    {@render error("token")}
    <label for="whatsapp-secret">{$messages("App Secret")}</label>
    <PasswordField
      id="whatsapp-secret"
      name="appSecret"
      autocomplete="off"
      maxlength={128}
      required
      readonly={busy}
      bind:value={appSecret}
      aria-invalid={fieldError?.field === "secret" || undefined}
      aria-describedby={fieldError?.field === "secret"
        ? "whatsapp-secret-error"
        : undefined}
      oninput={() => {
        if (fieldError?.field === "secret") fieldError = undefined;
      }}
    />
    {@render error("secret")}
    <ActionButton variant="primary" type="submit" disabled={busy}
      ><Icon name="link" size={16} />{busy
        ? $messages("Saving…")
        : whatsapp.connection
          ? $messages("Replace WhatsApp connection")
          : $messages("Connect WhatsApp")}</ActionButton
    >
  </form>
{/snippet}

{#snippet guide(complete: boolean)}
  {#snippet createApp()}
    <p>
      {$messages("In")}
      <a
        class="underline"
        href="https://developers.facebook.com/apps"
        target="_blank"
        rel="noopener noreferrer">{$messages("Meta for Developers")}</a
      >{$messages(
        ", create a Business app, add WhatsApp, and copy the Phone number ID from API Setup.",
      )}
    </p>
  {/snippet}
  {#snippet createToken()}
    <p>
      {$messages(
        "Create a system user in Meta Business Settings and generate a permanent token with whatsapp_business_messaging permission.",
      )}
    </p>
  {/snippet}
  {#snippet copySecret()}
    <p>{$messages("Copy the App Secret from App settings > Basic.")}</p>
  {/snippet}
  {#snippet subscribe()}
    <p>
      {$messages(
        "Save the connection here, then enter the callback URL and verify token in WhatsApp > Configuration and subscribe to the messages field.",
      )}
    </p>
  {/snippet}
  <SetupSteps
    id={complete ? "whatsapp-guide" : "whatsapp-setup"}
    {complete}
    label={$messages("Set up the WhatsApp Cloud API")}
    steps={[
      { title: $messages("Create the Meta app"), body: createApp },
      { title: $messages("Generate a permanent token"), body: createToken },
      { title: $messages("Copy the App Secret"), body: copySecret },
      { title: $messages("Subscribe the webhook"), body: subscribe },
    ]}
  />
{/snippet}

<ChannelHeading
  id="whatsapp-connection"
  brand="whatsapp"
  title={$messages("WhatsApp connection")}
  {busy}
  {refresh}
/>
<section
  bind:this={section}
  data-ui="agent-channels"
  aria-label={$messages("WhatsApp connection")}
>
  {#if whatsapp.connection}
    {@const connection = whatsapp.connection}
    <ChannelSheet
      brand="whatsapp"
      title={`+${connection.displayNumber}`}
      headingId="whatsapp-number"
      {tabs}
      bind:selected={tab}
    >
      {#snippet meta()}
        {#if whatsapp.status}
          <StatusBadge
            tone={whatsapp.status.state === "connected" ? "good" : "neutral"}
            label={whatsapp.status.state === "connected"
              ? $messages("Receiving messages")
              : $messages("Agent stopped")}
          />
        {/if}
      {/snippet}
      {#snippet panel(id)}
        {#if id === "overview"}
          <dl data-ui="channel-ledger">
            <div>
              <dt>{$messages("WhatsApp owner")}</dt>
              <dd data-ui="channel-identifier">+{connection.ownerId}</dd>
            </div>
            {#if whatsapp.status}
              <div>
                <dt>{$messages("Last message from owner")}</dt>
                <dd>{lastInbound ?? $messages("None yet")}</dd>
              </div>
              <div>
                <dt>{$messages("24-hour window")}</dt>
                <dd>
                  <StatusBadge
                    tone={whatsapp.status.windowOpen ? "good" : "warning"}
                    label={whatsapp.status.windowOpen
                      ? $messages("Open")
                      : $messages("Closed")}
                  />
                </dd>
              </div>
            {/if}
          </dl>
          {#if whatsapp.status && !whatsapp.status.windowOpen}
            <p data-ui="channel-callout">
              <Icon name="alert" size={18} /><span
                >{$messages(
                  "Send any message to the agent's WhatsApp number from the owner's phone to open the window.",
                )}</span
              >
            </p>
          {/if}
          <p data-ui="channel-callout" data-tone="info">
            <Icon name="clock" size={18} /><span
              >{$messages(
                "WhatsApp only allows replies within 24 hours of your last message to the agent. Outside that window Nimbot does not reply on WhatsApp; results stay in the panel.",
              )}</span
            >
          </p>
          <div class="button-row">
            <ActionButton
              variant="primary"
              disabled={busy}
              onclick={() => testDelivery(true)}
              ><Icon name="send" size={16} />{$messages(
                "Send WhatsApp test",
              )}</ActionButton
            >
            {#if requestId}
              <ActionButton disabled={busy} onclick={() => testDelivery(false)}
                ><Icon name="refresh" size={16} />{$messages(
                  "Check last test status",
                )}</ActionButton
              >
            {/if}
          </div>
        {:else if id === "webhook"}
          {@render webhook()}
        {:else if id === "credentials"}
          <h3>{$messages("Change WhatsApp credentials")}</h3>
          {@render credentials()}
        {:else if id === "guide"}
          {@render guide(true)}
        {:else}
          <h3>{$messages("Disconnect WhatsApp")}</h3>
          <p class="text-muted">
            {$messages(
              "Disconnecting WhatsApp keeps the agent, its files and its history. Remove the webhook in Meta as well.",
            )}
          </p>
          <form
            onsubmit={remove}
            aria-busy={busy}
            aria-describedby="form-error"
          >
            <label for="whatsapp-confirm"
              >{$messages("Type")}
              {agent.id}
              {$messages("to confirm removal")}</label
            >
            <TextField
              id="whatsapp-confirm"
              name="confirm"
              autocomplete="off"
              required
              bind:value={confirmation}
            />
            <ActionButton
              variant="danger"
              type="submit"
              disabled={busy || confirmation !== agent.id}
              ><Icon name="trash" size={16} />{$messages(
                "Remove WhatsApp connection",
              )}</ActionButton
            >
          </form>
        {/if}
      {/snippet}
    </ChannelSheet>
  {:else}
    <ChannelSheet
      brand="whatsapp"
      title={$messages("Set up the WhatsApp Cloud API")}
      headingId="whatsapp-setup-heading"
    >
      {#snippet meta()}
        <span>{$messages("WhatsApp is not configured.")}</span>
        <span
          >{$messages(
            "You'll need a Meta business app with a WhatsApp phone number, a permanent access token, the App Secret, and a public HTTPS URL for this installation.",
          )}</span
        >
      {/snippet}
      <div data-ui="channel-setup">
        <div data-ui="channel-setup-guide">
          {@render guide(false)}
          <p data-ui="channel-callout" data-tone="info">
            <Icon name="clock" size={18} /><span
              >{$messages(
                "WhatsApp only allows replies within 24 hours of your last message to the agent. Outside that window Nimbot does not reply on WhatsApp; results stay in the panel.",
              )}</span
            >
          </p>
        </div>
        <section aria-labelledby="whatsapp-connect-heading">
          <h3 id="whatsapp-connect-heading">
            {$messages("Connect WhatsApp")}
          </h3>
          {@render credentials()}
          <h3>{$messages("Callback URL")}</h3>
          {@render webhook()}
        </section>
      </div>
    </ChannelSheet>
  {/if}
</section>

<style>
  .whatsapp-field-error {
    color: var(--color-error);
  }
</style>
