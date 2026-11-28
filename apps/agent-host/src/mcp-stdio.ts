import { spawn } from "node:child_process";
import { Transform } from "node:stream";
import { StringDecoder } from "node:string_decoder";

const [launcher, ...args] = process.argv.slice(2);
if (launcher !== "npx" && launcher !== "pnpm" && launcher !== "uvx")
  throw new Error("Invalid MCP launcher");
const env = JSON.parse(process.env.NIMBOT_MCP_ENV ?? "{}") as NodeJS.ProcessEnv;
const child = spawn(launcher, launcher === "pnpm" ? ["dlx", ...args] : args, {
  detached: true,
  shell: false,
  env,
  stdio: ["pipe", "pipe", "pipe"],
});

// This stream is private Host-to-Server metadata, never MCP stdout or logs.
const decoder = new StringDecoder("utf8");
let stderr = "";
let stderrTruncated = false;
let oversized = false;
let exitCode: number | null = null;
let exitSignal: string | null = null;
let spawnCode: string | undefined;
function capture(text: string) {
  stderr += text;
  if (Buffer.byteLength(stderr) > 32768) {
    stderr = Buffer.from(stderr).subarray(-32768).toString("utf8");
    stderrTruncated = true;
  }
}
child.stderr.on("data", (chunk: Buffer) => capture(decoder.write(chunk)));
function diagnostic() {
  process.stderr.write(
    JSON.stringify({
      type: "mcp_diagnostic",
      stderr,
      stderrTruncated,
      oversized,
      exitCode,
      signal: exitSignal,
      code: spawnCode,
    }) + "\n",
  );
}
let stopping = false;
function signalGroup(signal: NodeJS.Signals) {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  diagnostic();
  process.stdin.unpipe(child.stdin);
  process.stdin.pause();
  signalGroup("SIGTERM");
  setTimeout(() => {
    signalGroup("SIGKILL");
    process.exit(code);
  }, 250);
}

let remaining = 256 * 1024;
const bounded = new Transform({
  transform(chunk: Buffer, _encoding, done) {
    remaining -= chunk.length;
    if (remaining < 0) {
      oversized = true;
      stop(2);
      done();
      return;
    }
    done(null, chunk);
  },
});
process.stdin.pipe(child.stdin);
child.stdout.pipe(bounded).pipe(process.stdout, { end: false });
process.stdin.on("end", () => stop());
process.stdin.on("error", () => stop(1));
process.stdout.on("error", () => stop(1));
child.stdin.on("error", () => stop(1));
child.on("error", (error: NodeJS.ErrnoException) => {
  spawnCode = error.code;
  stop(1);
});
child.on("close", (code, signal) => {
  capture(decoder.end());
  exitCode = code;
  exitSignal = signal;
  diagnostic();
  stop(code ?? 1);
});
process.once("SIGTERM", () => stop());
process.once("SIGINT", () => stop());
