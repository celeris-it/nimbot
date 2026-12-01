import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Configure Git authentication without putting credential values in the environment. */
export function gitCredentialEnvironment(
  stateDirectory: string,
  helperPath = fileURLToPath(
    new URL(
      "../../../agent-host/dist/git-credential-helper.js",
      import.meta.url,
    ),
  ),
): Record<string, string> {
  const shellQuote = (value: string) =>
    "'" + value.replaceAll("'", "'\\''") + "'";
  const helperCommand =
    "!" +
    [
      process.execPath,
      "--disable-warning=ExperimentalWarning",
      helperPath,
      resolve(stateDirectory),
    ]
      .map(shellQuote)
      .join(" ");
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: helperCommand,
    GIT_TERMINAL_PROMPT: "0",
  };
}
