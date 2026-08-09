import * as fs from "node:fs";
import * as path from "node:path";
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import {
	normalizeBeforeAgentStartEvent,
	normalizeContextEvent,
	normalizeInputEvent,
	normalizeSimpleEvent,
	normalizeToolCallEvent,
	normalizeToolResultEvent,
	normalizeUserBashEvent,
} from "./normalizers.js";
import {
	getPrimaryRulesDir,
	HookifyRuleRepository,
	type HookifyRule,
} from "./rules.js";
import type { HookifyEventName, HookifyEventRuntime } from "./schema.js";
import { HookifyEngine } from "./engine.js";
import { HookifyWatcher } from "./watcher.js";

const OBSERVE_ONLY_EVENTS: HookifyEventName[] = [
	"session_start",
	"session_shutdown",
	"session_compact",
	"session_tree",
	"agent_start",
	"agent_end",
	"turn_start",
	"turn_end",
	"message_start",
	"message_update",
	"message_end",
	"tool_execution_start",
	"tool_execution_update",
	"tool_execution_end",
	"model_select",
];

const STRUCTURAL_RESPONSE_EVENTS: HookifyEventName[] = [
	"session_before_switch",
	"session_before_fork",
	"session_before_compact",
	"session_before_tree",
	"resources_discover",
	"before_provider_request",
];

type HookifyCommandContext = {
	cwd: string;
	hasUI: boolean;
	ui: {
		notify(message: string, type?: "info" | "warning" | "error"): void;
		select(title: string, options: string[]): Promise<string | undefined>;
		editor(title: string, prefill?: string): Promise<string | undefined>;
	};
};

function notify(ctx: HookifyCommandContext, message: string, type: "info" | "warning" | "error" = "info"): void {
	if (!message) return;
	if (ctx.hasUI) ctx.ui.notify(message, type);
	else console.log(message);
}

function formatRuleSummary(cwd: string, rules: HookifyRule[]): string[] {
	if (rules.length === 0) {
		return ["No Hookify V2 YAML rules found in .pi/"];
	}

	return rules.map((rule) => {
		const rel = path.relative(cwd, rule.filePath) || rule.filePath;
		const preview = rule.do.map((effect) => effect.kind).join(", ") || "(no effects)";
		return `${rule.enabled ? "[on]" : "[off]"} ${rule.name} :: ${rule.on.event} :: ${rel} :: ${preview}`;
	});
}

async function chooseRule(ctx: HookifyCommandContext, cwd: string, rules: HookifyRule[]): Promise<HookifyRule | null> {
	if (rules.length === 0) return null;
	const options = rules.map((rule) => `${rule.enabled ? "[on]" : "[off]"} ${rule.name} (${path.relative(cwd, rule.filePath)})`);
	const selected = await ctx.ui.select("Choose a Hookify rule", [...options, "Cancel"]);
	if (!selected || selected === "Cancel") return null;
	const index = options.indexOf(selected);
	return index >= 0 ? rules[index] : null;
}

function slugify(value: string): string {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48) || "custom-rule";
}

function buildRulePath(cwd: string, name: string): string {
	const dir = getPrimaryRulesDir(cwd);
	fs.mkdirSync(dir, { recursive: true });
	return path.join(dir, `hookify.${name}.local.yaml`);
}

function buildStarterRule(request: string): string {
	const slug = slugify(request);
	return [
		`name: ${slug}`,
		"enabled: true",
		"priority: 0",
		"on:",
		"  event: input",
		"when:",
		"  field: input.text",
		"  op: contains",
		`  value: ${JSON.stringify(request)}`,
		"do:",
		"  - kind: notify",
		"    level: info",
		`    text: ${JSON.stringify(`Matched: ${request}`)}`,
	].join("\n") + "\n";
}

