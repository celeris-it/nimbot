import { localConfiguration, isLocalProvider } from "./opencode-local.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  effortId,
  type EngineModels,
  type ModelAdmission,
  type ModelCheck,
  type ModelReference,
  type ModelSelection,
} from "./engine-usage.js";
import { readOpenCodeCredentials } from "./opencode-auth.js";
import { OpenCodeStartupError, type OpenCodeRequest } from "./opencode-api.js";

const apiModelRef = z.object({
  providerID: z.string().min(1).max(256),
  id: z.string().min(1).max(256),
});
const catalog = z.object({
  data: z.array(
    apiModelRef.extend({
      enabled: z.boolean(),
      capabilities: z
        .object({
          tools: z.boolean().optional(),
          input: z.array(z.string()).optional(),
        })
        .optional(),
      name: z.string().min(1),
      variants: z.array(z.object({ id: z.string() })).default([]),
      cost: z.array(z.object({ input: z.number().nonnegative() })).optional(),
      settings: z.object({ baseURL: z.string().optional() }).optional(),
    }),
  ),
});
const defaultModel = z.object({ data: apiModelRef.nullable() });
const configDocuments = z.array(
  z.object({
    info: z
      .object({
        model: z
          .union([
            z.string(),
            z.object({
              providerID: z.string(),
              model: z.string(),
              variant: z.string().optional(),
            }),
          ])
          .optional(),
      })
      .optional(),
  }),
);
const meter = z.object({
  percent: z.number().min(0).max(100),
  limited: z.boolean(),
  resetsAt: z.int().nonnegative(),
});
const limits = z.object({
  data: z
    .object({
      go: z
        .object({ rolling: meter, weekly: meter, monthly: meter })
        .optional(),
      budgets: z.array(
        z.object({
          id: z.string(),
          limit: z.number().nonnegative(),
          spent: z.number().nonnegative(),
          per: z.enum(["set", "model"]),
          coverage: z.enum(["all", "models"]),
          models: z.array(
            z.object({
              providerID: z.string(),
              modelID: z.string(),
              spent: z.number().nonnegative().optional(),
            }),
          ),
          resetsAt: z.int().nonnegative(),
        }),
      ),
    })
    .nullable(),
});

function reference(model: z.infer<typeof apiModelRef>): ModelReference {
  return { providerId: model.providerID, modelId: model.id };
}

const providerList = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      canonical: z.string().optional(),
      integrationID: z.string().optional(),
      settings: z.object({ baseURL: z.string().optional() }).optional(),
    }),
  ),
});

function isDirectOpenAI(endpoint: string | undefined) {
  if (endpoint === undefined) return true;
  return /^https:\/\/(?:api\.openai\.com(?:\/v1)?|chatgpt\.com\/backend-api(?:\/codex)?)\/?$/.test(
    endpoint,
  );
}

function quotaSource(
  providerId: string,
  endpoint: string | undefined,
  provider?: z.infer<typeof providerList>["data"][number],
) {
  const base = endpoint ?? provider?.settings?.baseURL;
  const url = base && URL.canParse(base) ? new URL(base) : undefined;
  const hostedPath = url?.origin === "https://opencode.ai" ? url.pathname : "";
  if (
    providerId === "opencode-go" ||
    provider?.integrationID === "opencode-go" ||
    /^\/(?:inference\/go|zen\/go\/v1)(?:\/|$)/.test(hostedPath) ||
    (provider?.integrationID === "opencode" &&
      provider.canonical === "opencode-go")
  )
    return "go";
  if (
    providerId === "opencode" ||
    provider?.integrationID === "opencode" ||
    /^\/(?:inference|zen\/v1)(?:\/|$)/.test(hostedPath)
  )
    return "console";
  return undefined;
}

function sameModel(left: ModelReference | null, right: ModelReference | null) {
  return (
    left?.providerId === right?.providerId && left?.modelId === right?.modelId
  );
}

function listModels(value: unknown) {
  const connections: Record<string, unknown> =
    localConfiguration()?.connections ?? {};
  return catalog
    .parse(value)
    .data.filter(
      (model) => model.enabled && connections[model.providerID] !== null,
    );
}

