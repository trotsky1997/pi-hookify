import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HookifyEngine } from "./engine.js";
import { normalizeInputEvent, normalizeToolResultEvent } from "./normalizers.js";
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
      notify(message: string, type?: "info" | "warning" | "error") {
        this.notifications.push({ message, type });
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
    expect(parsed.error).toContain("transform response requires text or textTemplate");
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

  test("engine patches tool results", async () => {
    const cwd = makeWorkspace("hookify-engine-tool-result");
    await writeRule(cwd, "patch", `name: patch\nenabled: true\non:\n  event: tool_result\nwhen:\n  field: result.content\n  op: contains\n  value: hello\ndo:\n  - kind: notify\n    text: patched\nrespond:\n  appendText: "\\npatched"\n`);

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
      content: [{ type: "text", text: "hello\npatched" }],
    });
    expect(ctx.ui.notifications).toEqual([{ message: "patched", type: "info" }]);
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
});
