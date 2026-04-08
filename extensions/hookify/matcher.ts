import { getCachedRegex, type Condition, type HookifyAction, type HookifyEvent, type Rule } from "./rules.js";

export interface MatchInput {
	event: HookifyEvent;
	toolName?: string;
	fields: Record<string, string>;
}

export interface MatchResult {
	action?: HookifyAction;
	message?: string;
	matchedRules: Rule[];
}

export function evaluateRules(rules: Rule[], input: MatchInput): MatchResult {
	const blockingRules: Rule[] = [];
	const warningRules: Rule[] = [];

	for (const rule of rules) {
		if (!matchesRule(rule, input)) continue;
		if (rule.action === "block") blockingRules.push(rule);
		else warningRules.push(rule);
	}

	if (blockingRules.length > 0) {
		return {
			action: "block",
			message: combineMessages(blockingRules),
			matchedRules: blockingRules,
		};
	}

	if (warningRules.length > 0) {
		return {
			action: "warn",
			message: combineMessages(warningRules),
			matchedRules: warningRules,
		};
	}

	return { matchedRules: [] };
}

function matchesRule(rule: Rule, input: MatchInput): boolean {
	if (rule.event !== "all" && rule.event !== input.event) return false;
	if (rule.toolMatcher && !matchesTool(rule.toolMatcher, input.toolName ?? "")) return false;
	if (rule.conditions.length === 0) return false;
	return rule.conditions.every((condition) => matchesCondition(condition, input.fields));
}

function matchesTool(toolMatcher: string, toolName: string): boolean {
	if (toolMatcher === "*") return true;
	return toolMatcher
		.split("|")
		.map((value) => value.trim().toLowerCase())
		.includes(toolName.toLowerCase());
}

function matchesCondition(condition: Condition, fields: Record<string, string>): boolean {
	const fieldValue = fields[condition.field];
	if (fieldValue == null) return false;

	switch (condition.operator) {
		case "contains":
			return fieldValue.includes(condition.pattern);
		case "equals":
			return fieldValue === condition.pattern;
		case "not_contains":
			return !fieldValue.includes(condition.pattern);
		case "starts_with":
			return fieldValue.startsWith(condition.pattern);
		case "ends_with":
			return fieldValue.endsWith(condition.pattern);
		case "regex_match":
		default:
			try {
				return getCachedRegex(condition.pattern).test(fieldValue);
			} catch {
				return false;
			}
	}
}

function combineMessages(rules: Rule[]): string {
	return rules.map((rule) => `**[${rule.name}]**\n${rule.message}`.trim()).join("\n\n");
}
