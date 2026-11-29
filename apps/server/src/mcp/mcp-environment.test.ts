import { expect, it } from "vitest";
import { mergeMcpEnvironment } from "./mcp-environment.js";

it("merges public configuration and private credentials without precedence", () => {
  expect(
    mergeMcpEnvironment({ NETWORK: "testnet" }, { KEY: "secret" }),
  ).toEqual({ NETWORK: "testnet", KEY: "secret" });
  expect(() =>
    mergeMcpEnvironment({ NETWORK: "testnet" }, { NETWORK: "mainnet" }),
  ).toThrow("Invalid MCP environment");
});

it.each([
  "PATH",
  "HOME",
  "TMPDIR",
  "XDG_CONFIG_HOME",
  "NPM_CONFIG_CACHE",
  "UV_CACHE_DIR",
])("rejects reserved %s in either group", (name) => {
  expect(() => mergeMcpEnvironment({ [name]: "value" }, {})).toThrow();
  expect(() => mergeMcpEnvironment({}, { [name]: "value" })).toThrow();
});

it("applies count and byte limits to both groups together", () => {
  const entries = Array.from({ length: 32 }, (_, i) => [`KEY_${i}`, "x"]);
  expect(() =>
    mergeMcpEnvironment(
      Object.fromEntries(entries.slice(0, 16)),
      Object.fromEntries(entries.slice(16)),
    ),
  ).not.toThrow();
  expect(() =>
    mergeMcpEnvironment(Object.fromEntries(entries), { EXTRA: "x" }),
  ).toThrow();
  expect(() =>
    mergeMcpEnvironment(
      { PUBLIC: "a".repeat(2500) },
      { PRIVATE: "b".repeat(2500) },
    ),
  ).toThrow();
});
