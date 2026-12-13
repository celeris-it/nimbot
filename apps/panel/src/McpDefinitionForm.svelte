<script module lang="ts">
  type Tab =
    "general" | "environment" | "connection" | "tools" | "history" | "danger";
  const lastTabs: Record<string, Tab> = {};
</script>

<script lang="ts">
  import McpRuntime from "./McpRuntime.svelte";
  import McpHistory from "./McpHistory.svelte";
  import { messages } from "./i18n/language.js";
  import {
    ActionButton,
    Checkbox,
    Select,
    PasswordField,
    SearchField,
    Switch,
    TextField,
  } from "./components/index.js";
  import { mcpDraft, parseMcpJsonc } from "./mcp-jsonc.js";
  import { mcpSchemaFields } from "./mcp-schema-fields.js";
  import { flushSync, tick, untrack } from "svelte";
  import type {
    McpDiscoveryResult,
    McpExample,
    McpDefinitionDetail,
    McpDiagnostic,
  } from "../../server/src/panel/panel-contracts.js";
  import type { McpDiscoveredTool } from "../../server/src/mcp/mcp-discovery.js";
  import type {
    McpCatalogTool,
    McpDefinitionSettings,
  } from "../../server/src/mcp/mcp-catalog.js";

  type Settings = McpDefinitionSettings & { reviewedTools: string[] };
  let {
    definition,
    diagnostic,
    discovery,
    example,
    busy,
    save,
    saveCredential,
    discover,
    activate,
    remove,
  }: {
    definition?: McpDefinitionDetail;
    diagnostic?: McpDiagnostic;
    discovery?: McpDiscoveryResult;
    example?: McpExample;
    busy: boolean;
    save: (settings: Settings) => Promise<void>;
    saveCredential: (token: string | null) => Promise<void>;
    discover: () => Promise<void>;
    activate: () => Promise<void>;
    remove?: () => void;
  } = $props();
  const launcherLabels = {
    https: "HTTPS",
    npx: "npm (npx)",
    pnpm: "pnpm (dlx)",
    uvx: "Python (uvx)",
  } as const;
  let label = $state(untrack(() => definition?.label ?? example?.label ?? ""));
  let endpoint = $state(
    untrack(() => definition?.endpoint ?? example?.endpoint ?? ""),
  );
  let launcher = $state<"https" | "npx" | "pnpm" | "uvx">(
    untrack(() => definition?.local?.launcher ?? "https"),
  );
  let nextInputId = 0;
  const argumentRow = (value: string) => ({ id: nextInputId++, value });
  const variableRow = (name = "", value = "") => ({
    id: nextInputId++,
    name,
    value,
  });
  let argumentsList = $state(
    untrack(() => (definition?.local?.args ?? [""]).map(argumentRow)),
  );
  const savedPublicEnvironment = untrack(
    () => definition?.publicEnvironment ?? {},
  );
  let publicVariables = $state(
    untrack(() =>
      Object.entries(savedPublicEnvironment).map(([name, value]) =>
        variableRow(name, value),
      ),
    ),
  );
  const savedEnvironment = untrack(() => definition?.environment ?? {});
  const environmentEntries = (environment: Record<string, string>) =>
    Object.entries(environment).sort(([a], [b]) => a.localeCompare(b));
  let variables = $state(
    untrack(() =>
      Object.entries(savedEnvironment).map(([name, value]) =>
        variableRow(name, value),
      ),
    ),
  );
  let localError = $state<"arguments" | "environment">();
  let importOpen = $state(false);
  let saving = $state(false);

  async function addArgument() {
    const row = argumentRow("");
    argumentsList.push(row);
    await tick();
    document.getElementById(`mcp-argument-${row.id}`)?.focus();
  }

  async function addVariable(isPublic = false) {
    localError = undefined;
    const row = variableRow();
    if (isPublic) publicVariables.push(row);
    else variables.push(row);
    await tick();
    document.getElementById(`mcp-variable-name-${row.id}`)?.focus();
  }

  let jsonc = $state("");
  let imported = $state<[string, unknown][]>([]);
  let selectedImport = $state("");
  let importError = $state<"parse" | "settings">();

  function readJsonc() {
    imported = [];
    importError = undefined;
    try {
      imported = parseMcpJsonc(jsonc);
      selectedImport = imported[0]![0];
    } catch {
      importError = "parse";
    }
  }

  async function useJsonc() {
    importError = undefined;
    try {
      const draft = mcpDraft(
        selectedImport,
        imported.find(([name]) => name === selectedImport)?.[1],
      );
      label = draft.label;
      endpoint = draft.endpoint;
      enabled = draft.enabled;
      launcher = draft.local?.launcher ?? "https";
      argumentsList = (draft.local?.args ?? [""]).map(argumentRow);
      variables = Object.entries(draft.environment ?? {}).map(([name, value]) =>
        variableRow(name, value),
      );
      publicVariables = [];
      localError = undefined;
      jsonc = "";
      imported = [];
      importOpen = false;
      await tick();
      document.getElementById("integration-label")?.focus();
    } catch {
      importError = "settings";
    }
  }
  let enabled = $state(untrack(() => definition?.enabled ?? true));
  let tools = $state(
    untrack(() =>
      (definition?.tools ?? []).map((tool, id) => ({
        id,
        name: tool.name,
        access: tool.access,
        enabled: tool.enabled !== false,
        schemaOpen: !!definition?.blockedTools?.includes(tool.name),
        schema: JSON.stringify(tool.inputSchema, null, 2),
        reviewed: false,
      })),
    ),
  );
  let nextId = untrack(() => tools.length);
  let selectedToolId = $state(
    untrack(
      () =>
        (
          tools.find((tool) => definition?.blockedTools?.includes(tool.name)) ??
          tools[0]
        )?.id,
    ),
  );
  let toolFilter = $state("");
  const visibleTools = $derived(
    tools.filter((tool) =>
      tool.name.toLowerCase().includes(toolFilter.trim().toLowerCase()),
    ),
  );
  let tab = $state<Tab>(
    untrack(
      () =>
        (definition && lastTabs[definition.id]) ??
        (definition?.blockedTools?.length
          ? "tools"
          : diagnostic || definition?.credentialStatus === "required"
            ? "connection"
            : "general"),
    ),
  );
  $effect(() => {
    if (definition) lastTabs[definition.id] = tab;
  });
  let parseErrorMessage = $state<() => string>();
  const parseError = $derived(parseErrorMessage?.() ?? "");
  let credential = $state("");
  type TabItem = { id: Tab; label: string; count?: number; error?: boolean };
  const tabs: TabItem[] = $derived([
    {
      id: "general",
      label: $messages("General"),
      error: localError === "arguments",
    },
    ...(launcher === "https"
      ? []
      : [
          {
            id: "environment" as const,
            label: $messages("Environment"),
            count: publicVariables.length + variables.length,
            error: localError === "environment",
          },
        ]),
    {
      id: "connection",
      label: $messages("Connection"),
      error: definition?.credentialStatus === "required",
    },
    {
      id: "tools",
      label: $messages("Tools"),
      count: tools.length,
      error: !!parseError || !!definition?.blockedTools?.length,
    },
    { id: "history", label: $messages("History") },
    { id: "danger", label: $messages("Danger zone") },
  ]);

  function moveTab(event: KeyboardEvent) {
    const ids = tabs.map(({ id }) => id);
    const index = ids.indexOf(tab);
    const target = (
      {
        ArrowRight: index + 1,
        ArrowLeft: index - 1,
        Home: 0,
        End: ids.length - 1,
      } as Record<string, number>
    )[event.key];
    if (target === undefined) return;
    event.preventDefault();
    tab = ids[(target + ids.length) % ids.length]!;
    flushSync();
    document.getElementById(`mcp-tab-${tab}`)?.focus();
  }

  // Native validation can only focus a visible control, so the tab, tool, and
  // disclosure holding it must be shown synchronously.
  function reveal(element: Element | null) {
    if (!element) return;
    const panel = element.closest<HTMLElement>("[data-tab]");
    if (panel) tab = panel.dataset.tab as Tab;
    const tool = element.closest<HTMLElement>("[data-tool]");
    if (tool) selectedToolId = Number(tool.dataset.tool);
    flushSync();
    for (
      let disclosure = element.closest("details");
      disclosure;
      disclosure = disclosure.parentElement?.closest("details") ?? null
    )
      disclosure.open = true;
  }

  async function focusField(id: string) {
    await tick();
    const element = document.getElementById(id);
    reveal(element);
    element?.focus();
  }

  let revealingInvalid = false;
  function revealFirstInvalid(event: Event) {
    if (revealingInvalid) return;
    revealingInvalid = true;
    setTimeout(() => (revealingInvalid = false));
    reveal(event.target as Element);
  }

  const environmentChanged = $derived(
    launcher !== "https" &&
      (JSON.stringify(
        variables
          .map(({ name, value }): [string, string] => [name, value])
          .sort(([a], [b]) => a.localeCompare(b)),
      ) !== JSON.stringify(environmentEntries(savedEnvironment)) ||
        JSON.stringify(
          publicVariables
            .map(({ name, value }): [string, string] => [name, value])
            .sort(([a], [b]) => a.localeCompare(b)),
        ) !== JSON.stringify(environmentEntries(savedPublicEnvironment))),
  );
  let endpointChanged = $derived(
    launcher === "https"
      ? endpoint.trim() !== (definition?.endpoint ?? example?.endpoint)
      : launcher !== definition?.local?.launcher ||
          JSON.stringify(argumentsList.map(({ value }) => value)) !==
            JSON.stringify(definition?.local?.args),
  );
  const draftChanged = $derived(
    !!definition &&
      (label !== definition.label ||
        endpointChanged ||
        environmentChanged ||
        enabled !== definition.enabled ||
        tools.length !== definition.tools.length ||
        tools.some((tool, index) => {
          const saved = definition.tools[index];
          return (
            !saved ||
            tool.name !== saved.name ||
            tool.access !== saved.access ||
            tool.enabled !== (saved.enabled !== false) ||
            tool.schema !== JSON.stringify(saved.inputSchema, null, 2) ||
            tool.reviewed
          );
        })),
  );
  const discoveryStatus = $derived({
    timeout: $messages("Connection timed out."),
    redirect: $messages("The endpoint attempted to redirect the connection."),
    unauthorized: $messages(
      "The endpoint rejected the connection. Check the shared credential.",
    ),
    pagination_limit: $messages(
      "The MCP endpoint exceeded the four-page tool listing limit.",
    ),
    response_too_large: $messages(
      "The MCP response exceeded Nimbot’s 256 KiB limit. If the provider offers a smaller toolset, use its endpoint.",
    ),
    unavailable: $messages("The MCP endpoint is unavailable."),
    launcher_missing: $messages(
      "The MCP launcher is missing from Nimbot’s PATH.",
    ),
    startup_failed: $messages(
      "The MCP process could not start. Check the launcher arguments and package source.",
    ),
  });

  async function testConnection() {
    if (busy || draftChanged) return;
    await discover();
  }

  async function reviewTool(tool: McpDiscoveredTool) {
    if (busy || endpointChanged || environmentChanged) return;
    const existing = tools.find((entry) => entry.name === tool.name);
    const schema = JSON.stringify(tool.inputSchema, null, 2);
    let id: number;
    if (existing) {
      existing.schema = schema;
      existing.reviewed = false;
      existing.schemaOpen = true;
      id = existing.id;
    } else {
      id = nextId++;
      tools.push({
        id,
        name: tool.name,
        access: "write",
        enabled: true,
        schemaOpen: true,
        schema,
        reviewed: false,
      });
    }
    await focusField(`mcp-tool-schema-${id}`);
  }

  async function addTool() {
    const id = nextId++;
    tools.push({
      id,
      name: "",
      access: "write",
      enabled: true,
      schemaOpen: true,
      schema: '{\n  "type": "object"\n}',
      reviewed: false,
    });
    toolFilter = "";
    selectedToolId = id;
    await tick();
    document.getElementById(`mcp-tool-name-${id}`)?.focus();
  }

  async function removeTool(id: number) {
    const index = tools.findIndex((tool) => tool.id === id);
    tools = tools.filter((tool) => tool.id !== id);
    selectedToolId = tools[Math.min(index, tools.length - 1)]?.id;
    await tick();
    document.getElementById("mcp-add-tool")?.focus();
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy || saving) return;
    parseErrorMessage = undefined;
    localError = undefined;
    const parsed: McpCatalogTool[] = [];
    for (const tool of tools) {
      try {
        const schema: unknown = JSON.parse(tool.schema);
        if (typeof schema !== "object" || !schema || Array.isArray(schema))
          throw new Error($messages("Expected an object schema."));
        parsed.push({
          name: tool.name,
          access: tool.access,
          ...(!tool.enabled ? { enabled: false as const } : {}),
          inputSchema: schema as Record<string, unknown>,
        });
      } catch {
        parseErrorMessage = () =>
          $messages(
            "Enter a valid JSON schema for {0}.",
            tool.name || $messages("the unnamed tool"),
          );
        await focusField(`mcp-tool-schema-${tool.id}`);
        return;
      }
    }
    let local: McpDefinitionSettings["local"];
    let environment: McpDefinitionSettings["environment"];
    let publicEnvironment: McpDefinitionSettings["publicEnvironment"];
    if (launcher !== "https") {
      const args = argumentsList.map(({ value }) => value);
      if (!args.some((value) => value.trim())) {
        localError = "arguments";
        await focusField(`mcp-argument-${argumentsList[0]?.id}`);
        return;
      }
      local = { launcher, args };
      if (environmentChanged) {
        const allVariables = [...publicVariables, ...variables];
        const invalid = allVariables.find(
          ({ name }, index) =>
            !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name) ||
            allVariables.findIndex((variable) => variable.name === name) !==
              index,
        );
        if (invalid) {
          localError = "environment";
          await focusField(`mcp-variable-name-${invalid.id}`);
          return;
        }
        publicEnvironment = Object.fromEntries(
          publicVariables.map(({ name, value }) => [name, value]),
        );
        environment = variables.length
          ? Object.fromEntries(
              variables.map(({ name, value }) => [name, value]),
            )
          : null;
      }
    }
    saving = true;
    try {
      await save({
        label,
        endpoint: local ? "" : endpoint,
        ...(local ? { local } : {}),
        ...(environment === undefined
          ? {}
          : { environment, publicEnvironment }),
        enabled,
        tools: parsed,
        reviewedTools: tools
          .filter(
            (tool) =>
              tool.reviewed && definition?.blockedTools?.includes(tool.name),
          )
          .map((tool) => tool.name),
      });
    } finally {
      saving = false;
    }
  }
