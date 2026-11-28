import { execFile, spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:https";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { transpileModule, ModuleKind } from "typescript";
import { expect, it } from "vitest";
import { prepareStateSchema } from "../scripts/state-schema.mjs";
import { openGitCredentials } from "../apps/server/src/git/git-credentials.js";
import { prepareAgentProcess } from "../apps/server/src/processes/agent-process-config.js";

const execute = promisify(execFile);

it("clones, fetches and pushes through the Agent Host Git helper over authenticated HTTPS", async () => {
  // Exercise shell quoting for an installation directory containing spaces and quotes.
  const directory = await mkdtemp(join(tmpdir(), "nimbot git's-"));
  const state = join(directory, "state");
  await mkdir(state);
  const path = join(state, "server.sqlite");
  prepareStateSchema(path, "server-process");
  const credentials = openGitCredentials(path, join(state, "git-secrets"));
  const projects = join(directory, "projects");
  await mkdir(projects);
  const repository = join(projects, "private.git");
  const server = createServer();
  try {
    await execute("git", [
      "init",
      "--bare",
      "--initial-branch=main",
      repository,
    ]);
    await execute("git", [
      "-C",
      repository,
      "config",
      "http.receivepack",
      "true",
    ]);
    const seed = join(directory, "seed");
    await execute("git", ["clone", repository, seed]);
    await execute("git", ["-C", seed, "config", "user.name", "Test"]);
    await execute("git", [
      "-C",
      seed,
      "config",
      "user.email",
      "test@example.com",
    ]);
    await writeFile(join(seed, "README.md"), "private repository\n");
    await execute("git", ["-C", seed, "add", "."]);
    await execute("git", ["-C", seed, "commit", "-m", "Initial content"]);
    await execute("git", ["-C", seed, "push", "origin", "main"]);
    const key = join(directory, "key.pem");
    const certificate = join(directory, "certificate.pem");
    await execute("openssl", [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      certificate,
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
    ]);
    server.setSecureContext({
      key: await readFile(key),
      cert: await readFile(certificate),
    });
    let allowedToken = "clone-token";
    let canWrite = true;
    server.on("request", (request, response) => {
      if (
        request.headers.authorization !==
        `Basic ${Buffer.from(`git-user:${allowedToken}`).toString("base64")}`
      ) {
        response.writeHead(401, { "WWW-Authenticate": 'Basic realm="test"' });
        response.end();
        return;
      }
      const url = new URL(request.url!, "https://localhost");
      if (
        !canWrite &&
        (url.pathname.endsWith("git-receive-pack") ||
          url.searchParams.get("service") === "git-receive-pack")
      ) {
        response.writeHead(403);
        response.end();
        return;
      }
      const child = spawn("git", ["http-backend"], {
        env: {
          ...process.env,
          GIT_PROJECT_ROOT: projects,
          GIT_HTTP_EXPORT_ALL: "1",
          PATH_INFO: url.pathname,
          QUERY_STRING: url.search.slice(1),
          REQUEST_METHOD: request.method,
          CONTENT_TYPE: request.headers["content-type"] ?? "",
          REMOTE_USER: "git-user",
        },
        stdio: ["pipe", "pipe", "pipe"],
      });
      request.pipe(child.stdin);
      child.stdin.on("error", () => {});
      const chunks: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
      child.stderr.resume();
      child.on("close", () => {
        const result = Buffer.concat(chunks);
        const separator = result.indexOf("\r\n\r\n");
        if (separator < 0) {
          response.writeHead(500);
          response.end();
          return;
        }
        for (const header of result
          .subarray(0, separator)
          .toString()
          .split("\r\n")) {
          const colon = header.indexOf(":");
          const name = header.slice(0, colon);
          const value = header.slice(colon + 1).trim();
          if (name.toLowerCase() === "status")
            response.statusCode = Number(value.split(" ")[0]);
          else response.setHeader(name, value);
        }
        response.end(result.subarray(separator + 4));
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address() as { port: number };
    let credential = credentials.create({
      host: `127.0.0.1:${address.port}`,
      username: "git-user",
      token: allowedToken,
      enabled: true,
    });
    const prepared = await prepareAgentProcess({
      dataDirectory: state,
      agentId: "git-agent",
      token: "a".repeat(64),
      port: 41001,
      taskTimeoutSeconds: 600,
      executablePath: process.env.PATH!,
    });
    // Compile the real entrypoint independently so this test also works before a workspace build.
    const helper = join(directory, "helper.mjs");
    const source = await readFile(
      new URL(
        "../apps/agent-host/src/git-credential-helper.ts",
        import.meta.url,
      ),
      "utf8",
    );
    await writeFile(
      helper,
      transpileModule(source, {
        compilerOptions: { module: ModuleKind.ESNext },
      }).outputText,
    );
    const builtHelper = fileURLToPath(
      new URL(
        "../apps/agent-host/dist/git-credential-helper.js",
        import.meta.url,
      ),
    );
    const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
    const env = {
      ...prepared.env,
      GIT_CONFIG_VALUE_0: prepared.env.GIT_CONFIG_VALUE_0!.replace(
        quote(builtHelper),
        quote(helper),
      ),
      GIT_SSL_NO_VERIFY: "true",
    };
    const git = (...args: string[]) =>
      execute("git", args, { env, cwd: prepared.cwd, timeout: 15_000 });
    const remote = `https://127.0.0.1:${address.port}/private.git`;
    await git("clone", remote, "checkout");
    expect(
      await readFile(join(prepared.cwd, "checkout", "README.md"), "utf8"),
    ).toBe("private repository\n");
    expect(
      (
        await git("-C", "checkout", "remote", "get-url", "origin")
      ).stdout.trim(),
    ).toBe(remote);
    // Rotate through the same store that backs the panel, while retaining the Host environment.
    allowedToken = "rotated-token";
    credential = credentials.update(credential.id, {
      revision: credential.revision,
      token: allowedToken,
    })!;
    await git("-C", "checkout", "fetch");
    await git("-C", "checkout", "config", "user.name", "Test");
    await git("-C", "checkout", "config", "user.email", "test@example.com");
    await writeFile(join(prepared.cwd, "checkout", "change.txt"), "change\n");
    await git("-C", "checkout", "add", ".");
    await git("-C", "checkout", "commit", "-m", "Add change");
    canWrite = false;
    await expect(git("-C", "checkout", "push")).rejects.toThrow();
    canWrite = true;
    await git("-C", "checkout", "push");
    expect(
      (
        await execute("git", [
          "--git-dir",
          repository,
          "show",
          "main:change.txt",
        ])
      ).stdout,
    ).toBe("change\n");
    credentials.update(credential.id, {
      revision: credential.revision,
      enabled: false,
    });
    await expect(git("-C", "checkout", "fetch")).rejects.toThrow();
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    credentials.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