function efforts(model: { variants: { id: string }[] }) {
  return [...new Set(model.variants.map(({ id }) => id))].filter(
    (id) => effortId.safeParse(id).success,
  );
}

async function defaultEffort(request: OpenCodeRequest, model: ModelReference) {
  // The default catalog entry contains every variant, but the chosen one is in
  // the highest-priority configuration document that specifies a model.
  const documents = configDocuments.parse(await request("/api/config"));
  const configured = documents.findLast(({ info }) => info?.model)?.info?.model;
  if (typeof configured === "string") {
    const [base, variant] = configured.split("#");
    return base === `${model.providerId}/${model.modelId}`
      ? variant
      : undefined;
  }
  if (
    configured?.providerID === model.providerId &&
    configured.model === model.modelId
  )
    return configured.variant;
  return undefined;
}

export function quotaWindows(
  raw: unknown,
  model: ModelReference,
  go = model.providerId === "opencode-go",
) {
  const { data } = limits.parse(raw);
  if (!data) return [];
  if (go) {
    return data.go
      ? Object.entries(data.go).map(([name, window]) => ({
          name: `Go ${name}`,
          usedPercent: window.percent,
          exhausted: window.limited,
          resetsAt: window.resetsAt,
        }))
      : [];
  }
  return data.budgets.flatMap((budget) => {
    const matched = budget.models.find(
      (item) =>
        item.providerID === model.providerId && item.modelID === model.modelId,
    );
    if (!matched && budget.coverage !== "all") return [];
    const spent = budget.per === "model" ? (matched?.spent ?? 0) : budget.spent;
    return [
      {
        name:
          budget.per === "model"
            ? "Console monthly (per model)"
            : "Console monthly",
        usedPercent:
          budget.limit === 0
            ? 100
            : Math.min(100, (spent / budget.limit) * 100),
        exhausted: spent >= budget.limit,
        resetsAt: budget.resetsAt,
        limitUsd: budget.limit,
        spentUsd: spent,
      },
    ];
  });
}

