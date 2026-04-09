import * as path from "node:path";
import * as fs from "node:fs";
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { getSharedAskUserQuestionBridge } from "pi-claude-runtime-core/runtime-bridge";
import type { SharedAskUserParams } from "pi-claude-runtime-core/ask-user-bridge";
import { evaluateRules, type MatchInput } from "./matcher.js";
import {
	getPrimaryRulesDir,
	getRuleFiles,
	loadRules,
	parseRuleFile,
	setRuleEnabled,
	type HookifyAction,
	type HookifyEvent,
	type Rule,
} from "./rules.js";

interface GeneratedRuleDraft {
	name: string;
	event: Exclude<HookifyEvent, "all" | "stop" | "tool">;
	action: "warn" | "block";
	pattern: string;
	message: string;
}

interface HookifyDraftOverrides {
	event?: GeneratedRuleDraft["event"];
	action?: GeneratedRuleDraft["action"];
}

type ApprovalMemory = "always_approve" | "always_deny";
type ApprovalState = Record<string, ApprovalMemory>;
type HandlerKind = "tool_call" | "input";

type ExecutionInput = MatchInput & {
	handlerKind: HandlerKind;
	originalText?: string;
};

type ExecutionOutcome = {
	block: boolean;
	reason?: string;
};

const APPROVAL_STATE_TYPE = "hookify-approval-state";
const MESSAGE_TYPE = "hookify-msg";

function safeJson(value: unknown): string {
	try {
		return JSON.stringify(value) ?? "";
	} catch {
		return "";
	}
}

function buildDynamicToolFields(input: Record<string, unknown>): Record<string, string> {
	const fields: Record<string, string> = {};
	for (const [key, value] of Object.entries(input)) {
		if (typeof value === "string") {
			fields[key] = value;
			continue;
		}
		if (typeof value === "number" || typeof value === "boolean") {
			fields[key] = String(value);
			continue;
		}
		if (value != null) {
			fields[`${key}_json`] = safeJson(value);
		}
	}
	return fields;
}

function buildToolMatchInput(event: HookifyEvent, toolName: string, input: Record<string, unknown>): MatchInput {
	const normalizedTool = toolName.toLowerCase();
	const filePath = typeof input.path === "string"
		? input.path
		: typeof input.file_path === "string"
			? input.file_path
			: "";
	const newText =
		typeof input.content === "string"
			? input.content
			: typeof input.new_string === "string"
				? input.new_string
				: Array.isArray(input.edits)
					? input.edits
							.map((edit) => (edit && typeof edit === "object" && typeof (edit as { new_string?: unknown }).new_string === "string"
								? (edit as { new_string: string }).new_string
								: ""))
							.join(" ")
					: "";
	const oldText = typeof input.old_string === "string" ? input.old_string : "";
	const command = typeof input.command === "string" ? input.command : "";
	const toolInputJson = safeJson(input);

	return {
		event,
		toolName: toolName,
		fields: {
			...buildDynamicToolFields(input),
			command,
			file_path: filePath,
			new_text: newText,
			new_string: newText,
			old_text: oldText,
			old_string: oldText,
			content: newText || toolInputJson,
			tool_name: normalizedTool,
			tool_input_json: toolInputJson,
		},
	};
}

function formatRuleSummary(cwd: string, rules: Rule[]): string[] {
	if (rules.length === 0) {
		return ["No hookify rules found in .pi/ (legacy .claude/ is also supported for reading)."];
	}

	return rules.map((rule) => {
		const rel = path.relative(cwd, rule.filePath) || rule.filePath;
		const preview = rule.message.split(/\n+/)[0] || "(no message)";
		return `${rule.enabled ? "[on]" : "[off]"} ${rule.name} :: ${rule.event} :: ${rule.action} :: ${rel} :: ${preview}`;
	});
}

