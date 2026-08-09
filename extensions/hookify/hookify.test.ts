import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HookifyEngine } from "./engine.js";
import { HookifyWatcher } from "./watcher.js";
import {
  normalizeContextEvent,
  normalizeInputEvent,
  normalizeSimpleEvent,
  normalizeToolResultEvent,
  normalizeUserBashEvent,
} from "./normalizers.js";
import { HookifyRuleRepository } from "./rules.js";

type FakeMessage = {
  customType: string;
  content: string;
  display: boolean;
  details?: Record<string, unknown>;
  options?: { deliverAs?: "steer" | "followUp" | "nextTurn"; triggerTurn?: boolean };
};

class FakePi {
  readonly sentMessages: FakeMessage[] = [];
  readonly userMessages: Array<{ content: string; options?: { deliverAs?: "steer" | "followUp" } }> = [];
  readonly stateEntries: Array<{ customType: string; data: unknown }> = [];

  sendMessage(message: FakeMessage, options?: FakeMessage["options"]): void {
    this.sentMessages.push({ ...message, options });
  }

  sendUserMessage(content: string, options?: { deliverAs?: "steer" | "followUp" }): void {
    this.userMessages.push({ content, options });
  }

  appendEntry<T>(customType: string, data?: T): void {
    this.stateEntries.push({ customType, data });
  }

  async exec(): Promise<{ stdout: string; stderr: string; code: number; killed: boolean }> {
    return { stdout: "", stderr: "", code: 0, killed: false };
  }
}

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeWorkspace(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), `${name}-`));
  tempDirs.push(dir);
  mkdirSync(join(dir, ".pi"), { recursive: true });
  return dir;
}

async function writeRule(dir: string, name: string, content: string): Promise<string> {
  const filePath = join(dir, ".pi", `hookify.${name}.local.yaml`);
  await Bun.write(filePath, content);
  return filePath;
}

function makeCtx(cwd: string) {
  return {
    cwd,
    hasUI: true,
    ui: {
      notifications: [] as Array<{ message: string; type?: "info" | "warning" | "error" }>,
      statusSets: [] as Array<{ key: string; value: string | undefined }>,
      notify(message: string, type?: "info" | "warning" | "error") {
        this.notifications.push({ message, type });
      },
      setStatus(key: string, value: string | undefined) {
        this.statusSets.push({ key, value });
      },
      async select() {
        return undefined;
      },
      async editor(_title: string, prefill?: string) {
        return prefill;
      },
    },
    sessionManager: {
      getEntries() {
        return [];
      },
    },
  };
}

