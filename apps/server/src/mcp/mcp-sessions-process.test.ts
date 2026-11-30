import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, it } from "vitest";
import { createMcpLocalRuntime } from "./mcp-local.js";
import { createMcpSessions } from "./mcp-sessions.js";
import { openMcpCatalog } from "./mcp-catalog.js";

it("keeps the same stdio process beyond 256 KiB and isolates cancellation of a concurrent request", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nimbot-mcp-persistent-"));
  const bin = join(dir, "bin");
  await mkdir(bin);
  const entrypoint = join(dir, "host.mjs");
  await writeFile(
    entrypoint,
    stripTypeScriptTypes(
      await readFile(
        new URL("../../../agent-host/src/mcp-stdio.ts", import.meta.url),
        "utf8",
      ),
    ),
  );
  await writeFile(
    join(bin, "pnpm"),
    '#!/bin/sh\nexec node "$(dirname "$0")/fixture.mjs"\n',
    { mode: 0o700 },
  );
  await writeFile(
    join(bin, "fixture.mjs"),
    `
import { createInterface } from "node:readline";
const input = createInterface({input:process.stdin});
for await (const line of input) {
  const {id,method,params} = JSON.parse(line);
  if(id === undefined) continue;
  const result = method === "initialize"
    ? {protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"fixture",version:"1"}}
    : method === "tools/list" ? {tools:[{name:"check",inputSchema:{type:"object"}}]}
    : {content:[{type:"text",text:JSON.stringify({pid:process.pid,padding:"x".repeat(100000)})}]};
  setTimeout(()=>process.stdout.write(JSON.stringify({jsonrpc:"2.0",id,result})+"\\n"),params?.arguments?.slow ? 100 : 0);
}
`,
  );
  const catalog = openMcpCatalog(":memory:", () => true);
  const definition = catalog.create({
    label: "Fixture",
    enabled: true,
    endpoint: "",
    local: { launcher: "pnpm", args: ["fixture"] },
    tools: [],
  });
  const runtime = createMcpSessions(
    createMcpLocalRuntime(
      dir,
      [bin, process.env.PATH].join(delimiter),
      entrypoint,
    ),
    catalog,
    { readEnvironment: async () => undefined },
  );
  const lease = (signal = new AbortController().signal) =>
    runtime.connect(
      { ...definition.local!, id: definition.id },
      {},
      { timeoutMs: 2000, allowed: () => true, signal },
    );
  let pid: number | undefined;
  try {
    await runtime.reconcile();
    for (let i = 0; i < 4; i++) {
      const connection = lease();
      await connection.initialize();
      const result = await connection.client.callTool(
        { name: "check" },
        {
          signal: connection.signal,
          toolDefinition: { name: "check", inputSchema: { type: "object" } },
        },
      );
      const data = JSON.parse((result.content[0] as { text: string }).text) as {
        pid: number;
      };
      pid ??= data.pid;
      expect(data.pid).toBe(pid);
      await connection.close();
    }
    const cancelled = new AbortController();
    const a = lease(cancelled.signal),
      b = lease();
    await Promise.all([a.initialize(), b.initialize()]);
    const pending = expect(
      a.client.callTool(
        { name: "check", arguments: { slow: true } },
        {
          signal: a.signal,
          toolDefinition: { name: "check", inputSchema: { type: "object" } },
        },
      ),
    ).rejects.toThrow();
    const other = b.client.callTool(
      { name: "check" },
      {
        signal: b.signal,
        toolDefinition: { name: "check", inputSchema: { type: "object" } },
      },
    );
    cancelled.abort();
    await pending;
    expect((await other).isError).not.toBe(true);
    await a.close();
    await b.close();
    expect(runtime.status(definition.id).state).toBe("ready");
    await runtime.close();
    expect(() => process.kill(pid!, 0)).toThrow(/ESRCH/);
  } finally {
    await runtime.close();
    catalog.close();
    await rm(dir, { recursive: true, force: true });
  }
});