async function chooseRule(ctx: any, cwd: string, rules: Rule[]): Promise<Rule | null> {
	if (rules.length === 0) return null;
	const options = rules.map((rule) => `${rule.enabled ? "[on]" : "[off]"} ${rule.name} (${path.relative(cwd, rule.filePath)})`);
	const selected = await ctx.ui.select("Choose a hookify rule", [...options, "Cancel"]);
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

function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function inferDraft(input: string): GeneratedRuleDraft {
	const text = input.trim();
	const lower = text.toLowerCase();
	const action: "warn" | "block" = /\b(block|prevent|deny|stop)\b/.test(lower) ? "block" : "warn";

	if (/rm\s+-rf/.test(lower)) {
		return {
			name: `${action}-dangerous-rm`,
			event: "bash",
			action,
			pattern: "rm\\s+-rf",
			message: "Dangerous rm command detected. Verify the path before continuing.",
		};
	}

	if (/console\.log|console log/.test(lower)) {
		return {
			name: `${action}-console-log`,
			event: "file",
			action,
			pattern: "console\\.log\\(",
			message: "Debug logging detected. Remove console.log before wrapping up.",
		};
	}

	if (/debugger/.test(lower)) {
		return {
			name: `${action}-debugger`,
			event: "file",
			action,
			pattern: "debugger;",
			message: "Debugger statement detected. Remove it before finishing.",
		};
	}

	if (/\.env|secret|token|credential|api key|apikey/.test(lower)) {
		return {
			name: `${action}-sensitive-files`,
			event: "file",
			action,
			pattern: "\\.env$|secret|token|credential|api[_-]?key",
			message: "Sensitive file or credential-like content detected. Double-check that nothing secret is being committed.",
		};
	}

	if (/prompt|ask|say|phrase|wording/.test(lower)) {
		return {
			name: `${action}-${slugify(text)}`,
			event: "prompt",
			action,
			pattern: escapeRegex(text),
			message: "Prompt matched a hookify-generated rule.",
		};
	}

	return {
		name: `${action}-${slugify(text)}`,
		event: /edit|write|file|code|typescript|javascript|ts|js/.test(lower) ? "file" : "bash",
		action,
		pattern: escapeRegex(text),
		message: "This action matched a hookify-generated rule.",
	};
}

function renderRuleFile(draft: GeneratedRuleDraft): string {
	return [
		"---",
		`name: ${draft.name}`,
		"enabled: true",
		`event: ${draft.event}`,
		`pattern: ${draft.pattern}`,
		`action: ${draft.action}`,
		"---",
		"",
		draft.message,
		"",
	].join("\n");
}

function ensureRulesDir(cwd: string): string {
	const dir = getPrimaryRulesDir(cwd);
	fs.mkdirSync(dir, { recursive: true });
	return dir;
}

function buildRulePath(cwd: string, name: string): string {
	return path.join(ensureRulesDir(cwd), `hookify.${name}.local.md`);
}

function applyDraftOverrides(draft: GeneratedRuleDraft, overrides: HookifyDraftOverrides): GeneratedRuleDraft {
	return {
		...draft,
		event: overrides.event ?? draft.event,
		action: overrides.action ?? draft.action,
		name:
			overrides.action && !draft.name.startsWith(`${draft.action}-`)
				? draft.name
				: draft.name.replace(/^(warn|block)-/, `${overrides.action ?? draft.action}-`),
	};
}

function getConfirmationQuestions(draft: GeneratedRuleDraft, request: string): SharedAskUserParams {
	const eventOptions: SharedAskUserParams["questions"][number]["options"] = [
		{
			label: draft.event === "bash" ? "Bash (Recommended)" : "Bash",
			description: "Match shell commands before the bash tool runs.",
			preview: `Pattern: ${draft.pattern}`,
		},
		{
			label: draft.event === "file" ? "File (Recommended)" : "File",
			description: "Match writes and edits to files.",
			preview: `Message: ${draft.message}`,
		},
		{
			label: draft.event === "prompt" ? "Prompt (Recommended)" : "Prompt",
			description: "Match user prompt submission before the model runs.",
			preview: `Request: ${request}`,
		},
	];

	const actionOptions: SharedAskUserParams["questions"][number]["options"] = [
		{
			label: draft.action === "warn" ? "Warn (Recommended)" : "Warn",
			description: "Show a warning but allow the action to continue.",
		},
		{
			label: draft.action === "block" ? "Block (Recommended)" : "Block",
			description: "Stop the action when the rule matches.",
		},
	];

	return {
		questions: [
			{
				question: "Which kind of action should this rule watch?",
				header: "Event",
				options: eventOptions,
			},
			{
				question: "Should the rule warn or block?",
				header: "Action",
				options: actionOptions,
			},
		],
		metadata: {
			source: "pi-hookify",
		},
	};
}

function parseEventAnswer(answer: string | undefined, fallback: GeneratedRuleDraft["event"]): GeneratedRuleDraft["event"] {
	const normalized = (answer ?? "").toLowerCase();
	if (normalized.includes("prompt")) return "prompt";
	if (normalized.includes("file")) return "file";
	if (normalized.includes("bash")) return "bash";
	return fallback;
}

function parseActionAnswer(answer: string | undefined, fallback: GeneratedRuleDraft["action"]): GeneratedRuleDraft["action"] {
	const normalized = (answer ?? "").toLowerCase();
	if (normalized.includes("block")) return "block";
	if (normalized.includes("warn")) return "warn";
	return fallback;
}

async function collectDraftOverrides(request: string, draft: GeneratedRuleDraft, ctx: any): Promise<HookifyDraftOverrides | null> {
	const bridge = getSharedAskUserQuestionBridge();
	if (bridge && ctx.hasUI) {
		const outcome = await bridge.ask(ctx, getConfirmationQuestions(draft, request));
		if (outcome.action !== "answered") return null;
		return {
			event: parseEventAnswer(outcome.answers["Which kind of action should this rule watch?"], draft.event),
			action: parseActionAnswer(outcome.answers["Should the rule warn or block?"], draft.action),
		};
	}

	if (!ctx.hasUI) return {};

	const eventChoice = await ctx.ui.select("Which event should this rule watch?", ["bash", "file", "prompt", "cancel"]);
	if (!eventChoice || eventChoice === "cancel") return null;
	const actionChoice = await ctx.ui.select("Should the rule warn or block?", ["warn", "block", "cancel"]);
	if (!actionChoice || actionChoice === "cancel") return null;
	return {
		event: eventChoice as GeneratedRuleDraft["event"],
		action: actionChoice as GeneratedRuleDraft["action"],
	};
}

async function promptForRuleIdea(ctx: any): Promise<string | null> {
	const bridge = getSharedAskUserQuestionBridge();
	if (bridge && ctx.hasUI) {
		const outcome = await bridge.ask(ctx, {
			questions: [
				{
					question: "What behavior should this hookify rule target?",
					header: "Behavior",
					options: [
						{
							label: "Dangerous command (Recommended)",
							description: "Commands like rm -rf, sudo, chmod 777, or similar shell risks.",
							preview: "Warn me before using rm -rf",
						},
						{
							label: "Debug code",
							description: "Code patterns like console.log or debugger statements.",
							preview: "Block console.log in TypeScript files",
						},
						{
							label: "Sensitive data",
							description: "Secrets, tokens, .env files, or credential-like content.",
							preview: "Warn me about secrets in .env files",
						},
					],
				},
			],
			metadata: {
				source: "pi-hookify",
			},
		});
		if (outcome.action !== "answered") return null;
		const answer = outcome.answers["What behavior should this hookify rule target?"];
		return answer?.trim() || null;
	}

	if (!ctx.hasUI) return null;
	const choice = await ctx.ui.select("What behavior should this hookify rule target?", [
		"Warn me before using rm -rf",
		"Block console.log in TypeScript files",
		"Warn me about secrets in .env files",
		"Cancel",
	]);
	if (!choice || choice === "Cancel") return null;
	return choice;
}

function ruleKey(rule: Rule): string {
	return `${rule.filePath}::${rule.name}`;
}

function getApprovalState(ctx: any): ApprovalState {
	const entries = typeof ctx?.sessionManager?.getEntries === "function" ? ctx.sessionManager.getEntries() : [];
	const matches = entries.filter((entry: any) => entry?.type === "custom" && entry.customType === APPROVAL_STATE_TYPE);
	const latest = matches.at(-1);
	if (!latest || typeof latest.data !== "object" || !latest.data) return {};
	return latest.data as ApprovalState;
}

function persistApprovalState(pi: ExtensionAPI, nextState: ApprovalState): void {
	pi.appendEntry(APPROVAL_STATE_TYPE, nextState);
}

function renderTemplate(text: string | undefined, rule: Rule, input: ExecutionInput): string {
	const base = text ?? rule.message;
	if (!base) return "";
	return base.replace(/\{\{\s*([a-z0-9_\.]+)\s*\}\}/gi, (_match, token) => {
		if (token === "rule.name") return rule.name;
		if (token === "event") return input.event;
		if (token === "tool_name") return input.toolName ?? "";
		return input.fields[token] ?? "";
	});
}

function parseDetailsJson(raw: string | undefined): Record<string, unknown> | undefined {
	if (!raw) return undefined;
	try {
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
	} catch {
		return undefined;
	}
}

function notify(ctx: any, message: string, type: "info" | "warning" | "error" = "info"): void {
	if (!message) return;
	if (ctx.hasUI) ctx.ui.notify(message, type);
	else console.log(message);
}

function buildRuleMessage(rule: Rule, input: ExecutionInput): string {
	const fallback = renderTemplate(rule.message, rule, input);
	return `**[${rule.name}]**\n${fallback}`.trim();
}

async function handleApproval(pi: ExtensionAPI, rule: Rule, input: ExecutionInput, ctx: any): Promise<ExecutionOutcome> {
	const approvals = getApprovalState(ctx);
	const remembered = approvals[ruleKey(rule)];
	if (remembered === "always_approve") return { block: false };
	if (remembered === "always_deny") {
		const reason = renderTemplate(rule.approvalMessage, rule, input) || buildRuleMessage(rule, input);
		return { block: true, reason };
	}

	const title = renderTemplate(rule.approvalTitle, rule, input) || `Approve ${rule.name}?`;
	const message = renderTemplate(rule.approvalMessage, rule, input) || buildRuleMessage(rule, input);
	if (!ctx.hasUI) {
		return { block: true, reason: `${message}\nApproval required, but no interactive UI is available.`.trim() };
	}

	notify(ctx, message, "warning");
	const choice = await ctx.ui.select(title, ["Yes", "No", "Always approve", "Always deny", "Cancel"]);
	if (!choice || choice === "Cancel" || choice === "No") {
		return { block: true, reason: message };
	}

	if (rule.approvalRemember && (choice === "Always approve" || choice === "Always deny")) {
		const nextState: ApprovalState = {
			...approvals,
			[ruleKey(rule)]: choice === "Always approve" ? "always_approve" : "always_deny",
		};
		persistApprovalState(pi, nextState);
	}

	if (choice === "Always deny") {
		return { block: true, reason: message };
	}

	return { block: false };
}

async function handleAsk(pi: ExtensionAPI, rule: Rule, input: ExecutionInput, ctx: any): Promise<ExecutionOutcome> {
	const bridge = getSharedAskUserQuestionBridge();
	if (!bridge) {
		const reason = `Hookify rule ${rule.name} requires the shared AskUserQuestion bridge, but it is unavailable.`;
		return { block: true, reason };
	}
	if (!rule.questions || rule.questions.length === 0) {
		const reason = `Hookify rule ${rule.name} is missing questions. Set questions or questions_json in the rule frontmatter.`;
		return { block: true, reason };
	}

	const outcome = await bridge.ask(ctx, {
		questions: rule.questions,
		metadata: {
			source: "pi-hookify",
		},
	});
	if (outcome.action !== "answered") {
		return { block: true, reason: `Hookify question flow for ${rule.name} was not completed.` };
	}

	const summary = Object.entries(outcome.answers)
		.map(([question, answer]) => `${question}: ${answer}`)
		.join("\n");
	const customContent = [
		`Hookify collected follow-up answers for rule \`${rule.name}\`.`,
		summary ? `Answers:\n${summary}` : "No answers were captured.",
	].join("\n\n");
	pi.sendMessage({
		customType: "hookify-ask-answer",
		content: customContent,
		display: true,
		details: {
			rule: rule.name,
			event: input.event,
			answers: outcome.answers,
			...(outcome.annotations ? { annotations: outcome.annotations } : {}),
		},
	}, { deliverAs: "steer" });

	const answerMessage = renderTemplate(rule.messageOnAnswer, rule, input);
	if (answerMessage) notify(ctx, answerMessage, "info");
	return { block: false };
}

async function handleAct(pi: ExtensionAPI, rule: Rule, input: ExecutionInput, ctx: any): Promise<ExecutionOutcome> {
	if (rule.actWhen === "after") {
		notify(ctx, `Rule ${rule.name} requested act_when=after; running it during preflight instead.`, "warning");
	}

	try {
		if (rule.run) {
			const execCwd = rule.cwd ? path.resolve(ctx.cwd, rule.cwd) : ctx.cwd;
			const result = await pi.exec("bash", ["-lc", renderTemplate(rule.run, rule, input)], {
				cwd: execCwd,
				timeout: rule.timeoutMs,
			});
			if (result.code !== 0 && rule.blockOnFailure) {
				return {
					block: true,
					reason: `Hookify action ${rule.name} failed with exit code ${result.code}.\n${(result.stderr || result.stdout).trim()}`.trim(),
				};
			}
			if (result.code !== 0) {
				notify(ctx, `Rule ${rule.name} action failed: ${(result.stderr || result.stdout).trim() || `exit code ${result.code}`}`, "warning");
			}
		}

		if (rule.toolRequest) {
			pi.sendMessage({
				customType: "hookify-act",
				content: `Hookify requested a follow-up tool action for rule \`${rule.name}\`.\n\nRequest:\n${renderTemplate(rule.toolRequest, rule, input)}`,
				display: true,
				details: {
					rule: rule.name,
					event: input.event,
					toolName: input.toolName,
					fields: input.fields,
				},
			}, { deliverAs: "steer", triggerTurn: true });
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (rule.blockOnFailure) {
			return { block: true, reason: `Hookify action ${rule.name} failed: ${message}` };
		}
		notify(ctx, `Rule ${rule.name} action failed: ${message}`, "warning");
	}

	return { block: false };
}

function handleMsg(pi: ExtensionAPI, rule: Rule, input: ExecutionInput): void {
	const content = renderTemplate(rule.send, rule, input) || buildRuleMessage(rule, input);
	pi.sendMessage({
		customType: rule.customType || MESSAGE_TYPE,
		content,
		display: rule.display,
		details: {
			rule: rule.name,
			event: input.event,
			toolName: input.toolName,
			fields: input.fields,
			...(parseDetailsJson(rule.detailsJson) ?? {}),
		},
	}, {
		deliverAs: rule.deliverAs,
		triggerTurn: rule.triggerTurn,
	});
}

async function executeMatchedRules(pi: ExtensionAPI, rules: Rule[], input: ExecutionInput, ctx: any): Promise<ExecutionOutcome> {
	for (const rule of rules) {
		switch (rule.action as HookifyAction) {
			case "warn": {
				notify(ctx, buildRuleMessage(rule, input), "info");
				break;
			}
			case "block": {
				const reason = buildRuleMessage(rule, input);
				notify(ctx, reason, "warning");
				return { block: true, reason };
			}
			case "request_approval": {
				const outcome = await handleApproval(pi, rule, input, ctx);
				if (outcome.block) {
					notify(ctx, outcome.reason ?? buildRuleMessage(rule, input), "warning");
					return outcome;
				}
				break;
			}
			case "ask": {
				const outcome = await handleAsk(pi, rule, input, ctx);
				if (outcome.block) {
					notify(ctx, outcome.reason ?? buildRuleMessage(rule, input), "warning");
					return outcome;
				}
				break;
			}
			case "act": {
				const outcome = await handleAct(pi, rule, input, ctx);
				if (outcome.block) {
					notify(ctx, outcome.reason ?? buildRuleMessage(rule, input), "warning");
					return outcome;
				}
				break;
			}
			case "msg": {
				handleMsg(pi, rule, input);
				break;
			}
		}
	}

	return { block: false };
}

export default function hookify(pi: ExtensionAPI) {
	pi.registerCommand("hookify", {
		description: "Generate a hookify rule from a short natural-language instruction",
		handler: async (args: string, ctx: any) => {
			let trimmed = args.trim();
			if (!trimmed) {
				const guidedRequest = await promptForRuleIdea(ctx);
				if (!guidedRequest) {
					if (!ctx.hasUI) console.log("Usage: /hookify <rule idea>");
					return;
				}
				trimmed = guidedRequest;
			}

			const inferredDraft = inferDraft(trimmed);
			const overrides = await collectDraftOverrides(trimmed, inferredDraft, ctx);
			if (overrides === null) return;
			const draft = applyDraftOverrides(inferredDraft, overrides);
			const filePath = buildRulePath(ctx.cwd, draft.name);
			const relPath = path.relative(ctx.cwd, filePath) || filePath;
			const initialContent = renderRuleFile(draft);

			if (fs.existsSync(filePath) && ctx.hasUI) {
				const overwrite = await ctx.ui.confirm(
					"Overwrite existing hookify rule?",
					`${relPath} already exists. Replace it?`,
				);
				if (!overwrite) return;
			}

			const content = ctx.hasUI
				? (await ctx.ui.editor(`Review ${relPath}`, initialContent)) ?? initialContent
				: initialContent;

			fs.writeFileSync(filePath, content, "utf8");

			if (ctx.hasUI) {
				ctx.ui.notify(`Created ${relPath}`, "info");
			} else {
				console.log(`Created ${relPath}`);
			}
		},
	});

	pi.on("tool_call", async (event: any, ctx: any) => {
		const toolName = event.toolName.toLowerCase();
		const isBash = toolName === "bash";
		const isFile = toolName === "write" || toolName === "edit" || toolName === "multiedit" || toolName === "multi_edit";

		const ruleEvent: HookifyEvent = isBash ? "bash" : isFile ? "file" : "tool";
		const rules = loadRules(ctx.cwd);
		const matchInput = buildToolMatchInput(ruleEvent, event.toolName, event.input as Record<string, unknown>);
		const result = evaluateRules(rules, matchInput);
		if (result.matchedRules.length === 0) return undefined;

		const outcome = await executeMatchedRules(pi, result.matchedRules, {
			...matchInput,
			handlerKind: "tool_call",
		}, ctx);
		if (outcome.block) {
			return { block: true, reason: outcome.reason ?? "Blocked by hookify rule." };
		}

		return undefined;
	});

	pi.on("input", async (event: any, ctx: any) => {
		if (event.source === "extension") return { action: "continue" as const };
		const rules = loadRules(ctx.cwd, "prompt");
		const matchInput: MatchInput = {
			event: "prompt",
			fields: {
				user_prompt: event.text,
				content: event.text,
			},
		};
		const result = evaluateRules(rules, matchInput);
		if (result.matchedRules.length === 0) return { action: "continue" as const };

		const outcome = await executeMatchedRules(pi, result.matchedRules, {
			...matchInput,
			handlerKind: "input",
			originalText: event.text,
		}, ctx);
		if (outcome.block) {
			return { action: "handled" as const };
		}

		return { action: "continue" as const };
	});

	pi.registerCommand("hookify:list", {
		description: "List all configured hookify rules",
		handler: async (_args: string, ctx: any) => {
			const parsed = getRuleFiles(ctx.cwd).map((filePath) => parseRuleFile(filePath));
			const rules = parsed.flatMap((item) => (item.rule ? [item.rule] : []));
			const errors = parsed.flatMap((item) => (item.rule || !item.error ? [] : [item.error]));
			const lines = ["Hookify rules", "", ...formatRuleSummary(ctx.cwd, rules)];
			if (errors.length > 0) {
				lines.push("", "Parse errors:", ...errors.map((error) => `- ${error}`));
			}
			if (ctx.hasUI) {
				await ctx.ui.editor("Hookify rules", lines.join("\n"));
			} else {
				console.log(lines.join("\n"));
			}
		},
	});

	pi.registerCommand("hookify:configure", {
		description: "Enable or disable hookify rules",
		handler: async (args: string, ctx: any) => {
			const rules = getRuleFiles(ctx.cwd)
				.map((filePath) => parseRuleFile(filePath).rule)
				.filter((rule): rule is Rule => Boolean(rule));
			if (rules.length === 0) {
				if (ctx.hasUI) ctx.ui.notify("No hookify rules found in .pi/ (legacy .claude/ is also supported for reading).", "warning");
				else console.log("No hookify rules found in .pi/ (legacy .claude/ is also supported for reading).");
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
				setRuleEnabled(rule.filePath, nextEnabled);
				ctx.ui.notify(`${rule.name} ${nextEnabled ? "enabled" : "disabled"}`, "info");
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
			setRuleEnabled(rule.filePath, nextEnabled);
			ctx.ui.notify(`${rule.name} ${nextEnabled ? "enabled" : "disabled"}`, "info");
		},
	});
}