describe("Hookify V2 Zod + OOP", () => {
  test("parses a valid YAML rule through the repository", async () => {
    const cwd = makeWorkspace("hookify-parse");
    const filePath = await writeRule(cwd, "valid", `name: valid\nenabled: true\non:\n  event: input\ndo:\n  - kind: notify\n    text: hello\nrespond:\n  action: handled\n`);

    const repository = new HookifyRuleRepository(cwd);
    const parsed = repository.parseRuleFile(filePath);

    expect(parsed.error).toBeUndefined();
    expect(parsed.rule?.name).toBe("valid");
    expect(parsed.rule?.on.event).toBe("input");
    expect(parsed.rule?.do[0]?.kind).toBe("notify");
  });

  test("rejects invalid respond payloads with Zod errors", async () => {
    const cwd = makeWorkspace("hookify-invalid");
    const filePath = await writeRule(cwd, "invalid", `name: invalid\nenabled: true\non:\n  event: input\ndo:\n  - kind: notify\n    text: hello\nrespond:\n  action: transform\n`);

    const repository = new HookifyRuleRepository(cwd);
    const parsed = repository.parseRuleFile(filePath);

    expect(parsed.rule).toBeNull();
    expect(parsed.error).toContain("transform response requires one of");
  });

  test("engine executes input rules and returns a handled response", async () => {
    const cwd = makeWorkspace("hookify-engine-input");
    await writeRule(cwd, "handled", `name: handled\nenabled: true\non:\n  event: input\nwhen:\n  field: input.text\n  op: eq\n  value: ping\ndo:\n  - kind: notify\n    text: pong\nrespond:\n  action: handled\n`);

    const pi = new FakePi();
    const engine = new HookifyEngine(pi as never, (dir) => new HookifyRuleRepository(dir));
    const ctx = makeCtx(cwd);

    const result = await engine.runEvent("input", normalizeInputEvent({ text: "ping", source: "interactive" }), ctx as never);

    expect(result).toEqual({ action: "handled" });
    expect(ctx.ui.notifications).toEqual([{ message: "pong", type: "info" }]);
  });

  test("engine patches tool results with structured content blocks", async () => {
    const cwd = makeWorkspace("hookify-engine-tool-result");
    await writeRule(cwd, "patch", `name: patch\nenabled: true\non:\n  event: tool_result\nwhen:\n  field: result.content\n  op: contains\n  value: hello\ndo:\n  - kind: notify\n    text: patched\nrespond:\n  replaceContent:\n    - type: text\n      text: replaced\n  appendContent:\n    - type: image\n      data: aGVsbG8=\n      mimeType: image/png\n`);

    const pi = new FakePi();
    const engine = new HookifyEngine(pi as never, (dir) => new HookifyRuleRepository(dir));
    const ctx = makeCtx(cwd);

    const result = await engine.runEvent(
      "tool_result",
      normalizeToolResultEvent({
        toolName: "read",
        toolCallId: "call-1",
        input: { path: "hello.txt" },
        content: [{ type: "text", text: "hello" }],
        isError: false,
      }),
      ctx as never,
    );

    expect(result).toEqual({
      content: [
        { type: "text", text: "replaced" },
        { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
      ],
    });
    expect(ctx.ui.notifications).toEqual([{ message: "patched", type: "info" }]);
  });

  test("engine replaces context messages with typed message specs", async () => {
    const cwd = makeWorkspace("hookify-engine-context");
    await writeRule(cwd, "context", `name: context\nenabled: true\non:\n  event: context\ndo:\n  - kind: notify\n    text: context-hit\nrespond:\n  replaceMessages:\n    - role: user\n      contentText: fresh-user\n    - role: custom\n      customType: hookify-context\n      contentText: fresh-custom\n      display: true\n    - role: toolResult\n      toolCallId: call-1\n      toolName: read\n      isError: false\n      contentBlocks:\n        - type: text\n          text: tool output\n`);

    const pi = new FakePi();
    const engine = new HookifyEngine(pi as never, (dir) => new HookifyRuleRepository(dir));
    const ctx = makeCtx(cwd);

    const result = await engine.runEvent(
      "context",
      normalizeContextEvent({
        messages: [
          { role: "user", content: "old", timestamp: 1 },
        ] as never,
      }),
      ctx as never,
    );

    expect((result as { messages: Array<{ role: string }> }).messages.map((message) => message.role)).toEqual(["user", "custom", "toolResult"]);
    expect(ctx.ui.notifications).toEqual([{ message: "context-hit", type: "info" }]);
  });

  test("engine builds user_bash operations wrappers", async () => {
    const cwd = makeWorkspace("hookify-engine-user-bash");
    await writeRule(cwd, "user-bash", `name: user-bash\nenabled: true\non:\n  event: user_bash\ndo:\n  - kind: notify\n    text: bash-hit\nrespond:\n  operations:\n    kind: local_shell\n    prependCommand: printf prefix\\n\n`);

    const pi = new FakePi();
    const engine = new HookifyEngine(pi as never, (dir) => new HookifyRuleRepository(dir));
    const ctx = makeCtx(cwd);

    const result = await engine.runEvent(
      "user_bash",
      normalizeUserBashEvent({ command: "printf body", excludeFromContext: false, cwd }),
      ctx as never,
    );

    const chunks: Buffer[] = [];
    await (result as { operations: { exec: (command: string, cwd: string, options: { onData: (data: Buffer) => void }) => Promise<{ exitCode: number | null }> } }).operations.exec(
      "printf body",
      cwd,
      { onData: (data) => chunks.push(Buffer.from(data)) },
    );

    const output = Buffer.concat(chunks).toString();
    expect(output).toContain("prefix");
    expect(output).toContain("body");
  });

  test("engine applies before_provider_request replacement payloads", async () => {
    const cwd = makeWorkspace("hookify-engine-provider");
    await writeRule(cwd, "provider", `name: provider\nenabled: true\non:\n  event: before_provider_request\ndo:\n  - kind: notify\n    text: provider-hit\nrespond:\n  replacePayload:\n    temperature: 0\n`);

    const pi = new FakePi();
    const engine = new HookifyEngine(pi as never, (dir) => new HookifyRuleRepository(dir));
    const ctx = makeCtx(cwd);

    const result = await engine.runEvent(
      "before_provider_request",
      { rawEvent: { payload: { temperature: 1 } }, state: { eventName: "before_provider_request", meta: {}, provider: { payload: { temperature: 1 } } }, originalState: { eventName: "before_provider_request", meta: {}, provider: { payload: { temperature: 1 } } } },
      ctx as never,
    );

    expect(result).toEqual({ temperature: 0 });
    expect(ctx.ui.notifications).toEqual([{ message: "provider-hit", type: "info" }]);
  });

  test("engine returns advanced session_before_compact responses", async () => {
    const cwd = makeWorkspace("hookify-engine-compact");
    await writeRule(cwd, "compact", `name: compact\nenabled: true\non:\n  event: session_before_compact\ndo:\n  - kind: notify\n    text: compact-hit\nrespond:\n  compaction:\n    summary: compact summary\n    firstKeptEntryIdTemplate: '{{meta.preparation.firstKeptEntryId}}'\n    tokensBeforePath: meta.preparation.tokensBefore\n`);

    const pi = new FakePi();
    const engine = new HookifyEngine(pi as never, (dir) => new HookifyRuleRepository(dir));
    const ctx = makeCtx(cwd);

    const result = await engine.runEvent(
      "session_before_compact",
      normalizeSimpleEvent("session_before_compact", { preparation: { firstKeptEntryId: "entry-1", tokensBefore: 42 } }),
      ctx as never,
    );

    expect(result).toEqual({
      compaction: {
        summary: "compact summary",
        firstKeptEntryId: "entry-1",
        tokensBefore: 42,
      },
    });
  });

  test("engine returns advanced session_before_tree responses", async () => {
    const cwd = makeWorkspace("hookify-engine-tree");
    await writeRule(cwd, "tree", `name: tree\nenabled: true\non:\n  event: session_before_tree\ndo:\n  - kind: notify\n    text: tree-hit\nrespond:\n  summary:\n    summary: tree summary\n  customInstructions: extra instructions\n  replaceInstructions: true\n  label: tree-label\n`);

    const pi = new FakePi();
    const engine = new HookifyEngine(pi as never, (dir) => new HookifyRuleRepository(dir));
    const ctx = makeCtx(cwd);

    const result = await engine.runEvent(
      "session_before_tree",
      normalizeSimpleEvent("session_before_tree", { preparation: { targetId: "entry-2" } }),
      ctx as never,
    );

    expect(result).toEqual({
      summary: { summary: "tree summary" },
      customInstructions: "extra instructions",
      replaceInstructions: true,
      label: "tree-label",
    });
  });

  test("engine transforms input text and passes through images", async () => {
    const cwd = makeWorkspace("hookify-engine-input-images");
    await writeRule(cwd, "transform-images", `name: transform-images\nenabled: true\non:\n  event: input\nwhen:\n  field: input.text\n  op: eq\n  value: img\ndo:\n  - kind: notify\n    text: transformed\nrespond:\n  action: transform\n  text: rewritten\n  images:\n    - type: image\n      data: aGVsbG8=\n      mimeType: image/png\n`);

    const pi = new FakePi();
    const engine = new HookifyEngine(pi as never, (dir) => new HookifyRuleRepository(dir));
    const ctx = makeCtx(cwd);

    const result = await engine.runEvent("input", normalizeInputEvent({ text: "img", source: "interactive", images: [{ type: "image", data: "old", mimeType: "image/jpeg" }] }), ctx as never) as { action: string; text: string; images?: unknown[] };

    expect(result.action).toBe("transform");
    expect(result.text).toBe("rewritten");
    expect(Array.isArray(result.images)).toBe(true);
    expect((result.images![0] as { type: string; data: string; mimeType: string }).data).toBe("aGVsbG8=");
    expect(ctx.ui.notifications).toEqual([{ message: "transformed", type: "info" }]);
  });

  test("engine set_status effect calls ctx.ui.setStatus", async () => {
    const cwd = makeWorkspace("hookify-engine-set-status");
    await writeRule(cwd, "status", `name: status\nenabled: true\non:\n  event: input\nwhen:\n  field: input.text\n  op: eq\n  value: start\ndo:\n  - kind: set_status\n    key: my-ext\n    text: running\nrespond:\n  action: continue\n`);

    const pi = new FakePi();
    const engine = new HookifyEngine(pi as never, (dir) => new HookifyRuleRepository(dir));
    const ctx = makeCtx(cwd);

    await engine.runEvent("input", normalizeInputEvent({ text: "start", source: "interactive" }), ctx as never);

    expect(ctx.ui.statusSets).toEqual([{ key: "my-ext", value: "running" }]);
  });

  test("engine set_status clear passes undefined", async () => {
    const cwd = makeWorkspace("hookify-engine-set-status-clear");
    await writeRule(cwd, "status-clear", `name: status-clear\nenabled: true\non:\n  event: input\nwhen:\n  field: input.text\n  op: eq\n  value: stop\ndo:\n  - kind: set_status\n    key: my-ext\n    clear: true\nrespond:\n  action: continue\n`);

    const pi = new FakePi();
    const engine = new HookifyEngine(pi as never, (dir) => new HookifyRuleRepository(dir));
    const ctx = makeCtx(cwd);

    await engine.runEvent("input", normalizeInputEvent({ text: "stop", source: "interactive" }), ctx as never);

    expect(ctx.ui.statusSets).toEqual([{ key: "my-ext", value: undefined }]);
  });


  test("watcher: file watch triggers do effect on change", async () => {
    const cwd = makeWorkspace("hookify-watcher-file");
    const triggerPath = join(cwd, "trigger.txt");
    writeFileSync(triggerPath, "initial", "utf8");
    await writeRule(cwd, "watch-file", `name: watch-file
enabled: true
on:
  watch:
    file:
      path: trigger.txt
      event: any
      debounceMs: 50
when:
  field: watch.path
  op: contains
  value: trigger
do:
  - kind: notify
    text: file-changed
`);

    const pi = new FakePi();
    const engine = new HookifyEngine(pi as never, (dir) => new HookifyRuleRepository(dir));
    const ctx = makeCtx(cwd);
    const watcher = new HookifyWatcher(pi as never, engine);
    watcher.start(cwd, ctx);

    writeFileSync(triggerPath, "changed", "utf8");
    await new Promise((resolve) => setTimeout(resolve, 300));
    watcher.stop();

    expect(ctx.ui.notifications.some((n) => n.message === "file-changed")).toBe(true);
  });
});
