import * as fs from "node:fs";
import * as path from "node:path";

export type HookifyEvent = "all" | "bash" | "file" | "prompt" | "stop";
export type HookifyAction = "warn" | "block";
export type HookifyOperator =
	| "regex_match"
	| "contains"
	| "equals"
	| "not_contains"
	| "starts_with"
	| "ends_with";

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
}

export interface ParsedRuleFile {
	rule: Rule | null;
	error?: string;
}

const regexCache = new Map<string, RegExp>();

export function getRuleFiles(cwd: string): string[] {
	const rulesDir = path.join(cwd, ".claude");
	if (!fs.existsSync(rulesDir)) return [];

	return fs
		.readdirSync(rulesDir, { withFileTypes: true })
		.filter((entry) => entry.isFile() && /^hookify\..*\.local\.md$/i.test(entry.name))
		.map((entry) => path.join(rulesDir, entry.name))
		.sort((a, b) => a.localeCompare(b));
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

	for (const line of lines) {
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

	const conditions = parsedConditions.length > 0 ? parsedConditions : inferLegacyConditions(event, pattern);
	const action = frontmatter.action === "block" ? "block" : "warn";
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
	};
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

function inferLegacyConditions(event: HookifyEvent, pattern?: string): Condition[] {
	if (!pattern) return [];
	const field = event === "bash" ? "command" : event === "file" ? "new_text" : event === "prompt" ? "user_prompt" : "content";
	return [{ field, operator: "regex_match", pattern }];
}

function normalizeEvent(value: unknown): HookifyEvent {
	if (value === "bash" || value === "file" || value === "prompt" || value === "stop" || value === "all") {
		return value;
	}
	return "all";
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
		: content.replace(/^name:\s*.*$/m, (line) => `${line}\nenabled: ${enabled}`);
	fs.writeFileSync(filePath, next, "utf8");
}