</script>

<div data-ui="mcp-editor">
  {#if definition?.blockedTools?.length}
    <p class="alert" role="alert">
      {$messages(
        "Some tools are disabled after a remote change. Review their schemas and access before approving them again.",
      )}
    </p>
  {/if}

  {#if definition}
    <div data-ui="mcp-edit-head">
      {#if definition.runtime}
        <McpRuntime status={definition.runtime} detail />
      {/if}
      <span class="badge badge-ghost">{launcherLabels[launcher]}</span>
      <Switch bind:checked={enabled}>{$messages("Enable integration")}</Switch>
    </div>
    <div
      role="tablist"
      tabindex="-1"
      aria-label={$messages("Integration settings")}
      data-ui="mcp-tabs"
      onkeydown={moveTab}
    >
      {#each tabs as item (item.id)}
        <button
          type="button"
          role="tab"
          id={`mcp-tab-${item.id}`}
          aria-controls={`mcp-panel-${item.id}`}
          aria-selected={tab === item.id}
          tabindex={tab === item.id ? 0 : -1}
          data-danger={item.id === "danger" ? "" : undefined}
          onclick={() => (tab = item.id)}
          >{item.label}{#if item.count !== undefined}<span
              data-ui="mcp-tab-count">{item.count}</span
            >{/if}{#if item.error}<span data-ui="mcp-tab-alert"
              ><span class="sr-only">{$messages("Needs attention")}</span></span
            >{/if}</button
        >
      {/each}
    </div>
  {/if}

  <form
    aria-busy={busy}
    onsubmit={submit}
    oninvalidcapture={revealFirstInvalid}
    data-ui="mcp-form"
  >
    {#snippet generalFields()}
      <label for="integration-label">{$messages("Integration name")}</label>
      <TextField
        id="integration-label"
        bind:value={label}
        maxlength={96}
        required
      />
      {#if !example && (!definition || definition.local)}
        <label for="integration-launcher">{$messages("Connection type")}</label>
        <Select id="integration-launcher" bind:value={launcher}>
          {#if !definition}<option value="https">{launcherLabels.https}</option
            >{/if}
          <option value="npx">{launcherLabels.npx}</option>
          <option value="pnpm">{launcherLabels.pnpm}</option>
          <option value="uvx">{launcherLabels.uvx}</option>
        </Select>
      {/if}
      {#if launcher === "https"}
        <label for="integration-endpoint">{$messages("HTTPS endpoint")}</label>
        <TextField
          id="integration-endpoint"
          type="url"
          bind:value={endpoint}
          maxlength={2048}
          readonly={!!example}
          required
          aria-describedby="mcp-endpoint-help"
        />
        {#if example?.requiresBearerCredential}
          <p id="mcp-endpoint-help">
            {$messages(
              "Save this integration, then add your personal access token on its edit page. Compatible tools are enabled when the connection succeeds.",
            )}
          </p>
        {:else if !example}
          <p id="mcp-endpoint-help">
            {$messages(
              "Use an endpoint you trust. Changing it removes the shared credential.",
            )}
          </p>
        {/if}
      {:else}
        <fieldset class="setup-fields">
          <legend>{$messages("Launcher arguments")}</legend>
          <p id="mcp-launcher-help">
            {$messages("Enter one argument per field in command order.")}
            {#if launcher === "pnpm"}
              {$messages(
                "Nimbot adds dlx automatically. Omit dlx and npm’s -y flag.",
              )}
            {/if}
            <br />
            {$messages("Example")}
            <code
              >{launcher !== "uvx"
                ? "@modelcontextprotocol/server-everything"
                : "mcp-server-time"}</code
            >
          </p>
          <ol data-ui="mcp-arguments">
            {#each argumentsList as argument, index (argument.id)}
              <li>
                <span aria-hidden="true">{index + 1}</span>
                <label class="sr-only" for={`mcp-argument-${argument.id}`}
                  >{$messages("Argument {0}", index + 1)}</label
                >
                <TextField
                  id={`mcp-argument-${argument.id}`}
                  class="font-mono"
                  bind:value={argument.value}
                  aria-invalid={localError === "arguments" && index === 0
                    ? "true"
                    : undefined}
                  aria-describedby={localError === "arguments" && index === 0
                    ? "mcp-argument-error"
                    : "mcp-launcher-help"}
                  oninput={() => {
                    if (localError === "arguments") localError = undefined;
                  }}
                  spellcheck={false}
                />
                {#if argumentsList.length > 1}
                  <ActionButton
                    type="button"
                    variant="ghost"
                    aria-label={$messages("Remove argument {0}", index + 1)}
                    onclick={async () => {
                      argumentsList = argumentsList.filter(
                        ({ id }) => id !== argument.id,
                      );
                      await tick();
                      document
                        .getElementById(
                          `mcp-argument-${argumentsList[Math.min(index, argumentsList.length - 1)]?.id}`,
                        )
                        ?.focus();
                    }}>{$messages("Remove")}</ActionButton
                  >
                {/if}
              </li>
            {/each}
          </ol>
          {#if localError === "arguments"}<p
              id="mcp-argument-error"
              role="alert"
            >
              {$messages("Add at least one launcher argument.")}
            </p>{/if}
          <ActionButton
            type="button"
            icon="plus"
            disabled={argumentsList.length >= 64 || busy}
            onclick={addArgument}>{$messages("Add argument")}</ActionButton
          >
        </fieldset>
      {/if}
    {/snippet}

    {#snippet environmentFields()}
      {#each [{ isPublic: true, rows: publicVariables }, { isPublic: false, rows: variables }] as group (group.isPublic)}
        <fieldset class="fieldset setup-fields" data-ui="mcp-variables">
          <legend class="fieldset-legend"
            >{group.isPublic
              ? $messages("Public environment variables (optional)")
              : $messages("Private environment variables (optional)")}</legend
          >
          <p>
            {group.isPublic
              ? $messages(
                  "Use for non-secret settings such as network names. Values are visible and may appear in tool schemas and results. Keep keys and tokens private.",
                )
              : $messages(
                  "Use for keys, tokens, and other secrets. Values are hidden and filtered from tool schemas and results.",
                )}
          </p>
          {#each group.rows as variable, index (variable.id)}
            <fieldset class="variable-row">
              <div>
                <label for={`mcp-variable-name-${variable.id}`}
                  >{$messages("Variable name")}</label
                >
                <TextField
                  id={`mcp-variable-name-${variable.id}`}
                  class="font-mono"
                  bind:value={variable.name}
                  maxlength={128}
                  spellcheck={false}
                  aria-invalid={localError === "environment"
                    ? "true"
                    : undefined}
                  aria-describedby={localError === "environment"
                    ? "mcp-variable-error"
                    : undefined}
                  oninput={() => {
                    if (localError === "environment") localError = undefined;
                  }}
                />
              </div>
              <div>
                <label for={`mcp-variable-value-${variable.id}`}
                  >{$messages("Variable value")}</label
                >
                {#if group.isPublic}
                  <TextField
                    id={`mcp-variable-value-${variable.id}`}
                    class="font-mono"
                    bind:value={variable.value}
                    autocomplete="off"
                    spellcheck={false}
                  />
                {:else}
                  <PasswordField
                    id={`mcp-variable-value-${variable.id}`}
                    bind:value={variable.value}
                    autocomplete="new-password"
                  />
                {/if}
              </div>
              <ActionButton
                type="button"
                variant="ghost"
                aria-label={group.isPublic
                  ? $messages("Remove public variable {0}", index + 1)
                  : $messages("Remove variable {0}", index + 1)}
                onclick={async () => {
                  if (group.isPublic)
                    publicVariables = publicVariables.filter(
                      ({ id }) => id !== variable.id,
                    );
                  else
                    variables = variables.filter(
                      ({ id }) => id !== variable.id,
                    );
                  await tick();
                  document
                    .getElementById(
                      group.isPublic
                        ? "mcp-add-public-variable"
                        : "mcp-add-variable",
                    )
                    ?.focus();
                }}>{$messages("Remove")}</ActionButton
              >
            </fieldset>
          {/each}
          <ActionButton
            id={group.isPublic ? "mcp-add-public-variable" : "mcp-add-variable"}
            type="button"
            icon="plus"
            disabled={publicVariables.length + variables.length >= 32 || busy}
            onclick={() => addVariable(group.isPublic)}
            >{group.isPublic
              ? $messages("Add public variable")
              : $messages("Add variable")}</ActionButton
          >
        </fieldset>
      {/each}
      {#if localError === "environment"}<p id="mcp-variable-error" role="alert">
          {$messages(
            "Use a unique variable name with letters, numbers, and underscores. Start with a letter or underscore.",
          )}
        </p>{/if}
    {/snippet}

    {#snippet connectionFields(detail: McpDefinitionDetail)}
      {#if launcher === "https"}
        <h2>{$messages("Shared credential")}</h2>
        <p id="mcp-credential-status">
          {detail.credentialStatus === "saved"
            ? $messages("Credential saved.")
            : detail.credentialStatus === "required"
              ? $messages("Credential required.")
              : $messages("No credential saved.")}
          {$messages(
            "Agents with this integration enabled use the same credential.",
          )}
        </p>
        <label for="mcp-shared-credential"
          >{$messages("Bearer credential")}</label
        >
        <PasswordField
          id="mcp-shared-credential"
          bind:value={credential}
          maxlength={4096}
          autocomplete="new-password"
          onkeydown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            if (credential && !busy && !draftChanged)
              void saveCredential(credential);
          }}
          aria-describedby="mcp-credential-status"
          disabled={busy || draftChanged}
        />
        <div class="actions">
          <ActionButton
            type="button"
            disabled={busy || draftChanged || !credential}
            onclick={() => saveCredential(credential)}
            >{detail.credentialStatus === "saved"
              ? $messages("Replace credential")
              : $messages("Save credential")}</ActionButton
          >
          {#if detail.credentialStatus === "saved"}
            <ActionButton
              type="button"
              disabled={busy || draftChanged}
              onclick={() => saveCredential(null)}
              >{$messages("Remove credential")}</ActionButton
            >
          {/if}
        </div>
        {#if draftChanged}<p>
            {$messages(
              "Save your integration changes before updating the credential or tools.",
            )}
          </p>{/if}
      {/if}
      <h2>{$messages("Connection test")}</h2>
      {#if detail.toolSetup === "pending"}
        <p>
          {$messages(
            "Tool setup is pending. Add a credential if required, or retry the connection.",
          )}
        </p>
      {/if}
      {#if draftChanged}<p>
          {$messages(
            "Save your integration changes before testing the connection.",
          )}
        </p>{/if}
      <div class="actions">
        <ActionButton
          type="button"
          icon="refresh"
          disabled={busy || draftChanged}
          onclick={testConnection}>{$messages("Test connection")}</ActionButton
        >
        <ActionButton
          type="button"
          disabled={busy || draftChanged}
          onclick={() => activate()}
          >{detail.toolSetup === "ready"
            ? $messages("Update tools")
            : detail.toolSetup === "pending"
              ? $messages("Retry tool setup")
              : $messages("Enable all tools")}</ActionButton
        >
      </div>
      {#if diagnostic && !draftChanged}
        <section aria-label={$messages("MCP diagnostic")} class="min-w-0">
          <h3>{$messages("MCP diagnostic")}</h3>
          <p>{diagnostic.message}</p>
          <dl
            class="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm"
          >
            <dt>{$messages("Attempt ID")}</dt>
            <dd class="m-0 break-all">{diagnostic.attemptId}</dd>
            <dt>{$messages("Stage")}</dt>
            <dd class="m-0">
              {{
                credentials: $messages("Loading credentials"),
                launch: $messages("Starting process"),
                initialize: $messages("Initializing connection"),
                list_tools: $messages("Listing tools"),
                call_tool: $messages("Calling tool"),
              }[diagnostic.stage]}
            </dd>
            <dt>{$messages("Elapsed time")}</dt>
            <dd class="m-0">{diagnostic.elapsedMs} ms</dd>
            {#if diagnostic.exitCode !== undefined}<dt>
                {$messages("Exit code")}
              </dt>
              <dd class="m-0">{diagnostic.exitCode}</dd>{/if}
            {#if diagnostic.signal}<dt>{$messages("Exit signal")}</dt>
              <dd class="m-0">{diagnostic.signal}</dd>{/if}
            {#if diagnostic.errorCode !== undefined}<dt>
                {$messages("Error code")}
              </dt>
              <dd class="m-0">{diagnostic.errorCode}</dd>{/if}
            {#if diagnostic.httpStatus !== undefined}<dt>
                {$messages("HTTP status")}
              </dt>
              <dd class="m-0">{diagnostic.httpStatus}</dd>{/if}
          </dl>
          {#if diagnostic.detail}<pre
              class="min-w-0 whitespace-pre-wrap break-words font-mono text-sm">{diagnostic.detail}</pre>{/if}
          {#if diagnostic.truncated}<p>
              {$messages("Diagnostic output was truncated.")}
            </p>{/if}
        </section>
      {/if}
      {#if discovery && !endpointChanged}
        {#if discovery.status === "connected"}
          <p role="status">
            {$messages("Connected.")}
            {discovery.tools.length
              ? $messages(
                  "New compatible tools are enabled automatically. You can disable them below.",
                )
              : $messages("No supported tools were found.")}
          </p>
          {#if discovery.tools.length}
            <ul class="discovered">
              {#each discovery.tools as tool (tool.name)}
                <li>
                  <code>{tool.name}</code>
                  <ActionButton
                    type="button"
                    disabled={busy}
                    onclick={() => reviewTool(tool)}
                  >
                    {tools.some(({ name }) => name === tool.name)
                      ? $messages("Review schema")
                      : $messages("Review tool")}
                  </ActionButton>
                </li>
              {/each}
            </ul>
          {/if}
        {:else}
          <p role="status">
            {example && discovery.status === "unauthorized"
              ? $messages(
                  "The endpoint rejected the connection without credentials.",
                )
              : discoveryStatus[discovery.status]}
          </p>
        {/if}
      {/if}
    {/snippet}

    {#snippet toolEditor()}
      <div data-ui="mcp-tools">
        {#if tools.length === 0}
          <p>{$messages("No tools selected.")}</p>
        {:else}
          <div data-ui="mcp-tool-index">
            {#if tools.length > 8}
              <SearchField
                label={$messages("Filter tools")}
                placeholder={$messages("Filter {0} tools", tools.length)}
                bind:value={toolFilter}
              />
            {/if}
            <ul aria-label={$messages("Tools")}>
              {#each visibleTools as tool (tool.id)}
                {@const blocked = definition?.blockedTools?.includes(tool.name)}
                <li>
                  <button
                    type="button"
                    data-ui="mcp-tool-entry"
                    aria-current={tool.id === selectedToolId
                      ? "true"
                      : undefined}
                    onclick={() => (selectedToolId = tool.id)}
                  >
                    <span data-ui="mcp-tool-entry-name"
                      >{tool.name || $messages("New tool")}</span
                    >
                    {#if blocked}
                      <span class="badge badge-soft badge-warning badge-sm"
                        >{$messages("Needs review")}</span
                      >
                    {:else if !tool.enabled}
                      <span class="badge badge-soft badge-neutral badge-sm"
                        >{$messages("Disabled")}</span
                      >
                    {/if}
                    <span
                      class={[
                        "badge badge-soft badge-sm",
                        tool.access === "read" ? "badge-info" : "badge-warning",
                      ]}
                      >{tool.access === "read"
                        ? $messages("Read")
                        : $messages("Write")}</span
                    >
                  </button>
                </li>
              {/each}
            </ul>
            {#if toolFilter && visibleTools.length === 0}
              <p class="text-muted" role="status">
                {$messages("No tools match this filter.")}
              </p>
            {/if}
          </div>
          <div data-ui="mcp-tool-detail">
            {#each tools as tool (tool.id)}
              {@const fields = mcpSchemaFields(tool.schema)}
              {@const blocked = definition?.blockedTools?.includes(tool.name)}
              <fieldset
                data-tool={tool.id}
                hidden={tool.id !== selectedToolId}
                aria-label={tool.name || $messages("New tool")}
              >
                <div data-ui="mcp-tool-head">
                  <h3>{tool.name || $messages("New tool")}</h3>
                  {#if definition?.tools.some(({ name }) => name === tool.name)}
                    <Switch bind:checked={tool.enabled} disabled={busy}
                      >{$messages("Enable tool")}</Switch
                    >
                  {/if}
                </div>
                <label for={`mcp-tool-name-${tool.id}`}
                  >{$messages("Tool name")}</label
                >
                <TextField
                  id={`mcp-tool-name-${tool.id}`}
                  class="font-mono"
                  bind:value={tool.name}
                  readonly={!!example}
                  oninput={() => (tool.reviewed = false)}
                  maxlength={128}
                  required
                />
                <label for={`mcp-tool-access-${tool.id}`}
                  >{$messages("Access")}</label
                >
                <Select
                  id={`mcp-tool-access-${tool.id}`}
                  bind:value={tool.access}
                  onchange={() => (tool.reviewed = false)}
                >
                  <option value="write">{$messages("Write or unknown")}</option>
                  <option value="read">{$messages("Read only")}</option>
                </Select>
                <h4>{$messages("Arguments")}</h4>
                {#if fields === undefined}
                  <p class="text-warning">
                    {$messages(
                      "Enter a valid JSON schema to list its arguments.",
                    )}
                  </p>
                {:else if fields.length === 0}
                  <p class="text-muted">
                    {$messages("This tool takes no arguments.")}
                  </p>
                {:else}
                  <table data-ui="mcp-tool-arguments">
                    <thead>
                      <tr>
                        <th scope="col">{$messages("Name")}</th>
                        <th scope="col">{$messages("Type")}</th>
                        <th scope="col"
                          ><span class="sr-only">{$messages("Required")}</span
                          ></th
                        >
                      </tr>
                    </thead>
                    <tbody>
                      {#each fields as field (field.name)}
                        <tr>
                          <td class="font-mono">{field.name}</td>
                          <td class="text-muted">{field.type}</td>
                          <td
                            >{field.required
                              ? $messages("Required")
                              : $messages("Optional")}</td
                          >
                        </tr>
                      {/each}
                    </tbody>
                  </table>
                {/if}
                <details bind:open={tool.schemaOpen}>
                  <summary>{$messages("Edit schema JSON")}</summary>
                  <label for={`mcp-tool-schema-${tool.id}`}
                    >{$messages("Argument schema (JSON)")}</label
                  >
                  <textarea
                    class="textarea"
                    id={`mcp-tool-schema-${tool.id}`}
                    bind:value={tool.schema}
                    readonly={!!example}
                    oninput={() => (tool.reviewed = false)}
                    rows="8"
                    maxlength={16384}
                    spellcheck="false"
                    required></textarea>
                </details>
                {#if blocked}
                  <p id={`mcp-tool-review-help-${tool.id}`}>
                    {$messages(
                      "Disabled pending review. Test the connection to retrieve the current schema, then review the schema and access above.",
                    )}
                  </p>
                  <Checkbox
                    bind:checked={tool.reviewed}
                    disabled={busy}
                    aria-describedby={`mcp-tool-review-help-${tool.id}`}
                    >{$messages("I reviewed the schema and access for")}
                    {tool.name}</Checkbox
                  >
                {/if}
                {#if !definition?.tools.some(({ name }) => name === tool.name)}
                  <div class="actions">
                    <ActionButton
                      type="button"
                      variant="ghost"
                      disabled={busy}
                      onclick={() => removeTool(tool.id)}
                      >{$messages("Remove tool")}</ActionButton
                    >
                  </div>
                {/if}
              </fieldset>
            {/each}
          </div>
        {/if}
      </div>
      {#if !example}
        <ActionButton
          id="mcp-add-tool"
          type="button"
          icon="plus"
          disabled={busy}
          onclick={addTool}>{$messages("Add tool")}</ActionButton
        >
      {/if}
    {/snippet}

    {#if definition}
      {#each tabs.filter(({ id }) => id !== "history") as item (item.id)}
        <div
          role="tabpanel"
          id={`mcp-panel-${item.id}`}
          aria-labelledby={`mcp-tab-${item.id}`}
          data-tab={item.id}
          data-ui="mcp-panel"
          hidden={tab !== item.id}
        >
          {#if item.id === "general"}
            {@render generalFields()}
          {:else if item.id === "environment"}
            {@render environmentFields()}
          {:else if item.id === "connection"}
            {@render connectionFields(definition)}
          {:else if item.id === "tools"}
            {@render toolEditor()}
          {:else}
            <h2>{$messages("Delete integration")}</h2>
            <p>
              {$messages(
                "Removes {0}, its tools, and its shared credential for all agents. You can’t undo this.",
                definition.label,
              )}
            </p>
            <div class="actions">
              <ActionButton
                variant="danger"
                icon="trash"
                disabled={busy || !remove}
                onclick={() => remove?.()}
                >{$messages("Delete integration")}</ActionButton
              >
            </div>
          {/if}
        </div>
      {/each}
    {:else}
      {#if !example}
        <details class="import-settings" bind:open={importOpen}>
          <summary>{$messages("Import MCP configuration (JSONC)")}</summary>
          <label for="mcp-jsonc">{$messages("MCP configuration")}</label>
          <textarea
            class="textarea"
            id="mcp-jsonc"
            bind:value={jsonc}
            oninput={() => {
              imported = [];
              importError = undefined;
            }}
            maxlength={65536}
            spellcheck="false"
            rows="6"></textarea>
          <ActionButton
            type="button"
            disabled={busy || !jsonc.trim()}
            onclick={readJsonc}
          >
            {$messages("Read configuration")}
          </ActionButton>
          {#if imported.length}
            <label for="mcp-import-server"
              >{$messages("Server to import")}</label
            >
            <Select id="mcp-import-server" bind:value={selectedImport}>
              {#each imported as [name] (name)}<option value={name}
                  >{name}</option
                >{/each}
            </Select>
            <ActionButton type="button" disabled={busy} onclick={useJsonc}>
              {$messages("Use configuration")}
            </ActionButton>
          {/if}
          {#if importError}
            <p role="alert">
              {importError === "parse"
                ? $messages(
                    "Paste valid JSONC with at least one named MCP server.",
                  )
                : $messages(
                    "This entry uses unsupported MCP settings. Check its command, working directory, environment, or authentication options.",
                  )}
            </p>
          {/if}
        </details>
      {/if}
      {@render generalFields()}
      {#if launcher !== "https"}{@render environmentFields()}{/if}
      {#if !example}<Switch bind:checked={enabled}
          >{$messages("Enable integration")}</Switch
        >{/if}
      {#if !example?.requiresBearerCredential}
        <p>
          {$messages(
            "Compatible tools are enabled when the connection succeeds.",
          )}
        </p>
      {/if}
      {#if launcher !== "https"}
        <details class="setup-fields">
          <summary>{$messages("Configure tools manually (optional)")}</summary>
          {@render toolEditor()}
        </details>
      {:else}
        <h2>{$messages("Approved tools")}</h2>
        {@render toolEditor()}
      {/if}
    {/if}

    <div data-ui="mcp-save-bar" hidden={tab === "history"}>
      {#if parseError}<p role="alert">{parseError}</p>{/if}
      {#if definition}
        <p role="status" data-changed={draftChanged ? "" : undefined}>
          {draftChanged
            ? $messages("Unsaved changes")
            : $messages("All changes saved")}
        </p>
      {/if}
      <ActionButton variant="primary" type="submit" disabled={busy}>
        {saving ? $messages("Saving…") : $messages("Save integration")}
      </ActionButton>
    </div>
    {#if saving && !definition && launcher !== "https"}
      <p role="status">
        {$messages(
          "Saving and checking the connection. A first download can take up to 90 seconds.",
        )}
      </p>
    {/if}
  </form>
  {#if definition}
    <div
      role="tabpanel"
      id="mcp-panel-history"
      aria-labelledby="mcp-tab-history"
      hidden={tab !== "history"}
    >
      <McpHistory definitionId={definition.id} />
    </div>
  {/if}
</div>

<style>
  fieldset {
    display: grid;
    gap: 8px;
    min-width: 0;
  }
  textarea {
    font-family: monospace;
  }
  .setup-fields {
    min-width: 0;
  }
  .setup-fields summary,
  .import-settings summary {
    min-height: 32px;
    cursor: pointer;
    font-weight: 600;
  }
  .setup-fields > :global(:not(summary, legend)) {
    margin-block: 4px;
  }
  .setup-fields legend {
    font-size: 0.8rem;
    font-weight: 600;
  }
  .setup-fields code {
    overflow-wrap: anywhere;
  }
  .variable-row > div {
    display: grid;
    gap: 4px;
    min-width: 0;
  }
  @media (min-width: 40rem) {
    .variable-row {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
      align-items: end;
    }
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .discovered {
    padding: 0;
    list-style: none;
  }
  .discovered li {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    overflow-wrap: anywhere;
  }
</style>