export default function hookify(pi: ExtensionAPI) {
	const runtimePi = pi as ExtensionAPI & {
		on(event: string, handler: (event: unknown, ctx: any) => Promise<unknown> | unknown): void;
	};

	pi.registerCommand("hookify", {
		description: "Create a starter Hookify V2 YAML rule in .pi/",
		handler: async (args: string, ctx: HookifyCommandContext) => {
			const request = args.trim();
			if (!request) {
				notify(ctx, "Hookify V2 uses YAML rules in .pi/. Run /hookify <short description> to create a starter file.", "info");
				return;
			}
			const filePath = buildRulePath(ctx.cwd, slugify(request));
			if (fs.existsSync(filePath)) {
				notify(ctx, `Rule already exists: ${path.relative(ctx.cwd, filePath) || filePath}`, "warning");
				return;
			}
			const initial = buildStarterRule(request);
			const content = ctx.hasUI
				? (await ctx.ui.editor(`Create ${path.relative(ctx.cwd, filePath) || filePath}`, initial)) ?? initial
				: initial;
			fs.writeFileSync(filePath, content, "utf8");
			notify(ctx, `Created ${path.relative(ctx.cwd, filePath) || filePath}`, "info");
		},
	});

	const engine = new HookifyEngine(pi);
	let watcher: HookifyWatcher | null = null;

	pi.registerCommand("hookify:list", {
		description: "List Hookify V2 YAML rules from .pi/",
		handler: async (_args: string, ctx: HookifyCommandContext) => {
			const repository = new HookifyRuleRepository(ctx.cwd);
			const parsed = repository.getRuleFiles().map((filePath) => repository.parseRuleFile(filePath));
			const rules = parsed.flatMap((item) => (item.rule ? [item.rule] : []));
			const errors = parsed.flatMap((item) => (item.rule || !item.error ? [] : [item.error]));
			const lines = ["Hookify V2 rules", "", ...formatRuleSummary(ctx.cwd, rules)];
			if (errors.length > 0) {
				lines.push("", "Parse errors:", ...errors.map((error) => `- ${error}`));
			}
			if (ctx.hasUI) {
				await ctx.ui.editor("Hookify V2 rules", lines.join("\n"));
			} else {
				console.log(lines.join("\n"));
			}
		},
	});

	pi.registerCommand("hookify:configure", {
		description: "Enable or disable Hookify V2 YAML rules",
		handler: async (args: string, ctx: HookifyCommandContext) => {
			const repository = new HookifyRuleRepository(ctx.cwd);
			const rules = repository.getRuleFiles()
				.map((filePath) => repository.parseRuleFile(filePath).rule)
				.filter((rule): rule is HookifyRule => Boolean(rule));
			if (rules.length === 0) {
				notify(ctx, "No Hookify V2 YAML rules found in .pi/", "warning");
				return;
			}
			const trimmed = args.trim();
			if (trimmed) {
				const [name, state] = trimmed.split(/\s+/, 2);
				const rule = rules.find((item) => item.name === name || path.basename(item.filePath) === name);
				if (!rule) {
					notify(ctx, `Rule not found: ${name}`, "warning");
					return;
				}
				const nextEnabled = state === "on" ? true : state === "off" ? false : !rule.enabled;
				repository.setRuleEnabled(rule.filePath, nextEnabled);
				notify(ctx, `${rule.name} ${nextEnabled ? "enabled" : "disabled"}`, "info");
				return;
			}
			if (!ctx.hasUI) {
				console.log(formatRuleSummary(ctx.cwd, rules).join("\n"));
				return;
			}
			const rule = await chooseRule(ctx, ctx.cwd, rules);
			if (!rule) return;
			const choice = await ctx.ui.select(`Set state for ${rule.name}`, ["enabled", "disabled", "toggle", "cancel"]);
			if (!choice || choice === "cancel") return;
			const nextEnabled = choice === "enabled" ? true : choice === "disabled" ? false : !rule.enabled;
			repository.setRuleEnabled(rule.filePath, nextEnabled);
			notify(ctx, `${rule.name} ${nextEnabled ? "enabled" : "disabled"}`, "info");
		},
	});

	pi.on("session_start", async (_event: any, ctx: any) => {
		watcher?.stop();
		watcher = new HookifyWatcher(pi, engine);
		watcher.start(ctx.cwd, ctx);
	});

	pi.on("session_shutdown", async () => {
		watcher?.stop();
		watcher = null;
	});

	pi.on("input", async (event: any, ctx: any) => engine.runEvent("input", normalizeInputEvent(event), ctx) ?? { action: "continue" as const });
	pi.on("tool_call", async (event: any, ctx: any) => engine.runEvent("tool_call", normalizeToolCallEvent(event), ctx));
	pi.on("tool_result", async (event: any, ctx: any) => engine.runEvent("tool_result", normalizeToolResultEvent(event), ctx));
	pi.on("before_agent_start", async (event: any, ctx: any) => engine.runEvent("before_agent_start", normalizeBeforeAgentStartEvent(event), ctx));
	pi.on("context", async (event: any, ctx: any) => engine.runEvent("context", normalizeContextEvent(event), ctx));
	pi.on("user_bash", async (event: any, ctx: any) => engine.runEvent("user_bash", normalizeUserBashEvent(event), ctx));

	for (const eventName of STRUCTURAL_RESPONSE_EVENTS) {
		runtimePi.on(eventName, async (event: unknown, ctx: any) => engine.runEvent(eventName, normalizeSimpleEvent(eventName, event), ctx));
	}

	for (const eventName of OBSERVE_ONLY_EVENTS) {
		runtimePi.on(eventName, async (event: unknown, ctx: any) => {
			await engine.runEvent(eventName, normalizeSimpleEvent(eventName, event), ctx);
			return undefined;
		});
	}
}
