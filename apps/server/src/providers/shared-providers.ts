import { createLocalProviders } from "./local-providers.js";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createAgentProcessManager } from "../processes/agent-process-manager.js";
import { createHostProviders, HostProviderError } from "./host-providers.js";
import { log } from "../logger.js";
import type { DeviceProvider, ProviderId } from "./provider-contracts.js";

export function createSharedProviders(options: {
  directory: string;
  executablePath: string;
  conflicts: () => ReadonlySet<ProviderId>;
  changed: () => void;
}) {
  const id = "management";
  const token = randomBytes(32).toString("hex");
  const manager = createAgentProcessManager({
    dataDirectory: options.directory,
    hostEntrypoint: fileURLToPath(
      new URL("../../../agent-host/dist/serve-providers.js", import.meta.url),
    ),
    executablePath: options.executablePath,
    sharedEngineDirectory: resolve(options.directory),
    taskTimeoutSeconds: 600,
    token: async () => token,
    store: { list: () => [], setDesiredState() {}, remove() {} },
    onProviderChange: options.changed,
  });
  const client = createHostProviders(
    async () => manager.host(id) ?? manager.start(id),
  );
  let lastStatusFailure: string | undefined;
  return {
    local: createLocalProviders(options.directory, options.changed),
    checks: () => client.checks(id),
    async status() {
      const status = await client.status(id).catch((error: unknown) => {
        const reason =
          (error instanceof HostProviderError && error.reason) ||
          "provider_host_unavailable";
        if (reason !== lastStatusFailure) {
          log.warn("server.provider_settings_unavailable", { reason });
          lastStatusFailure = reason;
        }
        throw error;
      });
      lastStatusFailure = undefined;
      const conflicts = options.conflicts();
      return {
        ...status,
        providers: status.providers.map((entry) => ({
          ...entry,
          ...(!entry.method && conflicts.has(entry.id)
            ? { reconnectRequired: true }
            : {}),
        })),
      };
    },
    save: (provider: ProviderId, key: string) => client.save(id, provider, key),
    remove: (provider: ProviderId) => client.remove(id, provider),
    startLogin: (provider?: DeviceProvider) => client.startLogin(id, provider),
    cancelLogin: (attempt: string, provider?: DeviceProvider) =>
      client.cancelLogin(id, attempt, provider),
    close: manager.close,
  };
}
