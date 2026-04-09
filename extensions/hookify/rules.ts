import * as fs from "node:fs";
import * as path from "node:path";
import type { SharedAskUserQuestion } from "pi-claude-runtime-core/ask-user-bridge";

export type HookifyEvent = "all" | "tool" | "bash" | "file" | "prompt" | "stop";
export type HookifyAction = "warn" | "block" | "request_approval" | "ask" | "act" | "msg";
export type HookifyOperator =
	| "regex_match"
	| "contains"
	| "equals"
	| "not_contains"
	| "starts_with"
	| "ends_with";
export type HookifyAskMode = "continue";
export type HookifyActWhen = "before" | "after";
export type HookifyMessageDelivery = "steer" | "followUp" | "nextTurn";

export interface Condition {
	field: string;
	operator: HookifyOperator;
	pattern: string;
}

export interface Rule {
	name: string;
	enabled: boolean;
	event: HookifyEvent;
	pattern?: string;
	conditions: Condition[];
	action: HookifyAction;
	toolMatcher?: string;
	message: string;
	filePath: string;
	approvalTitle?: string;
	approvalMessage?: string;
	approvalRemember: boolean;
	questions?: SharedAskUserQuestion[];
	askMode?: HookifyAskMode;
	messageOnAnswer?: string;
	run?: string;
	cwd?: string;
	timeoutMs?: number;
	toolRequest?: string;
	actWhen?: HookifyActWhen;
	blockOnFailure: boolean;
	customType?: string;
	send?: string;
	detailsJson?: string;
	display: boolean;
	triggerTurn: boolean;
	deliverAs: HookifyMessageDelivery;
}

export interface ParsedRuleFile {
	rule: Rule | null;
	error?: string;
}

const regexCache = new Map<string, RegExp>();
const PRIMARY_RULES_DIR = ".pi";
const LEGACY_RULES_DIR = ".claude";

function listRuleFilesInDir(dir: string): string[] {
	if (!fs.existsSync(dir)) return [];
	return fs
		.readdirSync(dir, { withFileTypes: true })
		.filter((entry: fs.Dirent) => entry.isFile() && /^hookify\..*\.local\.md$/i.test(entry.name))
		.map((entry: fs.Dirent) => path.join(dir, entry.name));
}

export function getPrimaryRulesDir(cwd: string): string {
	return path.join(cwd, PRIMARY_RULES_DIR);
}

export function getRuleFiles(cwd: string): string[] {
	const seen = new Set<string>();
	const files = [
		...listRuleFilesInDir(getPrimaryRulesDir(cwd)),
		...listRuleFilesInDir(path.join(cwd, LEGACY_RULES_DIR)),
	].filter((filePath) => {
		if (seen.has(filePath)) return false;
		seen.add(filePath);
		return true;
	});
	return files.sort((a: string, b: string) => a.localeCompare(b));
}

export function loadRules(cwd: string, event?: HookifyEvent): Rule[] {
	return getRuleFiles(cwd)
		.map((filePath) => parseRuleFile(filePath))
		.flatMap((parsed) => {
			if (!parsed.rule) return [];
			if (!parsed.rule.enabled) return [];
			if (event && parsed.rule.event !== "all" && parsed.rule.event !== event) return [];
			return [parsed.rule];
		});
}

