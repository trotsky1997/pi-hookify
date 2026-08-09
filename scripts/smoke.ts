import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repoRoot = import.meta.dir.replace(/scripts$/, "");
const workspace = mkdtempSync(join(tmpdir(), "hookify-smoke-"));
const piBin = Bun.which("pi") ?? "pi";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function runPi(cwd: string, args: string[]): string {
  const proc = Bun.spawnSync({
    cmd: [piBin, ...args],
    cwd,
    env: { ...process.env, PI_OFFLINE: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = proc.stdout.toString();
  const stderr = proc.stderr.toString();
  if (proc.exitCode !== 0) {
    throw new Error(`pi exited with code ${proc.exitCode}\nstdout:\n${stdout}\nstderr:\n${stderr}`);
  }
  return `${stdout}${stderr}`;
}

try {
  mkdirSync(join(workspace, ".pi"), { recursive: true });

  await Bun.write(
    join(workspace, ".pi", "hookify.input.local.yaml"),
    [
      "name: smoke-input",
      "enabled: true",
      "on:",
      "  event: input",
      "when:",
      "  field: input.text",
      "  op: eq",
      "  value: smoke-case",
      "do:",
      "  - kind: notify",
      "    text: smoke-hit",
      "respond:",
      "  action: handled",
      "",
    ].join("\n"),
  );

  const inputText = runPi(workspace, [
    "-p",
    "--no-tools",
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "-e",
    repoRoot,
    "smoke-case",
  ]);
  assert(inputText.includes("smoke-hit"), "input smoke rule did not notify as expected");

  await Bun.write(join(workspace, "hello.txt"), "hello");
  await Bun.write(
    join(workspace, ".pi", "hookify.tool-result.local.yaml"),
    [
      "name: smoke-tool-result",
      "enabled: true",
      "on:",
      "  event: tool_result",
      "when:",
      "  field: result.content",
      "  op: contains",
      "  value: hello",
      "do:",
      "  - kind: notify",
      "    text: tool-result-hit",
      "respond:",
      "  appendText: \"\\npatched\"",
      "",
    ].join("\n"),
  );

  const sessionPath = join(workspace, "session.jsonl");
  const toolText = runPi(workspace, [
    "-p",
    "--tools",
    "read",
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--session",
    sessionPath,
    "-e",
    repoRoot,
    "Read hello.txt and then say OK",
  ]);
  assert(toolText.includes("OK"), "tool-result smoke run did not complete as expected");

  const session = await Bun.file(sessionPath).text();
  assert(session.includes("patched"), "tool-result smoke rule did not patch session output");

  console.log("hookify smoke passed");
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