export function createOpenCodeModels(
  request: OpenCodeRequest,
  credentialRevision: () => string = () => "",
  chatGptQuota?: (credentialId: string) => Promise<ModelCheck["windows"]>,
): EngineModels & {
  changed(): void;
  hasCost(model: ModelReference): Promise<boolean>;
} {
  // Only the Server requests admissions. UI reads never create or invalidate one.
  // Each admission is single use; parallel contact turns each hold their own.
  let generation = 0;
  const issued = new Map<
    string,
    { admission: ModelAdmission; expiresAt: number; credentials: string }
  >();
  const changed = () => {
    generation++;
    issued.clear();
  };
  return {
    changed,
    async list() {
      const models = listModels(await request("/api/model"));
      return models.map((model) => ({
        ...reference(model),
        name: model.name.slice(0, 256),
        efforts: efforts(model),
        ...(isLocalProvider(model.providerID)
          ? {
              localCapabilities: {
                tools:
                  model.providerID === "local"
                    ? null
                    : (model.capabilities?.tools ?? null),
                vision:
                  model.providerID === "local"
                    ? null
                    : (model.capabilities?.input?.includes("image") ?? null),
              },
            }
          : {}),
      }));
    },
    async check(
      selected: ModelSelection | null,
      issue: boolean,
    ): Promise<ModelCheck> {
      const revision = generation;
      const checkedAt = Date.now();
      const result: ModelCheck = {
        model: selected
          ? { providerId: selected.providerId, modelId: selected.modelId }
          : null,
        state: "checking",
        checkedAt,
        windows: [],
      };
      try {
        const connectionRevision = credentialRevision();
        const [raw, catalogValue, credentials] = await Promise.all([
          selected
            ? undefined
            : request("/api/model/default").then(
                (value) => defaultModel.parse(value).data,
              ),
          request("/api/model"),
          readOpenCodeCredentials(request),
        ]);
        if (raw) result.model = reference(raw);
        const models = listModels(catalogValue);
        const model = result.model;
        const selectedEntry = models.find((entry) =>
          sameModel(model, reference(entry)),
        );
        if (!model || !selectedEntry)
          return { ...result, state: "model_unavailable" };
        const availableEfforts = efforts(selectedEntry);
        if (selected?.effort && !availableEfforts.includes(selected.effort))
          return { ...result, state: "effort_unavailable" };
        const effort =
          !selected && issue && availableEfforts.length
            ? await defaultEffort(request, model)
            : selected?.effort;

        const endpoint = selectedEntry.settings?.baseURL;
        const hasConsole = credentials.some(
          (entry) =>
            entry.active &&
            entry.integrationID === "opencode" &&
            entry.value.type === "oauth",
        );
        const openAI =
          model.providerId === "openai" &&
          credentials.find(
            (entry) =>
              entry.active &&
              entry.integrationID === "openai" &&
              entry.value.type === "oauth",
          );
        let source = quotaSource(model.providerId, endpoint);
        let provider: z.infer<typeof providerList>["data"][number] | undefined;
        if (
          !source &&
          (hasConsole || (openAI && chatGptQuota && endpoint === undefined))
        ) {
          // Console can publish aliases. Direct OpenAI can also inherit a provider URL.
          provider = await request("/api/provider")
            .then((value) =>
              providerList
                .parse(value)
                .data.find((entry) => entry.id === model.providerId),
            )
            .catch((error: unknown) => {
              if (hasConsole) throw error;
              return undefined;
            });
          if (provider)
            source = quotaSource(model.providerId, endpoint, provider);
        }
        const enforcedQuota = hasConsole && source;
        if (enforcedQuota) {
          const rawLimits = await request("/api/experimental/usage/limits", {
            timeout: 17_000,
          });
          if (limits.parse(rawLimits).data === null)
            return { ...result, failure: "quota_check_failed" };
          result.windows = quotaWindows(rawLimits, model, source === "go");
        } else if (
          !source &&
          openAI &&
          chatGptQuota &&
          (endpoint !== undefined || provider) &&
          isDirectOpenAI(endpoint ?? provider?.settings?.baseURL)
        ) {
          result.windows = await chatGptQuota(openAI.id);
        }
        if (
          revision !== generation ||
          credentialRevision() !== connectionRevision
        )
          return result;
        result.state =
          enforcedQuota && result.windows.some((window) => window.exhausted)
            ? "exhausted"
            : result.windows.length
              ? "available"
              : "unavailable";
        if (issue && result.state !== "exhausted") {
          result.admission = {
            model:
              effort && availableEfforts.includes(effort)
                ? { ...model, effort }
                : model,
            revision: randomUUID(),
          };
          for (const [revision, entry] of issued)
            if (Date.now() >= entry.expiresAt) issued.delete(revision);
          issued.set(result.admission.revision, {
            admission: result.admission,
            credentials: connectionRevision,
            expiresAt: Date.now() + 120_000,
          });
        }
        return result;
      } catch (error) {
        return {
          ...result,
          failure:
            error instanceof OpenCodeStartupError
              ? error.reason
              : "opencode_check_failed",
        };
      }
    },
    accept(admission: ModelAdmission) {
      const entry = issued.get(admission.revision);
      if (
        !entry ||
        Date.now() >= entry.expiresAt ||
        entry.credentials !== credentialRevision() ||
        !sameModel(entry.admission.model, admission.model) ||
        entry.admission.model.effort !== admission.model.effort
      )
        return false;
      issued.delete(admission.revision);
      return true;
    },
    async hasCost(model: ModelReference) {
      if (isLocalProvider(model.providerId)) return false;
      const [raw, credentials] = await Promise.all([
        request("/api/model"),
        readOpenCodeCredentials(request),
      ]);
      if (
        model.providerId === "openai" &&
        credentials.some(
          (entry) =>
            entry.active &&
            entry.integrationID === "openai" &&
            entry.value.type === "oauth",
        )
      )
        return false;
      return !!listModels(raw).find((entry) =>
        sameModel(reference(entry), model),
      )?.cost?.length;
    },
  };
}
