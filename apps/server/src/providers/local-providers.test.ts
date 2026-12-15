import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, vi, afterEach } from "vitest";
import { createLocalProviders, localForm } from "./local-providers.js";

afterEach(() => vi.unstubAllGlobals());
it("validates endpoints, keeps credentials private and only replaces a verified connection", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "local-provider-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const changed = vi.fn();
  const store = createLocalProviders(dir, changed);
  const url = "http://localhost:11434/v1";
  for (const invalid of [
    "file:///v1",
    "https://user:pass@server/v1",
    url + "?key=secret",
    url + "/models",
  ])
    expect(localForm.safeParse({ url: invalid }).success).toBe(false);
  const request = vi.fn(async () =>
    Response.json({ models: [{ name: "qwen:8b" }] }),
  );
  vi.stubGlobal("fetch", request);
  const input = localForm.parse({ url: url + "/", key: "private-key" });
  expect(await store.connect("ollama", input, false)).toEqual(["qwen:8b"]);
  expect(store.list()).toEqual([]);
  expect(request).toHaveBeenCalledWith(
    "http://localhost:11434/api/tags",
    expect.objectContaining({
      headers: { Authorization: "Bearer private-key" },
      redirect: "error",
    }),
  );
  await store.connect("ollama", input, true);
  expect(statSync(join(dir, "local-providers.json")).mode & 0o777).toBe(0o600);
  expect(createLocalProviders(dir, changed).list()).toEqual([
    { id: "ollama", url, models: ["qwen:8b"], manual: "", hasKey: true },
  ]);
  request.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await expect(
    store.connect(
      "ollama",
      { url: "http://other/v1", key: "", manual: "" },
      true,
    ),
  ).rejects.toThrow();
  expect(request).toHaveBeenLastCalledWith(
    "http://other/api/tags",
    expect.objectContaining({ headers: {} }),
  );
  expect(store.list()[0]?.url).toBe(url);
  expect(changed).toHaveBeenCalledTimes(1);
  store.remove("ollama");
  expect(store.list()).toEqual([]);
  expect(changed).toHaveBeenCalledTimes(2);
});

it("discovers LM Studio language models, vLLM and compatible model IDs", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        models: [
          { type: "llm", key: "llama" },
          { type: "embedding", key: "embed" },
        ],
      }),
    )
    .mockResolvedValueOnce(new Response())
    .mockImplementation(async () =>
      Response.json({ data: [{ id: "org/model" }] }),
    );
  vi.stubGlobal("fetch", request);
  const store = createLocalProviders(tmpdir(), vi.fn());
  const input = localForm.parse({ url: "http://host/v1" });
  expect(await store.connect("lmstudio", input, false)).toEqual(["llama"]);
  expect(await store.connect("vllm", input, false)).toEqual(["org/model"]);
  expect(await store.connect("local", input, false)).toEqual(["org/model"]);
  expect(
    await store.connect("local", { ...input, manual: "org/model" }, false),
  ).toEqual(["org/model"]);
  expect(request.mock.calls.map((c) => c[0])).toEqual([
    "http://host/api/v1/models",
    "http://host/health",
    "http://host/v1/models",
    "http://host/v1/models",
    "http://host/v1/models",
  ]);
  await expect(
    store.connect("local", { ...input, manual: "missing" }, false),
  ).rejects.toThrow();
  request
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ id: "custom" }));
  expect(
    await store.connect("local", { ...input, manual: "custom" }, false),
  ).toEqual(["custom"]);
});