export function parseRuleFile(filePath: string): ParsedRuleFile {
	try {
		const content = fs.readFileSync(filePath, "utf8");
		const { frontmatter, message } = extractFrontmatter(content);
		if (!frontmatter) {
			return { rule: null, error: "Missing YAML frontmatter" };
		}
		return { rule: normalizeRule(frontmatter, message, filePath) };
	} catch (error) {
		return {
			rule: null,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

export function extractFrontmatter(content: string): {
	frontmatter: Record<string, unknown> | null;
	message: string;
} {
	if (!content.startsWith("---")) {
		return { frontmatter: null, message: content.trim() };
	}

	const parts = content.split("---", 3);
	if (parts.length < 3) {
		return { frontmatter: null, message: content.trim() };
	}

	const lines = parts[1].split("\n");
	const frontmatter: Record<string, unknown> = {};
	let currentKey: string | null = null;
	let currentList: Array<Record<string, string> | string> = [];
	let currentDict: Record<string, string> = {};
	let inList = false;
	let inDictItem = false;

	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index];
		const stripped = line.trim();
		if (!stripped || stripped.startsWith("#")) continue;
		const indent = line.length - line.trimStart().length;

		if (indent === 0 && stripped.includes(":") && !stripped.startsWith("-")) {
			if (inList && currentKey) {
				if (inDictItem && Object.keys(currentDict).length > 0) currentList.push(currentDict);
				frontmatter[currentKey] = currentList;
				currentList = [];
				currentDict = {};
				inList = false;
				inDictItem = false;
			}

			const [rawKey, ...rest] = line.split(":");
			const key = rawKey.trim();
			const value = rest.join(":").trim();
			if (!value) {
				if (key === "questions") {
					const blockLines: string[] = [];
					for (let inner = index + 1; inner < lines.length; inner += 1) {
						const candidate = lines[inner];
						const candidateTrimmed = candidate.trim();
						if (!candidateTrimmed || candidateTrimmed.startsWith("#")) {
							blockLines.push(candidate);
							continue;
						}
						const candidateIndent = candidate.length - candidate.trimStart().length;
						if (candidateIndent === 0) break;
						blockLines.push(candidate);
						index = inner;
					}
					frontmatter[key] = parseQuestionsBlock(blockLines);
					continue;
				}
				currentKey = key;
				inList = true;
				continue;
			}
			frontmatter[key] = parseScalar(value);
			continue;
		}

		if (inList && stripped.startsWith("-")) {
			if (inDictItem && Object.keys(currentDict).length > 0) {
				currentList.push(currentDict);
				currentDict = {};
			}
			const itemText = stripped.slice(1).trim();
			if (itemText.includes(":") && itemText.includes(",")) {
				const itemDict: Record<string, string> = {};
				for (const part of itemText.split(",")) {
					const [rawKey, ...rest] = part.split(":");
					if (!rest.length) continue;
					itemDict[rawKey.trim()] = stripQuotes(rest.join(":").trim());
				}
				currentList.push(itemDict);
				inDictItem = false;
				continue;
			}
			if (itemText.includes(":")) {
				const [rawKey, ...rest] = itemText.split(":");
				currentDict = { [rawKey.trim()]: stripQuotes(rest.join(":").trim()) };
				inDictItem = true;
				continue;
			}
			currentList.push(stripQuotes(itemText));
			inDictItem = false;
			continue;
		}

		if (indent > 2 && inDictItem && stripped.includes(":")) {
			const [rawKey, ...rest] = stripped.split(":");
			currentDict[rawKey.trim()] = stripQuotes(rest.join(":").trim());
		}
	}

	if (inList && currentKey) {
		if (inDictItem && Object.keys(currentDict).length > 0) currentList.push(currentDict);
		frontmatter[currentKey] = currentList;
	}

	return { frontmatter, message: parts[2].trim() };
}

function normalizeRule(frontmatter: Record<string, unknown>, message: string, filePath: string): Rule {
	const event = normalizeEvent(frontmatter.event);
	const pattern = typeof frontmatter.pattern === "string" ? frontmatter.pattern : undefined;
	const parsedConditions = Array.isArray(frontmatter.conditions)
		? frontmatter.conditions
				.map((item) => normalizeCondition(item))
				.filter((item): item is Condition => item !== null)
		: [];
	const questions = normalizeQuestions(frontmatter.questions, frontmatter.questions_json);
	const conditions = parsedConditions.length > 0 ? parsedConditions : inferLegacyConditions(event, pattern);
	const action = normalizeAction(frontmatter.action);
	const enabled = typeof frontmatter.enabled === "boolean" ? frontmatter.enabled : frontmatter.enabled !== "false";

	return {
		name: typeof frontmatter.name === "string" ? frontmatter.name : path.basename(filePath, ".local.md"),
		enabled,
		event,
		pattern,
		conditions,
		action,
		toolMatcher: typeof frontmatter.tool_matcher === "string" ? frontmatter.tool_matcher : undefined,
		message: message.trim(),
		filePath,
		approvalTitle: typeof frontmatter.approval_title === "string" ? frontmatter.approval_title : undefined,
		approvalMessage: typeof frontmatter.approval_message === "string" ? frontmatter.approval_message : undefined,
		approvalRemember: frontmatter.approval_remember !== "false" && frontmatter.approval_remember !== false,
		questions,
		askMode: normalizeAskMode(frontmatter.ask_mode),
		messageOnAnswer: typeof frontmatter.message_on_answer === "string" ? frontmatter.message_on_answer : undefined,
		run: typeof frontmatter.run === "string" ? frontmatter.run : undefined,
		cwd: typeof frontmatter.cwd === "string" ? frontmatter.cwd : undefined,
		timeoutMs: normalizeNumber(frontmatter.timeout_ms),
		toolRequest: typeof frontmatter.tool_request === "string" ? frontmatter.tool_request : undefined,
		actWhen: normalizeActWhen(frontmatter.act_when),
		blockOnFailure: frontmatter.block_on_failure === true || frontmatter.block_on_failure === "true",
		customType: typeof frontmatter.custom_type === "string" ? frontmatter.custom_type : undefined,
		send: typeof frontmatter.send === "string" ? frontmatter.send : undefined,
		detailsJson: typeof frontmatter.details_json === "string" ? frontmatter.details_json : undefined,
		display: frontmatter.display !== false && frontmatter.display !== "false",
		triggerTurn: frontmatter.trigger_turn === true || frontmatter.trigger_turn === "true",
		deliverAs: normalizeDeliverAs(frontmatter.deliver_as),
	};
}

function parseQuestionsBlock(lines: string[]): SharedAskUserQuestion[] {
	const questions: Array<Record<string, unknown>> = [];
	let currentQuestion: Record<string, unknown> | null = null;
	let currentOption: Record<string, unknown> | null = null;

	for (const line of lines) {
		const stripped = line.trim();
		if (!stripped || stripped.startsWith("#")) continue;
		const indent = line.length - line.trimStart().length;

		if (indent === 2 && stripped.startsWith("- ")) {
			currentQuestion = {};
			questions.push(currentQuestion);
			currentOption = null;
			assignInlineKeyValue(currentQuestion, stripped.slice(2).trim());
			continue;
		}

		if (!currentQuestion) continue;

		if (indent === 4 && stripped === "options:") {
			currentQuestion.options = [];
			currentOption = null;
			continue;
		}

		if (indent === 4 && stripped.includes(":")) {
			assignKeyValue(currentQuestion, stripped);
			currentOption = null;
			continue;
		}

		if (indent === 6 && stripped.startsWith("- ")) {
			const options = Array.isArray(currentQuestion.options) ? currentQuestion.options as Record<string, unknown>[] : [];
			if (!Array.isArray(currentQuestion.options)) currentQuestion.options = options;
			currentOption = {};
			options.push(currentOption);
			assignInlineKeyValue(currentOption, stripped.slice(2).trim());
			continue;
		}

		if (indent >= 8 && currentOption && stripped.includes(":")) {
			assignKeyValue(currentOption, stripped);
		}
	}

	return questions.map((question) => normalizeQuestion(question)).filter((item): item is SharedAskUserQuestion => item !== null);
}

function assignInlineKeyValue(target: Record<string, unknown>, text: string): void {
	if (!text.includes(":")) return;
	assignKeyValue(target, text);
}

function assignKeyValue(target: Record<string, unknown>, text: string): void {
	const [rawKey, ...rest] = text.split(":");
	if (!rest.length) return;
	target[rawKey.trim()] = parseScalar(rest.join(":").trim());
}

function normalizeCondition(value: unknown): Condition | null {
	if (!value || typeof value !== "object") return null;
	const condition = value as Record<string, unknown>;
	if (typeof condition.field !== "string" || typeof condition.pattern !== "string") return null;
	const operator = normalizeOperator(condition.operator);
	return {
		field: condition.field,
		operator,
		pattern: condition.pattern,
	};
}

function normalizeQuestions(value: unknown, jsonValue: unknown): SharedAskUserQuestion[] | undefined {
	const fromValue = normalizeQuestionsArray(value);
	if (fromValue) return fromValue;
	if (typeof jsonValue !== "string") return undefined;
	try {
		const parsed = JSON.parse(jsonValue);
		return normalizeQuestionsArray(parsed);
	} catch {
		return undefined;
	}
}

function normalizeQuestionsArray(value: unknown): SharedAskUserQuestion[] | undefined {
	if (!Array.isArray(value) || value.length === 0) return undefined;
	const questions = value
		.map((item) => normalizeQuestion(item))
		.filter((item): item is SharedAskUserQuestion => item !== null);
	return questions.length > 0 ? questions : undefined;
}

function normalizeQuestion(value: unknown): SharedAskUserQuestion | null {
	if (!value || typeof value !== "object") return null;
	const question = value as Record<string, unknown>;
	if (typeof question.question !== "string" || typeof question.header !== "string") return null;
	const options = normalizeQuestionOptions(question.options);
	if (options.length < 2) return null;
	return {
		question: question.question,
		header: question.header,
		options,
		...(question.multiSelect === true || question.multi_select === true || question.multiSelect === "true" || question.multi_select === "true"
			? { multiSelect: true }
			: {}),
	};
}

function normalizeQuestionOptions(value: unknown): SharedAskUserQuestion["options"] {
	if (!Array.isArray(value)) return [];
	return value
		.map((item) => {
			if (!item || typeof item !== "object") return null;
			const option = item as Record<string, unknown>;
			if (typeof option.label !== "string" || typeof option.description !== "string") return null;
			return {
				label: option.label,
				description: option.description,
				...(typeof option.preview === "string" ? { preview: option.preview } : {}),
			};
		})
		.filter((item): item is SharedAskUserQuestion["options"][number] => item !== null);
}

function inferLegacyConditions(event: HookifyEvent, pattern?: string): Condition[] {
	if (!pattern) return [];
	const field = event === "bash" ? "command" : event === "file" ? "new_text" : event === "prompt" ? "user_prompt" : event === "tool" ? "tool_input_json" : "content";
	return [{ field, operator: "regex_match", pattern }];
}

function normalizeEvent(value: unknown): HookifyEvent {
	if (value === "tool" || value === "bash" || value === "file" || value === "prompt" || value === "stop" || value === "all") {
		return value;
	}
	return "all";
}

function normalizeAction(value: unknown): HookifyAction {
	switch (value) {
		case "block":
		case "request_approval":
		case "ask":
		case "act":
		case "msg":
		case "warn":
			return value;
		default:
			return "warn";
	}
}

function normalizeOperator(value: unknown): HookifyOperator {
	switch (value) {
		case "contains":
		case "equals":
		case "not_contains":
		case "starts_with":
		case "ends_with":
		case "regex_match":
			return value;
		default:
			return "regex_match";
	}
}

function normalizeAskMode(value: unknown): HookifyAskMode | undefined {
	return value === "continue" ? value : undefined;
}

function normalizeActWhen(value: unknown): HookifyActWhen | undefined {
	return value === "before" || value === "after" ? value : undefined;
}

function normalizeDeliverAs(value: unknown): HookifyMessageDelivery {
	switch (value) {
		case "steer":
		case "followUp":
		case "nextTurn":
			return value;
		default:
			return "nextTurn";
	}
}

function normalizeNumber(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number.parseInt(value.trim(), 10);
	return undefined;
}

function parseScalar(rawValue: string): unknown {
	const value = stripQuotes(rawValue);
	if (value === "true") return true;
	if (value === "false") return false;
	return value;
}

function stripQuotes(value: string): string {
	return value.replace(/^['"]|['"]$/g, "");
}

export function getCachedRegex(pattern: string): RegExp {
	let regex = regexCache.get(pattern);
	if (!regex) {
		regex = new RegExp(pattern, "i");
		regexCache.set(pattern, regex);
	}
	return regex;
}

export function setRuleEnabled(filePath: string, enabled: boolean): void {
	const content = fs.readFileSync(filePath, "utf8");
	const next = /^enabled:\s*(true|false)\s*$/m.test(content)
		? content.replace(/^enabled:\s*(true|false)\s*$/m, `enabled: ${enabled}`)
		: content.replace(/^name:\s*.*$/m, (line: string) => `${line}\nenabled: ${enabled}`);
	fs.writeFileSync(filePath, next, "utf8");
}
